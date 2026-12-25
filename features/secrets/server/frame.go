package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"html/template"
	"log"
	"net/http"
	"strings"
)

const (
	maxSaveBody    = 128 << 10
	frameCSP       = "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'nonce-%s'; style-src 'nonce-%s'; form-action 'self'; frame-ancestors 'self'; base-uri 'none'"
	expiredMessage = "This view has expired."
)

// frameTemplates holds the pages of the frames; every value goes through html/template.
var frameTemplates = template.Must(template.New("frame").Parse(framePages))

// frameBase is what every frame page needs: the nonce of its script and style, its theme and its page class.
type frameBase struct {
	Nonce string
	Theme string
	Class string
}

// viewPage is the view frame: the line of the value of a secret, hidden until Reveal.
type viewPage struct {
	frameBase
	Value string
}

// editPage is the value field of a compose or an edit: no button, no ticket, the typed value and an error if any.
type editPage struct {
	frameBase
	Error string
	Value string
}

// messagePage is a short frame page: an expired view, a refusal or a failure.
type messagePage struct {
	frameBase
	Message string
}

// savedPage is the answer of a saved form; it tells the page that the save worked.
type savedPage struct {
	frameBase
}

// frameGet answers the frame of the ticket in the query: the view, or the value field of a compose or an edit.
// The ticket is spent. A save ticket is not a frame ticket and is refused like any unknown one.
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
	switch t.action {
	case "view":
		a.viewFrame(w, req, t, theme)
	case "compose":
		fieldFrame(w, theme, "", "")
	case "edit":
		a.editFrame(w, req, t, theme)
	case "restore":
		restoreFrame(w, theme, "")
	default:
		messageFrame(w, http.StatusForbidden, theme, expiredMessage)
	}
}

// viewFrame answers the view of a secret: its value, hidden until Reveal.
func (a api) viewFrame(w http.ResponseWriter, req *http.Request, t ticket, theme string) {
	data, err := a.bao.Read(req.Context(), t.name)
	if err != nil {
		frameError(w, req, theme, err)
		return
	}
	value, err := valueOf(data)
	if err != nil {
		frameError(w, req, theme, err)
		return
	}
	base, err := newFrameBase(w, theme)
	if err != nil {
		frameFailure(w, err)
		return
	}
	base.Class = "line"
	log.Printf("INFO viewed name=%q user=%.64q", t.name, t.user)
	writeFrame(w, http.StatusOK, "view", viewPage{frameBase: base, Value: value})
}

// editFrame answers the value field of an existing secret, holding its current value.
func (a api) editFrame(w http.ResponseWriter, req *http.Request, t ticket, theme string) {
	data, err := a.bao.Read(req.Context(), t.name)
	if err != nil {
		frameError(w, req, theme, err)
		return
	}
	value, err := valueOf(data)
	if err != nil {
		frameError(w, req, theme, err)
		return
	}
	fieldFrame(w, theme, value, "")
}

// fieldFrame answers the value field: a label, a textarea and the error of a refused save, if any.
func fieldFrame(w http.ResponseWriter, theme, value, msg string) {
	base, err := newFrameBase(w, theme)
	if err != nil {
		frameFailure(w, err)
		return
	}
	base.Class = "field"
	writeFrame(w, http.StatusOK, "edit", editPage{frameBase: base, Error: msg, Value: value})
}

// frameSave writes the value of the field to the name of a save ticket. It is not behind the UniFi OS
// session: the one-use save ticket is the only proof, and X-UserId and X-UserRole are ignored.
func (a api) frameSave(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	req.Body = http.MaxBytesReader(w, req.Body, maxSaveBody)
	if err := parseSaveForm(req); err != nil {
		messageFrame(w, http.StatusRequestEntityTooLarge, "light", "the form is larger than 128 KiB or not valid")
		return
	}
	t, err := a.tickets.spendForSave(req.PostForm.Get("ticket"))
	if errors.Is(err, errRefusalLimit) {
		frameError(w, req, "light", err)
		return
	}
	if err != nil {
		messageFrame(w, http.StatusForbidden, "light", expiredMessage)
		return
	}
	theme, err := themeOf(req.PostForm.Get("theme"))
	if err != nil {
		frameError(w, req, "light", err)
		return
	}
	if t.action == "restore" {
		a.restoreBundle(w, req, t, theme)
		return
	}
	a.saveValue(w, req, t, theme)
}

// parseSaveForm reads the form of the save route: the value field as a plain form, a restore with its file.
func parseSaveForm(req *http.Request) error {
	if strings.HasPrefix(req.Header.Get("Content-Type"), "multipart/form-data") {
		return req.ParseMultipartForm(maxSaveBody)
	}
	return req.ParseForm()
}

// saveValue stores the typed value as {"value": v}, creating only when the ticket says so. A refused
// or failed save redraws the field with the typed value and the message; the page asks a new ticket.
func (a api) saveValue(w http.ResponseWriter, req *http.Request, t ticket, theme string) {
	values := req.PostForm["value"]
	typed := ""
	if len(values) > 0 {
		typed = values[0]
	}
	err := checkOneValue(values)
	if err == nil {
		err = a.bao.Write(req.Context(), t.name, map[string]string{"value": typed}, t.mustBeNew)
	}
	if err != nil {
		status, code, msg := classify(err)
		logFailure(req, status, code, err)
		fieldFrame(w, theme, typed, msg)
		return
	}
	log.Printf("INFO applied WRITE name=%q keys=1 mustBeNew=%t user=%.64q", t.name, t.mustBeNew, t.user)
	base, err := newFrameBase(w, theme)
	if err != nil {
		frameFailure(w, err)
		return
	}
	writeFrame(w, http.StatusOK, "saved", savedPage{frameBase: base})
}

// checkOneValue accepts exactly one value field, of 1 to maxValueBytes bytes.
func checkOneValue(values []string) error {
	if len(values) != 1 {
		return invalid("the form must hold exactly one value")
	}
	return checkValue(values[0])
}

// themeOf accepts the two themes of the frames and nothing else.
func themeOf(raw string) (string, error) {
	if raw == "light" || raw == "dark" {
		return raw, nil
	}
	return "", invalid("theme must be light or dark")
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

// messageFrame answers a short page with its status: an expired view, a refusal or a failure.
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
