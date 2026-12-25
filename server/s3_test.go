package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"encoding/pem"
	"encoding/xml"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// The key pair the fake S3 server accepts. It is made up for the tests.
const (
	testKeyID  = "TESTKEYID00000000001"
	testSecret = "0123456789abcdef0123456789abcdef01234567"
	otherKeyID = "TESTKEYID00000000002"
	s3Path     = "ext/s3/"
)

// fakeS3 answers the calls of the page the way rclone serve s3 answers them.
type fakeS3 struct {
	mu      sync.Mutex
	buckets map[string]map[string][]byte
	// folders names the buckets that hold a folder without any object: rclone refuses to delete them.
	folders map[string]bool
	calls   []string
}

type fakeEntry struct {
	Key          string
	LastModified string
	Size         int
}

type fakePrefix struct{ Prefix string }

type fakeListing struct {
	XMLName               xml.Name `xml:"ListBucketResult"`
	IsTruncated           bool
	NextContinuationToken string `xml:",omitempty"`
	CommonPrefixes        []fakePrefix
	Contents              []fakeEntry
}

// s3Fail answers an error document of S3.
func s3Fail(w http.ResponseWriter, status int, code string) {
	w.WriteHeader(status)
	fmt.Fprintf(w, `<?xml version="1.0" encoding="UTF-8"?><Error><Code>%s</Code><Message>refused</Message></Error>`, code)
}

// signed reports whether a call carries the signature of the test key pair for exactly what arrived.
func signed(req *http.Request) bool {
	when, err := time.Parse("20060102T150405Z", req.Header.Get("X-Amz-Date"))
	if err != nil {
		return false
	}
	check, err := http.NewRequest(req.Method, "https://"+req.Host+req.URL.RequestURI(), nil)
	if err != nil {
		return false
	}
	signV4(check, testKeyID, testSecret, req.Header.Get("X-Amz-Content-Sha256"), when)
	return check.Header.Get("Authorization") == req.Header.Get("Authorization")
}

// ServeHTTP routes one call to the service, a bucket or an object.
func (f *fakeS3) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, req.Method+" "+req.URL.RequestURI())
	if !signed(req) {
		s3Fail(w, http.StatusForbidden, "SignatureDoesNotMatch")
		return
	}
	bucket, key, _ := strings.Cut(strings.TrimPrefix(req.URL.Path, "/"), "/")
	switch {
	case bucket == "":
		f.listBuckets(w)
	case key == "":
		f.bucketCall(w, req, bucket)
	default:
		f.objectCall(w, req, bucket, key)
	}
}

// listBuckets answers ListBuckets, in no particular order.
func (f *fakeS3) listBuckets(w http.ResponseWriter) {
	fmt.Fprint(w, `<?xml version="1.0" encoding="UTF-8"?><ListAllMyBucketsResult><Buckets>`)
	for name := range f.buckets {
		fmt.Fprintf(w, `<Bucket><Name>%s</Name><CreationDate>2026-12-24T10:00:00.000Z</CreationDate></Bucket>`, name)
	}
	fmt.Fprint(w, `</Buckets></ListAllMyBucketsResult>`)
}

// bucketCall answers CreateBucket, DeleteBucket and ListObjectsV2.
func (f *fakeS3) bucketCall(w http.ResponseWriter, req *http.Request, bucket string) {
	objects, found := f.buckets[bucket]
	switch {
	case req.Method == http.MethodPut && found:
		s3Fail(w, http.StatusConflict, "BucketAlreadyExists")
	case req.Method == http.MethodPut:
		f.buckets[bucket] = map[string][]byte{}
	case !found:
		s3Fail(w, http.StatusNotFound, "NoSuchBucket")
	case req.Method == http.MethodDelete && (len(objects) > 0 || f.folders[bucket]):
		s3Fail(w, http.StatusConflict, "BucketNotEmpty")
	case req.Method == http.MethodDelete:
		delete(f.buckets, bucket)
		w.WriteHeader(http.StatusNoContent)
	default:
		f.listObjects(w, req.URL.Query(), objects)
	}
}

// listObjects answers one page of ListObjectsV2. Like rclone, it repeats the folders on every page.
func (f *fakeS3) listObjects(w http.ResponseWriter, query url.Values, objects map[string][]byte) {
	prefix, delimiter, token := query.Get("prefix"), query.Get("delimiter"), query.Get("continuation-token")
	limit, err := strconv.Atoi(query.Get("max-keys"))
	if err != nil || query.Get("list-type") != "2" {
		s3Fail(w, http.StatusBadRequest, "InvalidArgument")
		return
	}
	page := fakeListing{}
	folders := map[string]bool{}
	for _, key := range sortedKeys(objects) {
		rest, inside := strings.CutPrefix(key, prefix)
		if !inside {
			continue
		}
		if cut := strings.Index(rest, "/"); delimiter == "/" && cut >= 0 {
			if folder := prefix + rest[:cut+1]; !folders[folder] {
				folders[folder] = true
				page.CommonPrefixes = append(page.CommonPrefixes, fakePrefix{folder})
			}
			continue
		}
		if key <= token {
			continue
		}
		if len(page.Contents) == limit {
			page.IsTruncated, page.NextContinuationToken = true, page.Contents[limit-1].Key
			continue
		}
		page.Contents = append(page.Contents, fakeEntry{Key: key, LastModified: "2026-12-24T11:00:00.000Z", Size: len(objects[key])})
	}
	if err := xml.NewEncoder(w).Encode(page); err != nil {
		panic(err)
	}
}

