#!/bin/bash
# Copy the iSCSI integration to a UNAS over SSH: scripts, units, nginx rules, settings, kernel modules
# and the service binary. Nothing is installed or started: run create-lun-storage.sh (once) and
# install.sh on the NAS afterwards.
# Usage: ./deploy.sh root@<nas address> [ssh options...]
# Example: ./deploy.sh root@192.168.1.106 -i ~/.ssh/unas
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
BASE=/persistent/unas-iscsi
SCRIPTS="install.sh load-modules.sh nginx-apply.sh create-lun-storage.sh uninstall.sh s3-install.sh s3-uninstall.sh"

# Print an error with its remediation and stop.
fail() { echo "deploy: ERROR: $*" >&2; exit 1; }

# Run one command on the NAS.
# The array expansion is written for bash 3.2 (macOS), where an empty array counts as unset.
remote() { ssh -o BatchMode=yes -o ConnectTimeout=10 ${SSH_OPTIONS[@]+"${SSH_OPTIONS[@]}"} "$TARGET" "$@"; }

# Send files of one local directory into one directory of the NAS, owned by root there.
# tar replaces a file by removing it first, which also works for the binary of a running service.
send() {
    local from=$1 to=$2
    shift 2
    COPYFILE_DISABLE=1 tar --no-xattrs -C "$from" -cf - "$@" | remote "tar --no-same-owner -C '$to' -xf -" \
        || fail "could not copy from $from to $TARGET:$to; see the error above"
}

[ $# -ge 1 ] || fail "usage: ./deploy.sh root@<nas address> [ssh options...]"
TARGET=$1
shift
SSH_OPTIONS=("$@")

[ -r "$HERE/nas/settings.env" ] || fail "missing nas/settings.env; copy nas/settings.env.example to it and set POOL_UUID"
[ -x "$HERE/out/ui/unas-iscsid" ] || fail "missing out/ui/unas-iscsid; build the service first (see README)"
KERNEL=$(remote uname -r) || fail "cannot run a command on $TARGET over SSH"
MODULES=$HERE/out/modules/$KERNEL
[ -r "$MODULES/SHA256SUMS" ] || fail "no modules built for the kernel of the NAS ($KERNEL) in out/modules; run build.sh (see README)"

remote "mkdir -p '$BASE' && chmod 700 '$BASE' && mkdir -p '$BASE/ui' '$BASE/modules/$KERNEL'"
# shellcheck disable=SC2086
send "$HERE/nas" "$BASE" $SCRIPTS settings.env units nginx
send "$HERE/nas/ui" "$BASE/ui" lio_apply.py
send "$HERE/out/ui" "$BASE/ui" unas-iscsid
send "$MODULES" "$BASE/modules/$KERNEL" .
remote "cd '$BASE' && chmod 755 $SCRIPTS ui/unas-iscsid && chmod 600 settings.env && cd 'modules/$KERNEL' && sha256sum --quiet -c SHA256SUMS" \
    || fail "the files on $TARGET do not match; run deploy.sh again"

echo "deploy: files copied to $TARGET:$BASE for kernel $KERNEL."
echo "deploy: next, on the NAS: bash $BASE/create-lun-storage.sh (first install only), then bash $BASE/install.sh"
