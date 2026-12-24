#!/bin/bash
# Build the LIO iSCSI target modules for the UNAS Pro kernel (5.10.216-alpine-unas, arm64).
# Runs inside a debian:trixie arm64 container. Inputs: /in (read-only, files copied from the UNAS).
# Outputs: /out/*.ko, /out/undefined-symbols.txt, and in /out/modules/<kernel release>/ the three modules
# the NAS loads, stripped, with their SHA256SUMS. Nothing is sent to the UNAS.
set -euo pipefail

KVER=5.10.216
LOCALVER=-alpine-unas
SRC=/work/linux-${KVER}
TARBALL=/work/linux-${KVER}.tar.xz
URL=https://cdn.kernel.org/pub/linux/kernel/v5.x/linux-${KVER}.tar.xz

for f in /in/kheaders.tar.xz /in/config.gz; do
    [ -r "$f" ] || { echo "ERROR: missing input $f" >&2; exit 1; }
done
mkdir -p /out /work

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends \
    build-essential bc flex bison libssl-dev libelf-dev xz-utils wget ca-certificates kmod cpio python3 >/dev/null

if [ ! -d "$SRC" ]; then
    [ -s "$TARBALL" ] || wget -q --timeout=60 -O "$TARBALL" "$URL"
    tar -C /work -xf "$TARBALL"
fi
cd "$SRC"

# Ubiquiti's real headers win over vanilla ones: struct layouts must match the running kernel.
tar -xf /in/kheaders.tar.xz

zcat /in/config.gz > .config
./scripts/config --module TARGET_CORE --module TCM_IBLOCK --module TCM_FILEIO --module ISCSI_TARGET \
    --disable TCM_PSCSI --disable TCM_USER2 --disable LOOPBACK_TARGET --disable ISCSI_TARGET_CXGB4
make olddefconfig LOCALVERSION=${LOCALVER} >/dev/null

# Any option that changed besides the target ones would mean a different ABI than the UNAS kernel.
echo "=== config diff vs UNAS ==="
diff <(zcat /in/config.gz | grep -E '^(CONFIG|# CONFIG)' | sort) <(grep -E '^(CONFIG|# CONFIG)' .config | sort) || true

# prepare0 + scripts is enough for external modules; the full "prepare" also builds the vdso, which we do not need.
make -j"$(nproc)" LOCALVERSION=${LOCALVER} prepare0 scripts
# The module linker script is normally produced by modules_prepare; preprocess it directly.
gcc -E -P -nostdinc -Iarch/arm64/include -Iarch/arm64/include/generated -Iinclude -Iinclude/generated \
    -include include/linux/kconfig.h -D__KERNEL__ -D__ASSEMBLY__ -DLINKER_SCRIPT \
    -x assembler-with-cpp -o scripts/module.lds scripts/module.lds.S

# Vanilla Kconfig drops Ubiquiti-only options (CONFIG_UI_*, CONFIG_UBNT_*), yet their headers test them.
# Restore Ubiquiti's own autoconf.h and add only the target options on top.
tar -xf /in/kheaders.tar.xz ./include/generated/autoconf.h
for opt in TARGET_CORE TCM_IBLOCK TCM_FILEIO ISCSI_TARGET; do
    printf '#define CONFIG_%s_MODULE 1\n' "$opt" >> include/generated/autoconf.h
done
zcat /in/config.gz | grep -E '^CONFIG_' | while IFS= read -r line; do
    grep -qxF "$line" include/config/auto.conf || echo "$line" >> include/config/auto.conf
done

# Ubiquiti's kernel uses ftrace CALL_OPS (CONFIG_DYNAMIC_FTRACE_WITH_CALL_OPS=y, CONFIG_FUNCTION_ALIGNMENT=8),
# which vanilla 5.10 Makefiles do not know: two NOPs before each 8-byte-aligned function entry and two after.
# Without these flags the kernel logs "Misaligned patch-site" and disables ftrace when the module loads.
make -j"$(nproc)" LOCALVERSION=${LOCALVER} KBUILD_MODPOST_WARN=1 M=drivers/target \
    CC_FLAGS_FTRACE=-fpatchable-function-entry=4,2 KCFLAGS=-fmin-function-alignment=8 modules

find drivers/target -name '*.ko' -exec cp -v {} /out/ \;
echo "=== vermagic ==="
for m in /out/*.ko; do printf '%s: ' "$(basename "$m")"; modinfo -F vermagic "$m"; done
echo "=== undefined symbols ==="
for m in /out/*.ko; do nm -u "$m" | awk '{print $2}'; done | sort -u > /out/undefined-symbols.txt
wc -l /out/undefined-symbols.txt

# What the NAS loads: debug information removed, and checksums that load-modules.sh verifies at each boot.
DEPLOY=/out/modules/${KVER}${LOCALVER}
mkdir -p "$DEPLOY"
for name in target_core_mod target_core_file iscsi_target_mod; do
    strip --strip-debug -o "$DEPLOY/$name.ko" "/out/$name.ko"
done
(cd "$DEPLOY" && sha256sum ./*.ko > SHA256SUMS)
echo "=== modules to deploy ==="
ls -l "$DEPLOY"
