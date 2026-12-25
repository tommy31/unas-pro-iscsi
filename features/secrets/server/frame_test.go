package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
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
	first := frameGet(h, ticketFor(t, h, "view", "k8s/demo"), "dark")
	second := frameGet(h, ticketFor(t, h, "view", "k8s/demo"), "light")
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

// TestFrameViewEscapes checks that a value or a key with markup cannot break out of the page.
func TestFrameViewEscapes(t *testing.T) {
	f := newFakeBao(t)
	f.put("k8s/tricky", map[string]any{"x\"><script>alert(1)</script>": `</script><img src=x onerror=1>`})
	h, _ := newTestHandler(t, f)
	rec := frameGet(h, ticketFor(t, h, "view", "k8s/tricky"), "light")
	body := rec.Body.String()
	if strings.Contains(body, "<img src=x") || strings.Contains(body, `"><script>alert`) {
		t.Fatal("markup reached the page unescaped")
	}
	if !strings.Contains(body, "&lt;/script&gt;&lt;img src=x onerror=1&gt;") {
		t.Fatal("value is not escaped in the page")
	}
}

// TestFrameViewShowsValues puts the values in the page hidden, one row per key.
func TestFrameViewShowsValues(t *testing.T) {
	h, _ := newTestHandler(t, seedDemo(t))
	rec := frameGet(h, ticketFor(t, h, "view", "k8s/demo"), "light")
	body := rec.Body.String()
	if !strings.Contains(body, `<code class="real" hidden>`+markerValue+`-2</code>`) {
		t.Fatal("value not kept hidden in the page")
	}
	if strings.Count(body, `data-action="copy"`) != 2 {
		t.Fatal("expected one row per key")
	}
}

// TestFrameTicketRules refuses a view frame that is spent, expired, not the user's, or without a valid theme.
func TestFrameTicketRules(t *testing.T) {
	h, clock := newTestHandler(t, seedDemo(t))
	spent := ticketFor(t, h, "view", "k8s/demo")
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

	other := ticketFor(t, h, "view", "k8s/demo")
	req := authed(http.MethodGet, apiPrefix+"frame?ticket="+other+"&theme=light", "")
	req.Header.Set("X-UserId", "bob")
	expiredPage("other user", deliver(h, req))

	late := ticketFor(t, h, "view", "k8s/demo")
	clock.now = clock.now.Add(ticketTTL)
	expiredPage("expired", frameGet(h, late, "light"))

	expiredPage("no ticket", frameGet(h, "", "light"))

	fresh := ticketFor(t, h, "view", "k8s/demo")
	if rec := frameGet(h, fresh, "blue"); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad theme status %d", rec.Code)
	}
}

// TestFrameViewSealed answers a view while the vault is sealed with the message of the failure.
func TestFrameViewSealed(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	ticket := ticketFor(t, h, "view", "k8s/demo")
	f.sealed = true
	rec := frameGet(h, ticket, "light")
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "the vault is sealed") {
		t.Fatalf("sealed view: %d %.160s", rec.Code, rec.Body)
	}
}

// TestFrameEditForm shows the rows of an existing secret, a blank form for a new one, and a ticket for the POST.
func TestFrameEditForm(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	rec := frameGet(h, ticketFor(t, h, "edit", "k8s/demo"), "dark")
	body := rec.Body.String()
	if rec.Code != 200 || !strings.Contains(body, markerValue) || !strings.Contains(body, `value="password"`) {
		t.Fatalf("edit existing: %d", rec.Code)
	}
	if !ticketInput.MatchString(body) {
		t.Fatal("edit form has no ticket for its POST")
	}

	rec = frameGet(h, ticketFor(t, h, "edit", "k8s/new"), "light")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `name="key"`) {
		t.Fatalf("edit new path: %d", rec.Code)
	}
}

// TestFrameEditEscapesValues keeps markup of a stored value inside its textarea.
func TestFrameEditEscapesValues(t *testing.T) {
	f := newFakeBao(t)
	f.put("k8s/tricky", map[string]any{"k": "</textarea><script>alert(1)</script>"})
	h, _ := newTestHandler(t, f)
	rec := frameGet(h, ticketFor(t, h, "edit", "k8s/tricky"), "light")
	if strings.Contains(rec.Body.String(), "</textarea><script>") {
		t.Fatal("stored markup escaped its textarea")
	}
}

