#!/bin/bash
# Test of the React override: make the nginx of UniFi OS append the override to the main script of Drive.
# The override is the one script build.js makes from the files of core/, pages/ and drive/.
# Usage, on a computer: node experiments/react-override/build.js, then copy to /persistent/unas-kit-test/
#   on the NAS: apply.sh, remove.sh, the rule, and out/unas-kit-override.js with its .sha256.
# Usage, on the NAS: bash /persistent/unas-kit-test/apply.sh
# It installs two files in the nginx include directory of UniFi OS and reloads nginx. No file of Ubiquiti
# is changed. Where unas-pro-kit extends the script of Drive itself, the override takes the place of that
# extension: its rule and its loader are moved to /persistent/unas-kit-test/held, the rest of the kit stays.
# nginx.service empties that directory each time it starts, and the kit then puts its extension back: run
# this again after a restart of nginx or of the NAS. To go back: bash /persistent/unas-kit-test/remove.sh. Safe to run again.
set -euo pipefail

BASE=/persistent/unas-kit-test
DEST=/data/unifi-core/config/http
REJECTED=$BASE/rejected
# Drive names its main script in its manifest: the rule is written for that name.
MANIFEST=/usr/share/unifi-drive/config/config.json
DRIVE_UI=/usr/share/unifi-drive/ui
RULE=shared-runnable-unas-kit-override.conf
# The script build.js made. Copied next to the rule: the nginx workers serve it, and they cannot read BASE.
OVERRIDE=unas-kit-override.js
# The mark build.js gave the script once it had checked it.
MARK=$OVERRIDE.sha256
# The rule of unas-pro-kit for the same script, and the loader it appends: nginx accepts one rule only
# for an address, so the override takes their place.
KIT_RULE=shared-runnable-iscsi-ext.conf
KIT_LOADER=unas-iscsi-ext-loader.js
HELD=$BASE/held
# The rule is only valid once unifi-core has written the rules of Drive.
NEEDED=shared-runnable-drive.conf

# Print an informational line.
log() { echo "unas-kit-test: $*"; }

# Print an error with its remediation and stop.
fail() { echo "unas-kit-test: ERROR: $*" >&2; exit 1; }

# Print the file name of the main script of Drive, as the manifest of Drive gives it.
read_drive_script() {
    python3 -I -c 'import json, sys
print(json.load(open(sys.argv[1], encoding="utf-8"))["manifest"]["ui"]["index"])' "$MANIFEST"
}

# Print the name of the list where webpack registers the chunks of Drive, as the main script of Drive writes it.
read_chunk_list() { grep -o 'WEBPACK_CHUNK_DRIVE_[A-Za-z0-9@/._-]*' "$DRIVE_UI/$1" | sort -u; }

# Take the two files out of nginx when it refuses its configuration with them: a configuration nginx
# refuses must never stay in place, its next reload would fail for the whole UniFi OS UI.
withdraw() {
    mkdir -p "$REJECTED"
    mv "$DEST/$RULE" "$DEST/$OVERRIDE" "$REJECTED/"
    nginx -t > /dev/null 2>&1 || fail "nginx refuses its configuration even without the test; check: nginx -t"
    fail "nginx refuses the rule of the test; it is in $REJECTED and nginx is unchanged. Check: nginx -t"
}

# Move the extension of unas-pro-kit out of nginx: the override draws what that extension drew.
hold_kit_extension() {
    local name
    [ -e "$DEST/$KIT_RULE" ] || return 0
    mkdir -p "$HELD"
    for name in "$KIT_RULE" "$KIT_LOADER"; do
        [ ! -e "$DEST/$name" ] || mv -f "$DEST/$name" "$HELD/$name"
    done
    log "the extension of unas-pro-kit gives way to the override; its rule is in $HELD"
}

# Check everything, then install the rule and the override and reload nginx.
main() {
    local drive_script chunk_list
    [ $# -eq 0 ] || fail "usage: apply.sh (no argument)"
    [ "$(id -u)" -eq 0 ] || fail "must run as root"
    for tool in nginx python3 sha256sum; do
        command -v "$tool" > /dev/null || fail "$tool not found"
    done
    for name in "$RULE" "$OVERRIDE" "$MARK"; do
        [ -r "$BASE/$name" ] || fail "missing $BASE/$name; copy the files of the test again"
    done
    # The script is appended to the script of Drive: one that is cut short or changed by hand, and so
    # was never checked, could keep Drive itself from loading.
    (cd "$BASE" && sha256sum --status -c "$MARK") || fail "$BASE/$OVERRIDE is not the script build.js made; build it and copy it again with $MARK"
    [[ "$(nginx -V 2>&1)" == *http_addition_module* ]] || fail "this nginx has no addition module (--with-http_addition_module)"
    [ -s "$DEST/$NEEDED" ] || fail "the nginx rules of Drive are not in $DEST; wait for UniFi OS to start, then run again"
    drive_script=$(read_drive_script) || fail "cannot read the name of the main script of Drive (manifest.ui.index) in $MANIFEST"
    # The name goes into an nginx rule: nothing but a plain file name is accepted.
    [[ "$drive_script" =~ ^[A-Za-z0-9._-]+\.js$ ]] || fail "$MANIFEST does not give a script file name in manifest.ui.index"
    [ -r "$DRIVE_UI/$drive_script" ] || fail "$MANIFEST names $drive_script, which is not in $DRIVE_UI"
    chunk_list=$(read_chunk_list "$drive_script") || fail "$drive_script names no webpack chunk list (WEBPACK_CHUNK_DRIVE_...); this version of Drive is not supported"
    # The name goes into a script and into a sed expression: one name, of plain characters only.
    [[ "$chunk_list" =~ ^WEBPACK_CHUNK_DRIVE_[A-Za-z0-9@/._-]+$ ]] || fail "$drive_script names several webpack chunk lists; this version of Drive is not supported"

    hold_kit_extension
    sed "s/@DRIVE_SCRIPT@/$drive_script/g" "$BASE/$RULE" | install -m 0644 /dev/stdin "$DEST/$RULE"
    sed "s|@DRIVE_CHUNKS@|$chunk_list|g" "$BASE/$OVERRIDE" | install -m 0644 /dev/stdin "$DEST/$OVERRIDE"
    nginx -t > /dev/null 2>&1 || withdraw
    nginx -s reload
    log "nginx appends the override to $drive_script. Browsers that keep that script in their cache must empty it once."
}

main "$@"