// sortedKeys returns the keys of a bucket in the order S3 lists them.
func sortedKeys(objects map[string][]byte) []string {
	keys := make([]string, 0, len(objects))
	for key := range objects {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

// objectCall answers GetObject, PutObject and DeleteObject.
func (f *fakeS3) objectCall(w http.ResponseWriter, req *http.Request, bucket, key string) {
	objects, found := f.buckets[bucket]
	if !found {
		s3Fail(w, http.StatusNotFound, "NoSuchBucket")
		return
	}
	switch req.Method {
	case http.MethodPut:
		content, err := io.ReadAll(req.Body)
		if err != nil || int64(len(content)) != req.ContentLength {
			s3Fail(w, http.StatusBadRequest, "IncompleteBody")
			return
		}
		objects[key] = content
	case http.MethodDelete:
		delete(objects, key)
		w.WriteHeader(http.StatusNoContent)
	default:
		content, found := objects[key]
		if !found {
			s3Fail(w, http.StatusNotFound, "NoSuchKey")
			return
		}
		w.Header().Set("Content-Type", "text/html")
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Write(content)
	}
}

// sawCall reports whether the fake S3 server received a call that starts with the given text.
func (f *fakeS3) sawCall(start string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, call := range f.calls {
		if strings.HasPrefix(call, start) {
			return true
		}
	}
	return false
}

// fill puts count objects of 3 bytes below a prefix of a bucket.
func (f *fakeS3) fill(bucket, prefix string, count int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.buckets[bucket] == nil {
		f.buckets[bucket] = map[string][]byte{}
	}
	for i := range count {
		f.buckets[bucket][fmt.Sprintf("%sobject-%05d", prefix, i)] = []byte("abc")
	}
}

// s3Bench is a service with the S3 page, in front of a fake S3 server set up as s3-install.sh sets up the real one.
type s3Bench struct {
	fake  *fakeS3
	cfg   s3Config
	api   *httptest.Server
	audit *bytes.Buffer
}

// writeFile writes one file of a test setup.
func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

// startAPI starts the service with the S3 page for the given setup; without roles it is read-only.
func startAPI(t *testing.T, cfg s3Config, roles []string) (*httptest.Server, *bytes.Buffer) {
	t.Helper()
	audit := &bytes.Buffer{}
	rec := &recorder{out: audit, now: fixedNow}
	read := api{lio: lioReader{root: fakeLIO(t)}, poolID: testPool, nics: oneNIC, s3: cfg}
	var wr *writer
	if roles != nil {
		wr = &writer{read: read, lio: &fakeChanger{t: t}, audit: rec, lunDir: t.TempDir(), roles: roles, checkDir: func(string) error { return nil }}
	}
	srv := httptest.NewServer(newServer("127.0.0.1:0", rec, read, wr).Handler)
	t.Cleanup(srv.Close)
	return srv, audit
}

// newS3Bench starts a fake S3 server with two buckets, and the service in front of it.
func newS3Bench(t *testing.T) s3Bench {
	t.Helper()
	fake := &fakeS3{folders: map[string]bool{}, buckets: map[string]map[string][]byte{
		"photos": {"2026/a.jpg": []byte("aaaa"), "2026/b c+d.jpg": []byte("bb"), "2026/raw/x.dng": []byte("xxxxxx"), "readme.txt": []byte("hello")},
		"backup": {},
	}}
	s3 := httptest.NewTLSServer(fake)
	t.Cleanup(s3.Close)
	dir := t.TempDir()
	port := s3.Listener.Addr().(*net.TCPAddr).Port
	writeFile(t, filepath.Join(dir, "settings.env"), fmt.Sprintf("POOL_UUID=%s\nS3_SHARE=S3\nS3_PORT=%d\nS3_HOSTS=127.0.0.1,nas.example.lan\n", testPool, port))
	writeFile(t, filepath.Join(dir, "tls.crt"), string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: s3.Certificate().Raw})))
	writeFile(t, filepath.Join(dir, "auth.env"), fmt.Sprintf("RCLONE_AUTH_KEY='\"%s,%s\",\"%s,%s\"'\n", testKeyID, testSecret, otherKeyID, strings.Repeat("f", 40)))
	bench := s3Bench{fake: fake, cfg: s3Config{settings: filepath.Join(dir, "settings.env"), dir: dir}}
	bench.api, bench.audit = startAPI(t, bench.cfg, []string{"owner"})
	return bench
}

// call sends one call of the page as the owner with a valid CSRF token, unless headers say otherwise.
func (b s3Bench) call(t *testing.T, method, path string, body io.Reader, headers map[string]string) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequest(method, b.api.URL+apiPrefix+s3Path+path, body)
	if err != nil {
		t.Fatal(err)
	}
	all := map[string]string{"X-UserId": testUser, "X-UserRole": "owner", "X-Expected-Csrf-Token": csrfToken, "X-Provided-Csrf-Token": csrfToken}
	for name, value := range headers {
		all[name] = value
	}
	for name, value := range all {
		req.Header.Set(name, value)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp, strings.TrimSpace(string(raw))
}

// expect sends a call and fails the test unless it answers the status and a body that holds every given text.
func (b s3Bench) expect(t *testing.T, method, path, body string, status int, texts ...string) string {
	t.Helper()
	resp, got := b.call(t, method, path, strings.NewReader(body), nil)
	if resp.StatusCode != status {
		t.Fatalf("%s %s: got %d %s, want %d", method, path, resp.StatusCode, got, status)
	}
	for _, text := range texts {
		if !strings.Contains(got, text) {
			t.Errorf("%s %s: answer %s does not hold %s", method, path, got, text)
		}
	}
	return got
}

func TestSignV4MatchesTheExamplesOfTheAWSDocumentation(t *testing.T) {
	// The example key pair and signatures of "Signature Calculations for the Authorization Header" in the Amazon S3 API reference.
	const id, secret = "AKIAIOSFODNN7EXAMPLE", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
	when := time.Date(2013, 5, 24, 0, 0, 0, 0, time.UTC)
	cases := map[string]string{
		"lifecycle=":          "fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543",
		"max-keys=2&prefix=J": "34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
	}
	for query, signature := range cases {
		req, err := http.NewRequest(http.MethodGet, "https://examplebucket.s3.amazonaws.com/?"+query, nil)
		if err != nil {
			t.Fatal(err)
		}
		signV4(req, id, secret, emptyPayloadHash, when)
		want := "AWS4-HMAC-SHA256 Credential=" + id + "/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=" + signature
		if got := req.Header.Get("Authorization"); got != want {
			t.Errorf("?%s:\n got %s\nwant %s", query, got, want)
		}
	}
}

