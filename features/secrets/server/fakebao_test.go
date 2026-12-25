package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	testBaoToken = "bao-test-token"
	testCSRF     = "csrf-test-token"
	testUser     = "alice"
	bodyMarker   = "OPENBAO-RAW-BODY-MARKER"
	stamp        = "2026-12-25T10:00:00.123456789Z"
)

// fakeSecret holds the versions of one secret of the fake vault, the newest last.
type fakeSecret struct {
	versions []map[string]any
}

// fakeBao serves the KV v2 routes of OpenBao over httptest, with switches for the failures under test.
type fakeBao struct {
	mu      sync.Mutex
	secrets map[string]*fakeSecret
	sealed  bool
	refuse  bool
	lists   int
	server  *httptest.Server
}

// newFakeBao starts a fake vault that closes with the test.
func newFakeBao(t *testing.T) *fakeBao {
	t.Helper()
	f := &fakeBao{secrets: map[string]*fakeSecret{}}
	f.server = httptest.NewServer(f)
	t.Cleanup(f.server.Close)
	return f
}

// put stores a secret with one version per map; it is setup, before any call.
func (f *fakeBao) put(name string, versions ...map[string]any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.secrets[name] = &fakeSecret{versions: versions}
}

// versionCount returns how many versions the secret called name has.
func (f *fakeBao) versionCount(name string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	if s := f.secrets[name]; s != nil {
		return len(s.versions)
	}
	return 0
}

// latest returns the data of the newest version of the secret called name, for assertions.
func (f *fakeBao) latest(name string) map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	versions := f.secrets[name].versions
	return versions[len(versions)-1]
}

// ServeHTTP answers the routes the service uses; a wrong token is refused.
func (f *fakeBao) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.Header.Get("X-Vault-Token") != testBaoToken {
		writeRaw(w, http.StatusForbidden)
		return
	}
	if r.URL.Path == "/v1/sys/seal-status" {
		writeJSONRaw(w, map[string]any{"sealed": f.sealed, "version": "2.7.4"})
		return
	}
	switch {
	case f.refuse:
		writeRaw(w, http.StatusForbidden)
	case f.sealed:
		writeRaw(w, http.StatusServiceUnavailable)
	case strings.HasPrefix(r.URL.Path, "/v1/kv/metadata/"):
		f.metadataRoute(w, r, strings.TrimPrefix(r.URL.Path, "/v1/kv/metadata/"))
	case strings.HasPrefix(r.URL.Path, "/v1/kv/data/"):
		f.dataRoute(w, r, strings.TrimPrefix(r.URL.Path, "/v1/kv/data/"))
	default:
		writeRaw(w, http.StatusNotFound)
	}
}

