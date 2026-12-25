// Command unas-iscsid answers the iSCSI calls of the UniFi Drive web UI.
//
// It lists the LUNs and host groups from the live LIO configuration, applies
// the changes of the allowed roles, and records every other call before
// refusing it with 501. Under ext/ it serves what Drive does not have: a script
// that adds panels to the Drive screens (CHAP of a host group, snapshots of a
// LUN) and the API of these panels. It also takes the snapshots that the
// schedule of a LUN asks for.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	apiPrefix    = "/api/v2/iscsi/"
	maxBodyBytes = 64 << 10
)

// exchange is one recorded call. Headers are never recorded: nginx adds the
// session token of the user to them.
type exchange struct {
	Time   time.Time       `json:"time"`
	Method string          `json:"method"`
	Path   string          `json:"path"`
	Body   json.RawMessage `json:"body,omitempty"`
}

// recorder writes each authenticated iSCSI call as one JSON line.
type recorder struct {
	mu  sync.Mutex
	out io.Writer
	now func() time.Time
}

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

// requireRole refuses calls from a UniFi OS role that may not use the service:
// the LUNs, the hosts and the figures are not for every user of Drive.
func requireRole(roles []string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if role := req.Header.Get("X-UserRole"); !contains(roles, role) {
			log.Printf("INFO refused %s %.80q: role %.40q may not read", req.Method, req.URL.Path, role)
			writeError(w, http.StatusForbidden, "ErrForbidden", fmt.Sprintf("role %.40q may not use the iSCSI and S3 screens", role))
			return
		}
		next.ServeHTTP(w, req)
	})
}

// ServeHTTP records the call, then answers 501 in the error format of Drive.
func (r *recorder) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	if !allowedMethod(req.Method) {
		writeError(w, http.StatusMethodNotAllowed, "ErrMethodNotAllowed", "method not allowed")
		return
	}
	body, status, err := readJSONBody(w, req)
	if err != nil {
		writeError(w, status, "ErrBadRequest", err.Error())
		return
	}
	if err := r.record(exchange{Time: r.now(), Method: req.Method, Path: req.URL.Path, Body: body}); err != nil {
		log.Printf("ERROR record %s %s: %v", req.Method, req.URL.Path, err)
		writeError(w, http.StatusInternalServerError, "ErrInternal", "call not recorded, see the service journal")
		return
	}
	log.Printf("INFO recorded %s %s (%d body bytes) role=%.40q", req.Method, req.URL.Path, len(body), req.Header.Get("X-UserRole"))
	writeError(w, http.StatusNotImplemented, "ErrNotImplemented", "unas-iscsid does not support this call: it was only recorded")
}

// record appends one exchange to the output as a JSON line.
func (r *recorder) record(e exchange) error {
	line, err := json.Marshal(e)
	if err != nil {
		return fmt.Errorf("encode exchange: %w", err)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, err := r.out.Write(append(line, '\n')); err != nil {
		return fmt.Errorf("write exchange: %w", err)
	}
	return nil
}

// allowedMethod reports whether the Drive UI uses this method on the iSCSI API.
func allowedMethod(method string) bool {
	switch method {
	case http.MethodGet, http.MethodPost, http.MethodPatch, http.MethodDelete:
		return true
	}
	return false
}

// readJSONBody returns the request body, which must be empty or valid JSON of
// at most maxBodyBytes. On failure it returns the HTTP status to answer.
func readJSONBody(w http.ResponseWriter, req *http.Request) (json.RawMessage, int, error) {
	body, err := io.ReadAll(http.MaxBytesReader(w, req.Body, maxBodyBytes))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return nil, http.StatusRequestEntityTooLarge, fmt.Errorf("body larger than %d bytes", maxBodyBytes)
	}
	if err != nil {
		return nil, http.StatusBadRequest, fmt.Errorf("read body: %w", err)
	}
	if len(body) == 0 {
		return nil, http.StatusOK, nil
	}
	if !json.Valid(body) {
		return nil, http.StatusBadRequest, errors.New("body is not valid JSON")
	}
	return body, http.StatusOK, nil
}

// writeError answers with the error envelope the Drive UI already reads.
func writeError(w http.ResponseWriter, status int, code, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	payload := map[string]map[string]string{"err": {"msg": msg, "code": code}}
	if err := json.NewEncoder(w).Encode(payload); err != nil {
		log.Printf("ERROR write response: %v", err)
	}
}

