package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"
	"time"
)

var (
	nonceInCSP  = regexp.MustCompile(`script-src 'nonce-([0-9a-f]{32})'`)
	ticketInput = regexp.MustCompile(`name="ticket" value="([^"]+)"`)
)

// TestFrameHeaders checks the exact CSP, the caching and sniffing headers, and a fresh nonce per answer.
func TestFrameHeaders(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	first := frameGet(h, ticketFor(t, h, "view", "demo"), "dark")
	second := frameGet(h, ticketFor(t, h, "view", "demo"), "light")
	if first.Code != http.StatusOK {
		t.Fatalf("view status %d", first.Code)
	}
	csp := first.Header().Get("Content-Security-Policy")
	m := nonceInCSP.FindStringSubmatch(csp)
	if m == nil {
		t.Fatalf("no nonce in CSP %q", csp)
	}
	nonce := m[1]
	if csp != fmt.Sprintf(frameCSP, nonce, nonce) {
		t.Fatalf("CSP = %q", csp)
	}
	wantHeaders := map[string]string{
		"X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
		"Cache-Control": "no-store", "Content-Type": "text/html; charset=utf-8",
	}
	for name, want := range wantHeaders {
		if got := first.Header().Get(name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
	if !strings.Contains(first.Body.String(), `<script nonce="`+nonce+`">`) || !strings.Contains(first.Body.String(), `data-theme="dark"`) {
		t.Fatal("page lacks its nonce or its theme")
	}
	if m2 := nonceInCSP.FindStringSubmatch(second.Header().Get("Content-Security-Policy")); m2 == nil || m2[1] == nonce {
		t.Fatal("nonce is not fresh per answer")
	}
}

// TestFrameViewEscapes checks that a value with markup cannot break out of the page.
func TestFrameViewEscapes(t *testing.T) {
	f := newFakeBao(t)
	f.put("tricky", map[string]any{"value": `</script><img src=x onerror=1>`})
	h, _ := newTestHandler(t, f)
	body := frameGet(h, ticketFor(t, h, "view", "tricky"), "light").Body.String()
	if strings.Contains(body, "<img src=x") {
		t.Fatal("markup reached the page unescaped")
	}
	if !strings.Contains(body, "&lt;/script&gt;&lt;img src=x onerror=1&gt;") {
		t.Fatal("value is not escaped in the page")
	}
}

// TestFrameViewShowsValue puts the value in the page hidden, behind the mask.
func TestFrameViewShowsValue(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	body := frameGet(h, ticketFor(t, h, "view", "demo"), "light").Body.String()
	if !strings.Contains(body, `<code class="real" hidden>`+markerValue+`</code>`) {
		t.Fatal("value not kept hidden in the page")
	}
	if strings.Count(body, `data-action="copy"`) != 1 {
		t.Fatal("expected one value row")
	}
	if !strings.Contains(body, `class="line"`) || !strings.Contains(body, `<span class="label">Value</span>`) {
		t.Fatal("the view is not drawn as one line named Value")
	}
	if strings.Contains(body, `class="name"`) || strings.Contains(body, ">demo<") {
		t.Fatal("the view repeats the name of the secret, which the panel already shows")
	}
}

// TestFrameRefusesOtherShapes refuses a secret not written from this page, naming its keys and no value.
func TestFrameRefusesOtherShapes(t *testing.T) {
	f := newFakeBao(t)
	f.put("legacy", map[string]any{"user": "SECRET-OTHER", "password": "SECRET-OTHER-2"})
	h, _ := newTestHandler(t, f)
	for _, action := range []string{"view", "edit"} {
		rec := frameGet(h, ticketFor(t, h, action, "legacy"), "light")
		body := rec.Body.String()
		if rec.Code != http.StatusConflict || !strings.Contains(body, "it holds the keys password, user") {
			t.Fatalf("%s: status %d body %.200s", action, rec.Code, body)
		}
		if strings.Contains(body, "SECRET-OTHER") {
			t.Fatalf("%s: a value reached the page", action)
		}
	}
}

// TestFrameTicketRules refuses a view frame that is spent, expired, not the user's, or without a valid theme.
func TestFrameTicketRules(t *testing.T) {
	h, clock := newTestHandler(t, seedDemo(t))
	spent := ticketFor(t, h, "view", "demo")
	frameGet(h, spent, "light")
	expiredPage := func(name string, rec *httptest.ResponseRecorder) {
		t.Helper()
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), expiredMessage) {
			t.Fatalf("%s: status %d body %.120s", name, rec.Code, rec.Body)
		}
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: expired page is cacheable", name)
		}
	}
	expiredPage("spent", frameGet(h, spent, "light"))

	other := ticketFor(t, h, "view", "demo")
	req := authed(http.MethodGet, apiPrefix+"frame?ticket="+other+"&theme=light", "")
	req.Header.Set("X-UserId", "bob")
	expiredPage("other user", deliver(h, req))

	late := ticketFor(t, h, "view", "demo")
	clock.now = clock.now.Add(ticketTTL)
	expiredPage("expired", frameGet(h, late, "light"))
	expiredPage("no ticket", frameGet(h, "", "light"))

	fresh := ticketFor(t, h, "view", "demo")
	if rec := frameGet(h, fresh, "blue"); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad theme status %d", rec.Code)
	}
}

