# Plan: iSCSI on a UNAS Pro with LIO and targetcli-fb (btrfs)

This document is the plan written before the work and the journal kept during it. It is history: to install, follow [installation.md](installation.md), which describes the current scripts. The paths it names are those of the time: on 2026-12-25 the project was renamed from `unas-pro-iscsi` to `unas-pro-kit` and its files were grouped under `platform/` and `features/`.

Status on 2026-12-24: phases 1 to 6 executed on the UNAS and validated by reboots. Phase 7 (firmware update) not executed and not tested. Beyond the original plan, the iSCSI screens of UniFi Drive now drive LIO (see the last journal entries). The sections below the journal are the original plan; where the work departed from it, a note says so.

Execution journal:
- Phase 1: first attempt partly failed. The Ubiquiti kernel uses ftrace CALL_OPS (`CONFIG_DYNAMIC_FTRACE_WITH_CALL_OPS=y`, `CONFIG_FUNCTION_ALIGNMENT=8`); modules built with the standard options caused `Misaligned patch-site` and ftrace was disabled until the next reboot. Fixed in `build.sh` (`-fpatchable-function-entry=4,2`, `-fmin-function-alignment=8`). Second attempt after a reboot: 3 modules loaded without any warning.
- Phase 2: `targetcli-fb 1:2.1.53-1.3` and 5 dependencies installed, `targetcli ls` works. The `iscsi` directory of configfs only appears on the first targetcli call, not when the modules load.
- Phase 3: `dbroot` set to `/etc/rtslib-fb-target` after reloading `iscsi_target_mod`. Subvolume `@iscsi` created (ID 758), mounted on `/mnt/iscsi` in `0700` with the `C` attribute, inherited by new files. The mount is not persistent: it disappears at reboot, the subvolume stays.
- Phase 4: test LUN `k8s-test` (10 GB, `/mnt/iscsi/k8s-test.img`), target `iqn.2026-12.lan.unas:k8s-test`, portal `192.168.1.106:3260`, ACL `iqn.2026-12.lan.cluster-1:unas-test`, no CHAP. Configuration saved in `/etc/rtslib-fb-target/saveconfig.json`. Finding: with `sparse=true`, targetcli still allocated the 10 GB (2 extents); the LUN is therefore thick.
- Phase 6: files of `nas/` installed on the UNAS (`/persistent/unas-iscsi/`, 4 units and 1 drop-in in `/etc/systemd/system/`), units enabled, `saveconfig.json` copied to `/persistent`. Not validated by a reboot. Defect known before the reboot: the address 192.168.1.106 comes from DHCP and only arrives at 75.8 s, after `multi-user.target` (73.8 s); the target restore would run before it, and the portal bound to this IP could not open. `network-online.target` does not help (reached at 54 s, `systemd-networkd-wait-online` disabled). Chosen fix: portal changed from `192.168.1.106:3260` to `0.0.0.0:3260`, which opens without waiting for the address. The choice "portal limited to 192.168.1.106" of section 3 and phase 4 is therefore dropped; the ACL by IQN remains the only filter. If the second network port is plugged into another network, iSCSI will be exposed there too.
- Phase 6, reboot test: **regression**. `mnt-iscsi.mount` mounted the pool device at 41.9 s, before Ubiquiti's storage daemon. `usd` then logged `Device [vg940e40de-lv5d30813a] mounted, skip mount` and did not mount the Drive volume (`/volume/bb5f4058-...`): Drive without storage, `smbd` inactive. iSCSI itself had restarted on its own and a 100 MiB write test succeeded. Immediate fix: `rtslib-fb-targetctl.service` stopped, `/mnt/iscsi` unmounted, both units disabled at boot. `usd` did not remount the volume by itself: a reboot is required. Lesson: never mount the pool device before `usd`; staying out of `local-fs.target` is not enough, the mount must be triggered after the Drive volume appears.
- Phase 6, fix written on the Mac (`nas/units/mnt-iscsi.mount`, `nas/install.sh`), installed on the running UNAS: Drive volume still mounted, iSCSI restarted. Validated by a reboot at 12:01: `usd` mounts the Drive volume at 48.4 s, `mnt-iscsi.mount` follows at 48.8 s, modules loaded at 54.6 s, target restored at 56.1 s, DHCP address at 76.7 s. Drive, SMB, NFS active, 0 failed unit; 100 MiB written then read back from the Mac with identical SHA-256; unknown IQN refused. Finding over 3 boots: `usd` only reports itself ready (`Started usd.service`) about 0.3 s after mounting the Drive volume, and `local-fs.target` follows. The `@iscsi` mount is therefore ordered `After=usd.service local-fs.target`, refuses to start if the Drive volume is not mounted (`AssertPathIsMountPoint`), and is no longer started by the boot itself: only `rtslib-fb-targetctl.service` pulls it in. At shutdown, the observed order is correct: target stopped, `/mnt/iscsi` unmounted, then `usd` unmounts its volume.
- Phase 5, userspace initiator (`libiscsi`, `qemu-img`, container on the Mac over Wi-Fi): discovery, login, INQUIRY and capacity correct; unauthorized IQN refused (`Authorization failure(514)`); 200 MiB written then read back, identical SHA-256. Indicative throughput only: write 7.6 MiB/s, read 26.6 MiB/s, 2000 synchronous 4 KiB writes in 130 s (about 15 per second). Not tested: NAS reboot with an initiator connected, network outage, sustained load, wired kernel initiator.
- Drive interface, display: the Drive web interface already contains iSCSI screens and hides them when its server answers that the system does not support them. An nginx rule (`nas/nginx/shared-runnable-iscsi-flag.conf`) rewrites that one value in the answer of `/proxy/drive/api/v1/systems/info`; the iSCSI menu appears. No Ubiquiti file is changed. Drive's own server still refuses every iSCSI call on btrfs (`403`, `iSCSI functionality is not supported on this system`).
- Drive interface, server: a second nginx rule routes `/proxy/drive/api/v2/iscsi/` to our service `unas-iscsid` (`server/`, Go, loopback only). Its exchange format was learnt by recording what the screens send, first with a version that only recorded, then one that only listed. Mapping: a Host Group is a LIO target, an initiator is an ACL, a LUN is an image file in `/mnt/iscsi`. Changes go through `nas/ui/lio_apply.py` (`rtslib-fb`), which saves the configuration after each one.
- Drive interface, findings while enabling changes: `/etc/rtslib-fb-target` is created with mode `600`, which lets nobody enter it without a capability; changed to `700`. The kernel only lets `CAP_SYS_ADMIN` read the CHAP attributes of an ACL, which `rtslib` reads on every save; the service therefore keeps that single capability. The kernel has neither seccomp nor cgroup BPF, so the system call and network filters of systemd are not enforced: the service must be considered a root service. A design defect was found before any use and fixed: a failed save could have erased the image of a LUN still exported.
- Drive interface, validated from the screens on the UNAS: creating a Host Group and a LUN, adding an initiator and attaching a LUN to an existing Host Group, renaming, deleting a LUN (its image file is erased). After each change the saved configuration and its copy in `/persistent` were identical, and a userspace initiator on the Mac confirmed the result (allowed IQN served, other IQN refused).
- Boot persistence of the interface: `nginx.service` empties `/data/unifi-core/config/http/` at each start and unifi-core writes its own rules again some seconds later. `unas-iscsi-nginx.service` waits for them, puts our two rules back, checks with `nginx -t` and reloads; if the check fails it moves our rules away and does not reload. Validated by a reboot at about 13:43: Drive volume mounted by `usd` at 47.7 s, `/mnt/iscsi` at 48.3 s, modules at 54.0 s, targets restored at 55.6 s, `unas-iscsid` at 55.7 s, nginx rules back and reload at 86.1 s. Drive, SMB, NFS active, 0 failed unit.
- CHAP: absent from the Drive 4.6.4 interface, from its server and from its `configfs.sh`. It cannot be set from the screens. Not configured. Added later through the interface extension, see below.
- Cleanup on the UNAS: test directory of phase 1, intermediate builds of the service and the apt index removed. An `apt-get update` is needed before any package is installed again.
- Reproducible installation: the pool identifier, until then written in three files, moved to `nas/settings.env`; `deploy.sh` copies the files, `nas/create-lun-storage.sh` does phase 3, `nas/install.sh` does phase 6 and the interface. The scripts are tested in containers (`tests/`). The modules rebuilt with the README command are byte-identical to the ones running on the UNAS. `deploy.sh` then `install.sh` run on the UNAS at 14:27, over the files installed by hand: installed units identical to the rendered templates, `rtslib-fb-targetctl.service` not restarted (active since 13:44), `unas-iscsid` restarted, nginx rules written again and nginx reloaded, Drive volume mounted, 0 failed unit. Not done: `create-lun-storage.sh` on the UNAS (the subvolume already existed), `uninstall.sh` on the UNAS, and a complete installation on a factory-fresh NAS.
- Drive interface, extension: the interface can be extended without touching a Ubiquiti file. nginx appends a loader to `swai-4.6.4.js` (`add_after_body`, rule `shared-runnable-iscsi-ext.conf`); the loader fetches `ext/drive.js` from `unas-iscsid`. Checked before use: the script served with its loader is the original plus 214 bytes and still parses. First use: a CHAP panel in the Host Group Editor, calling `PATCH ext/host-groups/{id}/chap`. Validated on the UNAS with a Host Group without LUN and a `libiscsi` initiator: login refused without credentials and with a wrong secret (`Authentication failure(513)`), accepted with the right one; a host added afterwards gets the credentials; with CHAP off again, login without credentials. The secret is absent from the audit file and from the journal. Seen in a browser: the panel is displayed, and a 4-character secret sent from it was refused by the validation (400), which comes after the role and CSRF checks. Not done from a browser: an accepted activation. Finding: the browser keeps `swai-4.6.4.js` in its cache (`expires max`) and a forced refresh does not fetch it again; the nginx access log (`/data/unifi-core/logs/nginx-access.log`) showed it. The rule was first installed by hand; `nginx-apply.sh` now puts it back with the two others, which has not been run on the UNAS.
- Drive update: UniFi Drive updated in place from 4.6.4 to 4.7.13 at 14:39, UniFi OS and kernel unchanged. Nothing had to be changed. Read before and after: Drive's `init.sh` and `configfs.sh` are identical and Drive still logs `target_core_mod kernel module not available, skipping iSCSI setup`; unifi-core rewrote its own nginx rules without restarting nginx, so our two rules stayed loaded; `rtslib-fb-targetctl.service` active since 13:44, targets and saved configuration unchanged; 100 MiB written on a LUN before the update read back with the same SHA-256 after it; unknown IQN refused. The 4.7.13 interface names the same four iSCSI calls. Seen afterwards in the browser: the iSCSI menu, the Host Group and the LUN are displayed by the 4.7.13 screens, so the flag rule still matches. Changes made from the 4.7.13 screens between 14:45:17 and 14:45:52, all applied by `unas-iscsid` without error: a thin 1 GB LUN created attached to the existing Host Group then deleted (its image file removed), a Host Group created then deleted. The request bodies have the same fields as under 4.6.4. Afterwards LIO is back to one target and one backstore, the saved configuration and its copy are identical, the first 100 MiB of the reference LUN still have the same SHA-256, the Drive volume is mounted and no unit has failed. Not checked: a change to an existing Host Group (PATCH) from the 4.7.13 screens, and a reboot under 4.7.13.
- LUN snapshots (2026-12-24, Drive 4.7.13): added to the interface extension, as reflink copies of the image file under `/mnt/iscsi/.snapshots/<LUN>/`. Checked on the NAS with a second instance of `unas-iscsid` on port 16099, the installed one untouched: 8 MiB written to a LUN with Sync disabled and not flushed, snapshot taken at once in 242 ms and holding these 8 MiB; LUN overwritten; snapshot restored as a new LUN that holds the first data, with its own serial number and the no-copy-on-write attribute, and present in `saveconfig.json`; `btrfs filesystem du` shows no exclusive data. The data was written to the image file, not through an initiator. The panel was exercised in Chrome against a stand-in for the API. Not checked: the panel inside Drive, a snapshot of a LUN under load from a host, the deletion of a snapshot on the NAS.
- Snapshot schedules (2026-12-24): `unas-iscsid` follows one schedule per LUN (hourly, daily or weekly, on the clock of the NAS) and keeps a set number of scheduled snapshots. Checked on the NAS with the installed service: schedule set at 15:13:36 for minute 15 of each hour, snapshot `20261224T141514Z-auto` taken at 15:15:14 (CET), next one announced for 16:15, schedule then removed. Seen in Drive 4.7.13 by the owner: the snapshot panel, before the schedule was added. Not checked on the NAS: the deletion of old scheduled snapshots, a failed scheduled snapshot, the catch-up after a stop of the service (unit tests only); the schedule block and the place of the panel inside Drive (Chrome against a stand-in only).
- Snapshot space (2026-12-24): the panel gives what the snapshots of a LUN take, against the rest of the volume. A first version read where the data of each file lies (FIEMAP) and counted the ranges only snapshots hold. It was wrong for btrfs, which keeps a whole extent while any file holds part of it: the service now reads the extents themselves (`BTRFS_IOC_TREE_SEARCH_V2`). Checked on the NAS on the test LUN `snap-e2e`: with one snapshot and 4 MiB of a 16 MiB extent rewritten by the LUN, the service and `btrfs filesystem du` both answer 0 own (the first version would have answered 4 MiB); with a second snapshot and the 16 MiB rewritten, the service answers 20 MiB taken, 0 and 4 MiB own, and `btrfs filesystem du` 4 MiB exclusive plus 16 MiB shared inside the directory. The free space of the volume fell by 28 MiB over the test: 8 MiB of new data in the LUN and these 20 MiB. One measure took 3 ms. Not checked: a large image in many extents, the 30 second limit, the space freed by a deletion.
- S3 server (2026-12-24, rclone 1.74.4-DEV): installed on the NAS with `s3-install.sh`, on a shared drive that already held folders. Checked there: the unit under the systemd of the NAS, HTTPS with the generated certificate under both names of `S3_HOSTS`, a signed listing, a wrong secret refused (403), an unsigned request refused. The first version served the root of the shared drive, so every folder already there became a bucket that any key pair could read and delete. Changed the same day: the buckets are the folders of a folder `buckets` that the script creates at the root of the shared drive, and the server can write nowhere else. Not checked on the NAS: an upload and a removal by an S3 client, a reboot.
- S3 page (2026-12-25, Drive 4.7.13): an S3 entry in the rail of Drive and a page at `/drive/s3`, served by `unas-iscsid` as an S3 client of the local server. Three findings in the real Drive, none visible in a test page written from its scripts. The entry did not appear: the rendered link of a rail entry is named `Tooltip.Trigger`, not `NavigationLink`; the markup was obtained by having the script post it to an unknown address, which `unas-iscsid` records. The icon stayed blue: Drive paints the icon of its open page on the icon itself. Drive leaves `/drive/s3` for its dashboard, because it follows every history event: the loader now sets a guard before Drive starts, and nginx redirects a direct load. Used in the browser on the NAS: the entry, the page, a bucket created and opened. Not checked there: a link opened before the login, the back and forward buttons.
- Volume API for Kubernetes (2026-12-24): `unas-iscsid` gained a second listener, off by default, that creates and deletes volumes named `pvc-...` for a CSI driver, behind a token instead of the UniFi OS session. Enabled by hand on the NAS (token file, a drop-in with `-csi-listen` and `-csi-token-file`, one nginx rule). Checked with a driver on a Talos cluster: a volume created from a claim, mounted on a node then on another, a call without token refused (401). The code reached the main branch on 2026-12-25: the service binary built from it is, byte for byte, the one that runs on the NAS. Not checked: the deletion of a volume by the driver, a restart of the NAS with a volume attached. The nginx rule does not survive a restart of nginx.