func TestS3EncodingIsTheOneOfTheSignature(t *testing.T) {
	if got := s3Escape("/bkt/a b+c/é~_-.txt", true); got != "/bkt/a%20b%2Bc/%C3%A9~_-.txt" {
		t.Errorf("path: got %s", got)
	}
	if got := s3Escape("a/b", false); got != "a%2Fb" {
		t.Errorf("query value: got %s", got)
	}
	if got := s3Query(url.Values{"prefix": {"J K/"}, "max-keys": {"2"}, "list-type": {"2"}}); got != "list-type=2&max-keys=2&prefix=J%20K%2F" {
		t.Errorf("query: got %s", got)
	}
}

func TestSetupStates(t *testing.T) {
	good := "S3_SHARE=S3\nS3_PORT=9000\nS3_HOSTS=192.168.1.106,nas.lan\n"
	pair := `"` + testKeyID + "," + testSecret + `"`
	cases := []struct {
		name, settings, auth string
		cert                 bool
		want                 error
		message              string
	}{
		{name: "no share", settings: "S3_SHARE=\nS3_PORT=9000\nS3_HOSTS=\n", want: errS3NotConfigured},
		{name: "no hosts", settings: "S3_SHARE=S3\nS3_PORT=9000\n", want: errS3NotConfigured},
		{name: "bad port", settings: "S3_SHARE=S3\nS3_PORT=90\nS3_HOSTS=nas.lan\n", message: "malformed"},
		{name: "bad share", settings: "S3_SHARE=../x\nS3_PORT=9000\nS3_HOSTS=nas.lan\n", message: "malformed"},
		{name: "bad host", settings: "S3_SHARE=S3\nS3_PORT=9000\nS3_HOSTS=nas.lan,bad host\n", message: "malformed"},
		{name: "no certificate", settings: good, auth: "RCLONE_AUTH_KEY='" + pair + "'\n", want: errS3NotInstalled},
		{name: "no key pairs", settings: good, cert: true, want: errS3NotInstalled},
		{name: "unquoted pair", settings: good, cert: true, auth: "RCLONE_AUTH_KEY=" + testKeyID + "," + testSecret + "\n", message: "auth.env is malformed"},
		{name: "empty pairs", settings: good, cert: true, auth: "RCLONE_AUTH_KEY=''\n", message: "auth.env is malformed"},
		{name: "second line", settings: good, cert: true, auth: "RCLONE_AUTH_KEY='" + pair + "'\nOTHER=1\n", message: "auth.env is malformed"},
	}
	for _, c := range cases {
		dir := t.TempDir()
		writeFile(t, filepath.Join(dir, "settings.env"), c.settings)
		if c.auth != "" {
			writeFile(t, filepath.Join(dir, "auth.env"), c.auth)
		}
		if c.cert {
			writeFile(t, filepath.Join(dir, "tls.crt"), "certificate")
		}
		_, err := s3Config{settings: filepath.Join(dir, "settings.env"), dir: dir}.load()
		if err == nil || (c.want != nil && err != c.want) || !strings.Contains(err.Error(), c.message) {
			t.Errorf("%s: got %v, want %v %q", c.name, err, c.want, c.message)
		}
		if err != nil && strings.Contains(err.Error(), testSecret) {
			t.Errorf("%s: the error holds the secret", c.name)
		}
	}
}

func TestSetupReadsTheLastValueAndEveryKeyID(t *testing.T) {
	b := newS3Bench(t)
	raw, err := os.ReadFile(b.cfg.settings)
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, b.cfg.settings, "S3_SHARE=Old\n"+string(raw))
	setup, err := b.cfg.load()
	if err != nil {
		t.Fatal(err)
	}
	if setup.share != "S3" || len(setup.hosts) != 2 || strings.Join(setup.keyIDs, " ") != testKeyID+" "+otherKeyID || setup.secret != testSecret {
		t.Errorf("got share %q, hosts %v, key ids %v", setup.share, setup.hosts, setup.keyIDs)
	}
	if _, err := (s3Config{settings: filepath.Join(t.TempDir(), "none"), dir: b.cfg.dir}).load(); err != errS3NotConfigured {
		t.Errorf("no settings file: got %v", err)
	}
	if _, err := (s3Config{settings: t.TempDir(), dir: b.cfg.dir}).load(); err == nil || err == errS3NotConfigured {
		t.Errorf("settings that cannot be read: got %v", err)
	}
	if err := os.Mkdir(filepath.Join(t.TempDir(), "auth.env"), 0o700); err != nil {
		t.Fatal(err)
	}
	unreadable := t.TempDir()
	if err := os.Mkdir(filepath.Join(unreadable, "auth.env"), 0o700); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(unreadable, "tls.crt"), "certificate")
	if _, err := (s3Config{settings: b.cfg.settings, dir: unreadable}).load(); err == nil || err == errS3NotInstalled {
		t.Errorf("key pairs that cannot be read: got %v", err)
	}
}

