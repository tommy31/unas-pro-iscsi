#!/bin/bash
# Create the btrfs subvolume that holds the LUN images, next to the one Drive uses, with copy-on-write off.
# Usage: bash /persistent/unas-iscsi/create-lun-storage.sh
# Run once, before install.sh. Safe to run again: an existing subvolume is only checked.
set -euo pipefail

BASE=/persistent/unas-iscsi
SETTINGS=$BASE/settings.env
SUBVOLUME=@iscsi

# Print an informational line.
log() { echo "unas-iscsi: $*"; }

# Print an error with its remediation and stop.
fail() { echo "unas-iscsi: ERROR: $*" >&2; exit 1; }

# Print the value of one setting, read without executing the settings file.
setting() { sed -n "s/^$1=//p" "$SETTINGS" | tail -n 1; }

# Unmount and remove the temporary mount point, whatever happened before.
cleanup() {
    if mountpoint -q "$TOP"; then
        umount "$TOP"
    fi
    rmdir "$TOP"
}

[ "$(id -u)" -eq 0 ] || fail "must run as root"
[ -r "$SETTINGS" ] || fail "missing $SETTINGS; copy settings.env.example to settings.env and set POOL_UUID"
POOL_UUID=$(setting POOL_UUID)
[[ "$POOL_UUID" =~ ^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$ ]] \
    || fail "POOL_UUID in $SETTINGS is not a pool identifier; list them with: findmnt -rn -t btrfs -o TARGET | grep '^/volume/'"
DRIVE_VOLUME=/volume/$POOL_UUID
# The pool device is mounted a second time below, which is only safe once Drive has its volume:
# Ubiquiti's storage daemon mounts it only if the device is mounted nowhere.
mountpoint -q "$DRIVE_VOLUME" || fail "Drive volume $DRIVE_VOLUME is not mounted; check POOL_UUID, or fix the NAS storage first"
[ "$(findmnt -no FSTYPE "$DRIVE_VOLUME")" = btrfs ] || fail "$DRIVE_VOLUME is not btrfs; only btrfs pools are supported"
# The mount unit finds the pool by its file system identifier, which Drive also uses as the volume name.
[ "$(findmnt -no UUID "$DRIVE_VOLUME")" = "$POOL_UUID" ] \
    || fail "the file system mounted on $DRIVE_VOLUME does not carry the identifier $POOL_UUID; this storage layout is not supported"
DEVICE=$(findmnt -nvo SOURCE "$DRIVE_VOLUME")
[ -b "$DEVICE" ] || fail "cannot find the block device of $DRIVE_VOLUME (got '$DEVICE')"

TOP=$(mktemp -d /run/unas-iscsi-top.XXXXXX)
trap cleanup EXIT
mount -o subvolid=5 "$DEVICE" "$TOP"
if [ -d "$TOP/$SUBVOLUME" ]; then
    log "subvolume $SUBVOLUME already exists"
else
    btrfs subvolume create "$TOP/$SUBVOLUME" >/dev/null
    log "subvolume $SUBVOLUME created"
fi
# Copy-on-write fragments an image file on btrfs. New files inherit the attribute from the directory.
chattr +C "$TOP/$SUBVOLUME"
attributes=$(lsattr -d "$TOP/$SUBVOLUME")
[[ "${attributes%% *}" == *C* ]] || fail "could not turn copy-on-write off on $SUBVOLUME"
log "LUN storage ready: subvolume $SUBVOLUME on $DEVICE, copy-on-write off"
