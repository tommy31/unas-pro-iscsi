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
	secondHost = "iqn.2026-12.lan.lab:h2"
	newSerial  = "serial-db1"
)

// storeLink returns the configfs link target of a fake storage object.
func (f *fakeChanger) storeLink(name string) string {
	f.t.Helper()
	matches, err := filepath.Glob(filepath.Join(f.root, "core", "fileio_*", name))
	if err != nil || len(matches) != 1 {
		f.t.Fatalf("storage object %s: found %v (%v)", name, matches, err)
	}
	return "../../../../../../target/core/" + filepath.Base(filepath.Dir(matches[0])) + "/" + name
}

// exports maps the storage objects a fake target exports to their LUN directory.
func (f *fakeChanger) exports(iqn string) map[string]string {
	f.t.Helper()
	links, err := filepath.Glob(filepath.Join(f.root, "iscsi", iqn, portalGroup, "lun", "lun_*", "*"))
	if err != nil {
		f.t.Fatal(err)
	}
	found := map[string]string{}
	for _, link := range links {
		if dest, err := os.Readlink(link); err == nil {
			found[filepath.Base(dest)] = filepath.Dir(link)
		}
	}
	return found
}

// setExport makes a fake target export a storage object, or stop exporting it.
func (f *fakeChanger) setExport(iqn, name string, wanted bool) {
	f.t.Helper()
	dir, exported := f.exports(iqn)[name]
	switch {
	case exported && !wanted:
		os.RemoveAll(dir)
	case !exported && wanted:
		link := filepath.Join(f.root, "iscsi", iqn, portalGroup, "lun", "lun_"+name, name)
		put(f.t, filepath.Join(filepath.Dir(link), "alua_tg_pt_gp"), "")
		if err := os.Symlink(f.storeLink(name), link); err != nil {
			f.t.Fatal(err)
		}
	}
}

// updateTarget applies an update_target change to the fake tree.
func (f *fakeChanger) updateTarget(params map[string]any) {
	f.t.Helper()
	iqn := params["iqn"].(string)
	tpg := filepath.Join(f.root, "iscsi", iqn, portalGroup)
	if alias, ok := params["alias"].(string); ok {
		put(f.t, filepath.Join(tpg, "param", "TargetAlias"), alias)
	}
	if enabled, ok := params["enabled"].(bool); ok {
		put(f.t, filepath.Join(tpg, "enable"), map[bool]string{true: "1", false: "0"}[enabled])
	}
	if hosts, ok := params["initiators"].([]map[string]string); ok {
		f.setHosts(filepath.Join(tpg, "acls"), hosts)
	}
	if names, ok := params["backstores"].([]string); ok {
		for name := range f.exports(iqn) {
			f.setExport(iqn, name, contains(names, name))
		}
		for _, name := range names {
			f.setExport(iqn, name, true)
		}
	}
}

// setHosts makes the fake ACL directory hold exactly the given hosts.
func (f *fakeChanger) setHosts(acls string, hosts []map[string]string) {
	f.t.Helper()
	entries, err := os.ReadDir(acls)
	if err != nil {
		f.t.Fatal(err)
	}
	for _, e := range entries {
		if !listsHost(hosts, e.Name()) {
			os.RemoveAll(filepath.Join(acls, e.Name()))
		}
	}
	for _, host := range hosts {
		put(f.t, filepath.Join(acls, host["iqn"], "tag"), host["tag"])
		info := filepath.Join(acls, host["iqn"], "info")
		if _, err := os.Stat(info); err != nil {
			put(f.t, info, noSessionPrefix+" for Initiator Endpoint: "+host["iqn"])
		}
	}
}

// updateLUN applies an update_lun change to the fake tree.
func (f *fakeChanger) updateLUN(params map[string]any) {
	f.t.Helper()
	entries, err := os.ReadDir(filepath.Join(f.root, "iscsi"))
	if err != nil {
		f.t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "iqn.") {
			f.setExport(e.Name(), params["name"].(string), contains(params["targets"].([]string), e.Name()))
		}
	}
}

// connect marks the test host as having a session open on the test target.
func (s writeSetup) connect(t *testing.T) {
	t.Helper()
	put(t, filepath.Join(s.lio.root, "iscsi", testTarget, portalGroup, "acls", testHost, "info"), "InitiatorName: "+testHost)
}

