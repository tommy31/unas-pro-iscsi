# Kubernetes volumes

Volumes for Kubernetes on the iSCSI of a UNAS Pro: an API of `unas-iscsid` that creates one LUN and one target per volume, a CSI driver that uses it, and the Helm chart of the driver. Optional, off by default. Paths are given from the root of the repository.

It needs the platform and [iSCSI](../iscsi/README.md) installed first: see [docs/installation.md](../../docs/installation.md).

## Volume API for Kubernetes (optional, off by default)

`unas-iscsid` can also serve an API that creates and deletes volumes without a UniFi OS session, for a Kubernetes CSI driver. It is off unless the service is started with `-csi-listen`, and `install.sh` never turns it on. The driver is in `features/kubernetes/driver/` and its Helm chart in `features/kubernetes/chart/`: the [README of the chart](chart/README.md) covers the Kubernetes side.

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
- It listens on a loopback address only, on a listener that serves nothing else. nginx publishes it under `/unas-iscsi/csi/v1/`, with `features/kubernetes/nas/nginx/shared-runnable-iscsi-csi.conf`.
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

On the test NAS, with the driver of `features/kubernetes/driver/` installed by its chart on a Talos Kubernetes cluster (2026-12-24): a volume created from a PersistentVolumeClaim, attached and mounted on a node, then on another one, the allowed host following the node; a call without token refused. Not tested: the deletion of a volume by the driver, a restart of the NAS or of a node while a volume is attached.

## Files

| Path, under `features/kubernetes/` | Role |
|---|---|
| `features/kubernetes/nas/nginx/shared-runnable-iscsi-csi.conf` | nginx rule that publishes the volume API; not applied by the installation |
| `driver/` | `unas-csi-driver-iscsi`, the CSI driver, in Go |
| `chart/` | Helm chart of the driver, with [its own README](chart/README.md) |
| `examples/test-iscsi.yaml` | test of a static iSCSI volume from Kubernetes, without the driver |

The volume API is part of `unas-iscsid`, in `server/csi.go`.

## Tests

All tests run in disposable containers, from the root of the repository.

CSI driver and its chart:

```bash
docker run --rm -v "$PWD/features/kubernetes/driver:/src:ro" golang:1 sh -c 'cp -r /src /tmp/s && cd /tmp/s && go vet ./... && go test -cover ./...'
docker run --rm -v "$PWD/features/kubernetes:/k:ro" alpine/helm:3.16.4 lint /k/chart --set nas.url=https://192.168.1.106/unas-iscsi/csi/v1 --set nas.existingSecret=unas-csi --set storageClass.portal=192.168.1.106:3260
```
