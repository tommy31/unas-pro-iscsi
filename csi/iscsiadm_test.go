package main

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeCommand stands for the iscsiadm of the host: it records every command
// and answers with the exit code set for its operation.
type fakeCommand struct {
	mu    sync.Mutex
	calls [][]string
	exits map[string]int
	fails map[string]error
}

// newFakeCommand returns a host where every command succeeds.
func newFakeCommand() *fakeCommand {
	return &fakeCommand{exits: map[string]int{}, fails: map[string]error{}}
}

// run records argv and answers for the operation that follows the portal.
func (f *fakeCommand) run(_ context.Context, argv []string) (string, int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, argv)
	op := operation(argv)
	if err := f.fails[op]; err != nil {
		return "", -1, err
	}
	return "output of " + op, f.exits[op], nil
}

// operation is what a command does to its session: the arguments after the portal.
func operation(argv []string) string {
	for i, arg := range argv {
		if arg == "-p" && i+2 <= len(argv) {
			return strings.Join(argv[i+2:], " ")
		}
	}
	return ""
}

// operations lists what the recorded commands did, in order.
func (f *fakeCommand) operations() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	ops := []string{}
	for _, argv := range f.calls {
		ops = append(ops, operation(argv))
	}
	return ops
}

// checkScoped fails the test if a command could touch anything but the given
// session: the initiator of the host is shared with other CSI drivers.
func (f *fakeCommand) checkScoped(t *testing.T, s session) {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	prefix := []string{"chroot", "/host", "/usr/local/sbin/iscsiadm", "-m", "node", "-T", s.TargetIQN, "-p", s.Portal}
	for _, argv := range f.calls {
		if len(argv) <= len(prefix) || strings.Join(argv[:len(prefix)], " ") != strings.Join(prefix, " ") {
			t.Fatalf("command %v does not start with %v", argv, prefix)
		}
		for _, arg := range argv {
			switch arg {
			case "--logoutall", "-U", "--loginall", "-L", "--rescan", "-R", "session", "discovery", "discoverydb":
				t.Fatalf("command %v is not limited to one target", argv)
			}
		}
	}
}

var testSession = session{Portal: testPortal, TargetIQN: "iqn.2026-12.lan.unas:" + testVolume, LUN: 0}

// newTestISCSI returns an iscsiadm wrapper over a fake host.
func newTestISCSI() (iscsiadm, *fakeCommand) {
	cmd := newFakeCommand()
	return iscsiadm{chrootDir: "/host", path: "/usr/local/sbin/iscsiadm", cmd: cmd}, cmd
}

// TestLogin checks the commands of a login and that an open session is a success.
func TestLogin(t *testing.T) {
	admin, cmd := newTestISCSI()
	cmd.exits["--login"] = exitSessionExists
	if err := admin.login(context.Background(), testSession); err != nil {
		t.Fatalf("login: %v", err)
	}
	want := []string{"-o new", "-o update -n node.startup -v manual", "--login"}
	if got := cmd.operations(); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("commands %v, want %v", got, want)
	}
	cmd.checkScoped(t, testSession)
}

// TestLoginFailures checks that each failing step stops the login.
func TestLoginFailures(t *testing.T) {
	for _, op := range []string{"-o new", "-o update -n node.startup -v manual", "--login"} {
		admin, cmd := newTestISCSI()
		cmd.exits[op] = 8
		err := admin.login(context.Background(), testSession)
		if err == nil || !strings.Contains(err.Error(), "exit 8") || !strings.Contains(err.Error(), testSession.TargetIQN) {
			t.Fatalf("failure of %q: got %v", op, err)
		}
		if got := cmd.operations(); got[len(got)-1] != op {
			t.Fatalf("login went on after %q failed: %v", op, got)
		}
	}
	admin, cmd := newTestISCSI()
	cmd.fails["-o new"] = errors.New("chroot: not found")
	if err := admin.login(context.Background(), testSession); err == nil || !strings.Contains(err.Error(), "chroot: not found") {
		t.Fatalf("a command that cannot run: got %v", err)
	}
}

// TestLogout checks the commands of a logout and that nothing to close is a success.
func TestLogout(t *testing.T) {
	admin, cmd := newTestISCSI()
	cmd.exits["--logout"] = exitNoObjects
	cmd.exits["-o delete"] = exitNoObjects
	if err := admin.logout(context.Background(), testSession); err != nil {
		t.Fatalf("logout: %v", err)
	}
	want := []string{"--logout", "-o delete"}
	if got := cmd.operations(); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("commands %v, want %v", got, want)
	}
	cmd.checkScoped(t, testSession)

	cmd.exits["--logout"] = 1
	if err := admin.logout(context.Background(), testSession); err == nil {
		t.Fatal("a failed logout must be reported")
	}
	cmd.exits["--logout"] = 0
	cmd.exits["-o delete"] = 6
	if err := admin.logout(context.Background(), testSession); err == nil {
		t.Fatal("a record that cannot be deleted must be reported")
	}
}

// TestOSCommand checks how a real command reports its exit code, a missing binary and a timeout.
func TestOSCommand(t *testing.T) {
	output, exit, err := osCommand{}.run(context.Background(), []string{"sh", "-c", "echo no records found; exit 21"})
	if err != nil || exit != 21 || output != "no records found" {
		t.Fatalf("exit code: %q, %d, %v", output, exit, err)
	}
	if _, exit, err := (osCommand{}).run(context.Background(), []string{"true"}); err != nil || exit != 0 {
		t.Fatalf("success: %d, %v", exit, err)
	}
	if _, _, err := (osCommand{}).run(context.Background(), []string{"/nonexistent/iscsiadm"}); err == nil {
		t.Fatal("a missing binary must be an error")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, _, err := (osCommand{}).run(ctx, []string{"sleep", "5"}); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("timeout: got %v", err)
	}
}

// TestReadInitiatorName checks the parsing of initiatorname.iscsi.
func TestReadInitiatorName(t *testing.T) {
	dir := t.TempDir()
	cases := []struct {
		name, content, want, fails string
	}{
		{"talos", "InitiatorName=" + testNode + "\n", testNode, ""},
		{"with comments", "## generated\n\n  InitiatorName= " + testNode + " \n", testNode, ""},
		{"empty", "", "", "no InitiatorName= line"},
		{"commented out", "#InitiatorName=" + testNode + "\n", "", "no InitiatorName= line"},
		{"not an IQN", "InitiatorName=worker-0\n", "", "not a valid IQN"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(dir, strings.ReplaceAll(tc.name, " ", "-"))
			writeFile(t, path, tc.content)
			got, err := readInitiatorName(path)
			if tc.fails != "" {
				if err == nil || !strings.Contains(err.Error(), tc.fails) {
					t.Fatalf("got %v, want an error about %q", err, tc.fails)
				}
				return
			}
			if err != nil || got != tc.want {
				t.Fatalf("got %q, %v, want %q", got, err, tc.want)
			}
		})
	}
	if _, err := readInitiatorName(filepath.Join(dir, "absent")); err == nil {
		t.Fatal("a missing file must be an error")
	}
	if _, err := readInitiatorName(dir); err == nil {
		t.Fatal("a directory must be an error")
	}
}
