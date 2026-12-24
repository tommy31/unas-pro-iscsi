#!/bin/bash
# Put the iSCSI rules back into the nginx include directory of UniFi OS, then reload nginx.
# nginx.service empties that directory each time it starts, and unifi-core writes its own rules again.
# Run by unas-iscsi-nginx.service after every nginx start. Safe to run again.
set -euo pipefail

BASE=/persistent/unas-iscsi
SRC=$BASE/nginx
DEST=/data/unifi-core/config/http
REJECTED=$BASE/rejected
RULES="shared-runnable-iscsi-flag.conf shared-runnable-iscsi-api.conf shared-runnable-iscsi-ext.conf"
# Our rules proxy to the Drive upstream: they are only valid once unifi-core has written these.
NEEDED="shared-runnable-drive.conf upstream-drive_api_backend.conf"
WAIT_SECONDS=300
SETTLE_SECONDS=10

# Print an informational line to the journal.
log() { echo "unas-iscsi: $*"; }

# Print an error with its remediation and stop.
fail() { echo "unas-iscsi: ERROR: $*" >&2; exit 1; }

# Tell whether unifi-core has finished writing: the Drive rules exist and the directory is quiet.
drive_rules_ready() {
    local name
    for name in $NEEDED; do
        [ -s "$DEST/$name" ] || return 1
    done
    [ $(( $(date +%s) - $(stat -c %Y "$DEST") )) -ge "$SETTLE_SECONDS" ]
}

# Move our rules out of nginx's reach, keeping them for inspection.
reject_rules() {
    local name
    mkdir -p "$REJECTED"
    for name in $RULES; do
        mv "$DEST/$name" "$REJECTED/$name"
    done
}

[ "$(id -u)" -eq 0 ] || fail "must run as root"
command -v nginx >/dev/null || fail "nginx not found"
for name in $RULES; do
    [ -r "$SRC/$name" ] || fail "missing $SRC/$name; copy the nginx rules again"
done

deadline=$(( $(date +%s) + WAIT_SECONDS ))
until drive_rules_ready; do
    [ "$(date +%s)" -lt "$deadline" ] || fail "the Drive nginx rules did not appear in $DEST within ${WAIT_SECONDS}s; iSCSI rules not installed"
    sleep 2
done

for name in $RULES; do
    install -m 0644 "$SRC/$name" "$DEST/$name"
done
# A configuration nginx refuses must never stay in place: its next reload would fail for the whole UniFi OS UI.
if ! nginx -t; then
    reject_rules
    if nginx -t; then
        fail "nginx refused the iSCSI rules; they were moved to $REJECTED and nginx was not reloaded"
    fi
    fail "nginx configuration is invalid even without the iSCSI rules; they were moved to $REJECTED, check nginx -t"
fi
nginx -s reload
log "iSCSI nginx rules installed in $DEST, nginx reloaded"
