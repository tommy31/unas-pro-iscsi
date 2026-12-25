#!/bin/bash
# Test apply.sh and remove.sh of the React override test in a real nginx, in a container laid out like the NAS.
# Usage (it writes under /persistent, /data, /usr/share and /etc/nginx: only in its disposable container):
#   docker build -q -t unas-nginx-test -f platform/tests/nginx.Dockerfile platform/tests
#   docker run --rm -v "$PWD:/repo:ro" unas-nginx-test bash /repo/experiments/react-override/tests/test-apply.sh
set -uo pipefail

SRC=$(cd "$(dirname "$0")/.." && pwd)
BASE=/persistent/unas-kit-test
DEST=/data/unifi-core/config/http
DRIVE=/usr/share/unifi-drive
INCLUDES=/usr/share/unifi-core/http
URL=http://127.0.0.1:8080
SCRIPT=swai-9.9.9.js
CHUNKS='WEBPACK_CHUNK_DRIVE_@ubnt/unifi-drive-ui@9.9.9'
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

# Stop before anything is written.
stop() { echo "ERROR: $*" >&2; exit 2; }

# Tell whether nginx answers this status for this address.
answers() { [ "$(curl -s -o /dev/null -w '%{http_code}' "$URL$2")" = "$1" ]; }

# Tell whether an expectation comes true within ten seconds: nginx takes a moment to reload.
eventually() {
    local _
    for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
        ! "$@" || return 0
        sleep 0.5
    done
    return 1
}

# Tell whether the body nginx answers for this address is exactly these files, one after the other.
serves() {
    local address=$1
    shift
    curl -s -o "$WORK/served.js" "$URL$address" && cat "$@" | cmp -s - "$WORK/served.js"
}