// TestFrameViewSealed answers a view while the vault is sealed with the message of the failure.
func TestFrameViewSealed(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	ticket := ticketFor(t, h, "view", "demo")
	f.sealed = true
	rec := frameGet(h, ticket, "light")
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "the vault is sealed") {
		t.Fatalf("sealed view: %d %.160s", rec.Code, rec.Body)
	}
}

// TestFrameEditForm shows the value field of an existing secret: the value, no button, no ticket, and the
// field's form posts to frame/save. A missing secret cannot be edited.
func TestFrameEditForm(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	rec := frameGet(h, ticketFor(t, h, "edit", "demo"), "dark")
	body := rec.Body.String()
	if rec.Code != 200 || !strings.Contains(body, markerValue) || !strings.Contains(body, `action="frame/save"`) {
		t.Fatalf("edit existing: %d", rec.Code)
	}
	if ticketInput.MatchString(body) || strings.Contains(body, "<button") || strings.Contains(body, "<title") {
		t.Fatal("the value field holds a ticket, a button or a title")
	}
	if !strings.Contains(body, `<label class="label" for="value">Value*</label>`) {
		t.Fatal("the field is not labelled Value*, as the field Name* of the panel is")
	}
	if !strings.Contains(body, `class="field"`) {
		t.Fatal("the field page has no field class")
	}
	if rec := frameGet(h, ticketFor(t, h, "edit", "demo"), "light"); strings.Contains(rec.Body.String(), `data-event="refused"`) {
		t.Fatal("a fresh field says refused")
	}
	if rec := frameGet(h, ticketFor(t, h, "compose", ""), "light"); rec.Code != 200 || !strings.Contains(rec.Body.String(), `name="value"`) {
		t.Fatalf("compose: %d", rec.Code)
	}
}

// TestFrameEditMissingSecret refuses an edit of a secret that does not exist.
func TestFrameEditMissingSecret(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	rec := deliver(h, authedJSON(t, apiPrefix+"tickets", ticketRequest{Action: "edit", Name: "fresh"}))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("edit missing: %d", rec.Code)
	}
}

// TestFrameSaveTicketNeverDraws refuses a save ticket presented to the frame, like any unknown ticket.
func TestFrameSaveTicketNeverDraws(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	if rec := frameGet(h, ticketFor(t, h, "save", "demo"), "light"); rec.Code != http.StatusForbidden {
		t.Fatalf("save ticket on the frame: %d", rec.Code)
	}
}

// TestSaveMustBeNew creates a new secret with mustBeNew, and refuses a second create with the sentence
// and writes nothing.
func TestSaveMustBeNew(t *testing.T) {
	f := newFakeBao(t)
	h, _ := newTestHandler(t, f)
	first := mustBeNewTicket(t, h, "fresh")
	if rec := saveForm(h, first, "light", "one"); rec.Code != 200 || !strings.Contains(rec.Body.String(), `data-event="saved"`) {
		t.Fatalf("create: %d %.200s", rec.Code, rec.Body)
	}
	second := mustBeNewTicket(t, h, "fresh")
	rec := saveForm(h, second, "light", "two")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "a secret with this name already exists") {
		t.Fatalf("second create: %d %.200s", rec.Code, rec.Body)
	}
	if strings.Contains(rec.Body.String(), `data-event="saved"`) {
		t.Fatal("the refused create answered saved")
	}
	if f.versionCount("fresh") != 1 || f.latest("fresh")["value"] != "one" {
		t.Fatalf("refused create wrote: versions=%d", f.versionCount("fresh"))
	}
}

