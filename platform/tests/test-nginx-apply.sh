#!/bin/bash
# Test nginx-apply.sh against a fake nginx. Each case runs a copy of the script pointed at its own
# temporary directories: nothing is written outside them.
# Usage (the script under test requires root, so run it in a container):
#   docker run --rm -v "$PWD:/repo:ro" debian:trixie bash /repo/platform/tests/test-nginx-apply.sh
set -uo pipefail

REPO=$(cd "$(dirname "$0")/../.." && pwd)
NAS=$REPO/platform/nas
failures=0

# Report one expectation and count it when it fails.
check() {
    local label=$1
    shift
    if "$@"; then
        echo "ok   $label"
    else
        echo "FAIL $label"
        failures=$((failures + 1))
    fi
}

# Tell whether the three iSCSI rules are in the given directory.
rules_in() { [ -e "$1/shared-runnable-iscsi-flag.conf" ] && [ -e "$1/shared-runnable-iscsi-api.conf" ] && [ -e "$1/shared-runnable-iscsi-ext.conf" ]; }

# Tell whether no iSCSI rule is in the given directory.
no_rules_in() { [ -z "$(find "$1" -name 'shared-runnable-iscsi-*.conf')" ]; }

# Tell whether the fake nginx was asked to reload.
reloaded() { grep -qx -- "-s reload" "$CALLS" 2>/dev/null; }

# Tell whether the fake nginx was never asked to reload.
not_reloaded() { ! reloaded; }

# Tell whether the fake nginx was never called at all.
nginx_untouched() { [ ! -s "$CALLS" ]; }

# Start a case: an include directory as unifi-core leaves it, quiet for one minute, and a fake nginx
# that records its arguments and fails "-t" when the case asks for it.
new_case() {
    ROOT=$(mktemp -d)
    BASE=$ROOT/base
    DEST=$ROOT/http
    CALLS=$ROOT/nginx.calls
    mkdir -p "$BASE/nginx" "$DEST" "$ROOT/bin"
    cp "$NAS"/nginx/shared-runnable-iscsi-*.conf "$REPO"/features/*/nas/nginx/shared-runnable-iscsi-*.conf "$BASE/nginx/"
    echo "location /proxy/drive/ {}" > "$DEST/shared-runnable-drive.conf"
    echo "upstream drive_api_backend {}" > "$DEST/upstream-drive_api_backend.conf"
    touch -d "1 minute ago" "$DEST"
    cat > "$ROOT/bin/nginx" <<FAKE
#!/bin/bash
echo "\$*" >> "$CALLS"
if [ "\$1" = "-t" ]; then
    [ ! -e "$ROOT/broken" ] || exit 1
    if [ -e "$ROOT/rejects-iscsi" ] && ls "$DEST"/shared-runnable-iscsi-*.conf >/dev/null 2>&1; then
        exit 1
    fi
fi
exit 0
FAKE
    chmod 755 "$ROOT/bin/nginx"
}

# Run the script on the directories of the current case, with optional NAME=VALUE constants changed.
run() {
    local expr="s|^BASE=.*|BASE=$BASE|;s|^DEST=.*|DEST=$DEST|" pair
    for pair in "$@"; do
        expr="$expr;s|^${pair%%=*}=.*|$pair|"
    done
    sed "$expr" "$NAS/nginx-apply.sh" > "$ROOT/apply.sh"
    PATH="$ROOT/bin:$PATH" bash "$ROOT/apply.sh" >"$ROOT/run.log" 2>&1
}

[ "$(id -u)" -eq 0 ] || { echo "ERROR: nginx-apply.sh requires root; run this test in a container (see Usage)" >&2; exit 1; }
[ -r "$NAS/nginx-apply.sh" ] || { echo "ERROR: $NAS/nginx-apply.sh not found" >&2; exit 1; }

new_case
run
check "valid rules: exit 0" [ $? -eq 0 ]
check "valid rules: installed" rules_in "$DEST"
check "valid rules: nginx reloaded" reloaded

new_case
touch "$ROOT/rejects-iscsi"
run
check "refused rules: exit 1" [ $? -eq 1 ]
check "refused rules: removed from nginx" no_rules_in "$DEST"
check "refused rules: kept aside" rules_in "$BASE/rejected"
check "refused rules: nginx not reloaded" not_reloaded
check "refused rules: Drive rules untouched" [ -s "$DEST/shared-runnable-drive.conf" ]

new_case
touch "$ROOT/broken"
run
check "nginx already invalid: exit 1" [ $? -eq 1 ]
check "nginx already invalid: rules removed" no_rules_in "$DEST"
check "nginx already invalid: nginx not reloaded" not_reloaded
check "nginx already invalid: said so" grep -q "even without the iSCSI rules" "$ROOT/run.log"

new_case
mv "$DEST/upstream-drive_api_backend.conf" "$ROOT/"
touch -d "1 minute ago" "$DEST"
run WAIT_SECONDS=3
check "Drive rules missing: exit 1" [ $? -eq 1 ]
check "Drive rules missing: nothing installed" no_rules_in "$DEST"
check "Drive rules missing: nginx never called" nginx_untouched

new_case
touch "$DEST"
started=$(date +%s)
run SETTLE_SECONDS=4
code=$?
check "directory still changing: exit 0 once quiet" [ "$code" -eq 0 ]
check "directory still changing: waited" [ $(( $(date +%s) - started )) -ge 3 ]
check "directory still changing: installed" rules_in "$DEST"

new_case
mv "$BASE/nginx" "$BASE/nginx.gone"
run
check "rules missing from the base directory: exit 1" [ $? -eq 1 ]
check "rules missing from the base directory: nginx never called" nginx_untouched

echo "failures: $failures"
[ "$failures" -eq 0 ]
