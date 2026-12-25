package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// metricsSetup is a fake LIO tree, the metrics read from it, and a clock
// the test moves.
type metricsSetup struct {
	root, dir string
	m         *metrics
	at        time.Time
}

// newMetricsSetup builds the metrics of the fake LIO tree: no extent in any
// file, and a volume of 1000 bytes with 400 free.
func newMetricsSetup(t *testing.T) *metricsSetup {
	t.Helper()
	s := &metricsSetup{root: fakeLIO(t), at: fixedNow()}
	image, err := readTrimmed(filepath.Join(s.root, "core", "fileio_0", "vm1", "udev_path"))
	if err != nil {
		t.Fatal(err)
	}
	s.dir = filepath.Dir(image)
	s.m = &metrics{
		lio:     lioReader{root: s.root},
		extents: func(context.Context, string) ([]extent, error) { return nil, nil },
		volume:  func(string) (uint64, uint64, error) { return 1000, 400, nil },
		now:     func() time.Time { return s.at },
	}
	return s
}

// session sets the counters of the session of a host on the test target.
func (s *metricsSetup) session(t *testing.T, host, read, write string) {
	t.Helper()
	stats := filepath.Join(s.root, "iscsi", testTarget, portalGroup, "acls", host, sessionStats)
	put(t, filepath.Join(stats, "txdata_octets"), read)
	put(t, filepath.Join(stats, "rxdata_octets"), write)
}

// step moves the clock and takes one sample.
func (s *metricsSetup) step(t *testing.T, elapsed time.Duration) {
	t.Helper()
	s.at = s.at.Add(elapsed)
	if err := s.m.sample(); err != nil {
		t.Fatal(err)
	}
}

// read asks the route for the metrics.
func (s *metricsSetup) read(t *testing.T) (int, metricsJSON) {
	t.Helper()
	a := api{lio: s.m.lio, poolID: testPool, nics: oneNIC, metrics: s.m}
	srv := httptest.NewServer(newServer("127.0.0.1:0", &recorder{out: &bytes.Buffer{}, now: fixedNow}, a, nil).Handler)
	defer srv.Close()
	status, body := do(t, srv, http.MethodGet, metricsRoute, "", testUser)
	var got metricsJSON
	if status == http.StatusOK {
		if err := json.Unmarshal([]byte(body), &got); err != nil {
			t.Fatalf("answer %q: %v", body, err)
		}
	}
	return status, got
}

// TestThroughputSamples checks the rate of each step: the first sample gives
// no point, a new session and a counter that went down count for nothing,
// and a closed session is left out.
func TestThroughputSamples(t *testing.T) {
	s := newMetricsSetup(t)
	s.session(t, testHost, "", "")
	s.step(t, sampleEvery)
	if len(s.m.points) != 0 {
		t.Fatalf("first sample: got %v, want no point", s.m.points)
	}
	s.session(t, testHost, "1000", "500")
	s.step(t, sampleEvery) // session just opened: nothing to compare with
	s.session(t, testHost, "6000", "1500")
	s.session(t, "iqn.2026-12.lan.example:other", "70000", "70000")
	s.step(t, sampleEvery)
	s.session(t, testHost, "100", "2500") // reconnected: the read counter restarted
	s.step(t, 10*time.Second)
	s.session(t, testHost, "", "")
	s.step(t, sampleEvery)
	want := []throughputPointJSON{
		{"2026-12-24T12:00:10Z", 0, 0},
		{"2026-12-24T12:00:15Z", 1000, 200},
		{"2026-12-24T12:00:25Z", 0, 100},
		{"2026-12-24T12:00:30Z", 0, 0},
	}
	if len(s.m.points) != len(want) {
		t.Fatalf("got %v, want %v", s.m.points, want)
	}
	for i, point := range s.m.points {
		if point != want[i] {
			t.Errorf("point %d: got %v, want %v", i, point, want[i])
		}
	}
}

// TestThroughputKeepsTenMinutes checks that the oldest points are dropped.
func TestThroughputKeepsTenMinutes(t *testing.T) {
	s := newMetricsSetup(t)
	for range samplePoints + 5 {
		s.step(t, sampleEvery)
	}
	_, got := s.read(t)
	points := got.Throughput.Points
	if len(points) != samplePoints || got.Throughput.IntervalSeconds != 5 {
		t.Fatalf("got %d points every %d s, want %d every 5 s", len(points), got.Throughput.IntervalSeconds, samplePoints)
	}
	if last := points[samplePoints-1].At; last != s.at.Format(time.RFC3339) {
		t.Errorf("last point at %s, want %s", last, s.at.Format(time.RFC3339))
	}
}