# Tell whether nginx answers this address with this value for this header.
sends() { [ "$(curl -s -D - -o /dev/null "$URL$1" | tr -d '\r' | sed -n "s/^$2: //Ip")" = "$3" ]; }

# Print the value nginx gives this header for the main script of Drive.
header() { curl -s -D - -o /dev/null "$URL/app-assets/drive/$SCRIPT" | tr -d '\r' | sed -n "s/^$1: //Ip"; }

# Tell whether nginx answers this status to a browser that asks whether its copy of the main script,
# with this mark and this date, is still good.
confirms() { [ "$(curl -s -o /dev/null -w '%{http_code}' -H "If-None-Match: $2" -H "If-Modified-Since: $3" "$URL/app-assets/drive/$SCRIPT")" = "$1" ]; }

# Tell whether a command fails with this text in what it prints.
refuses() {
    local text=$1
    shift
    ! "$@" > "$WORK/refusal.log" 2>&1 && grep -qF -- "$text" "$WORK/refusal.log"
}

# Tell whether nothing of the test is in the include directory of nginx.
nothing_installed() { [ ! -e "$DEST/shared-runnable-unas-kit-override.conf" ] && [ ! -e "$DEST/unas-kit-override.js" ]; }

# Make the stand-in for Drive ship this code as its main script. Its last line is a comment with no
# end, the hardest ending for what nginx appends.
drive_ships() { printf '%s\n//# sourceMappingURL=%s.map' "$1" "$SCRIPT" > "$DRIVE/ui/$SCRIPT"; }

# Copy the files of the test where apply.sh expects them, as the deployment does.
deploy() {
    mkdir -p "$BASE"
    cp "$SRC/apply.sh" "$SRC/remove.sh" "$SRC/shared-runnable-unas-kit-override.conf" "$WORK/out/unas-kit-override.js" "$WORK/out/unas-kit-override.js.sha256" "$BASE/"
    chmod 700 "$BASE"
}

[ "$(id -u)" -eq 0 ] || stop "run as root, in the test container (see Usage)"
[ -e /.dockerenv ] || stop "not in a container: this test writes system files (see Usage)"
for path in "$BASE" "$DEST" "$DRIVE" "$INCLUDES"; do
    [ ! -e "$path" ] || stop "$path exists: this is not the test container"
done
for tool in nginx curl node python3; do
    command -v "$tool" > /dev/null || stop "$tool not found; build the image again (see Usage)"
done

WORK=$(mktemp -d)
mkdir -p "$DEST" "$DRIVE/config" "$DRIVE/ui" "$INCLUDES"
touch "$INCLUDES/cors.conf" "$INCLUDES/security.conf" "$INCLUDES/auth.conf" "$INCLUDES/proxy.conf"
# What unifi-core writes for Drive.
cat > "$DEST/shared-runnable-drive.conf" <<'RULES'
location /app-assets/drive/ {
    alias /usr/share/unifi-drive/ui/;
    expires max;
}
RULES
cat > /etc/nginx/nginx.conf <<'CONF'
user www-data;
pid /run/nginx.pid;
events {}
http {
    include /etc/nginx/mime.types;
    access_log off;
    server {
        listen 127.0.0.1:8080;
        include /data/unifi-core/config/http/shared-runnable-*.conf;
    }
}
CONF
printf '{"manifest":{"ui":{"dir":"./ui","index":"%s"}}}' "$SCRIPT" > "$DRIVE/config/config.json"
drive_ships "self[\"$CHUNKS\"]=self[\"$CHUNKS\"]||[];self[\"$CHUNKS\"].push([]);"
node "$SRC/build.js" "$WORK/out" > "$WORK/build.log" 2>&1 || stop "build.js does not build the override: $(cat "$WORK/build.log")"
# The override as apply.sh must install it: with the name of the chunk list of this Drive.
sed "s|@DRIVE_CHUNKS@|$CHUNKS|g" "$WORK/out/unas-kit-override.js" > "$WORK/override.js"
echo 'window.chunk = true;' > "$DRIVE/ui/drive.1.chunk.js"
nginx || stop "nginx did not start with the stand-in rules of Drive"
eventually answers 200 "/app-assets/drive/$SCRIPT" || stop "nginx does not answer on $URL"
deploy
# What a browser keeps with its copy of the script of Drive, before the test.
mark=$(header ETag)
dated=$(header Last-Modified)
[ -n "$mark" ] && [ -n "$dated" ] || stop "the stand-in for Drive gives its script no mark or no date"

echo "== apply.sh"
bash "$BASE/apply.sh" > "$WORK/apply.log" 2>&1
check "apply.sh succeeds" [ $? -eq 0 ]
check "the main script of Drive is served with the override after it" eventually serves "/app-assets/drive/$SCRIPT" "$DRIVE/ui/$SCRIPT" "$WORK/override.js"
check "what nginx serves is a valid script" node --check "$WORK/served.js"
check "the browser keeps no copy of the main script" sends "/app-assets/drive/$SCRIPT" Cache-Control no-store
check "a copy kept from before the test is not confirmed" confirms 200 "$mark" "$dated"
check "a copy kept from an earlier override is not confirmed" confirms 200 "W/$mark" "$dated"
check "another script of Drive is served as it is" serves /app-assets/drive/drive.1.chunk.js "$DRIVE/ui/drive.1.chunk.js"
check "another script of Drive keeps its long cache" sends /app-assets/drive/drive.1.chunk.js Cache-Control max-age=315360000
check "only nginx can ask for the override" answers 404 /unas-kit-override.js
bash "$BASE/apply.sh" > "$WORK/apply.log" 2>&1
check "apply.sh can run again" [ $? -eq 0 ]
check "the override is appended once" serves "/app-assets/drive/$SCRIPT" "$DRIVE/ui/$SCRIPT" "$WORK/override.js"
check "the override names the chunk list of this Drive" grep -qF "var CHUNKS = \"$CHUNKS\";" "$WORK/served.js"

echo "== remove.sh"
bash "$BASE/remove.sh" > "$WORK/remove.log" 2>&1
check "remove.sh succeeds" [ $? -eq 0 ]
check "Drive serves its own script again" eventually serves "/app-assets/drive/$SCRIPT" "$DRIVE/ui/$SCRIPT"
check "the main script has its long cache again" sends "/app-assets/drive/$SCRIPT" Cache-Control max-age=315360000
check "a copy of the script of Drive alone is confirmed again" confirms 304 "$mark" "$dated"
check "nothing of the test is left in nginx" nothing_installed
check "the directory of the test is gone" [ ! -e "$BASE" ]

echo "== refusals: nothing is installed"
deploy
echo '// changed by hand' >> "$BASE/unas-kit-override.js"
check "refused when the override is not the script the build made" refuses "is not the script build.js made" bash "$BASE/apply.sh"
deploy
mv "$BASE/unas-kit-override.js.sha256" "$WORK/"
check "refused when the override comes without its mark" refuses "missing $BASE/unas-kit-override.js.sha256" bash "$BASE/apply.sh"
deploy
touch "$DEST/shared-runnable-iscsi-ext.conf" "$DEST/unas-iscsi-ext-loader.js"
check "applies where unas-pro-kit extends the script" bash "$BASE/apply.sh"
check "the extension of the kit is out of nginx" test ! -e "$DEST/shared-runnable-iscsi-ext.conf" -a ! -e "$DEST/unas-iscsi-ext-loader.js"
check "the extension of the kit is held" test -e "$BASE/held/shared-runnable-iscsi-ext.conf" -a -e "$BASE/held/unas-iscsi-ext-loader.js"
bash "$BASE/remove.sh" > /dev/null
deploy
printf '{"manifest":{"ui":{"index":"missing-1.0.0.js"}}}' > "$DRIVE/config/config.json"
check "refused when the manifest names a script that is not there" refuses "which is not in" bash "$BASE/apply.sh"
printf '{"manifest":{"ui":{"index":"../etc/passwd"}}}' > "$DRIVE/config/config.json"
check "refused when the manifest gives something else than a file name" refuses "does not give a script file name" bash "$BASE/apply.sh"
printf '{"manifest":{}}' > "$DRIVE/config/config.json"
check "refused when the manifest names no script" refuses "cannot read the name" bash "$BASE/apply.sh"
printf '{"manifest":{"ui":{"dir":"./ui","index":"%s"}}}' "$SCRIPT" > "$DRIVE/config/config.json"
cp "$DRIVE/ui/$SCRIPT" "$WORK/$SCRIPT"
drive_ships "window.drive = true;"
check "refused when the script of Drive names no chunk list" refuses "names no webpack chunk list" bash "$BASE/apply.sh"
drive_ships "self[\"$CHUNKS\"]=[];self[\"WEBPACK_CHUNK_DRIVE_other\"]=[];"
check "refused when the script of Drive names several chunk lists" refuses "names several webpack chunk lists" bash "$BASE/apply.sh"
cp "$WORK/$SCRIPT" "$DRIVE/ui/$SCRIPT"
mv "$DEST/shared-runnable-drive.conf" "$WORK/"
check "refused before unifi-core has written the rules of Drive" refuses "rules of Drive are not in" bash "$BASE/apply.sh"
mv "$WORK/shared-runnable-drive.conf" "$DEST/"
check "refused with an argument" refuses "usage: apply.sh" bash "$BASE/apply.sh" now
check "nothing installed after these refusals" nothing_installed

echo "== a rule nginx refuses is taken out"
# Another rule already holds the address of the main script: nginx refuses the second one.
printf 'location = /app-assets/drive/%s { return 204; }\n' "$SCRIPT" > "$DEST/shared-runnable-other.conf"
nginx -s reload
check "apply.sh fails when nginx refuses the rule" refuses "nginx refuses the rule of the test" bash "$BASE/apply.sh"
check "the refused files are out of nginx" nothing_installed
check "the refused files are kept for a look" [ -s "$BASE/rejected/unas-kit-override.js" ]
check "nginx still accepts its configuration" nginx -t

echo "failures: $failures"
[ "$failures" -eq 0 ]
