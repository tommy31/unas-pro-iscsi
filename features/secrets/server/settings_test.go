package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// validSettings returns settings that pass validation; each test changes one field.
func validSettings() settings {
	return settings{
		listen:           "127.0.0.1:16092",
		baoAddr:          "http://127.0.0.1:8200",
		baoTokenFile:     "/persistent/token",
		mount:            "kv",
		kubernetesFolder: "k8s",
		readRoles:        "owner",
	}
}

// TestValidate refuses each bad flag and accepts the good settings.
func TestValidate(t *testing.T) {
	tests := []struct {
		name   string
		change func(*settings)
		ok     bool
	}{
		{"good", func(*settings) {}, true},
		{"listen all interfaces", func(s *settings) { s.listen = "0.0.0.0:16092" }, false},
		{"listen without port", func(s *settings) { s.listen = "127.0.0.1" }, false},
		{"listen hostname", func(s *settings) { s.listen = "localhost:16092" }, false},
		{"bao https remote", func(s *settings) { s.baoAddr = "https://vault.lan:8200" }, true},
		{"bao http remote", func(s *settings) { s.baoAddr = "http://10.0.0.5:8200" }, false},
		{"bao localhost", func(s *settings) { s.baoAddr = "http://localhost:8200" }, true},
		{"bao path", func(s *settings) { s.baoAddr = "http://127.0.0.1:8200/v1" }, false},
		{"bao trailing slash", func(s *settings) { s.baoAddr = "http://127.0.0.1:8200/" }, true},
		{"bao query", func(s *settings) { s.baoAddr = "https://vault.lan?x=1" }, false},
		{"bao user", func(s *settings) { s.baoAddr = "http://u@127.0.0.1:8200" }, false},
		{"bao fragment", func(s *settings) { s.baoAddr = "https://vault.lan#f" }, false},
		{"bao scheme", func(s *settings) { s.baoAddr = "ftp://127.0.0.1" }, false},
		{"bao not a URL", func(s *settings) { s.baoAddr = "://bad" }, false},
		{"token file missing", func(s *settings) { s.baoTokenFile = "" }, false},
		{"mount bad", func(s *settings) { s.mount = "bad mount" }, false},
		{"mount empty", func(s *settings) { s.mount = "" }, false},
		{"folder traversal", func(s *settings) { s.kubernetesFolder = "../x" }, false},
		{"folder nested", func(s *settings) { s.kubernetesFolder = "a/b" }, true},
		{"roles empty", func(s *settings) { s.readRoles = "" }, false},
		{"roles empty entry", func(s *settings) { s.readRoles = "owner,,admin" }, false},
		{"roles two", func(s *settings) { s.readRoles = "owner,admin" }, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s := validSettings()
			tt.change(&s)
			if err := s.validate(); (err == nil) != tt.ok {
				t.Fatalf("validate = %v, want ok=%t", err, tt.ok)
			}
		})
	}
}

// TestLoopbackAddr accepts only loopback IPs with a port.
func TestLoopbackAddr(t *testing.T) {
	if err := loopbackAddr("[::1]:16092"); err != nil {
		t.Fatalf("IPv6 loopback refused: %v", err)
	}
	if err := loopbackAddr("10.0.0.1:16092"); err == nil {
		t.Fatal("private address accepted")
	}
}

// TestIsLoopbackHost accepts localhost and loopback IPs only.
func TestIsLoopbackHost(t *testing.T) {
	for host, want := range map[string]bool{"localhost": true, "127.0.0.9": true, "::1": true, "example.org": false, "": false} {
		if got := isLoopbackHost(host); got != want {
			t.Errorf("isLoopbackHost(%q) = %t, want %t", host, got, want)
		}
	}
}

// TestRoleList splits the roles and refuses an empty one.
func TestRoleList(t *testing.T) {
	roles, err := roleList("owner,admin")
	if err != nil || len(roles) != 2 || roles[1] != "admin" {
		t.Fatalf("roleList = %v, %v", roles, err)
	}
	if _, err := roleList(""); err == nil {
		t.Fatal("empty roles accepted")
	}
}

// TestLoadBaoToken checks the token file: regular, private, not empty, trimmed.
func TestLoadBaoToken(t *testing.T) {
	dir := t.TempDir()
	private := filepath.Join(dir, "token")
	if err := os.WriteFile(private, []byte("  s.secret-token \n"), 0o600); err != nil {
		t.Fatal(err)
	}
	open := filepath.Join(dir, "open")
	if err := os.WriteFile(open, []byte("s.x"), 0o644); err != nil {
		t.Fatal(err)
	}
	empty := filepath.Join(dir, "empty")
	if err := os.WriteFile(empty, []byte(" \n"), 0o600); err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name, path, want string
	}{
		{"private file", private, "s.secret-token"},
		{"missing", filepath.Join(dir, "none"), ""},
		{"directory", dir, ""},
		{"group readable", open, ""},
		{"empty", empty, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := loadBaoToken(tt.path)
			if (err == nil) != (tt.want != "") || got != tt.want {
				t.Fatalf("loadBaoToken = %q, %v; want %q", got, err, tt.want)
			}
			if err != nil && strings.Contains(err.Error(), "s.x") {
				t.Fatal("token text in error message")
			}
		})
	}
}
