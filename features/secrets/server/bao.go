package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	baoTimeout  = 5 * time.Second
	maxBaoBytes = 1 << 20
)

// Sentinel errors of the vault. The service never shows OpenBao's own text.
var (
	errNotFound = errors.New("no such secret")
	errSealed   = errors.New("vault sealed")
	errStopped  = errors.New("vault not running")
	errRefused  = errors.New("vault refused the operation")
	errFailed   = errors.New("vault gave an unexpected answer")
	errExists   = errors.New("secret already exists")
)

// casMismatch is the text OpenBao sends with a 400 when a check-and-set write finds another version.
const casMismatch = "check-and-set"

// baoClient calls the KV v2 engine of OpenBao over its HTTP API.
type baoClient struct {
	base   string
	mount  string
	token  string
	client *http.Client
}

// newBaoClient returns a client for the OpenBao at base; redirects are never followed.
func newBaoClient(base, mount, token string) *baoClient {
	return &baoClient{
		base:  base,
		mount: mount,
		token: token,
		client: &http.Client{
			Timeout:       baoTimeout,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

// loadBaoToken reads the OpenBao token from a regular file that only its owner can read.
// The token is never logged and never part of an error message.
func loadBaoToken(path string) (string, error) {
	info, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("-bao-token-file: %w", err)
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("-bao-token-file %s is not a regular file", path)
	}
	if info.Mode().Perm()&0o077 != 0 {
		return "", fmt.Errorf("-bao-token-file %s is readable by group or others: chmod 600 it", path)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("-bao-token-file: %w", err)
	}
	token := strings.TrimSpace(string(raw))
	if token == "" {
		return "", fmt.Errorf("-bao-token-file %s is empty", path)
	}
	return token, nil
}

// call sends one request to OpenBao and returns the body of a 2xx answer.
func (b *baoClient) call(ctx context.Context, method, route string, payload any) ([]byte, error) {
	var reader io.Reader
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			return nil, fmt.Errorf("encode request: %w", err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, b.base+"/v1/"+route, reader)
	if err != nil {
		return nil, fmt.Errorf("build request: %w", err)
	}
	req.Header.Set("X-Vault-Token", b.token)
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := b.client.Do(req)
	if err != nil {
		return nil, transportError(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBaoBytes+1))
	if err != nil {
		return nil, fmt.Errorf("%w: read answer", errFailed)
	}
	if len(body) > maxBaoBytes {
		return nil, fmt.Errorf("%w: answer larger than 1 MiB", errFailed)
	}
	if resp.StatusCode == http.StatusBadRequest && bytes.Contains(body, []byte(casMismatch)) {
		return nil, errExists
	}
	if err := statusError(resp.StatusCode); err != nil {
		return nil, err
	}
	return body, nil
}

// statusError maps a status of OpenBao to the error of the service; nil for 2xx.
func statusError(status int) error {
	switch {
	case status >= 200 && status < 300:
		return nil
	case status == http.StatusNotFound:
		return errNotFound
	case status == http.StatusServiceUnavailable:
		return errSealed
	case status == http.StatusForbidden:
		return errRefused
	}
	return fmt.Errorf("%w: status %d", errFailed, status)
}

// transportError maps a failed request: a refused connection means the vault is stopped.
func transportError(err error) error {
	if errors.Is(err, syscall.ECONNREFUSED) {
		return errStopped
	}
	return fmt.Errorf("%w: request failed", errFailed)
}

// malformed reports an answer of OpenBao that does not have the expected shape.
// It names no part of the answer, which may hold a value.
func malformed(what string) error {
	return fmt.Errorf("%w: malformed %s", errFailed, what)
}

// sealInfo is the answer of sys/seal-status.
type sealInfo struct {
	Sealed  bool   `json:"sealed"`
	Version string `json:"version"`
}

// SealStatus reads whether the vault is sealed and the version it runs.
func (b *baoClient) SealStatus(ctx context.Context) (sealInfo, error) {
	body, err := b.call(ctx, http.MethodGet, "sys/seal-status", nil)
	if err != nil {
		return sealInfo{}, err
	}
	var info sealInfo
	if err := json.Unmarshal(body, &info); err != nil {
		return sealInfo{}, malformed("seal status")
	}
	return info, nil
}

// List returns the keys directly under prefix ("" is the mount root, otherwise it ends with "/").
// Entries that are folders end with "/". A prefix with nothing under it gives no keys.
func (b *baoClient) List(ctx context.Context, prefix string) ([]string, error) {
	body, err := b.call(ctx, "LIST", b.mount+"/metadata/"+prefix, nil)
	if errors.Is(err, errNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out struct {
		Data struct {
			Keys []string `json:"keys"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, malformed("secret list")
	}
	return out.Data.Keys, nil
}

// secretMeta is the metadata of a secret: its current version and every version.
type secretMeta struct {
	Current  int
	Created  time.Time
	Updated  time.Time
	Versions []versionEntry
}

// Metadata reads the versions and the times of the secret called name.
func (b *baoClient) Metadata(ctx context.Context, name string) (secretMeta, error) {
	body, err := b.call(ctx, http.MethodGet, b.mount+"/metadata/"+name, nil)
	if err != nil {
		return secretMeta{}, err
	}
	return parseMetadata(body)
}

// rawMetadata is the metadata answer of KV v2.
type rawMetadata struct {
	Data struct {
		Created  string `json:"created_time"`
		Updated  string `json:"updated_time"`
		Current  int    `json:"current_version"`
		Versions map[string]struct {
			Created   string `json:"created_time"`
			Deletion  string `json:"deletion_time"`
			Destroyed bool   `json:"destroyed"`
		} `json:"versions"`
	} `json:"data"`
}

// parseMetadata converts the metadata answer of KV v2; versions are sorted by number.
func parseMetadata(body []byte) (secretMeta, error) {
	var raw rawMetadata
	if err := json.Unmarshal(body, &raw); err != nil {
		return secretMeta{}, malformed("metadata")
	}
	meta := secretMeta{Current: raw.Data.Current, Versions: []versionEntry{}}
	var err error
	if meta.Created, err = parseStamp(raw.Data.Created); err != nil {
		return secretMeta{}, err
	}
	if meta.Updated, err = parseStamp(raw.Data.Updated); err != nil {
		return secretMeta{}, err
	}
	for num, v := range raw.Data.Versions {
		entry, err := versionOf(num, v.Created, v.Deletion != "", v.Destroyed)
		if err != nil {
			return secretMeta{}, err
		}
		meta.Versions = append(meta.Versions, entry)
	}
	sort.Slice(meta.Versions, func(i, j int) bool { return meta.Versions[i].Version < meta.Versions[j].Version })
	return meta, nil
}

// versionOf builds the entry of one version from its number and its fields.
func versionOf(num, created string, deleted, destroyed bool) (versionEntry, error) {
	n, err := strconv.Atoi(num)
	if err != nil {
		return versionEntry{}, malformed("version number")
	}
	at, err := parseStamp(created)
	if err != nil {
		return versionEntry{}, err
	}
	return versionEntry{Version: n, Created: at, Deleted: deleted, Destroyed: destroyed}, nil
}

// parseStamp reads a time of OpenBao; an empty time is the zero time.
func parseStamp(text string) (time.Time, error) {
	if text == "" {
		return time.Time{}, nil
	}
	at, err := time.Parse(time.RFC3339Nano, text)
	if err != nil {
		return time.Time{}, malformed("time")
	}
	return at, nil
}

// Read returns the key and value pairs of the current version of the secret called name.
func (b *baoClient) Read(ctx context.Context, name string) (map[string]string, error) {
	body, err := b.call(ctx, http.MethodGet, b.mount+"/data/"+name, nil)
	if err != nil {
		return nil, err
	}
	var raw struct {
		Data struct {
			Data map[string]any `json:"data"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, malformed("secret")
	}
	return textOf(raw.Data.Data)
}

// textOf returns the text of each stored value: strings as they are, other values as JSON.
func textOf(data map[string]any) (map[string]string, error) {
	out := make(map[string]string, len(data))
	for key, value := range data {
		if text, ok := value.(string); ok {
			out[key] = text
			continue
		}
		raw, err := json.Marshal(value)
		if err != nil {
			return nil, malformed("value")
		}
		out[key] = string(raw)
	}
	return out, nil
}

// Write stores data as a new version of the secret called name. With mustBeNew the write is a
// check-and-set on version 0: OpenBao refuses it when the secret already exists (errExists).
func (b *baoClient) Write(ctx context.Context, name string, data map[string]string, mustBeNew bool) error {
	payload := map[string]any{"data": data}
	if mustBeNew {
		payload["options"] = map[string]int{"cas": 0}
	}
	_, err := b.call(ctx, http.MethodPost, b.mount+"/data/"+name, payload)
	return err
}

// Delete removes every version and the metadata of the secret called name.
func (b *baoClient) Delete(ctx context.Context, name string) error {
	_, err := b.call(ctx, http.MethodDelete, b.mount+"/metadata/"+name, nil)
	return err
}
