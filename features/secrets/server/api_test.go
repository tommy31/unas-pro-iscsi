package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const markerValue = "SECRET-VALUE-MARKER-7f3a"

// seedDemo stores the secret demo with two versions of its value, the newest holding the marker.
func seedDemo(t *testing.T) *fakeBao {
	t.Helper()
	f := newFakeBao(t)
	f.put("demo", map[string]any{"value": "first"}, map[string]any{"value": markerValue})
	return f
}

// nowFunc is a clock for the tests that do not move time.
func nowFunc() time.Time { return time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC) }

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

// TestStatusStates answers running, sealed and stopped, with no-store caching and no folder field.
func TestStatusStates(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	rec := deliver(h, authed(http.MethodGet, apiPrefix+"status", ""))
	var st statusResponse
	decodeBody(t, rec, &st)
	if rec.Code != 200 || st.State != "running" || st.Version != "2.7.4" {
		t.Fatalf("running: %d %+v", rec.Code, st)
	}
	if rec.Header().Get("Cache-Control") != "no-store" || strings.Contains(rec.Body.String(), "kubernetes") {
		t.Fatal("status answer is cacheable or names a folder")
	}
	f.sealed = true
	rec = deliver(h, authed(http.MethodGet, apiPrefix+"status", ""))
	decodeBody(t, rec, &st)
	if st.State != "sealed" || st.Version != "2.7.4" {
		t.Fatalf("sealed: %+v", st)
	}
	down := api{bao: newBaoClient(closedURL(t), "kv", testBaoToken), tickets: newTicketBook(nowFunc)}
	rec = deliver(newHandler(down, []string{"owner"}), authed(http.MethodGet, apiPrefix+"status", ""))
	decodeBody(t, rec, &st)
	if st.State != "stopped" {
		t.Fatalf("stopped: %+v", st)
	}
}

// TestStatusRefusedToken answers the refusal of the vault as an error, not as a state.
func TestStatusRefusedToken(t *testing.T) {
	f := newFakeBao(t)
	a := api{bao: newBaoClient(f.server.URL, "kv", "wrong"), tickets: newTicketBook(nowFunc)}
	rec := deliver(newHandler(a, []string{"owner"}), authed(http.MethodGet, apiPrefix+"status", ""))
	if rec.Code != http.StatusBadGateway || errCode(t, rec.Body.Bytes()) != "ErrVaultRefused" {
		t.Fatalf("refused token: %d %s", rec.Code, rec.Body)
	}
	if strings.Contains(rec.Body.String(), bodyMarker) {
		t.Fatal("raw OpenBao body reached the client")
	}
}

// TestListSortedWithFullNames lists every secret sorted by its full name, and leaves out invalid keys.
func TestListSortedAndSkipsFolders(t *testing.T) {
	f := newFakeBao(t)
	f.put("zeta", map[string]any{"value": "1"})
	f.put("alpha", map[string]any{"value": "1"}, map[string]any{"value": "2"})
	f.put("nest/inner", map[string]any{"value": "1"})
	f.put("bad name", map[string]any{"value": "1"})
	h, _ := newTestHandler(t, f)
	var out listResponse
	rec := deliver(h, authedJSON(t, apiPrefix+"list", emptyRequest{}))
	decodeBody(t, rec, &out)
	if rec.Code != 200 || len(out.Secrets) != 3 {
		t.Fatalf("list: %d %+v", rec.Code, out)
	}
	if out.Secrets[0].Name != "alpha" || out.Secrets[0].Version != 2 || out.Secrets[1].Name != "nest/inner" || out.Secrets[2].Name != "zeta" {
		t.Fatalf("not sorted or versions wrong: %+v", out.Secrets)
	}
	if out.Truncated {
		t.Fatal("small list marked truncated")
	}
}

// TestListTruncated caps the answer at 500 secrets and says so.
func TestListTruncated(t *testing.T) {
	f := newFakeBao(t)
	for i := range maxListEntries + 10 {
		f.put(fmt.Sprintf("s%04d", i), map[string]any{"value": "1"})
	}
	h, _ := newTestHandler(t, f)
	var out listResponse
	rec := deliver(h, authedJSON(t, apiPrefix+"list", emptyRequest{}))
	decodeBody(t, rec, &out)
	if !out.Truncated || len(out.Secrets) != maxListEntries || out.Secrets[0].Name != "s0000" {
		t.Fatalf("capped list: truncated=%t entries=%d", out.Truncated, len(out.Secrets))
	}
}

// TestListNoSecrets answers an empty array, not null, for a mount with nothing in it.
func TestListNoSecrets(t *testing.T) {
	h, _ := newTestHandler(t, newFakeBao(t))
	rec := deliver(h, authedJSON(t, apiPrefix+"list", emptyRequest{}))
	if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != `{"secrets":[]}` {
		t.Fatalf("empty list: %d %s", rec.Code, rec.Body)
	}
}

// TestDescribeNeverReturnsValues checks that describe answers versions and times, and that no value leaves.
func TestDescribeNeverReturnsValues(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	rec := deliver(h, authedJSON(t, apiPrefix+"describe", nameRequest{Name: "demo"}))
	var out describeResponse
	decodeBody(t, rec, &out)
	if rec.Code != 200 || out.Name != "demo" || out.Version != 2 || len(out.Versions) != 2 {
		t.Fatalf("describe: %d %+v", rec.Code, out)
	}
	if strings.Contains(rec.Body.String(), markerValue) {
		t.Fatal("a value appears in the describe answer")
	}
}

