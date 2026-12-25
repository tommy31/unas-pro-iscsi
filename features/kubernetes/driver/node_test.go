package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/container-storage-interface/spec/lib/go/csi"
	"google.golang.org/grpc/codes"
	"k8s.io/mount-utils"
	testingexec "k8s.io/utils/exec/testing"
)

// testNodeEnv is a node service over a fake host, with its directories.
type testNodeEnv struct {
	node    *nodeServer
	cmd     *fakeCommand
	mounts  *mount.FakeMounter
	staging string
	target  string
}

// newTestNode returns a node whose iscsiadm, mounts and mkfs are fakes, and
// whose disks are symbolic links in a temporary directory.
func newTestNode(t *testing.T) *testNodeEnv {
	t.Helper()
	dir := t.TempDir()
	admin, cmd := newTestISCSI()
	mounts := mount.NewFakeMounter(nil)
	node := &nodeServer{
		nodeID:     testNode,
		iscsi:      admin,
		mounter:    &mount.SafeFormatAndMount{Interface: mounts, Exec: &testingexec.FakeExec{DisableScripts: true}},
		stateDir:   filepath.Join(dir, "state"),
		deviceDir:  filepath.Join(dir, "by-path"),
		deviceWait: 300 * time.Millisecond,
		devicePoll: 10 * time.Millisecond,
		locks:      newInFlight(),
	}
	for _, sub := range []string{node.stateDir, node.deviceDir} {
		if err := os.Mkdir(sub, 0o700); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
	}
	return &testNodeEnv{node: node, cmd: cmd, mounts: mounts, staging: filepath.Join(dir, "globalmount"), target: filepath.Join(dir, "pod", "mount")}
}

// plugDisk makes the disk of a session appear, as udev does after a login.
func (e *testNodeEnv) plugDisk(t *testing.T, s session) string {
	t.Helper()
	disk := filepath.Join(filepath.Dir(e.node.deviceDir), "sdx")
	writeFile(t, disk, "")
	link := filepath.Join(e.node.deviceDir, fmt.Sprintf("ip-%s-iscsi-%s-lun-%d", s.Portal, s.TargetIQN, s.LUN))
	if err := os.Symlink(disk, link); err != nil {
		t.Fatalf("symlink: %v", err)
	}
	return disk
}

// stageRequestFor is a valid staging of the test volume.
func (e *testNodeEnv) stageRequestFor(fsType string, flags ...string) *csi.NodeStageVolumeRequest {
	return &csi.NodeStageVolumeRequest{
		VolumeId:          testVolume,
		StagingTargetPath: e.staging,
		VolumeCapability:  mountCapability(fsType, flags...),
		VolumeContext:     map[string]string{contextPortal: testSession.Portal, contextTargetIQN: testSession.TargetIQN, contextLUN: "0"},
	}
}

// mountAt returns the mount recorded on a path, and whether there is one.
func (e *testNodeEnv) mountAt(path string) (mount.MountPoint, bool) {
	points, _ := e.mounts.List()
	for _, point := range points {
		if point.Path == path {
			return point, true
		}
	}
	return mount.MountPoint{}, false
}

// stateExists reports whether the session of the test volume is recorded.
func (e *testNodeEnv) stateExists() bool {
	_, err := os.Stat(e.node.statePath(testVolume))
	return err == nil
}

// TestNodeStage checks a staging from login to mount, then its repetition.
func TestNodeStage(t *testing.T) {
	env := newTestNode(t)
	disk := env.plugDisk(t, testSession)
	ctx := context.Background()
	if _, err := env.node.NodeStageVolume(ctx, env.stageRequestFor("", "noatime")); err != nil {
		t.Fatalf("NodeStageVolume: %v", err)
	}
	want := []string{"-o new", "-o update -n node.startup -v manual", "--login"}
	if got := env.cmd.operations(); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("commands %v, want %v", got, want)
	}
	env.cmd.checkScoped(t, testSession)
	point, mounted := env.mountAt(env.staging)
	if !mounted || point.Device != disk || point.Type != "ext4" || !strings.Contains(strings.Join(point.Opts, ","), "noatime") {
		t.Fatalf("staging mount %+v (mounted: %t)", point, mounted)
	}
	recorded, found, err := env.node.loadState(testVolume)
	if err != nil || !found || recorded != testSession {
		t.Fatalf("state %+v, %t, %v", recorded, found, err)
	}
	if _, err := env.node.NodeStageVolume(ctx, env.stageRequestFor("")); err != nil {
		t.Fatalf("repeated NodeStageVolume: %v", err)
	}
	if got := env.cmd.operations(); len(got) != len(want) {
		t.Fatalf("a staged volume was logged in again: %v", got)
	}
}

