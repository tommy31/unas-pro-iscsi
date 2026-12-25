package main

import (
	"strings"
	"testing"
)

// TestVolumeIDPattern checks the names the driver may send to the NAS or use in a path.
func TestVolumeIDPattern(t *testing.T) {
	accepted := []string{"pvc-0a1b2c3d-1111-2222-3333-444455556666", "pvc-a", "pvc-" + strings.Repeat("a", 59)}
	refused := []string{"", "pvc-", "pvc", "k8s-test", "PVC-a", "pvc-A", "pvc-a.b", "pvc-a/b", "pvc-a b", "pvc-../x", "pvc-a\n", " pvc-a", "pvc-" + strings.Repeat("a", 60), "pvc-a\x00"}
	for _, id := range accepted {
		if !volumeIDPattern.MatchString(id) {
			t.Errorf("%q must be accepted", id)
		}
	}
	for _, id := range refused {
		if volumeIDPattern.MatchString(id) {
			t.Errorf("%q must be refused", id)
		}
	}
}

// TestValidIQN checks the initiator and target names the driver passes to iscsiadm or to the NAS.
func TestValidIQN(t *testing.T) {
	accepted := []string{testNode, "iqn.2026-12.lan.unas:pvc-a", "iqn.2026-12.lan.unas"}
	refused := []string{"", "-U", "worker-0", "iqn.2026-12.lan.unas:x --logoutall", "iqn.2026-12.LAN.unas:x", "iqn.26-12.lan.unas:x", "iqn.2026-12.lan.unas:x/../y", "iqn.2026-12.lan.unas:" + strings.Repeat("a", 210)}
	for _, name := range accepted {
		if !validIQN(name) {
			t.Errorf("%q must be accepted", name)
		}
	}
	for _, name := range refused {
		if validIQN(name) {
			t.Errorf("%q must be refused", name)
		}
	}
}

// TestCheckPortal checks that a portal is exactly what udev will write in the name of the disk.
func TestCheckPortal(t *testing.T) {
	for _, portal := range []string{"192.168.1.106:3260", "10.0.0.1:1", "10.0.0.1:65535"} {
		if err := checkPortal(portal); err != nil {
			t.Errorf("%q must be accepted: %v", portal, err)
		}
	}
	refused := []string{"", "192.168.1.106", "192.168.1.106:", ":3260", "unas.lan:3260", "192.168.1.106:iscsi", "192.168.1.106:0", "192.168.1.106:65536",
		"192.168.1.106:03260", "192.168.01.106:3260", "[::1]:3260", "[::ffff:192.168.1.106]:3260", "192.168.1.106:3260 -o delete", "192.168.1.106:3260,1"}
	for _, portal := range refused {
		if err := checkPortal(portal); err == nil {
			t.Errorf("%q must be refused", portal)
		}
	}
}

// TestFileSystem checks the default file system and the ones the driver mounts.
func TestFileSystem(t *testing.T) {
	for asked, want := range map[string]string{"": "ext4", "ext4": "ext4", "xfs": "xfs"} {
		got, err := fileSystem(mountCapability(asked))
		if err != nil || got != want {
			t.Errorf("file system %q: got %q, %v, want %q", asked, got, err, want)
		}
	}
	if _, err := fileSystem(mountCapability("ext3")); err == nil {
		t.Error("ext3 must be refused")
	}
}

// TestInFlight checks that a volume is reserved by one operation at a time.
func TestInFlight(t *testing.T) {
	locks := newInFlight()
	if !locks.acquire("a") || locks.acquire("a") {
		t.Fatal("a volume must be acquired once")
	}
	if !locks.acquire("b") {
		t.Fatal("another volume must stay free")
	}
	locks.release("a")
	if !locks.acquire("a") {
		t.Fatal("a released volume must be free again")
	}
}
