package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// backupToken is the token of the service in the backup tests: as long as a real token of the vault.
const backupToken = "s.TokenOfTheServiceUnderTest01"

// backupCase is a service set up for backups: its handler, its key (absent when locked) and its restore directory.
type backupCase struct {
	h          http.Handler
	key        []byte
	keyFile    string
	restoreDir string
}

// newBackupCase returns a service with -key-file and -restore-dir; locked means that the key file is missing.
func newBackupCase(t *testing.T, locked bool) backupCase {
	t.Helper()
	dir := t.TempDir()
	c := backupCase{key: bytes.Repeat([]byte{0xA7}, sealKeyBytes), keyFile: filepath.Join(dir, "unseal.key"), restoreDir: filepath.Join(dir, "restore")}
	if err := os.Mkdir(c.restoreDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if !locked {
		if err := os.WriteFile(c.keyFile, c.key, 0o640); err != nil {
			t.Fatal(err)
		}
	}
	a := api{
		bao: newBaoClient(newFakeBao(t).server.URL, "kv", testBaoToken), tickets: newTicketBook(nowFunc),
		token: backupToken, keyFile: c.keyFile, restoreDir: c.restoreDir, locked: locked,
	}
	c.h = newHandler(a, []string{"owner"})
	return c
}

// validBundle returns the text of a backup file that the service accepts.
func validBundle(t *testing.T) string {
	t.Helper()
	raw, err := json.Marshal(bundle{
		Format: bundleFormat, UnsealKey: base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x11}, sealKeyBytes)),
		APIToken: "s.RestoredTokenOfTheService0001",
	})
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// restoreForm posts the restore form with its ticket and, unless content is nil, the backup file.
func restoreForm(t *testing.T, h http.Handler, ticket string, content *string) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for name, value := range map[string]string{"ticket": ticket, "theme": "light"} {
		if err := form.WriteField(name, value); err != nil {
			t.Fatal(err)
		}
	}
	if content != nil {
		part, err := form.CreateFormFile("bundle", backupFileName)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := part.Write([]byte(*content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, apiPrefix+"frame/save", &body)
	req.Header.Set("Content-Type", form.FormDataContentType())
	return deliver(h, req)
}

// TestBackupDownload answers the key and the token as a file to save, once per ticket, and journals neither.
func TestBackupDownload(t *testing.T) {
	c := newBackupCase(t, false)
	j := captureJournal(t)
	ticket := ticketFor(t, c.h, "backup", "")
	rec := deliver(c.h, authed(http.MethodGet, apiPrefix+"backup?ticket="+ticket, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	if got := rec.Header().Get("Content-Disposition"); got != `attachment; filename="unas-secrets-backup.json"` {
		t.Fatalf("Content-Disposition = %q", got)
	}
	if rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("the backup may be kept or sniffed by the browser")
	}
	var got bundle
	decodeBody(t, rec, &got)
	if err := got.validate(); err != nil {
		t.Fatalf("the service refuses its own backup: %v", err)
	}
	if got.UnsealKey != base64.StdEncoding.EncodeToString(c.key) || got.APIToken != backupToken {
		t.Fatal("the backup does not hold the key and the token of the service")
	}
	if strings.Contains(j.String(), got.UnsealKey) || strings.Contains(j.String(), backupToken) {
		t.Fatal("the journal holds the key or the token")
	}
	if !strings.Contains(j.String(), `applied BACKUP user="alice"`) {
		t.Fatalf("the backup is not journaled: %s", j.String())
	}
	if again := deliver(c.h, authed(http.MethodGet, apiPrefix+"backup?ticket="+ticket, "")); again.Code != http.StatusForbidden {
		t.Fatalf("second use of the ticket: status %d", again.Code)
	}
}

// TestBackupRefusals refuses a backup without its ticket, with a ticket of another action, and with a damaged key file.
func TestBackupRefusals(t *testing.T) {
	c := newBackupCase(t, false)
	if rec := deliver(c.h, authed(http.MethodGet, apiPrefix+"backup", "")); rec.Code != http.StatusForbidden {
		t.Fatalf("no ticket: status %d", rec.Code)
	}
	compose := ticketFor(t, c.h, "compose", "")
	if rec := deliver(c.h, authed(http.MethodGet, apiPrefix+"backup?ticket="+compose, "")); rec.Code != http.StatusForbidden {
		t.Fatalf("compose ticket: status %d", rec.Code)
	}
	if rec := frameGet(c.h, ticketFor(t, c.h, "backup", ""), "light"); rec.Code != http.StatusForbidden {
		t.Fatalf("backup ticket draws a frame: status %d", rec.Code)
	}
	if err := os.WriteFile(c.keyFile, []byte("short"), 0o640); err != nil {
		t.Fatal(err)
	}
	rec := deliver(c.h, authed(http.MethodGet, apiPrefix+"backup?ticket="+ticketFor(t, c.h, "backup", ""), ""))
	if rec.Code != http.StatusInternalServerError || strings.Contains(rec.Body.String(), "short") {
		t.Fatalf("damaged key: status %d: %s", rec.Code, rec.Body)
	}
}

// TestBackupTickets issues a backup ticket only with the key in place, a restore ticket only without it,
// and neither on a service that is not set up for backups.
func TestBackupTickets(t *testing.T) {
	plain, _ := newTestHandler(t, seedDemo(t))
	tests := []struct {
		name   string
		h      http.Handler
		body   ticketRequest
		status int
		code   string
	}{
		{"backup, key in place", newBackupCase(t, false).h, ticketRequest{Action: "backup"}, 200, ""},
		{"restore, key in place", newBackupCase(t, false).h, ticketRequest{Action: "restore"}, 409, "ErrNotLocked"},
		{"backup, locked", newBackupCase(t, true).h, ticketRequest{Action: "backup"}, 409, "ErrLocked"},
		{"restore, locked", newBackupCase(t, true).h, ticketRequest{Action: "restore"}, 200, ""},
		{"backup with a name", newBackupCase(t, false).h, ticketRequest{Action: "backup", Name: "demo"}, 400, "ErrBadRequest"},
		{"restore with mustBeNew", newBackupCase(t, true).h, ticketRequest{Action: "restore", MustBeNew: true}, 400, "ErrBadRequest"},
		{"backup, not set up", plain, ticketRequest{Action: "backup"}, 404, "ErrNotFound"},
		{"restore, not set up", plain, ticketRequest{Action: "restore"}, 404, "ErrNotFound"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec := deliver(tt.h, authedJSON(t, apiPrefix+"tickets", tt.body))
			if rec.Code != tt.status || (tt.code != "" && errCode(t, rec.Body.Bytes()) != tt.code) {
				t.Fatalf("status %d: %s", rec.Code, rec.Body)
			}
		})
	}
}

// TestStatusLocked answers "locked" without asking the vault, which cannot run without its key.
func TestStatusLocked(t *testing.T) {
	rec := deliver(newBackupCase(t, true).h, authed(http.MethodGet, apiPrefix+"status", ""))
	var st statusResponse
	decodeBody(t, rec, &st)
	if rec.Code != http.StatusOK || st.State != "locked" || st.Version != "" {
		t.Fatalf("status %d %+v", rec.Code, st)
	}
}

// TestRestoreFlow draws the file field, then leaves a checked backup in the restore directory, for its owner alone.
func TestRestoreFlow(t *testing.T) {
	c := newBackupCase(t, true)
	j := captureJournal(t)
	form := frameGet(c.h, ticketFor(t, c.h, "restore", ""), "light")
	for _, want := range []string{`enctype="multipart/form-data"`, `type="file"`, `name="bundle"`, `action="frame/save"`} {
		if form.Code != http.StatusOK || !strings.Contains(form.Body.String(), want) {
			t.Fatalf("restore form: status %d, missing %s", form.Code, want)
		}
	}
	content := validBundle(t)
	rec := restoreForm(t, c.h, ticketFor(t, c.h, "restore", ""), &content)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `data-event="saved"`) {
		t.Fatalf("restore: status %d: %s", rec.Code, rec.Body)
	}
	path := filepath.Join(c.restoreDir, bundleName)
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var stored bundle
	if err := json.Unmarshal(raw, &stored); err != nil || stored.validate() != nil || string(raw) != content {
		t.Fatalf("stored bundle is not the uploaded one: %v", err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("stored bundle: mode or error unexpected: %v, %v", info, err)
	}
	if left, _ := filepath.Glob(filepath.Join(c.restoreDir, "pending-*")); len(left) != 0 {
		t.Fatalf("temporary files left: %v", left)
	}
	if strings.Contains(j.String(), stored.UnsealKey) || strings.Contains(j.String(), stored.APIToken) {
		t.Fatal("the journal holds the key or the token of the backup")
	}
	if !strings.Contains(j.String(), `applied RESTORE user="alice"`) {
		t.Fatalf("the restore is not journaled: %s", j.String())
	}
}

// TestRestoreRefusals redraws the form with the reason, and stores nothing, for each file that is not a backup.
func TestRestoreRefusals(t *testing.T) {
	good := validBundle(t)
	with := func(change func(*bundle)) *string {
		var b bundle
		if err := json.Unmarshal([]byte(good), &b); err != nil {
			t.Fatal(err)
		}
		change(&b)
		raw, err := json.Marshal(b)
		if err != nil {
			t.Fatal(err)
		}
		text := string(raw)
		return &text
	}
	notJSON, large := "not json", strings.Repeat("x", maxBundleBytes+1)
	tests := []struct {
		name    string
		content *string
		want    string
	}{
		{"no file", nil, "choose the backup file first"},
		{"not JSON", &notJSON, "not a backup of the secrets vault"},
		{"too large", &large, "not a backup of the secrets vault"},
		{"other format", with(func(b *bundle) { b.Format = "other/1" }), "not a backup of the secrets vault"},
		{"key not base64", with(func(b *bundle) { b.UnsealKey = "***" }), "no valid key"},
		{"key too short", with(func(b *bundle) { b.UnsealKey = base64.StdEncoding.EncodeToString([]byte("short")) }), "no valid key"},
		{"token with a line break", with(func(b *bundle) { b.APIToken = "s.RestoredTokenOf\nTheService0001" }), "no valid token"},
		{"token too short", with(func(b *bundle) { b.APIToken = "s.short" }), "no valid token"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := newBackupCase(t, true)
			rec := restoreForm(t, c.h, ticketFor(t, c.h, "restore", ""), tt.content)
			body := rec.Body.String()
			if rec.Code != http.StatusOK || !strings.Contains(body, tt.want) || !strings.Contains(body, `data-event="refused"`) {
				t.Fatalf("status %d: %s", rec.Code, body)
			}
			if entries, _ := os.ReadDir(c.restoreDir); len(entries) != 0 {
				t.Fatalf("a refused file left %d entries", len(entries))
			}
		})
	}
}

