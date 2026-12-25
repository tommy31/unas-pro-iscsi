#!/bin/bash
# Test secrets-install.sh and secrets-uninstall.sh against the real OpenBao of the pinned release, which the
# test downloads once. The storage is real: a btrfs pool on a loop device, laid out like the NAS. systemctl is
# a stand-in that mounts the data and starts the programs of the units as their users, and the Secrets API is
# a stand-in that only answers on its port. The scripts write to /persistent, /etc, /mnt and the user list,
# so the container plays the NAS: nothing is confined to a temporary directory.
# Usage (privileged, for the loop device and so that ss names the program behind a port; arm64, like the NAS):
#   docker run --rm --privileged --platform linux/arm64 -v "$PWD:/repo:ro" debian:trixie bash /repo/features/secrets/tests/test-secrets.sh
set -uo pipefail

NAS=$(cd "$(dirname "$0")/../nas" && pwd)
BASE=/persistent/unas-iscsi
SECRETS=/persistent/unas-secrets
VAULT=$SECRETS/vault
STORE=/mnt/secrets
UUID=11111111-2222-3333-4444-555555555555
VOLUME=/volume/$UUID
IMAGE=/var/pool.img
# The stand-in for systemctl reads the device of the pool here.
POOL=/run/pool-device
UNITDIR=/etc/systemd/system
STATE=/run/unas-iscsi-nginx.state
ARCHIVE=/var/cache/openbao.tar.gz
SHIM=/run/shim
BAO=$SECRETS/bin/bao
export BAO_ADDR=http://127.0.0.1:8200
failures=0

# Report one expectation and count it when it fails. What the checked command prints is not shown.
check() {
    local label=$1
    shift
    if "$@" > /dev/null 2>&1; then
        echo "ok   $label"
    else
        echo "FAIL $label"
        failures=$((failures + 1))
    fi
}

# Write the stand-in for systemctl: it starts and stops the real programs, and plays the unit of the nginx rules.
write_systemctl() {
    cat > /usr/local/bin/systemctl <<'FAKE'
#!/bin/bash
SHIM=/run/shim
mkdir -p "$SHIM"
echo "$*" >> "$SHIM/calls"
# Print the process of a unit, or 0 when it does not run.
pid_of() { [ -s "$SHIM/$1.pid" ] && kill -0 "$(cat "$SHIM/$1.pid")" 2>/dev/null && cat "$SHIM/$1.pid" || echo 0; }
# Stop the process of a unit and wait for its end.
stop() {
    local pid
    pid=$(pid_of "$1")
    [ "$pid" = 0 ] && return 0
    kill "$pid"
    while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
}
# Start a program as a user, without a shell in between: the recorded process is the program itself.
start() {
    local unit=$1 user=$2
    shift 2
    stop "$unit"
    setpriv --reuid="$user" --regid="$user" --clear-groups "$@" > "$SHIM/$unit.log" 2>&1 &
    echo $! > "$SHIM/$unit.pid"
}
case $1 in
    show) pid_of "${@: -1}" ;;
    disable) for unit in "$@"; do case $unit in *.service) stop "$unit" ;; esac; done ;;
    start)
        if [ "$2" = mnt-secrets.mount ] && ! mountpoint -q /mnt/secrets; then
            # Like the real unit: the data are mounted only once Drive has its volume.
            grep -q '^AssertPathIsMountPoint=/volume/11111111-2222-3333-4444-555555555555$' /etc/systemd/system/mnt-secrets.mount || exit 1
            mkdir -p /mnt/secrets
            mount -o subvol=@secrets,noatime "$(cat /run/pool-device)" /mnt/secrets || exit 1
        fi
        ;;
    stop)
        if [ "$2" = mnt-secrets.mount ] && [ ! -e "$SHIM/mount-busy" ]; then
            umount /mnt/secrets
        fi
        ;;
    restart)
        case $2 in
            unas-bao.service)
                # The real unit requires the mount of its data.
                mountpoint -q /mnt/secrets || exit 1
                start "$2" unas-bao /persistent/unas-secrets/bin/bao server -config /persistent/unas-secrets/bao.hcl
                ;;
            unas-secretsd.service)
                # The real service refuses a token it cannot read, or that others can read.
                [ "$(stat -c '%U %a' /persistent/unas-secrets/secretsd-token)" = "unas-secrets 600" ] || exit 1
                start "$2" unas-secrets /persistent/unas-secrets/bin/unas-secretsd
                ;;
            unas-iscsi-nginx.service)
                [ ! -e "$SHIM/nginx-fails" ] || exit 1
                if [ -e /etc/systemd/system/unas-secretsd.service ] && [ ! -e "$SHIM/nginx-refuses" ]; then
                    echo "secrets active" > /run/unas-iscsi-nginx.state
                else
                    echo "secrets off" > /run/unas-iscsi-nginx.state
                fi
                ;;
        esac
        ;;
