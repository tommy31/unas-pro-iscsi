package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const markerValue = "SECRET-VALUE-MARKER-7f3a"

// seedDemo stores k8s/demo with two keys, one of them the marker value, and returns the fake vault.
func seedDemo(t *testing.T) *fakeBao {
	t.Helper()
	f := newFakeBao(t)
	f.put("k8s/demo", map[string]any{"user": "admin", "password": markerValue}, map[string]any{"user": "admin", "password": markerValue + "-2"})
	return f
}

// decodeBody decodes the JSON answer of rec into out.
func decodeBody(t *testing.T, rec *httptest.ResponseRecorder, out any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
		t.Fatalf("answer is not JSON: %v", err)
	}
}

// errCode returns the error code of a JSON error answer.
func errCode(t *testing.T, body []byte) string {
	t.Helper()
	var env struct {
		Err struct {
			Code string `json:"code"`
		} `json:"err"`
	}
	if err := json.Unmarshal(body, &env); err != nil {
		t.Fatalf("not an error envelope: %s", body)
	}
	return env.Err.Code
}

// TestStatusStates answers running, sealed and stopped, with no-store caching.
func TestStatusStates(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	rec := deliver(h, authed(http.MethodGet, apiPrefix+"status", ""))
	var st statusResponse
	decodeBody(t, rec, &st)
	if rec.Code != 200 || st.State != "running" || st.Version != "2.7.4" || st.KubernetesFolder != "k8s" {
		t.Fatalf("running: %d %+v", rec.Code, st)
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("status answer is cacheable")
	}
	f.sealed = true
	rec = deliver(h, authed(http.MethodGet, apiPrefix+"status", ""))
	decodeBody(t, rec, &st)
	if st.State != "sealed" || st.Version != "2.7.4" {
		t.Fatalf("sealed: %+v", st)
	}
	f.sealed = false
	down := api{bao: newBaoClient(closedURL(t), "kv", testBaoToken), tickets: newTicketBook(nowFunc), folder: "k8s"}
	rec = deliver(newHandler(down, []string{"owner"}), authed(http.MethodGet, apiPrefix+"status", ""))
	decodeBody(t, rec, &st)
	if st.State != "stopped" {
		t.Fatalf("stopped: %+v", st)
	}
}

// nowFunc is a clock for the tests that do not move time.
func nowFunc() time.Time { return time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC) }

// TestStatusRefusedToken answers the refusal of the vault as an error, not as a state.
func TestStatusRefusedToken(t *testing.T) {
	f := newFakeBao(t)
	a := api{bao: newBaoClient(f.server.URL, "kv", "wrong"), tickets: newTicketBook(nowFunc), folder: "k8s"}
	rec := deliver(newHandler(a, []string{"owner"}), authed(http.MethodGet, apiPrefix+"status", ""))
	if rec.Code != http.StatusBadGateway || errCode(t, rec.Body.Bytes()) != "ErrVaultRefused" {
		t.Fatalf("refused token: %d %s", rec.Code, rec.Body)
	}
	if strings.Contains(rec.Body.String(), bodyMarker) {
		t.Fatal("raw OpenBao body reached the client")
	}
}

// TestListSortedAndTruncated lists folders first, sorted by name, and caps the answer at 500 entries.
func TestListSortedAndTruncated(t *testing.T) {
	f := newFakeBao(t)
	f.put("k8s/zeta", map[string]any{"a": "1"})
	f.put("k8s/alpha", map[string]any{"a": "1"}, map[string]any{"a": "2"})
	f.put("k8s/apps/web", map[string]any{"a": "1"})
	h, _ := newTestHandler(t, f)
	var out listResponse
	rec := deliver(h, authedJSON(t, apiPrefix+"list", listRequest{Folder: "k8s/"}))
	decodeBody(t, rec, &out)
	if rec.Code != 200 || len(out.Folders) != 1 || out.Folders[0].Name != "apps" || len(out.Secrets) != 2 {
		t.Fatalf("list: %d %+v", rec.Code, out)
	}
	if out.Secrets[0].Name != "alpha" || out.Secrets[0].Version != 2 || out.Secrets[1].Name != "zeta" {
		t.Fatalf("secrets not sorted or versions wrong: %+v", out.Secrets)
	}
	if out.Truncated {
		t.Fatal("small list marked truncated")
	}

	for i := range maxListEntries + 10 {
		f.put(fmt.Sprintf("big/s%04d", i), map[string]any{"a": "1"})
	}
	rec = deliver(h, authedJSON(t, apiPrefix+"list", listRequest{Folder: "big/"}))
	decodeBody(t, rec, &out)
	if !out.Truncated || len(out.Secrets) != maxListEntries || out.Secrets[0].Name != "s0000" {
		t.Fatalf("capped list: truncated=%t entries=%d", out.Truncated, len(out.Secrets))
	}
}

