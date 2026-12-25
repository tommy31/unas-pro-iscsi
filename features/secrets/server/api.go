package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"sort"
	"strings"
	"time"
)

const (
	maxJSONBody     = 64 << 10
	maxListEntries  = 500
	listConcurrency = 8
)

// api answers the JSON calls of the Secrets page and the view and edit frames.
type api struct {
	bao     *baoClient
	tickets *ticketBook
	// token is the token of the service in the vault, which a backup carries; keyFile and restoreDir are
	// the settings of the same names. locked: the key was missing when the service started, so the
	// vault cannot run and the only thing the page may do is restore a backup.
	token      string
	keyFile    string
	restoreDir string
	locked     bool
}

// apiError is a refusal of the service with its HTTP status and error code.
type apiError struct {
	status int
	code   string
	msg    string
}

// Error returns the message shown to the person.
func (e *apiError) Error() string { return e.msg }

// statusResponse is the answer of GET status.
type statusResponse struct {
	State   string `json:"state"`
	Version string `json:"version"`
}

// emptyRequest is the body of POST list: no field.
type emptyRequest struct{}

// listResponse is the answer of POST list: the secrets at the root of the mount, sorted by name.
type listResponse struct {
	Secrets   []secretEntry `json:"secrets"`
	Truncated bool          `json:"truncated,omitempty"`
}

// secretEntry is a secret with its current version and update time.
type secretEntry struct {
	Name    string    `json:"name"`
	Version int       `json:"version"`
	Updated time.Time `json:"updated"`
}

// nameRequest is the body of POST describe and POST delete.
type nameRequest struct {
	Name string `json:"name"`
}

// describeResponse is the answer of POST describe: versions and times, never a value.
type describeResponse struct {
	Name     string         `json:"name"`
	Version  int            `json:"version"`
	Created  time.Time      `json:"created"`
	Updated  time.Time      `json:"updated"`
	Versions []versionEntry `json:"versions"`
}

// versionEntry describes one version of a secret.
type versionEntry struct {
	Version   int       `json:"version"`
	Created   time.Time `json:"created"`
	Deleted   bool      `json:"deleted"`
	Destroyed bool      `json:"destroyed"`
}

// ticketRequest is the body of POST tickets.
type ticketRequest struct {
	Action    string `json:"action"`
	Name      string `json:"name"`
	MustBeNew bool   `json:"mustBeNew"`
}

// ticketResponse is the answer of POST tickets.
type ticketResponse struct {
	Ticket  string    `json:"ticket"`
	Expires time.Time `json:"expires"`
}

// deleteResponse is the answer of POST delete.
type deleteResponse struct {
	Deleted bool `json:"deleted"`
}

// status answers the state of the vault: running, sealed, stopped, or locked while its key is missing.
// It needs no CSRF token.
func (a api) status(w http.ResponseWriter, req *http.Request) {
	if a.locked {
		writeJSON(w, http.StatusOK, statusResponse{State: "locked"})
		return
	}
	out := statusResponse{State: "stopped"}
	info, err := a.bao.SealStatus(req.Context())
	switch {
	case errors.Is(err, errStopped):
		// The state stays "stopped" and the answer is a success.
	case err != nil:
		respondError(w, req, err)
		return
	case info.Sealed:
		out.State, out.Version = "sealed", info.Version
	default:
		out.State, out.Version = "running", info.Version
	}
	writeJSON(w, http.StatusOK, out)
}

// postCall answers a POST of the JSON API: CSRF check, then the body decoded into In, then run.
func postCall[In, Out any](run func(*http.Request, In) (Out, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		if err := checkCSRF(req); err != nil {
			respondError(w, req, err)
			return
		}
		var in In
		if err := decodeJSON(w, req, &in); err != nil {
			respondError(w, req, err)
			return
		}
		out, err := run(req, in)
		if err != nil {
			respondError(w, req, err)
			return
		}
		writeJSON(w, http.StatusOK, out)
	}
}

// list answers every secret of the mount with its full name, sorted, at most maxListEntries of them.
func (a api) list(req *http.Request, _ emptyRequest) (listResponse, error) {
	names, truncated, err := a.walkNames(req.Context())
	if err != nil {
		return listResponse{}, err
	}
	metas, err := a.metadataOf(req.Context(), names)
	if err != nil {
		return listResponse{}, err
	}
	out := listResponse{Secrets: make([]secretEntry, 0, len(names)), Truncated: truncated}
	for i, name := range names {
		out.Secrets = append(out.Secrets, secretEntry{Name: name, Version: metas[i].Current, Updated: metas[i].Updated})
	}
	return out, nil
}

// describe answers the versions and the times of a secret. It reads no value.
func (a api) describe(req *http.Request, in nameRequest) (describeResponse, error) {
	if err := validName(in.Name); err != nil {
		return describeResponse{}, err
	}
	meta, err := a.bao.Metadata(req.Context(), in.Name)
	if err != nil {
		return describeResponse{}, err
	}
	return describeResponse{
		Name: in.Name, Version: meta.Current, Created: meta.Created, Updated: meta.Updated, Versions: meta.Versions,
	}, nil
}

// issueTicket answers a one-use ticket of the calling user for a view, compose, edit or save.
func (a api) issueTicket(req *http.Request, in ticketRequest) (ticketResponse, error) {
	if err := a.checkTicket(req.Context(), in); err != nil {
		return ticketResponse{}, err
	}
	raw, expires, err := a.tickets.issue(req.Header.Get("X-UserId"), in.Action, in.Name, in.MustBeNew)
	if err != nil {
		return ticketResponse{}, err
	}
	return ticketResponse{Ticket: raw, Expires: expires}, nil
}

