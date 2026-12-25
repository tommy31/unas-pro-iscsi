package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
)

// The S3 page of the Drive extension. It is a client of the S3 server that
// s3-install.sh sets up (rclone serve s3), reached on the loopback with one of
// its key pairs: unas-iscsid never touches the files of the shared drive, so it
// needs no right on them, and what the page creates is created by rclone, like
// what any S3 client creates.
const (
	s3ScriptRoute = apiPrefix + "ext/s3.js"
	s3Route       = apiPrefix + "ext/s3/"

	s3Region         = "us-east-1"
	s3SignedHeaders  = "host;x-amz-content-sha256;x-amz-date"
	unsignedPayload  = "UNSIGNED-PAYLOAD"
	emptyPayloadHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

	s3DialTimeout = 3 * time.Second
	s3CallTimeout = 8 * time.Second
	// A bucket is measured for this long at most; the page then says that there is more.
	s3UsageBudget     = 5 * time.Second
	s3PurgeTimeout    = 60 * time.Second
	s3TransferTimeout = 30 * time.Minute

	// nginx refuses a larger request body before the service sees it.
	maxUploadBytes = 1 << 30
	maxAnswerBytes = 8 << 20
	maxKeyBytes    = 1024
	listPageKeys   = 1000
	// A bucket is measured over at most this many pages of listPageKeys objects.
	maxUsagePages = 50
	// The page deletes at most this many objects in one call.
	maxPurgeKeys = 1000
)

// s3Script is the S3 page, loaded by the extension script of the Drive web UI.
//
//go:embed ext/s3.js
var s3Script []byte

var (
	// What rclone accepts when it creates a bucket.
	bucketNamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$`)
	s3SharePattern    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$`)
	s3PortPattern     = regexp.MustCompile(`^[1-9][0-9]{3,4}$`)
	s3HostPattern     = regexp.MustCompile(`^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$`)
	authPairPattern   = regexp.MustCompile(`"([A-Za-z0-9]{3,128}),([A-Za-z0-9]{16,128})"`)
	authLinePattern   = regexp.MustCompile(`^RCLONE_AUTH_KEY='"[A-Za-z0-9]{3,128},[A-Za-z0-9]{16,128}"(,"[A-Za-z0-9]{3,128},[A-Za-z0-9]{16,128}")*'\n?$`)

	errS3NotConfigured = errors.New("the settings name no shared drive for S3")
	errS3NotInstalled  = errors.New("s3-install.sh has not created the certificate and the key pairs")
)

// s3Config says where the NAS keeps what the page needs: the settings file of
// the integration, and the directory where s3-install.sh puts the certificate
// and the key pairs.
type s3Config struct{ settings, dir string }

// s3Setup is what s3-install.sh left: where the server listens, the
// certificate to trust, and one key pair. The secret never leaves the service.
type s3Setup struct {
	share  string
	port   string
	hosts  []string
	cert   []byte
	keyIDs []string
	secret string
}

// s3Client signs and sends the calls of the page to the S3 server.
type s3Client struct {
	host   string
	keyID  string
	secret string
	http   *http.Client
	now    func() time.Time
}

// s3API serves the S3 page. wr gives the roles allowed to use it, the CSRF
// check and the audit file; it is nil when the service is read-only.
type s3API struct {
	cfg s3Config
	wr  *writer
}

// s3Call is one operation of the page on the S3 server: it returns the document to answer.
type s3Call func(ctx context.Context, c *s3Client, req *http.Request, body json.RawMessage) (any, error)

// s3BucketsFolder is the folder at the root of the shared drive that the S3
// server serves: its folders are the buckets, and nothing above it is reachable
// through S3. unas-s3.service serves the folder of the same name; the page
// takes the name from the status, never from a copy of its own.
const s3BucketsFolder = "buckets"

// s3StatusJSON tells the page what it can do, and the user how to connect a client.
type s3StatusJSON struct {
	State              string   `json:"state"`
	Detail             string   `json:"detail"`
	Share              string   `json:"share"`
	Folder             string   `json:"folder"`
	Endpoints          []string `json:"endpoints"`
	KeyIDs             []string `json:"keyIds"`
	CertificateExpires string   `json:"certificateExpires"`
	MaxUploadBytes     int64    `json:"maxUploadBytes"`
}

// bucketJSON is one bucket: a folder of the buckets folder of the shared drive.
type bucketJSON struct {
	Name    string `json:"name"`
	Created string `json:"created"`
}

// objectJSON is one object of a listing.
type objectJSON struct {
	Key      string `json:"key"`
	Size     int64  `json:"size"`
	Modified string `json:"modified"`
}

