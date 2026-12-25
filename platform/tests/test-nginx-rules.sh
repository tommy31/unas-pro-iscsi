#!/bin/bash
# Test the rules of the kit in a real nginx. The container is laid out like the NAS: nginx-apply.sh, run
# as it is, installs the rules, and curl asks nginx what a browser asks.
# Usage (it writes under /persistent, /data, /usr/share and /etc/nginx: only in its disposable container):
#   docker build -q -t unas-nginx-test -f platform/tests/nginx.Dockerfile platform/tests
#   docker run --rm -v "$PWD:/repo:ro" unas-nginx-test bash /repo/platform/tests/test-nginx-rules.sh
set -uo pipefail

REPO=$(cd "$(dirname "$0")/../.." && pwd)
NAS=$REPO/platform/nas
BASE=/persistent/unas-iscsi
DEST=/data/unifi-core/config/http
DRIVE=/usr/share/unifi-drive
INCLUDES=/usr/share/unifi-core/http
STATE=/run/unas-iscsi-nginx.state
URL=http://127.0.0.1:8080
LOADER=$NAS/nginx/unas-iscsi-ext-loader.js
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

# Print the status nginx answers for this address.
status() { curl -s -o /dev/null -w '%{http_code}' "$URL$1"; }

# Tell whether nginx answers this status for this address.
answers() { [ "$(status "$2")" = "$1" ]; }

# Tell whether an expectation comes true within ten seconds: nginx takes a moment to reload, so the
# first expectation after each run of nginx-apply.sh is one that only the new rules meet.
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

# Tell whether nginx sends the browser from this address to this one.
redirects() { [ "$(curl -s -o /dev/null -w '%{redirect_url}' "$URL$1")" = "$URL$2" ]; }

# Tell whether the body nginx answers for this address holds this text.
answers_with() { grep -qF -- "$2" <(curl -s "$URL$1"); }

# Tell whether the state file holds exactly this line.
state() { grep -qxF -- "$1" "$STATE" 2>/dev/null; }

# Make the stand-in for Drive ship this main script. Its last line is a comment with no end, the
# hardest ending for what nginx appends.
drive_ships() {
    printf '{"manifest":{"ui":{"dir":"./ui","index":"%s"}}}' "$1" > "$DRIVE/config/config.json"
    printf 'window.drive = "%s";\n//# sourceMappingURL=%s.map' "$1" "$1" > "$DRIVE/ui/$1"
}

# Run nginx-apply.sh as the unit does, once unifi-core has left the include directory alone.
apply() {
    touch -d "1 minute ago" "$DEST"
    PATH="$WORK/bin:$PATH" bash "$BASE/nginx-apply.sh" > "$WORK/apply.log" 2>&1
}

[ "$(id -u)" -eq 0 ] || stop "run as root, in the test container (see Usage)"
[ -e /.dockerenv ] || stop "not in a container: this test writes system files (see Usage)"
for path in "$BASE" "$DEST" "$DRIVE" "$INCLUDES"; do
    [ ! -e "$path" ] || stop "$path exists: this is not the test container"
done
for tool in nginx curl node python3 runuser; do
    command -v "$tool" > /dev/null || stop "$tool not found; build the image again (see Usage)"
done

