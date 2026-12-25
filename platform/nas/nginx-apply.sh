#!/bin/bash
# Put the rules of the kit back into the nginx include directory of UniFi OS, then reload nginx.
# nginx.service empties that directory each time it starts, and unifi-core writes its own rules again.
# The rules go in by group, each one checked by nginx on its own: a group that nginx refuses is taken
# out alone and the others stay. The outcome of each group is written to STATE.
# Run by unas-iscsi-nginx.service after every nginx start and after an update of Drive. Safe to run again.
set -euo pipefail

BASE=/persistent/unas-iscsi
SRC=$BASE/nginx
DEST=/data/unifi-core/config/http
REJECTED=$BASE/rejected
# One line per group: its name, its state (active, off, refused, failed or skipped), then a detail.
STATE=/run/unas-iscsi-nginx.state
# Drive names its main script in its manifest: the extension rule is written for that name.
MANIFEST=/usr/share/unifi-drive/config/config.json
DRIVE_UI=/usr/share/unifi-drive/ui
SERVICE=unas-iscsid.service
SCREENS_RULES="shared-runnable-iscsi-flag.conf shared-runnable-iscsi-api.conf"
EXTENSION_RULE=shared-runnable-iscsi-ext.conf
# Copied next to the rules: the nginx workers serve it, and they cannot read BASE.
EXTENSION_LOADER=unas-iscsi-ext-loader.js
KUBERNETES_RULE=shared-runnable-iscsi-csi.conf
# Our rules proxy to the Drive upstream: they are only valid once unifi-core has written these.
NEEDED="shared-runnable-drive.conf upstream-drive_api_backend.conf"
WAIT_SECONDS=300
SETTLE_SECONDS=10
# An update of Drive replaces its files one by one: its manifest can name a script that is not there yet.
SCRIPT_WAIT_SECONDS=20

report=""
problems=no
nginx_checked=no
drive_script=""
extension_problem=""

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

# Note the outcome of one group, for the journal and for the state file.
record() {
    local group=$1 state=$2 detail=${3:-}
    report="$report$group $state${detail:+ $detail}"$'\n'
    case $state in
        refused|failed)
            problems=yes
            echo "unas-iscsi: ERROR: $group rules $state${detail:+: $detail}" >&2
            ;;
        *) log "$group rules $state${detail:+: $detail}" ;;
    esac
}

# Ask nginx whether it accepts its configuration with the files just added, and take them out if not.
# A configuration nginx refuses must never stay in place: its next reload would fail for the whole UniFi OS UI.
accepted() {
    local name
    if nginx -t; then
        nginx_checked=yes
        return 0
    fi
    mkdir -p "$REJECTED"
    for name in "$@"; do
        mv "$DEST/$name" "$REJECTED/$name"
    done
    # Until nginx has accepted its configuration once, the refusal may come from a file that is not ours.
    if [ "$nginx_checked" = no ]; then
        nginx -t || fail "nginx configuration is invalid even without the rules of the kit; none is installed, check nginx -t"
        nginx_checked=yes
    fi
    return 1
}

# Print the file name of the main script of Drive, as the manifest of Drive gives it.
read_drive_script() {
    python3 -I -c 'import json, sys
print(json.load(open(sys.argv[1], encoding="utf-8"))["manifest"]["ui"]["index"])' "$MANIFEST"
}

# Find what the extension rule needs, before any file of nginx is touched: the addition module of nginx and
# the main script of Drive. Sets drive_script, or extension_problem when the rule cannot be written.
prepare_extension() {
    local deadline
    if [[ "$(nginx -V 2>&1)" != *http_addition_module* ]]; then
        extension_problem="this nginx has no addition module (--with-http_addition_module)"
        return 0
    fi
    if ! drive_script=$(read_drive_script); then
        extension_problem="cannot read the name of the main script of Drive (manifest.ui.index) in $MANIFEST"
        return 0
    fi
    # The name goes into an nginx rule: nothing but a plain file name is accepted.
    if [[ ! "$drive_script" =~ ^[A-Za-z0-9._-]+\.js$ ]]; then
        extension_problem="$MANIFEST does not give a script file name in manifest.ui.index"
        return 0
    fi
    deadline=$(( $(date +%s) + SCRIPT_WAIT_SECONDS ))
    until [ -r "$DRIVE_UI/$drive_script" ]; do
        if [ "$(date +%s)" -ge "$deadline" ]; then
            extension_problem="$MANIFEST names $drive_script, which is not in $DRIVE_UI"
            return 0
        fi
        sleep 2
    done
}