// listingJSON is one page of the content of a bucket below a prefix.
type listingJSON struct {
	Bucket  string       `json:"bucket"`
	Prefix  string       `json:"prefix"`
	Folders []string     `json:"folders"`
	Objects []objectJSON `json:"objects"`
	Next    string       `json:"next"`
}

// s3UsageJSON is the number and the size of the objects below a prefix.
// Complete is false when there were too many to count them all.
type s3UsageJSON struct {
	Objects  int   `json:"objects"`
	Bytes    int64 `json:"bytes"`
	Complete bool  `json:"complete"`
}

// listResult is the answer of S3 to ListObjectsV2.
type listResult struct {
	IsTruncated bool   `xml:"IsTruncated"`
	Next        string `xml:"NextContinuationToken"`
	Prefixes    []struct {
		Prefix string `xml:"Prefix"`
	} `xml:"CommonPrefixes"`
	Contents []struct {
		Key          string `xml:"Key"`
		Size         int64  `xml:"Size"`
		LastModified string `xml:"LastModified"`
	} `xml:"Contents"`
}

// settingValue returns the last value a settings file gives to a setting, as
// the shell scripts of the NAS read it.
func settingValue(text, name string) string {
	value := ""
	for _, line := range strings.Split(text, "\n") {
		if rest, found := strings.CutPrefix(line, name+"="); found {
			value = rest
		}
	}
	return value
}

// load reads the S3 settings, then the certificate and the key pairs.
func (c s3Config) load() (s3Setup, error) {
	raw, err := os.ReadFile(c.settings)
	if errors.Is(err, os.ErrNotExist) {
		return s3Setup{}, errS3NotConfigured
	}
	if err != nil {
		return s3Setup{}, fmt.Errorf("read the settings: %w", err)
	}
	text := string(raw)
	setup := s3Setup{share: settingValue(text, "S3_SHARE"), port: settingValue(text, "S3_PORT")}
	hosts := settingValue(text, "S3_HOSTS")
	if setup.share == "" || hosts == "" {
		return setup, errS3NotConfigured
	}
	setup.hosts = strings.Split(hosts, ",")
	valid := s3SharePattern.MatchString(setup.share) && s3PortPattern.MatchString(setup.port)
	for _, host := range setup.hosts {
		valid = valid && s3HostPattern.MatchString(host)
	}
	if !valid {
		return setup, fmt.Errorf("the S3 settings of %s are malformed: run s3-install.sh, which says what to fix", c.settings)
	}
	return c.loadCredentials(setup)
}

// loadCredentials adds the certificate and the key pairs to the setup.
func (c s3Config) loadCredentials(setup s3Setup) (s3Setup, error) {
	cert, certErr := os.ReadFile(filepath.Join(c.dir, "tls.crt"))
	auth, authErr := os.ReadFile(filepath.Join(c.dir, "auth.env"))
	if errors.Is(certErr, os.ErrNotExist) || errors.Is(authErr, os.ErrNotExist) {
		return setup, errS3NotInstalled
	}
	if err := errors.Join(certErr, authErr); err != nil {
		return setup, fmt.Errorf("read the S3 credentials: %w", err)
	}
	if !authLinePattern.Match(auth) {
		return setup, fmt.Errorf("%s is malformed: run s3-install.sh, which says what to fix", filepath.Join(c.dir, "auth.env"))
	}
	setup.cert = cert
	for i, pair := range authPairPattern.FindAllSubmatch(auth, -1) {
		setup.keyIDs = append(setup.keyIDs, string(pair[1]))
		if i == 0 {
			setup.secret = string(pair[2])
		}
	}
	return setup, nil
}

// newS3Client returns a client that reaches the server on the loopback, under
// the first name its certificate was made for, and trusts that certificate only.
func newS3Client(setup s3Setup) (*s3Client, error) {
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(setup.cert) {
		return nil, errors.New("the S3 certificate file holds no certificate")
	}
	loopback := net.JoinHostPort("127.0.0.1", setup.port)
	dialer := &net.Dialer{Timeout: s3DialTimeout}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return dialer.DialContext(ctx, network, loopback)
		},
		TLSClientConfig:     &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12},
		TLSHandshakeTimeout: s3DialTimeout,
		DisableKeepAlives:   true,
	}
	return &s3Client{
		host:  net.JoinHostPort(setup.hosts[0], setup.port),
		keyID: setup.keyIDs[0], secret: setup.secret,
		http: &http.Client{Transport: transport}, now: time.Now,
	}, nil
}