// TestNodeStageAfterReboot checks that a volume recorded but no longer mounted
// is logged in and mounted again, as after a reboot of the node.
func TestNodeStageAfterReboot(t *testing.T) {
	env := newTestNode(t)
	env.plugDisk(t, testSession)
	if err := env.node.saveState(testVolume, testSession); err != nil {
		t.Fatalf("saveState: %v", err)
	}
	env.cmd.exits["--login"] = exitSessionExists
	if _, err := env.node.NodeStageVolume(context.Background(), env.stageRequestFor("xfs")); err != nil {
		t.Fatalf("NodeStageVolume: %v", err)
	}
	if point, mounted := env.mountAt(env.staging); !mounted || point.Type != "xfs" {
		t.Fatalf("staging mount %+v (mounted: %t)", point, mounted)
	}
}

// TestNodeStageWaitsForTheDisk checks that a disk udev names a moment after the login is found.
func TestNodeStageWaitsForTheDisk(t *testing.T) {
	env := newTestNode(t)
	plugged := make(chan struct{})
	go func() {
		defer close(plugged)
		time.Sleep(60 * time.Millisecond)
		env.plugDisk(t, testSession)
	}()
	_, err := env.node.NodeStageVolume(context.Background(), env.stageRequestFor("ext4"))
	<-plugged
	if err != nil {
		t.Fatalf("NodeStageVolume: %v", err)
	}
	if _, mounted := env.mountAt(env.staging); !mounted {
		t.Fatal("the disk was not mounted")
	}
}

// TestNodeStageDiskNeverAppears checks the deadline of the wait and that the
// session is closed again: the kubelet will not ask to unstage after this failure.
func TestNodeStageDiskNeverAppears(t *testing.T) {
	env := newTestNode(t)
	started := time.Now()
	_, err := env.node.NodeStageVolume(context.Background(), env.stageRequestFor("ext4"))
	wantCode(t, err, codes.Internal)
	if !strings.Contains(err.Error(), "did not appear") {
		t.Fatalf("error %q does not say what was awaited", err)
	}
	if waited := time.Since(started); waited < env.node.deviceWait || waited > 20*env.node.deviceWait {
		t.Fatalf("waited %s for a deadline of %s", waited, env.node.deviceWait)
	}
	want := []string{"-o new", "-o update -n node.startup -v manual", "--login", "--logout", "-o delete"}
	if got := env.cmd.operations(); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("commands %v, want %v", got, want)
	}
	env.cmd.checkScoped(t, testSession)
	if env.stateExists() {
		t.Fatal("the state of a staging that was rolled back remains")
	}
	if _, mounted := env.mountAt(env.staging); mounted {
		t.Fatal("something was mounted")
	}
}

// TestNodeStageCancelled checks that a cancelled call stops waiting but still closes the session.
func TestNodeStageCancelled(t *testing.T) {
	env := newTestNode(t)
	env.node.deviceWait = time.Minute
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	_, err := env.node.NodeStageVolume(ctx, env.stageRequestFor("ext4"))
	wantCode(t, err, codes.Internal)
	if got := env.cmd.operations(); got[len(got)-1] != "-o delete" {
		t.Fatalf("the session was not closed after the cancellation: %v", got)
	}
}

// TestNodeStageLoginFails checks a refused login and a rollback that fails too.
func TestNodeStageLoginFails(t *testing.T) {
	env := newTestNode(t)
	env.cmd.exits["--login"] = 24
	_, err := env.node.NodeStageVolume(context.Background(), env.stageRequestFor("ext4"))
	wantCode(t, err, codes.Internal)
	if !strings.Contains(err.Error(), "exit 24") || env.stateExists() {
		t.Fatalf("error %q, state kept: %t", err, env.stateExists())
	}

	env.cmd.exits["--logout"] = 1
	_, err = env.node.NodeStageVolume(context.Background(), env.stageRequestFor("ext4"))
	wantCode(t, err, codes.Internal)
	if !strings.Contains(err.Error(), "closing the session failed") || !env.stateExists() {
		t.Fatalf("error %q, state kept: %t: the record must remain while the session may be open", err, env.stateExists())
	}
}