// loopbackAddr rejects any listen address that is not a loopback IP: the
// service trusts the X-UserId header, which only the local nginx may set.
func loopbackAddr(addr string) error {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("listen address %q: %w", addr, err)
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("listen address %q is not a loopback IP", addr)
	}
	return nil
}

// settings are the command-line options of the service.
type settings struct {
	addr       string
	recordPath string
	configfs   string
	poolID     string
	writeRoles string
	readRoles  string
	lunDir     string
	helper     string
	csiAddr    string
	csiToken   string
	csiIQNBase string
	s3Settings string
	s3Dir      string
	throughput string
}

// pythonPath is the interpreter of the rtslib helper on the NAS.
const pythonPath = "/usr/bin/python3"

var poolIDPattern = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

// validate rejects the settings the service cannot run with.
func (s settings) validate() error {
	if err := loopbackAddr(s.addr); err != nil {
		return err
	}
	if s.recordPath == "" {
		return errors.New("-record is required")
	}
	if !poolIDPattern.MatchString(s.poolID) {
		return fmt.Errorf("-pool-id %q is not a UUID", s.poolID)
	}
	info, err := os.Stat(s.configfs)
	if err != nil {
		return fmt.Errorf("-configfs: %w", err)
	}
	if !info.IsDir() {
		return fmt.Errorf("-configfs %s is not a directory", s.configfs)
	}
	readers := roleList(s.readRoles)
	if len(readers) == 0 {
		return errors.New("-read-roles is required: without a role, nobody reads the service from Drive")
	}
	for _, role := range roleList(s.writeRoles) {
		if !contains(readers, role) {
			return fmt.Errorf("-write-roles names %q, which -read-roles does not: a role that changes must read", role)
		}
	}
	if s.writeRoles == "" && s.csiAddr == "" {
		return nil
	}
	if info, err := os.Stat(s.lunDir); err != nil || !info.IsDir() {
		return fmt.Errorf("-lun-dir %q is not a directory", s.lunDir)
	}
	if info, err := os.Stat(s.helper); err != nil || !info.Mode().IsRegular() {
		return fmt.Errorf("-helper %q is not a file", s.helper)
	}
	if s.csiAddr == "" {
		return nil
	}
	if !iqnBasePattern.MatchString(s.csiIQNBase) {
		return fmt.Errorf("-csi-iqn-base %q must look like iqn.2026-12.lan.unas", s.csiIQNBase)
	}
	return loopbackAddr(s.csiAddr)
}

// roleList returns the roles an option names, none when it is empty.
func roleList(option string) []string {
	if option == "" {
		return nil
	}
	return strings.Split(option, ",")
}

// newServer builds the HTTP server: the two lists are read from LIO, the
// changes of wr are applied when it is set, and every other call is recorded
// then refused.
func newServer(addr string, rec *recorder, a api, wr *writer) *http.Server {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+apiPrefix+"luns", a.listLUNs)
	mux.HandleFunc("GET "+apiPrefix+"host-groups", a.listHostGroups)
	mux.HandleFunc("GET "+chapRoute, a.getCHAP)
	mux.HandleFunc("GET "+snapshotsRoute, a.getSnapshots)
	mux.HandleFunc("GET "+usageRoute, slow(a.getSnapshotUsage))
	if a.metrics != nil {
		mux.HandleFunc("GET "+metricsRoute, a.metrics.get)
	}
	if wr != nil && len(wr.roles) > 0 {
		wr.routes(mux)
	} else {
		mux.HandleFunc("PATCH "+chapRoute, refuseSecret)
	}
	s3API{cfg: a.s3, wr: wr}.routes(mux)
	mux.Handle(apiPrefix, rec)
	return &http.Server{
		Addr:              addr,
		Handler:           requireUser(requireRole(a.readRoles, mux)),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
}

