package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestSealStatus reads the seal state of the vault, and a stopped vault.
func TestSealStatus(t *testing.T) {
	f := newFakeBao(t)
	c := newBaoClient(f.server.URL, "kv", testBaoToken)
	info, err := c.SealStatus(context.Background())
	if err != nil || info.Sealed || info.Version != "2.7.4" {
		t.Fatalf("running vault: %+v, %v", info, err)
	}
	f.sealed = true
	if info, err := c.SealStatus(context.Background()); err != nil || !info.Sealed {
		t.Fatalf("sealed vault: %+v, %v", info, err)
	}
	stopped := newBaoClient(closedURL(t), "kv", testBaoToken)
	if _, err := stopped.SealStatus(context.Background()); !errors.Is(err, errStopped) {
		t.Fatalf("stopped vault: %v, want errStopped", err)
	}
}

// closedURL returns an address where nothing listens: a connection to it is refused.
func closedURL(t *testing.T) string {
	t.Helper()
	srv := httptest.NewServer(http.NotFoundHandler())
	url := srv.URL
	srv.Close()
	return url
}

// TestCallErrorMapping checks how each answer of OpenBao becomes an error of the service, without its body.
func TestCallErrorMapping(t *testing.T) {
	tests := []struct {
		name   string
		status int
		want   error
	}{
		{"forbidden", http.StatusForbidden, errRefused},
		{"not found", http.StatusNotFound, errNotFound},
		{"sealed", http.StatusServiceUnavailable, errSealed},
		{"server error", http.StatusInternalServerError, errFailed},
		{"redirect not followed", http.StatusFound, errFailed},
		{"teapot", http.StatusTeapot, errFailed},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Location", "/v1/kv/data/elsewhere")
				writeRaw(w, tt.status)
			}))
			t.Cleanup(srv.Close)
			_, err := newBaoClient(srv.URL, "kv", testBaoToken).Read(context.Background(), "k8s/demo")
			if !errors.Is(err, tt.want) {
				t.Fatalf("Read = %v, want %v", err, tt.want)
			}
			if strings.Contains(err.Error(), bodyMarker) {
				t.Fatal("raw OpenBao body reached the error")
			}
		})
	}
}

// TestRedirectNotFollowed checks that a redirect is answered as it is, never followed to another route.
func TestRedirectNotFollowed(t *testing.T) {
	hits := 0
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits++ }))
	t.Cleanup(target.Close)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusFound)
	}))
	t.Cleanup(srv.Close)
	if _, err := newBaoClient(srv.URL, "kv", testBaoToken).Metadata(context.Background(), "k8s/demo"); !errors.Is(err, errFailed) {
		t.Fatalf("Metadata = %v, want errFailed", err)
	}
	if hits != 0 {
		t.Fatalf("redirect followed %d times", hits)
	}
}