// TestUpdateHostGroup checks a rename with a new host and a new LUN, as the editor sends them.
func TestUpdateHostGroup(t *testing.T) {
	s := newWriteSetup(t)
	if status, answer := s.send(t, http.MethodPost, "luns", lunBody, nil); status != http.StatusOK {
		t.Fatalf("create: %d %s", status, answer)
	}
	body := `{"name":"Lab 2","lunIds":["` + testSerial + `","` + newSerial + `","` + newSerial + `"],"hostInitiators":[{"iqn":"` + testHost + `","os":"linux"},{"iqn":"` + secondHost + `","os":"macos"}]}`
	status, answer := s.send(t, http.MethodPatch, "host-groups/"+hostGroupID(testTarget), body, nil)
	if status != http.StatusOK || !strings.Contains(answer, `"name":"Lab 2"`) || !strings.Contains(answer, `{"iqn":"`+secondHost+`","os":"macos"}`) {
		t.Fatalf("got %d %s", status, answer)
	}
	want := map[string]any{
		"iqn": testTarget, "alias": "Lab 2", "backstores": []string{"vm1", "db1"},
		"initiators": []map[string]string{{"iqn": testHost, "tag": "linux"}, {"iqn": secondHost, "tag": "macos"}},
	}
	if !reflect.DeepEqual(s.lio.params, want) {
		t.Errorf("sent %v\nwant %v", s.lio.params, want)
	}
	_, luns := s.send(t, http.MethodGet, "luns", "", nil)
	if strings.Count(luns, `"hostGroupIds":["`+hostGroupID(testTarget)+`"]`) != 2 {
		t.Errorf("both LUNs should be exported by the group: %s", luns)
	}
	if !strings.Contains(s.journal.String(), "INFO applied PATCH ") {
		t.Errorf("the change is missing from the journal: %s", s.journal.String())
	}
}

// TestUpdateHostGroupSwitch checks that only the asked field reaches LIO.
func TestUpdateHostGroupSwitch(t *testing.T) {
	s := newWriteSetup(t)
	status, answer := s.send(t, http.MethodPatch, "host-groups/"+hostGroupID(testTarget), `{"enabled":false}`, nil)
	if status != http.StatusOK || !strings.Contains(answer, `"enabled":false`) {
		t.Fatalf("got %d %s", status, answer)
	}
	if want := map[string]any{"iqn": testTarget, "enabled": false}; !reflect.DeepEqual(s.lio.params, want) {
		t.Errorf("sent %v, want %v", s.lio.params, want)
	}
}

// TestUpdateWithNothingToChange checks that an unchanged or ignored field does not reach LIO.
func TestUpdateWithNothingToChange(t *testing.T) {
	s := newWriteSetup(t)
	calls := map[string]string{
		"host-groups/" + hostGroupID(testTarget): `{"name":"VM hosts","targetIqn":"` + testTarget + `","interfaces":[{"interfaceName":"enp0s2"}],"enabled":true}`,
		"luns/" + testSerial:                     `{"compressionLevel":"default","recordSize":"64K","name":"vm1","provisionType":"thin","dataSync":"standard"}`,
	}
	for path, body := range calls {
		if status, answer := s.send(t, http.MethodPatch, path, body, nil); status != http.StatusOK {
			t.Errorf("%s: got %d %s, want 200", path, status, answer)
		}
	}
	if len(s.lio.ops) != 0 {
		t.Errorf("nothing had to change, sent %v", s.lio.ops)
	}
}

// TestUpdateHostGroupRefusals checks that a bad patch reaches LIO in no case.
func TestUpdateHostGroupRefusals(t *testing.T) {
	s := newWriteSetup(t)
	if status, answer := s.send(t, http.MethodPost, "host-groups", groupBody, nil); status != http.StatusOK {
		t.Fatalf("create: %d %s", status, answer)
	}
	group := "host-groups/" + hostGroupID(testTarget)
	cases := []struct {
		name, path, body string
		want             int
	}{
		{"unknown group", "host-groups/nope", `{"enabled":false}`, http.StatusNotFound},
		{"wrong type", group, `{"name":5}`, http.StatusBadRequest},
		{"new IQN", group, `{"targetIqn":"iqn.2026-12.lan.unas:other"}`, http.StatusBadRequest},
		{"bad name", group, `{"name":"bad/name"}`, http.StatusBadRequest},
		{"name of another group", group, `{"name":"Lab"}`, http.StatusConflict},
		{"subset of interfaces", group, `{"interfaces":[]}`, http.StatusBadRequest},
		{"bad host IQN", group, `{"hostInitiators":[{"iqn":"not-an-iqn"}]}`, http.StatusBadRequest},
		{"unknown LUN", group, `{"lunIds":["nope"]}`, http.StatusBadRequest},
	}
	for _, c := range cases {
		if status, answer := s.send(t, http.MethodPatch, c.path, c.body, nil); status != c.want {
			t.Errorf("%s: got %d %s, want %d", c.name, status, answer, c.want)
		}
	}
	if !reflect.DeepEqual(s.lio.ops, []string{"create_target"}) {
		t.Errorf("a refused patch reached LIO: %v", s.lio.ops)
	}
}

