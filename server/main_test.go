package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	testUser   = "owner-id-123"
	testPool   = "11111111-2222-3333-4444-555555555555"
	testTarget = "iqn.2026-12.lan.unas:vm"
	testHost   = "iqn.2026-12.lan.example:node"
	testSerial = "c4430898-235d-4b30-94de-e84bceb2f7ef"
	imageSize  = 1 << 20
)

// fixedNow returns a constant time so that what depends on the clock is predictable.
func fixedNow() time.Time { return time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC) }

// journal collects what the service logs during a test: the lines systemd keeps on the NAS.
type journal struct {
	mu   sync.Mutex
	text bytes.Buffer
}

// Write adds what the logger sends.
func (j *journal) Write(p []byte) (int, error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.text.Write(p)
}

// String returns everything logged so far.
func (j *journal) String() string {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.text.String()
}

// applied counts the changes the service says it applied.
func (j *journal) applied() int { return strings.Count(j.String(), "INFO applied ") }

// captureJournal sends the log of the service to a journal until the test ends.
func captureJournal(t *testing.T) *journal {
	t.Helper()
	j, before := &journal{}, log.Writer()
	log.SetOutput(j)
	t.Cleanup(func() { log.SetOutput(before) })
	return j
}

// put writes one fake configfs attribute, creating its parent directories.
func put(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
}

