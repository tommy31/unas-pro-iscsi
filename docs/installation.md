# Installation

How to build the kit, copy it to a UNAS Pro, install it and remove it. Paths are given from the root of the repository.

This procedure installs the platform and [iSCSI](../features/iscsi/README.md) together. [S3](../features/s3/README.md) and the [volume API for Kubernetes](../features/kubernetes/README.md) are optional and installed afterwards, from their own README.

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
- The kernel `5.10.216-alpine-unas`. `features/iscsi/modules/build.sh` is written for it (`KVER` and `LOCALVER` at its top). Another kernel has not been tried.

## Installation

Each step says where it runs. Steps 1 to 5 only read the NAS. Step 6 copies files to it and starts nothing. Steps 7 to 9 install and start.

Status of this procedure: the scripts are tested in containers (see [Tests](../README.md#tests)), and `deploy.sh` was run from macOS against a container standing in for the NAS. The modules built by step 3 are byte-identical to the ones running on the test NAS. `deploy.sh` and `install.sh` were then run on the test NAS, over the installation made by hand before these scripts existed: Drive, SMB, NFS and iSCSI kept working, and the targets were not interrupted. Not done: `create-lun-storage.sh` on a NAS, and the procedure as a whole on a factory-fresh NAS.

**1. Workstation: get the code and name the NAS**

```bash
git clone https://github.com/tommy31/unas-pro-kit.git && cd unas-pro-kit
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
docker run --rm --platform linux/arm64 -v "$PWD/from-unas:/in:ro" -v "$PWD/out:/out" -v unas-iscsi-work:/work -v "$PWD/features/iscsi/modules/build.sh:/build.sh:ro" debian:trixie bash /build.sh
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
cp platform/nas/settings.env.example platform/nas/settings.env
```

Edit `platform/nas/settings.env` and set `POOL_UUID` to the pool identifier.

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

Disconnect every iSCSI host first. If the [S3 server](../features/s3/README.md#s3-server-optional) is installed, remove it first with `s3-uninstall.sh`: `uninstall.sh` stops otherwise, because it deletes the directory the S3 server needs. Then choose what happens to the LUN images:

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
ssh "$NAS" 'bash -s -- --keep-luns' < platform/nas/uninstall.sh
```

The script is tested in a container against a real btrfs pool and fake system commands. It has never been run on a NAS.

### After a firmware update

Not tested. What is expected: `/etc` and the installed packages are reset, `/persistent` is kept.

1. Run step 2's `uname -r`. If the kernel release changed, adapt `features/iscsi/modules/build.sh`, then redo steps 2, 3 and 6. The old modules refuse to load on another kernel, and iSCSI simply does not start.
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

## Parameters

### `platform/nas/settings.env`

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
