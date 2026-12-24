package main

import (
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

const (
	chapSecret = "s3cret-s3cret-42"
	chapOn     = `{"enabled":true,"username":"kube","secret":"` + chapSecret + `"}`
)

// chapPath is the CHAP call of the host group of the fake tree.
func chapPath() string { return "ext/host-groups/" + hostGroupID(testTarget) + "/chap" }

// setCHAP applies the change to the fake tree as LIO shows it afterwards.
func (f *fakeChanger) setCHAP(params map[string]any) {
	tpg := filepath.Join(f.root, "iscsi", params["iqn"].(string), portalGroup)
	required, user := "0", unsetAuth
	if params["enabled"].(bool) {
		required, user = "1", params["userid"].(string)
	}
	put(f.t, filepath.Join(tpg, "attrib", "authentication"), required)
	put(f.t, filepath.Join(tpg, "auth", "userid"), user)
}

// TestGetCHAP checks the setting read from LIO, and the answer for an unknown group.
func TestGetCHAP(t *testing.T) {
	root := fakeLIO(t)
	srv, _ := testServer(t, root, oneNIC)
	status, body := do(t, srv, http.MethodGet, apiPrefix+chapPath(), "", testUser)
	if status != http.StatusOK || body != `{"enabled":false,"username":""}` {
		t.Errorf("CHAP off: got %d %s", status, body)
	}
	tpg := filepath.Join(root, "iscsi", testTarget, portalGroup)
	put(t, filepath.Join(tpg, "attrib", "authentication"), "1")
	put(t, filepath.Join(tpg, "auth", "userid"), "kube")
	status, body = do(t, srv, http.MethodGet, apiPrefix+chapPath(), "", testUser)
	if status != http.StatusOK || body != `{"enabled":true,"username":"kube"}` {
		t.Errorf("CHAP on: got %d %s", status, body)
	}
	status, body = do(t, srv, http.MethodGet, apiPrefix+"ext/host-groups/0000000000000000/chap", "", testUser)
	if status != http.StatusNotFound || errCode(t, body) != "ErrNotFound" {
		t.Errorf("unknown group: got %d %s", status, body)
	}
}

// TestGetCHAPAnswers500WhenStateIsUnreadable checks that a broken LIO tree is not shown as "CHAP off".
func TestGetCHAPAnswers500WhenStateIsUnreadable(t *testing.T) {
	for _, missing := range []string{filepath.Join("attrib", "authentication"), filepath.Join("auth", "userid")} {
		root := fakeLIO(t)
		if err := os.Remove(filepath.Join(root, "iscsi", testTarget, portalGroup, missing)); err != nil {
			t.Fatal(err)
		}
		srv, _ := testServer(t, root, oneNIC)
		if status, body := do(t, srv, http.MethodGet, apiPrefix+chapPath(), "", testUser); status != http.StatusInternalServerError {
			t.Errorf("%s missing: got %d %s, want 500", missing, status, body)
		}
	}
}

// TestSetCHAP checks the change sent to LIO, the answer, and that the secret stays out of the audit file.
func TestSetCHAP(t *testing.T) {
	s := newWriteSetup(t)
	status, body := s.send(t, http.MethodPatch, chapPath(), chapOn, nil)
	if status != http.StatusOK || body != `{"enabled":true,"username":"kube"}` {
		t.Fatalf("enable: got %d %s", status, body)
	}
	want := map[string]any{"iqn": testTarget, "enabled": true, "userid": "kube", "password": chapSecret}
	if !reflect.DeepEqual(s.lio.ops, []string{"set_chap"}) || !reflect.DeepEqual(s.lio.params, want) {
		t.Errorf("sent %v %v, want set_chap %v", s.lio.ops, s.lio.params, want)
	}
	audit := s.audit.String()
	if strings.Contains(audit, chapSecret) || !strings.Contains(audit, `"secret":"`+redacted+`"`) || !strings.Contains(audit, `"username":"kube"`) {
		t.Errorf("audit line must keep the user name and hide the secret: %s", audit)
	}

	status, body = s.send(t, http.MethodPatch, chapPath(), `{"enabled":false,"username":"ignored","secret":"ignored"}`, nil)
	if status != http.StatusOK || body != `{"enabled":false,"username":""}` {
		t.Fatalf("disable: got %d %s", status, body)
	}
	if want := map[string]any{"iqn": testTarget, "enabled": false}; !reflect.DeepEqual(s.lio.params, want) {
		t.Errorf("sent %v, want %v", s.lio.params, want)
	}
}

// TestSetCHAPRefusals checks what is refused before LIO is touched, without repeating the secret.
func TestSetCHAPRefusals(t *testing.T) {
	cases := map[string]struct {
		path, body string
		status     int
	}{
		"not JSON object": {chapPath(), `[]`, http.StatusBadRequest},
		"wrong type":      {chapPath(), `{"enabled":"yes","secret":"` + chapSecret + `"}`, http.StatusBadRequest},
		"no user":         {chapPath(), `{"enabled":true,"username":"","secret":"` + chapSecret + `"}`, http.StatusBadRequest},
		"user with space": {chapPath(), `{"enabled":true,"username":"a b","secret":"` + chapSecret + `"}`, http.StatusBadRequest},
		"reserved user":   {chapPath(), `{"enabled":true,"username":"NULL","secret":"` + chapSecret + `"}`, http.StatusBadRequest},
		"short secret":    {chapPath(), `{"enabled":true,"username":"kube","secret":"short-one"}`, http.StatusBadRequest},
		"long secret":     {chapPath(), `{"enabled":true,"username":"kube","secret":"` + strings.Repeat("a", 33) + `"}`, http.StatusBadRequest},
		"quoted secret":   {chapPath(), `{"enabled":true,"username":"kube","secret":"with'quote-inside"}`, http.StatusBadRequest},
		"unknown group":   {"ext/host-groups/0000000000000000/chap", chapOn, http.StatusNotFound},
	}
	for name, c := range cases {
		s := newWriteSetup(t)
		status, body := s.send(t, http.MethodPatch, c.path, c.body, nil)
		if status != c.status || len(s.lio.ops) != 0 {
			t.Errorf("%s: got %d %s, sent %v, want %d and nothing sent", name, status, body, s.lio.ops, c.status)
		}
		if strings.Contains(body, chapSecret) || strings.Contains(s.audit.String(), chapSecret) {
			t.Errorf("%s: the secret leaked: answer %s, audit %s", name, body, s.audit.String())
		}
	}
}

// TestSetCHAPNeedsRoleAndCSRFToken checks that the CHAP change is guarded like every other change.
func TestSetCHAPNeedsRoleAndCSRFToken(t *testing.T) {
	for name, headers := range map[string]map[string]string{"other role": {"X-UserRole": "viewer"}, "wrong CSRF": {"X-Provided-Csrf-Token": "guess"}} {
		s := newWriteSetup(t)
		status, body := s.send(t, http.MethodPatch, chapPath(), chapOn, headers)
		if status != http.StatusForbidden || len(s.lio.ops) != 0 || s.audit.Len() != 0 {
			t.Errorf("%s: got %d %s, sent %v, want 403 and nothing sent or recorded", name, status, body, s.lio.ops)
		}
	}
}

// TestSetCHAPFailuresAreNotHidden checks the 500 answer when LIO refuses the change.
func TestSetCHAPFailuresAreNotHidden(t *testing.T) {
	s := newWriteSetup(t)
	s.lio.fail = "set_chap"
	if status, body := s.send(t, http.MethodPatch, chapPath(), chapOn, nil); status != http.StatusInternalServerError || strings.Contains(body, chapSecret) {
		t.Errorf("got %d %s, want 500 without the secret", status, body)
	}
}

// TestReadOnlyServiceNeverRecordsTheSecret checks that a read-only service refuses CHAP without writing the call down.
func TestReadOnlyServiceNeverRecordsTheSecret(t *testing.T) {
	srv, recorded := testServer(t, fakeLIO(t), oneNIC)
	status, body := do(t, srv, http.MethodPatch, apiPrefix+chapPath(), chapOn, testUser)
	if status != http.StatusNotImplemented || errCode(t, body) != "ErrNotImplemented" || recorded.Len() != 0 {
		t.Errorf("got %d %s, recorded %q, want 501 and nothing recorded", status, body, recorded.String())
	}
}

// TestWithoutSecret checks what the audit file keeps of a CHAP request.
func TestWithoutSecret(t *testing.T) {
	cases := map[string]string{
		chapOn:                              `{"enabled":true,"username":"kube","secret":"` + redacted + `"}`,
		`{"enabled":false}`:                 `{"enabled":false,"username":"","secret":""}`,
		`{"secret":["` + chapSecret + `"]}`: `"` + redacted + `"`,
	}
	for body, want := range cases {
		if got := string(withoutSecret([]byte(body))); got != want {
			t.Errorf("withoutSecret(%s) = %s, want %s", body, got, want)
		}
	}
}

// TestServeExtension checks that the script is served to authenticated users only, and never cached blindly.
func TestServeExtension(t *testing.T) {
	srv, _ := testServer(t, fakeLIO(t), oneNIC)
	req, err := http.NewRequest(http.MethodGet, srv.URL+apiPrefix+"ext/drive.js", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-UserId", testUser)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/javascript") || resp.Header.Get("Cache-Control") != "no-cache" {
		t.Errorf("got %d %v", resp.StatusCode, resp.Header)
	}
	if len(extensionScript) == 0 {
		t.Error("the extension script is empty")
	}
	if status, _ := do(t, srv, http.MethodGet, apiPrefix+"ext/drive.js", "", ""); status != http.StatusForbidden {
		t.Errorf("without a session: got %d, want 403", status)
	}
}