// s3Escape encodes a part of a path or of a query the way AWS signature
// version 4 expects: everything but letters, digits, '-', '_', '.' and '~'.
func s3Escape(text string, keepSlash bool) string {
	var out strings.Builder
	for i := 0; i < len(text); i++ {
		c := text[i]
		plain := c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || strings.IndexByte("-_.~", c) >= 0
		if plain || (keepSlash && c == '/') {
			out.WriteByte(c)
			continue
		}
		fmt.Fprintf(&out, "%%%02X", c)
	}
	return out.String()
}

// s3Query writes a query in the canonical form of the signature: sorted and encoded.
func s3Query(query url.Values) string {
	names := make([]string, 0, len(query))
	for name := range query {
		names = append(names, name)
	}
	sort.Strings(names)
	parts := make([]string, 0, len(names))
	for _, name := range names {
		parts = append(parts, s3Escape(name, false)+"="+s3Escape(query.Get(name), false))
	}
	return strings.Join(parts, "&")
}

// hmacSHA256 returns the keyed hash of a text.
func hmacSHA256(key []byte, text string) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(text))
	return mac.Sum(nil)
}

// signV4 adds the AWS signature version 4 to a request whose path and query
// are already in canonical form.
func signV4(req *http.Request, keyID, secret, payloadHash string, now time.Time) {
	stamp := now.UTC().Format("20060102T150405Z")
	day := stamp[:8]
	req.Header.Set("X-Amz-Date", stamp)
	req.Header.Set("X-Amz-Content-Sha256", payloadHash)
	canonical := strings.Join([]string{
		req.Method, req.URL.EscapedPath(), req.URL.RawQuery,
		"host:" + req.Host + "\nx-amz-content-sha256:" + payloadHash + "\nx-amz-date:" + stamp + "\n",
		s3SignedHeaders, payloadHash,
	}, "\n")
	scope := day + "/" + s3Region + "/s3/aws4_request"
	digest := sha256.Sum256([]byte(canonical))
	toSign := "AWS4-HMAC-SHA256\n" + stamp + "\n" + scope + "\n" + hex.EncodeToString(digest[:])
	key := []byte("AWS4" + secret)
	for _, part := range []string{day, s3Region, "s3", "aws4_request"} {
		key = hmacSHA256(key, part)
	}
	req.Header.Set("Authorization", fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		keyID, scope, s3SignedHeaders, hex.EncodeToString(hmacSHA256(key, toSign))))
}

// send signs one call and returns the answer of the server, which the caller
// closes. body is nil for a call without content; size is its length otherwise.
func (c *s3Client) send(ctx context.Context, method, resource string, query url.Values, body io.Reader, size int64) (*http.Response, error) {
	target := "https://" + c.host + s3Escape("/"+resource, true)
	if len(query) > 0 {
		target += "?" + s3Query(query)
	}
	hash := emptyPayloadHash
	if body == nil || size == 0 {
		body = http.NoBody
	} else {
		hash = unsignedPayload
	}
	req, err := http.NewRequestWithContext(ctx, method, target, body)
	if err != nil {
		return nil, fmt.Errorf("build the S3 call: %w", err)
	}
	req.ContentLength = size
	signV4(req, c.keyID, c.secret, hash, c.now())
	resp, err := c.http.Do(req)
	if errors.Is(err, syscall.ECONNREFUSED) {
		return nil, &refusal{http.StatusServiceUnavailable, "ErrS3Stopped", "the S3 server is not running"}
	}
	if err != nil {
		return nil, fmt.Errorf("call the S3 server: %w", err)
	}
	return resp, nil
}

// refusalOf turns an answer of the S3 server that is not a success into what the page shows.
func refusalOf(resp *http.Response) error {
	var doc struct {
		Code string `xml:"Code"`
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err == nil {
		err = xml.Unmarshal(raw, &doc)
	}
	if err != nil {
		log.Printf("WARNING unreadable error of the S3 server (HTTP %d): %v", resp.StatusCode, err)
	}
	switch doc.Code {
	case "NoSuchBucket":
		return &refusal{http.StatusNotFound, "ErrNotFound", "this bucket no longer exists"}
	case "NoSuchKey":
		return &refusal{http.StatusNotFound, "ErrNotFound", "this object no longer exists"}
	case "BucketAlreadyExists", "BucketAlreadyOwnedByYou":
		return conflict("a bucket with this name already exists")
	case "BucketNotEmpty":
		return conflict("the bucket is not empty: it may hold folders without any object, which only Drive or SMB can remove")
	case "InvalidBucketName", "InvalidArgument":
		return badRequest("the S3 server refuses this name")
	}
	return &refusal{http.StatusBadGateway, "ErrS3", fmt.Sprintf("the S3 server answered %d %.60q", resp.StatusCode, doc.Code)}
}

// call sends a call without content and decodes its XML answer into out, when out is not nil.
func (c *s3Client) call(ctx context.Context, method, resource string, query url.Values, out any) error {
	resp, err := c.send(ctx, method, resource, query, nil, 0)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusNoContent {
		return refusalOf(resp)
	}
	if out == nil {
		return nil
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxAnswerBytes))
	if err != nil {
		return fmt.Errorf("read the answer of the S3 server: %w", err)
	}
	if err := xml.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("decode the answer of the S3 server: %w", err)
	}
	return nil
}