// checkTicket checks the action, the name and the flag of a ticket request. A view or an edit needs
// a secret that exists; a compose takes no name; mustBeNew belongs to a save only.
func (a api) checkTicket(ctx context.Context, in ticketRequest) error {
	switch in.Action {
	case "compose":
		if in.Name != "" || in.MustBeNew {
			return invalid("a compose ticket takes no name and no mustBeNew")
		}
		return nil
	case "view", "edit":
		if in.MustBeNew {
			return invalid("mustBeNew belongs to save tickets only")
		}
		if err := validName(in.Name); err != nil {
			return err
		}
		_, err := a.bao.Metadata(ctx, in.Name)
		return err
	case "save":
		return validName(in.Name)
	case "backup", "restore":
		if in.Name != "" || in.MustBeNew {
			return invalid("a backup or restore ticket takes no name and no mustBeNew")
		}
		return a.backupTicket(in.Action)
	}
	return invalid("action must be view, compose, edit, save, backup or restore")
}

// deleteSecret removes every version and the metadata of a secret, and journals the deletion.
func (a api) deleteSecret(req *http.Request, in nameRequest) (deleteResponse, error) {
	if err := validName(in.Name); err != nil {
		return deleteResponse{}, err
	}
	if _, err := a.bao.Metadata(req.Context(), in.Name); err != nil {
		return deleteResponse{}, err
	}
	if err := a.bao.Delete(req.Context(), in.Name); err != nil {
		return deleteResponse{}, err
	}
	log.Printf("INFO applied DELETE name=%q user=%.64q", in.Name, req.Header.Get("X-UserId"))
	return deleteResponse{Deleted: true}, nil
}

// valueOf returns the value of a secret written from this page: exactly one key, "value".
// Any other shape is refused with a sentence that names its keys, never its values.
func valueOf(data map[string]string) (string, error) {
	if value, ok := data["value"]; ok && len(data) == 1 {
		return value, nil
	}
	keys := sortedKeys(data)
	if len(keys) == 0 {
		return "", &apiError{http.StatusConflict, "ErrNotFromThisPage", "this secret was not written from this page: it holds no key"}
	}
	return "", &apiError{http.StatusConflict, "ErrNotFromThisPage",
		"this secret was not written from this page: it holds the keys " + strings.Join(keys, ", ")}
}

// sortedKeys returns the names of data in order; the values are not copied.
func sortedKeys(data map[string]string) []string {
	keys := make([]string, 0, len(data))
	for key := range data {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

// checkCSRF accepts a POST of the JSON API only with the CSRF token of its session.
func checkCSRF(req *http.Request) error {
	expected, provided := req.Header.Get("X-Expected-Csrf-Token"), req.Header.Get("X-Provided-Csrf-Token")
	if expected == "" || subtle.ConstantTimeCompare([]byte(expected), []byte(provided)) != 1 {
		log.Printf("WARNING CSRF check failed on %s %s", req.Method, req.URL.Path)
		return &apiError{http.StatusForbidden, "ErrForbidden", "missing or wrong CSRF token: reload the page"}
	}
	return nil
}

// decodeJSON reads one JSON object of at most maxJSONBody bytes into into and refuses unknown fields.
func decodeJSON(w http.ResponseWriter, req *http.Request, into any) error {
	req.Body = http.MaxBytesReader(w, req.Body, maxJSONBody)
	dec := json.NewDecoder(req.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(into); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return &apiError{http.StatusRequestEntityTooLarge, "ErrTooLarge", "request larger than 64 KiB"}
		}
		return invalid("request body refused: the fields of this call are not valid JSON")
	}
	if _, err := dec.Token(); err != io.EOF {
		return invalid("request body holds more than one JSON value")
	}
	return nil
}

// classify maps an error to the HTTP status, the error code and the message written for the person.
func classify(err error) (int, string, string) {
	var refused *apiError
	var input *inputError
	switch {
	case errors.As(err, &refused):
		return refused.status, refused.code, refused.msg
	case errors.As(err, &input):
		return http.StatusBadRequest, "ErrBadRequest", input.msg
	case errors.Is(err, errNotFound):
		return http.StatusNotFound, "ErrNotFound", "no secret with this name"
	case errors.Is(err, errExists):
		return http.StatusConflict, "ErrAlreadyExists", "a secret with this name already exists"
	case errors.Is(err, errSealed):
		return http.StatusServiceUnavailable, "ErrSealed", "the vault is sealed: unseal it before using secrets"
	case errors.Is(err, errStopped):
		return http.StatusServiceUnavailable, "ErrStopped", "the vault is not running"
	case errors.Is(err, errRefused):
		return http.StatusBadGateway, "ErrVaultRefused", "the vault refused this operation"
	case errors.Is(err, errFailed):
		return http.StatusBadGateway, "ErrVaultFailed", "the vault gave an unexpected answer, see the service journal"
	}
	return http.StatusInternalServerError, "ErrInternal", "cannot complete the call, see the service journal"
}

// respondError answers err as the JSON error of the API.
func respondError(w http.ResponseWriter, req *http.Request, err error) {
	status, code, msg := classify(err)
	logFailure(req, status, code, err)
	writeError(w, status, code, msg)
}

// logFailure journals a failure: an internal error with its cause, a vault failure by its code only.
func logFailure(req *http.Request, status int, code string, err error) {
	switch {
	case status == http.StatusInternalServerError:
		log.Printf("ERROR %s %s: %s: %v", req.Method, req.URL.Path, code, err)
	case status >= http.StatusInternalServerError:
		log.Printf("WARNING %s %s: %s", req.Method, req.URL.Path, code)
	}
}

// writeError answers with the error envelope of the API.
func writeError(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, map[string]map[string]string{"err": {"code": code, "msg": msg}})
}

// writeJSON answers a JSON document.
func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("ERROR write response: %v", err)
	}
}