func TestStatusSaysWhatTheServerIsDoing(t *testing.T) {
	b := newS3Bench(t)
	got := b.expect(t, http.MethodGet, "status", "", http.StatusOK,
		`"state":"running"`, `"share":"S3"`, `"folder":"buckets"`, `"keyIds":["`+testKeyID+`","`+otherKeyID+`"]`, `"maxUploadBytes":1073741824`, `"certificateExpires":"20`)
	port := strings.TrimPrefix(b.fakeURL(t), "127.0.0.1:")
	if !strings.Contains(got, `"endpoints":["https://127.0.0.1:`+port+`","https://nas.example.lan:`+port+`"]`) {
		t.Errorf("endpoints missing in %s", got)
	}
	if strings.Contains(got, testSecret) || strings.Contains(got, strings.Repeat("f", 40)) {
		t.Errorf("the status holds a secret: %s", got)
	}

	writeFile(t, filepath.Join(b.cfg.dir, "auth.env"), fmt.Sprintf("RCLONE_AUTH_KEY='\"%s,%s\"'\n", testKeyID, strings.Repeat("0", 40)))
	b.expect(t, http.MethodGet, "status", "", http.StatusOK, `"state":"error"`, "does not answer as expected")
	b.expect(t, http.MethodGet, "buckets", "", http.StatusBadGateway, "ErrS3", "SignatureDoesNotMatch")

	writeFile(t, filepath.Join(b.cfg.dir, "tls.crt"), "not a certificate")
	b.expect(t, http.MethodGet, "status", "", http.StatusOK, `"state":"error"`, `"certificateExpires":""`)
	b.expect(t, http.MethodGet, "buckets", "", http.StatusInternalServerError, "ErrInternal")
	writeFile(t, filepath.Join(b.cfg.dir, "tls.crt"), "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n")
	b.expect(t, http.MethodGet, "status", "", http.StatusOK, `"state":"error"`, `"certificateExpires":""`)

	if err := os.Rename(filepath.Join(b.cfg.dir, "tls.crt"), filepath.Join(b.cfg.dir, "tls.old")); err != nil {
		t.Fatal(err)
	}
	b.expect(t, http.MethodGet, "status", "", http.StatusOK, `"state":"not_installed"`, `"share":"S3"`, `"keyIds":[]`)
	b.expect(t, http.MethodGet, "buckets", "", http.StatusServiceUnavailable, "ErrS3NotInstalled")
	b.expect(t, http.MethodGet, "certificate", "", http.StatusServiceUnavailable, "ErrS3NotInstalled")

	writeFile(t, b.cfg.settings, "S3_SHARE=S3\nS3_PORT=9000\nS3_HOSTS=bad host\n")
	b.expect(t, http.MethodGet, "status", "", http.StatusOK, `"state":"error"`, "malformed")
	b.expect(t, http.MethodGet, "buckets", "", http.StatusInternalServerError, "ErrInternal")
	writeFile(t, b.cfg.settings, "POOL_UUID="+testPool+"\n")
	b.expect(t, http.MethodGet, "status", "", http.StatusOK, `"state":"not_configured"`, `"endpoints":[]`)
	b.expect(t, http.MethodPost, "buckets", `{"name":"new-bucket"}`, http.StatusServiceUnavailable, "ErrS3NotInstalled")
}

// fakeURL returns the address of the fake S3 server.
func (b s3Bench) fakeURL(t *testing.T) string {
	t.Helper()
	setup, err := b.cfg.load()
	if err != nil {
		t.Fatal(err)
	}
	return net.JoinHostPort("127.0.0.1", setup.port)
}

func TestStatusSeesAStoppedServer(t *testing.T) {
	b := newS3Bench(t)
	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := free.Addr().(*net.TCPAddr).Port
	free.Close()
	writeFile(t, b.cfg.settings, fmt.Sprintf("S3_SHARE=S3\nS3_PORT=%d\nS3_HOSTS=127.0.0.1\n", port))
	b.expect(t, http.MethodGet, "status", "", http.StatusOK, `"state":"stopped"`, "not running")
	b.expect(t, http.MethodGet, "buckets", "", http.StatusServiceUnavailable, "ErrS3Stopped")
	resp, got := b.call(t, http.MethodGet, "buckets/photos/object?key=readme.txt", nil, nil)
	if resp.StatusCode != http.StatusServiceUnavailable || errCode(t, got) != "ErrS3Stopped" {
		t.Errorf("download: got %d %s", resp.StatusCode, got)
	}
	resp, got = b.call(t, http.MethodPut, "buckets/photos/object?key=new.txt", strings.NewReader("data"), nil)
	if resp.StatusCode != http.StatusServiceUnavailable || errCode(t, got) != "ErrS3Stopped" {
		t.Errorf("upload: got %d %s", resp.StatusCode, got)
	}
}

func TestOnlyAnAllowedRoleUsesThePage(t *testing.T) {
	b := newS3Bench(t)
	reads := []string{"status", "certificate", "buckets", "buckets/photos/objects", "buckets/photos/usage", "buckets/photos/exists?key=readme.txt", "buckets/photos/object?key=readme.txt"}
	for _, path := range reads {
		for _, role := range []string{"viewer", ""} {
			resp, got := b.call(t, http.MethodGet, path, nil, map[string]string{"X-UserRole": role})
			if resp.StatusCode != http.StatusForbidden || errCode(t, got) != "ErrForbidden" {
				t.Errorf("GET %s as %q: got %d %s, want 403", path, role, resp.StatusCode, got)
			}
		}
		if resp, got := b.call(t, http.MethodGet, path, nil, map[string]string{"X-UserId": ""}); resp.StatusCode != http.StatusForbidden {
			t.Errorf("GET %s without user: got %d %s, want 403", path, resp.StatusCode, got)
		}
	}
	changes := map[string]string{
		"buckets":                              http.MethodPost,
		"buckets/photos?expect=4":              http.MethodDelete,
		"buckets/photos/objects?prefix=2026/":  http.MethodDelete,
		"buckets/photos/object?key=readme.txt": http.MethodDelete,
		"buckets/photos/object?key=new.txt":    http.MethodPut,
	}
	for path, method := range changes {
		for _, headers := range []map[string]string{{"X-UserRole": "viewer"}, {"X-Provided-Csrf-Token": "wrong"}, {"X-Expected-Csrf-Token": "", "X-Provided-Csrf-Token": ""}} {
			resp, got := b.call(t, method, path, strings.NewReader(`{"name":"new-bucket"}`), headers)
			if resp.StatusCode != http.StatusForbidden || errCode(t, got) != "ErrForbidden" {
				t.Errorf("%s %s with %v: got %d %s, want 403", method, path, headers, resp.StatusCode, got)
			}
		}
	}
	if len(b.fake.calls) != 0 || b.audit.Len() != 0 {
		t.Errorf("refused calls reached the S3 server %v or the audit file %q", b.fake.calls, b.audit.String())
	}
}