// buckets lists the buckets, by name.
func (c *s3Client) buckets(ctx context.Context) ([]bucketJSON, error) {
	var doc struct {
		Buckets []struct {
			Name         string `xml:"Name"`
			CreationDate string `xml:"CreationDate"`
		} `xml:"Buckets>Bucket"`
	}
	if err := c.call(ctx, http.MethodGet, "", nil, &doc); err != nil {
		return nil, err
	}
	list := make([]bucketJSON, 0, len(doc.Buckets))
	for _, b := range doc.Buckets {
		list = append(list, bucketJSON{Name: b.Name, Created: b.CreationDate})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Name < list[j].Name })
	return list, nil
}

// list returns one page of the objects of a bucket below a prefix: the direct
// content only when folders is set, everything below otherwise.
func (c *s3Client) list(ctx context.Context, bucket, prefix, token string, folders bool) (listResult, error) {
	query := url.Values{"list-type": {"2"}, "max-keys": {strconv.Itoa(listPageKeys)}, "prefix": {prefix}}
	if folders {
		query.Set("delimiter", "/")
	}
	if token != "" {
		query.Set("continuation-token", token)
	}
	var page listResult
	err := c.call(ctx, http.MethodGet, bucket, query, &page)
	return page, err
}

// walk visits every object below a prefix, page after page, until visit
// returns false or maxPages pages were read. It reports whether it saw them all.
func (c *s3Client) walk(ctx context.Context, bucket, prefix string, maxPages int, visit func(key string, size int64) bool) (bool, error) {
	token := ""
	for range maxPages {
		page, err := c.list(ctx, bucket, prefix, token, false)
		if err != nil {
			return false, err
		}
		for _, object := range page.Contents {
			if !visit(object.Key, object.Size) {
				return false, nil
			}
		}
		if !page.IsTruncated || page.Next == "" {
			return true, nil
		}
		token = page.Next
	}
	return false, nil
}

// purge deletes the objects below a prefix. It refuses when there are more
// than maxPurgeKeys, or when their number is not the one the user was shown.
func (c *s3Client) purge(ctx context.Context, bucket, prefix string, expect int) (int, error) {
	var keys []string
	complete, err := c.walk(ctx, bucket, prefix, 2, func(key string, _ int64) bool {
		keys = append(keys, key)
		return len(keys) <= maxPurgeKeys
	})
	if err != nil {
		return 0, err
	}
	if !complete {
		return 0, conflict("more than %d objects: delete them with an S3 client, or delete the folder in Drive", maxPurgeKeys)
	}
	if len(keys) != expect {
		return 0, conflict("there are now %d objects, not %d: look at the content again before deleting it", len(keys), expect)
	}
	for done, key := range keys {
		if err := c.call(ctx, http.MethodDelete, bucket+"/"+key, nil, nil); err != nil {
			return done, fmt.Errorf("delete object %d of %d: %w", done+1, len(keys), err)
		}
	}
	return len(keys), nil
}

// checkBucket refuses a bucket name that is not one folder name.
func checkBucket(name string) error {
	if name == "" || len(name) > 255 || name == "." || name == ".." || !utf8.ValidString(name) || strings.ContainsFunc(name, unsafeRune) {
		return badRequest("this is not the name of a bucket")
	}
	return nil
}

// unsafeRune reports a character that has no place in the name of a bucket.
func unsafeRune(r rune) bool { return r == '/' || r == '\\' || r < 0x20 || r == 0x7f }

// checkKey refuses an object key that S3 clients could not use, or that would
// leave its bucket: empty, ".", or ".." path segments.
func checkKey(key string) error {
	if key == "" || len(key) > maxKeyBytes || !utf8.ValidString(key) {
		return badRequest("an object key holds 1 to %d bytes of text", maxKeyBytes)
	}
	for _, segment := range strings.Split(key, "/") {
		if segment == "" || segment == "." || segment == ".." {
			return badRequest("an object key cannot start or end with '/', nor hold '//', '.' or '..' as a folder")
		}
	}
	if strings.ContainsFunc(key, func(r rune) bool { return r < 0x20 || r == 0x7f || r == '\\' }) {
		return badRequest("an object key cannot hold control characters or backslashes")
	}
	return nil
}

