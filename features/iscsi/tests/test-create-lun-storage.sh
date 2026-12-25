#!/bin/bash
# Test create-lun-storage.sh against a real btrfs pool made on a loop device, laid out like the NAS:
# the subvolume @unifi mounted on /volume/<pool identifier>.
# Usage (it mounts file systems, so run it in a privileged, disposable container):
#   docker run --rm --privileged -v "$PWD:/repo:ro" debian:trixie bash /repo/features/iscsi/tests/test-create-lun-storage.sh
set -uo pipefail

SCRIPT=$(cd "$(dirname "$0")/../nas" && pwd)/create-lun-storage.sh
UUID=11111111-2222-3333-4444-555555555555
BASE=/persistent/unas-iscsi
VOLUME=/volume/$UUID
OTHER_UUID=99999999-2222-3333-4444-555555555555
OTHER_VOLUME=/volume/$OTHER_UUID
IMAGE=/var/tmp/unas-iscsi-test-pool.img
CHECK=/run/unas-iscsi-test-check
LOOP=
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

# Unmount what the test mounted and release its loop device, which belongs to the host kernel.
release() {
    local target
    for target in "$CHECK" "$VOLUME" "$OTHER_VOLUME"; do
        if mountpoint -q "$target"; then
            umount "$target"
        fi
    done
    if [ -n "$LOOP" ]; then
        losetup -d "$LOOP"
    fi
}

# Run the script under test and keep its output and status.
run_script() {
    bash "$SCRIPT" > /run/unas-iscsi-test-output 2>&1
    STATUS=$?
}

# Tell whether the script succeeded and said the given text.
succeeded_saying() { [ "$STATUS" -eq 0 ] && grep -q "$1" /run/unas-iscsi-test-output; }

# Tell whether the script stopped with status 1 and an error naming the given text.
failed_with() { [ "$STATUS" -eq 1 ] && grep -q "ERROR: .*$1" /run/unas-iscsi-test-output; }

# Tell whether the script left neither its temporary mount point nor a mount on it.
no_leftover() { [ -z "$(find /run -maxdepth 1 -name 'unas-iscsi-top.*')" ] && ! grep -q 'unas-iscsi-top' < <(findmnt -rn -o TARGET); }

# Tell whether the pool device is mounted exactly this many times.
pool_mounted_times() { [ "$(findmnt -rn -S "$LOOP" -o TARGET | wc -l)" -eq "$1" ]; }

# Make the test pool: one btrfs file system whose subvolume @unifi is the Drive volume, as on the NAS.
make_pool() {
    truncate -s 512M "$IMAGE" || return 1
    LOOP=$(losetup -f --show "$IMAGE") || return 1
    mkfs.btrfs -q -f -U "$UUID" "$LOOP" || return 1
    mount "$LOOP" "$CHECK" || return 1
    btrfs subvolume create "$CHECK/@unifi" > /dev/null || return 1
    umount "$CHECK" || return 1
    mount -o subvol=@unifi "$LOOP" "$VOLUME"
}

# Install the file system tools the test needs.
install_tools() {
    apt-get update -qq > /dev/null || return 1
    apt-get install -y -qq --no-install-recommends btrfs-progs e2fsprogs > /dev/null
}

# Tell whether the path is a btrfs subvolume.
is_subvolume() { btrfs subvolume show "$1" > /dev/null 2>&1; }

# Tell whether the path carries the no-copy-on-write attribute.
no_cow() { [[ "$(lsattr -d "$1" | cut -d' ' -f1)" == *C* ]]; }

[ "$(id -u)" -eq 0 ] || { echo "run as root, in a privileged container (see the header)"; exit 2; }
[ -r "$SCRIPT" ] || { echo "$SCRIPT not found"; exit 2; }
export DEBIAN_FRONTEND=noninteractive
if ! command -v mkfs.btrfs > /dev/null || ! command -v chattr > /dev/null; then
    install_tools || { echo "cannot install btrfs-progs and e2fsprogs"; exit 2; }
fi
trap release EXIT

mkdir -p "$BASE" "$VOLUME" "$OTHER_VOLUME" "$CHECK"
printf 'POOL_UUID=%s\n' "$UUID" > "$BASE/settings.env"

echo "== Drive volume not mounted"
run_script
check "stops, names the volume" failed_with "$VOLUME is not mounted"
check "nothing left behind" no_leftover

echo "== volume that is not btrfs"
mount -t tmpfs tmpfs "$VOLUME"
run_script
check "stops, says only btrfs is supported" failed_with "not btrfs"
check "nothing left behind" no_leftover
umount "$VOLUME"

echo "== settings without a pool identifier"
printf 'POOL_UUID=\n' > "$BASE/settings.env"
run_script
check "stops, explains how to list the pools" failed_with "findmnt"
printf 'POOL_UUID=%s\n' "$UUID" > "$BASE/settings.env"

make_pool || { echo "cannot make the test pool on a loop device: is the container privileged?"; exit 2; }

echo "== first run on a pool without LUN storage"
run_script
check "succeeds, says the subvolume was created" succeeded_saying "subvolume @iscsi created"
check "nothing left behind" no_leftover
check "pool mounted once again, by Drive only" pool_mounted_times 1
mount -o subvolid=5 "$LOOP" "$CHECK"
check "subvolume @iscsi exists next to @unifi" is_subvolume "$CHECK/@iscsi"
check "copy-on-write off on the subvolume" no_cow "$CHECK/@iscsi"
touch "$CHECK/@iscsi/lun.img"
check "a new image inherits copy-on-write off" no_cow "$CHECK/@iscsi/lun.img"
check "Drive subvolume untouched" test -z "$(ls -A "$CHECK/@unifi")"
umount "$CHECK"

echo "== second run"
run_script
check "succeeds, says the subvolume already exists" succeeded_saying "subvolume @iscsi already exists"
check "nothing left behind" no_leftover
check "pool mounted once, by Drive only" pool_mounted_times 1
mount -o subvolid=5 "$LOOP" "$CHECK"
check "the image of the first run is still there" test -e "$CHECK/@iscsi/lun.img"
umount "$CHECK"

echo "== volume directory named differently from its file system"
mount -o subvol=@unifi "$LOOP" "$OTHER_VOLUME"
printf 'POOL_UUID=%s\n' "$OTHER_UUID" > "$BASE/settings.env"
run_script
check "stops, says the layout is not supported" failed_with "not supported"
check "nothing left behind" no_leftover
umount "$OTHER_VOLUME"

echo "failures: $failures"
[ "$failures" -eq 0 ]
