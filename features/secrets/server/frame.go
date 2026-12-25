package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"html/template"
	"log"
	"net/http"
)

const (
	maxFormBody    = 256 << 10
	frameCSP       = "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'nonce-%s'; style-src 'nonce-%s'; form-action 'self'; frame-ancestors 'self'; base-uri 'none'"
	expiredMessage = "This view has expired."
)

// frameTemplates holds the pages of the frames; every value goes through html/template.
var frameTemplates = template.Must(template.New("frame").Parse(framePages))

// frameBase is what every frame page needs: the nonce of its script and style, and its theme.
type frameBase struct {
	Nonce string
	Theme string
}

// pair is one key and its value as a frame shows them.
type pair struct {
	Key   string
	Value string
}

// viewPage is the view frame: one row per key, the value kept in hidden text until Reveal.
type viewPage struct {
	frameBase
	Path string
	Rows []pair
}

// editPage is the edit frame: the rows of the form and the ticket of its POST.
type editPage struct {
	frameBase
	Path   string
	Ticket string
	Error  string
	Rows   []pair
}

// messagePage is a short frame page: an expired view or a refusal.
type messagePage struct {
	frameBase
	Message string
}

// savedPage is the answer of a saved form; it tells the page that the save worked.
type savedPage struct {
	frameBase
}

// frameGet answers the view or the edit frame of the ticket in the query. The ticket is spent.
func (a api) frameGet(w http.ResponseWriter, req *http.Request) {
	theme, err := themeOf(req.URL.Query().Get("theme"))
	if err != nil {
		frameError(w, req, "light", err)
		return
	}
	t, err := a.tickets.redeem(req.URL.Query().Get("ticket"), req.Header.Get("X-UserId"), "")
	if err != nil {
		messageFrame(w, http.StatusForbidden, theme, expiredMessage)
		return
	}
	if t.action == "view" {
		a.viewFrame(w, req, t, theme)
		return
	}
	a.editFrame(w, req, t, theme)
}

// viewFrame answers the view of a secret: its keys, and its values hidden until Reveal.
func (a api) viewFrame(w http.ResponseWriter, req *http.Request, t ticket, theme string) {
	data, err := a.bao.Read(req.Context(), t.path)
	if err != nil {
		frameError(w, req, theme, err)
		return
	}
	base, err := newFrameBase(w, theme)
	if err != nil {
		frameFailure(w, err)
		return
	}
	log.Printf("INFO viewed path=%q user=%.64q", t.path, t.user)
	writeFrame(w, http.StatusOK, "view", viewPage{frameBase: base, Path: t.path, Rows: pairsOf(data)})
}

// editFrame answers the edit form of a secret with a new ticket for its POST.
func (a api) editFrame(w http.ResponseWriter, req *http.Request, t ticket, theme string) {
	rows, err := a.currentRows(req, t.path)
	if err != nil {
		frameError(w, req, theme, err)
		return
	}
	a.editForm(w, req, editDraft{user: t.user, path: t.path, theme: theme, rows: rows})
}

// editDraft is what the edit form shows: who asks, the secret, the theme, the rows and a message.
type editDraft struct {
	user, path, theme string
	rows              []pair
	msg               string
}

// currentRows returns the pairs of a secret; a secret that does not exist yet gives one empty row.
func (a api) currentRows(req *http.Request, path string) ([]pair, error) {
	data, err := a.bao.Read(req.Context(), path)
	if errors.Is(err, errNotFound) {
		return []pair{{}}, nil
	}
	if err != nil {
		return nil, err
	}
	return pairsOf(data), nil
}

// editForm answers the edit form with a new ticket for its POST, and the message of a failed save if any.
func (a api) editForm(w http.ResponseWriter, req *http.Request, d editDraft) {
	ticketText, _, err := a.tickets.issue(d.user, "edit", d.path)
	if err != nil {
		frameError(w, req, d.theme, err)
		return
	}
	base, err := newFrameBase(w, d.theme)
	if err != nil {
		frameFailure(w, err)
		return
	}
	writeFrame(w, http.StatusOK, "edit", editPage{frameBase: base, Path: d.path, Ticket: ticketText, Error: d.msg, Rows: d.rows})
}

