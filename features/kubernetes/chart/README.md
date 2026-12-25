# unas-csi-driver-iscsi

Helm chart of the CSI driver `iscsi.csi.unas.lan`: Kubernetes volumes created and mounted on the iSCSI of a UNAS Pro served by `unas-iscsid`.

Tested once, on a Talos cluster with a test NAS (2026-12-24): a volume created from a `PersistentVolumeClaim`, mounted on a node, then on another one. Not tested: the deletion of a volume, a restart of the NAS or of a node while a volume is attached.

## Purpose

A `PersistentVolumeClaim` of the class `unas-iscsi` gives a LUN on the NAS, without the Drive screens.

| Component | Role |
|---|---|
| controller (`Deployment`) | asks the NAS for one LUN and one iSCSI target per volume, then allows on that target the initiator of the node that mounts the volume |
| node plugin (`DaemonSet`) | opens the iSCSI session with the `iscsiadm` of the host, formats the disk when it is blank, and mounts it |
| `CSIDriver`, `StorageClass` | declare the driver and the class `unas-iscsi` |

Each volume has a target of its own, `iqn.2026-12.lan.unas:pvc-…`, with one LUN. The controller allows one node at a time on a volume: it refuses a second node while the first one is not detached. The NAS itself accepts several hosts on one target, so this refusal is what protects a `ReadWriteOnce` volume from two writers.

## Requirements