func TestAReadOnlyServiceHasNoS3Page(t *testing.T) {
	b := newS3Bench(t)
	srv, _ := startAPI(t, b.cfg, nil)
	for _, path := range []string{"status", "buckets", "buckets/photos/object?key=readme.txt"} {
		status, got := do(t, srv, http.MethodGet, apiPrefix+s3Path+path, "", testUser)
		if status != http.StatusNotImplemented || errCode(t, got) != "ErrNotImplemented" {
			t.Errorf("GET %s: got %d %s, want 501", path, status, got)
		}
	}
	status, got := do(t, srv, http.MethodGet, s3ScriptRoute, "", testUser)
	if status != http.StatusOK || got != strings.TrimSpace(string(s3Script)) {
		t.Errorf("page script: got %d and %d bytes", status, len(got))
	}
}

func TestThePageScriptIsNeverCached(t *testing.T) {
	b := newS3Bench(t)
	req, err := http.NewRequest(http.MethodGet, b.api.URL+s3ScriptRoute, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-UserId", testUser)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.Header.Get("Cache-Control") != "no-cache" || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/javascript") {
		t.Errorf("headers: %v", resp.Header)
	}
}

func TestBucketsAreListedAndCreated(t *testing.T) {
	b := newS3Bench(t)
	b.expect(t, http.MethodGet, "buckets", "", http.StatusOK, `{"buckets":[{"name":"backup","created":"2026-12-24T10:00:00.000Z"},{"name":"photos",`)
	b.expect(t, http.MethodPost, "buckets", `{"name":"new-bucket"}`, http.StatusOK, `"name":"new-bucket"`)
	if _, found := b.fake.buckets["new-bucket"]; !found {
		t.Error("the bucket was not created")
	}
	if got := b.expect(t, http.MethodPost, "buckets", `{"name":"new-bucket"}`, http.StatusConflict); errCode(t, got) != "ErrConflict" {
		t.Errorf("existing bucket: %s", got)
	}
	for _, body := range []string{`{"name":"ab"}`, `{"name":"Upper"}`, `{"name":"with.dot"}`, `{"name":"-start"}`, `{"name":"end-"}`, `{"name":"a/b"}`, `{"name":"../etc"}`,
		`{"name":"` + strings.Repeat("a", 64) + `"}`, `{}`, `[]`, `{"name":7}`, `not json`} {
		if got := b.expect(t, http.MethodPost, "buckets", body, http.StatusBadRequest); errCode(t, got) != "ErrBadRequest" {
			t.Errorf("%s: %s", body, got)
		}
	}
	b.expect(t, http.MethodPost, "buckets", `{"name":"`+strings.Repeat("a", maxBodyBytes)+`"}`, http.StatusRequestEntityTooLarge)
	if len(b.fake.buckets) != 3 {
		t.Errorf("a refused name reached the S3 server: %d buckets", len(b.fake.buckets))
	}
	// Every call that passed the role and CSRF checks is recorded before it is looked at, the refused ones too.
	audit := b.audit.String()
	if strings.Count(audit, `"body":{"name":"new-bucket"}`) != 2 || !strings.Contains(audit, `"body":{"name":"../etc"}`) || strings.Contains(audit, testSecret) {
		t.Errorf("audit: %s", audit)
	}
}

func TestObjectsAreListedByFolder(t *testing.T) {
	b := newS3Bench(t)
	b.expect(t, http.MethodGet, "buckets/photos/objects", "", http.StatusOK,
		`"bucket":"photos","prefix":"","folders":["2026/"],"objects":[{"key":"readme.txt","size":5,"modified":"2026-12-24T11:00:00.000Z"}],"next":""`)
	b.expect(t, http.MethodGet, "buckets/photos/objects?prefix="+url.QueryEscape("2026/"), "", http.StatusOK,
		`"folders":["2026/raw/"]`, `{"key":"2026/a.jpg","size":4,`, `{"key":"2026/b c+d.jpg","size":2,`)
	b.expect(t, http.MethodGet, "buckets/backup/objects", "", http.StatusOK, `"folders":[],"objects":[],"next":""`)
	if got := b.expect(t, http.MethodGet, "buckets/missing/objects", "", http.StatusNotFound); errCode(t, got) != "ErrNotFound" {
		t.Errorf("missing bucket: %s", got)
	}
	for _, prefix := range []string{"2026", "/2026/", "a//b/", "../", "a/../b/", "./", "a\x01/", `a\b/`, strings.Repeat("a", 1025) + "/"} {
		if got := b.expect(t, http.MethodGet, "buckets/photos/objects?prefix="+url.QueryEscape(prefix), "", http.StatusBadRequest); errCode(t, got) != "ErrBadRequest" {
			t.Errorf("prefix %q: %s", prefix, got)
		}
	}
}