esac
exit 0
FAKE
    chmod 755 /usr/local/bin/systemctl
}

# Create the test pool once: a btrfs file system with the identifier of the settings, and the subvolume of Drive.
make_pool() {
    truncate -s 512M "$IMAGE" || return 1
    LOOP=$(losetup -f --show "$IMAGE") || return 1
    echo "$LOOP" > "$POOL"
    mkfs.btrfs -q -f -U "$UUID" "$LOOP" || return 1
    mkdir -p /run/top "$VOLUME"
    mount "$LOOP" /run/top || return 1
    btrfs subvolume create /run/top/@unifi > /dev/null || return 1
    umount /run/top
}

# Unmount every mount of the test pool and release its loop device, which belongs to the host kernel.
release_pool() {
    local target
    systemctl disable --now unas-secretsd.service unas-bao.service
    while read -r target; do
        umount "$target"
    done < <(findmnt -rn -S "$LOOP" -o TARGET)
    losetup -d "$LOOP"
}

# Tell whether the pool holds the subvolume of the vault.
subvolume_exists() { btrfs subvolume list "$VOLUME" | grep -q ' path @secrets$'; }

# Start a case: a NAS with the kit installed, the files deploy.sh copies, the volume of Drive mounted, no
# vault, and the given settings.
new_case() {
    local unit user
    for unit in unas-secretsd.service unas-bao.service; do
        systemctl disable --now "$unit"
    done
    ! mountpoint -q "$STORE" || umount "$STORE"
    mountpoint -q "$VOLUME" || mount -o subvol=@unifi "$LOOP" "$VOLUME"
    if subvolume_exists; then
        mount "$LOOP" /run/top && btrfs subvolume delete /run/top/@secrets > /dev/null && umount /run/top
    fi
    for user in unas-secrets unas-bao; do
        ! id -u "$user" > /dev/null 2>&1 || userdel "$user"
    done
    rm -rf -- "$SECRETS" "$BASE" "$SHIM" "$STORE" "$UNITDIR/unas-bao.service" "$UNITDIR/unas-secretsd.service" "$UNITDIR/mnt-secrets.mount" "$STATE"
    mkdir -p "$BASE/units" "$BASE/ui" "$UNITDIR" "$SHIM"
    cp "$NAS/units/unas-bao.service" "$NAS/units/unas-secretsd.service" "$NAS/units/mnt-secrets.mount" "$BASE/units/"
    # The archive comes from the cache of the test; the pinned SHA-256 of the script still judges it.
    sed "s#^BAO_URL=.*#BAO_URL=file://$ARCHIVE#" "$NAS/secrets-install.sh" > "$BASE/secrets-install.sh"
    cp "$NAS/secrets-uninstall.sh" "$BASE/"
    printf '#!/bin/sh\nexec python3 -m http.server --bind 127.0.0.1 16092\n' > "$BASE/ui/unas-secretsd"
    chmod 755 "$BASE/ui/unas-secretsd"
    touch "$UNITDIR/unas-iscsi-nginx.service"
    write_settings "${1-127.0.0.2,unas.lan}" "${2-8443}"
}

# Write the settings of the case: the hosts and the port of the HTTPS listener.
write_settings() { printf 'POOL_UUID=%s\nSECRETS_HOSTS=%s\nSECRETS_PORT=%s\n' "$UUID" "$1" "$2" > "$BASE/settings.env"; }

# Run the install script, keep what it printed and its status.
run_install() {
    bash "$BASE/secrets-install.sh" "$@" > /run/output 2>&1
    STATUS=$?
}

# Run the uninstall script, keep what it printed and its status.
run_uninstall() {
    bash "$BASE/secrets-uninstall.sh" "$@" > /run/output 2>&1
    STATUS=$?
}

# Tell whether the script succeeded.
succeeded() { [ "$STATUS" -eq 0 ]; }

# Tell whether the script stopped with status 1 and an error naming the given text.
failed_with() { [ "$STATUS" -eq 1 ] && grep -q "ERROR: .*$1" /run/output; }