## 1. Goal

Expose iSCSI LUNs from the UNAS Pro, outside UniFi Drive, while SMB and NFS stay managed by Drive.

Out of scope: making iSCSI appear in the Drive interface. Drive 4.6.4 requires ZFS (`checkSupport`) and can only create LUNs through `zfsDriveManager`.

Note, after the work: this limit was lifted another way. Drive's server is left as it is, and its screens are served by our own service (see the journal).

## 2. Observed state (read-only)

| Item | Value |
|---|---|
| Model | UNAS Pro (`UNASPRO`, sysid `ea51`), Cortex-A57 x4, 8 GB |
| Firmware / Drive | UniFi OS `6.0.20`, `unifi-drive 4.6.4` |
| System | Debian 13 (trixie), Python 3.13.5, systemd 257 |
| Kernel | `5.10.216-alpine-unas`, `CONFIG_TARGET_CORE` absent, unsigned modules |
| Storage | RAID1 `md3` > LVM (full VG) > btrfs, subvolume `@unifi` mounted on `/volume/bb5f4058-...`, 445 GB free |
| Network | `enp0s2` 192.168.1.106/24, no local firewall (empty `iptables`) |
| NFS | served by the kernel, exports generated by Drive in `/etc/exports.d/` |
| apt | Debian repositories declared, indexes not downloaded (`targetcli-fb` not found without `apt-get update`) |
| Port 3260 | free |