// TestNodeStageMountFails checks that a disk that cannot be mounted is logged out.
func TestNodeStageMountFails(t *testing.T) {
	env := newTestNode(t)
	env.plugDisk(t, testSession)
	env.node.mounter.Interface = brokenMounter{env.mounts}
	_, err := env.node.NodeStageVolume(context.Background(), env.stageRequestFor("ext4"))
	wantCode(t, err, codes.Internal)
	if got := env.cmd.operations(); got[len(got)-1] != "-o delete" || env.stateExists() {
		t.Fatalf("no rollback after a failed mount: %v, state kept: %t", got, env.stateExists())
	}
	_, err = env.node.NodePublishVolume(context.Background(), env.publishRequest(false))
	wantCode(t, err, codes.Internal)
}

// TestNodeMountCheckFails checks that a path whose state cannot be read is
// reported before anything is logged in or mounted.
func TestNodeMountCheckFails(t *testing.T) {
	env := newTestNode(t)
	env.mounts.MountCheckErrors = map[string]error{env.staging: errors.New("stale handle"), env.target: errors.New("stale handle")}
	_, err := env.node.NodeStageVolume(context.Background(), env.stageRequestFor("ext4"))
	wantCode(t, err, codes.Internal)
	_, err = env.node.NodePublishVolume(context.Background(), env.publishRequest(false))
	wantCode(t, err, codes.Internal)
	if len(env.cmd.operations()) != 0 {
		t.Fatalf("commands ran although the path could not be checked: %v", env.cmd.operations())
	}
}

// brokenMounter fails every mount, as a disk with a damaged file system does.
type brokenMounter struct{ *mount.FakeMounter }

// MountSensitive refuses the mount of a disk.
func (brokenMounter) MountSensitive(string, string, string, []string, []string) error {
	return errors.New("wrong fs type, bad superblock")
}

// Mount refuses a bind mount.
func (brokenMounter) Mount(string, string, string, []string) error {
	return errors.New("mount point busy")
}

// TestNodeStageRejects checks that an invalid staging runs no command.
func TestNodeStageRejects(t *testing.T) {
	cases := []struct {
		name   string
		change func(*csi.NodeStageVolumeRequest)
	}{
		{"no volume", func(r *csi.NodeStageVolumeRequest) { r.VolumeId = "" }},
		{"path traversal", func(r *csi.NodeStageVolumeRequest) { r.VolumeId = "pvc-../../../etc/passwd" }},
		{"foreign volume", func(r *csi.NodeStageVolumeRequest) { r.VolumeId = "k8s-test" }},
		{"no staging path", func(r *csi.NodeStageVolumeRequest) { r.StagingTargetPath = "" }},
		{"relative staging path", func(r *csi.NodeStageVolumeRequest) { r.StagingTargetPath = "var/lib/kubelet" }},
		{"unclean staging path", func(r *csi.NodeStageVolumeRequest) { r.StagingTargetPath = "/var/lib/kubelet/../../etc" }},
		{"no capability", func(r *csi.NodeStageVolumeRequest) { r.VolumeCapability = nil }},
		{"block", func(r *csi.NodeStageVolumeRequest) { r.VolumeCapability = blockCapability() }},
		{"shared", func(r *csi.NodeStageVolumeRequest) { r.VolumeCapability = sharedCapability() }},
		{"no portal", func(r *csi.NodeStageVolumeRequest) { delete(r.VolumeContext, contextPortal) }},
		{"portal by name", func(r *csi.NodeStageVolumeRequest) { r.VolumeContext[contextPortal] = "unas.lan:3260" }},
		{"portal with option", func(r *csi.NodeStageVolumeRequest) { r.VolumeContext[contextPortal] = "192.168.1.106:3260 --logoutall" }},
		{"no target", func(r *csi.NodeStageVolumeRequest) { delete(r.VolumeContext, contextTargetIQN) }},
		{"target with option", func(r *csi.NodeStageVolumeRequest) {
			r.VolumeContext[contextTargetIQN] = "iqn.2026-12.lan.unas:x -o delete"
		}},
		{"target not an IQN", func(r *csi.NodeStageVolumeRequest) { r.VolumeContext[contextTargetIQN] = "-U" }},
		{"no lun", func(r *csi.NodeStageVolumeRequest) { delete(r.VolumeContext, contextLUN) }},
		{"lun not a number", func(r *csi.NodeStageVolumeRequest) { r.VolumeContext[contextLUN] = "0/../1" }},
		{"lun too large", func(r *csi.NodeStageVolumeRequest) { r.VolumeContext[contextLUN] = "256" }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestNode(t)
			req := env.stageRequestFor("ext4")
			tc.change(req)
			_, err := env.node.NodeStageVolume(context.Background(), req)
			wantCode(t, err, codes.InvalidArgument)
			if len(env.cmd.operations()) != 0 || env.stateExists() {
				t.Fatalf("an invalid request ran %v", env.cmd.operations())
			}
		})
	}
}