- On the NAS: `unas-iscsid` with its volume API (`/unas-iscsi/csi/v1`), its token and the matching nginx rule. See [Volume API for Kubernetes](../README.md#volume-api-for-kubernetes-optional-off-by-default).
- On each node: `iscsid` and `iscsiadm`. The defaults are those of Talos with the `iscsi-tools` extension.
- A namespace that accepts privileged pods. The chart does not create the namespace:

```bash
kubectl create namespace unas-csi
kubectl label namespace unas-csi pod-security.kubernetes.io/enforce=privileged
```

- A `Secret` in that namespace, with two keys. The chart never creates it:

| Key | Content |
|---|---|
| `token` | the token of `unas-iscsid` |
| `ca.crt` | the PEM certificate that signs the one of the NAS |

UniFi OS serves a self-signed certificate for the name `unifi.local`: that certificate is its own authority.

```bash
openssl s_client -connect 192.168.1.106:443 -servername unifi.local </dev/null 2>/dev/null | openssl x509 -outform PEM > ca.crt
kubectl -n unas-csi create secret generic unas-csi --from-file=token=./token --from-file=ca.crt=./ca.crt
```

- The image of the driver. No image is published: build it from `features/kubernetes/driver/`, from the root of the repository, and push it to a registry the cluster can read:

```bash
docker build --platform linux/amd64 --build-arg VERSION=0.1.0 -t ghcr.io/tommy31/unas-csi-driver-iscsi:0.1.0 features/kubernetes/driver/
```

## Usage

```bash
helm upgrade --install unas-csi-driver-iscsi features/kubernetes/chart \
  --namespace unas-csi \
  --set nas.url=https://192.168.1.106/unas-iscsi/csi/v1 \
  --set nas.existingSecret=unas-csi \
  --set storageClass.portal=192.168.1.106:3260
```

Three values have no default: `nas.url`, `nas.existingSecret` and `storageClass.portal`. Without them, the rendering stops with a message that names the missing value.

List the registered nodes and the IQN the controller will allow on the NAS for each of them:

```bash
kubectl get csinode -o custom-columns='NODE:.metadata.name,IQN:.spec.drivers[?(@.name=="iscsi.csi.unas.lan")].nodeID'
```

## Parameters

| Value | Default | Role |
|---|---|---|
| `image.repository` | `ghcr.io/tommy31/unas-csi-driver-iscsi` | image of the driver |
| `image.tag` | `appVersion` of the chart | version of the image |
| `image.pullPolicy` | `IfNotPresent` | pull policy |
| `imagePullSecrets` | `[]` | registry secrets |
| `nas.url` | none, required | volume API of the NAS, in `https://` |
| `nas.tlsServerName` | `unifi.local` | name expected in the certificate of the NAS |
| `nas.existingSecret` | none, required | `Secret` that holds `token` and `ca.crt` |
| `kubeletDir` | `/var/lib/kubelet` | directory of the kubelet on the nodes |
| `controller.replicas` | `1` | number of controllers; only one is active at a time |
| `controller.timeout` | `120s` | timeout of the calls to the driver; the NAS can take a minute to create a volume |
| `controller.resources` | see `values.yaml` | resources of the controller |
| `controller.nodeSelector`, `tolerations`, `affinity`, `podAnnotations` | empty | placement of the controller |
| `controller.priorityClassName` | `system-cluster-critical` | priority of the controller |
| `node.chrootDir` | `/host` | where the root of the host is mounted in the plugin |
| `node.iscsiadmPath` | `/usr/local/sbin/iscsiadm` | `iscsiadm` of the host |
| `node.initiatorNameFile` | `/etc/iscsi/initiatorname.iscsi` | initiator name of the host |
| `node.livenessPort` | `29761` | health port, opened on the loopback of each node |
| `node.tolerations` | `[]` | empty: the plugin does not run on the control-plane nodes |
| `node.resources`, `nodeSelector`, `affinity`, `podAnnotations` | see `values.yaml` | resources and placement of the plugin |
| `node.priorityClassName` | `system-node-critical` | priority of the plugin |
| `sidecars.*.image` | pinned versions | `csi-provisioner` v6.4.1, `csi-attacher` v4.13.1, `livenessprobe` v2.19.0, `csi-node-driver-registrar` v2.17.0 |
| `sidecars.*.resources` | see `values.yaml` | resources of the sidecars |
| `storageClass.create` | `true` | creates the storage class |
| `storageClass.name` | `unas-iscsi` | name of the class; never the default class |
| `storageClass.reclaimPolicy` | `Retain` | `Delete` erases the image file of the LUN, with no recycle bin |
| `storageClass.volumeBindingMode` | `Immediate` | when the volume is created |
| `storageClass.portal` | none, required | iSCSI portal of the NAS: IPv4 address and port |
| `storageClass.provisioning` | `thin` | `thin`: sparse file; `thick`: allocated file |
| `storageClass.writeCache` | `false` | `true`: a write is acknowledged before it is on disk |
| `storageClass.fsType` | `ext4` | `ext4` or `xfs` |
| `storageClass.mountOptions` | `[]` | mount options |

## Examples

A 10 GiB volume and a pod that uses it:

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data
  namespace: default
spec:
  accessModes:
    - ReadWriteOnce
  storageClassName: unas-iscsi
  resources:
    requests:
      storage: 10Gi
---
apiVersion: v1
kind: Pod
metadata:
  name: data-check
  namespace: default
spec:
  restartPolicy: Never
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
    runAsGroup: 1000
    fsGroup: 1000
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: check
      image: busybox:1.36
      command: ["sh", "-ec", "echo ok > /data/check && sync && df -h /data"]
      securityContext:
        allowPrivilegeEscalation: false
        capabilities:
          drop: ["ALL"]
      resources:
        requests:
          cpu: 10m
          memory: 16Mi
        limits:
          cpu: 100m
          memory: 64Mi
      volumeMounts:
        - name: data
          mountPath: /data
  volumes:
    - name: data
      persistentVolumeClaim:
        claimName: data
```

Run the plugin on the control-plane nodes too:

```yaml
node:
  tolerations:
    - key: node-role.kubernetes.io/control-plane
      operator: Exists
      effect: NoSchedule
```

## Next to synology-csi

The two drivers share the `iscsid` and the `iscsiadm` of each node. `unas-csi-driver-iscsi` has its own driver name, its own `CSIDriver` object and its own directory under `plugins/` of the kubelet. Each `iscsiadm` command it runs names one target and one portal of the NAS: it never opens, closes or deletes a session that is not its own.

The port `node.livenessPort` is opened on the loopback of each node: it must be free there.

## Known limits

- No expansion, no snapshot, no clone.
- `ReadWriteOnce` and filesystem only: no `ReadWriteMany`, no raw block volume.
- No CHAP: a node is known by the IQN of its initiator. A host of the network that takes the IQN of the allowed node can attach the volume.
- A volume carries no topology: a pod scheduled on a node that does not run the plugin stays in `ContainerCreating`. Keep the pods on the nodes of the plugin with the usual scheduling rules.
- The portal is an IPv4 address. Changing the address of the NAS makes the existing volumes unreachable: the address is written in each `PersistentVolume`.
- The token is read again at each call. The certificate `ca.crt` is read once, when the controller starts: after changing it, restart the `Deployment`.
- The options given to the sidecars were checked with the pinned versions only (`--help` of each image). `csi-provisioner` receives `--snapshot-orphan-sweep-interval=0`, which an older version may refuse.
- A node that stops abruptly keeps its permission on the NAS until Kubernetes detaches the volume: the pod restarts on another node only after that detachment.