Modules built on the Mac, static checks passed (`vermagic`, 280 symbols resolved, size of `struct module`): `target_core_mod.ko`, `target_core_file.ko`, `target_core_iblock.ko`, `iscsi_target_mod.ko` in `unas-iscsi/out/`.

## 3. Design choices

| Topic | Choice | Reason |
|---|---|---|
| Module location | `/persistent/unas-iscsi/modules/5.10.216-alpine-unas/`, loaded with `insmod` | Outside `/lib/modules`: `modinfo target_core_mod` keeps failing, so Drive's `init.sh` does not run `setup_iscsi` and does not touch targetcli |
| LUN storage | btrfs subvolume `@iscsi`, sibling of `@unifi`, mounted on `/mnt/iscsi` | Invisible in the Drive tree, not included in its snapshots |
| Backstore type | `fileio` on a file, directory with `chattr +C` (no copy-on-write) | The VG has no space left for a dedicated LV; without `+C`, an image file fragments on btrfs |
| Write cache | `write_back=false` | Synchronous writes: slower, but no loss on a power cut |
| Access | portal limited to 192.168.1.106:3260, ACL by initiator IQN, CHAP | No firewall on the NAS |
| Persistence | all state in `/persistent/unas-iscsi/`, systemd units reinstallable by a script | The root is an overlay, to be treated as erased on each firmware update |