// TestNodeStageAnotherSession checks that a volume recorded on one target is
// not silently moved to another: its first session would never be closed.
func TestNodeStageAnotherSession(t *testing.T) {
	env := newTestNode(t)
	other := session{Portal: testPortal, TargetIQN: "iqn.2026-12.lan.unas:pvc-other", LUN: 0}
	if err := env.node.saveState(testVolume, other); err != nil {
		t.Fatalf("saveState: %v", err)
	}
	_, err := env.node.NodeStageVolume(context.Background(), env.stageRequestFor("ext4"))
	wantCode(t, err, codes.Internal)
	if !strings.Contains(err.Error(), "already staged") || len(env.cmd.operations()) != 0 {
		t.Fatalf("error %q, commands %v", err, env.cmd.operations())
	}
	if recorded, _, _ := env.node.loadState(testVolume); recorded != other {
		t.Fatalf("the record was replaced: %+v", recorded)
	}
}

// TestNodeUnstage checks an unstaging, its repetition and the session it closes.
func TestNodeUnstage(t *testing.T) {
	env := newTestNode(t)
	env.plugDisk(t, testSession)
	ctx := context.Background()
	if _, err := env.node.NodeStageVolume(ctx, env.stageRequestFor("ext4")); err != nil {
		t.Fatalf("NodeStageVolume: %v", err)
	}
	staged := len(env.cmd.operations())
	unstage := &csi.NodeUnstageVolumeRequest{VolumeId: testVolume, StagingTargetPath: env.staging}
	if _, err := env.node.NodeUnstageVolume(ctx, unstage); err != nil {
		t.Fatalf("NodeUnstageVolume: %v", err)
	}
	if got := env.cmd.operations()[staged:]; strings.Join(got, "|") != "--logout|-o delete" {
		t.Fatalf("commands %v", got)
	}
	env.cmd.checkScoped(t, testSession)
	if _, mounted := env.mountAt(env.staging); mounted || env.stateExists() {
		t.Fatalf("still mounted: %t, state kept: %t", mounted, env.stateExists())
	}
	closed := len(env.cmd.operations())
	if _, err := env.node.NodeUnstageVolume(ctx, unstage); err != nil {
		t.Fatalf("repeated NodeUnstageVolume: %v", err)
	}
	if len(env.cmd.operations()) != closed {
		t.Fatalf("a volume without record ran %v", env.cmd.operations()[closed:])
	}
}

