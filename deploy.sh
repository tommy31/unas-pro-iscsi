#!/bin/bash
# Copy the kit to a UNAS over SSH: scripts, units, nginx rules, settings, kernel modules, the service
# binary and the override of the Drive interface. Nothing is installed or started: run create-lun-storage.sh (once) and install.sh on the NAS
# afterwards. A unit or an nginx rule that no script of the kit names is not copied: nothing would install it.
# The files for the NAS are in platform/nas and in the nas directory of each feature. They all land in
# one directory of the NAS: scripts at its root, units in units/, nginx rules in nginx/, helpers in ui/.
# Usage: ./deploy.sh root@<nas address> [ssh options...]
# Example: ./deploy.sh root@192.168.1.106 -i ~/.ssh/unas
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
BASE=/persistent/unas-kit
SETTINGS=$HERE/platform/nas/settings.env
# What platform/ui/build.js makes: the script nginx appends to the main script of Drive, and its mark.
OVERRIDE="unas-kit-override.js unas-kit-override.js.sha256"

# Print an error with its remediation and stop.
fail() { echo "deploy: ERROR: $*" >&2; exit 1; }

# Run one command on the NAS.
# The array expansion is written for bash 3.2 (macOS), where an empty array counts as unset.
remote() { ssh -o BatchMode=yes -o ConnectTimeout=10 ${SSH_OPTIONS[@]+"${SSH_OPTIONS[@]}"} "$TARGET" "$@"; }

# Send files into one directory of the NAS, owned by root there. The files are named the way tar takes
# them: "-C <local directory>" followed by names inside it, as many times as needed.
# tar replaces a file by removing it first, which also works for the binary of a running service.
send() {
    local to=$1
    shift
    COPYFILE_DISABLE=1 tar --no-xattrs --exclude __pycache__ --exclude .DS_Store -cf - "$@" | remote "tar --no-same-owner -C '$to' -xf -" \
        || fail "could not copy to $TARGET:$to; see the error above"
}

# Tell whether a script of the kit names this unit or nginx rule: a file that no script names is one
# that nothing installs on the NAS.
named_by_a_script() {
    grep -q -F -- "$(basename "$1")" "$HERE"/platform/nas/*.sh "$HERE"/features/*/nas/*.sh
}

# List what the platform and the features send to the NAS: MEMBERS for tar, SCRIPTS to make executable,
# SKIPPED for the units and nginx rules left out because no script of the kit installs them.
# Two directories holding the same file would overwrite each other on the NAS: that stops the copy.
collect() {
    local dir path seen duplicates
    MEMBERS=()
    SCRIPTS=""
    SKIPPED=""
    seen=""
    for dir in "$HERE/platform/nas" "$HERE"/features/*/nas; do
        [ -d "$dir" ] || continue
        MEMBERS+=(-C "$dir")
        for path in "$dir"/*.sh "$dir/ui"; do
            [ -e "$path" ] || continue
            MEMBERS+=("$(basename "$path")")
            case $path in *.sh) SCRIPTS="$SCRIPTS $(basename "$path")" ;; esac
        done
        for path in "$dir"/units/* "$dir"/nginx/*; do
            [ -f "$path" ] || continue
            if named_by_a_script "$path"; then
                MEMBERS+=("${path#"$dir"/}")
            else
                SKIPPED="$SKIPPED ${path#"$HERE"/}"
            fi
        done
        seen="$seen$(cd "$dir" && find . -type f ! -name .DS_Store ! -path '*/__pycache__/*' \
            \( -name '*.sh' -o -path './units/*' -o -path './nginx/*' -o -path './ui/*' \))
"
    done
    duplicates=$(printf '%s' "$seen" | sort | uniq -d)
    [ -z "$duplicates" ] || fail "the same file is in two nas directories of the repository: $(printf '%s' "$duplicates" | tr '\n' ' ')"
    [ -n "$SCRIPTS" ] || fail "no script found under platform/nas and features/*/nas; run deploy.sh from a complete copy of the repository"
}

[ $# -ge 1 ] || fail "usage: ./deploy.sh root@<nas address> [ssh options...]"
TARGET=$1
shift
SSH_OPTIONS=("$@")

[ -r "$SETTINGS" ] || fail "missing platform/nas/settings.env; copy platform/nas/settings.env.example to it and set POOL_UUID"
collect
[ -x "$HERE/out/ui/unas-kitd" ] || fail "missing out/ui/unas-kitd; build the service first (see docs/installation.md)"
for name in $OVERRIDE; do
    [ -r "$HERE/out/ui/$name" ] || fail "missing out/ui/$name; build the interface override first: node platform/ui/build.js (see docs/installation.md)"
done
KERNEL=$(remote uname -r) || fail "cannot run a command on $TARGET over SSH"
MODULES=$HERE/out/modules/$KERNEL
[ -r "$MODULES/SHA256SUMS" ] || fail "no modules built for the kernel of the NAS ($KERNEL) in out/modules; run features/iscsi/modules/build.sh (see docs/installation.md)"

# The binary of the optional Secrets API: sent only when it was built (see features/secrets/README.md).
SECRETS_BINARY=""
[ ! -x "$HERE/out/ui/unas-secretsd" ] || SECRETS_BINARY=unas-secretsd

remote "mkdir -p '$BASE' && chmod 700 '$BASE' && mkdir -p '$BASE/ui' '$BASE/modules/$KERNEL'"
send "$BASE" "${MEMBERS[@]}" -C "$(dirname "$SETTINGS")" settings.env
# shellcheck disable=SC2086
send "$BASE/ui" -C "$HERE/out/ui" unas-kitd $OVERRIDE $SECRETS_BINARY
send "$BASE/modules/$KERNEL" -C "$MODULES" .
remote "cd '$BASE' && chmod 755 $SCRIPTS ui/unas-kitd ${SECRETS_BINARY:+ui/$SECRETS_BINARY} && chmod 600 settings.env && cd 'modules/$KERNEL' && sha256sum --quiet -c SHA256SUMS" \
    || fail "the files on $TARGET do not match; run deploy.sh again"

echo "deploy: files copied to $TARGET:$BASE for kernel $KERNEL."
for path in $SKIPPED; do
    echo "deploy: not copied: $path (no script of the kit installs it)"
done
echo "deploy: next, on the NAS: bash $BASE/create-lun-storage.sh (first install only), then bash $BASE/install.sh"
