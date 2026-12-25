package main

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
)

const (
	testVolume = "pvc-0a1b2c3d-1111-2222-3333-444455556666"
	testNode   = "iqn.2017-11.dev.talos:0123456789abcdef0123456789abcdef"
	otherNode  = "iqn.2017-11.dev.talos:00000000000000000000000000000001"
)

// TestClientRoundTrip checks every call of the contract against the fake NAS.
func TestClientRoundTrip(t *testing.T) {
	nas := newFakeNAS(t)
	client := nas.client(t)
	ctx := context.Background()

	created, err := client.createVolume(ctx, testVolume, volumeSpec{SizeBytes: 1 << 30, Thick: true})
	if err != nil {
		t.Fatalf("createVolume: %v", err)
	}
	if created.Name != testVolume || created.SizeBytes != 1<<30 || created.TargetIQN != "iqn.2026-12.lan.unas:"+testVolume || created.LUN != 0 {
		t.Fatalf("createVolume answered %+v", created)
	}
	if !nas.specs[testVolume].Thick {
		t.Fatalf("thick provisioning was not sent: %+v", nas.specs[testVolume])
	}
	allowed, err := client.addInitiator(ctx, testVolume, testNode)
	if err != nil || len(allowed.Initiators) != 1 || allowed.Initiators[0] != testNode {
		t.Fatalf("addInitiator: %+v, %v", allowed, err)
	}
	read, err := client.getVolume(ctx, testVolume)
	if err != nil || len(read.Initiators) != 1 {
		t.Fatalf("getVolume: %+v, %v", read, err)
	}
	if err := client.removeInitiator(ctx, testVolume, testNode); err != nil {
		t.Fatalf("removeInitiator: %v", err)
	}
	if err := client.deleteVolume(ctx, testVolume); err != nil {
		t.Fatalf("deleteVolume: %v", err)
	}
	if _, err := client.getVolume(ctx, testVolume); !nasCodeIs(err, codeNotFound) {
		t.Fatalf("getVolume after delete: %v, want %s", err, codeNotFound)
	}
}

// TestClientRefusals checks how each kind of failed answer is reported.
func TestClientRefusals(t *testing.T) {
	nas := newFakeNAS(t)
	client := nas.client(t)
	call := "GET /volumes/" + testVolume
	cases := []struct {
		name   string
		status int
		body   string
		code   string
	}{
		{"envelope", http.StatusServiceUnavailable, `{"err":{"code":"ErrUnavailable","msg":"LUN directory is not mounted"}}`, codeUnavailable},
		{"nginx page", http.StatusNotFound, "<html>404 Not Found</html>", codeNotTheAPI},
		{"empty envelope", http.StatusInternalServerError, `{"err":{}}`, codeNotTheAPI},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			nas.force(call, tc.status, tc.body)
			_, err := client.getVolume(context.Background(), testVolume)
			if !nasCodeIs(err, tc.code) {
				t.Fatalf("got %v, want code %s", err, tc.code)
			}
			if !strings.Contains(err.Error(), tc.code) {
				t.Fatalf("error %q does not name its code", err)
			}
		})
	}
	nas.force(call, http.StatusOK, "not json")
	if _, err := client.getVolume(context.Background(), testVolume); err == nil || !strings.Contains(err.Error(), "not the expected JSON") {
		t.Fatalf("a success that is not JSON must fail, got %v", err)
	}
}

// TestClientNeverFollowsRedirects checks that the token is not carried to
// another address.
func TestClientNeverFollowsRedirects(t *testing.T) {
	nas := newFakeNAS(t)
	client := nas.client(t)
	nas.force("GET /volumes/"+testVolume, http.StatusFound, "")
	_, err := client.getVolume(context.Background(), testVolume)
	if !nasCodeIs(err, codeNotTheAPI) {
		t.Fatalf("a redirect must be an error, got %v", err)
	}
	if nas.callCount() != 1 {
		t.Fatalf("the redirect was followed: %d calls", nas.callCount())
	}
}