// checkPrefix refuses a prefix that is neither empty nor a folder path ending with '/'.
func checkPrefix(prefix string) error {
	if prefix == "" {
		return nil
	}
	if !strings.HasSuffix(prefix, "/") {
		return badRequest("a folder prefix ends with '/'")
	}
	return checkKey(strings.TrimSuffix(prefix, "/"))
}

// allow accepts a call of the page from an allowed role only: the objects are
// data, which the other users of Drive must not read through this service. A
// change also needs the CSRF token of the session.
func (a s3API) allow(req *http.Request, change bool) error {
	if a.wr == nil {
		return &refusal{http.StatusNotImplemented, "ErrNotImplemented", "unas-iscsid is read-only: the S3 page is not available"}
	}
	if change {
		return a.wr.authorize(req)
	}
	if role := req.Header.Get("X-UserRole"); !contains(a.wr.roles, role) {
		return &refusal{http.StatusForbidden, "ErrForbidden", fmt.Sprintf("role %.40q may not use the S3 page", role)}
	}
	return nil
}

// client returns a client of the S3 server, or the refusal that tells the page why there is none.
func (a s3API) client() (*s3Client, error) {
	setup, err := a.cfg.load()
	if errors.Is(err, errS3NotConfigured) || errors.Is(err, errS3NotInstalled) {
		return nil, &refusal{http.StatusServiceUnavailable, "ErrS3NotInstalled", "the S3 server is not installed: " + err.Error()}
	}
	if err != nil {
		return nil, err
	}
	return newS3Client(setup)
}

// record writes one change of the page to the audit file, with what it is about.
func (a s3API) record(req *http.Request, about map[string]any) error {
	body, err := json.Marshal(about)
	if err != nil {
		return fmt.Errorf("encode the audit line: %w", err)
	}
	return a.wr.audit.record(exchange{Time: a.wr.audit.now(), Method: req.Method, Path: req.URL.Path, Body: body})
}

// allowTime gives one call longer than the service gives by default to read its content and write its answer.
func allowTime(w http.ResponseWriter, d time.Duration) {
	deadline := time.Now().Add(d)
	control := http.NewResponseController(w)
	if err := errors.Join(control.SetReadDeadline(deadline), control.SetWriteDeadline(deadline)); err != nil {
		log.Printf("WARNING cannot extend the deadline of a call: %v", err)
	}
}

// handle checks who asks, records a change with the bucket, key or prefix it is
// about, then runs the call within the given time and answers its document.
func (a s3API) handle(change bool, limit time.Duration, do s3Call) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		if err := a.allow(req, change); err != nil {
			respondError(w, req, err)
			return
		}
		body, status, err := readJSONBody(w, req)
		if err != nil {
			writeError(w, status, "ErrBadRequest", err.Error())
			return
		}
		client, err := a.client()
		if err != nil {
			respondError(w, req, err)
			return
		}
		if change {
			about := map[string]any{"bucket": req.PathValue("bucket"), "query": req.URL.Query(), "body": body}
			if err := a.record(req, about); err != nil {
				internalError(w, "record the change", err)
				return
			}
		}
		allowTime(w, limit+5*time.Second)
		ctx, cancel := context.WithTimeout(req.Context(), limit)
		defer cancel()
		result, err := do(ctx, client, req, body)
		if err != nil {
			respondError(w, req, err)
			return
		}
		if change {
			log.Printf("INFO applied %s %s", req.Method, req.URL.Path)
		}
		writeJSON(w, http.StatusOK, result)
	}
}

// routes registers the page and its calls.
func (a s3API) routes(mux *http.ServeMux) {
	mux.HandleFunc("GET "+s3ScriptRoute, serveS3Script)
	mux.HandleFunc("GET "+s3Route+"status", a.status)
	mux.HandleFunc("GET "+s3Route+"certificate", a.certificate)
	mux.HandleFunc("GET "+s3Route+"buckets", a.handle(false, s3CallTimeout, listBuckets))
	mux.HandleFunc("POST "+s3Route+"buckets", a.handle(true, s3CallTimeout, createBucket))
	mux.HandleFunc("DELETE "+s3Route+"buckets/{bucket}", a.handle(true, s3PurgeTimeout, deleteBucket))
	mux.HandleFunc("GET "+s3Route+"buckets/{bucket}/objects", a.handle(false, s3CallTimeout, listObjects))
	mux.HandleFunc("DELETE "+s3Route+"buckets/{bucket}/objects", a.handle(true, s3PurgeTimeout, deleteFolder))
	mux.HandleFunc("GET "+s3Route+"buckets/{bucket}/usage", a.handle(false, s3CallTimeout, measure))
	mux.HandleFunc("GET "+s3Route+"buckets/{bucket}/exists", a.handle(false, s3CallTimeout, objectExists))
	mux.HandleFunc("DELETE "+s3Route+"buckets/{bucket}/object", a.handle(true, s3CallTimeout, deleteObject))
	mux.HandleFunc("GET "+s3Route+"buckets/{bucket}/object", a.download)
	mux.HandleFunc("PUT "+s3Route+"buckets/{bucket}/object", a.upload)
}