// TestDescribeErrors refuses a bad name and answers a missing secret with 404.
func TestDescribeErrors(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	if rec := deliver(h, authedJSON(t, apiPrefix+"describe", nameRequest{Name: "../demo"})); rec.Code != http.StatusBadRequest {
		t.Fatalf("path name status %d", rec.Code)
	}
	rec := deliver(h, authedJSON(t, apiPrefix+"describe", nameRequest{Name: "none"}))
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
		{"view existing", ticketRequest{Action: "view", Name: "demo"}, 200},
		{"compose", ticketRequest{Action: "compose"}, 200},
		{"compose with name", ticketRequest{Action: "compose", Name: "demo"}, 400},
		{"edit missing", ticketRequest{Action: "edit", Name: "fresh"}, 404},
		{"edit existing", ticketRequest{Action: "edit", Name: "demo"}, 200},
		{"save new name", ticketRequest{Action: "save", Name: "fresh"}, 200},
		{"save with mustBeNew", ticketRequest{Action: "save", Name: "fresh", MustBeNew: true}, 200},
		{"mustBeNew on edit", ticketRequest{Action: "edit", Name: "demo", MustBeNew: true}, 400},
		{"view missing", ticketRequest{Action: "view", Name: "none"}, 404},
		{"bad action", ticketRequest{Action: "delete", Name: "demo"}, 400},
		{"bad name", ticketRequest{Action: "view", Name: "../demo"}, 400},
		{"nested name", ticketRequest{Action: "save", Name: "k8s/truc/machin"}, 200},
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
		ticketFor(t, h, "edit", "demo")
	}
	rec := deliver(h, authedJSON(t, apiPrefix+"tickets", ticketRequest{Action: "edit", Name: "demo"}))
	if rec.Code != http.StatusTooManyRequests || errCode(t, rec.Body.Bytes()) != "ErrTooManyRequests" {
		t.Fatalf("31st ticket: %d %s", rec.Code, rec.Body)
	}
}

// TestDeleteSecret removes a secret, journals the deletion without any value, and refuses a second delete.
func TestDeleteSecret(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	out := captureJournal(t)
	rec := deliver(h, authedJSON(t, apiPrefix+"delete", nameRequest{Name: "demo"}))
	if rec.Code != 200 || rec.Body.String() != "{\"deleted\":true}\n" {
		t.Fatalf("delete: %d %s", rec.Code, rec.Body)
	}
	if !strings.Contains(out.String(), `INFO applied DELETE name="demo" user="alice"`) {
		t.Fatalf("journal lacks the deletion: %s", out)
	}
	if strings.Contains(out.String(), markerValue) {
		t.Fatal("a value reached the journal")
	}
	if rec := deliver(h, authedJSON(t, apiPrefix+"delete", nameRequest{Name: "demo"})); rec.Code != http.StatusNotFound {
		t.Fatalf("second delete: %d", rec.Code)
	}
	if rec := deliver(h, authedJSON(t, apiPrefix+"delete", nameRequest{Name: "a/../b"})); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad name delete: %d", rec.Code)
	}
}

// TestCSRFRefused refuses a POST whose CSRF tokens are missing or differ.
func TestCSRFRefused(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	for _, pair := range [][2]string{{"", ""}, {"a", "b"}, {"", testCSRF}} {
		req := authedJSON(t, apiPrefix+"list", emptyRequest{})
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
		`{"name":"demo","extra":1}`: http.StatusBadRequest,
		`{"name":"demo"} {}`:        http.StatusBadRequest,
		`{"name":`:                  http.StatusBadRequest,
		``:                          http.StatusBadRequest,
		`{"x":"` + strings.Repeat("a", maxJSONBody) + `"}`: http.StatusRequestEntityTooLarge,
	}
	for body, want := range bodies {
		if rec := deliver(h, authed(http.MethodPost, apiPrefix+"describe", body)); rec.Code != want {
			t.Fatalf("body %.30q: status %d, want %d", body, rec.Code, want)
		}
	}
	if rec := deliver(h, authed(http.MethodPost, apiPrefix+"list", `{"extra":1}`)); rec.Code != http.StatusBadRequest {
		t.Fatalf("list with a field: %d", rec.Code)
	}
	if rec := deliver(h, authed(http.MethodPost, apiPrefix+"list", `{}`)); rec.Code != 200 {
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

// TestValueOf accepts exactly the key "value" and refuses other shapes with a sentence that names keys only.
func TestValueOf(t *testing.T) {
	if v, err := valueOf(map[string]string{"value": "x"}); err != nil || v != "x" {
		t.Fatalf("single value = %q, %v", v, err)
	}
	for _, data := range []map[string]string{{"user": "u", "value": "SECRET-X"}, {"user": "SECRET-X"}, {}} {
		_, err := valueOf(data)
		var ae *apiError
		if !errors.As(err, &ae) || ae.status != http.StatusConflict {
			t.Fatalf("valueOf(%v) = %v, want a 409", data, err)
		}
		if strings.Contains(err.Error(), "SECRET-X") {
			t.Fatalf("a value is named in %q", err)
		}
	}
}