// mustBeNewTicket asks a save ticket with mustBeNew for name.
func mustBeNewTicket(t *testing.T, h http.Handler, name string) string {
	t.Helper()
	rec := deliver(h, authedJSON(t, apiPrefix+"tickets", ticketRequest{Action: "save", Name: name, MustBeNew: true}))
	var out ticketResponse
	decodeBody(t, rec, &out)
	return out.Ticket
}

// TestSaveFieldKeepsTypedValue redraws the field of a refused save with the typed value, the message and no ticket.
func TestSaveFieldKeepsTypedValue(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	rec := saveForm(h, ticketFor(t, h, "save", "demo"), "light", "")
	body := rec.Body.String()
	if rec.Code != 200 || !strings.Contains(body, "the value is empty") || !strings.Contains(body, `data-event="refused"`) {
		t.Fatalf("empty value: %d %.300s", rec.Code, body)
	}
	if ticketInput.MatchString(body) || strings.Contains(body, "<button") {
		t.Fatal("the redrawn field holds a ticket or a button")
	}
	rec = saveForm(h, ticketFor(t, h, "save", "demo"), "light", "typed-value")
	if !strings.Contains(rec.Body.String(), `data-event="saved"`) {
		t.Fatalf("valid save: %d", rec.Code)
	}
	f.sealed = true
	rec = saveForm(h, ticketFor(t, h, "save", "demo"), "light", "typed-value")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "the vault is sealed") || !strings.Contains(rec.Body.String(), "typed-value") {
		t.Fatalf("sealed save: %d %.200s", rec.Code, rec.Body)
	}
}

// TestFrameEditEscapesValue keeps markup of a stored value inside its textarea.
func TestFrameEditEscapesValue(t *testing.T) {
	f := newFakeBao(t)
	f.put("tricky", map[string]any{"value": "</textarea><script>alert(1)</script>"})
	h, _ := newTestHandler(t, f)
	rec := frameGet(h, ticketFor(t, h, "edit", "tricky"), "light")
	if strings.Contains(rec.Body.String(), "</textarea><script>") {
		t.Fatal("stored markup escaped its textarea")
	}
}

// TestSaveWritesExactValue writes exactly {"value": v} as one new version, journals it, and refuses a reuse.
func TestSaveWritesExactValue(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	out := captureJournal(t)
	ticket := ticketFor(t, h, "save", "demo")
	rec := saveForm(h, ticket, "dark", "new-value")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `data-event="saved"`) {
		t.Fatalf("save: %d %.200s", rec.Code, rec.Body)
	}
	if f.versionCount("demo") != 3 {
		t.Fatalf("versions = %d, want 3", f.versionCount("demo"))
	}
	if got := f.latest("demo"); len(got) != 1 || got["value"] != "new-value" {
		t.Fatalf("stored data = %v, want exactly {value: new-value}", got)
	}
	if !strings.Contains(out.String(), `INFO applied WRITE name="demo" keys=1 mustBeNew=false user="alice"`) {
		t.Fatalf("journal lacks the write: %s", out)
	}
	if strings.Contains(out.String(), "new-value") || strings.Contains(out.String(), ticket) {
		t.Fatal("a value or a ticket reached the journal")
	}
	if rec := saveForm(h, ticket, "dark", "again"); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), expiredMessage) {
		t.Fatalf("ticket reused: %d", rec.Code)
	}
}

// TestSaveIgnoresSessionHeaders takes the user from the ticket, whatever X-UserId and X-UserRole say.
func TestSaveIgnoresSessionHeaders(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	out := captureJournal(t)
	ticket := ticketFor(t, h, "save", "demo")
	form := url.Values{"ticket": {ticket}, "theme": {"light"}, "value": {"v2"}}
	req := httptest.NewRequest(http.MethodPost, apiPrefix+"frame/save", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("X-UserId", "bob")
	req.Header.Set("X-UserRole", "viewer")
	if rec := deliver(h, req); rec.Code != 200 {
		t.Fatalf("save with other headers: %d", rec.Code)
	}
	if !strings.Contains(out.String(), `user="alice"`) || strings.Contains(out.String(), `user="bob"`) {
		t.Fatalf("user not taken from the ticket: %s", out)
	}
}

// TestSaveMethod answers 405 with Allow: POST to every method but POST.
func TestSaveMethod(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	for _, method := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
		rec := deliver(h, httptest.NewRequest(method, apiPrefix+"frame/save", nil))
		if rec.Code != http.StatusMethodNotAllowed || rec.Header().Get("Allow") != http.MethodPost {
			t.Fatalf("%s: status %d allow %q", method, rec.Code, rec.Header().Get("Allow"))
		}
	}
}