// metadataRoute answers LIST, GET and DELETE on the metadata of a name.
func (f *fakeBao) metadataRoute(w http.ResponseWriter, r *http.Request, name string) {
	secret := f.secrets[name]
	switch {
	case r.Method == "LIST":
		f.list(w, name)
	case r.Method == http.MethodGet && secret == nil:
		writeRaw(w, http.StatusNotFound)
	case r.Method == http.MethodGet:
		writeJSONRaw(w, metadataOf(secret))
	case r.Method == http.MethodDelete:
		delete(f.secrets, name)
		w.WriteHeader(http.StatusNoContent)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// dataRoute answers GET (latest version) and POST (new version) on the data of a name.
func (f *fakeBao) dataRoute(w http.ResponseWriter, r *http.Request, name string) {
	switch r.Method {
	case http.MethodGet:
		f.readLatest(w, name)
	case http.MethodPost:
		f.writeVersion(w, r, name)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// readLatest answers the data of the newest version of a secret.
func (f *fakeBao) readLatest(w http.ResponseWriter, name string) {
	secret := f.secrets[name]
	if secret == nil || len(secret.versions) == 0 {
		writeRaw(w, http.StatusNotFound)
		return
	}
	writeJSONRaw(w, map[string]any{"data": map[string]any{"data": secret.versions[len(secret.versions)-1]}})
}

// writeVersion appends the data of the body as a new version of a secret. A check-and-set
// (options.cas) must equal the number of versions, as OpenBao requires; otherwise it is a 400.
func (f *fakeBao) writeVersion(w http.ResponseWriter, r *http.Request, name string) {
	var in struct {
		Data    map[string]any `json:"data"`
		Options struct {
			CAS *int `json:"cas"`
		} `json:"options"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeRaw(w, http.StatusBadRequest)
		return
	}
	count := 0
	if f.secrets[name] != nil {
		count = len(f.secrets[name].versions)
	}
	if in.Options.CAS != nil && *in.Options.CAS != count {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"errors":["check-and-set parameter did not match the current version"]}`))
		return
	}
	if f.secrets[name] == nil {
		f.secrets[name] = &fakeSecret{}
	}
	f.secrets[name].versions = append(f.secrets[name].versions, in.Data)
	writeJSONRaw(w, map[string]any{"data": map[string]any{"version": len(f.secrets[name].versions)}})
}

// list answers the keys directly under prefix: a stored name with more "/" after the prefix is a folder
// entry ("x/"). A prefix with nothing under it is a 404, as OpenBao answers an empty LIST.
func (f *fakeBao) list(w http.ResponseWriter, prefix string) {
	f.lists++
	seen := map[string]bool{}
	for name := range f.secrets {
		rest, ok := strings.CutPrefix(name, prefix)
		if !ok || rest == "" {
			continue
		}
		if before, _, nested := strings.Cut(rest, "/"); nested {
			seen[before+"/"] = true
		} else {
			seen[rest] = true
		}
	}
	if len(seen) == 0 {
		writeRaw(w, http.StatusNotFound)
		return
	}
	keys := make([]string, 0, len(seen))
	for key := range seen {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	writeJSONRaw(w, map[string]any{"data": map[string]any{"keys": keys}})
}

// metadataOf builds the metadata answer of KV v2 for a secret.
func metadataOf(s *fakeSecret) map[string]any {
	versions := map[string]any{}
	for i := range s.versions {
		versions[strconv.Itoa(i+1)] = map[string]any{"created_time": stamp, "deletion_time": "", "destroyed": false}
	}
	return map[string]any{"data": map[string]any{
		"created_time": stamp, "updated_time": stamp,
		"current_version": len(s.versions), "versions": versions,
	}}
}

// writeRaw answers a status with an OpenBao-like body that carries a marker: it must never reach a client.
func writeRaw(w http.ResponseWriter, status int) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	fmt.Fprintf(w, `{"errors":["%s"]}`, bodyMarker)
}

// writeJSONRaw answers 200 with a JSON document.
func writeJSONRaw(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(value)
}

// fakeClock is a clock the test moves by hand.
type fakeClock struct{ now time.Time }

// Now returns the time of the clock.
func (c *fakeClock) Now() time.Time { return c.now }

// newTestHandler serves the routes of the service over fake, with a clock the test moves.
func newTestHandler(t *testing.T, f *fakeBao) (http.Handler, *fakeClock) {
	t.Helper()
	clock := &fakeClock{now: time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)}
	a := api{bao: newBaoClient(f.server.URL, "kv", testBaoToken), tickets: newTicketBook(clock.Now)}
	return newHandler(a, []string{"owner"}), clock
}

// authed builds a request of an owner with a matching CSRF pair.
func authed(method, target, body string) *http.Request {
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.Header.Set("X-UserId", testUser)
	req.Header.Set("X-UserRole", "owner")
	req.Header.Set("X-Expected-Csrf-Token", testCSRF)
	req.Header.Set("X-Provided-Csrf-Token", testCSRF)
	return req
}

// authedJSON builds an authed POST of the JSON API with the value as its body.
func authedJSON(t *testing.T, target string, value any) *http.Request {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	req := authed(http.MethodPost, target, string(raw))
	req.Header.Set("Content-Type", "application/json")
	return req
}

// deliver runs one request through the handler and returns the answer.
func deliver(h http.Handler, req *http.Request) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// ticketFor asks the service for a ticket of action on name and returns its raw value.
func ticketFor(t *testing.T, h http.Handler, action, name string) string {
	t.Helper()
	rec := deliver(h, authedJSON(t, apiPrefix+"tickets", map[string]string{"action": action, "name": name}))
	if rec.Code != http.StatusOK {
		t.Fatalf("ticket %s %s: status %d: %s", action, name, rec.Code, rec.Body)
	}
	var out ticketResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out.Ticket
}

// frameGet asks the frame of a ticket for a theme.
func frameGet(h http.Handler, ticket, theme string) *httptest.ResponseRecorder {
	q := url.Values{"ticket": {ticket}, "theme": {theme}}
	return deliver(h, authed(http.MethodGet, apiPrefix+"frame?"+q.Encode(), ""))
}

// saveForm posts an edit form to frame/save with no session header, as the sandboxed form does.
func saveForm(h http.Handler, ticket, theme, value string) *httptest.ResponseRecorder {
	form := url.Values{"ticket": {ticket}, "theme": {theme}, "value": {value}}
	req := httptest.NewRequest(http.MethodPost, apiPrefix+"frame/save", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	return deliver(h, req)
}

// journal collects the log lines of a test.
type journal struct {
	mu  sync.Mutex
	buf strings.Builder
}

// Write appends a log line to the journal.
func (j *journal) Write(p []byte) (int, error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.buf.Write(p)
}

// String returns every line logged so far.
func (j *journal) String() string {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.buf.String()
}