Points to verify during execution:
- `/persistent` does survive a firmware update (likely, not proven). The `/persistent/dpkg` directory suggests that UniFi OS keeps packages there to reinstall them.
- Drive tolerates a sibling subvolume of `@unifi` and a mounted `/mnt/iscsi`. Risk: a pool operation in Drive (format, RAID change) destroys `@iscsi` without warning.

## 4. Prerequisites

1. Verified backup of the important data of the NAS (477 GB used).
2. Working SSH access by key (`~/.ssh/unas`).
3. A time slot in which a NAS reboot is acceptable.
4. Known initiator IQN (on Proxmox: `cat /etc/iscsi/initiatorname.iscsi`).

## 5. Phases

Each phase has a success criterion and a rollback. Do not move to the next one if the criterion fails.

### Phase 1: module load test (not persistent)

Goal: prove that the modules load on the real kernel. This is the riskiest phase.

```bash
# On the Mac: strip the modules (in the build container)
strip --strip-debug out/*.ko

# Copy to a temporary directory on the NAS
scp -i ~/.ssh/unas out/*.ko root@192.168.1.106:/root/iscsi-test/

# On the NAS, in this order
insmod /root/iscsi-test/target_core_mod.ko
insmod /root/iscsi-test/target_core_file.ko
insmod /root/iscsi-test/iscsi_target_mod.ko
dmesg | tail -30
ls /sys/kernel/config/target
```