// serveS3Script answers GET /ext/s3.js: the page, which changes with the binary.
func serveS3Script(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	if _, err := w.Write(s3Script); err != nil {
		log.Printf("ERROR send the S3 page: %v", err)
	}
}

// status answers GET /ext/s3/status: whether the server is configured,
// installed and running, and what a client needs to connect, secrets excepted.
func (a s3API) status(w http.ResponseWriter, req *http.Request) {
	if err := a.allow(req, false); err != nil {
		respondError(w, req, err)
		return
	}
	setup, err := a.cfg.load()
	doc := s3StatusJSON{State: "running", Share: setup.share, Folder: s3BucketsFolder, Endpoints: []string{}, KeyIDs: setup.keyIDs, MaxUploadBytes: maxUploadBytes}
	if doc.KeyIDs == nil {
		doc.KeyIDs = []string{}
	}
	for _, host := range setup.hosts {
		doc.Endpoints = append(doc.Endpoints, "https://"+net.JoinHostPort(host, setup.port))
	}
	switch {
	case errors.Is(err, errS3NotConfigured):
		doc.State, doc.Detail = "not_configured", err.Error()
	case errors.Is(err, errS3NotInstalled):
		doc.State, doc.Detail = "not_installed", err.Error()
	case err != nil:
		log.Printf("ERROR read the S3 setup: %v", err)
		doc.State, doc.Detail = "error", err.Error()
	default:
		doc.CertificateExpires = certificateExpiry(setup.cert)
		doc.State, doc.Detail = probe(req.Context(), setup)
	}
	writeJSON(w, http.StatusOK, doc)
}

// certificateExpiry returns the day the certificate of the server expires, or nothing when it cannot be read.
func certificateExpiry(certPEM []byte) string {
	block, _ := pem.Decode(certPEM)
	if block == nil {
		return ""
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return ""
	}
	return cert.NotAfter.UTC().Format(time.RFC3339)
}

// probe asks the server for its buckets and returns the state the page shows, with its cause.
func probe(ctx context.Context, setup s3Setup) (string, string) {
	client, err := newS3Client(setup)
	if err == nil {
		ctx, cancel := context.WithTimeout(ctx, s3DialTimeout)
		defer cancel()
		_, err = client.buckets(ctx)
	}
	var refused *refusal
	switch {
	case err == nil:
		return "running", ""
	case errors.As(err, &refused) && refused.code == "ErrS3Stopped":
		return "stopped", refused.msg
	}
	log.Printf("ERROR probe the S3 server: %v", err)
	return "error", "the S3 server does not answer as expected, see the journal of unas-iscsid and of unas-s3"
}

// certificate answers GET /ext/s3/certificate: the certificate the clients must trust. It is not a secret.
func (a s3API) certificate(w http.ResponseWriter, req *http.Request) {
	if err := a.allow(req, false); err != nil {
		respondError(w, req, err)
		return
	}
	setup, err := a.cfg.load()
	if err != nil {
		respondError(w, req, &refusal{http.StatusServiceUnavailable, "ErrS3NotInstalled", "no certificate yet: the S3 server is not installed"})
		return
	}
	w.Header().Set("Content-Type", "application/x-pem-file")
	w.Header().Set("Content-Disposition", `attachment; filename="unas-s3.crt"`)
	if _, err := w.Write(setup.cert); err != nil {
		log.Printf("ERROR send the S3 certificate: %v", err)
	}
}

// listBuckets answers GET /ext/s3/buckets.
func listBuckets(ctx context.Context, c *s3Client, _ *http.Request, _ json.RawMessage) (any, error) {
	buckets, err := c.buckets(ctx)
	return map[string][]bucketJSON{"buckets": buckets}, err
}