// TestListEmptyFolder answers empty arrays, not nulls, for a folder with nothing in it.
func TestListEmptyFolder(t *testing.T) {
	h, _ := newTestHandler(t, newFakeBao(t))
	rec := deliver(h, authedJSON(t, apiPrefix+"list", listRequest{Folder: ""}))
	if !strings.Contains(rec.Body.String(), `"folders":[]`) || !strings.Contains(rec.Body.String(), `"secrets":[]`) {
		t.Fatalf("empty list: %s", rec.Body)
	}
	rec = deliver(h, authedJSON(t, apiPrefix+"list", listRequest{Folder: "k8s/missing/"}))
	if rec.Code != 200 {
		t.Fatalf("missing folder status %d", rec.Code)
	}
}

// TestDescribeNeverReturnsValues checks that describe answers names and versions, and that no value leaves.
func TestDescribeNeverReturnsValues(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	rec := deliver(h, authedJSON(t, apiPrefix+"describe", pathRequest{Path: "k8s/demo"}))
	var out describeResponse
	decodeBody(t, rec, &out)
	if rec.Code != 200 || strings.Join(out.Keys, ",") != "password,user" || out.Version != 2 || len(out.Versions) != 2 {
		t.Fatalf("describe: %d %+v", rec.Code, out)
	}
	if strings.Contains(rec.Body.String(), markerValue) {
		t.Fatal("a value appears in the describe answer")
	}
}

// TestDescribeErrors refuses a bad path and answers a missing secret with 404.
func TestDescribeErrors(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	if rec := deliver(h, authedJSON(t, apiPrefix+"describe", pathRequest{Path: "../x"})); rec.Code != http.StatusBadRequest {
		t.Fatalf("traversal status %d", rec.Code)
	}
	rec := deliver(h, authedJSON(t, apiPrefix+"describe", pathRequest{Path: "k8s/none"}))
	if rec.Code != http.StatusNotFound || errCode(t, rec.Body.Bytes()) != "ErrNotFound" {
		t.Fatalf("missing: %d %s", rec.Code, rec.Body)
	}
}

// TestTicketsEndpoint issues tickets for edit and for existing views, and refuses the others.
func TestTicketsEndpoint(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	tests := []struct {
		name   string
		body   any
		status int
	}{
		{"view existing", ticketRequest{Action: "view", Path: "k8s/demo"}, 200},
		{"edit new path", ticketRequest{Action: "edit", Path: "k8s/new"}, 200},
		{"view missing", ticketRequest{Action: "view", Path: "k8s/none"}, 404},
		{"bad action", ticketRequest{Action: "delete", Path: "k8s/demo"}, 400},
		{"bad path", ticketRequest{Action: "view", Path: "k8s/../demo"}, 400},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec := deliver(h, authedJSON(t, apiPrefix+"tickets", tt.body))
			if rec.Code != tt.status {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.status, rec.Body)
			}
		})
	}
}

// TestTicketsRateLimited answers 429 once one user asked for thirty tickets in a minute.
func TestTicketsRateLimited(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	for range ticketsPerMinute {
		ticketFor(t, h, "edit", "k8s/demo")
	}
	rec := deliver(h, authedJSON(t, apiPrefix+"tickets", ticketRequest{Action: "edit", Path: "k8s/demo"}))
	if rec.Code != http.StatusTooManyRequests || errCode(t, rec.Body.Bytes()) != "ErrTooManyRequests" {
		t.Fatalf("31st ticket: %d %s", rec.Code, rec.Body)
	}
}

