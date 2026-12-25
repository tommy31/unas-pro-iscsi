#!/bin/bash
# Remove the optional secrets vault from the NAS: the units of OpenBao and of the Secrets API, their binaries,
# the configuration of the vault and the nginx rule of the Secrets API.
# Usage: bash /persistent/unas-iscsi/secrets-uninstall.sh --keep-data | --delete-data
#   --keep-data    the data of the vault, its key, its certificate, init.json and the token of the Secrets API
#                  stay in /persistent/unas-secrets: a later secrets-install.sh finds every secret again
#   --delete-data  they are removed, with the two users: every secret is lost, with no way back
# Safe to run again after a failure. iSCSI, S3, Drive, SMB and NFS are not touched.
set -euo pipefail

BASE=/persistent/unas-iscsi
UNITDIR=/etc/systemd/system
SECRETS=/persistent/unas-secrets
VAULT=$SECRETS/vault
UNITS="unas-secretsd.service unas-bao.service"
NGINX_UNIT=unas-iscsi-nginx.service
USERS="unas-secrets unas-bao"
# What secrets-install.sh creates outside the directory of the vault, and that only --delete-data removes.
KEPT_FILES="init.json secretsd-token"
MODE=

# Print an informational line.
log() { echo "unas-secrets: $*"; }

# Print an error with its remediation and stop.
fail() { echo "unas-secrets: ERROR: $*" >&2; exit 1; }

# Stop the two services, keep them from starting at boot, and remove their units.
remove_units() {
    local unit removed=no
    for unit in $UNITS; do
        [ -e "$UNITDIR/$unit" ] || continue
        systemctl disable --now "$unit" || fail "cannot stop $unit; nothing more was removed, check: systemctl status $unit"
        rm -f -- "$UNITDIR/$unit"
        removed=yes
    done
    [ "$removed" = yes ] || return 0
    systemctl daemon-reload
    log "vault and Secrets API stopped and removed from systemd"
}

# Have the unit of the kit apply the nginx rules again: without the unit of the Secrets API, its rule goes away.
withdraw_nginx_rule() {
    [ -e "$UNITDIR/$NGINX_UNIT" ] || return 0
    systemctl restart "$NGINX_UNIT" \
        || fail "the nginx rules of the kit could not be applied again; check: journalctl -u $NGINX_UNIT, then run again"
    log "nginx rule of the Secrets API withdrawn"
}

# Remove the binaries and the configuration: secrets-install.sh brings them back.
remove_programs() {
    rm -rf -- "${SECRETS:?}/bin"
    rm -f -- "$SECRETS/bao.hcl"
}

# Remove the data of the vault, its key, its certificate, init.json, the token and the two users.
remove_data() {
    local name user
    rm -rf -- "$VAULT"
    for name in $KEPT_FILES; do
        rm -f -- "$SECRETS/$name"
    done
    if [ -d "$SECRETS" ]; then
        rmdir "$SECRETS" || fail "$SECRETS holds files this integration did not create; move them away, then run again"
    fi
    for user in $USERS; do
        id -u "$user" >/dev/null 2>&1 || continue
        userdel "$user" || fail "cannot remove the user $user; check: userdel $user"
    done
    log "data of the vault, its key and its tokens removed"
}

# Remove the vault and the Secrets API, then their data when asked to.
main() {
    [ $# -eq 1 ] || fail "usage: secrets-uninstall.sh --keep-data | --delete-data"
    case $1 in
        --keep-data|--delete-data) MODE=$1 ;;
        *) fail "usage: secrets-uninstall.sh --keep-data | --delete-data" ;;
    esac
    [ "$(id -u)" -eq 0 ] || fail "must run as root"
    remove_units
    withdraw_nginx_rule
    remove_programs
    if [ "$MODE" = --delete-data ]; then
        remove_data
        log "removed, with every secret of the vault."
    else
        log "removed. The secrets are still in $VAULT; run $BASE/secrets-install.sh to serve them again."
    fi
}

main "$@"
