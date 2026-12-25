# Kubernetes volumes

A PersistentVolumeClaim that gives a LUN on the iSCSI of a UNAS Pro. Optional, off by default. Status: alpha. It needs the kit and [iSCSI](../iscsi/README.md) installed first: see [docs/installation.md](../../docs/installation.md).

## What it does

- **Volume API.** `unas-iscsid` creates one LUN and one iSCSI target per volume, without a UniFi OS session, for callers that hold a token. A volume appears in Drive like any LUN.
- **CSI driver** `iscsi.csi.unas.lan`. Its controller asks the NAS for the volume and allows one node at a time on it. Its node plugin opens the iSCSI session with the `iscsiadm` of the host, formats a blank disk and mounts it.
- **Helm chart.** Controller, node plugin, `CSIDriver` and a `StorageClass` named `unas-iscsi`, which is never the default class.

## How to use it

### 1. NAS: enable the volume API

As root on the NAS. Create the token:

```bash
umask 077 && openssl rand -hex 32 > /persistent/unas-iscsi/csi-token
```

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
    -throughput-file /persistent/unas-iscsi/ui/throughput.json \
    -csi-listen 127.0.0.1:16091 \
    -csi-token-file /persistent/unas-iscsi/csi-token
```

Restart the service and apply the nginx rules again: the rule of the volume API is in place while the service has `-csi-listen`. Check that its state is `active` and that a call without the token answers `401`:

```bash
systemctl daemon-reload && systemctl restart unas-iscsid unas-iscsi-nginx
grep kubernetes /run/unas-iscsi-nginx.state
curl -sk -o /dev/null -w '%{http_code}\n' https://127.0.0.1/unas-iscsi/csi/v1/volumes/pvc-check
```

### 2. Cluster: prepare

Each node needs `iscsid` and `iscsiadm`. The defaults of the chart are those of Talos with the `iscsi-tools` extension.

```bash
# A namespace that accepts privileged pods
kubectl create namespace unas-csi
kubectl label namespace unas-csi pod-security.kubernetes.io/enforce=privileged

# The token of the NAS and its certificate, which is self-signed for the name unifi.local
openssl s_client -connect 192.168.1.106:443 -servername unifi.local </dev/null 2>/dev/null | openssl x509 -outform PEM > ca.crt
kubectl -n unas-csi create secret generic unas-csi --from-file=token=./token --from-file=ca.crt=./ca.crt

# The image of the driver: published by a release tag (step 3), or built by hand and pushed to a registry the cluster can read
docker build --platform linux/amd64 --build-arg VERSION=0.1.0 -t ghcr.io/tommy31/unas-csi-driver-iscsi:0.1.0 features/kubernetes/driver/
```

### 3. Cluster: install the chart

A tag `csi-driver-v<version>` on a commit of `main`, with the version of `chart/Chart.yaml`, publishes the image `ghcr.io/tommy31/unas-csi-driver-iscsi:<version>` and the chart `oci://ghcr.io/tommy31/charts/unas-csi-driver-iscsi:<version>`. Install the published chart:

```bash
helm upgrade --install unas-csi-driver-iscsi oci://ghcr.io/tommy31/charts/unas-csi-driver-iscsi --version 0.1.0 \
  --namespace unas-csi \
  --set nas.url=https://192.168.1.106/unas-iscsi/csi/v1 \
  --set nas.existingSecret=unas-csi \
  --set storageClass.portal=192.168.1.106:3260
```

Or install the chart of the repository, with the image built by hand in step 2:

```bash
helm upgrade --install unas-csi-driver-iscsi features/kubernetes/chart \
  --namespace unas-csi \
  --set nas.url=https://192.168.1.106/unas-iscsi/csi/v1 \
  --set nas.existingSecret=unas-csi \
  --set storageClass.portal=192.168.1.106:3260
```

These three values have no default. Every value is described in [`chart/values.yaml`](chart/values.yaml); the ones most often changed:

| Value | Default | Role |
|---|---|---|
| `image.repository`, `image.tag` | `ghcr.io/tommy31/unas-csi-driver-iscsi`, appVersion of the chart | image of the driver |
| `nas.tlsServerName` | `unifi.local` | name expected in the certificate of the NAS |
| `node.iscsiadmPath` | `/usr/local/sbin/iscsiadm` | `iscsiadm` of the host |
| `node.tolerations` | `[]` | empty: the plugin does not run on the control-plane nodes |
| `storageClass.reclaimPolicy` | `Retain` | `Delete` erases the LUN with its claim |
| `storageClass.provisioning` | `thin` | `thin`: sparse file; `thick`: allocated file |
| `storageClass.fsType` | `ext4` | `ext4` or `xfs` |

### 4. Claim a volume

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data
spec:
  accessModes: ["ReadWriteOnce"]
  storageClassName: unas-iscsi
  resources:
    requests:
      storage: 10Gi
```

## Warnings and recommendations

Security:

- Whoever holds the token creates and deletes volumes from the network, without a UniFi OS account. The API only reaches objects named `pvc-…`: it cannot touch what was created in Drive.
- The targets of the volumes have no CHAP: a host of the network that takes the IQN of an allowed node can attach the volume. Keep iSCSI on a trusted network.
- The node plugin runs privileged, with the root of the host mounted.

Data:

- With `reclaimPolicy: Delete`, deleting a claim erases the image file of the LUN, with no recycle bin. The default is `Retain`.
- The NAS accepts several hosts on one target: only the driver keeps a volume on one node at a time.
- A node that stops abruptly keeps its permission on the NAS until Kubernetes detaches the volume. The pod restarts elsewhere only after that.
- The address of the NAS is written in each PersistentVolume: changing it makes the existing volumes unreachable.

Limits:

- `ReadWriteOnce` and filesystem only. No expansion, no snapshot, no clone.
- A volume carries no topology: keep the pods on the nodes that run the plugin.
- To close the volume API, remove `10-csi.conf` and run the restart of step 1 again: the rule is withdrawn. A firmware update removes that file too: redo step 1 afterwards.
- `uninstall.sh` removes the rule and the token, not `10-csi.conf`. Remove that file before a new installation: with it and without the token, the service does not start.
- The certificate `ca.crt` is read when the controller starts: restart its `Deployment` after changing it.
- Next to another iSCSI driver, such as `synology-csi`: the two share the `iscsid` of each node. This driver only opens and closes its own sessions. Its health port (`node.livenessPort`, 29761) must be free on the loopback of each node.

## Reference

Volume API, under `https://<NAS>/unas-iscsi/csi/v1/`, with `Authorization: Bearer <token>`:

| Route | Methods |
|---|---|
| `volumes/{name}` | `GET`; `PUT` with `{"sizeBytes", "thick", "writeCache"}`, safe to repeat; `DELETE`, refused while a host is connected or the volume has snapshots |
| `volumes/{name}/initiators/{iqn}` | `PUT` allows one more host; `DELETE` stops allowing it and closes its session |

`examples/test-iscsi.yaml` is a static iSCSI volume without the driver, with a pod that writes to it and reads it back.

Tests, in disposable containers, from the root of the repository:

```bash
docker run --rm -v "$PWD/features/kubernetes/driver:/src:ro" golang:1 sh -c 'cp -r /src /tmp/s && cd /tmp/s && go vet ./... && go test -cover ./...'
docker run --rm -v "$PWD/features/kubernetes:/k:ro" alpine/helm:3.16.4 lint /k/chart --set nas.url=https://192.168.1.106/unas-iscsi/csi/v1 --set nas.existingSecret=unas-csi --set storageClass.portal=192.168.1.106:3260
```
