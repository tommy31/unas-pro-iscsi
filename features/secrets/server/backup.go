package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
)

const (
	// bundleFormat names the layout of a backup file; a file of another layout is refused.
	bundleFormat = "unas-secrets-backup/1"
	// bundleName is the file a restore leaves in the restore directory, for the root helper of the NAS.
	bundleName     = "bundle.json"
	backupFileName = "unas-secrets-backup.json"
	maxBundleBytes = 8 << 10
	sealKeyBytes   = 32
)

// tokenPattern is what a token of the vault may hold: it ends up in a file read by the service.
var tokenPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{20,200}$`)

// errLocked answers a call that needs the key of the vault while it is missing.
var errLocked = &apiError{http.StatusConflict, "ErrLocked", "the vault is locked: its key is missing, restore a backup first"}

// errNotLocked answers a restore while the vault has its key: a key in place is never replaced.
var errNotLocked = &apiError{http.StatusConflict, "ErrNotLocked", "the vault has its key: there is nothing to restore"}

// errNoBackup answers a backup or a restore on a service started without -key-file.
var errNoBackup = &apiError{http.StatusNotFound, "ErrNotFound", "this service is not set up for backups"}

// bundle is a backup file: the key that opens the vault and the token of this service. Both are needed
// to serve the secrets again after the loss of the persistent partition of the NAS.
type bundle struct {
	Format    string `json:"format"`
	UnsealKey string `json:"unseal_key"`
	APIToken  string `json:"api_token"`
}

// restorePage is the form of a restore: a file field, and the error of a refused file, if any.
type restorePage struct {
	frameBase
	Error string
}

// validate refuses a bundle that is not of this format, or whose key or token cannot be the real ones.
func (b bundle) validate() error {
	if b.Format != bundleFormat {
		return invalid("this file is not a backup of the secrets vault")
	}
	key, err := base64.StdEncoding.DecodeString(b.UnsealKey)
	if err != nil || len(key) != sealKeyBytes {
		return invalid("this backup holds no valid key")
	}
	if !tokenPattern.MatchString(b.APIToken) {
		return invalid("this backup holds no valid token")
	}
	return nil
}

// backupTicket tells whether a backup or a restore ticket may be issued in the state of the service.
func (a api) backupTicket(action string) error {
	switch {
	case a.keyFile == "":
		return errNoBackup
	case action == "backup" && a.locked:
		return errLocked
	case action == "restore" && !a.locked:
		return errNotLocked
	}
	return nil
}

// backup answers the backup file of a backup ticket, as a download. The page of Drive never reads it:
// the browser saves it. The journal names the user, never the content.
func (a api) backup(w http.ResponseWriter, req *http.Request) {
	user := req.Header.Get("X-UserId")
	if _, err := a.tickets.redeem(req.URL.Query().Get("ticket"), user, "backup"); err != nil {
		respondError(w, req, &apiError{http.StatusForbidden, "ErrForbidden", "this download has expired: ask for it again"})
		return
	}
	if err := a.backupTicket("backup"); err != nil {
		respondError(w, req, err)
		return
	}
	key, err := os.ReadFile(a.keyFile)
	if err != nil || len(key) != sealKeyBytes {
		log.Printf("ERROR backup: the key file is unreadable or not %d bytes long", sealKeyBytes)
		respondError(w, req, errors.New("key file unreadable"))
		return
	}
	out := bundle{Format: bundleFormat, UnsealKey: base64.StdEncoding.EncodeToString(key), APIToken: a.token}
	h := w.Header()
	h.Set("Content-Disposition", `attachment; filename="`+backupFileName+`"`)
	h.Set("X-Content-Type-Options", "nosniff")
	log.Printf("INFO applied BACKUP user=%.64q", user)
	writeJSON(w, http.StatusOK, out)
}

// restoreFrame answers the form of a restore: one file field, and msg when a file was refused.
func restoreFrame(w http.ResponseWriter, theme, msg string) {
	base, err := newFrameBase(w, theme)
	if err != nil {
		frameFailure(w, err)
		return
	}
	base.Class = "field"
	writeFrame(w, http.StatusOK, "restore", restorePage{frameBase: base, Error: msg})
}

// restoreBundle checks the backup file of a restore form and leaves it in the restore directory, where
// the root helper of the NAS takes it: this service never writes the key nor its own token. A refused
// file redraws the form with the reason; the page asks a new ticket.
func (a api) restoreBundle(w http.ResponseWriter, req *http.Request, t ticket, theme string) {
	err := a.backupTicket("restore")
	if err == nil {
		err = a.storeBundle(req)
	}
	if err != nil {
		status, code, msg := classify(err)
		logFailure(req, status, code, err)
		restoreFrame(w, theme, msg)
		return
	}
	log.Printf("INFO applied RESTORE user=%.64q", t.user)
	base, err := newFrameBase(w, theme)
	if err != nil {
		frameFailure(w, err)
		return
	}
	writeFrame(w, http.StatusOK, "saved", savedPage{frameBase: base})
}

// storeBundle reads the file of the form, checks it and writes it under its final name in one step.
func (a api) storeBundle(req *http.Request) error {
	b, err := readBundle(req)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(b)
	if err != nil {
		return err
	}
	pending, err := os.CreateTemp(a.restoreDir, "pending-*")
	if err != nil {
		return err
	}
	defer os.Remove(pending.Name())
	if _, err := pending.Write(raw); err != nil {
		pending.Close()
		return err
	}
	if err := pending.Close(); err != nil {
		return err
	}
	return os.Rename(pending.Name(), filepath.Join(a.restoreDir, bundleName))
}

// readBundle returns the bundle of the file field "bundle" of a multipart form, once it is valid.
func readBundle(req *http.Request) (bundle, error) {
	file, _, err := req.FormFile("bundle")
	if err != nil {
		return bundle{}, invalid("choose the backup file first")
	}
	defer file.Close()
	raw, err := io.ReadAll(io.LimitReader(file, maxBundleBytes+1))
	if err != nil || len(raw) > maxBundleBytes {
		return bundle{}, invalid("this file is not a backup of the secrets vault")
	}
	var b bundle
	if err := json.Unmarshal(raw, &b); err != nil {
		return bundle{}, invalid("this file is not a backup of the secrets vault")
	}
	return b, b.validate()
}