- Success: no error and no kernel trace in `dmesg`, `/sys/kernel/config/target/` contains `core` and `iscsi`.
- Rollback: `rmmod iscsi_target_mod target_core_file target_core_mod`, or a reboot. Nothing is persistent at this stage.
- On a kernel crash: physical reboot, the NAS returns to its original state.

`target_core_iblock.ko` is not loaded: it is not needed for file-backed LUNs.

### Phase 2: installing targetcli-fb

```bash
apt-get update
apt-get install -s --no-install-recommends targetcli-fb   # simulation, to review first
apt-get install --no-install-recommends targetcli-fb
targetcli ls
```

- Before installing: review the simulation. Stop if apt wants to remove or upgrade a Ubiquiti package (`unifi-*`, `ustd`, `ubnt-*`).
- Success: `targetcli ls` shows the `backstores` / `iscsi` tree.
- Rollback: `apt-get purge targetcli-fb python3-rtslib-fb python3-configshell-fb`.
- Keep the downloaded `.deb` files in `/persistent/unas-iscsi/debs/` for an offline reinstall.

### Phase 3: LUN storage

```bash
mkdir -p /mnt/btrfs-top /mnt/iscsi
mount -o subvolid=5 /dev/mapper/vg940e40de-lv5d30813a /mnt/btrfs-top
btrfs subvolume create /mnt/btrfs-top/@iscsi
umount /mnt/btrfs-top
mount -o subvol=/@iscsi,noatime /dev/mapper/vg940e40de-lv5d30813a /mnt/iscsi
chattr +C /mnt/iscsi
lsattr -d /mnt/iscsi
```