// fakeLIO builds a configfs tree with one sparse LUN "vm1" exported by one
// target to one host without a session, and returns the root of the tree.
func fakeLIO(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	image := filepath.Join(t.TempDir(), "vm1.img")
	if err := os.WriteFile(image, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(image, imageSize); err != nil {
		t.Fatal(err)
	}
	store := filepath.Join(root, "core", "fileio_0", "vm1")
	put(t, filepath.Join(root, "core", "fileio_0", "hba_info"), "HBA Index: 1")
	put(t, filepath.Join(store, "udev_path"), image)
	put(t, filepath.Join(store, "wwn", "vpd_unit_serial"), serialPrefix+testSerial)
	put(t, filepath.Join(store, "attrib", "emulate_write_cache"), "0")

	tpg := filepath.Join(root, "iscsi", testTarget, portalGroup)
	put(t, filepath.Join(root, "iscsi", "discovery_auth", "enforce_discovery_auth"), "0")
	put(t, filepath.Join(tpg, "enable"), "1")
	put(t, filepath.Join(tpg, "param", "TargetAlias"), "VM hosts")
	put(t, filepath.Join(tpg, "attrib", "authentication"), "0")
	put(t, filepath.Join(tpg, "auth", "userid"), unsetAuth)
	put(t, filepath.Join(tpg, "lun", "lun_0", "alua_tg_pt_gp"), "")
	put(t, filepath.Join(tpg, "acls", testHost, "tag"), "linux")
	put(t, filepath.Join(tpg, "acls", testHost, "info"), noSessionPrefix+" for Initiator Endpoint: "+testHost)
	if err := os.MkdirAll(filepath.Join(tpg, "np", "0.0.0.0:3260"), 0o755); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(tpg, "lun", "lun_0", "ed8fd30b69")
	if err := os.Symlink("../../../../../../target/core/fileio_0/vm1", link); err != nil {
		t.Fatal(err)
	}
	return root
}

// testServer serves the API over a fake LIO tree and returns what it logs.
func testServer(t *testing.T, root string, nics func() (map[string][]net.IP, error)) (*httptest.Server, *journal) {
	t.Helper()
	out := captureJournal(t)
	a := api{readRoles: []string{"owner"}, lio: lioReader{root: root}, poolID: testPool, nics: nics, extents: fileExtents}
	srv := httptest.NewServer(newServer("127.0.0.1:0", a, nil).Handler)
	t.Cleanup(srv.Close)
	return srv, out
}

// oneNIC is the interface list of the UNAS: one port with one address.
func oneNIC() (map[string][]net.IP, error) {
	return map[string][]net.IP{"enp0s2": {net.ParseIP("192.168.1.106")}}, nil
}

// do sends one call as an authenticated user and returns status and body.
func do(t *testing.T, srv *httptest.Server, method, path, body, user string) (int, string) {
	t.Helper()
	req, err := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-Token", "secret-session-token")
	req.Header.Set("X-UserRole", "owner")
	if user != "" {
		req.Header.Set("X-UserId", user)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, strings.TrimSpace(string(raw))
}

// errCode extracts err.code from a body in the Drive error envelope.
func errCode(t *testing.T, body string) string {
	t.Helper()
	var payload struct {
		Err struct{ Msg, Code string } `json:"err"`
	}
	if err := json.Unmarshal([]byte(body), &payload); err != nil {
		t.Fatalf("body is not the error envelope: %v: %s", err, body)
	}
	return payload.Err.Code
}

// TestBackstoresReadsStorageObject checks every field read for a LUN image.
func TestBackstoresReadsStorageObject(t *testing.T) {
	stores, err := lioReader{root: fakeLIO(t)}.backstores()
	if err != nil {
		t.Fatal(err)
	}
	if len(stores) != 1 {
		t.Fatalf("got %d backstores, want 1", len(stores))
	}
	b := stores[0]
	if b.Name != "vm1" || b.Serial != testSerial || b.SizeBytes != imageSize || b.UsedBytes != 0 || b.WriteCache {
		t.Errorf("unexpected backstore %+v", b)
	}
}

// TestTargetsReadsPortalGroup checks every field read for a target.
func TestTargetsReadsPortalGroup(t *testing.T) {
	targets, err := lioReader{root: fakeLIO(t)}.targets()
	if err != nil {
		t.Fatal(err)
	}
	want := []target{{
		IQN: testTarget, Alias: "VM hosts", Enabled: true,
		Portals: []string{"0.0.0.0:3260"}, Backstores: []string{"vm1"},
		Initiators: []initiator{{IQN: testHost, Tag: "linux", Active: false}},
	}}
	if !reflect.DeepEqual(targets, want) {
		t.Errorf("got %+v\nwant %+v", targets, want)
	}
}

// TestLIOReadFailures checks that a broken tree is an error, never a partial list.
func TestLIOReadFailures(t *testing.T) {
	store := filepath.Join("core", "fileio_0", "vm1")
	tpg := filepath.Join("iscsi", testTarget, portalGroup)
	cases := map[string]func(t *testing.T, root string){
		"bad serial": func(t *testing.T, root string) {
			put(t, filepath.Join(root, store, "wwn", "vpd_unit_serial"), "garbage")
		},
		"no cache flag": func(t *testing.T, root string) {
			os.Remove(filepath.Join(root, store, "attrib", "emulate_write_cache"))
		},
		"no image":    func(t *testing.T, root string) { put(t, filepath.Join(root, store, "udev_path"), "/nonexistent.img") },
		"no enable":   func(t *testing.T, root string) { os.Remove(filepath.Join(root, tpg, "enable")) },
		"no alias":    func(t *testing.T, root string) { os.Remove(filepath.Join(root, tpg, "param", "TargetAlias")) },
		"no portals":  func(t *testing.T, root string) { os.RemoveAll(filepath.Join(root, tpg, "np")) },
		"no acl tag":  func(t *testing.T, root string) { os.Remove(filepath.Join(root, tpg, "acls", testHost, "tag")) },
		"no acl info": func(t *testing.T, root string) { os.Remove(filepath.Join(root, tpg, "acls", testHost, "info")) },
		"no iscsi":    func(t *testing.T, root string) { os.RemoveAll(filepath.Join(root, "iscsi")) },
	}
	for name, breakTree := range cases {
		t.Run(name, func(t *testing.T) {
			root := fakeLIO(t)
			breakTree(t, root)
			reader := lioReader{root: root}
			_, storeErr := reader.backstores()
			_, targetErr := reader.targets()
			if storeErr == nil && targetErr == nil {
				t.Error("broken tree was read without error")
			}
		})
	}
}

// TestListLUNs checks the document the Drive UI receives for the LUN table.
func TestListLUNs(t *testing.T) {
	srv, _ := testServer(t, fakeLIO(t), oneNIC)
	status, body := do(t, srv, http.MethodGet, "/api/v2/iscsi/luns", "", testUser)
	want := `{"luns":[{"id":"` + testSerial + `","name":"vm1","storagePoolId":"` + testPool + `",` +
		`"quota":0.001048576,"backstoreUsage":0,"provisionType":"thin","dataSync":"standard",` +
		`"compressionLevel":"disabled","hostGroupIds":["` + hostGroupID(testTarget) + `"],"activeHostInitiators":[]}]}`
	if status != http.StatusOK || body != want {
		t.Errorf("got %d\n%s\nwant 200\n%s", status, body, want)
	}
}

// TestToLUNReportsThickCachedAndInUse checks the derived fields of a LUN.
func TestToLUNReportsThickCachedAndInUse(t *testing.T) {
	b := backstore{Name: "vm1", Serial: testSerial, SizeBytes: 10, UsedBytes: 10, WriteCache: true}
	targets := []target{
		{IQN: testTarget, Backstores: []string{"vm1"}, Initiators: []initiator{{IQN: testHost, Active: true}}},
		{IQN: "iqn.other:x", Backstores: []string{"vm2"}, Initiators: []initiator{{IQN: "iqn.other:host", Active: true}}},
	}
	lun := toLUN(b, targets, testPool)
	if lun.ProvisionType != "thick" || lun.DataSync != "disabled" {
		t.Errorf("got %s/%s, want thick/disabled", lun.ProvisionType, lun.DataSync)
	}
	if !reflect.DeepEqual(lun.ActiveHostInitiators, []string{testHost}) || len(lun.HostGroupIDs) != 1 {
		t.Errorf("unexpected mapping %+v", lun)
	}
}

// TestListHostGroups checks the document the Drive UI receives for host groups.
func TestListHostGroups(t *testing.T) {
	srv, _ := testServer(t, fakeLIO(t), oneNIC)
	status, body := do(t, srv, http.MethodGet, "/api/v2/iscsi/host-groups", "", testUser)
	want := `{"hostGroups":[{"id":"` + hostGroupID(testTarget) + `","name":"VM hosts","targetIqn":"` + testTarget + `",` +
		`"enabled":true,"interfaces":[{"interfaceName":"enp0s2"}],"hostInitiators":[{"iqn":"` + testHost + `","os":"linux"}]}]}`
	if status != http.StatusOK || body != want {
		t.Errorf("got %d\n%s\nwant 200\n%s", status, body, want)
	}
}

// TestPortalInterfaces checks which interfaces a portal list reaches.
func TestPortalInterfaces(t *testing.T) {
	nics := map[string][]net.IP{"enp0s2": {net.ParseIP("192.168.1.106")}, "enp0s3": {net.ParseIP("10.0.0.5")}}
	cases := []struct {
		portals []string
		want    []string
	}{
		{[]string{"0.0.0.0:3260"}, []string{"enp0s2", "enp0s3"}},
		{[]string{"[::]:3260"}, []string{"enp0s2", "enp0s3"}},
		{[]string{"10.0.0.5:3260"}, []string{"enp0s3"}},
		{[]string{"172.16.0.1:3260", "not-a-portal", "host:3260"}, []string{}},
	}
	for _, c := range cases {
		if got := portalInterfaces(c.portals, nics); !reflect.DeepEqual(got, c.want) {
			t.Errorf("portalInterfaces(%v) = %v, want %v", c.portals, got, c.want)
		}
	}
}

// TestListsAnswer500WhenStateIsUnreadable checks that read failures are not hidden.
func TestListsAnswer500WhenStateIsUnreadable(t *testing.T) {
	failingNICs := func() (map[string][]net.IP, error) { return nil, errors.New("netlink refused") }
	noTargets := fakeLIO(t)
	os.RemoveAll(filepath.Join(noTargets, "iscsi"))
	noSerial := fakeLIO(t)
	os.Remove(filepath.Join(noSerial, "core", "fileio_0", "vm1", "wwn", "vpd_unit_serial"))
	cases := []struct {
		name, root, path string
		nics             func() (map[string][]net.IP, error)
	}{
		{"luns without backstores", noSerial, "/api/v2/iscsi/luns", oneNIC},
		{"luns without targets", noTargets, "/api/v2/iscsi/luns", oneNIC},
		{"host groups without targets", noTargets, "/api/v2/iscsi/host-groups", oneNIC},
		{"host groups without interfaces", fakeLIO(t), "/api/v2/iscsi/host-groups", failingNICs},
	}
	for _, c := range cases {
		srv, _ := testServer(t, c.root, c.nics)
		status, body := do(t, srv, http.MethodGet, c.path, "", testUser)
		if status != http.StatusInternalServerError || errCode(t, body) != "ErrInternal" {
			t.Errorf("%s: got %d %s, want 500 ErrInternal", c.name, status, body)
		}
	}
}

// TestSystemNICs checks that the real interface list can be read.
func TestSystemNICs(t *testing.T) {
	if _, err := systemNICs(); err != nil {
		t.Errorf("systemNICs: %v", err)
	}
}

// TestCallsAreRefused checks the calls the service rejects before it looks at them.
func TestCallsAreRefused(t *testing.T) {
	cases := []struct {
		name, method, path, body, user string
		status                         int
		code                           string
	}{
		{"no user", http.MethodGet, "/api/v2/iscsi/luns", "", "", http.StatusForbidden, "ErrForbidden"},
		{"method", http.MethodPut, "/api/v2/iscsi/luns", `{}`, testUser, http.StatusMethodNotAllowed, "ErrMethodNotAllowed"},
	}
	for _, c := range cases {
		srv, out := testServer(t, fakeLIO(t), oneNIC)
		status, body := do(t, srv, c.method, c.path, c.body, c.user)
		if status != c.status || errCode(t, body) != c.code {
			t.Errorf("%s: got %d %s, want %d %s", c.name, status, body, c.status, c.code)
		}
		if strings.Contains(out.String(), "unknown call") {
			t.Errorf("%s: refused call was logged as an unknown call: %s", c.name, out.String())
		}
	}
}

// TestUnknownCallsAnswer501AndKeepNoBody checks that a call the service does not know is refused, and
// that the journal keeps its method and path only: no body, no header.
func TestUnknownCallsAnswer501AndKeepNoBody(t *testing.T) {
	srv, out := testServer(t, fakeLIO(t), oneNIC)
	for _, body := range []string{`{"name":"vm2","quota":10}`, `{"name":`} {
		status, answer := do(t, srv, http.MethodPost, "/api/v2/iscsi/luns", body, testUser)
		if status != http.StatusNotImplemented || errCode(t, answer) != "ErrNotImplemented" {
			t.Fatalf("POST %s: got %d %s, want 501 ErrNotImplemented", body, status, answer)
		}
	}
	if status, _ := do(t, srv, http.MethodDelete, "/api/v2/iscsi/luns/"+testSerial, "", testUser); status != http.StatusNotImplemented {
		t.Fatalf("DELETE got %d, want 501", status)
	}
	logged := out.String()
	if strings.Count(logged, `INFO unknown call POST "/api/v2/iscsi/luns"`) != 2 || !strings.Contains(logged, "INFO unknown call DELETE") {
		t.Errorf("the journal must name the three calls: %s", logged)
	}
	for _, private := range []string{"vm2", "secret-session-token", testUser} {
		if strings.Contains(logged, private) {
			t.Errorf("%q was logged: %s", private, logged)
		}
	}
}

// TestHostGroupIDIsStableAndURLSafe checks the identifier derived from an IQN.
func TestHostGroupIDIsStableAndURLSafe(t *testing.T) {
	id := hostGroupID(testTarget)
	if id != hostGroupID(testTarget) || id == hostGroupID(testHost) || len(id) != 16 || strings.ContainsAny(id, ":/.") {
		t.Errorf("unexpected id %q", id)
	}
}

// TestLoopbackAddr checks that only loopback IP addresses are accepted.
func TestLoopbackAddr(t *testing.T) {
	cases := map[string]bool{
		"127.0.0.1:16090": true, "[::1]:16090": true, "0.0.0.0:16090": false,
		"192.168.1.106:16090": false, "localhost:16090": false, "no-port": false,
	}
	for addr, ok := range cases {
		if err := loopbackAddr(addr); (err == nil) != ok {
			t.Errorf("loopbackAddr(%q) error = %v, want ok = %v", addr, err, ok)
		}
	}
}

// validSettings returns settings the service accepts, on a free port.
func validSettings(t *testing.T) settings {
	t.Helper()
	return settings{
		addr:     "127.0.0.1:0",
		configfs: fakeLIO(t), poolID: testPool, readRoles: "owner",
	}
}

// TestRefusesRolesThatMayNotRead checks that only a reader role gets an answer, and that a refused call changes nothing.
func TestRefusesRolesThatMayNotRead(t *testing.T) {
	srv, logged := testServer(t, fakeLIO(t), oneNIC)
	paths := []string{"luns", "host-groups", "host-groups/unknown/chap", "luns/unknown/snapshots", "not-a-route"}
	for _, role := range []string{"viewer", "admin", ""} {
		for _, path := range paths {
			req, err := http.NewRequest(http.MethodGet, srv.URL+apiPrefix+path, nil)
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("X-UserId", "user-1")
			req.Header.Set("X-UserRole", role)
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if resp.StatusCode != http.StatusForbidden {
				t.Errorf("role %q on %s: got %d, want 403", role, path, resp.StatusCode)
			}
		}
	}
	if logged.applied() != 0 {
		t.Errorf("refused calls were applied: %s", logged)
	}
	if status, _ := do(t, srv, http.MethodGet, apiPrefix+"luns", "", "user-1"); status != http.StatusOK {
		t.Errorf("reader role: got %d, want 200", status)
	}
}

// TestRunRejectsBadSettings checks every setting the service refuses to start with.
func TestRunRejectsBadSettings(t *testing.T) {
	file := filepath.Join(t.TempDir(), "plain-file")
	put(t, file, "x")
	cases := map[string]func(s *settings){
		"not loopback":            func(s *settings) { s.addr = "0.0.0.0:16090" },
		"no reader role":          func(s *settings) { s.readRoles = "" },
		"writer that cannot read": func(s *settings) { s.writeRoles = "admin" },
		"pool id not a UUID":      func(s *settings) { s.poolID = "../etc" },
		"configfs missing":        func(s *settings) { s.configfs = filepath.Join(file, "missing") },
		"configfs not a dir":      func(s *settings) { s.configfs = file },
	}
	for name, breakSettings := range cases {
		s := validSettings(t)
		breakSettings(&s)
		if err := run(context.Background(), s); err == nil {
			t.Errorf("%s: run returned no error", name)
		}
	}
}

// TestRunReportsListenFailure checks that a busy port stops the service with an error.
func TestRunReportsListenFailure(t *testing.T) {
	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Close()
	s := validSettings(t)
	s.addr = busy.Addr().String()
	if err := run(context.Background(), s); err == nil {
		t.Error("run on a busy port returned no error")
	}
}

// TestRunStopsOnCancel checks that the service starts and shuts down when its context ends.
func TestRunStopsOnCancel(t *testing.T) {
	s := validSettings(t)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- run(ctx, s) }()
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("run: %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("run did not stop after cancel")
	}
}
