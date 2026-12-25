package main

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"path/filepath"
	"strings"
)

// settings are the command-line options of the service.
type settings struct {
	listen       string
	baoAddr      string
	baoTokenFile string
	mount        string
	readRoles    string
	// keyFile is the key that opens the vault and restoreDir where an uploaded backup is left for the
	// root helper of the NAS. Both empty: the service offers no backup and no restore.
	keyFile    string
	restoreDir string
}

// validate rejects the settings the service cannot run with.
func (s settings) validate() error {
	if err := loopbackAddr(s.listen); err != nil {
		return err
	}
	if err := validBaoAddr(s.baoAddr); err != nil {
		return err
	}
	if s.baoTokenFile == "" {
		return errors.New("-bao-token-file is required")
	}
	if !mountPattern.MatchString(s.mount) {
		return fmt.Errorf("-mount %.64q: 1 to 63 letters, digits, '_' or '-', starting with a letter or digit", s.mount)
	}
	if _, err := roleList(s.readRoles); err != nil {
		return err
	}
	return s.validateBackup()
}

// validateBackup accepts -key-file and -restore-dir together or not at all, as absolute paths.
func (s settings) validateBackup() error {
	if (s.keyFile == "") != (s.restoreDir == "") {
		return errors.New("-key-file and -restore-dir go together: give both or none")
	}
	if s.keyFile != "" && (!filepath.IsAbs(s.keyFile) || !filepath.IsAbs(s.restoreDir)) {
		return errors.New("-key-file and -restore-dir must be absolute paths")
	}
	return nil
}

// loopbackAddr rejects a listen address that is not a loopback IP: the service
// trusts the X-UserId header, which only the local nginx may set.
func loopbackAddr(addr string) error {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("-listen %.64q: %w", addr, err)
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("-listen %.64q is not a loopback IP", addr)
	}
	return nil
}

// validBaoAddr accepts an https address, or an http address on the loopback, with no user, path or query.
func validBaoAddr(raw string) error {
	u, err := url.Parse(raw)
	if err != nil {
		return errors.New("-bao-addr is not a URL")
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return errors.New("-bao-addr must be a bare address: no user, path, query or fragment")
	}
	switch u.Scheme {
	case "https":
		return nil
	case "http":
		if isLoopbackHost(u.Hostname()) {
			return nil
		}
		return errors.New("-bao-addr over http must point to the loopback (127.0.0.1, ::1 or localhost)")
	}
	return fmt.Errorf("-bao-addr must start with https:// or http://, got scheme %.16q", u.Scheme)
}

// isLoopbackHost reports whether host is localhost or a loopback IP.
func isLoopbackHost(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// roleList splits the comma-separated roles of -read-roles; an empty role is refused.
func roleList(option string) ([]string, error) {
	roles := strings.Split(option, ",")
	for _, role := range roles {
		if role == "" {
			return nil, errors.New("-read-roles takes comma-separated roles, with no empty role")
		}
	}
	return roles, nil
}