// TestSaveRefusals refuses a view ticket, a bad theme, two values, and a form over 128 KiB.
func TestSaveRefusals(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	for _, action := range []string{"view", "compose", "edit"} {
		var ticket string
		if action == "compose" {
			ticket = ticketFor(t, h, action, "")
		} else {
			ticket = ticketFor(t, h, action, "demo")
		}
		if rec := saveForm(h, ticket, "light", "x"); rec.Code != http.StatusForbidden {
			t.Fatalf("%s ticket saved: %d", action, rec.Code)
		}
	}
	if rec := saveForm(h, "bogus", "", "x"); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), expiredMessage) {
		t.Fatalf("bad ticket without theme: %d", rec.Code)
	}
	view := ticketFor(t, h, "view", "demo")
	if rec := saveForm(h, view, "light", "x"); rec.Code != http.StatusForbidden {
		t.Fatalf("view ticket used to save: %d", rec.Code)
	}
	edit := ticketFor(t, h, "save", "demo")
	if rec := saveForm(h, edit, "pink", "x"); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad theme on save: %d", rec.Code)
	}
	two := ticketFor(t, h, "save", "demo")
	req := httptest.NewRequest(http.MethodPost, apiPrefix+"frame/save", strings.NewReader("ticket="+two+"&theme=light&value=a&value=b"))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if rec := deliver(h, req); rec.Code != 200 || !strings.Contains(rec.Body.String(), "exactly one value") {
		t.Fatalf("two values: %d", rec.Code)
	}
	big := ticketFor(t, h, "save", "demo")
	req = httptest.NewRequest(http.MethodPost, apiPrefix+"frame/save", strings.NewReader("ticket="+big+"&value="+strings.Repeat("a", maxSaveBody)))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if rec := deliver(h, req); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized form: %d", rec.Code)
	}
}

// TestSaveRefusalLimit answers 429 for the whole service once sixty refused tickets were presented this minute.
func TestSaveRefusalLimit(t *testing.T) {
	h, clock := newTestHandler(t, seedDemo(t))
	for i := range refusalsPerMinute {
		if rec := saveForm(h, fmt.Sprintf("bogus-%d", i), "light", "x"); rec.Code != http.StatusForbidden {
			t.Fatalf("refusal %d: %d", i, rec.Code)
		}
	}
	good := ticketFor(t, h, "save", "demo")
	rec := saveForm(h, good, "light", "x")
	if rec.Code != http.StatusTooManyRequests || !strings.Contains(rec.Body.String(), "too many refused views") {
		t.Fatalf("over the limit: %d %.160s", rec.Code, rec.Body)
	}
	clock.now = clock.now.Add(refusalWindow)
	if rec := saveForm(h, ticketFor(t, h, "save", "demo"), "light", "x"); rec.Code != 200 {
		t.Fatalf("after the minute: %d", rec.Code)
	}
}

// TestSaveExpiredTicket refuses a save made after the ticket expired.
func TestSaveExpiredTicket(t *testing.T) {
	h, clock := newTestHandler(t, seedDemo(t))
	ticket := ticketFor(t, h, "save", "demo")
	clock.now = clock.now.Add(61 * time.Second)
	if rec := saveForm(h, ticket, "light", "x"); rec.Code != http.StatusForbidden {
		t.Fatalf("expired save: %d", rec.Code)
	}
}

// TestSaveNewSecret creates a secret that did not exist before.
func TestSaveNewSecret(t *testing.T) {
	f := newFakeBao(t)
	h, _ := newTestHandler(t, f)
	if rec := saveForm(h, ticketFor(t, h, "save", "fresh"), "light", "1"); rec.Code != 200 {
		t.Fatalf("create: %d", rec.Code)
	}
	if f.versionCount("fresh") != 1 {
		t.Fatal("secret not created")
	}
}

// TestFrameLoadFailures answers a refused token on the edit frame with a message and no body of the vault.
func TestFrameLoadFailures(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	ticket := ticketFor(t, h, "edit", "demo")
	f.refuse = true
	rec := frameGet(h, ticket, "light")
	if rec.Code != http.StatusBadGateway || strings.Contains(rec.Body.String(), bodyMarker) {
		t.Fatalf("refused edit: %d %.200s", rec.Code, rec.Body)
	}
}
