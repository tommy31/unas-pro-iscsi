#!/bin/bash
# Remove the test of the React override from the NAS: its two files in the nginx include directory of
# UniFi OS, then its own directory. Drive goes back to its own script at the next page load.
# Usage, on the NAS: bash /persistent/unas-kit-test/remove.sh
# Safe to run again after a failure.
set -euo pipefail

BASE=/persistent/unas-kit-test
DEST=/data/unifi-core/config/http
RULE=shared-runnable-unas-kit-override.conf
OVERRIDE=unas-kit-override.js

# Print an informational line.
log() { echo "unas-kit-test: $*"; }

# Print an error with its remediation and stop.
fail() { echo "unas-kit-test: ERROR: $*" >&2; exit 1; }

# Remove the rule and the override, make nginx forget them, then remove the directory of the test.
main() {
    [ $# -eq 0 ] || fail "usage: remove.sh (no argument)"
    [ "$(id -u)" -eq 0 ] || fail "must run as root"
    if [ -e "$DEST/$RULE" ] || [ -e "$DEST/$OVERRIDE" ]; then
        rm -f -- "$DEST/$RULE" "$DEST/$OVERRIDE"
        nginx -t > /dev/null 2>&1 || fail "nginx refuses its configuration once the test is removed; run: nginx -t"
        nginx -s reload
        log "rule removed: Drive serves its own script again"
    fi
    cd /
    rm -rf -- "$BASE"
    log "removed"
}

# The whole file is read before main runs, so the script can remove its own directory.
main "$@"
