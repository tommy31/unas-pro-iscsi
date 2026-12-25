# iSCSI

iSCSI on a UNAS Pro, driven from the iSCSI screens of UniFi Drive, with two additions to these screens: CHAP on a Host Group and snapshots of a LUN. Paths are given from the root of the repository.

This feature is installed with the platform: see [docs/installation.md](../../docs/installation.md).

## Purpose

UniFi Drive ships iSCSI screens, but its server refuses them on a btrfs pool and the UNAS Pro kernel has no iSCSI target. This repository provides the three missing pieces, without modifying any Ubiquiti file:

1. the LIO kernel modules (`target_core_mod`, `target_core_file`, `iscsi_target_mod`), built for the exact kernel of the NAS;
2. loading these modules and restoring the targets at boot, after the Drive volume is mounted;
3. a service, `unas-iscsid`, that answers the iSCSI calls of the Drive screens by driving LIO.

![The iSCSI screen of UniFi Drive, listing two LUNs served by LIO](../../docs/images/drive-iscsi-luns.png)

*The iSCSI screen of Drive 4.7.13 on the test NAS: two LUNs, served by LIO.*

## How it works

- The LUNs are image files in `/mnt/iscsi`, a btrfs subvolume `@iscsi` of the pool, next to the subvolume Drive uses, with copy-on-write off.
- Ubiquiti's storage daemon (`usd`) only mounts the Drive volume if the pool device is mounted nowhere. The `@iscsi` mount is therefore ordered after `usd`, refuses to start without the Drive volume, and is only pulled in by the target restore (`rtslib-fb-targetctl.service`).
- An nginx rule changes one value in the answer of Drive's own server, which makes the Drive interface show its iSCSI screens. A second rule routes the iSCSI calls of these screens to `unas-iscsid`, which listens on the loopback only.
- A third rule loads an extension script in the Drive interface, and a unit puts the rules back after each nginx start: see [How the Drive interface is extended](../../platform/README.md#how-the-drive-interface-is-extended).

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

1. `platform/nas/nginx/shared-runnable-iscsi-ext.conf` makes nginx append a short loader to the main script of Drive (`swai-<version>.js`) when it serves it;
2. the loader fetches `server/ext/drive.js`, which `unas-iscsid` serves behind the UniFi OS session;
3. the script shows a panel while an iSCSI editor is open: "CHAP authentication" for a Host Group; for a LUN, the CHAP of each Host Group it is mapped to, then "Snapshots".

![The panel added beside the LUN editor of Drive: CHAP of the Host Group, snapshots with their space, and their schedule](../../docs/images/drive-lun-extension.png)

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
- The optional S3 server has its own limits: see [Limits of the S3 server](../s3/README.md#limits-of-the-s3-server).

## Files

| Path, under `features/iscsi/` | Role |
|---|---|
| `modules/build.sh` | builds the LIO modules in a Debian 13 arm64 container |
| `nas/create-lun-storage.sh` | creates the `@iscsi` subvolume, once |
| `nas/load-modules.sh` | loads the modules when the NAS boots |
| `nas/units/` | systemd units: loading of the modules, mount of `@iscsi` (a template filled in by `install.sh`), copy of the saved targets to `/persistent`, and the drop-in that orders the restore of the targets after them |
| `nas/nginx/` | nginx rules: display of the iSCSI screens, routing of their calls to `unas-iscsid` |
| `nas/ui/lio_apply.py` | applies one change to LIO with `rtslib-fb`, then saves the configuration |
| `tests/` | tests of the LIO helper and of `create-lun-storage.sh` |

The answers to the Drive screens, CHAP, the snapshots and the panel are part of `unas-iscsid`, in `server/` (`lio.go`, `write.go`, `update.go`, `chap.go`, `snapshot.go`, `schedule.go`, `usage.go`, `ext/drive.js`).

## Tests

All tests run in disposable containers, from the root of the repository.

LIO script:

```bash
docker run --rm -v "$PWD/features/iscsi:/iscsi:ro" debian:trixie bash -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends python3 >/dev/null && cd /tmp && cp /iscsi/nas/ui/lio_apply.py /iscsi/tests/test_lio_apply.py . && python3 -m unittest -q test_lio_apply'
```

`create-lun-storage.sh`, against a real btrfs pool on a loop device. It needs a privileged container:

```bash
docker run --rm --privileged -v "$PWD:/repo:ro" debian:trixie bash /repo/features/iscsi/tests/test-create-lun-storage.sh
```