// TestUpdateRefusedWhileInUse checks that no patch cuts off a connected host, and that additions still pass.
func TestUpdateRefusedWhileInUse(t *testing.T) {
	s := newWriteSetup(t)
	s.connect(t)
	group := "host-groups/" + hostGroupID(testTarget)
	cuts := map[string]string{
		`{"hostInitiators":[]}`: group,
		`{"lunIds":[]}`:         group,
		`{"enabled":false}`:     group,
		`{"hostGroupIds":[]}`:   "luns/" + testSerial,
	}
	for body, path := range cuts {
		status, answer := s.send(t, http.MethodPatch, path, body, nil)
		if status != http.StatusConflict || !strings.Contains(answer, testHost) {
			t.Errorf("%s %s: got %d %s, want 409 naming the host", path, body, status, answer)
		}
	}
	if len(s.lio.ops) != 0 {
		t.Fatalf("a connected host was cut off: %v", s.lio.ops)
	}
	body := `{"hostInitiators":[{"iqn":"` + testHost + `","os":"linux"},{"iqn":"` + secondHost + `"}]}`
	if status, answer := s.send(t, http.MethodPatch, group, body, nil); status != http.StatusOK || !strings.Contains(answer, secondHost) {
		t.Errorf("adding a host while in use: got %d %s, want 200", status, answer)
	}
}

// TestUpdateLUN checks that a LUN moves to the host groups asked for.
func TestUpdateLUN(t *testing.T) {
	s := newWriteSetup(t)
	if status, answer := s.send(t, http.MethodPost, "host-groups", groupBody, nil); status != http.StatusOK {
		t.Fatalf("create: %d %s", status, answer)
	}
	lab := hostGroupID(groupTarget)
	status, answer := s.send(t, http.MethodPatch, "luns/"+testSerial, `{"hostGroupIds":["`+lab+`","`+lab+`"]}`, nil)
	if status != http.StatusOK || !strings.Contains(answer, `"hostGroupIds":["`+lab+`"]`) {
		t.Fatalf("got %d %s", status, answer)
	}
	if want := map[string]any{"name": "vm1", "targets": []string{groupTarget}}; !reflect.DeepEqual(s.lio.params, want) {
		t.Errorf("sent %v, want %v", s.lio.params, want)
	}
}

// TestUpdateLUNRefusals checks that what is fixed at creation cannot be patched.
func TestUpdateLUNRefusals(t *testing.T) {
	s := newWriteSetup(t)
	cases := []struct {
		name, path, body string
		want             int
	}{
		{"unknown LUN", "luns/nope", `{"hostGroupIds":[]}`, http.StatusNotFound},
		{"wrong type", "luns/" + testSerial, `{"hostGroupIds":"all"}`, http.StatusBadRequest},
		{"rename", "luns/" + testSerial, `{"name":"other"}`, http.StatusBadRequest},
		{"resize", "luns/" + testSerial, `{"quota":20}`, http.StatusBadRequest},
		{"provisioning", "luns/" + testSerial, `{"provisionType":"thick"}`, http.StatusBadRequest},
		{"sync", "luns/" + testSerial, `{"dataSync":"disabled"}`, http.StatusBadRequest},
		{"unknown group", "luns/" + testSerial, `{"hostGroupIds":["nope"]}`, http.StatusBadRequest},
	}
	for _, c := range cases {
		if status, answer := s.send(t, http.MethodPatch, c.path, c.body, nil); status != c.want {
			t.Errorf("%s: got %d %s, want %d", c.name, status, answer, c.want)
		}
	}
	if len(s.lio.ops) != 0 {
		t.Errorf("a refused patch reached LIO: %v", s.lio.ops)
	}
}
