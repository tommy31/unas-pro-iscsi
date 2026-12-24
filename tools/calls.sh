#!/bin/bash
# List the distinct functions called by one Go function of the stripped Drive binary.
# Usage: calls.sh <exact symbol name>. Addresses from .gopclntab are shifted by 0x160 in this binary.
set -euo pipefail
name=$1
python3 - "$name" <<'PY'
import subprocess, sys
name = sys.argv[1]; OFF = 0x160
rows = []
for line in open("/work/syms.txt"):
    a, b, n = line.rstrip("\n").split(" ", 2)
    rows.append((int(a, 16) + OFF, int(b, 16) + OFF, n))
with open("/tmp/syms-shifted.txt", "w") as fh:
    for a, b, n in rows:
        fh.write(f"{a:x} {b:x} {n}\n")
hit = [r for r in rows if r[2] == name]
if not hit:
    sys.exit(f"symbol not found: {name}")
a, b, _ = hit[0]
out = subprocess.run(["python3", "/w/tools/annotate.py", "/w/from-unas/unifi-drive.bin", "/tmp/syms-shifted.txt",
                      f"{a:x}", f"{b:x}"], capture_output=True, text=True, check=True).stdout
seen = []
for line in out.splitlines():
    parts = line.split(None, 3)
    if len(parts) == 4 and parts[1] == "bl":
        callee = parts[3].strip()
        if callee and not callee.startswith(("runtime.", "sync.", "fmt.", "strings.", "errors.", "context.")) and callee not in seen:
            seen.append(callee)
    elif '-> 0x' in line and '"' in line:
        text = line.split('"', 1)[1][:70]
        if sum(c.isalpha() for c in text[:24]) > 14:
            seen.append('   str: "' + text + '"')
print(f"##### {name}  [{a:x}-{b:x}]")
print("\n".join(seen[:40]))
PY