// TestNodeUnstageFailures checks that the record is kept while the session may be open.
func TestNodeUnstageFailures(t *testing.T) {
	env := newTestNode(t)
	env.plugDisk(t, testSession)
	ctx := context.Background()
	if _, err := env.node.NodeStageVolume(ctx, env.stageRequestFor("ext4")); err != nil {
		t.Fatalf("NodeStageVolume: %v", err)
	}
	unstage := &csi.NodeUnstageVolumeRequest{VolumeId: testVolume, StagingTargetPath: env.staging}
	env.cmd.exits["--logout"] = 1
	_, err := env.node.NodeUnstageVolume(ctx, unstage)
	wantCode(t, err, codes.Internal)
	if !env.stateExists() {
		t.Fatal("the record was removed although the logout failed")
	}
	env.cmd.exits["--logout"] = exitNoObjects
	if _, err := env.node.NodeUnstageVolume(ctx, unstage); err != nil || env.stateExists() {
		t.Fatalf("retry of NodeUnstageVolume: %v, state kept: %t", err, env.stateExists())
	}

	writeFile(t, env.node.statePath(testVolume), "{not json")
	_, err = env.node.NodeUnstageVolume(ctx, unstage)
	wantCode(t, err, codes.Internal)
	writeFile(t, env.node.statePath(testVolume), `{"portal":"192.168.1.106:3260","targetIqn":"-U","lun":0}`)
	_, err = env.node.NodeUnstageVolume(ctx, unstage)
	wantCode(t, err, codes.Internal)
	if !strings.Contains(err.Error(), "damaged") {
		t.Fatalf("error %q does not say what to do", err)
	}

	_, err = env.node.NodeUnstageVolume(ctx, &csi.NodeUnstageVolumeRequest{VolumeId: "pvc-../x", StagingTargetPath: env.staging})
	wantCode(t, err, codes.InvalidArgument)
	_, err = env.node.NodeUnstageVolume(ctx, &csi.NodeUnstageVolumeRequest{VolumeId: testVolume})
	wantCode(t, err, codes.InvalidArgument)
}

// publishRequest binds the staged test volume into the directory of a pod.
func (e *testNodeEnv) publishRequest(readOnly bool) *csi.NodePublishVolumeRequest {
	return &csi.NodePublishVolumeRequest{
		VolumeId: testVolume, StagingTargetPath: e.staging, TargetPath: e.target,
		VolumeCapability: mountCapability("ext4"), Readonly: readOnly,
	}
}

// TestNodePublish checks the bind mount of a pod, read-only or not, and the way back.
func TestNodePublish(t *testing.T) {
	for _, readOnly := range []bool{false, true} {
		env := newTestNode(t)
		env.plugDisk(t, testSession)
		ctx := context.Background()
		if _, err := env.node.NodeStageVolume(ctx, env.stageRequestFor("ext4")); err != nil {
			t.Fatalf("NodeStageVolume: %v", err)
		}
		for attempt := 1; attempt <= 2; attempt++ {
			if _, err := env.node.NodePublishVolume(ctx, env.publishRequest(readOnly)); err != nil {
				t.Fatalf("NodePublishVolume, attempt %d: %v", attempt, err)
			}
		}
		point, mounted := env.mountAt(env.target)
		options := strings.Join(point.Opts, ",")
		if !mounted || !strings.Contains(options, "bind") || strings.Contains(options, "ro") != readOnly {
			t.Fatalf("target mount %+v (mounted: %t, read-only: %t)", point, mounted, readOnly)
		}
		if points, _ := env.mounts.List(); len(points) != 2 {
			t.Fatalf("a published volume was mounted again: %+v", points)
		}
		unpublish := &csi.NodeUnpublishVolumeRequest{VolumeId: testVolume, TargetPath: env.target}
		for attempt := 1; attempt <= 2; attempt++ {
			if _, err := env.node.NodeUnpublishVolume(ctx, unpublish); err != nil {
				t.Fatalf("NodeUnpublishVolume, attempt %d: %v", attempt, err)
			}
		}
		if _, err := os.Stat(env.target); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("the target path was not removed: %v", err)
		}
		if _, mounted := env.mountAt(env.staging); !mounted {
			t.Fatal("unpublishing a pod unmounted the staging path")
		}
	}
}