// createBucket answers POST /ext/s3/buckets: a new top-level folder in the shared drive.
func createBucket(ctx context.Context, c *s3Client, _ *http.Request, body json.RawMessage) (any, error) {
	var in struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(body, &in); err != nil {
		return nil, badRequest("body is not a bucket")
	}
	if !bucketNamePattern.MatchString(in.Name) {
		return nil, badRequest("bucket name: 3 to 63 lower-case letters, digits or '-', starting and ending with a letter or digit")
	}
	if err := c.call(ctx, http.MethodPut, in.Name, nil, nil); err != nil {
		return nil, err
	}
	return bucketJSON{Name: in.Name}, nil
}

// expected reads the number of objects the user was shown before asking to delete them.
func expected(req *http.Request) (int, error) {
	count, err := strconv.Atoi(req.URL.Query().Get("expect"))
	if err != nil || count < 0 {
		return 0, badRequest("expect: the number of objects shown before the deletion")
	}
	return count, nil
}

// deleteBucket answers DELETE /ext/s3/buckets/{bucket}?expect=N: its N objects, then the bucket.
func deleteBucket(ctx context.Context, c *s3Client, req *http.Request, _ json.RawMessage) (any, error) {
	bucket := req.PathValue("bucket")
	expect, err := expected(req)
	if err == nil {
		err = checkBucket(bucket)
	}
	if err != nil {
		return nil, err
	}
	deleted, err := c.purge(ctx, bucket, "", expect)
	if err != nil {
		return nil, err
	}
	if err := c.call(ctx, http.MethodDelete, bucket, nil, nil); err != nil {
		return nil, err
	}
	return map[string]int{"deleted": deleted}, nil
}

// deleteFolder answers DELETE /ext/s3/buckets/{bucket}/objects?prefix=P&expect=N: the N objects below a folder.
func deleteFolder(ctx context.Context, c *s3Client, req *http.Request, _ json.RawMessage) (any, error) {
	bucket, prefix := req.PathValue("bucket"), req.URL.Query().Get("prefix")
	expect, err := expected(req)
	if err == nil {
		err = errors.Join(checkBucket(bucket), checkPrefix(prefix))
	}
	if err != nil {
		return nil, firstRefusal(err)
	}
	if prefix == "" {
		return nil, badRequest("prefix: the folder to delete")
	}
	deleted, err := c.purge(ctx, bucket, prefix, expect)
	if err != nil {
		return nil, err
	}
	return map[string]int{"deleted": deleted}, nil
}

// firstRefusal returns the refusal an error holds, or the error itself.
func firstRefusal(err error) error {
	var refused *refusal
	if errors.As(err, &refused) {
		return refused
	}
	return err
}

// listObjects answers GET /ext/s3/buckets/{bucket}/objects?prefix=P&token=T:
// the folders and the objects directly below a prefix, one page at a time.
func listObjects(ctx context.Context, c *s3Client, req *http.Request, _ json.RawMessage) (any, error) {
	bucket, prefix := req.PathValue("bucket"), req.URL.Query().Get("prefix")
	if err := errors.Join(checkBucket(bucket), checkPrefix(prefix)); err != nil {
		return nil, firstRefusal(err)
	}
	page, err := c.list(ctx, bucket, prefix, req.URL.Query().Get("token"), true)
	if err != nil {
		return nil, err
	}
	doc := listingJSON{Bucket: bucket, Prefix: prefix, Folders: []string{}, Objects: []objectJSON{}}
	for _, folder := range page.Prefixes {
		doc.Folders = append(doc.Folders, folder.Prefix)
	}
	for _, object := range page.Contents {
		doc.Objects = append(doc.Objects, objectJSON{Key: object.Key, Size: object.Size, Modified: object.LastModified})
	}
	if page.IsTruncated {
		doc.Next = page.Next
	}
	return doc, nil
}

// measure answers GET /ext/s3/buckets/{bucket}/usage?prefix=P: how many objects there are below a prefix, and their size.
func measure(ctx context.Context, c *s3Client, req *http.Request, _ json.RawMessage) (any, error) {
	bucket, prefix := req.PathValue("bucket"), req.URL.Query().Get("prefix")
	if err := errors.Join(checkBucket(bucket), checkPrefix(prefix)); err != nil {
		return nil, firstRefusal(err)
	}
	var usage s3UsageJSON
	until := time.Now().Add(s3UsageBudget)
	complete, err := c.walk(ctx, bucket, prefix, maxUsagePages, func(_ string, size int64) bool {
		usage.Objects++
		usage.Bytes += size
		return time.Now().Before(until)
	})
	usage.Complete = complete
	return usage, err
}

