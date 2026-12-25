package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"
)

const (
	// iscsiTimeout bounds one iscsiadm command: a login to a silent portal
	// gives up by itself after about two minutes, which is too long for a CSI call.
	iscsiTimeout = 60 * time.Second

	// Exit codes of open-iscsi the driver reads as "already in the wanted state".
	exitSessionExists = 15 // ISCSI_ERR_SESS_EXISTS: login while already logged in
	exitNoObjects     = 21 // ISCSI_ERR_NO_OBJS_FOUND: no such record or session

	initiatorNameKey = "InitiatorName="
)

// session names the only thing the driver may touch in the initiator of the
// host: one target on one portal. It is also what the node records on disk.
type session struct {
	Portal    string `json:"portal"`
	TargetIQN string `json:"targetIqn"`
	LUN       int    `json:"lun"`
}

// hostCommand runs one command and reports its output and exit code. An error
// means the command could not run to its end.
type hostCommand interface {
	run(ctx context.Context, argv []string) (output string, exit int, err error)
}

// osCommand runs commands with os/exec.
type osCommand struct{}

// run executes argv and separates "exited with a code" from "did not run".
func (osCommand) run(ctx context.Context, argv []string) (string, int, error) {
	raw, err := exec.CommandContext(ctx, argv[0], argv[1:]...).CombinedOutput()
	output := strings.TrimSpace(string(raw))
	if ctx.Err() != nil {
		return output, -1, fmt.Errorf("%s: %w", argv[0], ctx.Err())
	}
	var exited *exec.ExitError
	if errors.As(err, &exited) {
		return output, exited.ExitCode(), nil
	}
	if err != nil {
		return output, -1, err
	}
	return output, 0, nil
}

// iscsiadm drives the initiator of the host. The binary, its database and the
// iscsid it talks to are the host's, reached through chroot: other CSI drivers
// share them, so every command names one target and one portal, never all.
type iscsiadm struct {
	chrootDir string
	path      string
	cmd       hostCommand
}

// node runs one "iscsiadm -m node" operation on a single session. tolerated is
// an exit code that also means success, or 0 for none.
func (a iscsiadm) node(ctx context.Context, s session, tolerated int, args ...string) error {
	ctx, cancel := context.WithTimeout(ctx, iscsiTimeout)
	defer cancel()
	argv := append([]string{"chroot", a.chrootDir, a.path, "-m", "node", "-T", s.TargetIQN, "-p", s.Portal}, args...)
	output, exit, err := a.cmd.run(ctx, argv)
	if err != nil {
		return fmt.Errorf("iscsiadm %s: %w", strings.Join(args, " "), err)
	}
	if exit != 0 && exit != tolerated {
		return fmt.Errorf("iscsiadm %s on %s at %s: exit %d: %.300s", strings.Join(args, " "), s.TargetIQN, s.Portal, exit, output)
	}
	return nil
}

// login records the target, keeps it from being logged in at boot (the kubelet
// decides when a volume is attached), then opens the session. A session that
// is already open is a success.
func (a iscsiadm) login(ctx context.Context, s session) error {
	if err := a.node(ctx, s, 0, "-o", "new"); err != nil {
		return err
	}
	if err := a.node(ctx, s, 0, "-o", "update", "-n", "node.startup", "-v", "manual"); err != nil {
		return err
	}
	return a.node(ctx, s, exitSessionExists, "--login")
}

// logout closes the session and forgets the target. Both are a success when
// there is nothing left to close or forget.
func (a iscsiadm) logout(ctx context.Context, s session) error {
	if err := a.node(ctx, s, exitNoObjects, "--logout"); err != nil {
		return err
	}
	return a.node(ctx, s, exitNoObjects, "-o", "delete")
}

// readInitiatorName returns the IQN the host initiator logs in with, read from
// its initiatorname.iscsi file.
func readInitiatorName(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", fmt.Errorf("initiator name: %w", err)
	}
	defer file.Close()
	lines := bufio.NewScanner(file)
	for lines.Scan() {
		line := strings.TrimSpace(lines.Text())
		if !strings.HasPrefix(line, initiatorNameKey) {
			continue
		}
		name := strings.TrimSpace(strings.TrimPrefix(line, initiatorNameKey))
		if !validIQN(name) {
			return "", fmt.Errorf("initiator name %.80q in %s is not a valid IQN", name, path)
		}
		return name, nil
	}
	if err := lines.Err(); err != nil {
		return "", fmt.Errorf("initiator name: read %s: %w", path, err)
	}
	return "", fmt.Errorf("no %s line in %s: is the iscsi-tools extension installed on this node?", initiatorNameKey, path)
}
