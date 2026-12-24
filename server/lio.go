package main

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
)

const (
	serialPrefix    = "T10 VPD Unit Serial Number: "
	noSessionPrefix = "No active iSCSI Session"
	portalGroup     = "tpgt_1"
	unsetAuth       = "NULL" // what LIO shows for a CHAP attribute that holds nothing
)

// backstore is one fileio storage object of LIO, with the size of its image file.
type backstore struct {
	Name       string
	File       string
	Serial     string
	SizeBytes  int64
	UsedBytes  int64
	WriteCache bool
}

// initiator is one host allowed on a target, and whether it has a session open.
type initiator struct {
	IQN    string
	Tag    string
	Active bool
}

// target is one iSCSI target of LIO, read from its first portal group.
type target struct {
	IQN        string
	Alias      string
	Enabled    bool
	Portals    []string
	Backstores []string
	Initiators []initiator
	CHAP       bool
	CHAPUser   string
}

// lioReader reads the live LIO configuration from configfs. It never writes.
type lioReader struct{ root string }

// readTrimmed returns the content of a configfs attribute without its line end.
func readTrimmed(path string) (string, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(raw)), nil
}

// dirNames returns the sorted names of the sub-directories of dir.
func dirNames(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	names := []string{}
	for _, e := range entries {
		if e.IsDir() {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	return names, nil
}

// backstores lists every fileio storage object.
func (r lioReader) backstores() ([]backstore, error) {
	paths, err := filepath.Glob(filepath.Join(r.root, "core", "fileio_*", "*", "udev_path"))
	if err != nil {
		return nil, fmt.Errorf("list backstores: %w", err)
	}
	sort.Strings(paths)
	list := []backstore{}
	for _, p := range paths {
		b, err := readBackstore(filepath.Dir(p))
		if err != nil {
			return nil, fmt.Errorf("backstore %s: %w", filepath.Base(filepath.Dir(p)), err)
		}
		list = append(list, b)
	}
	return list, nil
}

// readBackstore reads one storage object and measures its image file.
func readBackstore(dir string) (backstore, error) {
	b := backstore{Name: filepath.Base(dir)}
	var err error
	if b.File, err = readTrimmed(filepath.Join(dir, "udev_path")); err != nil {
		return b, err
	}
	serial, err := readTrimmed(filepath.Join(dir, "wwn", "vpd_unit_serial"))
	if err != nil {
		return b, err
	}
	if !strings.HasPrefix(serial, serialPrefix) || len(serial) == len(serialPrefix) {
		return b, fmt.Errorf("unexpected unit serial %q", serial)
	}
	b.Serial = strings.TrimPrefix(serial, serialPrefix)
	cache, err := readTrimmed(filepath.Join(dir, "attrib", "emulate_write_cache"))
	if err != nil {
		return b, err
	}
	b.WriteCache = cache == "1"
	info, err := os.Stat(b.File)
	if err != nil {
		return b, fmt.Errorf("image file: %w", err)
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return b, fmt.Errorf("image file %s: no block count", b.File)
	}
	b.SizeBytes, b.UsedBytes = info.Size(), int64(stat.Blocks)*512
	return b, nil
}

// targets lists every iSCSI target.
func (r lioReader) targets() ([]target, error) {
	names, err := dirNames(filepath.Join(r.root, "iscsi"))
	if err != nil {
		return nil, fmt.Errorf("list targets: %w", err)
	}
	list := []target{}
	for _, name := range names {
		if name == "discovery_auth" {
			continue
		}
		t, err := readTarget(filepath.Join(r.root, "iscsi", name))
		if err != nil {
			return nil, fmt.Errorf("target %s: %w", name, err)
		}
		list = append(list, t)
	}
	return list, nil
}

// readTarget reads the first portal group of one target.
func readTarget(dir string) (target, error) {
	t := target{IQN: filepath.Base(dir)}
	tpg := filepath.Join(dir, portalGroup)
	enabled, err := readTrimmed(filepath.Join(tpg, "enable"))
	if err != nil {
		return t, err
	}
	t.Enabled = enabled == "1"
	if t.Alias, err = readTrimmed(filepath.Join(tpg, "param", "TargetAlias")); err != nil {
		return t, err
	}
	if t.Portals, err = dirNames(filepath.Join(tpg, "np")); err != nil {
		return t, err
	}
	if t.Backstores, err = mappedBackstores(tpg); err != nil {
		return t, err
	}
	if t.Initiators, err = readInitiators(filepath.Join(tpg, "acls")); err != nil {
		return t, err
	}
	t.CHAP, t.CHAPUser, err = readCHAP(tpg)
	return t, err
}

// readCHAP tells whether a portal group requires CHAP, and with which user
// name. The secret is never read.
func readCHAP(tpg string) (bool, string, error) {
	required, err := readTrimmed(filepath.Join(tpg, "attrib", "authentication"))
	if err != nil {
		return false, "", err
	}
	user, err := readTrimmed(filepath.Join(tpg, "auth", "userid"))
	if err != nil {
		return false, "", err
	}
	if user == unsetAuth {
		user = ""
	}
	return required == "1", user, nil
}

// mappedBackstores returns the names of the storage objects exported by a portal group.
func mappedBackstores(tpg string) ([]string, error) {
	links, err := filepath.Glob(filepath.Join(tpg, "lun", "lun_*", "*"))
	if err != nil {
		return nil, fmt.Errorf("list luns: %w", err)
	}
	names := []string{}
	for _, link := range links {
		dest, err := os.Readlink(link)
		if err != nil {
			continue // a lun directory also holds plain attribute files
		}
		names = append(names, filepath.Base(dest))
	}
	sort.Strings(names)
	return names, nil
}

// readInitiators reads the access list of a portal group.
func readInitiators(acls string) ([]initiator, error) {
	names, err := dirNames(acls)
	if err != nil {
		return nil, err
	}
	list := []initiator{}
	for _, name := range names {
		tag, err := readTrimmed(filepath.Join(acls, name, "tag"))
		if err != nil {
			return nil, err
		}
		info, err := readTrimmed(filepath.Join(acls, name, "info"))
		if err != nil {
			return nil, err
		}
		list = append(list, initiator{IQN: name, Tag: tag, Active: !strings.HasPrefix(info, noSessionPrefix)})
	}
	return list, nil
}