// objectExists answers GET /ext/s3/buckets/{bucket}/exists?key=K: whether an upload would replace an object.
func objectExists(ctx context.Context, c *s3Client, req *http.Request, _ json.RawMessage) (any, error) {
	bucket, key := req.PathValue("bucket"), req.URL.Query().Get("key")
	if err := errors.Join(checkBucket(bucket), checkKey(key)); err != nil {
		return nil, firstRefusal(err)
	}
	resp, err := c.send(ctx, http.MethodHead, bucket+"/"+key, nil, nil, 0)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
		return map[string]bool{"exists": true}, nil
	case http.StatusNotFound:
		return map[string]bool{"exists": false}, nil
	}
	return nil, refusalOf(resp)
}

// deleteObject answers DELETE /ext/s3/buckets/{bucket}/object?key=K.
func deleteObject(ctx context.Context, c *s3Client, req *http.Request, _ json.RawMessage) (any, error) {
	bucket, key := req.PathValue("bucket"), req.URL.Query().Get("key")
	if err := errors.Join(checkBucket(bucket), checkKey(key)); err != nil {
		return nil, firstRefusal(err)
	}
	if err := c.call(ctx, http.MethodDelete, bucket+"/"+key, nil, nil); err != nil {
		return nil, err
	}
	return map[string]string{"deleted": key}, nil
}

// transfer checks who asks and what object a download or an upload is about.
// It returns the client and the object, or answers the refusal and returns nil.
func (a s3API) transfer(w http.ResponseWriter, req *http.Request, change bool) (*s3Client, string) {
	bucket, key := req.PathValue("bucket"), req.URL.Query().Get("key")
	err := a.allow(req, change)
	if err == nil {
		err = firstRefusal(errors.Join(checkBucket(bucket), checkKey(key)))
	}
	var client *s3Client
	if err == nil {
		client, err = a.client()
	}
	if err != nil {
		respondError(w, req, err)
		return nil, ""
	}
	return client, bucket + "/" + key
}

// download answers GET /ext/s3/buckets/{bucket}/object?key=K with the object,
// always as a file to save: an object must never run as a page of UniFi OS.
func (a s3API) download(w http.ResponseWriter, req *http.Request) {
	client, resource := a.transfer(w, req, false)
	if client == nil {
		return
	}
	allowTime(w, s3TransferTimeout)
	ctx, cancel := context.WithTimeout(req.Context(), s3TransferTimeout)
	defer cancel()
	resp, err := client.send(ctx, http.MethodGet, resource, nil, nil, 0)
	if err != nil {
		respondError(w, req, err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		respondError(w, req, refusalOf(resp))
		return
	}
	header := w.Header()
	header.Set("Content-Type", "application/octet-stream")
	header.Set("Content-Disposition", "attachment; filename*=UTF-8''"+s3Escape(path.Base(resource), false))
	header.Set("X-Content-Type-Options", "nosniff")
	// nginx would otherwise keep up to 1 GB of the object on the system disk when the browser is slow.
	header.Set("X-Accel-Buffering", "no")
	if resp.ContentLength >= 0 {
		header.Set("Content-Length", strconv.FormatInt(resp.ContentLength, 10))
	}
	log.Printf("INFO S3 download of %q by user %.40q", resource, req.Header.Get("X-UserId"))
	if _, err := io.Copy(w, resp.Body); err != nil {
		log.Printf("WARNING S3 download of %q interrupted: %v", resource, err)
	}
}

// upload answers PUT /ext/s3/buckets/{bucket}/object?key=K: the content goes
// to the S3 server as it arrives, in one request, which rclone writes to disk
// as it arrives too. Nothing is held in memory.
func (a s3API) upload(w http.ResponseWriter, req *http.Request) {
	client, resource := a.transfer(w, req, true)
	if client == nil {
		return
	}
	size := req.ContentLength
	if size < 0 || size > maxUploadBytes {
		respondError(w, req, &refusal{http.StatusRequestEntityTooLarge, "ErrTooLarge",
			fmt.Sprintf("an upload from this page holds at most %d bytes and says its size: use an S3 client for more", int64(maxUploadBytes))})
		return
	}
	if err := a.record(req, map[string]any{"object": resource, "bytes": size}); err != nil {
		internalError(w, "record the change", err)
		return
	}
	allowTime(w, s3TransferTimeout)
	ctx, cancel := context.WithTimeout(req.Context(), s3TransferTimeout)
	defer cancel()
	resp, err := client.send(ctx, http.MethodPut, resource, nil, req.Body, size)
	if err != nil {
		respondError(w, req, err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		respondError(w, req, refusalOf(resp))
		return
	}
	log.Printf("INFO applied %s %s (%d bytes)", req.Method, req.URL.Path, size)
	writeJSON(w, http.StatusOK, map[string]any{"object": resource, "bytes": size})
}
