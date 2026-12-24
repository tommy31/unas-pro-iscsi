# unas-pro-iscsi

iSCSI on a Ubiquiti UNAS Pro, driven from the iSCSI screens of UniFi Drive.

Tested on a single device: UniFi OS 6.0.20, UniFi Drive 4.6.4, kernel `5.10.216-alpine-unas` (arm64), btrfs pool.

## Warning

This project is not supported by Ubiquiti. It loads out-of-tree kernel modules on a NAS that holds data, and it adds a root service. Ubiquiti's SSH banner states that this kind of modification voids the warranty. Back up your data before any attempt.

## Purpose

UniFi Drive ships iSCSI screens, but its server refuses them on a btrfs pool and the UNAS Pro kernel has no iSCSI target. This repository provides the three missing pieces, without modifying any Ubiquiti file:

1. the LIO kernel modules (`target_core_mod`, `target_core_file`, `iscsi_target_mod`), built for the exact kernel of the NAS;
2. loading these modules and restoring the targets at boot, after the Drive volume is mounted;
3. a service, `unas-iscsid`, that answers the iSCSI calls of the Drive screens by driving LIO.

## Contents

| Path | Role |
|---|---|
| `build.sh` | builds the LIO modules in a Debian 13 arm64 container |
| `nas/load-modules.sh` | loads the modules when the NAS boots |
| `nas/install.sh` | installs the systemd units on the NAS |
| `nas/nginx-apply.sh` | puts the nginx rules back after each nginx start |
| `nas/test-nginx-apply.sh` | tests `nginx-apply.sh` against a fake nginx |
| `nas/units/` | systemd units |
| `nas/nginx/` | nginx rules: display of the iSCSI screens and routing to `unas-iscsid` |
| `nas/ui/lio_apply.py` | applies one change to LIO with `rtslib-fb`, then saves the configuration |
| `server/` | `unas-iscsid`, in Go |
| `k8s/test-iscsi.yaml` | test of a static iSCSI volume from Kubernetes |
| `tools/` | helpers to inspect Go binaries |
| `docs/` | detailed installation journal |

The files copied from the NAS (`from-unas/`) and the build outputs (`out/`) are not versioned.

## Usage

### Kernel modules

`build.sh` runs in a `debian:trixie` arm64 container. It expects two files from the NAS in `/in`: `kheaders.tar.xz` (a copy of `/sys/kernel/kheaders.tar.xz`) and `config.gz` (a copy of `/proc/config.gz`). It downloads the `linux-5.10.216` sources and writes the modules to `/out`.

The modules only load on the kernel they were built for. After a firmware update that changes the kernel, they must be rebuilt.

### On the NAS

The files live in `/persistent/unas-iscsi/`:

| Path on the NAS | Source |
|---|---|
| `modules/<kernel version>/` | stripped modules and their `SHA256SUMS` |
| `load-modules.sh`, `install.sh`, `nginx-apply.sh`, `units/`, `nginx/` | `nas/` |
| `ui/unas-iscsid` | binary built from `server/` |
| `ui/lio_apply.py` | `nas/ui/lio_apply.py` |

`install.sh` requires the `targetcli-fb` package and a mounted Drive volume. The pool must never be mounted before Ubiquiti's storage daemon (`usd`): it only mounts the Drive volume if the device is mounted nowhere.

`nginx.service` empties its rules directory (`/data/unifi-core/config/http/`) each time it starts. `unas-iscsi-nginx.service` puts the two iSCSI rules back once the Drive rules have been written again, and removes them if `nginx -t` refuses them.

The LUNs are image files in `/mnt/iscsi`, a btrfs subvolume `@iscsi` without copy-on-write.

### Mapping to the Drive screens

| Drive screen | LIO |
|---|---|
| Host Group | one iSCSI target, portal `0.0.0.0:3260` |
| Host Initiator IQN | one ACL of the target |
| LUN | one image file, exported by the chosen targets |
| Sync `standard` / `disabled` | write cache off / on |
| Thin / Thick | sparse file / allocated file |

Record Size and Compression are ZFS settings: they are ignored.

## Parameters of `unas-iscsid`

| Option | Default | Role |
|---|---|---|
| `-listen` | `127.0.0.1:16090` | listening address, loopback only |
| `-record` | none | file where every change call is recorded |
| `-configfs` | `/sys/kernel/config/target` | LIO root read for the lists |
| `-pool-id` | none | identifier of the storage pool shown by Drive |
| `-write-roles` | none | UniFi roles allowed to make changes; empty: read-only |
| `-lun-dir` | `/mnt/iscsi` | directory of the image files |
| `-helper` | `/persistent/unas-iscsi/ui/lio_apply.py` | script that applies the changes |

The service only receives calls that nginx has authenticated with the UniFi OS session. A change also requires an allowed role and the CSRF token of the session.

## Examples

Service tests:

```bash
docker run --rm -v "$PWD/server:/src:ro" golang:1 sh -c 'cp -r /src /tmp/s && cd /tmp/s && go vet ./... && go test -cover ./...'
```

LIO script tests:

```bash
docker run --rm -v "$PWD/nas/ui:/ui:ro" debian:trixie bash -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends python3 >/dev/null && cd /tmp && cp /ui/*.py . && python3 -m unittest -q test_lio_apply'
```

`nginx-apply.sh` tests:

```bash
docker run --rm -v "$PWD/nas:/nas:ro" debian:trixie bash /nas/test-nginx-apply.sh
```

Building the arm64 binary:

```bash
mkdir -p out/ui && docker run --rm -v "$PWD/server:/src:ro" -v "$PWD/out/ui:/out" golang:1 sh -c 'cp -r /src /tmp/s && cd /tmp/s && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o /out/unas-iscsid .'
```

## Known limits

- No CHAP: hosts are filtered by their IQN only.
- The name, size, provisioning type and Sync of a LUN are fixed when it is created.
- Deleting a LUN erases its image file, with no recycle bin.
- A thin LUN can fill the volume shared with Drive.
- The UNAS Pro kernel has neither seccomp nor cgroup BPF filtering: the service holds `CAP_SYS_ADMIN` and must be considered a root service.
- A firmware update resets `/etc`: `install.sh` must be run again, and the modules rebuilt if the kernel changed. This case has not been tested.

## Documentation

- [docs/plan-iscsi-targetcli.md](docs/plan-iscsi-targetcli.md): installation plan and journal, phase by phase.