# The iSCSI screens of Drive: the flag that shows them, and the route of their calls to unas-iscsid.
apply_screens() {
    local name
    for name in $SCREENS_RULES; do
        install -m 0644 "$SRC/$name" "$DEST/$name"
    done
    # shellcheck disable=SC2086
    if accepted $SCREENS_RULES; then
        record screens active
    else
        record screens refused "moved to $REJECTED"
    fi
}

# The extension of the Drive interface: nginx appends the loader to the main script of Drive.
apply_extension() {
    # The loader asks for the extension script through the route of the iSCSI screens.
    if [ ! -e "$DEST/shared-runnable-iscsi-api.conf" ]; then
        record extension skipped "needs the screens rules"
        return 0
    fi
    if [ -n "$extension_problem" ]; then
        record extension failed "$extension_problem"
        return 0
    fi
    # The rule is a template: the name of the script is written into it here.
    sed "s/@DRIVE_SCRIPT@/$drive_script/g" "$SRC/$EXTENSION_RULE" | install -m 0644 /dev/stdin "$DEST/$EXTENSION_RULE"
    install -m 0644 "$SRC/$EXTENSION_LOADER" "$DEST/$EXTENSION_LOADER"
    if accepted "$EXTENSION_RULE" "$EXTENSION_LOADER"; then
        record extension active "$drive_script"
    else
        record extension refused "moved to $REJECTED"
    fi
}

# The volume API for Kubernetes: published only while unas-iscsid is set to serve it.
apply_kubernetes() {
    local command
    if ! command=$(systemctl show "$SERVICE" --property ExecStart --value); then
        record kubernetes failed "cannot read the command of $SERVICE"
        return 0
    fi
    if [[ "$command" != *-csi-listen* ]]; then
        record kubernetes off
        return 0
    fi
    install -m 0644 "$SRC/$KUBERNETES_RULE" "$DEST/$KUBERNETES_RULE"
    if accepted "$KUBERNETES_RULE"; then
        record kubernetes active
    else
        record kubernetes refused "moved to $REJECTED"
    fi
}

[ "$(id -u)" -eq 0 ] || fail "must run as root"
for tool in nginx python3 systemctl; do
    command -v "$tool" >/dev/null || fail "$tool not found"
done
for name in $SCREENS_RULES $EXTENSION_RULE $EXTENSION_LOADER $KUBERNETES_RULE; do
    [ -r "$SRC/$name" ] || fail "missing $SRC/$name; copy the nginx rules again"
done
# The state of an earlier run must not outlive it.
rm -f -- "$STATE"

deadline=$(( $(date +%s) + WAIT_SECONDS ))
until drive_rules_ready; do
    [ "$(date +%s)" -lt "$deadline" ] || fail "the Drive nginx rules did not appear in $DEST within ${WAIT_SECONDS}s; no rule of the kit is installed"
    sleep 2
done
prepare_extension

# Each group is judged on what this run installs: nothing of an earlier run stays in the way.
for name in $SCREENS_RULES $EXTENSION_RULE $EXTENSION_LOADER $KUBERNETES_RULE; do
    rm -f -- "$DEST/$name"
done
apply_screens
apply_extension
apply_kubernetes
nginx -s reload
printf '%s' "$report" > "$STATE.new"
mv "$STATE.new" "$STATE"
[ "$problems" = no ] || fail "nginx reloaded without some rules of the kit; see $STATE"
log "rules of the kit installed in $DEST, nginx reloaded"
