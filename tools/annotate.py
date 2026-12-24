"""Disassemble one address range of an arm64 Go ELF and annotate calls and string references."""
import re
import subprocess
import sys

binary, syms_path, start, end = sys.argv[1], sys.argv[2], int(sys.argv[3], 16), int(sys.argv[4], 16)

names = {}
with open(syms_path) as fh:
    for line in fh:
        entry, _, name = line.rstrip("\n").split(" ", 2)
        names[int(entry, 16)] = name

segments = []
for line in subprocess.run(["readelf", "-lW", binary], capture_output=True, text=True, check=True).stdout.splitlines():
    m = re.match(r"\s+LOAD\s+0x([0-9a-f]+)\s+0x([0-9a-f]+)\s+0x[0-9a-f]+\s+0x([0-9a-f]+)", line)
    if m:
        segments.append((int(m.group(2), 16), int(m.group(1), 16), int(m.group(3), 16)))

with open(binary, "rb") as fh:
    blob = fh.read()


def peek(vaddr, size=110):
    """Return printable bytes found at a virtual address, or an empty string."""
    for seg_vaddr, seg_off, seg_size in segments:
        if seg_vaddr <= vaddr < seg_vaddr + seg_size:
            raw = blob[seg_off + vaddr - seg_vaddr: seg_off + vaddr - seg_vaddr + size]
            return "".join(chr(b) if 32 <= b < 127 else "." for b in raw)
    return ""


dis = subprocess.run(["objdump", "-d", "--no-show-raw-insn", f"--start-address={start:#x}",
                      f"--stop-address={end:#x}", binary], capture_output=True, text=True, check=True).stdout
pages = {}
for line in dis.splitlines():
    m = re.match(r"\s*([0-9a-f]+):\s+(\S+)\s*(.*)", line)
    if not m:
        continue
    addr, op, args = m.group(1), m.group(2), m.group(3).split("//")[0].strip()
    note = ""
    if op in ("bl", "b") and (t := re.match(r"0x([0-9a-f]+)|([0-9a-f]+)", args)):
        target = int(t.group(1) or t.group(2), 16)
        note = names.get(target, "")
    elif op == "adrp" and (t := re.match(r"(x\d+), 0x([0-9a-f]+)|(x\d+), ([0-9a-f]+)", args)):
        pages[t.group(1) or t.group(3)] = int(t.group(2) or t.group(4), 16)
    elif op == "add" and (t := re.match(r"(x\d+), (x\d+), #0x([0-9a-f]+)", args)) and t.group(2) in pages:
        vaddr = pages[t.group(2)] + int(t.group(3), 16)
        note = f"-> {vaddr:#x} \"{peek(vaddr)}\""
    print(f"{addr}: {op:6} {args:38} {note}")