func TestObjectsAreListedPageAfterPage(t *testing.T) {
	b := newS3Bench(t)
	b.fake.fill("backup", "", listPageKeys+5)
	b.fake.fill("backup", "sub/", 1)
	var first listingJSON
	decodeJSON(t, b.expect(t, http.MethodGet, "buckets/backup/objects", "", http.StatusOK), &first)
	if len(first.Objects) != listPageKeys || first.Next == "" || len(first.Folders) != 1 {
		t.Fatalf("first page: %d objects, next %q, folders %v", len(first.Objects), first.Next, first.Folders)
	}
	var second listingJSON
	decodeJSON(t, b.expect(t, http.MethodGet, "buckets/backup/objects?token="+url.QueryEscape(first.Next), "", http.StatusOK), &second)
	if len(second.Objects) != 5 || second.Next != "" || second.Objects[4].Key != fmt.Sprintf("object-%05d", listPageKeys+4) {
		t.Errorf("second page: %d objects, next %q", len(second.Objects), second.Next)
	}
	// rclone names the folders again on every page: the page of the browser shows each one once.
	if len(second.Folders) != 1 || second.Folders[0] != "sub/" {
		t.Errorf("second page: folders %v", second.Folders)
	}
}

func TestBucketNamesNeverLeaveTheSharedDrive(t *testing.T) {
	b := newS3Bench(t)
	for _, name := range []string{"%2e%2e", "%2e", "a%2Fb", "a%5Cb", "a%00b", strings.Repeat("a", 256)} {
		for _, call := range []string{"/objects", "/usage", "/exists?key=readme.txt", "/object?key=readme.txt"} {
			resp, got := b.call(t, http.MethodGet, "buckets/"+name+call, nil, nil)
			if resp.StatusCode != http.StatusBadRequest && resp.StatusCode != http.StatusNotFound {
				t.Errorf("GET buckets/%s%s: got %d %s", name, call, resp.StatusCode, got)
			}
		}
		resp, got := b.call(t, http.MethodDelete, "buckets/"+name+"?expect=0", nil, nil)
		if resp.StatusCode != http.StatusBadRequest && resp.StatusCode != http.StatusNotFound {
			t.Errorf("DELETE buckets/%s: got %d %s", name, resp.StatusCode, got)
		}
	}
	if len(b.fake.calls) != 0 {
		t.Errorf("a refused bucket name reached the S3 server: %v", b.fake.calls)
	}
	for _, name := range []string{"", ".", "..", "a/b", `a\b`, "a\nb", "a\x7fb", string([]byte{0xff, 0xfe})} {
		if checkBucket(name) == nil {
			t.Errorf("checkBucket accepts %q", name)
		}
	}
	for _, name := range []string{"photos", "My Folder", "été"} {
		if err := checkBucket(name); err != nil {
			t.Errorf("checkBucket refuses %q: %v", name, err)
		}
	}
}

func TestUsageCountsEveryObjectBelowAPrefix(t *testing.T) {
	b := newS3Bench(t)
	b.expect(t, http.MethodGet, "buckets/photos/usage", "", http.StatusOK, `{"objects":4,"bytes":17,"complete":true}`)
	b.expect(t, http.MethodGet, "buckets/photos/usage?prefix="+url.QueryEscape("2026/raw/"), "", http.StatusOK, `{"objects":1,"bytes":6,"complete":true}`)
	b.expect(t, http.MethodGet, "buckets/photos/usage?prefix=nofolder", "", http.StatusBadRequest)
	b.expect(t, http.MethodGet, "buckets/missing/usage", "", http.StatusNotFound)
	b.fake.fill("backup", "", 2*listPageKeys+5)
	b.expect(t, http.MethodGet, "buckets/backup/usage", "", http.StatusOK, fmt.Sprintf(`{"objects":%d,"bytes":%d,"complete":true}`, 2*listPageKeys+5, 3*(2*listPageKeys+5)))

	setup, err := b.cfg.load()
	if err != nil {
		t.Fatal(err)
	}
	client, err := newS3Client(setup)
	if err != nil {
		t.Fatal(err)
	}
	seen := 0
	complete, err := client.walk(context.Background(), "backup", "", 2, func(string, int64) bool { seen++; return true })
	if err != nil || complete || seen != 2*listPageKeys {
		t.Errorf("walk limited to 2 pages: complete %t, %d objects, %v", complete, seen, err)
	}
}

func TestThePageKnowsWhetherAnUploadWouldReplaceAnObject(t *testing.T) {
	b := newS3Bench(t)
	b.expect(t, http.MethodGet, "buckets/photos/exists?key="+url.QueryEscape("2026/b c+d.jpg"), "", http.StatusOK, `{"exists":true}`)
	b.expect(t, http.MethodGet, "buckets/photos/exists?key=2026%2Fnone.jpg", "", http.StatusOK, `{"exists":false}`)
	b.expect(t, http.MethodGet, "buckets/missing/exists?key=a", "", http.StatusOK, `{"exists":false}`)
	b.expect(t, http.MethodGet, "buckets/photos/exists?key=..%2Fa", "", http.StatusBadRequest, "ErrBadRequest")
	writeFile(t, filepath.Join(b.cfg.dir, "auth.env"), fmt.Sprintf("RCLONE_AUTH_KEY='\"%s,%s\"'\n", testKeyID, strings.Repeat("0", 40)))
	b.expect(t, http.MethodGet, "buckets/photos/exists?key=readme.txt", "", http.StatusBadGateway, "ErrS3")
}

func TestAnObjectIsDeleted(t *testing.T) {
	b := newS3Bench(t)
	b.expect(t, http.MethodDelete, "buckets/photos/object?key="+url.QueryEscape("2026/b c+d.jpg"), "", http.StatusOK, `{"deleted":"2026/b c+d.jpg"}`)
	if _, found := b.fake.buckets["photos"]["2026/b c+d.jpg"]; found || len(b.fake.buckets["photos"]) != 3 {
		t.Errorf("objects left: %d", len(b.fake.buckets["photos"]))
	}
	for _, key := range []string{"", "/a", "a/", "a//b", "../a", "a/./b", "a\tb"} {
		b.expect(t, http.MethodDelete, "buckets/photos/object?key="+url.QueryEscape(key), "", http.StatusBadRequest, "ErrBadRequest")
	}
	b.expect(t, http.MethodDelete, "buckets/missing/object?key=a", "", http.StatusNotFound, "ErrNotFound")
	audit := b.audit.String()
	if !strings.Contains(audit, `"key":["2026/b c+d.jpg"]`) || !strings.Contains(audit, `"bucket":"photos"`) {
		t.Errorf("audit: %s", audit)
	}
}