- Success: `lsattr` shows the `C` attribute, `btrfs subvolume list` shows `@iscsi`.
- Rollback: `umount /mnt/iscsi`, then `btrfs subvolume delete` of the subvolume (data deletion: explicit approval required).

### Phase 4: target, LUN and access

Example for a 100 GB LUN intended for Proxmox. Replace `<INITIATOR_IQN>`.

```bash
T=iqn.2026-12.lan.unas:pve
targetcli /backstores/fileio create name=pve-lun0 file_or_dev=/mnt/iscsi/pve-lun0.img size=100G sparse=true write_back=false
targetcli /iscsi create $T
targetcli /iscsi/$T/tpg1/luns create /backstores/fileio/pve-lun0
targetcli /iscsi/$T/tpg1/portals delete 0.0.0.0 3260
targetcli /iscsi/$T/tpg1/portals create 192.168.1.106 3260
targetcli /iscsi/$T/tpg1/acls create <INITIATOR_IQN>
targetcli saveconfig
```

- `sparse=true`: allocation on demand (thin). To reserve the space: `sparse=false`.
- CHAP: to be set by you on the ACL (`set auth userid=... password=...`); the secret must not go through the conversation.
- If deleting the `0.0.0.0` portal fails, it was not created by default: move on to the next line.
- Success: `ss -ltn | grep 3260` shows listening on 192.168.1.106 only.
- Rollback: `targetcli clearconfig confirm=True`, then delete the image file.

### Phase 5: test from an initiator

On Proxmox or a Linux machine:

```bash
iscsiadm -m discovery -t sendtargets -p 192.168.1.106
iscsiadm -m node -T iqn.2026-12.lan.unas:pve -p 192.168.1.106 --login
lsblk
```

Tests to pass: write then read back with a checksum, throughput (`fio`), NAS reboot with an initiator connected, 30-second network outage.

### Phase 6: persistence across reboots

Three systemd units, ordered:

1. `unas-iscsi-modules.service`: runs `/persistent/unas-iscsi/load-modules.sh`. The script refuses to load if `uname -r` differs from `5.10.216-alpine-unas` or if a `.ko` file is missing.
   Required order, observed on 2026-12-24: `target_core_mod`, `target_core_file`, then `echo /etc/rtslib-fb-target > /sys/kernel/config/target/dbroot`, and only then `iscsi_target_mod`. If `iscsi_target_mod` is loaded first, the kernel refuses to change `dbroot` (`db_root: cannot be changed: target drivers registered`) and persistent reservations (APTPL) are not saved.
2. `mnt-iscsi.mount`: mounts `@iscsi` on `/mnt/iscsi`.
3. `rtslib-fb-targetctl.service` (shipped by the package) with a drop-in `Requires=` and `After=` on the first two: restores `/etc/rtslib-fb-target/saveconfig.json`.

Copy of `saveconfig.json` to `/persistent/unas-iscsi/` on each `saveconfig`.

- Success: after a reboot, the target answers without intervention and Drive, SMB and NFS work as before.
- Rollback: `systemctl disable` of the units, removal of the unit files.

### Phase 7: procedure after a firmware update