// TestSessionCounterFailures checks the counters the reader refuses, and
// those of a session that closes while it is read.
func TestSessionCounterFailures(t *testing.T) {
	s := newMetricsSetup(t)
	stats := filepath.Join(s.root, "iscsi", testTarget, portalGroup, "acls", testHost, sessionStats)
	s.session(t, testHost, "12", "many")
	if err := s.m.sample(); err == nil || !strings.Contains(err.Error(), "not a number of bytes") {
		t.Errorf("malformed counter: got %v", err)
	}
	s.session(t, testHost, "12", "")
	if found, err := s.m.lio.sessionCounters(); err != nil || len(found) != 0 {
		t.Errorf("session closed between the reads: got %v, %v", found, err)
	}
	// A directory in place of a counter cannot be read.
	if err := os.Remove(filepath.Join(stats, "rxdata_octets")); err != nil {
		t.Fatal(err)
	}
	if found, err := s.m.lio.sessionCounters(); err != nil || len(found) != 0 {
		t.Errorf("host removed between the reads: got %v, %v", found, err)
	}
	if err := os.Mkdir(filepath.Join(stats, "rxdata_octets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := s.m.lio.sessionCounters(); err == nil || !strings.Contains(err.Error(), "read the session counter") {
		t.Errorf("unreadable counter: got %v", err)
	}
	if _, err := (lioReader{root: "["}).sessionCounters(); err == nil {
		t.Error("malformed root: no error")
	}
}

// TestMetricsCountHostsOnce checks that a host of two host groups counts
// once, connected as soon as one of its sessions is open.
func TestMetricsCountHostsOnce(t *testing.T) {
	s := newMetricsSetup(t)
	second := filepath.Join(s.root, "iscsi", "iqn.2026-12.lan.unas:db", portalGroup)
	put(t, filepath.Join(second, "enable"), "1")
	put(t, filepath.Join(second, "param", "TargetAlias"), "DB hosts")
	for _, dir := range []string{"np", "lun"} {
		if err := os.MkdirAll(filepath.Join(second, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	put(t, filepath.Join(second, "acls", testHost, "tag"), "linux")
	put(t, filepath.Join(second, "acls", "iqn.2026-12.lan.example:idle", "tag"), "linux")
	put(t, filepath.Join(second, "attrib", "authentication"), "0")
	put(t, filepath.Join(second, "auth", "userid"), unsetAuth)
	put(t, filepath.Join(second, "acls", testHost, "info"), "InitiatorName: "+testHost)
	put(t, filepath.Join(second, "acls", "iqn.2026-12.lan.example:idle", "info"), noSessionPrefix)
	status, got := s.read(t)
	if status != http.StatusOK || got.Hosts != (hostsJSON{Connected: 1, Expected: 2}) {
		t.Errorf("got %d %+v, want 1 host connected of 2", status, got.Hosts)
	}
}

// TestMetricsSpace checks the space answered before and after a measure: an
// extent counts for the snapshots of a LUN only when nothing else holds it.
func TestMetricsSpace(t *testing.T) {
	s := newMetricsSetup(t)
	_, got := s.read(t)
	space := got.Space
	if space.SnapshotBytes != nil || space.SnapshotsMeasuredAt != "" || len(space.LUNs) != 1 || space.LUNs[0].SnapshotBytes != nil {
		t.Fatalf("before any measure: got %+v", space)
	}
	if space.LUNBytes != imageSize || *space.VolumeBytes != 1000 || *space.FreeBytes != 400 || space.LUNs[0].ID != testSerial {
		t.Errorf("sizes: got %+v", space)
	}
	places := map[string][]extent{
		"vm1.img":                             {{1000, 100, 60}},
		"other.img":                           {{3000, 30, 30}},
		".snapshots/vm1/a.img":                {{1000, 100, 100}, {2000, 70, 70}, {3000, 30, 30}, {4000, 5, 5}},
		".snapshots/vm1/b.img":                {{2000, 70, 10}, {5000, 8, 8}},
		".snapshots/db9/20261224T100000Z.img": {{4000, 5, 5}, {6000, 900, 900}},
	}
	for name := range places {
		put(t, filepath.Join(s.dir, name), "data")
	}
	put(t, filepath.Join(s.dir, ".snapshots", "vm1", "gone.img"), "data")
	s.m.extents = func(_ context.Context, path string) ([]extent, error) {
		rel, err := filepath.Rel(s.dir, path)
		if err != nil {
			return nil, err
		}
		if strings.HasSuffix(rel, "gone.img") {
			return nil, os.ErrNotExist
		}
		return places[rel], nil
	}
	if err := s.m.measureSpace(context.Background()); err != nil {
		t.Fatal(err)
	}
	_, got = s.read(t)
	space = got.Space
	if space.SnapshotBytes == nil || *space.SnapshotBytes != 78 || *space.LUNs[0].SnapshotBytes != 78 {
		t.Errorf("after the measure: got %+v, want 78 bytes (70 and 8)", space)
	}
	if space.SnapshotsMeasuredAt != "2026-12-24T12:00:00Z" || space.SnapshotsError != "" {
		t.Errorf("measure time: got %q, error %q", space.SnapshotsMeasuredAt, space.SnapshotsError)
	}
}

// TestMetricsSpaceFailures checks that a failed measure keeps the last
// figures and tells why, and that a volume that cannot be read is an error.
func TestMetricsSpaceFailures(t *testing.T) {
	s := newMetricsSetup(t)
	if err := s.m.measureSpace(context.Background()); err != nil {
		t.Fatal(err)
	}
	s.m.extents = func(context.Context, string) ([]extent, error) { return nil, errors.New("no btrfs here") }
	if err := s.m.measureSpace(context.Background()); err == nil {
		t.Fatal("failing extents: no error")
	}
	_, got := s.read(t)
	if got.Space.SnapshotsError != "no btrfs here" || got.Space.SnapshotBytes == nil {
		t.Errorf("failed measure: got %+v", got.Space)
	}
	s.m.extents = func(context.Context, string) ([]extent, error) { return make([]extent, maxMeasuredExtents+1), nil }
	if err := s.m.measureSpace(context.Background()); err == nil || !strings.Contains(err.Error(), "too many extents") {
		t.Errorf("too many extents: got %v", err)
	}
	// A file in place of the snapshot directories cannot be listed.
	put(t, filepath.Join(s.dir, snapshotDir), "x")
	if err := s.m.measureSpace(context.Background()); err == nil {
		t.Error("unreadable snapshot directory: no error")
	}
	s.m.volume = volumeSpace
	if _, _, err := volumeSpace(filepath.Join(s.dir, "missing")); err == nil {
		t.Error("missing directory: no error")
	}
	if status, _ := s.read(t); status != http.StatusOK {
		t.Errorf("real volume: got %d", status)
	}
	s.m.volume = func(string) (uint64, uint64, error) { return 0, 0, errors.New("gone") }
	if status, _ := s.read(t); status != http.StatusInternalServerError {
		t.Errorf("volume not read: got %d, want 500", status)
	}
}

// TestMetricsWithoutLIO checks the answers when configfs cannot be read,
// and that the route asks for a user.
func TestMetricsWithoutLIO(t *testing.T) {
	s := newMetricsSetup(t)
	a := api{lio: s.m.lio, poolID: testPool, nics: oneNIC, metrics: s.m}
	srv := httptest.NewServer(newServer("127.0.0.1:0", &recorder{out: &bytes.Buffer{}, now: fixedNow}, a, nil).Handler)
	defer srv.Close()
	if status, _ := do(t, srv, http.MethodGet, metricsRoute, "", ""); status != http.StatusForbidden {
		t.Errorf("no user: got %d, want 403", status)
	}
	// A file in place of the storage objects stops the space, then the measure.
	core := filepath.Join(s.root, "core", "fileio_0", "vm1", "udev_path")
	if err := os.Remove(core); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(core, 0o755); err != nil {
		t.Fatal(err)
	}
	if status, _ := s.read(t); status != http.StatusInternalServerError {
		t.Errorf("backstores not read: got %d, want 500", status)
	}
	if err := s.m.measureSpace(context.Background()); err == nil {
		t.Error("backstores not read: the measure gave no error")
	}
	s.m.lio = lioReader{root: filepath.Join(s.root, "core", "fileio_0", "hba_info")}
	if status, _ := s.read(t); status != http.StatusInternalServerError {
		t.Errorf("targets not read: got %d, want 500", status)
	}
}

// TestMetricsRunStops checks that the two loops work at once, log a failure
// that repeats without stopping, and end when their context does.
func TestMetricsRunStops(t *testing.T) {
	s := newMetricsSetup(t)
	s.session(t, testHost, "bad", "bad")
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.m.run(ctx, time.Millisecond, time.Millisecond)
	}()
	deadline := time.Now().Add(10 * time.Second)
	for measured := false; !measured; {
		if time.Now().After(deadline) {
			t.Fatal("no measure in 10 s")
		}
		time.Sleep(5 * time.Millisecond)
		s.m.mu.Lock()
		measured = !s.m.measuredAt.IsZero()
		s.m.mu.Unlock()
	}
	cancel()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("the loops did not stop after cancel")
	}
}
