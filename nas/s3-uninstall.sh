#!/bin/bash
# Remove the optional S3 server from the NAS: its systemd unit, its certificate, its private key and its key pairs.
# The objects are plain files of the shared drive: they are never touched.
# Usage: bash /persistent/unas-iscsi/s3-uninstall.sh
# A later s3-install.sh creates a new certificate and a new key pair, to give to every client again.
# Safe to run again after a failure. iSCSI, Drive, SMB and NFS are not touched.
set -euo pipefail

BASE=/persistent/unas-iscsi
UNITDIR=/etc/systemd/system
UNIT=unas-s3.service
S3DIR=$BASE/s3
# Everything s3-install.sh creates in its directory, and nothing else.
CREDENTIALS="tls.crt tls.key auth.env"

# Print an informational line.
log() { echo "unas-s3: $*"; }

# Print an error with its remediation and stop.
fail() { echo "unas-s3: ERROR: $*" >&2; exit 1; }

# Stop the server, keep it from starting at boot, and remove its unit.
remove_unit() {
    [ -e "$UNITDIR/$UNIT" ] || return 0
    systemctl disable --now "$UNIT" || fail "cannot stop $UNIT; nothing was removed, check: systemctl status $UNIT"
    rm -f -- "$UNITDIR/$UNIT"
    systemctl daemon-reload
    log "S3 server stopped and removed from systemd"
}

# Remove the certificate, the private key and the key pairs, then their directory.
remove_credentials() {
    local name
    [ -d "$S3DIR" ] || return 0
    for name in $CREDENTIALS; do
        rm -f -- "$S3DIR/$name"
    done
    rmdir "$S3DIR" || fail "$S3DIR holds files this integration did not create; move them away, then run again"
    log "certificate and key pairs removed"
}

# Remove the S3 server, from its unit down to its credentials.
main() {
    [ $# -eq 0 ] || fail "usage: s3-uninstall.sh (no argument)"
    [ "$(id -u)" -eq 0 ] || fail "must run as root"
    remove_unit
    remove_credentials
    log "removed. The objects are still in the shared drive."
}

main "$@"