# Tell whether nothing was created, installed nor started.
nothing_changed() {
    [ ! -e "$SECRETS" ] && [ ! -e "$UNITDIR/unas-bao.service" ] && [ ! -e "$UNITDIR/unas-secretsd.service" ] \
        && [ ! -e "$UNITDIR/mnt-secrets.mount" ] && ! subvolume_exists && ! mountpoint -q "$STORE" \
        && ! id -u unas-bao > /dev/null 2>&1 && ! grep -qE '^(start|restart)' "$SHIM/calls" 2> /dev/null
}

# Tell whether the path has this owner and this octal mode.
owned() { [ "$(stat -c '%U %a' "$1" 2> /dev/null)" = "$2 $3" ]; }

# Print the root token of the vault, for the checks of the test only.
root_token() { python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["root_token"])' "$SECRETS/init.json"; }

# Print one field of the token of the Secrets API, as the vault describes it.
token_field() {
    BAO_TOKEN=$(root_token) "$BAO" token lookup -format=json "$(cat "$SECRETS/secretsd-token")" \
        | python3 -c 'import json, sys; print(json.load(sys.stdin)["data"][sys.argv[1]])' "$1"
}

# Run one bao command with the token of the Secrets API.
as_api() { BAO_TOKEN=$(cat "$SECRETS/secretsd-token") "$BAO" "$@"; }

# Tell whether the vault answers over HTTPS for this name, with the certificate the script made.
answers_over_tls() { curl -sf -o /dev/null --cacert "$VAULT/tls.crt" --resolve "$1:8443:127.0.0.2" "https://$1:8443/v1/sys/seal-status"; }

# Tell whether a secret of the vault appears in what the script printed.
printed() { grep -qF -- "$1" /run/output; }

[ "$(id -u)" -eq 0 ] || { echo "run as root, in a container (see the header)"; exit 2; }
[ "$(uname -m)" = aarch64 ] || { echo "run on arm64 (see the header)"; exit 2; }
[ -r "$NAS/secrets-install.sh" ] || { echo "$NAS/secrets-install.sh not found"; exit 2; }
export DEBIAN_FRONTEND=noninteractive
{ apt-get update -qq && apt-get install -y -qq --no-install-recommends ca-certificates curl openssl python3 iproute2 procps btrfs-progs; } > /dev/null 2>&1 \
    || { echo "cannot install the tools of the test"; exit 2; }
# The address of the archive is the one the script names, with its version.
BAO_VERSION=$(sed -n 's/^BAO_VERSION=//p' "$NAS/secrets-install.sh")
BAO_URL=$(sed -n 's/^BAO_URL=//p' "$NAS/secrets-install.sh" | sed "s/\${BAO_VERSION}/$BAO_VERSION/g;s/\$BAO_VERSION/$BAO_VERSION/g")
curl -fsSL --max-time 600 -o "$ARCHIVE" "$BAO_URL" || { echo "cannot download $BAO_URL"; exit 2; }
write_systemctl
make_pool || { echo "cannot create the test pool"; exit 2; }
trap release_pool EXIT

echo "== the kit is not installed"
new_case
rm "$UNITDIR/unas-iscsi-nginx.service"
run_install
check "stops, names install.sh" failed_with "install.sh"
check "nothing changed" nothing_changed

echo "== the binary of the Secrets API was not copied"
new_case
rm "$BASE/ui/unas-secretsd"
run_install
check "stops, names the file and deploy.sh" failed_with "ui/unas-secretsd; build unas-secretsd and copy the files again with deploy.sh"
check "nothing changed" nothing_changed

echo "== the pool is not the one of the settings"
new_case
sed -i 's/^POOL_UUID=.*/POOL_UUID=$(touch \/run\/injected)/' "$BASE/settings.env"
run_install
check "POOL_UUID that is not an identifier: stops, names it" failed_with "POOL_UUID"
check "the setting was not executed" test ! -e /run/injected
check "nothing changed" nothing_changed
new_case
sed -i 's/^POOL_UUID=.*/POOL_UUID=99999999-2222-3333-4444-555555555555/' "$BASE/settings.env"
run_install
check "another pool: stops, names the Drive volume" failed_with "Drive volume /volume/99999999-2222-3333-4444-555555555555 is not mounted"
check "nothing changed" nothing_changed
new_case
umount "$VOLUME"
run_install
check "Drive volume not mounted: stops" failed_with "Drive volume $VOLUME is not mounted"
check "the pool was not mounted by the script" bash -c "! findmnt -rn -S $LOOP > /dev/null"
check "nothing changed" bash -c "[ ! -e $SECRETS ] && [ ! -e $UNITDIR/mnt-secrets.mount ]"

