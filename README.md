# unas-pro-iscsi

iSCSI on a Ubiquiti UNAS Pro, driven from the iSCSI screens of UniFi Drive.

Tested on a single device, with the versions listed under [Compatibility](#compatibility).

## Warning

This project is not supported by Ubiquiti. It loads out-of-tree kernel modules on a NAS that holds data, and it adds a root service. Ubiquiti's SSH banner states that this kind of modification voids the warranty. Back up your data before any attempt.

## Purpose

UniFi Drive ships iSCSI screens, but its server refuses them on a btrfs pool and the UNAS Pro kernel has no iSCSI target. This repository provides the three missing pieces, without modifying any Ubiquiti file:

1. the LIO kernel modules (`target_core_mod`, `target_core_file`, `iscsi_target_mod`), built for the exact kernel of the NAS;
2. loading these modules and restoring the targets at boot, after the Drive volume is mounted;
3. a service, `unas-iscsid`, that answers the iSCSI calls of the Drive screens by driving LIO.

![The iSCSI screen of UniFi Drive, listing two LUNs served by LIO](docs/images/drive-iscsi-luns.png)

*The iSCSI screen of Drive 4.7.13 on the test NAS: two LUNs, served by LIO.*

## How it works

- The LUNs are image files in `/mnt/iscsi`, a btrfs subvolume `@iscsi` of the pool, next to the subvolume Drive uses, with copy-on-write off.
- Ubiquiti's storage daemon (`usd`) only mounts the Drive volume if the pool device is mounted nowhere. The `@iscsi` mount is therefore ordered after `usd`, refuses to start without the Drive volume, and is only pulled in by the target restore (`rtslib-fb-targetctl.service`).
- An nginx rule changes one value in the answer of Drive's own server, which makes the Drive interface show its iSCSI screens. A second rule routes the iSCSI calls of these screens to `unas-iscsid`, which listens on the loopback only.
- A third rule loads an extension script in the Drive interface, for what the Drive screens lack: today, CHAP on a Host Group, snapshots of a LUN (see [Drive interface extension](#drive-interface-extension)) and a page for the optional S3 server (see [S3 page in Drive](#s3-page-in-drive)).
- `nginx.service` empties its rules directory (`/data/unifi-core/config/http/`) each time it starts. `unas-iscsi-nginx.service` puts the three rules back once the Drive rules have been written again, and removes them if `nginx -t` refuses them.

## Contents

| Path | Role |
|---|---|
| `build.sh` | builds the LIO modules in a Debian 13 arm64 container |
| `deploy.sh` | copies everything the NAS needs to `/persistent/unas-iscsi/` over SSH |
| `nas/settings.env.example` | settings of one NAS, to copy to `nas/settings.env` |
| `nas/create-lun-storage.sh` | creates the `@iscsi` subvolume, once |
| `nas/install.sh` | installs and starts the systemd units on the NAS |
| `nas/uninstall.sh` | removes the integration from the NAS |
| `nas/s3-install.sh` | installs and starts the optional S3 server |
| `nas/s3-uninstall.sh` | removes the optional S3 server |
| `nas/load-modules.sh` | loads the modules when the NAS boots |
| `nas/nginx-apply.sh` | puts the nginx rules back after each nginx start |
| `nas/units/` | systemd units; two are templates filled in by `install.sh`, one by `s3-install.sh` |
| `nas/nginx/` | nginx rules: display of the iSCSI screens, routing to `unas-iscsid`, loading of the extension script; one more, not applied by the installation, for the volume API |
| `nas/ui/lio_apply.py` | applies one change to LIO with `rtslib-fb`, then saves the configuration |
| `server/` | `unas-iscsid`, in Go |
| `server/ext/drive.js` | extension script of the Drive interface, built into `unas-iscsid` |
| `server/ext/s3.js` | script of the S3 page of the Drive interface, built into `unas-iscsid` |
| `csi/` | `unas-csi-driver-iscsi`, the Kubernetes CSI driver that uses the volume API, in Go |
| `charts/unas-csi-driver-iscsi/` | Helm chart of the CSI driver, with its own README |
| `tests/` | tests of the shell scripts, run in containers |
| `k8s/test-iscsi.yaml` | test of a static iSCSI volume from Kubernetes |
| `tools/` | helpers to inspect Go binaries |
| `docs/` | plan and journal of the first installation; screenshots in `docs/images/` |

The files copied from the NAS (`from-unas/`), the build outputs (`out/`) and `nas/settings.env` are not versioned.

## Compatibility

Everything below was observed on one UNAS Pro with one btrfs pool.

### Versions

| UniFi OS | UniFi Drive | Kernel | State |
|---|---|---|---|
| 6.0.20 | 4.6.4 | `5.10.216-alpine-unas` | Installed and used: Host Groups and LUNs created, edited and deleted from the Drive screens; several reboots |
| 6.0.20 | 4.7.13 | `5.10.216-alpine-unas` | Reached by updating Drive in place: iSCSI screens displayed, existing LUN served, a LUN and a Host Group created then deleted from the screens; no reboot yet |

### Updates applied with the integration installed

| Update | Date | Change needed | Checked after the update |
|---|---|---|---|
| UniFi Drive 4.6.4 to 4.7.13 | 2026-12-24 | none | Drive volume mounted; Drive, SMB and NFS active; no failed unit; both nginx rules still loaded; targets, LUN and saved configuration unchanged; 100 MiB written on a LUN before the update read back identical after it; an unknown initiator still refused; Drive's own iSCSI setup still skipped at its start; the iSCSI menu, the Host Group and the LUN displayed by the 4.7.13 screens; a LUN and a Host Group created then deleted from those screens. Not checked yet: a change to an existing Host Group from the 4.7.13 screens, a reboot. |

### What an update can break

| Kind of update | What the integration depends on | If it changes |
|---|---|---|
| UniFi Drive | the exact text of the answer the flag rule rewrites | the iSCSI menu disappears; the targets keep serving |
| UniFi Drive | the calls of the iSCSI screens (`/api/v2/iscsi/luns`, `/api/v2/iscsi/host-groups`) | the screens show errors; the targets keep serving |
| UniFi Drive | Drive's start script skipping its own iSCSI setup, because `modinfo target_core_mod` fails | Drive could change the LIO settings; not seen so far |
| UniFi OS (firmware) | the kernel release, and `/etc` | see [After a firmware update](#after-a-firmware-update); never tried |

## Requirements

- A UNAS Pro with a btrfs storage pool, and SSH enabled in UniFi OS (Control Plane > Console) with a key installed for `root`.
- A workstation with Docker able to run `linux/arm64` containers, plus `bash`, `ssh` and `tar`. The build is native on Apple silicon; on x86 it runs emulated and is slow.
- Internet access from the NAS to the Debian mirrors, for one package.
- The kernel `5.10.216-alpine-unas`. `build.sh` is written for it (`KVER` and `LOCALVER` at its top). Another kernel has not been tried.

## Installation

Each step says where it runs. Steps 1 to 5 only read the NAS. Step 6 copies files to it and starts nothing. Steps 7 to 9 install and start.

Status of this procedure: the scripts are tested in containers (see [Tests](#tests)), and `deploy.sh` was run from macOS against a container standing in for the NAS. The modules built by step 3 are byte-identical to the ones running on the test NAS. `deploy.sh` and `install.sh` were then run on the test NAS, over the installation made by hand before these scripts existed: Drive, SMB, NFS and iSCSI kept working, and the targets were not interrupted. Not done: `create-lun-storage.sh` on a NAS, and the procedure as a whole on a factory-fresh NAS.

**1. Workstation: get the code and name the NAS**

```bash
git clone https://github.com/tommy31/unas-pro-iscsi.git && cd unas-pro-iscsi
```

```bash
export NAS=root@192.168.1.106
```

Replace the address with the one of your NAS. Every later command uses `$NAS`. If your key is not the default one, give it to `ssh` in `~/.ssh/config`.

**2. Workstation: copy the kernel headers and configuration from the NAS**

```bash
mkdir -p from-unas
ssh "$NAS" 'cat /sys/kernel/kheaders.tar.xz' > from-unas/kheaders.tar.xz
ssh "$NAS" 'cat /proc/config.gz' > from-unas/config.gz
```

Check the kernel release. It must be `5.10.216-alpine-unas`:

```bash
ssh "$NAS" 'uname -r'
```

**3. Workstation: build the kernel modules**

```bash
docker run --rm --platform linux/arm64 -v "$PWD/from-unas:/in:ro" -v "$PWD/out:/out" -v unas-iscsi-work:/work -v "$PWD/build.sh:/build.sh:ro" debian:trixie bash /build.sh
```

It downloads the `linux-5.10.216` sources from `cdn.kernel.org` into the Docker volume `unas-iscsi-work`, and writes the three modules and their `SHA256SUMS` to `out/modules/5.10.216-alpine-unas/`. The `vermagic` lines it prints must show the kernel release of step 2.

**4. Workstation: build the service**

```bash
mkdir -p out/ui && docker run --rm -v "$PWD/server:/src:ro" -v "$PWD/out/ui:/out" golang:1 sh -c 'cp -r /src /tmp/s && cd /tmp/s && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o /out/unas-iscsid .'
```

**5. Workstation: write the settings**

List the storage pools of the NAS:

```bash
ssh "$NAS" "findmnt -rn -t btrfs -o TARGET | grep '^/volume/'"
```

The answer looks like `/volume/bb5f4058-8cae-48e0-86f1-ca6da9550d2e`. The last part is the pool identifier.

```bash
cp nas/settings.env.example nas/settings.env
```

Edit `nas/settings.env` and set `POOL_UUID` to the pool identifier.

**6. Workstation: copy the files to the NAS**

```bash
./deploy.sh "$NAS"
```

It creates `/persistent/unas-iscsi/` on the NAS and copies the scripts, units, nginx rules, settings, modules and service binary there. It installs and starts nothing. It can be run again at any time, also while the service runs.

**7. NAS: install the LIO command-line package**

```bash
ssh "$NAS" 'apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends targetcli-fb'
```

It installs `targetcli-fb` and five Python dependencies from Debian. Never run `apt upgrade` on the NAS: it would replace packages that Ubiquiti provides.

**8. NAS: create the LUN storage, once**

```bash
ssh "$NAS" 'bash /persistent/unas-iscsi/create-lun-storage.sh'
```

It creates the subvolume `@iscsi` in the pool and turns copy-on-write off on it. It does not touch the subvolume Drive uses.

**9. NAS: install and start**

```bash
ssh "$NAS" 'bash /persistent/unas-iscsi/install.sh'
```

It checks its preconditions before changing anything, writes the units to `/etc/systemd/system/`, enables them, loads the modules, mounts `/mnt/iscsi`, starts `unas-iscsid` and puts the nginx rules in place.

**10. Check**

```bash
ssh "$NAS" 'systemctl is-active usd unifi-drive unas-iscsi-modules rtslib-fb-targetctl unas-iscsid unas-iscsi-nginx; findmnt -rn -t btrfs -o TARGET'
```

Expected: six times `active`, then `/volume/<pool identifier>` and `/mnt/iscsi`. If the `/volume/` line is missing, Drive has lost its storage: see [Recovery](#recovery).

Reload UniFi Drive in the browser with a forced refresh. An iSCSI entry appears in its menu. Create a Host Group with at least one initiator IQN, then a LUN attached to it. Port 3260 only opens once the first Host Group exists.

**11. Reboot once**

Reboot the NAS and run the check of step 10 again, Drive volume first. After a boot, the iSCSI menu of Drive can take about a minute and a half to come back.

### Recovery

If the Drive volume is not mounted after a reboot, keep the iSCSI stack from starting and reboot:

```bash
ssh "$NAS" 'systemctl disable rtslib-fb-targetctl.service unas-iscsid.service unas-iscsi-nginx.service && reboot'
```

Nothing then mounts the pool a second time, and the screens can no longer change a configuration that was not restored. The LUN images and the saved target configuration stay on disk. This form of the command comes from the recovery done once during the first installation (see the journal); it has not been run again as written.

Do not stop `rtslib-fb-targetctl.service` on a NAS in service: stopping it removes every target from the kernel and cuts the connected hosts.

### Uninstall

Disconnect every iSCSI host first. If the [S3 server](#s3-server-optional) is installed, remove it first with `s3-uninstall.sh`: `uninstall.sh` stops otherwise, because it deletes the directory the S3 server needs. Then choose what happens to the LUN images:

```bash
ssh "$NAS" 'bash /persistent/unas-iscsi/uninstall.sh --keep-luns'
```

```bash
ssh "$NAS" 'bash /persistent/unas-iscsi/uninstall.sh --delete-luns'
```

`--keep-luns` leaves the subvolume `@iscsi` and its image files in the pool. `--delete-luns` deletes the subvolume: every LUN image is lost, with no way back.

In both cases the script first checks that no host is connected and that removing the packages removes nothing else, and changes nothing if a check fails. It then removes, in this order: the nginx rules (the iSCSI menu of Drive disappears at the next page load), the API service, the targets, the mount of `/mnt/iscsi`, the kernel modules, the units, the six packages, `/etc/rtslib-fb-target/` and `/persistent/unas-iscsi/`, itself included. It can be run again after a failure. No reboot is needed, unless a module refuses to unload: the script then says so.

It does not touch Drive, SMB, NFS, the SSH access to the NAS or the apt index.

On a NAS where the files were never copied with `deploy.sh`, the script can be sent over SSH instead. This form only supports `--keep-luns`, because deleting the LUNs needs `settings.env` on the NAS:

```bash
ssh "$NAS" 'bash -s -- --keep-luns' < nas/uninstall.sh
```

The script is tested in a container against a real btrfs pool and fake system commands. It has never been run on a NAS.

### After a firmware update

Not tested. What is expected: `/etc` and the installed packages are reset, `/persistent` is kept.

1. Run step 2's `uname -r`. If the kernel release changed, adapt `build.sh`, then redo steps 2, 3 and 6. The old modules refuse to load on another kernel, and iSCSI simply does not start.
2. Redo step 7 and step 9. `install.sh` brings back the saved target configuration from `/persistent/unas-iscsi/saveconfig.json`.

### What the installation changes on the NAS

| Where | What |
|---|---|
| `/persistent/unas-iscsi/` | scripts, units, nginx rules, settings, modules, `ui/unas-iscsid`, `ui/lio_apply.py`; later a copy of the target configuration and `ui/exchanges.jsonl`, the record of every change asked from the screens |
| storage pool | one more btrfs subvolume, `@iscsi`, which holds the LUN images |
| `/etc/systemd/system/` | six units (`unas-iscsi-*`, `unas-iscsid.service`, `mnt-iscsi.mount`), one drop-in for `rtslib-fb-targetctl.service`, and the links that enable five units |
| `/mnt/iscsi` | mount point of `@iscsi` |
| `/etc/rtslib-fb-target/` | mode `700` instead of `600`, and the target configuration `saveconfig.json` |
| `/data/unifi-core/config/http/` | three files `shared-runnable-iscsi-*.conf`, written again after each nginx start |
| packages | `targetcli-fb`, `python3-rtslib-fb`, `python3-configshell-fb`, `python3-pyparsing`, `python3-pyudev`, `python3-six`, and the apt index |

No file provided by Ubiquiti is modified.

## S3 server (optional)

Serves one UniFi Drive shared drive over S3 and HTTPS, for example as a backup target for a Kubernetes cluster. It uses the `rclone` binary Ubiquiti ships on the NAS (`/usr/sbin/rclone`, package `unifi-rclone`, version 1.74.4-DEV on the test NAS) through its `serve s3` command. Nothing is downloaded: the installation adds one systemd unit, one certificate and one file of key pairs. The iSCSI installation does not need it and ignores its settings. It is installed on its own, from the files `deploy.sh` copies.

Status: the two scripts are tested in containers, and the unit runs in a container under the same systemd version as the NAS (257) with rclone 1.74.4 (see [Tests](#tests)). It was installed once, on the test NAS, on 2026-12-24: what was checked there and what was not is at the end of [Limits](#limits-of-the-s3-server).

### How the S3 server works

- The buckets are the folders of the folder `buckets`, at the root of the shared drive. `s3-install.sh` creates this folder; nothing else of the shared drive is served. Each object is a plain file below its bucket, which Drive and SMB show in the folder `buckets`, with the group and permissions of their own files. A file written there by Drive or over SMB becomes an object within about five seconds.
- The server runs as `unifi-drive`, the user Drive runs as, and creates files `0660` and folders `0770`, as SMB does. It can write to the folder `buckets` of the shared drive of `S3_SHARE` and nowhere else.
- It mounts nothing. Its unit is ordered after `usd` and `unifi-drive`, and refuses to start when the Drive volume is not mounted or when the folder `buckets` no longer exists.
- HTTPS only, TLS 1.2 or later, on its own port, on every network interface. `s3-install.sh` creates one self-signed certificate for the addresses and names of `S3_HOSTS`. The clients are given this certificate and trust nothing else.
- A client signs its requests with a key pair (AWS signature version 4). The key pairs are in a root-only file that systemd reads; they never appear on a command line. They are in the environment of the server process, which root and the processes of Drive can read. Without any key pair rclone would serve everyone: the unit refuses to start instead.

### Install the S3 server

**1. Drive: create the shared drive**

Create a shared drive that will hold the buckets, for example `s3`. Its name must only use letters, digits, dots, dashes and underscores. A shared drive that already holds files can be used: only its folder `buckets` is served.

**2. Workstation: settings, then copy**

In `nas/settings.env`, set `S3_SHARE` to the name of the shared drive and `S3_HOSTS` to the addresses and names the clients will use, for example `S3_HOSTS=192.168.1.106,unas.lan`. `S3_PORT` is `9000` in the example file. Then copy the files again:

```bash
./deploy.sh "$NAS"
```

**3. NAS: install and start**

```bash
ssh "$NAS" 'bash /persistent/unas-iscsi/s3-install.sh'
```

It checks its preconditions before changing anything: the settings, rclone, the Drive volume, the shared drive, the port. On the first run it creates the folder `buckets` at the root of the shared drive, as the user of Drive, then the certificate and one random key pair in `/persistent/unas-iscsi/s3/`. It then writes `unas-s3.service`, enables it, restarts it, and waits until the server answers. It prints where the key pair is, never the key pair.

**4. Workstation: get the certificate and a key pair**

```bash
ssh "$NAS" 'cat /persistent/unas-iscsi/s3/tls.crt' > unas-s3.crt
ssh "$NAS" 'cat /persistent/unas-iscsi/s3/auth.env'
```

The second command prints one line, `RCLONE_AUTH_KEY='"<access key id>,<secret access key>"'`.

### Example with the AWS CLI

```bash
export AWS_ACCESS_KEY_ID='<access key id>' AWS_SECRET_ACCESS_KEY='<secret access key>'
export AWS_CA_BUNDLE="$PWD/unas-s3.crt" AWS_DEFAULT_REGION=us-east-1
export AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
aws --endpoint-url https://192.168.1.106:9000 s3 mb s3://backups
aws --endpoint-url https://192.168.1.106:9000 s3 cp README.md s3://backups/README.md
aws --endpoint-url https://192.168.1.106:9000 s3 ls s3://backups
```

The folder `backups` now exists in the shared drive, with `README.md` in it. The address must be one of `S3_HOSTS`. The region can be any value. The test of the server runs these commands with the AWS CLI 2.23.6.

The two `CHECKSUM` variables are needed with the AWS CLI 2.23 or later: by default it adds a checksum trailer to every upload, which rclone refuses with `MissingContentLength`. Other recent AWS SDKs have the same two settings. The bucket goes in the path of the address, not in the host name (path-style addressing).

### More key pairs

Every key pair has full access to every bucket. To give each client its own, edit `/persistent/unas-iscsi/s3/auth.env` on the NAS and add pairs to its single line:

```
RCLONE_AUTH_KEY='"<id 1>,<secret 1>","<id 2>,<secret 2>"'
```

An id is 3 letters or digits or more, a secret 16 or more. Keep both kinds of quotes: rclone needs the double quotes, and systemd would remove them without the single quotes. Then run `s3-install.sh` again: it checks the file and restarts the server. Removing a pair the same way revokes it.

### Change the names, renew the certificate

`s3-install.sh` never replaces the certificate by itself, because every client holds a copy. When `S3_HOSTS` gains a name the certificate does not cover, or when the certificate expires (after ten years), the script stops and says so. Remove `tls.crt` and `tls.key` from `/persistent/unas-iscsi/s3/`, run the script again, and give the new certificate to every client.

### After a firmware update, with the S3 server

Not tested. `/etc` is expected to be reset and `/persistent` kept: run `s3-install.sh` again. It finds the certificate and the key pairs and keeps them. If the update changed rclone and it no longer serves S3 with the options of the unit, the script says so.

### Uninstall the S3 server

```bash
ssh "$NAS" 'bash /persistent/unas-iscsi/s3-uninstall.sh'
```

It stops the server and removes its unit, its certificate, its private key and its key pairs. The objects are never touched: they stay in the shared drive. A later `s3-install.sh` creates a new certificate and a new key pair.

To stop the server and keep the certificate and the key pairs:

```bash
ssh "$NAS" 'systemctl disable --now unas-s3.service'
```

### What the S3 server changes on the NAS

| Where | What |
|---|---|
| `/persistent/unas-iscsi/s3/` | `tls.crt`, `tls.key` and `auth.env`, readable by root only |
| `/etc/systemd/system/` | `unas-s3.service` and the link that enables it |
| the shared drive of `S3_SHARE` | the folders and files the S3 clients write |
| network | one more open port, `S3_PORT` |

### Limits of the S3 server

rclone marks `serve s3` as experimental. The figures below were measured in the test container with rclone 1.74.4, not on the NAS.

- **An object sent in several parts is held in memory.** rclone keeps every part in memory, then a second copy to assemble them: a 300 MiB object sent in 8 MiB parts took 663 MiB. The unit limits the server to 2 GiB, without swap. At the same ratio an object sent in parts cannot exceed roughly 900 MiB, less when several are sent at once. Past the limit the kernel stops the server, systemd restarts it five seconds later, the uploads in progress fail, and nothing partial is left in the bucket. An object sent in one request is written as it arrives (about 60 MiB of memory for 300 MiB). Keep the objects a client sends in parts well below this size. To change the limit, edit `MemoryMax` in `nas/units/unas-s3.service`, then run `deploy.sh` and `s3-install.sh` again.
- **No versioning, no object lock, no retention, no lifecycle rule.** A client that needs immutable backups cannot get them here. rclone implements the bucket and object operations listed in its documentation of `serve s3`, and answers `Unimplemented` to the rest.
- **One level of access.** Every key pair reads, writes and deletes everything in the folder `buckets`. There is no bucket policy, no ACL, no read-only key.
- **No ETag in the listings.** The unit turns it off (`--etag-hash=`): with the default of rclone, listing a folder reads every object of it entirely the first time (300 MiB read to list one 300 MiB object). An upload still returns the MD5 of what was received. A client that relies on the ETag of a listing or of `HeadObject` gets an empty one.
- **Metadata are kept in memory only**, according to the documentation of rclone: the content type and the user metadata of an object are lost when the server restarts. The modification time is kept.
- Files placed directly in the folder `buckets`, outside any bucket, are not visible over S3. Deleting the last object of a folder removes the folder. Creating a bucket whose name is shorter than 3 characters is refused.
- rclone deletes the file of an object directly: an object deleted over S3 does not go to the recycle bin of Drive.
- The certificate is self-signed: each client must be given it.
- The server listens on every network interface, like the iSCSI portal.

Checked on the test NAS (UniFi OS 6.0.20, Drive 4.7.13, rclone 1.74.4-DEV): `s3-install.sh` on a shared drive that already held folders, the folder `buckets` created, the unit started under the systemd of the NAS with its certificate handed over by systemd (`LoadCredential`), HTTPS trusted with the certificate under both names of `S3_HOSTS`, a signed listing accepted, a wrong secret and an unsigned request refused, a bucket created from the S3 page.

Not verified on a NAS:

- the start of the unit at boot, after `usd` and Drive: the NAS was not restarted since;
- an upload, a download and a removal by an S3 client;
- how Drive reacts to files created and deleted in a shared drive by another program than itself or SMB: index, search, quotas, snapshots;
- pool operations in Drive (eject, RAID change) while the server runs: it keeps the shared drive in use;
- throughput.

## Mapping to the Drive screens

| Drive screen | LIO |
|---|---|
| Host Group | one iSCSI target, portal `0.0.0.0:3260` |
| Host Initiator IQN | one ACL of the target |
| LUN | one image file, exported by the chosen targets |
| Sync `standard` / `disabled` | write cache off / on |
| Thin / Thick | sparse file / allocated file |

Record Size and Compression are ZFS settings: they are ignored.

## Drive interface extension

Drive has no screen for CHAP, nor for snapshots of a LUN. This repository adds both, without modifying any Ubiquiti file:

1. `nas/nginx/shared-runnable-iscsi-ext.conf` makes nginx append a short loader to the main script of Drive (`swai-<version>.js`) when it serves it;
2. the loader fetches `server/ext/drive.js`, which `unas-iscsid` serves behind the UniFi OS session;
3. the script shows a panel while an iSCSI editor is open: "CHAP authentication" for a Host Group; for a LUN, the CHAP of each Host Group it is mapped to, then "Snapshots".

![The panel added beside the LUN editor of Drive: CHAP of the Host Group, snapshots with their space, and their schedule](docs/images/drive-lun-extension.png)

*The panel, beside the LUN editor of Drive: CHAP of the Host Group, snapshots, the space they take, and their schedule.*

The panel floats above the page, beside the editor that Drive opens on the right and level with its top. It depends on the address of the editor and on its place on the page, not on the markup of one Drive version. It reads the Host Groups of a LUN when the editor opens: after a change of mapping, open the editor again. When no editor is found, or on a page too narrow for both, the panel stays in the bottom right corner and may cover the end of the editor.

| Call | Role |
|---|---|
| `GET /api/v2/iscsi/ext/drive.js` | the extension script |
| `GET /api/v2/iscsi/ext/host-groups/{id}/chap` | `{"enabled", "username"}`; the secret is never sent back |
| `PATCH /api/v2/iscsi/ext/host-groups/{id}/chap` | `{"enabled", "username", "secret"}`; same role and CSRF token as every other change |
| `GET /api/v2/iscsi/ext/luns/{id}/snapshots` | `{"snapshots": [{"id", "createdAt", "sizeBytes"}]}`, oldest first |
| `POST /api/v2/iscsi/ext/luns/{id}/snapshots` | takes a snapshot, named after its UTC time (`20261224T135324Z`) |
| `DELETE /api/v2/iscsi/ext/luns/{id}/snapshots/{snapshot}` | deletes one snapshot |
| `DELETE /api/v2/iscsi/ext/luns/{id}/snapshots` | deletes every snapshot of the LUN, scheduled or not, and answers `{"deleted"}`; the LUN and its schedule stay |
| `POST /api/v2/iscsi/ext/luns/{id}/snapshots/{snapshot}/restore` | `{"name", "hostGroupIds"}`: creates a new LUN from the snapshot |
| `GET /api/v2/iscsi/ext/luns/{id}/snapshot-schedule` | `{"enabled", "frequency", "weekday", "hour", "minute", "keep", "next", "lastError"}`; without a schedule, the values the panel proposes |
| `PATCH /api/v2/iscsi/ext/luns/{id}/snapshot-schedule` | the same fields without `next` and `lastError`; `"enabled": false` removes the schedule |
| `GET /api/v2/iscsi/ext/luns/{id}/snapshot-usage` | `{"snapshotBytes", "snapshots": [{"id", "heldBytes", "ownBytes"}], "volumeBytes", "freeBytes"}`: the space the snapshots of the LUN take, and that of their volume |

The user name has 1 to 63 characters and the secret 12 to 32, without space, quote or backslash. The "Apply" button of the panel only works when there is something to apply: both credentials to require CHAP, or CHAP that is required to stop requiring it. Every host of the group logs in with the same credentials; a host added later gets them too. Hosts that are connected stay connected: they only present the credentials at their next login.

### LUN snapshots

A snapshot is a copy of the image file that shares its data with the LUN (btrfs reflink): no data is copied, so it takes no space at first and its duration does not depend on the size (242 ms measured on a 1 GB LUN). It is kept in `/mnt/iscsi/.snapshots/<LUN name>/`. Space is used later, each time the LUN or a restored copy overwrites data it shares.

- A snapshot holds what the disk held at that instant, as after a power cut. Writes that have not reached the disk yet are included: checked with a write to the image file, not from a host. A file system recovers from it; an application that keeps data in memory may need its own flush first.
- Restoring never touches the original: it creates a new LUN, with its own serial number, the same size and the same Sync setting. The file system inside keeps its identifier (UUID): do not mount the original and the restored LUN on the same host without changing it.
- A snapshot or a restore is refused when the volume has less free space than the data the copy shares. This check holds when it is made; it reserves nothing. Each kept snapshot can hold up to the size of the data its LUN has rewritten since.
- A LUN that has snapshots cannot be deleted: delete its snapshots first, one by one or with "Delete all". The panel asks to confirm each deletion in a dialog whose button only works after 5 seconds, as the removal dialogs of Drive do.
- One snapshot per LUN per second.

Under the list, the panel gives the space the snapshots of the LUN take, and a bar that sets it against the other data of the volume and its free space.

- The space taken is what deleting every snapshot of the LUN would free. Each line of the list gives the data its snapshot holds, then its own part: what deleting that snapshot alone would free. The own parts do not add up to the total: data that two snapshots share and the LUN no longer holds is freed only when both are deleted.
- btrfs frees an extent only when no file holds any part of it. A snapshot frees nothing for an extent its LUN has rewritten in part, so the figures come from the extents themselves (`BTRFS_IOC_TREE_SEARCH_V2`, which needs `CAP_SYS_ADMIN`). They match the "Exclusive" and "Set shared" columns of `btrfs filesystem du`.
- Only the files under `/mnt/iscsi` are looked at: the images and their snapshots. Data that has not reached the volume yet is not counted.
- A measure stops after 30 seconds or 1,000,000 extents; the panel then says that the space was not measured.
- The figures of the volume are those of `/mnt/iscsi`, the pool it shares with Drive: "Other data" is everything used there that is not these snapshots, the shares of Drive included.

A LUN can have a schedule: every hour at a given minute, every day at a given time, or every week on a given day and time (`weekday` 0 is Sunday), on the clock of the NAS.

- `unas-iscsid` follows the schedules itself and looks every 30 seconds for a snapshot to take. A snapshot missed while the service was stopped is taken once when it starts again, whatever the number missed.
- `keep` (1 to 100) is the number of scheduled snapshots kept: after each new one, the oldest scheduled ones beyond that number are deleted. Their identifier ends with `-auto`. A snapshot taken by hand is never deleted by a schedule.
- A scheduled snapshot that fails (not enough free space, for example) is tried once, logged in the journal of the service and shown in the panel. The next try is the next instant of the schedule.
- The schedules are kept in `/mnt/iscsi/.snapshots/.schedules.json`, by LUN identifier. The schedule of a deleted LUN is dropped. A LUN with a schedule still cannot be deleted while it has snapshots: turn the schedule off first.

### Browser cache

The first time, the browser must fetch the main script of Drive again. It keeps it in its cache and a forced refresh does not fetch it: empty the cache from the developer tools, or open a private window. `/data/unifi-core/logs/nginx-access.log` on the NAS shows whether `ext/drive.js` was requested.

The script also tries to widen the Host Group names in the LUN panel, which Drive cuts ("chap-t..."). On Drive 4.7.13 the names are still cut: this correction does not work.

## S3 page in Drive

Drive has no screen for S3. When the [S3 server](#s3-server-optional) is set up, this repository adds one, without modifying any Ubiquiti file: an "S3" entry in the navigation rail, next to iSCSI, and a page in the layout of the iSCSI screen.

| Address | Shows |
|---|---|
| `/drive/s3` | the buckets, with their number of objects, their size and their folder in Drive; "Create Bucket" |
| `/drive/s3/<bucket>/` | the folders and objects of a bucket; upload, new folder, download, delete; a card with the size of the bucket and the endpoint, bucket name and access key to copy |
| `/drive/s3/<bucket>/<folder>/` | the same, inside a folder; each part of the address is percent-encoded |

![The S3 page in Drive, at /drive/s3: the list of the buckets](docs/images/drive-s3-buckets.png)

*`/drive/s3`: the buckets, with the S3 entry in the rail on the left.*

![The view of a bucket, with its objects and the card of the values a client needs](docs/images/drive-s3-bucket.png)

*`/drive/s3/test/`: the objects of a bucket and its card. The access key is masked in this capture.*

"Connection Details", in the left column, opens a panel with the state of the server, the endpoints, the key IDs and the certificate to download. The page never shows a secret key: `unas-iscsid` does not send one.

### How the S3 page works

1. `server/ext/drive.js` loads `server/ext/s3.js`, a script of its own that `unas-iscsid` serves behind the UniFi OS session.
2. `unas-iscsid` answers the calls of the page as an S3 client of the local server: it signs each call with the first key pair of `/persistent/unas-iscsi/s3/auth.env` and trusts only `/persistent/unas-iscsi/s3/tls.crt`. rclone stays the only program that writes in the shared drive.
3. Drive has no route for `/drive/s3` and sends the browser to its dashboard when it sees such an address. Two rules of `nas/nginx/shared-runnable-iscsi-ext.conf` prevent that:
   - the loader sets a guard before Drive starts. While the address is one of the S3 page, the guard keeps the history events (`popstate`, and the `pushstate` and `replacestate` events that UniFi OS adds) from Drive. Without the guard, `s3.js` adds nothing and says so in the console of the browser;
   - a reload or a link asks nginx for `/drive/s3/...`: nginx answers with a redirect to `/drive/iscsi/luns` and carries the address in the fragment. The page takes it back once Drive is up.

The entry is a copy of the iSCSI entry of the rail, found by the names Drive gives to the parts of its rail (`NavigationRoot`, `NavigationEntry`, a child with the role `link` and the label `iSCSI`). When Drive draws its rail differently, no entry is added and Drive is left as it is.

| Call | Role |
|---|---|
| `GET /api/v2/iscsi/ext/s3.js` | the script of the page |
| `GET /api/v2/iscsi/ext/s3/status` | state of the server (`running`, `stopped`, `not_installed`, `not_configured`, `error`), shared drive, folder of the buckets, endpoints, key IDs, end of validity of the certificate |
| `GET /api/v2/iscsi/ext/s3/certificate` | the certificate of the server |
| `GET`, `POST /api/v2/iscsi/ext/s3/buckets` | list the buckets; create one, `{"name"}` |
| `DELETE /api/v2/iscsi/ext/s3/buckets/{bucket}?expect=N` | delete a bucket and its N objects |
| `GET /api/v2/iscsi/ext/s3/buckets/{bucket}/objects?prefix=&token=` | one page of a folder: its folders, up to 1000 objects, the token of the next page |
| `DELETE /api/v2/iscsi/ext/s3/buckets/{bucket}/objects?prefix=&expect=N` | delete a folder and its N objects |
| `GET /api/v2/iscsi/ext/s3/buckets/{bucket}/usage?prefix=` | number and size of the objects below a prefix |
| `GET /api/v2/iscsi/ext/s3/buckets/{bucket}/exists?key=` | whether an object exists |
| `GET`, `PUT`, `DELETE /api/v2/iscsi/ext/s3/buckets/{bucket}/object?key=` | download, upload or delete one object |

Every call needs an allowed role, reading included: listing and downloading objects is access to data. A change also needs the CSRF token of the session and is recorded, with the bucket and the object, never with a secret.

### Limits of the S3 page

- A bucket name has 3 to 63 lower-case letters, digits or dashes. A folder created in Drive with another name is listed with a grey dot: some S3 clients refuse it.
- An upload is one object of at most 1 GiB, the largest body nginx accepts. Use an S3 client for more.
- A bucket or a folder is deleted from the page only when it holds at most 1000 objects, after its name is typed. `expect` is the number of objects the user was shown: the service refuses when it has changed.
- A size is measured for at most 5 seconds and 50 000 objects; above that the page says "More than".
- A folder exists only while it holds an object: "New Folder" creates nothing until an object is uploaded into it.
- A download is always sent as a file to save, so that an object can never run as a page of the NAS.
- The guard of the history events and the redirect were checked against a stand-in for Drive built from its 4.7.13 scripts, and the redirect on the NAS with `curl`. In a real Drive 4.7.13 session on the test NAS, the entry, the page, the creation of a bucket and its view were used from the entry of the rail. Not checked there: a link to `/drive/s3/...` opened before the UniFi OS login, the back and forward buttons, Safari.

## Volume API for Kubernetes (optional, off by default)

`unas-iscsid` can also serve an API that creates and deletes volumes without a UniFi OS session, for a Kubernetes CSI driver. It is off unless the service is started with `-csi-listen`, and `install.sh` never turns it on. The driver is in `csi/` and its Helm chart in `charts/unas-csi-driver-iscsi/`: the [README of the chart](charts/unas-csi-driver-iscsi/README.md) covers the Kubernetes side.

A volume is an image file in the LUN directory, its LIO storage object, and a target of its own that exports it as LUN 0. The API shares the lock of the Drive API, so the two never change LIO at the same time. A volume appears in the Drive screens like any LUN, with a Host Group of its name.

| Call | Effect |
|---|---|
| `GET /csi/v1/volumes/{name}` | size, target IQN, LUN number, allowed hosts, connected hosts |
| `PUT /csi/v1/volumes/{name}` | create the volume, `{"sizeBytes", "thick", "writeCache"}`. The same call again completes a volume that a failure left half-made; another size is refused |
| `DELETE /csi/v1/volumes/{name}` | delete the target, the storage object and the image. Refused while a host is connected, and while the volume has snapshots |
| `PUT`, `DELETE /csi/v1/volumes/{name}/initiators/{iqn}` | allow one more host on the volume, or stop allowing it, which closes its session |

### What protects the volume API

- Every call carries `Authorization: Bearer <token>`. The token is read from a file that must be readable by its owner only, and holds 32 to 512 characters.
- The API only reaches objects named `pvc-` followed by 1 to 59 lower-case letters, digits or dashes. It cannot read, change or delete what was created in Drive.
- It listens on a loopback address only, on a listener that serves nothing else. nginx publishes it under `/unas-iscsi/csi/v1/`, with `nas/nginx/shared-runnable-iscsi-csi.conf`.
- Every change is recorded like the changes made from Drive.

**Warning.** Whoever holds the token creates and deletes volumes from the network, without a UniFi OS account. The targets of the volumes have no CHAP: a host of the network that takes the IQN of an allowed node can attach the volume. LIO accepts several hosts on one volume: keeping a volume on one node at a time is the job of the driver.

### Enable the volume API by hand

This is how it was enabled on the test NAS. Run as root on the NAS.

**1. The token**

```bash
umask 077 && openssl rand -hex 32 > /persistent/unas-iscsi/csi-token
```

**2. The two options of the service**

Create `/etc/systemd/system/unas-iscsid.service.d/10-csi.conf`. It repeats the command of `unas-iscsid.service`, with the pool identifier of the NAS, and adds the last two lines:

```ini
[Service]
ExecStart=
ExecStart=/persistent/unas-iscsi/ui/unas-iscsid \
    -listen 127.0.0.1:16090 \
    -record /persistent/unas-iscsi/ui/exchanges.jsonl \
    -pool-id <pool-uuid> \
    -write-roles owner \
    -lun-dir /mnt/iscsi \
    -helper /persistent/unas-iscsi/ui/lio_apply.py \
    -csi-listen 127.0.0.1:16091 \
    -csi-token-file /persistent/unas-iscsi/csi-token
```

```bash
systemctl daemon-reload && systemctl restart unas-iscsid
```

**3. The nginx rule**

```bash
install -m 0644 /persistent/unas-iscsi/nginx/shared-runnable-iscsi-csi.conf /data/unifi-core/config/http/ && nginx -t && nginx -s reload
```

A call without the token must then be refused:

```bash
curl -sk -o /dev/null -w '%{http_code}\n' https://127.0.0.1/unas-iscsi/csi/v1/volumes/pvc-check
```

```
401
```

What this activation does not do:

- `nginx.service` empties its rules directory each time it starts, and `nginx-apply.sh` does not put this rule back: after a restart of nginx or of the NAS, do step 3 again.
- `/etc` is expected to be reset by a firmware update: do step 2 again.
- `uninstall.sh` removes the rule and the token, not the file of step 2. Remove that file before a new installation: with it and without the token, the service does not start.

To close the API: remove the rule from `/data/unifi-core/config/http/` and reload nginx, then move the file of step 2 away and run `systemctl daemon-reload && systemctl restart unas-iscsid`.

### What was tested with Kubernetes

On the test NAS, with the driver of `csi/` installed by its chart on a Talos Kubernetes cluster (2026-12-24): a volume created from a PersistentVolumeClaim, attached and mounted on a node, then on another one, the allowed host following the node; a call without token refused. Not tested: the deletion of a volume by the driver, a restart of the NAS or of a node while a volume is attached.

## Parameters

### `nas/settings.env`

| Setting | Role |
|---|---|
| `POOL_UUID` | identifier of the storage pool that holds the LUN images: the name of its directory under `/volume`, which is also its btrfs identifier |
| `S3_SHARE` | S3 server only: name of the Drive shared drive whose folder `buckets` holds the buckets; letters, digits, dots, dashes and underscores |
| `S3_PORT` | S3 server only: TCP port of the server, 1024 to 65535; `9000` in the example file |
| `S3_HOSTS` | S3 server only: IPv4 addresses and DNS names in lower case the clients use to reach the server, separated by commas; the certificate is made for them |

The file is read as text and never executed. A value that is not an identifier stops both NAS scripts. The three S3 settings are only read by `s3-install.sh`, which stops on a value that does not have the expected form.

### `deploy.sh`

```bash
./deploy.sh "$NAS" -i ~/.ssh/unas
```

The first argument is the SSH destination. Any further argument is passed to `ssh`, here a key file.

### `unas-iscsid`

| Option | Default | Role |
|---|---|---|
| `-listen` | `127.0.0.1:16090` | listening address, loopback only |
| `-record` | none | file where every change call is recorded |
| `-configfs` | `/sys/kernel/config/target` | LIO root read for the lists |
| `-pool-id` | none | identifier of the storage pool shown by Drive |
| `-write-roles` | none | UniFi roles allowed to make changes; empty: read-only |
| `-lun-dir` | `/mnt/iscsi` | directory of the image files |
| `-helper` | `/persistent/unas-iscsi/ui/lio_apply.py` | script that applies the changes |
| `-s3-settings` | `/persistent/unas-iscsi/settings.env` | settings file that names the shared drive, the port and the hosts of the S3 server, for the S3 page |
| `-csi-listen` | none | loopback address of the volume API for Kubernetes; empty: the API is off |
| `-csi-token-file` | none | private file that holds the token of the CSI driver |
| `-csi-iqn-base` | `iqn.2026-12.lan.unas` | IQN prefix of the targets of the Kubernetes volumes |
| `-s3-dir` | `/persistent/unas-iscsi/s3` | directory of the certificate and the key pairs of the S3 server, for the S3 page |

The service only receives calls that nginx has authenticated with the UniFi OS session. A change also requires an allowed role and the CSRF token of the session. The unit installed by `install.sh` allows the role `owner`.

## Tests

All tests run in disposable containers, from the root of the repository.

Service:

```bash
docker run --rm -v "$PWD/server:/src:ro" golang:1 sh -c 'cp -r /src /tmp/s && cd /tmp/s && go vet ./... && go test -cover ./...'
```

CSI driver and its chart:

```bash
docker run --rm -v "$PWD/csi:/src:ro" golang:1 sh -c 'cp -r /src /tmp/s && cd /tmp/s && go vet ./... && go test -cover ./...'
docker run --rm -v "$PWD/charts:/charts:ro" alpine/helm:3.16.4 lint /charts/unas-csi-driver-iscsi --set nas.url=https://192.168.1.106/unas-iscsi/csi/v1 --set nas.existingSecret=unas-csi --set storageClass.portal=192.168.1.106:3260
```

LIO script:

```bash
docker run --rm -v "$PWD/nas/ui:/ui:ro" debian:trixie bash -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends python3 >/dev/null && cd /tmp && cp /ui/*.py . && python3 -m unittest -q test_lio_apply'
```

`install.sh`, against fake system commands:

```bash
docker run --rm -v "$PWD:/repo:ro" debian:trixie bash /repo/tests/test-install.sh
```

`deploy.sh`, against a fake `ssh`:

```bash
docker run --rm -v "$PWD:/repo:ro" debian:trixie bash /repo/tests/test-deploy.sh
```

`nginx-apply.sh`, against a fake nginx:

```bash
docker run --rm -v "$PWD:/repo:ro" debian:trixie bash /repo/tests/test-nginx-apply.sh
```

`create-lun-storage.sh`, against a real btrfs pool on a loop device. It needs a privileged container:

```bash
docker run --rm --privileged -v "$PWD:/repo:ro" debian:trixie bash /repo/tests/test-create-lun-storage.sh
```

`uninstall.sh`, against the same kind of pool and fake system commands:

```bash
docker run --rm --privileged -v "$PWD:/repo:ro" debian:trixie bash /repo/tests/test-uninstall.sh
```

`s3-install.sh` and `s3-uninstall.sh`, against fake system commands and the real `openssl`:

```bash
docker run --rm -v "$PWD:/repo:ro" debian:trixie bash /repo/tests/test-s3-install.sh
```

```bash
docker run --rm -v "$PWD:/repo:ro" debian:trixie bash /repo/tests/test-s3-uninstall.sh
```

The S3 server itself. The container plays the NAS: a real systemd runs the unit installed by `s3-install.sh`, with the rclone release of the NAS, and the AWS CLI and rclone talk to it. The first command builds the image, the second needs a privileged container:

```bash
docker build -q -t unas-s3-test -f tests/s3-server.Dockerfile tests
```

```bash
docker run --rm --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock -v "$PWD:/repo:ro" unas-s3-test bash /repo/tests/test-s3-server.sh
```

The API of the S3 page. `unas-iscsid`, built from `server/`, talks to the rclone release of the NAS, started with the options of `unas-s3.service`; `curl` plays nginx and the page. The first command builds the image:

```bash
docker build -q -t unas-s3-page-test -f tests/s3-page.Dockerfile tests
```

```bash
docker run --rm -v "$PWD:/repo:ro" unas-s3-page-test bash /repo/tests/test-s3-page.sh
```

## Known limits

- The installation procedure has not been run from start to finish on a factory-fresh NAS.
- One device, one firmware, two Drive versions. The rule that shows the iSCSI screens looks for the exact text Drive 4.6.4 answers; another Drive version may answer differently, and the menu would then not appear.
- A single btrfs pool. ZFS pools are not concerned: Drive handles iSCSI itself there.
- CHAP is one-way, with one set of credentials for all the hosts of a Host Group. Without CHAP, hosts are filtered by their IQN only. The portal listens on every network interface.
- The CHAP secret is stored in clear in `saveconfig.json` and in its copy under `/persistent`, both readable by root only, as LIO does.
- The extension depends on the name `swai-<version>.js` of the main script of Drive and on nginx's addition module. If a Drive update renames the script, the panel no longer appears and Drive is untouched. If nginx refuses the rule, `nginx-apply.sh` withdraws the three rules together and the iSCSI menu disappears.
- The name, size, provisioning type and Sync of a LUN are fixed when it is created.
- Snapshots stay on the same volume as their LUN: they protect from a mistake, not from the loss of the pool or of the NAS. A LUN cannot be returned to a snapshot in place.
- The space of snapshots has been measured on small images only (3 ms for two snapshots of a LUN holding 16 MiB): the duration on a large image in many extents is not known.
- A snapshot schedule follows the clock of the NAS and has one frequency per LUN. A failed scheduled snapshot is not tried again before the next instant of the schedule.
- A LUN with snapshots loses the benefit of the no-copy-on-write attribute for the data it shares: the first overwrite of each shared block is written elsewhere, and the image fragments.
- Deleting a LUN erases its image file, with no recycle bin.
- A thin LUN can fill the volume shared with Drive.
- Drive does not know the `@iscsi` subvolume. Pool operations in Drive (eject, RAID change) with iSCSI running have not been tried.
- The UNAS Pro kernel has neither seccomp nor cgroup BPF filtering: the service holds `CAP_SYS_ADMIN` and must be considered a root service.
- Throughput has only been measured over Wi-Fi with a userspace initiator.
- The optional S3 server has its own limits: see [Limits of the S3 server](#limits-of-the-s3-server).

## Documentation

- [docs/plan-iscsi-targetcli.md](docs/plan-iscsi-targetcli.md): plan and journal of the first installation, phase by phase.
- [charts/unas-csi-driver-iscsi/README.md](charts/unas-csi-driver-iscsi/README.md): installation and parameters of the CSI driver on Kubernetes.