// TestOversizedAnswer refuses an answer above 1 MiB.
func TestOversizedAnswer(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"data":"` + strings.Repeat("x", maxBaoBytes) + `"}`))
	}))
	t.Cleanup(srv.Close)
	if _, err := newBaoClient(srv.URL, "kv", testBaoToken).SealStatus(context.Background()); !errors.Is(err, errFailed) {
		t.Fatalf("SealStatus = %v, want errFailed", err)
	}
}

// TestMalformedAnswers refuses answers of the wrong shape, and names no part of them.
func TestMalformedAnswers(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`not json ` + bodyMarker))
	}))
	t.Cleanup(srv.Close)
	c := newBaoClient(srv.URL, "kv", testBaoToken)
	if _, err := c.SealStatus(context.Background()); !errors.Is(err, errFailed) {
		t.Fatalf("seal status = %v", err)
	}
	if _, err := c.List(context.Background(), "k8s/"); !errors.Is(err, errFailed) {
		t.Fatalf("list = %v", err)
	}
	if _, err := c.Read(context.Background(), "k8s/demo"); !errors.Is(err, errFailed) || strings.Contains(err.Error(), bodyMarker) {
		t.Fatalf("read = %v", err)
	}
	if _, err := c.Metadata(context.Background(), "k8s/demo"); !errors.Is(err, errFailed) {
		t.Fatalf("metadata = %v", err)
	}
}

// TestListMissingFolder answers a folder with no secret as empty, not as an error.
func TestListMissingFolder(t *testing.T) {
	f := newFakeBao(t)
	keys, err := newBaoClient(f.server.URL, "kv", testBaoToken).List(context.Background(), "nothing/")
	if err != nil || len(keys) != 0 {
		t.Fatalf("List = %v, %v", keys, err)
	}
}

// TestParseMetadata reads the versions sorted by number, and refuses bad times and numbers.
func TestParseMetadata(t *testing.T) {
	good := `{"data":{"created_time":"` + stamp + `","updated_time":"` + stamp + `","current_version":2,
	"versions":{"2":{"created_time":"` + stamp + `","deletion_time":"` + stamp + `"},"1":{"created_time":"` + stamp + `"}}}}`
	meta, err := parseMetadata([]byte(good))
	if err != nil || meta.Current != 2 || len(meta.Versions) != 2 || meta.Versions[0].Version != 1 || !meta.Versions[1].Deleted {
		t.Fatalf("parseMetadata = %+v, %v", meta, err)
	}
	bad := []string{
		`{"data":{"created_time":"yesterday"}}`,
		`{"data":{"updated_time":"yesterday"}}`,
		`{"data":{"versions":{"one":{}}}}`,
		`{"data":{"versions":{"1":{"created_time":"yesterday"}}}}`,
		`[]`,
	}
	for _, body := range bad {
		if _, err := parseMetadata([]byte(body)); !errors.Is(err, errFailed) {
			t.Errorf("parseMetadata(%s) = %v, want errFailed", body, err)
		}
	}
}

// TestTextOf keeps strings as they are and writes other values as JSON.
func TestTextOf(t *testing.T) {
	got, err := textOf(map[string]any{"text": "a", "number": float64(42), "nested": map[string]any{"x": true}})
	if err != nil || got["text"] != "a" || got["number"] != "42" || got["nested"] != `{"x":true}` {
		t.Fatalf("textOf = %v, %v", got, err)
	}
}

// TestWriteAndDelete store a version and remove a secret through the vault.
func TestWriteAndDelete(t *testing.T) {
	f := newFakeBao(t)
	c := newBaoClient(f.server.URL, "kv", testBaoToken)
	if err := c.Write(context.Background(), "k8s/demo", map[string]string{"a": "1"}); err != nil {
		t.Fatal(err)
	}
	if f.versionCount("k8s/demo") != 1 {
		t.Fatal("write did not store a version")
	}
	if err := c.Delete(context.Background(), "k8s/demo"); err != nil {
		t.Fatal(err)
	}
	if err := c.Delete(context.Background(), "k8s/demo"); err != nil {
		t.Fatalf("delete of a missing secret = %v, want 204 as OpenBao answers", err)
	}
}

// TestRefusedToken maps a wrong token to the refusal of the vault.
func TestRefusedToken(t *testing.T) {
	f := newFakeBao(t)
	if _, err := newBaoClient(f.server.URL, "kv", "wrong").SealStatus(context.Background()); !errors.Is(err, errRefused) {
		t.Fatalf("SealStatus = %v, want errRefused", err)
	}
}

// TestBadAddress reports an address that cannot make a request.
func TestBadAddress(t *testing.T) {
	c := newBaoClient("http://[::1", "kv", testBaoToken)
	if _, err := c.SealStatus(context.Background()); err == nil {
		t.Fatal("bad address accepted")
	}
}

// TestTransportErrorKinds maps a refused connection to stopped and any other failure to failed.
func TestTransportErrorKinds(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close()
	if _, err := newBaoClient("http://"+addr, "kv", testBaoToken).SealStatus(context.Background()); !errors.Is(err, errStopped) {
		t.Fatalf("refused = %v, want errStopped", err)
	}
	if err := transportError(errors.New("other")); !errors.Is(err, errFailed) {
		t.Fatalf("other transport error = %v", err)
	}
}