echo "== settings refused"
for hosts in "unas.lan,127.0.0.2" "127.0.0.2,UNAS.lan" "127.0.0.2,,unas.lan" "127.0.0.2;reboot" "999.0.0.1"; do
    new_case "$hosts"
    run_install
    check "'$hosts': stops, names SECRETS_HOSTS" failed_with "SECRETS_HOSTS"
    check "'$hosts': nothing changed" nothing_changed
done
for port in "" 80 70000 "8443;x"; do
    new_case 127.0.0.2 "$port"
    run_install
    check "port '$port': stops, names SECRETS_PORT" failed_with "SECRETS_PORT"
    check "port '$port': nothing changed" nothing_changed
done
new_case
run_install extra
check "an argument: stops with the usage" failed_with "usage: secrets-install.sh"
check "an argument: nothing changed" nothing_changed

echo "== a port is taken by another program"
new_case
python3 -m http.server --bind 127.0.0.1 16092 > /dev/null 2>&1 &
OTHER=$!
sleep 1
run_install
check "stops, names the port" failed_with "port 16092 is already used by another program"
check "nothing changed" nothing_changed
kill "$OTHER"
wait "$OTHER" 2> /dev/null

echo "== the archive is not the pinned one"
new_case
sed -i 's/^BAO_SHA256=.*/BAO_SHA256=0000000000000000000000000000000000000000000000000000000000000000/' "$BASE/secrets-install.sh"
run_install
check "stops, names the SHA-256" failed_with "does not have the expected SHA-256"
check "no binary installed" test ! -e "$BAO"
check "download removed" bash -c "! ls -d $SECRETS/download.* 2> /dev/null | grep -q ."
check "vault not started" bash -c "! grep -q '^restart' $SHIM/calls"

echo "== first install, with an HTTPS listener"
new_case
run_install
check "exit status 0" succeeded
check "users created" bash -c "id -u unas-bao > /dev/null && id -u unas-secrets > /dev/null"
check "binaries executable, owned by root" bash -c "[ \"\$(stat -c '%U %a' $BAO)\" = 'root 755' ] && [ \"\$(stat -c '%U %a' $SECRETS/bin/unas-secretsd)\" = 'root 755' ]"
check "binary of the Secrets API is the deployed one" cmp -s "$BASE/ui/unas-secretsd" "$SECRETS/bin/unas-secretsd"
check "subvolume of the vault created in the pool" subvolume_exists
check "data mounted from that subvolume" bash -c "findmnt -rn -o OPTIONS $STORE | grep -q 'subvol=/@secrets'"
check "mount unit written for the pool of the settings" grep -qx "What=/dev/disk/by-uuid/$UUID" "$UNITDIR/mnt-secrets.mount"
check "data reserved to the vault user" owned "$STORE/data" unas-bao 700
check "the vault wrote its data in the pool" bash -c "[ -n \"\$(ls -A $STORE/data)\" ]"
check "no data on the persistent partition" test ! -e "$VAULT/data"
check "no temporary mount of the pool left" bash -c "! ls -d /run/unas-secrets-top.* 2> /dev/null | grep -q . && [ \"\$(findmnt -rn -S $LOOP -o TARGET | wc -l)\" -eq 2 ]"
check "key and certificate reserved to the vault user" owned "$VAULT" unas-bao 700
check "key of the vault reserved to its user, 32 bytes" bash -c "[ \"\$(stat -c '%U %a %s' $VAULT/unseal.key)\" = 'unas-bao 600 32' ]"
check "private key of the certificate reserved to the vault user" owned "$VAULT/tls.key" unas-bao 600
check "recovery key and root token reserved to root" owned "$SECRETS/init.json" root 600
check "token of the Secrets API reserved to its user" owned "$SECRETS/secretsd-token" unas-secrets 600
check "units installed" bash -c "cmp -s $NAS/units/unas-bao.service $UNITDIR/unas-bao.service && cmp -s $NAS/units/unas-secretsd.service $UNITDIR/unas-secretsd.service"
check "units enabled" grep -qx "enable unas-bao.service unas-secretsd.service" "$SHIM/calls"
check "vault open" "$BAO" status
check "vault opens with the key file" bash -c "$BAO status -format=json | grep -q '\"type\": \"static\"'"
check "token limited to the policy of the Secrets API" [ "$(token_field policies)" = "['unas-drive']" ]
check "token valid more than nine years" [ "$(token_field ttl)" -gt $((9 * 365 * 86400)) ]
check "token writes a secret" as_api kv put -mount=kv demo value=kept
check "token reads it" [ "$(as_api kv get -mount=kv -field=value demo)" = kept ]
check "token cannot read the policies" bash -c "! BAO_TOKEN=\$(cat $SECRETS/secretsd-token) $BAO policy list > /dev/null 2>&1"
check "Secrets API started" curl -s -o /dev/null http://127.0.0.1:16092/
check "nginx rules applied again" grep -qx "restart unas-iscsi-nginx.service" "$SHIM/calls"
check "HTTPS listener answers for the address" curl -sf -o /dev/null --cacert "$VAULT/tls.crt" https://127.0.0.2:8443/v1/sys/seal-status
check "HTTPS listener answers for the name" answers_over_tls unas.lan
check "no plain HTTP on the HTTPS listener" bash -c "! curl -sf -o /dev/null http://127.0.0.2:8443/v1/sys/seal-status"
check "root token not printed" bash -c "! grep -qF \"\$(python3 -c 'import json; print(json.load(open(\"$SECRETS/init.json\"))[\"root_token\"])')\" /run/output"
check "token of the Secrets API not printed" bash -c "! grep -qF \"\$(cat $SECRETS/secretsd-token)\" /run/output"
check "says to move init.json away" printed "move $SECRETS/init.json to a safe place off the NAS"
check "download removed" bash -c "! ls -d $SECRETS/download.* 2> /dev/null | grep -q ."

