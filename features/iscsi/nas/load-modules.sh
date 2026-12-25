#!/bin/bash
# Load the LIO iSCSI target modules built for this exact UNAS kernel, in the order the kernel requires.
# Run at boot by unas-iscsi-modules.service. Safe to run again: loaded modules are skipped.
set -euo pipefail

BASE=/persistent/unas-iscsi
KVER=$(uname -r)
MODDIR=$BASE/modules/$KVER
DBROOT=/etc/rtslib-fb-target
DBROOT_ATTR=/sys/kernel/config/target/dbroot

# Print an informational line to the journal.
log() { echo "unas-iscsi: $*"; }

# Print an error with its remediation and stop.
fail() { echo "unas-iscsi: ERROR: $*" >&2; exit 1; }

# Tell whether a kernel module is currently loaded.
is_loaded() { [ -d "/sys/module/$1" ]; }

# Load one module from MODDIR unless it is already loaded.
load() {
    if is_loaded "$1"; then
        log "$1 already loaded"
        return 0
    fi
    insmod "$MODDIR/$1.ko" || fail "insmod $1 failed; check dmesg"
    log "$1 loaded"
}

[ "$(id -u)" -eq 0 ] || fail "must run as root"
# A firmware update may change the kernel: modules built for another kernel must never be loaded.
[ -d "$MODDIR" ] || fail "no modules for kernel $KVER in $BASE/modules; rebuild them with build.sh"
[ -r "$MODDIR/SHA256SUMS" ] || fail "missing $MODDIR/SHA256SUMS"
(cd "$MODDIR" && sha256sum --quiet -c SHA256SUMS) || fail "module checksum mismatch in $MODDIR; copy the modules again"

load target_core_mod
load target_core_file

# The metadata directory must be set before the iSCSI module registers, or the kernel refuses to change it
# and persistent reservations are not saved.
[ -w "$DBROOT_ATTR" ] || fail "$DBROOT_ATTR not writable; is configfs mounted on /sys/kernel/config?"
mkdir -p "$DBROOT"
if [ "$(cat "$DBROOT_ATTR")" != "$DBROOT" ]; then
    if is_loaded iscsi_target_mod; then
        fail "iscsi_target_mod is loaded with dbroot=$(cat "$DBROOT_ATTR"); clear the target config, rmmod iscsi_target_mod, then rerun"
    fi
    echo "$DBROOT" > "$DBROOT_ATTR"
    log "dbroot set to $DBROOT"
fi

load iscsi_target_mod
