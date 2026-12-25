# unas-pro-kit

What a Ubiquiti UNAS Pro lacks, added next to UniFi Drive without modifying any Ubiquiti file: iSCSI, an S3 server, and volumes for Kubernetes.

Tested on a single device, with the versions listed under [Compatibility](docs/installation.md#compatibility).

## Warning

This project is not supported by Ubiquiti. It loads out-of-tree kernel modules on a NAS that holds data, and it adds a root service. Ubiquiti's SSH banner states that this kind of modification voids the warranty. Back up your data before any attempt.

## Features

| Feature | What it adds | Installed | Documentation |
|---|---|---|---|
| iSCSI | LIO targets driven from the iSCSI screens of Drive; in these screens, CHAP on a Host Group and snapshots of a LUN with a schedule | always, by `install.sh` | [features/iscsi](features/iscsi/README.md) |
| S3 | one Drive shared drive served over S3 and HTTPS by the `rclone` of the NAS; an S3 page in Drive | on request, by `s3-install.sh` | [features/s3](features/s3/README.md) |
| Kubernetes | an API that creates one LUN per volume, without a UniFi OS session and behind a token; a CSI driver that uses it; its Helm chart | on request, by hand; off by default | [features/kubernetes](features/kubernetes/README.md) |

![The iSCSI screen of UniFi Drive, listing two LUNs served by LIO](docs/images/drive-iscsi-luns.png)

*The iSCSI screen of Drive 4.7.13 on the test NAS: two LUNs, served by LIO.*

![The S3 page in Drive, at /drive/s3: the list of the buckets](docs/images/drive-s3-buckets.png)

*The S3 page added to Drive.*

## How it fits together

- One root service, `unas-iscsid`, answers the calls of the Drive interface. It listens on the loopback only: the nginx of UniFi OS authenticates each call with the UniFi OS session before it passes it on. The volume API for Kubernetes is the exception: it has a listener of its own and a token.
- nginx rules, put back after each nginx start, make Drive show its iSCSI screens, route their calls to the service, and append a loader to the main script of Drive. The loader adds the panels of the iSCSI screens and the S3 page.
- The data stays on the btrfs pool of the NAS: LUN images in a subvolume of their own, S3 objects in a Drive shared drive.
- What the installation changes on the NAS is listed in [docs/installation.md](docs/installation.md#what-the-installation-changes-on-the-nas).

More in [platform/README.md](platform/README.md).

## Repository layout

| Path | Content |
|---|---|
| `platform/` | what every feature needs: installation scripts, units of the service and of the nginx rules, the rule that loads the extension script, their tests |
| `features/iscsi/` | build of the kernel modules, boot scripts and units, nginx rules of the iSCSI screens, LIO helper, tests |
| `features/s3/` | installation scripts and unit of the S3 server, tests |
| `features/kubernetes/` | nginx rule of the volume API, CSI driver, Helm chart, example of a static volume |
| `server/` | `unas-iscsid`, in Go: one program for all the features, with the scripts it serves to Drive in `server/ext/` |
| `deploy.sh` | copies the files of `platform/nas` and of each `features/*/nas` to the NAS |
| `docs/` | installation guide, journal of the first installation, screenshots in `docs/images/` |
| `tools/` | helpers to inspect Go binaries |

In `platform/` and in each feature, `nas/` holds what is copied to the NAS and `tests/` holds the tests.

The files copied from the NAS (`from-unas/`), the build outputs (`out/`) and `platform/nas/settings.env` are not versioned.

The service, its directory on the NAS, its units and the nginx rules keep the name of the first feature (`unas-iscsid`, `/persistent/unas-iscsi`).

## Installation

[docs/installation.md](docs/installation.md) gives the requirements, the steps, the recovery, the uninstall, what to do after a firmware update, and the parameters. It installs the platform and iSCSI together. S3 and the volume API for Kubernetes are installed afterwards, from their own README.

## Tests

All tests run in disposable containers, from the root of the repository. Each command is next to what it tests:

| Tests of | Commands in |
|---|---|
| `unas-iscsid`, `install.sh`, `deploy.sh`, `nginx-apply.sh`, `uninstall.sh` | [platform/README.md](platform/README.md#tests) |
| the LIO helper, `create-lun-storage.sh` | [features/iscsi/README.md](features/iscsi/README.md#tests) |
| `s3-install.sh`, `s3-uninstall.sh`, the S3 server, the API of the S3 page | [features/s3/README.md](features/s3/README.md#tests) |
| the CSI driver, its Helm chart | [features/kubernetes/README.md](features/kubernetes/README.md#tests) |

## Documentation

- [docs/installation.md](docs/installation.md): compatibility, requirements, installation, parameters.
- [platform/README.md](platform/README.md): the service, the scripts and the nginx rules every feature shares.
- [features/iscsi/README.md](features/iscsi/README.md): iSCSI, CHAP, snapshots, and their [known limits](features/iscsi/README.md#known-limits).
- [features/s3/README.md](features/s3/README.md): the S3 server and the S3 page, and their [limits](features/s3/README.md#limits-of-the-s3-server).
- [features/kubernetes/README.md](features/kubernetes/README.md): the volume API; [features/kubernetes/chart/README.md](features/kubernetes/chart/README.md): installation and parameters of the CSI driver.
- [docs/plan-iscsi-targetcli.md](docs/plan-iscsi-targetcli.md): plan and journal of the first installation, phase by phase.