Note, after the work: not executed. No `reinstall.sh` was written and the `.deb` files are not kept on the NAS; the README section "After a firmware update" gives the current procedure, with `install.sh`.

1. `uname -r` on the NAS.
2. Kernel unchanged: run `/persistent/unas-iscsi/reinstall.sh` (reinstalls the `.deb` files and the units, restores the configuration).
3. Kernel changed: the modules refuse to load (intended). Copy `kheaders.tar.xz` and `config.gz` again, adapt `KVER` in `build.sh`, rebuild, redo phase 1.
4. If Ubiquiti one day enables `CONFIG_TARGET_CORE` in its kernel: drop our modules.

Disable automatic firmware updates as long as iSCSI is in service.

## 6. Full rollback

Note, after the work: never executed. `nas/uninstall.sh` now does this rollback, with checks first; it is tested in a container and has not been run on the UNAS. Since this plan was written, `mnt-iscsi.mount` is no longer enabled (it is pulled in by `rtslib-fb-targetctl.service`), and four units were added: `unas-iscsid.service`, `unas-iscsi-nginx.service`, `unas-iscsi-backup.path` and `unas-iscsi-backup.service`. A rollback must also disable these and move the two `shared-runnable-iscsi-*.conf` files out of `/data/unifi-core/config/http/` before nginx is reloaded. The README lists everything the installation changes.

```bash
systemctl disable --now rtslib-fb-targetctl.service unas-iscsi-modules.service mnt-iscsi.mount
targetcli clearconfig confirm=True
apt-get purge targetcli-fb python3-rtslib-fb python3-configshell-fb
```

Then removal of the units, of `/persistent/unas-iscsi/` and of the `@iscsi` subvolume (explicit approval required for these deletions), and a reboot.

## 7. Risks

| Risk | Severity | Mitigation |
|---|---|---|
| Kernel crash on load or under load (internal structure mismatch) | High | Non-persistent phase 1, prior backup, load tests in phase 5 |
| Firmware update that changes the kernel | Medium | `uname -r` guard in the load script, phase 7 procedure |
| Pool operation in Drive that destroys `@iscsi` | High | Do not change the pool from Drive without backing up the LUNs first |
| Space: a thin LUN can fill the btrfs and block Drive | Medium | Sum of the LUNs below the free space, or thick LUNs |
| Ubiquiti warranty voided (SSH banner) | Accepted | None |
| Throughput limited by the CPU and `write_back=false` | Low | Measure in phase 5 |

## 8. Coexistence with NFS

- NFS stays fully managed by Drive (`/etc/exports.d/shared-*.exports`). This plan does not touch it.
- iSCSI and NFS share the same btrfs and the same network link, not the same files.
- Typical use with Proxmox: iSCSI LUNs for VM disks (LVM over iSCSI), Drive NFS share for `vzdump` backups.
- Limit: the NFS backups and the LUNs are on the same pair of RAID1 disks. A backup of a VM whose disk is on a LUN of the same NAS does not protect against the loss of the NAS.

## 9. Small management interface (option)

Note, after the work: not built this way. The interface is Drive's own iSCSI screens, served by `unas-iscsid` behind the nginx and the session of UniFi OS (see the journal). No separate page, port or account exists.

Feasible, next to Drive.

| Topic | Proposal |
|---|---|
| Technology | Python 3.13 (already present) with the `rtslib-fb` library installed by `targetcli-fb`: native API, no shell call |
| Form | one systemd service, a single web page, dedicated port (for example 8445) |
| Functions | list, create, grow, delete a LUN; create a target; manage initiator ACLs; see active sessions; see the free space of the btrfs |
| NFS | read-only display of the Drive exports; creating shares stays in Drive, which regenerates its files |
| Safeguards | refuse to create a LUN beyond the free space; named confirmation before deletion; `saveconfig` and copy to `/persistent` after each change |
| Security | the service runs as root (configfs requires it): listening on a single IP, TLS, token authentication, strict validation of names and sizes, operation log without secrets |
| Location | `/persistent/unas-iscsi/ui/`, reinstalled by `reinstall.sh` |

Limit: this interface is independent of Drive. It integrates neither with its menu nor with its accounts.

Recommended order: validate phases 1 to 5 on the command line before writing the interface, because it depends on the modules loading successfully.
