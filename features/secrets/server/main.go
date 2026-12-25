// Command unas-secretsd keeps the secrets of the Kubernetes folder of Drive in an
// OpenBao key/value vault and answers the calls of the Secrets page of the UniFi
// Drive web UI.
//
// The JSON answers carry names, versions and times only. A value leaves the
// service only inside the HTML of a view or edit frame, which the page shows in
// a sandboxed iframe, and only for the one-use ticket that the page asked for.
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

const apiPrefix = "/api/v2/secrets/"

// requireUser refuses calls that did not pass the UniFi OS session check of nginx.
func requireUser(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Header.Get("X-UserId") == "" {
			writeError(w, http.StatusForbidden, "ErrForbidden", "no authenticated user: call through the UniFi OS proxy")
			return
		}
		next.ServeHTTP(w, req)
	})
}

// requireRole refuses the calls of a UniFi OS role that may not use the service.
func requireRole(roles []string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if role := req.Header.Get("X-UserRole"); !contains(roles, role) {
			log.Printf("INFO refused %s %.80q: role %.40q may not use the secrets", req.Method, req.URL.Path, role)
			writeError(w, http.StatusForbidden, "ErrForbidden", fmt.Sprintf("role %.40q may not use the secrets", role))
			return
		}
		next.ServeHTTP(w, req)
	})
}

// noStore marks every answer as not to be kept by a cache or by the browser.
func noStore(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, req)
	})
}

// newHandler routes the calls of the API and the frames; every other call under the prefix is refused.
func newHandler(a api, readRoles []string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+apiPrefix+"status", a.status)
	mux.HandleFunc("POST "+apiPrefix+"list", postCall(a.list))
	mux.HandleFunc("POST "+apiPrefix+"describe", postCall(a.describe))
	mux.HandleFunc("POST "+apiPrefix+"tickets", postCall(a.issueTicket))
	mux.HandleFunc("POST "+apiPrefix+"delete", postCall(a.deleteSecret))
	mux.HandleFunc("GET "+apiPrefix+"frame", a.frameGet)
	mux.HandleFunc("POST "+apiPrefix+"frame", a.framePost)
	mux.HandleFunc(apiPrefix, notFound)
	return noStore(requireUser(requireRole(readRoles, mux)))
}

// notFound answers a call the service does not know, in the error format of the API.
func notFound(w http.ResponseWriter, req *http.Request) {
	log.Printf("INFO unknown call %s %.200q", req.Method, req.URL.Path)
	writeError(w, http.StatusNotFound, "ErrNotFound", "unas-secretsd does not support this call")
}

// contains reports whether list holds value.
func contains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

// run validates the settings, reads the vault token and serves until ctx is cancelled.
func run(ctx context.Context, s settings) error {
	if err := s.validate(); err != nil {
		return err
	}
	roles, err := roleList(s.readRoles)
	if err != nil {
		return err
	}
	token, err := loadBaoToken(s.baoTokenFile)
	if err != nil {
		return err
	}
	a := api{bao: newBaoClient(s.baoAddr, s.mount, token), tickets: newTicketBook(time.Now), folder: s.kubernetesFolder}
	srv := &http.Server{
		Addr:              s.listen,
		Handler:           newHandler(a, roles),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      20 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	log.Printf("INFO listening on %s, vault %s, mount %s, folder %s, read roles %q", s.listen, s.baoAddr, s.mount, s.kubernetesFolder, s.readRoles)
	return serve(ctx, srv)
}

// serve runs srv until ctx is cancelled or it fails, then shuts it down within five seconds.
func serve(ctx context.Context, srv *http.Server) error {
	failed := make(chan error, 1)
	go func() { failed <- srv.ListenAndServe() }()
	select {
	case err := <-failed:
		return fmt.Errorf("serve: %w", err)
	case <-ctx.Done():
	}
	stop, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(stop); err != nil {
		return fmt.Errorf("shutdown: %w", err)
	}
	return nil
}

// main parses the flags and runs the service until SIGINT or SIGTERM.
func main() {
	var s settings
	flag.StringVar(&s.listen, "listen", "", "loopback address to listen on, e.g. 127.0.0.1:16092 (required)")
	flag.StringVar(&s.baoAddr, "bao-addr", "", "OpenBao address: https://..., or http://127.0.0.1:8200 on the loopback (required)")
	flag.StringVar(&s.baoTokenFile, "bao-token-file", "", "private file (chmod 600) that holds the OpenBao token (required)")
	flag.StringVar(&s.mount, "mount", "kv", "KV v2 mount name of OpenBao")
	flag.StringVar(&s.kubernetesFolder, "kubernetes-folder", "k8s", "folder of the Kubernetes secrets, one path segment")
	flag.StringVar(&s.readRoles, "read-roles", "owner", "comma-separated UniFi OS roles allowed to use the service, for reads and changes")
	flag.Parse()

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx, s); err != nil {
		log.Fatalf("ERROR %v", err)
	}
}