// TestRestoreNeedsItsDirectory answers a failure, and no detail, when the restore directory is missing.
func TestRestoreNeedsItsDirectory(t *testing.T) {
	c := newBackupCase(t, true)
	if err := os.Remove(c.restoreDir); err != nil {
		t.Fatal(err)
	}
	content := validBundle(t)
	rec := restoreForm(t, c.h, ticketFor(t, c.h, "restore", ""), &content)
	if !strings.Contains(rec.Body.String(), "see the service journal") || strings.Contains(rec.Body.String(), c.restoreDir) {
		t.Fatalf("missing directory: %s", rec.Body)
	}
}

// TestSpendForSaveAcceptsRestore spends a restore ticket on the save route, and refuses a backup ticket there.
func TestSpendForSaveAcceptsRestore(t *testing.T) {
	tb := newTicketBook(nowFunc)
	raw, _, err := tb.issue("alice", "restore", "", false)
	if err != nil {
		t.Fatal(err)
	}
	got, err := tb.spendForSave(raw)
	if err != nil || got.action != "restore" || got.user != "alice" {
		t.Fatalf("restore ticket = %+v, %v", got, err)
	}
	backup, _, err := tb.issue("alice", "backup", "", false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tb.spendForSave(backup); !errors.Is(err, errTicketInvalid) {
		t.Fatalf("backup ticket on the save route = %v", err)
	}
}

// TestNewAPI starts locked, without reading the token, when the key is missing; otherwise the token is required.
func TestNewAPI(t *testing.T) {
	dir := t.TempDir()
	s := validSettings()
	s.baoTokenFile = filepath.Join(dir, "no-token")
	s.keyFile, s.restoreDir = filepath.Join(dir, "unseal.key"), dir
	a, err := newAPI(s)
	if err != nil || !a.locked || a.token != "" || a.keyFile != s.keyFile || a.restoreDir != dir {
		t.Fatalf("key missing: locked=%t, %v", a.locked, err)
	}
	if err := os.WriteFile(s.keyFile, bytes.Repeat([]byte{1}, sealKeyBytes), 0o640); err != nil {
		t.Fatal(err)
	}
	if _, err := newAPI(s); err == nil {
		t.Fatal("key in place and no token: want an error")
	}
	s.baoTokenFile = tokenFile(t)
	a, err = newAPI(s)
	if err != nil || a.locked || a.token != testBaoToken {
		t.Fatalf("key and token in place: locked=%t, %v", a.locked, err)
	}
	s.keyFile, s.restoreDir = "", ""
	a, err = newAPI(s)
	if err != nil || a.locked || a.keyFile != "" {
		t.Fatalf("not set up for backups: locked=%t, %v", a.locked, err)
	}
}

// TestValidateBackup accepts the two backup settings together, as absolute paths, or neither.
func TestValidateBackup(t *testing.T) {
	tests := []struct {
		name, key, dir string
		ok             bool
	}{
		{"neither", "", "", true},
		{"both", "/persistent/key", "/persistent/restore", true},
		{"key alone", "/persistent/key", "", false},
		{"directory alone", "", "/persistent/restore", false},
		{"relative key", "key", "/persistent/restore", false},
		{"relative directory", "/persistent/key", "restore", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s := validSettings()
			s.keyFile, s.restoreDir = tt.key, tt.dir
			if err := s.validate(); (err == nil) != tt.ok {
				t.Fatalf("validate = %v, want ok=%t", err, tt.ok)
			}
		})
	}
}

// TestBackupTicketExpires keeps a backup ticket for its minute only.
func TestBackupTicketExpires(t *testing.T) {
	clock := &fakeClock{now: nowFunc()}
	dir := t.TempDir()
	key := filepath.Join(dir, "unseal.key")
	if err := os.WriteFile(key, bytes.Repeat([]byte{2}, sealKeyBytes), 0o640); err != nil {
		t.Fatal(err)
	}
	a := api{bao: newBaoClient(closedURL(t), "kv", testBaoToken), tickets: newTicketBook(clock.Now), token: testBaoToken, keyFile: key, restoreDir: dir}
	h := newHandler(a, []string{"owner"})
	ticket := ticketFor(t, h, "backup", "")
	clock.now = clock.now.Add(ticketTTL + time.Second)
	if rec := deliver(h, authed(http.MethodGet, apiPrefix+"backup?ticket="+ticket, "")); rec.Code != http.StatusForbidden {
		t.Fatalf("expired ticket: status %d", rec.Code)
	}
}