echo "== second run"
cp -p "$VAULT/unseal.key" "$VAULT/tls.crt" "$SECRETS/secretsd-token" "$SECRETS/init.json" /run/
run_install
check "exit status 0" succeeded
check "key of the vault kept" cmp -s /run/unseal.key "$VAULT/unseal.key"
check "certificate kept" cmp -s /run/tls.crt "$VAULT/tls.crt"
check "token kept" cmp -s /run/secretsd-token "$SECRETS/secretsd-token"
check "init.json kept" cmp -s /run/init.json "$SECRETS/init.json"
check "secret still there" [ "$(as_api kv get -mount=kv -field=value demo)" = kept ]

echo "== the token of the Secrets API is lost"
rm "$SECRETS/secretsd-token"
run_install
check "exit status 0" succeeded
check "a new token is created" bash -c "[ -s $SECRETS/secretsd-token ] && ! cmp -s /run/secretsd-token $SECRETS/secretsd-token"
check "it reads the secret" [ "$(as_api kv get -mount=kv -field=value demo)" = kept ]

echo "== the token is lost and init.json was moved away"
mv "$SECRETS/secretsd-token" /run/token.moved
mv "$SECRETS/init.json" /run/init.moved
run_install
check "stops, names init.json" failed_with "init.json back from your copy"
mv /run/token.moved "$SECRETS/secretsd-token"

echo "== init.json moved away, token in place"
run_install
check "exit status 0" succeeded
check "does not ask to move init.json" bash -c "! grep -q 'safe place' /run/output"
mv /run/init.moved "$SECRETS/init.json"

echo "== the nginx rule is not taken"
touch "$SHIM/nginx-refuses"
run_install
check "stops, names the state file" failed_with "nginx did not take the rule of the Secrets API; see $STATE"
rm "$SHIM/nginx-refuses"

echo "== the certificate does not cover a new name"
write_settings 127.0.0.2,unas.lan,nas.example 8443
run_install
check "stops, names the host" failed_with "was not made for 'nas.example'"
check "certificate kept" cmp -s /run/tls.crt "$VAULT/tls.crt"
write_settings 127.0.0.2,unas.lan 8443

echo "== uninstall: wrong arguments"
for arguments in "" "--purge" "--keep-data --delete-data"; do
    # shellcheck disable=SC2086
    run_uninstall $arguments
    check "'$arguments': stops with the usage" failed_with "usage: secrets-uninstall.sh --keep-data | --delete-data"
    check "'$arguments': units still installed" test -e "$UNITDIR/unas-bao.service"
done