// TestFrameSaveWritesExactPairs writes exactly the pairs of the form as one new version, and journals it.
func TestFrameSaveWritesExactPairs(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	out := captureJournal(t)
	ticket := ticketFor(t, h, "edit", "k8s/demo")
	rec := framePost(h, ticket, "dark", "user", "bob", "token", "t1")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `data-event="saved"`) {
		t.Fatalf("save: %d %.200s", rec.Code, rec.Body)
	}
	if f.versionCount("k8s/demo") != 3 {
		t.Fatalf("versions = %d, want 3", f.versionCount("k8s/demo"))
	}
	if got := f.latest("k8s/demo"); len(got) != 2 || got["user"] != "bob" || got["token"] != "t1" {
		t.Fatalf("stored data = %v, want exactly the pairs sent", got)
	}
	if !strings.Contains(out.String(), `INFO applied WRITE path="k8s/demo" keys=2 user="alice"`) {
		t.Fatalf("journal lacks the write: %s", out)
	}
	if strings.Contains(out.String(), "t1") || strings.Contains(out.String(), ticket) {
		t.Fatal("a value or a ticket reached the journal")
	}
	if rec := framePost(h, ticket, "dark", "user", "x"); rec.Code != http.StatusForbidden {
		t.Fatalf("ticket reused: %d", rec.Code)
	}
}

// latest returns the data of the newest version of the secret at path, for assertions.
func (f *fakeBao) latest(path string) map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	versions := f.secrets[path].versions
	return versions[len(versions)-1]
}

// TestFrameSaveRedrawsOnError keeps what the person typed and issues a new ticket when a save is refused.
func TestFrameSaveRedrawsOnError(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	ticket := ticketFor(t, h, "edit", "k8s/demo")
	rec := framePost(h, ticket, "light", "bad key", "typed-value", "user", "bob")
	body := rec.Body.String()
	if rec.Code != 200 || !strings.Contains(body, "key &#34;bad key&#34;") || !strings.Contains(body, "typed-value") {
		t.Fatalf("invalid key: %d %.300s", rec.Code, body)
	}
	next := ticketInput.FindStringSubmatch(body)
	if next == nil || next[1] == ticket {
		t.Fatal("redrawn form has no new ticket")
	}
	if f.versionCount("k8s/demo") != 2 {
		t.Fatal("a refused save wrote a version")
	}

	f.sealed = true
	rec = framePost(h, next[1], "light", "user", "bob")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "the vault is sealed") {
		t.Fatalf("sealed save: %d %.200s", rec.Code, rec.Body)
	}
}

// TestFrameSaveRefusals refuses a view ticket, another user, a bad theme and an oversized form.
func TestFrameSaveRefusals(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	view := ticketFor(t, h, "view", "k8s/demo")
	if rec := framePost(h, view, "light", "user", "x"); rec.Code != http.StatusForbidden {
		t.Fatalf("view ticket used to save: %d", rec.Code)
	}
	edit := ticketFor(t, h, "edit", "k8s/demo")
	if rec := framePost(h, edit, "pink", "user", "x"); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad theme on save: %d", rec.Code)
	}
	req := authed(http.MethodPost, apiPrefix+"frame", "ticket="+edit+"&value="+strings.Repeat("a", maxFormBody))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if rec := deliver(h, req); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized form: %d", rec.Code)
	}
	other := ticketFor(t, h, "edit", "k8s/demo")
	req = authed(http.MethodPost, apiPrefix+"frame", "ticket="+other+"&theme=light&key=user&value=x")
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("X-UserId", "bob")
	if rec := deliver(h, req); rec.Code != http.StatusForbidden {
		t.Fatalf("other user saved: %d", rec.Code)
	}
}

// TestFrameSaveExpiredTicket refuses a save made after the ticket expired.
func TestFrameSaveExpiredTicket(t *testing.T) {
	h, clock := newTestHandler(t, seedDemo(t))
	ticket := ticketFor(t, h, "edit", "k8s/demo")
	clock.now = clock.now.Add(61 * time.Second)
	if rec := framePost(h, ticket, "light", "user", "x"); rec.Code != http.StatusForbidden {
		t.Fatalf("expired save: %d", rec.Code)
	}
}

// TestFrameSaveNewSecret creates a secret that did not exist before.
func TestFrameSaveNewSecret(t *testing.T) {
	f := newFakeBao(t)
	h, _ := newTestHandler(t, f)
	ticket := ticketFor(t, h, "edit", "k8s/fresh")
	if rec := framePost(h, ticket, "light", "a", "1"); rec.Code != 200 {
		t.Fatalf("create: %d", rec.Code)
	}
	if f.versionCount("k8s/fresh") != 1 {
		t.Fatal("secret not created")
	}
}

// TestFrameLoadFailures answers a missing vault or a refused token on the edit frame with a message.
func TestFrameLoadFailures(t *testing.T) {
	f := seedDemo(t)
	h, _ := newTestHandler(t, f)
	f.refuse = true
	rec := frameGet(h, ticketFor(t, h, "edit", "k8s/demo"), "light")
	if rec.Code != http.StatusBadGateway || strings.Contains(rec.Body.String(), bodyMarker) {
		t.Fatalf("refused edit: %d %.200s", rec.Code, rec.Body)
	}
	f.refuse = false
	h2, _ := newTestHandler(t, f)
	rec = frameGet(h2, ticketFor(t, h2, "edit", "k8s/demo"), "light")
	if rec.Code != 200 {
		t.Fatalf("edit after recovery: %d", rec.Code)
	}
}