func TestAFolderIsDeletedOnlyWithTheCountTheUserSaw(t *testing.T) {
	b := newS3Bench(t)
	folder := "buckets/photos/objects?prefix=" + url.QueryEscape("2026/")
	b.expect(t, http.MethodDelete, folder+"&expect=2", "", http.StatusConflict, "there are now 3 objects, not 2")
	b.expect(t, http.MethodDelete, folder, "", http.StatusBadRequest, "expect")
	b.expect(t, http.MethodDelete, folder+"&expect=-1", "", http.StatusBadRequest, "expect")
	b.expect(t, http.MethodDelete, "buckets/photos/objects?expect=4", "", http.StatusBadRequest, "prefix")
	b.expect(t, http.MethodDelete, "buckets/photos/objects?prefix=2026&expect=3", "", http.StatusBadRequest, "ends with")
	if len(b.fake.buckets["photos"]) != 4 {
		t.Fatalf("a refused deletion removed objects: %d left", len(b.fake.buckets["photos"]))
	}
	b.expect(t, http.MethodDelete, folder+"&expect=3", "", http.StatusOK, `{"deleted":3}`)
	if len(b.fake.buckets["photos"]) != 1 {
		t.Errorf("objects left: %d", len(b.fake.buckets["photos"]))
	}
	b.fake.fill("backup", "many/", maxPurgeKeys+1)
	b.expect(t, http.MethodDelete, fmt.Sprintf("buckets/backup/objects?prefix=many/&expect=%d", maxPurgeKeys+1), "", http.StatusConflict, "more than 1000 objects")
	if len(b.fake.buckets["backup"]) != maxPurgeKeys+1 {
		t.Errorf("a refused deletion removed objects: %d left", len(b.fake.buckets["backup"]))
	}
}

func TestABucketIsDeletedWithItsObjects(t *testing.T) {
	b := newS3Bench(t)
	b.expect(t, http.MethodDelete, "buckets/photos?expect=3", "", http.StatusConflict, "there are now 4 objects")
	b.expect(t, http.MethodDelete, "buckets/photos", "", http.StatusBadRequest, "expect")
	b.expect(t, http.MethodDelete, "buckets/photos?expect=4", "", http.StatusOK, `{"deleted":4}`)
	if _, found := b.fake.buckets["photos"]; found {
		t.Error("the bucket is still there")
	}
	b.expect(t, http.MethodDelete, "buckets/photos?expect=0", "", http.StatusNotFound, "ErrNotFound")
	b.fake.folders["backup"] = true
	b.expect(t, http.MethodDelete, "buckets/backup?expect=0", "", http.StatusConflict, "folders without any object")
	if _, found := b.fake.buckets["backup"]; !found {
		t.Error("the bucket that could not be deleted is gone")
	}
	if strings.Count(b.audit.String(), "\n") != 5 || !strings.Contains(b.audit.String(), `"bucket":"photos","query":{"expect":["4"]}`) {
		t.Errorf("audit: %s", b.audit.String())
	}
}

func TestAnObjectIsDownloadedAsAFileNeverAsAPage(t *testing.T) {
	b := newS3Bench(t)
	resp, got := b.call(t, http.MethodGet, "buckets/photos/object?key="+url.QueryEscape("2026/b c+d.jpg"), nil, nil)
	if resp.StatusCode != http.StatusOK || got != "bb" {
		t.Fatalf("got %d %q", resp.StatusCode, got)
	}
	want := map[string]string{
		"Content-Type": "application/octet-stream", "Content-Disposition": "attachment; filename*=UTF-8''b%20c%2Bd.jpg",
		"X-Content-Type-Options": "nosniff", "X-Accel-Buffering": "no", "Content-Length": "2", "Access-Control-Allow-Origin": "",
	}
	for name, value := range want {
		if resp.Header.Get(name) != value {
			t.Errorf("header %s: got %q, want %q", name, resp.Header.Get(name), value)
		}
	}
	for path, status := range map[string]int{
		"buckets/photos/object?key=none.txt": http.StatusNotFound, "buckets/missing/object?key=a": http.StatusNotFound,
		"buckets/photos/object": http.StatusBadRequest, "buckets/photos/object?key=..%2Fa": http.StatusBadRequest,
	} {
		if resp, got := b.call(t, http.MethodGet, path, nil, nil); resp.StatusCode != status {
			t.Errorf("GET %s: got %d %s, want %d", path, resp.StatusCode, got, status)
		}
	}
	if b.audit.Len() != 0 {
		t.Errorf("a download is not a change: %s", b.audit.String())
	}
}