echo "== uninstall, data kept"
run_uninstall --keep-data
check "exit status 0" succeeded
check "units removed" bash -c "[ ! -e $UNITDIR/unas-bao.service ] && [ ! -e $UNITDIR/unas-secretsd.service ] && [ ! -e $UNITDIR/mnt-secrets.mount ]"
check "data unmounted, mount point removed" bash -c "! mountpoint -q $STORE && [ ! -e $STORE ]"
check "subvolume of the vault kept" subvolume_exists
check "services stopped" bash -c "! ss -Hltn | grep -qE ':(8200|8443|16092) '"
check "nginx rule withdrawn" grep -qx "secrets off" "$STATE"
check "binaries and configuration removed" bash -c "[ ! -e $SECRETS/bin ] && [ ! -e $SECRETS/bao.hcl ]"
check "key, token and init.json kept" test -s "$VAULT/unseal.key" -a -s "$SECRETS/secretsd-token" -a -s "$SECRETS/init.json"
check "kit untouched" test -e "$UNITDIR/unas-iscsi-nginx.service" -a -e "$BASE/secrets-install.sh"

echo "== install again over the kept data"
run_install
check "exit status 0" succeeded
check "secret found again" [ "$(as_api kv get -mount=kv -field=value demo)" = kept ]
check "key of the vault kept" cmp -s /run/unseal.key "$VAULT/unseal.key"

echo "== the key of the vault is missing, the vault runs"
mv "$VAULT/unseal.key" /run/key.moved
run_install
check "stops, names the key" failed_with "unseal.key is missing"
check "no new key created" test ! -e "$VAULT/unseal.key"

echo "== the key of the vault is missing, after an uninstall that kept the data"
run_uninstall --keep-data
run_install
check "stops, names the key and the subvolume" failed_with "subvolume @secrets holds a vault and .*unseal.key is missing"
check "no new key created" test ! -e "$VAULT/unseal.key"
check "vault not started" bash -c "! ss -Hltn | grep -q ':8200 '"
install -m 0600 -o unas-bao -g unas-bao /run/key.moved "$VAULT/unseal.key"
run_install
check "key put back: exit status 0" succeeded
check "secret found again" [ "$(as_api kv get -mount=kv -field=value demo)" = kept ]

echo "== uninstall, the data are in use"
touch "$SHIM/mount-busy"
run_uninstall --keep-data
check "stops, names the mount point" failed_with "$STORE is still mounted"
check "key kept" test -s "$VAULT/unseal.key"
rm "$SHIM/mount-busy"
run_install

echo "== uninstall with the data, Drive volume not mounted"
systemctl disable --now unas-secretsd.service unas-bao.service
umount "$STORE" "$VOLUME"
run_uninstall --delete-data
check "stops, names --keep-data" failed_with "or use --keep-data"
check "units still installed" test -e "$UNITDIR/unas-bao.service"
check "key kept" test -s "$VAULT/unseal.key"
mount -o subvol=@unifi "$LOOP" "$VOLUME"

echo "== uninstall, data deleted"
touch "$SECRETS/note.txt"
run_uninstall --delete-data
check "a file of someone else: stops, names the directory" failed_with "$SECRETS holds files this integration did not create"
rm "$SECRETS/note.txt"
run_uninstall --delete-data
check "run again: exit status 0" succeeded
check "nothing left of the vault" test ! -e "$SECRETS"
check "subvolume of the vault deleted" bash -c "! btrfs subvolume list $VOLUME | grep -q ' path @secrets\$'"
check "no temporary mount of the pool left" bash -c "! ls -d /run/unas-secrets-top.* 2> /dev/null | grep -q . && [ \"\$(findmnt -rn -S $LOOP -o TARGET | wc -l)\" -eq 1 ]"
check "users removed" bash -c "! id -u unas-bao > /dev/null 2>&1 && ! id -u unas-secrets > /dev/null 2>&1"
check "kit untouched" test -e "$UNITDIR/unas-iscsi-nginx.service" -a -e "$BASE/secrets-install.sh"
run_uninstall --delete-data
check "nothing to remove: exit status 0" succeeded

echo "== install without an HTTPS listener"
new_case ""
run_install
check "exit status 0" succeeded
check "no certificate" test ! -e "$VAULT/tls.crt"
check "one listener, on the loopback" [ "$(grep -c '^listener' "$SECRETS/bao.hcl")" -eq 1 ]
check "vault open" "$BAO" status
check "nothing listens outside the loopback" bash -c "! ss -Hltn | grep -E ':(8200|8201|16092) ' | grep -qv '127.0.0.1:'"
run_uninstall --delete-data

echo "failures: $failures"
[ "$failures" -eq 0 ]
