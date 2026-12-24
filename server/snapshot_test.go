package main

import (
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

const (
	snapshotsPath = "ext/luns/serial-db1/snapshots"
	testSnapshot  = "20261224T120000Z"
	restoreBody   = `{"name":"db2","hostGroupIds":[]}`
)

// copyStart stands in for the reflink copy, which needs btrfs: it copies the
// first block of src, where the tests write, and gives dst the size of src.
func copyStart(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer out.Close()
	if _, err := io.CopyN(out, in, 4096); err != nil {
		return err
	}
	if err := out.Truncate(info.Size()); err != nil {
		return err
	}
	return out.Sync()
}

// writeStart writes text at the start of an image and keeps its size.
func writeStart(t *testing.T, file, text string) {
	t.Helper()
	f, err := os.OpenFile(file, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err := f.WriteAt([]byte(text), 0); err != nil {
		t.Fatal(err)
	}
	if err := f.Sync(); err != nil {
		t.Fatal(err)
	}
}

// readStart returns the first bytes of an image.
func readStart(t *testing.T, file string, length int) string {
	t.Helper()
	f, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	start := make([]byte, length)
	if _, err := io.ReadFull(f, start); err != nil {
		t.Fatal(err)
	}
	return string(start)
}

// snapshotSetup is a service with one LUN, db1, that holds "before".
func snapshotSetup(t *testing.T) writeSetup {
	t.Helper()
	s := newWriteSetup(t)
	if status, answer := s.send(t, http.MethodPost, "luns", lunBody, nil); status != http.StatusOK {
		t.Fatalf("create: %d %s", status, answer)
	}
	writeStart(t, filepath.Join(s.lunDir, "db1.img"), "before")
	return s
}

// TestSnapshotThenRestore checks that a snapshot keeps the data of its instant
// and comes back as a new LUN, while the original goes on.
func TestSnapshotThenRestore(t *testing.T) {
	s := snapshotSetup(t)
	image := filepath.Join(s.lunDir, "db1.img")
	want := `{"id":"` + testSnapshot + `","createdAt":"2026-12-24T12:00:00Z","sizeBytes":1000000000,"scheduled":false}`
	if status, answer := s.send(t, http.MethodPost, snapshotsPath, "", nil); status != http.StatusOK || answer != want {
		t.Fatalf("snapshot: got %d %s, want 200 %s", status, answer, want)
	}
	writeStart(t, image, "after!")
	if status, answer := s.send(t, http.MethodGet, snapshotsPath, "", nil); status != http.StatusOK || answer != `{"snapshots":[`+want+`]}` {
		t.Errorf("list: got %d %s", status, answer)
	}

	status, answer := s.send(t, http.MethodPost, snapshotsPath+"/"+testSnapshot+"/restore", restoreBody, nil)
	if status != http.StatusOK || !strings.Contains(answer, `"name":"db2"`) || !strings.Contains(answer, `"id":"serial-db2"`) {
		t.Fatalf("restore: got %d %s, want the new LUN", status, answer)
	}
	if got := readStart(t, filepath.Join(s.lunDir, "db2.img"), 6); got != "before" {
		t.Errorf("restored LUN holds %q, want the data of the snapshot", got)
	}
	if got := readStart(t, image, 6); got != "after!" {
		t.Errorf("original LUN holds %q after the restore, want it untouched", got)
	}
	if !reflect.DeepEqual(s.lio.ops, []string{"create_lun", "create_lun"}) {
		t.Errorf("sent %v", s.lio.ops)
	}
	if s.lio.params["write_back"] != true || s.lio.params["size"] != int64(1000000000) {
		t.Errorf("restored with %v, want the cache setting and the size of the original", s.lio.params)
	}
	if !strings.Contains(s.audit.String(), `"path":"`+apiPrefix+snapshotsPath+`"`) {
		t.Errorf("snapshot missing from the audit file: %s", s.audit.String())
	}
}

// TestSnapshotsProtectTheirLUN checks that a LUN is not deleted while it has
// snapshots, and is once they are gone.
func TestSnapshotsProtectTheirLUN(t *testing.T) {
	s := snapshotSetup(t)
	if status, answer := s.send(t, http.MethodPost, snapshotsPath, "", nil); status != http.StatusOK {
		t.Fatalf("snapshot: %d %s", status, answer)
	}
	if status, answer := s.send(t, http.MethodDelete, "luns/serial-db1", "", nil); status != http.StatusConflict || !strings.Contains(answer, "snapshot") {
		t.Errorf("delete with a snapshot: got %d %s, want 409", status, answer)
	}
	if status, answer := s.send(t, http.MethodDelete, snapshotsPath+"/"+testSnapshot, "", nil); status != http.StatusOK || answer != "{}" {
		t.Errorf("delete snapshot: got %d %s, want 200 {}", status, answer)
	}
	if status, answer := s.send(t, http.MethodGet, snapshotsPath, "", nil); answer != `{"snapshots":[]}` {
		t.Errorf("list after delete: got %d %s", status, answer)
	}
	if status, answer := s.send(t, http.MethodDelete, "luns/serial-db1", "", nil); status != http.StatusOK {
		t.Errorf("delete without snapshot: got %d %s, want 200", status, answer)
	}
}

// TestSnapshotRefusals checks every refused snapshot call, and that it changes nothing.
func TestSnapshotRefusals(t *testing.T) {
	one := snapshotsPath + "/" + testSnapshot
	viewer := map[string]string{"X-UserRole": "viewer"}
	cases := []struct {
		name, method, path, body string
		headers                  map[string]string
		status                   int
	}{
		{"second snapshot in one second", http.MethodPost, snapshotsPath, "", nil, http.StatusConflict},
		{"snapshot by a viewer", http.MethodPost, snapshotsPath, "", viewer, http.StatusForbidden},
		{"snapshot of an unknown LUN", http.MethodPost, "ext/luns/nope/snapshots", "", nil, http.StatusNotFound},
		{"snapshot of an image kept elsewhere", http.MethodPost, "ext/luns/" + testSerial + "/snapshots", "", nil, http.StatusConflict},
		{"delete with a bad identifier", http.MethodDelete, snapshotsPath + "/yesterday", "", nil, http.StatusBadRequest},
		{"delete an unknown snapshot", http.MethodDelete, snapshotsPath + "/20200101T000000Z", "", nil, http.StatusNotFound},
		{"delete by a viewer", http.MethodDelete, one, "", viewer, http.StatusForbidden},
		{"restore of an unknown LUN", http.MethodPost, "ext/luns/nope/snapshots/" + testSnapshot + "/restore", restoreBody, nil, http.StatusNotFound},
		{"restore an unknown snapshot", http.MethodPost, snapshotsPath + "/20200101T000000Z/restore", restoreBody, nil, http.StatusNotFound},
		{"restore without a body", http.MethodPost, one + "/restore", "", nil, http.StatusBadRequest},
		{"restore under a bad name", http.MethodPost, one + "/restore", `{"name":"../db2"}`, nil, http.StatusBadRequest},
		{"restore under a used name", http.MethodPost, one + "/restore", `{"name":"db1"}`, nil, http.StatusConflict},
		{"restore to an unknown host group", http.MethodPost, one + "/restore", `{"name":"db2","hostGroupIds":["nope"]}`, nil, http.StatusBadRequest},
	}
	s := snapshotSetup(t)
	if status, answer := s.send(t, http.MethodPost, snapshotsPath, "", nil); status != http.StatusOK {
		t.Fatalf("snapshot: %d %s", status, answer)
	}
	for _, c := range cases {
		if status, answer := s.send(t, c.method, c.path, c.body, c.headers); status != c.status {
			t.Errorf("%s: got %d %s, want %d", c.name, status, answer, c.status)
		}
	}
	if !reflect.DeepEqual(s.lio.ops, []string{"create_lun"}) || !reflect.DeepEqual(s.images(t), []string{snapshotDir, "db1.img"}) {
		t.Errorf("a refused call changed something: %v %v", s.lio.ops, s.images(t))
	}
	if status, answer := s.send(t, http.MethodGet, snapshotsPath, "", nil); strings.Count(answer, `"id"`) != 1 {
		t.Errorf("list after the refusals: got %d %s, want one snapshot", status, answer)
	}
}

// TestSnapshotNeedsRoom checks that no copy is made when the volume could not
// hold a rewrite of the data it shares.
func TestSnapshotNeedsRoom(t *testing.T) {
	s := snapshotSetup(t)
	s.wr.free = func(string) (int64, error) { return 1, nil }
	if status, answer := s.send(t, http.MethodPost, snapshotsPath, "", nil); status != http.StatusConflict || !strings.Contains(answer, "free space") {
		t.Errorf("snapshot on a full volume: got %d %s, want 409", status, answer)
	}
	s.wr.free = freeBytes
	if status, answer := s.send(t, http.MethodPost, snapshotsPath, "", nil); status != http.StatusOK {
		t.Fatalf("snapshot: %d %s", status, answer)
	}
	s.wr.free = func(string) (int64, error) { return 1, nil }
	status, answer := s.send(t, http.MethodPost, snapshotsPath+"/"+testSnapshot+"/restore", restoreBody, nil)
	if status != http.StatusConflict || !strings.Contains(answer, "free space") {
		t.Errorf("restore on a full volume: got %d %s, want 409", status, answer)
	}
	s.wr.free = func(string) (int64, error) { return 0, errors.New("volume gone") }
	if status, _ := s.send(t, http.MethodPost, snapshotsPath+"/"+testSnapshot+"/restore", restoreBody, nil); status != http.StatusInternalServerError {
		t.Errorf("unreadable free space: got %d, want 500", status)
	}
	if !reflect.DeepEqual(s.images(t), []string{snapshotDir, "db1.img"}) {
		t.Errorf("a refused restore left an image: %v", s.images(t))
	}
}

// TestRestoreLeavesNoImageOnFailure checks that a restore LIO refuses, or
// that cannot be copied, leaves nothing behind.
func TestRestoreLeavesNoImageOnFailure(t *testing.T) {
	s := snapshotSetup(t)
	if status, answer := s.send(t, http.MethodPost, snapshotsPath, "", nil); status != http.StatusOK {
		t.Fatalf("snapshot: %d %s", status, answer)
	}
	restore := snapshotsPath + "/" + testSnapshot + "/restore"
	s.lio.fail = "create_lun"
	if status, _ := s.send(t, http.MethodPost, restore, restoreBody, nil); status != http.StatusInternalServerError {
		t.Errorf("restore refused by LIO: got %d, want 500", status)
	}
	s.lio.fail = ""
	s.wr.clone = func(string, string) error { return errors.New("not a btrfs volume") }
	if status, _ := s.send(t, http.MethodPost, restore, restoreBody, nil); status != http.StatusInternalServerError {
		t.Errorf("restore that cannot be copied: got %d, want 500", status)
	}
	if status, _ := s.send(t, http.MethodPost, "ext/luns/serial-db1/snapshots", "", nil); status != http.StatusInternalServerError {
		t.Errorf("snapshot that cannot be copied: got %d, want 500", status)
	}
	if !reflect.DeepEqual(s.images(t), []string{snapshotDir, "db1.img"}) {
		t.Errorf("a failed restore left an image: %v", s.images(t))
	}
}

// TestSnapshotsAreListedWithoutWrites checks the list on a service that
// applies no change, and that it shows snapshot images only.
func TestSnapshotsAreListedWithoutWrites(t *testing.T) {
	root := fakeLIO(t)
	image, err := readTrimmed(filepath.Join(root, "core", "fileio_0", "vm1", "udev_path"))
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(filepath.Dir(image), snapshotDir, "vm1")
	for _, name := range []string{testSnapshot + ".img", "notes.txt", "copy-of-monday.img"} {
		put(t, filepath.Join(dir, name), "data")
	}
	srv, _ := testServer(t, root, oneNIC)
	path := apiPrefix + "ext/luns/" + testSerial + "/snapshots"
	want := `{"snapshots":[{"id":"` + testSnapshot + `","createdAt":"2026-12-24T12:00:00Z","sizeBytes":5,"scheduled":false}]}`
	if status, answer := do(t, srv, http.MethodGet, path, "", testUser); status != http.StatusOK || answer != want {
		t.Errorf("list: got %d %s, want 200 %s", status, answer, want)
	}
	if status, _ := do(t, srv, http.MethodGet, apiPrefix+"ext/luns/nope/snapshots", "", testUser); status != http.StatusNotFound {
		t.Errorf("unknown LUN: got %d, want 404", status)
	}
	if status, _ := do(t, srv, http.MethodPost, path, "", testUser); status != http.StatusNotImplemented {
		t.Errorf("snapshot without writes: got %d, want 501", status)
	}
	if err := os.Chmod(dir, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(dir, 0o700) })
	if status, _ := do(t, srv, http.MethodGet, path, "", testUser); os.Geteuid() != 0 && status != http.StatusInternalServerError {
		t.Errorf("unreadable snapshot directory: got %d, want 500", status)
	}
}

// TestReflinkCopy checks the copy where the volume allows it, and that a copy
// the volume refuses leaves no file: the real sharing is checked on the NAS.
func TestReflinkCopy(t *testing.T) {
	dir := t.TempDir()
	src, dst := filepath.Join(dir, "src.img"), filepath.Join(dir, "dst.img")
	put(t, src, "content")
	if err := reflinkCopy(filepath.Join(dir, "missing.img"), dst); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("missing source: got %v, want not exist", err)
	}
	if err := reflinkCopy(src, src); !errors.Is(err, os.ErrExist) {
		t.Errorf("existing destination: got %v, want exist", err)
	}
	if got := readStart(t, src, 7); got != "content" {
		t.Errorf("refused copy changed its destination: %q", got)
	}
	err := reflinkCopy(src, dst)
	_, statErr := os.Stat(dst)
	switch {
	case err == nil && readStart(t, dst, 7) != "content":
		t.Error("copy differs from its source")
	case err != nil && !errors.Is(statErr, os.ErrNotExist):
		t.Errorf("failed copy (%v) left a file behind: %v", err, statErr)
	}
}