// run serves until ctx is cancelled, then shuts down within five seconds.
func run(ctx context.Context, s settings) error {
	if err := s.validate(); err != nil {
		return err
	}
	out, err := os.OpenFile(s.recordPath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return fmt.Errorf("open record file: %w", err)
	}
	defer out.Close()

	rec := &recorder{out: out, now: time.Now}
	read := api{lio: lioReader{root: s.configfs}, poolID: s.poolID, nics: systemNICs, extents: fileExtents, readRoles: roleList(s.readRoles)}
	read.s3 = s3Config{settings: s.s3Settings, dir: s.s3Dir}
	read.metrics = newMetrics(read.lio, s.throughput)
	var wr *writer
	if s.writeRoles != "" || s.csiAddr != "" {
		wr = &writer{
			read: read, lio: helper{python: pythonPath, script: s.helper}, audit: rec,
			lunDir: s.lunDir, roles: roleList(s.writeRoles), checkDir: checkLUNDir, clone: reflinkCopy, free: freeBytes,
		}
	}
	work, stopWork := context.WithCancel(ctx)
	scheduler, sampler := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(scheduler)
		if wr != nil {
			wr.runSchedules(work, scheduleTick)
		}
	}()
	go func() {
		defer close(sampler)
		read.metrics.run(work, sampleEvery, spaceEvery)
	}()
	// A scheduled snapshot in progress ends before the service does.
	defer func() {
		stopWork()
		<-scheduler
		<-sampler
	}()
	servers := []*http.Server{newServer(s.addr, rec, read, wr)}
	if s.csiAddr != "" {
		token, err := loadToken(s.csiToken)
		if err != nil {
			return err
		}
		servers = append(servers, newCSIServer(s.csiAddr, csiAPI{wr: wr, base: s.csiIQNBase, token: token}))
	}
	log.Printf("INFO listening on %s, reading %s, recording to %s, write roles %q, CSI API on %q", s.addr, s.configfs, s.recordPath, s.writeRoles, s.csiAddr)
	return serve(ctx, servers)
}

// serve runs the servers until ctx is cancelled or one of them fails, then
// shuts them all down within five seconds.
func serve(ctx context.Context, servers []*http.Server) error {
	failed := make(chan error, len(servers))
	for _, srv := range servers {
		go func() { failed <- srv.ListenAndServe() }()
	}
	var result error
	select {
	case err := <-failed:
		result = fmt.Errorf("serve: %w", err)
	case <-ctx.Done():
	}
	stop, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, srv := range servers {
		if err := srv.Shutdown(stop); err != nil && result == nil {
			result = fmt.Errorf("shutdown: %w", err)
		}
	}
	return result
}

// main parses the flags and runs the service until SIGINT or SIGTERM.
func main() {
	var s settings
	flag.StringVar(&s.addr, "listen", "127.0.0.1:16090", "loopback address to listen on")
	flag.StringVar(&s.recordPath, "record", "", "file the refused calls are appended to, as JSON lines")
	flag.StringVar(&s.configfs, "configfs", "/sys/kernel/config/target", "LIO configuration tree to read")
	flag.StringVar(&s.poolID, "pool-id", "", "identifier of the Drive storage pool that holds the LUN images")
	flag.StringVar(&s.writeRoles, "write-roles", "", "comma-separated UniFi OS roles allowed to change LIO; empty keeps the service read-only")
	flag.StringVar(&s.readRoles, "read-roles", "owner", "comma-separated UniFi OS roles allowed to call the service from Drive")
	flag.StringVar(&s.lunDir, "lun-dir", "/mnt/iscsi", "mounted directory that holds the LUN images")
	flag.StringVar(&s.helper, "helper", "/persistent/unas-iscsi/ui/lio_apply.py", "rtslib script that applies the changes")
	flag.StringVar(&s.csiAddr, "csi-listen", "", "loopback address of the API of the Kubernetes CSI driver; empty disables it")
	flag.StringVar(&s.csiToken, "csi-token-file", "", "private file that holds the token of the CSI driver")
	flag.StringVar(&s.csiIQNBase, "csi-iqn-base", "iqn.2026-12.lan.unas", "IQN prefix of the targets of the Kubernetes volumes")
	flag.StringVar(&s.s3Settings, "s3-settings", "/persistent/unas-iscsi/settings.env", "settings file that names the shared drive, the port and the hosts of the S3 server")
	flag.StringVar(&s.s3Dir, "s3-dir", "/persistent/unas-iscsi/s3", "directory where s3-install.sh keeps the certificate and the key pairs of the S3 server")
	flag.StringVar(&s.throughput, "throughput-file", "", "file that keeps the iSCSI throughput of the last week across a restart; empty keeps it in memory only")
	flag.Parse()

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx, s); err != nil {
		log.Fatalf("ERROR %v", err)
	}
}
