#!/bin/bash
# Install the UNAS iSCSI boot integration from /persistent/unas-iscsi into systemd.
# Usage: bash /persistent/unas-iscsi/install.sh
# Safe to run again, for example after a firmware update reset the root overlay.
set -euo pipefail

BASE=/persistent/unas-iscsi
UNITDIR=/etc/systemd/system
DROPIN_DIR=$UNITDIR/rtslib-fb-targetctl.service.d
SAVECONFIG=/etc/rtslib-fb-target/saveconfig.json
DRIVE_VOLUME=/volume/bb5f4058-8cae-48e0-86f1-ca6da9550d2e
UNITS="unas-iscsi-modules.service mnt-iscsi.mount unas-iscsi-backup.path unas-iscsi-backup.service"
# mnt-iscsi.mount is deliberately absent: it must only start through rtslib-fb-targetctl.service,
# after Ubiquiti's storage daemon has mounted the Drive volume.
ENABLED="unas-iscsi-modules.service unas-iscsi-backup.path rtslib-fb-targetctl.service"

# Print an error with its remediation and stop.
fail() { echo "unas-iscsi: ERROR: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "must run as root"
# Starting the iSCSI stack mounts the pool device a second time, which is only safe once Drive has its volume.
mountpoint -q "$DRIVE_VOLUME" || fail "Drive volume $DRIVE_VOLUME is not mounted; fix the NAS storage first"
[ -d "$BASE/modules/$(uname -r)" ] || fail "no modules for kernel $(uname -r) in $BASE/modules; rebuild them with build.sh"
[ -r "$BASE/load-modules.sh" ] || fail "missing $BASE/load-modules.sh"
command -v targetctl >/dev/null || fail "targetctl not found; run: apt-get install --no-install-recommends targetcli-fb"
for unit in $UNITS 10-unas-iscsi.conf; do
    [ -r "$BASE/units/$unit" ] || fail "missing $BASE/units/$unit"
done

for unit in $UNITS; do
    install -m 0644 "$BASE/units/$unit" "$UNITDIR/$unit"
done
install -d -m 0755 "$DROPIN_DIR" /mnt/iscsi
install -m 0644 "$BASE/units/10-unas-iscsi.conf" "$DROPIN_DIR/10-unas-iscsi.conf"

# After a firmware update /etc is reset: bring back the last saved target configuration.
if [ ! -e "$SAVECONFIG" ] && [ -r "$BASE/saveconfig.json" ]; then
    install -d -m 0755 /etc/rtslib-fb-target
    install -m 0600 "$BASE/saveconfig.json" "$SAVECONFIG"
    echo "unas-iscsi: restored $SAVECONFIG from $BASE"
fi

systemctl daemon-reload
# shellcheck disable=SC2086
systemctl enable $ENABLED
# shellcheck disable=SC2086
systemctl start $ENABLED
if [ -e "$SAVECONFIG" ]; then
    systemctl start unas-iscsi-backup.service
fi
echo "unas-iscsi: installed. Target restore runs at boot through rtslib-fb-targetctl.service."