WORK=$(mktemp -d)
mkdir -p "$BASE/nginx" "$DEST" "$DRIVE/config" "$DRIVE/ui" "$INCLUDES" "$WORK/bin"
# As deploy.sh leaves them: the rules of the platform and of the features in one directory only root enters.
cp "$NAS"/nginx/* "$REPO"/features/*/nas/nginx/* "$BASE/nginx/"
cp "$NAS/nginx-apply.sh" "$BASE/"
chmod 700 "$BASE"
# What the rules include from unifi-core, and what unifi-core writes for Drive.
touch "$INCLUDES/cors.conf" "$INCLUDES/security.conf" "$INCLUDES/auth.conf" "$INCLUDES/proxy.conf"
cat > "$DEST/shared-runnable-drive.conf" <<'RULES'
location /app-assets/drive/ {
    alias /usr/share/unifi-drive/ui/;
    expires max;
}
location /proxy/drive/ {
    proxy_pass http://drive_api_backend/;
}
location /drive/ {
    return 200 "page of Drive";
}
RULES
echo "upstream drive_api_backend { server 127.0.0.1:18081; }" > "$DEST/upstream-drive_api_backend.conf"
cat > /etc/nginx/nginx.conf <<'CONF'
user www-data;
pid /run/nginx.pid;
events {}
http {
    include /etc/nginx/mime.types;
    access_log off;
    include /data/unifi-core/config/http/upstream-*.conf;
    server {
        listen 127.0.0.1:8080;
        include /data/unifi-core/config/http/shared-runnable-*.conf;
    }
}
CONF
drive_ships swai-9.9.9.js
echo 'window.chunk = true;' > "$DRIVE/ui/drive.1.chunk.js"
# The service has the volume API when the case says so.
cat > "$WORK/bin/systemctl" <<FAKE
#!/bin/bash
if [ -e "$WORK/volume-api" ]; then
    echo "{ path=$BASE/ui/unas-iscsid ; argv[]=$BASE/ui/unas-iscsid -listen 127.0.0.1:16090 -csi-listen 127.0.0.1:16091 ; }"
else
    echo "{ path=$BASE/ui/unas-iscsid ; argv[]=$BASE/ui/unas-iscsid -listen 127.0.0.1:16090 ; }"
fi
FAKE
chmod 755 "$WORK/bin/systemctl"
# The three services the rules lead to: the API of Drive, unas-iscsid and its volume API.
cat > "$WORK/backends.py" <<'PY'
"""Answer in place of the API of Drive, of unas-iscsid and of its volume API."""
import http.server
import threading

ANSWERS = {
    18081: {"/api/v1/systems/info": (200, "application/json", '{"features":{"lunAndHostGroupManagement":{"supported":false,"reason":"btrfs"}}}')},
    16090: {"/api/v2/iscsi/ext/drive.js": (200, "application/javascript", "// extension script")},
    16091: {"/csi/v1/volumes/pvc-check": (401, "application/json", '{"error":"missing token"}')},
}


class Handler(http.server.BaseHTTPRequestHandler):
    """Serve the fixed answers of the port the request came to."""

    def do_GET(self):
        """Answer one request, or 404 for an address the port does not know."""
        status, kind, body = ANSWERS[self.server.server_port].get(self.path, (404, "text/plain", "unknown"))
        data = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        """Keep the output of the test to its own lines."""


for port in ANSWERS:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
threading.Event().wait()
PY
# Runs the script nginx served in place of a browser, and prints what Drive and the loader did.
cat > "$WORK/browser.js" <<'JS'
const fs = require("fs");
const vm = require("vm");
const did = [];
const page = {
  console,
  Event: function (name) { this.name = name; },
  window: {
    location: { pathname: "/drive/dashboard" },
    addEventListener: (name) => did.push("listens:" + name),
    dispatchEvent: () => {},
  },
  document: { createElement: () => ({}), head: { appendChild: (script) => did.push("loads:" + script.src) } },
};
vm.runInNewContext(fs.readFileSync(process.argv[2], "utf8"), page);
console.log(["drive:" + page.window.drive, "guard:" + page.window.unasS3Guard].concat(did).join(" "));
JS
# Its output is kept apart: a pipe that reads this test must not wait for the stand-ins.
python3 -I "$WORK/backends.py" > "$WORK/backends.log" 2>&1 &
nginx || stop "nginx did not start with the stand-in rules of Drive"
eventually answers 200 /drive/s3 || stop "nginx does not answer on $URL"

echo "== rules installed by nginx-apply.sh, volume API off"
apply
code=$?
check "nginx-apply.sh: exit 0" [ "$code" -eq 0 ]
[ "$code" -eq 0 ] || cat "$WORK/apply.log"
check "state: screens active" state "screens active"
check "state: extension active" state "extension active swai-9.9.9.js"
check "state: kubernetes off" state "kubernetes off"
check "the S3 address is sent to a page of Drive" eventually answers 302 /drive/s3
check "the workers of nginx cannot read the base directory" bash -c "! runuser -u www-data -- test -r '$BASE/nginx/unas-iscsi-ext-loader.js'"
check "main script of Drive served with the loader after it" serves /app-assets/drive/swai-9.9.9.js "$DRIVE/ui/swai-9.9.9.js" "$LOADER"
check "what is served is valid JavaScript" node --check "$WORK/served.js"
check "Drive runs, then the guard and the loader, whatever ends the script of Drive" \
    [ "$(node "$WORK/browser.js" "$WORK/served.js" 2>&1)" = "drive:swai-9.9.9.js guard:true listens:popstate listens:pushstate listens:replacestate loads:/proxy/drive/api/v2/iscsi/ext/drive.js" ]
check "main script: the browser must ask again at each load" sends /app-assets/drive/swai-9.9.9.js Cache-Control no-cache
check "main script: served as JavaScript" sends /app-assets/drive/swai-9.9.9.js Content-Type application/javascript
check "another script of Drive is served as Drive wants" serves /app-assets/drive/drive.1.chunk.js "$DRIVE/ui/drive.1.chunk.js"
check "another script of Drive keeps its long cache" sends /app-assets/drive/drive.1.chunk.js Cache-Control max-age=315360000
check "the loader cannot be asked for directly" answers 404 /unas-iscsi-ext-loader.js
check "S3 page: address kept in the fragment" redirects /drive/s3 "/drive/iscsi/luns#/drive/s3"
check "S3 page: folder and query kept" redirects "/drive/s3/photos/2026/?x=1" "/drive/iscsi/luns#/drive/s3/photos/2026/?x=1"
check "S3 page: encoded names kept encoded" redirects "/drive/s3/my%20photos/%C3%A9t%C3%A9/" "/drive/iscsi/luns#/drive/s3/my%20photos/%C3%A9t%C3%A9/"
check "iSCSI screens shown: the answer of Drive is rewritten" answers_with /proxy/drive/api/v1/systems/info '"lunAndHostGroupManagement":{"supported":true,"reason":"btrfs"}'
check "calls of the iSCSI screens reach unas-iscsid" answers_with /proxy/drive/api/v2/iscsi/ext/drive.js "// extension script"
check "volume API not published" answers 404 /unas-iscsi/csi/v1/volumes/pvc-check

echo "== volume API on"
touch "$WORK/volume-api"
apply
check "nginx-apply.sh: exit 0" [ $? -eq 0 ]
check "state: kubernetes active" state "kubernetes active"
check "volume API published: its own refusal comes back" eventually answers 401 /unas-iscsi/csi/v1/volumes/pvc-check
check "main script still served with the loader" serves /app-assets/drive/swai-9.9.9.js "$DRIVE/ui/swai-9.9.9.js" "$LOADER"

echo "== an update of Drive renames its script"
mv "$DRIVE/ui/swai-9.9.9.js" "$WORK/old-script.js"
drive_ships swai-10.0.0.js
apply
check "nginx-apply.sh: exit 0" [ $? -eq 0 ]
check "state: extension active, new script" state "extension active swai-10.0.0.js"
check "new script: the browser must ask again at each load" eventually sends /app-assets/drive/swai-10.0.0.js Cache-Control no-cache
check "new script served with the loader" serves /app-assets/drive/swai-10.0.0.js "$DRIVE/ui/swai-10.0.0.js" "$LOADER"
check "old script gone" answers 404 /app-assets/drive/swai-9.9.9.js

echo "== nginx refuses the extension rule"
echo "not_a_directive on;" >> "$BASE/nginx/shared-runnable-iscsi-ext.conf"
apply
check "nginx-apply.sh: exit 1" [ $? -eq 1 ]
check "state: extension refused" grep -q "^extension refused" "$STATE"
check "state: screens active" state "screens active"
check "state: kubernetes active" state "kubernetes active"
check "the S3 address is left to Drive again" eventually answers 200 /drive/s3
check "main script served as Drive ships it" serves /app-assets/drive/swai-10.0.0.js "$DRIVE/ui/swai-10.0.0.js"
check "main script back to its long cache" sends /app-assets/drive/swai-10.0.0.js Cache-Control max-age=315360000
check "iSCSI screens still shown" answers_with /proxy/drive/api/v1/systems/info '"supported":true'
check "volume API still published" answers 401 /unas-iscsi/csi/v1/volumes/pvc-check
check "refused rule and its loader kept aside" test -e "$BASE/rejected/shared-runnable-iscsi-ext.conf" -a -e "$BASE/rejected/unas-iscsi-ext-loader.js"
check "nginx accepts what is left" nginx -t

echo "failures: $failures"
[ "$failures" -eq 0 ]
