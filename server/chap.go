package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"net/http"
	"regexp"
)

const (
	extensionRoute = apiPrefix + "ext/drive.js"
	chapRoute      = apiPrefix + "ext/host-groups/{id}/chap"
	redacted       = "[redacted]"
)

// extensionScript runs in the Drive web UI, loaded by the nginx rule
// shared-runnable-iscsi-ext.conf. It is part of the binary so that the script
// and the API it calls always match.
//
//go:embed ext/drive.js
var extensionScript []byte

var (
	chapUserPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:@-]{0,62}$`)
	// Twelve characters is the minimum of RFC 7143. Quotes, backslashes and
	// spaces are left out: initiator configuration files do not agree on them.
	chapSecretPattern = regexp.MustCompile(`^[A-Za-z0-9!#$%&()*+,./:;<=>?@^_{|}~-]{12,32}$`)
)

// chapJSON is the CHAP setting of one host group. The secret is never sent back.
type chapJSON struct {
	Enabled  bool   `json:"enabled"`
	Username string `json:"username"`
}

// chapRequest is the body of PATCH /ext/host-groups/{id}/chap.
type chapRequest struct {
	Enabled  bool   `json:"enabled"`
	Username string `json:"username"`
	Secret   string `json:"secret"`
}

// serveExtension answers GET /ext/drive.js. The browser checks for a newer
// script at each page load: the script changes with the binary.
func serveExtension(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	if _, err := w.Write(extensionScript); err != nil {
		internalError(w, "send the extension script", err)
	}
}

// getCHAP answers GET /ext/host-groups/{id}/chap.
func (a api) getCHAP(w http.ResponseWriter, req *http.Request) {
	targets, err := a.lio.targets()
	if err != nil {
		internalError(w, "read targets", err)
		return
	}
	for _, t := range targets {
		if hostGroupID(t.IQN) == req.PathValue("id") {
			writeJSON(w, http.StatusOK, chapJSON{Enabled: t.CHAP, Username: t.CHAPUser})
			return
		}
	}
	writeError(w, http.StatusNotFound, "ErrNotFound", "no host group with this identifier")
}

// refuseSecret answers a CHAP change when the service is read-only. The
// recorder must not see this call: it would write the secret to its file.
func refuseSecret(w http.ResponseWriter, _ *http.Request) {
	writeError(w, http.StatusNotImplemented, "ErrNotImplemented", "unas-iscsid is read-only: CHAP cannot be changed")
}

// withoutSecret returns a CHAP request as the audit file may keep it.
func withoutSecret(body json.RawMessage) json.RawMessage {
	var in chapRequest
	if err := json.Unmarshal(body, &in); err != nil {
		return json.RawMessage(`"` + redacted + `"`)
	}
	if in.Secret != "" {
		in.Secret = redacted
	}
	safe, err := json.Marshal(in)
	if err != nil {
		return json.RawMessage(`"` + redacted + `"`)
	}
	return safe
}

// checkCHAP validates the credentials of a host group that will require CHAP.
// Its messages never repeat the secret.
func checkCHAP(in chapRequest) error {
	switch {
	case !chapUserPattern.MatchString(in.Username) || in.Username == unsetAuth:
		return badRequest("CHAP user name: 1 to 63 letters, digits, '.', '_', ':', '@' or '-', starting with a letter or digit")
	case !chapSecretPattern.MatchString(in.Secret):
		return badRequest("CHAP secret: 12 to 32 letters, digits or punctuation, without space, quote or backslash")
	}
	return nil
}

// setCHAP answers PATCH /ext/host-groups/{id}/chap: every host of the group
// must then log in with the given credentials, or with none when CHAP is
// switched off. Hosts that are connected stay connected until they log in again.
func (wr *writer) setCHAP(ctx context.Context, id string, body json.RawMessage) (any, error) {
	var in chapRequest
	if err := json.Unmarshal(body, &in); err != nil {
		return nil, badRequest("body is not a CHAP setting")
	}
	params := map[string]any{"enabled": in.Enabled}
	if in.Enabled {
		if err := checkCHAP(in); err != nil {
			return nil, err
		}
		params["userid"], params["password"] = in.Username, in.Secret
	}
	state, err := wr.state()
	if err != nil {
		return nil, err
	}
	for _, t := range state.targets {
		if hostGroupID(t.IQN) != id {
			continue
		}
		params["iqn"] = t.IQN
		if err := wr.lio.apply(ctx, "set_chap", params); err != nil {
			return nil, err
		}
		return wr.findCHAP(t.IQN)
	}
	return nil, notFound("host group")
}

// findCHAP returns the CHAP setting the panel expects after a change.
func (wr *writer) findCHAP(iqn string) (any, error) {
	targets, err := wr.read.lio.targets()
	if err != nil {
		return nil, err
	}
	for _, t := range targets {
		if t.IQN == iqn {
			return chapJSON{Enabled: t.CHAP, Username: t.CHAPUser}, nil
		}
	}
	return nil, notFound("host group")
}
