package main

import (
	"context"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// captureJournal sends the log of the service to a journal until the test ends.
func captureJournal(t *testing.T) *journal {
	t.Helper()
	j, before := &journal{}, log.Writer()
	log.SetOutput(j)
	t.Cleanup(func() { log.SetOutput(before) })
	return j
}

// TestAccessRefused refuses a call without a user, or from a role that may not use the service.
func TestAccessRefused(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	noUser := authed(http.MethodGet, apiPrefix+"status", "")
	noUser.Header.Del("X-UserId")
	viewer := authed(http.MethodGet, apiPrefix+"status", "")
	viewer.Header.Set("X-UserRole", "viewer")
	frameViewer := authed(http.MethodGet, apiPrefix+"frame?ticket=x&theme=light", "")
	frameViewer.Header.Set("X-UserRole", "viewer")
	for name, req := range map[string]*http.Request{"no user": noUser, "viewer": viewer, "frame viewer": frameViewer} {
		rec := deliver(h, req)
		if rec.Code != http.StatusForbidden || errCode(t, rec.Body.Bytes()) != "ErrForbidden" {
			t.Errorf("%s: status %d body %s", name, rec.Code, rec.Body)
		}
	}
}

// TestNoValueLeavesTheJournalOrTheTickets runs a view, a save and a delete, and checks what the journal holds.
func TestNoValueLeavesTheJournalOrTheTickets(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	out := captureJournal(t)
	view := ticketFor(t, h, "view", "k8s/demo")
	if rec := frameGet(h, view, "light"); !strings.Contains(rec.Body.String(), markerValue) {
		t.Fatal("the view frame lacks the value it must show")
	}
	edit := ticketFor(t, h, "edit", "k8s/demo")
	framePost(h, edit, "light", "user", "u2", "password", "p2")
	deliver(h, authedJSON(t, apiPrefix+"delete", pathRequest{Path: "k8s/demo"}))
	logged := out.String()
	for _, secret := range []string{markerValue, "u2", "p2", view, edit} {
		if strings.Contains(logged, secret) {
			t.Fatalf("journal holds %q", secret)
		}
	}
	if !strings.Contains(logged, "INFO viewed path=") || !strings.Contains(logged, "INFO applied DELETE") {
		t.Fatalf("journal lacks the audit lines: %s", logged)
	}
}

// TestUnsafeCallsNeverReachTheVault refuses bad names before any call to OpenBao.
func TestUnsafeCallsNeverReachTheVault(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	for _, path := range []string{"..", "%2e%2e/x", "/k8s/demo", "k8s//x"} {
		rec := deliver(h, authedJSON(t, apiPrefix+"describe", pathRequest{Path: path}))
		if rec.Code != http.StatusBadRequest {
			t.Errorf("describe %q: status %d", path, rec.Code)
		}
	}
	if rec := deliver(h, authedJSON(t, apiPrefix+"list", listRequest{Folder: "k8s"})); rec.Code != http.StatusBadRequest {
		t.Errorf("folder without slash: status %d", rec.Code)
	}
}

// TestContains reports whether a list holds a value.
func TestContains(t *testing.T) {
	if !contains([]string{"owner", "admin"}, "admin") || contains([]string{"owner"}, "viewer") {
		t.Fatal("contains is wrong")
	}
}

// TestRunRefusesBadSettings does not start when a setting is wrong.
func TestRunRefusesBadSettings(t *testing.T) {
	if err := run(context.Background(), settings{}); err == nil {
		t.Fatal("empty settings accepted")
	}
	s := validSettings()
	s.baoTokenFile = filepath.Join(t.TempDir(), "missing")
	if err := run(context.Background(), s); err == nil || !strings.Contains(err.Error(), "bao-token-file") {
		t.Fatalf("missing token file: %v", err)
	}
}

// tokenFile writes a private token file and returns its path.
func tokenFile(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(path, []byte(testBaoToken+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

// TestRunStopsOnCancel starts the service, then shuts it down when its context ends.
func TestRunStopsOnCancel(t *testing.T) {
	s := validSettings()
	s.listen = "127.0.0.1:0"
	s.baoAddr = closedURL(t)
	s.baoTokenFile = tokenFile(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := run(ctx, s); err != nil {
		t.Fatalf("run = %v, want nil after cancel", err)
	}
}

// TestRunListenFailure reports an address that is already taken.
func TestRunListenFailure(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	s := validSettings()
	s.listen = ln.Addr().String()
	s.baoAddr = closedURL(t)
	s.baoTokenFile = tokenFile(t)
	if err := run(context.Background(), s); err == nil || !strings.Contains(err.Error(), "serve") {
		t.Fatalf("taken address: %v", err)
	}
}

// TestStatusJSONShape checks the field names of the status answer.
func TestStatusJSONShape(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	rec := deliver(h, authed(http.MethodGet, apiPrefix+"status", ""))
	var raw map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"state", "version", "kubernetesFolder"} {
		if _, ok := raw[key]; !ok {
			t.Errorf("status lacks %q", key)
		}
	}
}