// TestDeleteSecret removes a secret, journals the deletion without any value, and refuses a second delete.
func TestDeleteSecret(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	out := captureJournal(t)
	rec := deliver(h, authedJSON(t, apiPrefix+"delete", pathRequest{Path: "k8s/demo"}))
	if rec.Code != 200 || rec.Body.String() != "{\"deleted\":true}\n" {
		t.Fatalf("delete: %d %s", rec.Code, rec.Body)
	}
	if !strings.Contains(out.String(), `INFO applied DELETE path="k8s/demo" user="alice"`) {
		t.Fatalf("journal lacks the deletion: %s", out)
	}
	if strings.Contains(out.String(), markerValue) {
		t.Fatal("a value reached the journal")
	}
	rec = deliver(h, authedJSON(t, apiPrefix+"delete", pathRequest{Path: "k8s/demo"}))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("second delete: %d", rec.Code)
	}
	rec = deliver(h, authedJSON(t, apiPrefix+"delete", pathRequest{Path: "bad//path"}))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("bad path delete: %d", rec.Code)
	}
}

// TestCSRFRefused refuses a POST whose CSRF tokens are missing or differ.
func TestCSRFRefused(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	for _, pair := range [][2]string{{"", ""}, {"a", "b"}, {"", testCSRF}} {
		req := authedJSON(t, apiPrefix+"list", listRequest{})
		req.Header.Set("X-Expected-Csrf-Token", pair[0])
		req.Header.Set("X-Provided-Csrf-Token", pair[1])
		if rec := deliver(h, req); rec.Code != http.StatusForbidden {
			t.Fatalf("CSRF %q/%q: status %d", pair[0], pair[1], rec.Code)
		}
	}
}

// TestDecodeJSONRefusals refuses unknown fields, several values, bad JSON, empty and oversized bodies.
func TestDecodeJSONRefusals(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	bodies := map[string]int{
		`{"folder":"k8s/","extra":1}`: http.StatusBadRequest,
		`{"folder":"k8s/"} {}`:        http.StatusBadRequest,
		`{"folder":`:                  http.StatusBadRequest,
		``:                            http.StatusBadRequest,
		`{"folder":"` + strings.Repeat("a", maxJSONBody) + `"}`: http.StatusRequestEntityTooLarge,
	}
	for body, want := range bodies {
		req := authed(http.MethodPost, apiPrefix+"list", body)
		if rec := deliver(h, req); rec.Code != want {
			t.Fatalf("body %.30q: status %d, want %d", body, rec.Code, want)
		}
	}
	rec := deliver(h, authedJSON(t, apiPrefix+"list", listRequest{Folder: "k8s/"}))
	if rec.Code != 200 {
		t.Fatalf("valid list refused: %d", rec.Code)
	}
}

// TestUnknownRoute answers an unknown call under the prefix with a JSON 404 and no-store.
func TestUnknownRoute(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	rec := deliver(h, authed(http.MethodGet, apiPrefix+"nothing", ""))
	if rec.Code != http.StatusNotFound || errCode(t, rec.Body.Bytes()) != "ErrNotFound" || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unknown route: %d %s", rec.Code, rec.Body)
	}
}

// TestClassify maps every failure to its status, code and a message without the raw vault text.
func TestClassify(t *testing.T) {
	tests := []struct {
		err    error
		status int
		code   string
	}{
		{errNotFound, 404, "ErrNotFound"},
		{errSealed, 503, "ErrSealed"},
		{errStopped, 503, "ErrStopped"},
		{errRefused, 502, "ErrVaultRefused"},
		{errFailed, 502, "ErrVaultFailed"},
		{invalid("bad"), 400, "ErrBadRequest"},
		{&apiError{429, "ErrTooManyRequests", "slow down"}, 429, "ErrTooManyRequests"},
		{fmt.Errorf("unexpected"), 500, "ErrInternal"},
	}
	for _, tt := range tests {
		status, code, msg := classify(tt.err)
		if status != tt.status || code != tt.code || msg == "" || strings.Contains(msg, bodyMarker) {
			t.Errorf("classify(%v) = %d %s %q", tt.err, status, code, msg)
		}
	}
}

// TestSplitKeys sorts the keys and separates the folders from the secrets.
func TestSplitKeys(t *testing.T) {
	folders, names := splitKeys([]string{"b", "a/", "c"})
	if strings.Join(folders, ",") != "a" || strings.Join(names, ",") != "b,c" {
		t.Fatalf("splitKeys = %v %v", folders, names)
	}
}