// TestNodePublishRejects checks the validation of the two pod calls.
func TestNodePublishRejects(t *testing.T) {
	env := newTestNode(t)
	ctx := context.Background()
	changes := map[string]func(*csi.NodePublishVolumeRequest){
		"foreign volume":  func(r *csi.NodePublishVolumeRequest) { r.VolumeId = "pvc-../x" },
		"no staging path": func(r *csi.NodePublishVolumeRequest) { r.StagingTargetPath = "" },
		"no target path":  func(r *csi.NodePublishVolumeRequest) { r.TargetPath = "" },
		"unclean target":  func(r *csi.NodePublishVolumeRequest) { r.TargetPath = "/var/lib/kubelet/pods/../../../etc" },
		"block":           func(r *csi.NodePublishVolumeRequest) { r.VolumeCapability = blockCapability() },
	}
	for name, change := range changes {
		t.Run(name, func(t *testing.T) {
			req := env.publishRequest(false)
			change(req)
			_, err := env.node.NodePublishVolume(ctx, req)
			wantCode(t, err, codes.InvalidArgument)
		})
	}
	_, err := env.node.NodeUnpublishVolume(ctx, &csi.NodeUnpublishVolumeRequest{VolumeId: "pvc-../x", TargetPath: env.target})
	wantCode(t, err, codes.InvalidArgument)
	_, err = env.node.NodeUnpublishVolume(ctx, &csi.NodeUnpublishVolumeRequest{VolumeId: testVolume, TargetPath: "relative"})
	wantCode(t, err, codes.InvalidArgument)
	if points, _ := env.mounts.List(); len(points) != 0 {
		t.Fatalf("an invalid request mounted %+v", points)
	}
}

// TestNodeOneOperationPerVolume checks that a call on a busy volume is told to retry.
func TestNodeOneOperationPerVolume(t *testing.T) {
	env := newTestNode(t)
	ctx := context.Background()
	env.node.locks.acquire(testVolume)
	_, err := env.node.NodeStageVolume(ctx, env.stageRequestFor("ext4"))
	wantCode(t, err, codes.Aborted)
	_, err = env.node.NodeUnstageVolume(ctx, &csi.NodeUnstageVolumeRequest{VolumeId: testVolume, StagingTargetPath: env.staging})
	wantCode(t, err, codes.Aborted)
	_, err = env.node.NodePublishVolume(ctx, env.publishRequest(false))
	wantCode(t, err, codes.Aborted)
	_, err = env.node.NodeUnpublishVolume(ctx, &csi.NodeUnpublishVolumeRequest{VolumeId: testVolume, TargetPath: env.target})
	wantCode(t, err, codes.Aborted)
	if len(env.cmd.operations()) != 0 {
		t.Fatalf("a busy volume ran %v", env.cmd.operations())
	}
}

// TestNodeIdentity checks that the node is known by the IQN of its initiator.
func TestNodeIdentity(t *testing.T) {
	env := newTestNode(t)
	info, err := env.node.NodeGetInfo(context.Background(), &csi.NodeGetInfoRequest{})
	if err != nil || info.GetNodeId() != testNode {
		t.Fatalf("NodeGetInfo: %+v, %v", info, err)
	}
	capabilities, err := env.node.NodeGetCapabilities(context.Background(), &csi.NodeGetCapabilitiesRequest{})
	if err != nil || len(capabilities.GetCapabilities()) != 1 || capabilities.GetCapabilities()[0].GetRpc().GetType() != csi.NodeServiceCapability_RPC_STAGE_UNSTAGE_VOLUME {
		t.Fatalf("NodeGetCapabilities: %+v, %v", capabilities, err)
	}
}

// TestNewNode checks that the node takes its identity from the host and
// refuses to start without one.
func TestNewNode(t *testing.T) {
	host := t.TempDir()
	settings := settings{chrootDir: host, initiatorNameFile: "/etc/iscsi/initiatorname.iscsi", iscsiadmPath: "/usr/local/sbin/iscsiadm", stateDir: filepath.Join(host, "state")}
	if _, err := newNode(settings); err == nil || !strings.Contains(err.Error(), "initiator name") {
		t.Fatalf("a host without initiator name: got %v", err)
	}
	if err := os.MkdirAll(filepath.Join(host, "etc", "iscsi"), 0o700); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	writeFile(t, filepath.Join(host, "etc", "iscsi", "initiatorname.iscsi"), "InitiatorName="+testNode+"\n")
	node, err := newNode(settings)
	if err != nil || node.nodeID != testNode || node.iscsi.chrootDir != host {
		t.Fatalf("newNode: %+v, %v", node, err)
	}
	if info, err := os.Stat(settings.stateDir); err != nil || !info.IsDir() {
		t.Fatalf("the state directory was not created: %v", err)
	}
	writeFile(t, filepath.Join(host, "blocked"), "")
	settings.stateDir = filepath.Join(host, "blocked", "state")
	if _, err := newNode(settings); err == nil || !strings.Contains(err.Error(), "-state-dir") {
		t.Fatalf("a state directory that cannot be created: got %v", err)
	}
}
