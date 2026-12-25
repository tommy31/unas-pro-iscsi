# Platform

What every feature of the kit needs. Paths are given from the root of the repository.

- `unas-iscsid`, the root service that answers the Drive interface. Its code is in `server/`: one Go program for all the features, with the scripts it serves to Drive in `server/ext/`. Its options are listed in [docs/installation.md](../docs/installation.md#unas-iscsid).
- The scripts that copy the kit to the NAS, install it and remove it: see [docs/installation.md](../docs/installation.md).
- The nginx rule that loads the extension script in the Drive interface, and the unit that puts the rules of all the features back after each nginx start.

The service, its directory on the NAS and the nginx rules keep the name of the first feature: `unas-iscsid`, `/persistent/unas-iscsi`, `shared-runnable-iscsi-*.conf`.

## How the Drive interface is extended

Two nginx rules belong to iSCSI: one makes Drive show its iSCSI screens, the other routes their calls to `unas-iscsid` (see [iSCSI](../features/iscsi/README.md#how-it-works)). The platform adds what the other features build on:

- A third rule loads an extension script in the Drive interface, for what the Drive screens lack: today, CHAP on a Host Group, snapshots of a LUN (see [Drive interface extension](../features/iscsi/README.md#drive-interface-extension)) and a page for the optional S3 server (see [S3 page in Drive](../features/s3/README.md#s3-page-in-drive)).
- `nginx.service` empties its rules directory (`/data/unifi-core/config/http/`) each time it starts. `unas-iscsi-nginx.service` puts the three rules back once the Drive rules have been written again, and removes them if `nginx -t` refuses them.

## Files

| Path | Role |
|---|---|
| `deploy.sh` | copies to the NAS the files of `platform/nas` and of each `features/*/nas`, the kernel modules and the service binary |
| `platform/nas/settings.env.example` | settings of one NAS, to copy to `platform/nas/settings.env` |
| `platform/nas/install.sh` | installs and starts the systemd units on the NAS |
| `platform/nas/uninstall.sh` | removes the integration from the NAS |
| `platform/nas/nginx-apply.sh` | puts the nginx rules back after each nginx start |
| `platform/nas/units/` | units of `unas-iscsid` (a template filled in by `install.sh`) and of `nginx-apply.sh` |
| `platform/nas/nginx/shared-runnable-iscsi-ext.conf` | nginx rule that loads the extension script and keeps the `/drive/s3` addresses |
| `platform/tests/` | tests of these scripts |
| `server/` | `unas-iscsid`, in Go |

On the NAS, the files of `platform/nas` and of each `features/*/nas` land in one directory, `/persistent/unas-iscsi`: scripts at its root, units in `units/`, nginx rules in `nginx/`, helpers in `ui/`. `deploy.sh` stops when two of these directories hold a file of the same name.

## Tests

All tests run in disposable containers, from the root of the repository.

Service:

```bash
docker run --rm -v "$PWD/server:/src:ro" golang:1 sh -c 'cp -r /src /tmp/s && cd /tmp/s && go vet ./... && go test -cover ./...'
```

`install.sh`, against fake system commands:

```bash
docker run --rm -v "$PWD:/repo:ro" debian:trixie bash /repo/platform/tests/test-install.sh
```

`deploy.sh`, against a fake `ssh`:

```bash
docker run --rm -v "$PWD:/repo:ro" debian:trixie bash /repo/platform/tests/test-deploy.sh
```

`nginx-apply.sh`, against a fake nginx:

```bash
docker run --rm -v "$PWD:/repo:ro" debian:trixie bash /repo/platform/tests/test-nginx-apply.sh
```

`uninstall.sh`, against the same kind of pool and fake system commands:

```bash
docker run --rm --privileged -v "$PWD:/repo:ro" debian:trixie bash /repo/platform/tests/test-uninstall.sh
```