// TestClientToken checks that a wrong token is refused and that the token is
// read again at each call.
func TestClientToken(t *testing.T) {
	nas := newFakeNAS(t)
	settings := nas.settings(t)
	client, err := newNASClient(settings)
	if err != nil {
		t.Fatalf("newNASClient: %v", err)
	}
	writeFile(t, settings.tokenFile, "wrong")
	if _, err := client.getVolume(context.Background(), testVolume); !nasCodeIs(err, codeForbidden) {
		t.Fatalf("wrong token: got %v, want %s", err, codeForbidden)
	}
	writeFile(t, settings.tokenFile, fakeToken)
	if _, err := client.getVolume(context.Background(), testVolume); !nasCodeIs(err, codeNotFound) {
		t.Fatalf("rotated token: got %v, want %s", err, codeNotFound)
	}
	writeFile(t, settings.tokenFile, " \n")
	if _, err := client.getVolume(context.Background(), testVolume); err == nil || !strings.Contains(err.Error(), "is empty") {
		t.Fatalf("empty token: got %v", err)
	}
}

// TestClientTLS checks that only the given authority and server name are trusted.
func TestClientTLS(t *testing.T) {
	nas := newFakeNAS(t)
	settings := nas.settings(t)

	// The certificate of httptest also names example.com.
	settings.serverName = "example.com"
	named, err := newNASClient(settings)
	if err != nil {
		t.Fatalf("newNASClient: %v", err)
	}
	if _, err := named.getVolume(context.Background(), testVolume); !nasCodeIs(err, codeNotFound) {
		t.Fatalf("server name override: got %v, want %s", err, codeNotFound)
	}
	settings.serverName = "unifi.local"
	wrong, err := newNASClient(settings)
	if err != nil {
		t.Fatalf("newNASClient: %v", err)
	}
	if _, err := wrong.getVolume(context.Background(), testVolume); err == nil || nasCodeIs(err, codeNotFound) {
		t.Fatalf("a certificate for another name must be refused, got %v", err)
	}
	if nas.callCount() != 1 {
		t.Fatalf("the token reached a server with the wrong name: %d calls", nas.callCount())
	}
}

// TestNewNASClientRejects checks the settings the client refuses to start with.
func TestNewNASClientRejects(t *testing.T) {
	nas := newFakeNAS(t)
	valid := nas.settings(t)
	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, "empty"), "")
	writeFile(t, filepath.Join(dir, "not-pem"), "hello")
	cases := []struct {
		name   string
		change func(*nasSettings)
		want   string
	}{
		{"http", func(s *nasSettings) { s.url = "http://192.168.1.106/unas-iscsi/csi/v1" }, "-nas-url"},
		{"no host", func(s *nasSettings) { s.url = "https:///x" }, "-nas-url"},
		{"query", func(s *nasSettings) { s.url += "?a=b" }, "-nas-url"},
		{"unparsable", func(s *nasSettings) { s.url = "https://%zz" }, "-nas-url"},
		{"missing ca", func(s *nasSettings) { s.caFile = filepath.Join(dir, "absent") }, "-nas-ca-file"},
		{"ca not pem", func(s *nasSettings) { s.caFile = filepath.Join(dir, "not-pem") }, "no PEM certificate"},
		{"missing token", func(s *nasSettings) { s.tokenFile = filepath.Join(dir, "absent") }, "-nas-token-file"},
		{"empty token", func(s *nasSettings) { s.tokenFile = filepath.Join(dir, "empty") }, "is empty"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			settings := valid
			tc.change(&settings)
			if _, err := newNASClient(settings); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("got %v, want an error about %q", err, tc.want)
			}
		})
	}
}

// TestClientUnreachable checks that a NAS that is down is an error, not a refusal.
func TestClientUnreachable(t *testing.T) {
	nas := newFakeNAS(t)
	client := nas.client(t)
	nas.server.Close()
	_, err := client.getVolume(context.Background(), testVolume)
	var refused *nasError
	if err == nil || errors.As(err, &refused) {
		t.Fatalf("got %v, want a network error", err)
	}
}
