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
	"sync"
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
	folder  string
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
	State            string `json:"state"`
	Version          string `json:"version"`
	KubernetesFolder string `json:"kubernetesFolder"`
}

// listRequest is the body of POST list.
type listRequest struct {
	Folder string `json:"folder"`
}

// listResponse is the answer of POST list: folders and secrets, sorted by name.
type listResponse struct {
	Folder    string        `json:"folder"`
	Folders   []folderEntry `json:"folders"`
	Secrets   []secretEntry `json:"secrets"`
	Truncated bool          `json:"truncated,omitempty"`
}

// folderEntry names a folder of a listed folder.
type folderEntry struct {
	Name string `json:"name"`
}

// secretEntry is a secret of a listed folder with its current version and update time.
type secretEntry struct {
	Name    string    `json:"name"`
	Version int       `json:"version"`
	Updated time.Time `json:"updated"`
}

// pathRequest is the body of POST describe and POST delete.
type pathRequest struct {
	Path string `json:"path"`
}

// describeResponse is the answer of POST describe: key names and versions, never values.
type describeResponse struct {
	Path     string         `json:"path"`
	Keys     []string       `json:"keys"`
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
	Action string `json:"action"`
	Path   string `json:"path"`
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

// status answers the state of the vault: running, sealed or stopped. It needs no CSRF token.
func (a api) status(w http.ResponseWriter, req *http.Request) {
	out := statusResponse{State: "stopped", KubernetesFolder: a.folder}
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

// list answers the folders and the secrets of a folder, sorted, at most maxListEntries of them.
func (a api) list(req *http.Request, in listRequest) (listResponse, error) {
	if err := validFolder(in.Folder); err != nil {
		return listResponse{}, err
	}
	keys, err := a.bao.List(req.Context(), in.Folder)
	if err != nil {
		return listResponse{}, err
	}
	folders, names := splitKeys(keys)
	out := listResponse{Folder: in.Folder, Folders: []folderEntry{}, Secrets: []secretEntry{}}
	if len(folders)+len(names) > maxListEntries {
		out.Truncated = true
		folders = folders[:min(len(folders), maxListEntries)]
		names = names[:maxListEntries-len(folders)]
	}
	for _, name := range folders {
		out.Folders = append(out.Folders, folderEntry{Name: name})
	}
	metas, err := a.metadataOf(req.Context(), in.Folder, names)
	if err != nil {
		return listResponse{}, err
	}
	for i, name := range names {
		out.Secrets = append(out.Secrets, secretEntry{Name: name, Version: metas[i].Current, Updated: metas[i].Updated})
	}
	return out, nil
}

// splitKeys sorts the keys of a folder and splits the folders (keys ending in "/") from the secrets.
func splitKeys(keys []string) (folders, names []string) {
	sort.Strings(keys)
	folders, names = []string{}, []string{}
	for _, key := range keys {
		if name, isFolder := strings.CutSuffix(key, "/"); isFolder {
			folders = append(folders, name)
		} else {
			names = append(names, key)
		}
	}
	return folders, names
}

// metadataOf reads the metadata of each secret of a folder, listConcurrency at a time, in the order of names.
func (a api) metadataOf(ctx context.Context, folder string, names []string) ([]secretMeta, error) {
	metas := make([]secretMeta, len(names))
	errs := make([]error, len(names))
	slots := make(chan struct{}, listConcurrency)
	var wg sync.WaitGroup
	for i, name := range names {
		wg.Add(1)
		slots <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-slots }()
			metas[i], errs[i] = a.bao.Metadata(ctx, folder+name)
		}()
	}
	wg.Wait()
	return metas, errors.Join(errs...)
}

// describe answers the key names, the versions and the times of a secret. No value leaves this function.
func (a api) describe(req *http.Request, in pathRequest) (describeResponse, error) {
	if err := validPath(in.Path); err != nil {
		return describeResponse{}, err
	}
	meta, err := a.bao.Metadata(req.Context(), in.Path)
	if err != nil {
		return describeResponse{}, err
	}
	data, err := a.bao.Read(req.Context(), in.Path)
	if err != nil {
		return describeResponse{}, err
	}
	return describeResponse{
		Path: in.Path, Keys: sortedKeys(data), Version: meta.Current,
		Created: meta.Created, Updated: meta.Updated, Versions: meta.Versions,
	}, nil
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

// issueTicket answers a one-use ticket for a view or an edit of a path, bound to the calling user.
func (a api) issueTicket(req *http.Request, in ticketRequest) (ticketResponse, error) {
	if in.Action != "view" && in.Action != "edit" {
		return ticketResponse{}, invalid("action must be view or edit")
	}
	if err := validPath(in.Path); err != nil {
		return ticketResponse{}, err
	}
	if in.Action == "view" {
		if _, err := a.bao.Metadata(req.Context(), in.Path); err != nil {
			return ticketResponse{}, err
		}
	}
	raw, expires, err := a.tickets.issue(req.Header.Get("X-UserId"), in.Action, in.Path)
	if err != nil {
		return ticketResponse{}, err
	}
	return ticketResponse{Ticket: raw, Expires: expires}, nil
}

// deleteSecret removes every version and the metadata of a secret, and journals the deletion.
func (a api) deleteSecret(req *http.Request, in pathRequest) (deleteResponse, error) {
	if err := validPath(in.Path); err != nil {
		return deleteResponse{}, err
	}
	if _, err := a.bao.Metadata(req.Context(), in.Path); err != nil {
		return deleteResponse{}, err
	}
	if err := a.bao.Delete(req.Context(), in.Path); err != nil {
		return deleteResponse{}, err
	}
	log.Printf("INFO applied DELETE path=%q user=%.64q", in.Path, req.Header.Get("X-UserId"))
	return deleteResponse{Deleted: true}, nil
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
		return http.StatusNotFound, "ErrNotFound", "no secret at this path"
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

// writeJSON answers a JSON document with no-store caching.
func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("ERROR write response: %v", err)
	}
}