func TestAnObjectIsUploadedAsItArrives(t *testing.T) {
	b := newS3Bench(t)
	content := strings.Repeat("0123456789", 100_000)
	path := "buckets/backup/object?key=" + url.QueryEscape("dir/été 1+1.bin")
	resp, got := b.call(t, http.MethodPut, path, strings.NewReader(content), nil)
	if resp.StatusCode != http.StatusOK || !strings.Contains(got, `"bytes":1000000`) {
		t.Fatalf("got %d %s", resp.StatusCode, got)
	}
	if string(b.fake.buckets["backup"]["dir/été 1+1.bin"]) != content {
		t.Error("the object differs from what was sent")
	}
	if resp, got := b.call(t, http.MethodPut, "buckets/backup/object?key=empty", strings.NewReader(""), nil); resp.StatusCode != http.StatusOK {
		t.Errorf("empty object: got %d %s", resp.StatusCode, got)
	}
	if content, found := b.fake.buckets["backup"]["empty"]; !found || len(content) != 0 {
		t.Error("the empty object was not created")
	}
	if resp, got := b.call(t, http.MethodPut, "buckets/backup/object?key=x", io.NopCloser(strings.NewReader("no length")), nil); resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Errorf("upload without a length: got %d %s, want 413", resp.StatusCode, got)
	}
	for path, status := range map[string]int{"buckets/missing/object?key=a": http.StatusNotFound, "buckets/backup/object?key=a%2F": http.StatusBadRequest} {
		if resp, got := b.call(t, http.MethodPut, path, strings.NewReader("data"), nil); resp.StatusCode != status {
			t.Errorf("PUT %s: got %d %s, want %d", path, resp.StatusCode, got, status)
		}
	}
	audit := b.audit.String()
	if !strings.Contains(audit, `"bytes":1000000`) || !strings.Contains(audit, `"object":"backup/dir/été 1+1.bin"`) || strings.Contains(audit, "0123456789") {
		t.Errorf("audit: %.300s", audit)
	}
}

func TestAnUploadLargerThanTheLimitIsRefusedBeforeItIsRead(t *testing.T) {
	b := newS3Bench(t)
	conn, err := net.Dial("tcp", b.api.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	fmt.Fprintf(conn, "PUT %s%sbuckets/backup/object?key=big HTTP/1.1\r\nHost: nas\r\nX-UserId: %s\r\nX-UserRole: owner\r\n"+
		"X-Expected-Csrf-Token: %s\r\nX-Provided-Csrf-Token: %s\r\nContent-Length: %d\r\n\r\n", apiPrefix, s3Path, testUser, csrfToken, csrfToken, int64(maxUploadBytes)+1)
	resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusRequestEntityTooLarge || b.fake.sawCall("PUT") || b.audit.Len() != 0 {
		t.Errorf("got %d, calls %v, audit %q", resp.StatusCode, b.fake.calls, b.audit.String())
	}
}

func TestAChangeThatCannotBeRecordedIsNotApplied(t *testing.T) {
	b := newS3Bench(t)
	rec := &recorder{out: failingWriter{}, now: fixedNow}
	read := api{lio: lioReader{root: fakeLIO(t)}, poolID: testPool, nics: oneNIC, s3: b.cfg}
	wr := &writer{read: read, lio: &fakeChanger{t: t}, audit: rec, roles: []string{"owner"}, checkDir: func(string) error { return nil }}
	srv := httptest.NewServer(newServer("127.0.0.1:0", rec, read, wr).Handler)
	defer srv.Close()
	b.api = srv
	b.expect(t, http.MethodPost, "buckets", `{"name":"new-bucket"}`, http.StatusInternalServerError, "ErrInternal")
	resp, got := b.call(t, http.MethodPut, "buckets/backup/object?key=a", strings.NewReader("data"), nil)
	if resp.StatusCode != http.StatusInternalServerError || len(b.fake.calls) != 0 {
		t.Errorf("got %d %s, calls %v", resp.StatusCode, got, b.fake.calls)
	}
}

func TestTheCertificateIsDownloaded(t *testing.T) {
	b := newS3Bench(t)
	resp, got := b.call(t, http.MethodGet, "certificate", nil, nil)
	if resp.StatusCode != http.StatusOK || !strings.HasPrefix(got, "-----BEGIN CERTIFICATE-----") {
		t.Fatalf("got %d %.60s", resp.StatusCode, got)
	}
	if resp.Header.Get("Content-Disposition") != `attachment; filename="unas-s3.crt"` {
		t.Errorf("headers: %v", resp.Header)
	}
}

func TestAnswersOfTheS3ServerBecomeRefusals(t *testing.T) {
	cases := map[string]int{
		"NoSuchBucket": http.StatusNotFound, "NoSuchKey": http.StatusNotFound, "BucketAlreadyExists": http.StatusConflict,
		"BucketNotEmpty": http.StatusConflict, "InvalidBucketName": http.StatusBadRequest, "AccessDenied": http.StatusBadGateway,
	}
	for code, status := range cases {
		resp := &http.Response{StatusCode: 400, Body: io.NopCloser(strings.NewReader("<Error><Code>" + code + "</Code></Error>"))}
		refused, isRefusal := refusalOf(resp).(*refusal)
		if !isRefusal || refused.status != status {
			t.Errorf("%s: got %+v, want %d", code, refused, status)
		}
	}
	resp := &http.Response{StatusCode: 500, Body: io.NopCloser(strings.NewReader("not xml"))}
	if refused := refusalOf(resp).(*refusal); refused.status != http.StatusBadGateway || !strings.Contains(refused.msg, "500") {
		t.Errorf("unreadable answer: %+v", refused)
	}
}

func TestAnAnswerThatIsNotXMLIsAFailure(t *testing.T) {
	s3 := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, "<html>") }))
	defer s3.Close()
	setup := s3Setup{port: strconv.Itoa(s3.Listener.Addr().(*net.TCPAddr).Port), hosts: []string{"127.0.0.1"}, keyIDs: []string{testKeyID}, secret: testSecret,
		cert: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: s3.Certificate().Raw})}
	client, err := newS3Client(setup)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.buckets(context.Background()); err == nil || !strings.Contains(err.Error(), "decode the answer") {
		t.Errorf("got %v", err)
	}
	if state, _ := probe(context.Background(), setup); state != "error" {
		t.Errorf("state: got %s", state)
	}
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := client.buckets(canceled); err == nil {
		t.Error("a canceled call succeeded")
	}
}

// decodeJSON reads an answer of the page.
func decodeJSON(t *testing.T, raw string, out any) {
	t.Helper()
	if err := json.Unmarshal([]byte(raw), out); err != nil {
		t.Fatalf("decode %.200s: %v", raw, err)
	}
}
