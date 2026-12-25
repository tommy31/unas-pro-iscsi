package main

import (
	"context"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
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

// routeCall is one route of the service with the method and path a client would use.
type routeCall struct {
	method, path string
}

// everyRoute lists each route of the service, guarded or not, with a method and a path.
var everyRoute = []routeCall{
	{http.MethodGet, apiPrefix + "status"},
	{http.MethodPost, apiPrefix + "list"},
	{http.MethodPost, apiPrefix + "describe"},
	{http.MethodPost, apiPrefix + "tickets"},
	{http.MethodPost, apiPrefix + "delete"},
	{http.MethodGet, apiPrefix + "backup?ticket=x"},
	{http.MethodGet, apiPrefix + "frame?ticket=x&theme=light"},
	{http.MethodPost, apiPrefix + "frame/save"},
	{http.MethodGet, apiPrefix + "frame/save"},
	{http.MethodGet, apiPrefix + "unknown"},
	{http.MethodPut, apiPrefix + "list"},
}

// TestWalkEveryRouteNeedsSessionExceptSave sends every route with no UniFi OS header: all answer 403,
// except frame/save, which ignores the session and answers the expired page for a bad ticket.
func TestWalkEveryRouteNeedsSessionExceptSave(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	for _, route := range everyRoute {
		req := httptest.NewRequest(route.method, route.path, strings.NewReader("ticket=bogus&value=x&theme=light"))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		rec := deliver(h, req)
		isSave := strings.HasPrefix(route.path, apiPrefix+"frame/save")
		switch {
		case isSave && route.method == http.MethodPost:
			if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), expiredMessage) {
				t.Errorf("%s %s: status %d, want the expired page", route.method, route.path, rec.Code)
			}
		case isSave:
			if rec.Code != http.StatusMethodNotAllowed {
				t.Errorf("%s %s: status %d, want 405", route.method, route.path, rec.Code)
			}
		default:
			if rec.Code != http.StatusForbidden {
				t.Errorf("%s %s: status %d without a session, want 403", route.method, route.path, rec.Code)
			}
		}
	}
}

// TestAccessRefused refuses a call without a user, or from a role that may not use the service.
func TestAccessRefused(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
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
	view := ticketFor(t, h, "view", "demo")
	if rec := frameGet(h, view, "light"); !strings.Contains(rec.Body.String(), markerValue) {
		t.Fatal("the view frame lacks the value it must show")
	}
	edit := ticketFor(t, h, "save", "demo")
	saveForm(h, edit, "light", "u2-secret-p2")
	deliver(h, authedJSON(t, apiPrefix+"delete", nameRequest{Name: "demo"}))
	logged := out.String()
	for _, secret := range []string{markerValue, "u2-secret-p2", view, edit} {
		if strings.Contains(logged, secret) {
			t.Fatalf("journal holds %q", secret)
		}
	}
	if !strings.Contains(logged, "INFO viewed name=") || !strings.Contains(logged, "INFO applied DELETE") {
		t.Fatalf("journal lacks the audit lines: %s", logged)
	}
}

// TestUnsafeNamesNeverReachTheVault refuses bad names before any call to OpenBao.
func TestUnsafeNamesNeverReachTheVault(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	for _, name := range []string{"..", "%2e%2e", "/demo", "demo/", "a//b", "a/../b", ""} {
		rec := deliver(h, authedJSON(t, apiPrefix+"describe", nameRequest{Name: name}))
		if rec.Code != http.StatusBadRequest {
			t.Errorf("describe %q: status %d", name, rec.Code)
		}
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

// TestStatusJSONShape checks the field names of the status answer: no folder field.
func TestStatusJSONShape(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	rec := deliver(h, authed(http.MethodGet, apiPrefix+"status", ""))
	var raw map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatal(err)
	}
	if _, ok := raw["state"]; !ok || len(raw) != 2 {
		t.Errorf("status fields = %v, want state and version only", raw)
	}
}