// framePost saves the edit form of its ticket: the pairs become the new version of the secret.
func (a api) framePost(w http.ResponseWriter, req *http.Request) {
	req.Body = http.MaxBytesReader(w, req.Body, maxFormBody)
	if err := req.ParseForm(); err != nil {
		messageFrame(w, http.StatusRequestEntityTooLarge, "light", "the form is larger than 256 KiB or not valid")
		return
	}
	theme, err := themeOf(req.PostForm.Get("theme"))
	if err != nil {
		frameError(w, req, "light", err)
		return
	}
	t, err := a.tickets.redeem(req.PostForm.Get("ticket"), req.Header.Get("X-UserId"), "edit")
	if err != nil {
		messageFrame(w, http.StatusForbidden, theme, expiredMessage)
		return
	}
	a.saveForm(w, req, t, theme)
}

// saveForm writes the pairs of the form to the path of the ticket. A refused or failed save redraws the form.
func (a api) saveForm(w http.ResponseWriter, req *http.Request, t ticket, theme string) {
	keys, values := req.PostForm["key"], req.PostForm["value"]
	data, err := formPairs(keys, values)
	if err == nil {
		err = a.bao.Write(req.Context(), t.path, data)
	}
	if err != nil {
		status, code, msg := classify(err)
		logFailure(req, status, code, err)
		a.editForm(w, req, editDraft{user: t.user, path: t.path, theme: theme, rows: rowsOf(keys, values), msg: msg})
		return
	}
	log.Printf("INFO applied WRITE path=%q keys=%d user=%.64q", t.path, len(data), t.user)
	base, err := newFrameBase(w, theme)
	if err != nil {
		frameFailure(w, err)
		return
	}
	writeFrame(w, http.StatusOK, "saved", savedPage{frameBase: base})
}

// themeOf accepts the two themes of the frames and nothing else.
func themeOf(raw string) (string, error) {
	if raw == "light" || raw == "dark" {
		return raw, nil
	}
	return "", invalid("theme must be light or dark")
}

// pairsOf returns the pairs of a secret sorted by key.
func pairsOf(data map[string]string) []pair {
	rows := make([]pair, 0, len(data))
	for _, key := range sortedKeys(data) {
		rows = append(rows, pair{Key: key, Value: data[key]})
	}
	return rows
}

// rowsOf pairs the submitted keys and values by position, so a redrawn form keeps what the person typed.
func rowsOf(keys, values []string) []pair {
	n := min(len(keys), len(values))
	rows := make([]pair, 0, n)
	for i := range n {
		rows = append(rows, pair{Key: keys[i], Value: values[i]})
	}
	return rows
}

// newFrameBase sets the headers of a frame answer and returns its page base with a fresh nonce.
func newFrameBase(w http.ResponseWriter, theme string) (frameBase, error) {
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return frameBase{}, fmt.Errorf("frame nonce: %w", err)
	}
	nonce := hex.EncodeToString(raw)
	h := w.Header()
	h.Set("Content-Security-Policy", fmt.Sprintf(frameCSP, nonce, nonce))
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Cache-Control", "no-store")
	return frameBase{Nonce: nonce, Theme: theme}, nil
}

// writeFrame writes one page of a frame with its status; the headers were set by newFrameBase.
func writeFrame(w http.ResponseWriter, status int, name string, data any) {
	w.WriteHeader(status)
	if err := frameTemplates.ExecuteTemplate(w, name, data); err != nil {
		log.Printf("ERROR render %s frame: %v", name, err)
	}
}

// messageFrame answers a short page with its status: an expired view or a refusal.
func messageFrame(w http.ResponseWriter, status int, theme, msg string) {
	base, err := newFrameBase(w, theme)
	if err != nil {
		frameFailure(w, err)
		return
	}
	writeFrame(w, status, "message", messagePage{frameBase: base, Message: msg})
}

// frameError answers err as a short frame page with the status and message of classify.
func frameError(w http.ResponseWriter, req *http.Request, theme string, err error) {
	status, code, msg := classify(err)
	logFailure(req, status, code, err)
	messageFrame(w, status, theme, msg)
}

// frameFailure answers a frame that cannot be built, with no page at all.
func frameFailure(w http.ResponseWriter, err error) {
	log.Printf("ERROR build frame: %v", err)
	http.Error(w, "cannot build the page, see the service journal", http.StatusInternalServerError)
}
