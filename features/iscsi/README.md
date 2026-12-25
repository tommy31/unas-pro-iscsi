# iSCSI

LUNs and Host Groups on a UNAS Pro, managed from the iSCSI screens of UniFi Drive, with CHAP and snapshots. It is installed with the kit: see [docs/installation.md](../../docs/installation.md).

![The iSCSI screen of UniFi Drive, listing two LUNs served by LIO](../../docs/images/drive-iscsi-luns.png)

## What it does

- Makes Drive show the iSCSI screens it already ships, and answers them with LIO, the iSCSI target of Linux.
- Adds a panel beside the editors of Drive: CHAP for a Host Group, snapshots for a LUN.

| In Drive | On the NAS |
|---|---|
| Host Group | one iSCSI target, on port 3260 |
| Host Initiator IQN | one host allowed on the target |
| LUN | one image file in `/mnt/iscsi`, exported by the chosen targets |
| Sync `standard` / `disabled` | write cache off / on |
| Thin / Thick | sparse file / allocated file |

Record Size and Compression are ZFS settings: they are ignored.

## How to use it

**LUNs and Host Groups.** In Drive, open iSCSI. Create a Host Group with the IQN of each host, then a LUN mapped to it. Port 3260 opens with the first Host Group.

**CHAP.** Open a Host Group. In the panel, tick "Require CHAP from every host", give a user name (1 to 63 characters) and a secret (12 to 32), then "Apply". Every host of the group uses the same credentials. Hosts that are connected stay connected and present them at their next login.

**Snapshots.** Open a LUN. In the panel:

- "Take snapshot" keeps the state of the LUN at that instant. No data is copied: it is immediate and takes no space at first.
- "Restore" creates a new LUN from a snapshot. The original is not touched.
- "Take snapshots on a schedule" takes one every hour, day or week, on the clock of the NAS, and keeps the last 1 to 100. A snapshot taken by hand is never deleted by a schedule.
- "Space taken by these snapshots" is what deleting them would free.

![The panel added beside the LUN editor of Drive: CHAP of the Host Group, snapshots with their space, and their schedule](../../docs/images/drive-lun-extension.png)

**Panel missing after the installation?** The browser still holds the script of Drive it cached before. Empty its cache once, or open a private window. Still missing: `cat /run/unas-iscsi-nginx.state` on the NAS must say `extension active` (see [After an update of Drive](../../docs/installation.md#after-an-update-of-drive)).

## Warnings and recommendations

Security:

- Without CHAP, a host is recognised by its IQN only, and the portal listens on every network interface. Turn CHAP on and keep iSCSI on a trusted network.
- CHAP is one-way. Its secret is stored in clear on the NAS, readable by root only.
- `unas-iscsid` holds `CAP_SYS_ADMIN`: consider it a root service.

Data:

- A snapshot is not a backup. It stays on the same volume as its LUN: it protects from a mistake, not from the loss of the pool or of the NAS.
- A snapshot holds what the disk held at that instant, as after a power cut. Flush an application that keeps data in memory before taking one.
- A restored LUN keeps the file system identifier (UUID) of the original. Do not mount both on the same host without changing it.
- Deleting a LUN erases its image file, with no recycle bin. Its snapshots and its snapshot schedule are deleted with it: restore a snapshot as a new LUN first to keep its data.
- Thin LUNs and snapshots share the pool with Drive and can fill it. A snapshot is refused when the free space is lower than the data it shares, but nothing is reserved.
- A LUN with snapshots fragments: each block it shares is written elsewhere at its first overwrite.

Limits:

- The name, size, provisioning type and Sync of a LUN are fixed when it is created. A LUN cannot be returned to a snapshot in place.
- One btrfs pool. Pool operations in Drive (eject, RAID change) while iSCSI runs are not supported.
- One schedule per LUN. A scheduled snapshot that fails is tried again at the next instant of the schedule only.
- After an update of Drive, the iSCSI menu or the panel may disappear when the new version is not supported. The targets keep serving.
- The panels need the addition module of nginx and the manifest of Drive, which names its main script. Without one of them the panels are absent and the iSCSI screens stay.
- Known issue: Drive cuts long Host Group names in the LUN panel.

## Reference

API, under `/proxy/drive/api/v2/iscsi/`. Every call needs the UniFi OS session; a change also needs an allowed role and the CSRF token.

| Route | Methods | Body of a change |
|---|---|---|
| `luns`, `host-groups` | the calls of the Drive screens | |
| `ext/host-groups/{id}/chap` | `GET`, `PATCH` | `{"enabled", "username", "secret"}`; the secret is never sent back |
| `ext/luns/{id}/snapshots` | `GET`, `POST`, `DELETE` (all of them) | |
| `ext/luns/{id}/snapshots/{snapshot}` | `DELETE` | |
| `ext/luns/{id}/snapshots/{snapshot}/restore` | `POST` | `{"name", "hostGroupIds"}` |
| `ext/luns/{id}/snapshot-schedule` | `GET`, `PATCH` | `{"enabled", "frequency", "weekday", "hour", "minute", "keep"}` |
| `ext/luns/{id}/snapshot-usage` | `GET` | |
| `ext/drive.js` | `GET` | the script of the panel |

Tests, in disposable containers, from the root of the repository:

```bash
# The LIO helper
docker run --rm -v "$PWD/features/iscsi:/iscsi:ro" debian:trixie bash -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends python3 >/dev/null && cd /tmp && cp /iscsi/nas/ui/lio_apply.py /iscsi/tests/test_lio_apply.py . && python3 -m unittest -q test_lio_apply'

# create-lun-storage.sh, against a real btrfs pool on a loop device
docker run --rm --privileged -v "$PWD:/repo:ro" debian:trixie bash /repo/features/iscsi/tests/test-create-lun-storage.sh
```
