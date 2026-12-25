# S3

An S3 server on a UNAS Pro, served from a UniFi Drive shared drive, with a page for it in Drive. Optional. It needs the kit installed first: see [docs/installation.md](../../docs/installation.md).

![The S3 page in Drive, at /drive/s3: the list of the buckets](../../docs/images/drive-s3-buckets.png)

## What it does

- Serves the folder `buckets` of one Drive shared drive over S3 and HTTPS, with the `rclone` Ubiquiti ships on the NAS (`rclone serve s3`). Nothing is downloaded.
- A bucket is a folder of `buckets`. An object is a plain file, which Drive and SMB show too.
- A client connects with a key pair (AWS signature version 4), on a port of its own (9000 by default), and trusts the self-signed certificate of the server.
- Adds an "S3" page to Drive, at `/drive/s3`: buckets, folders and objects, upload, download and deletion, and the values a client needs.

## How to use it

### Install

**1. Drive: create the shared drive** that will hold the buckets, for example `s3`. Its name only uses letters, digits, dots, dashes and underscores. A shared drive that already holds files can be used: only its folder `buckets` is served.

**2. Workstation: settings, then copy.** In `platform/nas/settings.env`, set `S3_SHARE` to the name of the shared drive and `S3_HOSTS` to the addresses and names the clients will use, for example `S3_HOSTS=192.168.1.106,unas.lan`. The certificate is made for them. `S3_PORT` is `9000` in the example file.

```bash
./deploy.sh "$NAS"
```

**3. NAS: install and start.** The script checks its preconditions, creates the folder `buckets`, the certificate and one random key pair, then starts `unas-s3.service`.

```bash
ssh "$NAS" 'bash /persistent/unas-iscsi/s3-install.sh'
```

**4. Workstation: get the certificate and a key pair.** The second command prints one line, `RCLONE_AUTH_KEY='"<access key id>,<secret access key>"'`.

```bash
ssh "$NAS" 'cat /persistent/unas-iscsi/s3/tls.crt' > unas-s3.crt
ssh "$NAS" 'cat /persistent/unas-iscsi/s3/auth.env'
```

### Connect a client

With the AWS CLI:

```bash
export AWS_ACCESS_KEY_ID='<access key id>' AWS_SECRET_ACCESS_KEY='<secret access key>'
export AWS_CA_BUNDLE="$PWD/unas-s3.crt" AWS_DEFAULT_REGION=us-east-1
export AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
aws --endpoint-url https://192.168.1.106:9000 s3 mb s3://backups
aws --endpoint-url https://192.168.1.106:9000 s3 cp README.md s3://backups/README.md
aws --endpoint-url https://192.168.1.106:9000 s3 ls s3://backups
```

- The address is one of `S3_HOSTS`. The region can be any value.
- The bucket goes in the path of the address, not in the host name (path-style addressing).
- The two `CHECKSUM` variables are needed with the AWS CLI 2.23 or later, and have their equivalent in other recent AWS SDKs. Without them rclone refuses the uploads with `MissingContentLength`.

### Use the page

| Address | Shows |
|---|---|
| `/drive/s3` | the buckets, with their number of objects and their size; "Create Bucket" |
| `/drive/s3/<bucket>/` | the folders and objects of a bucket, in a table like the file page of Drive; upload, new folder, download, deletion of one or several, copy of an object key; in the side panel, the endpoint, the bucket name and the access key to copy |

![The page of a bucket: its objects in a table and, in the side panel, the bucket and its connection details](../../docs/images/drive-s3-bucket-files.png)

![The menu of an object, with "Download", "Copy Key" and "Delete", and the side panel of the checked object](../../docs/images/drive-s3-object-menu.png)

"Connection Details" gives the state of the server, the endpoints, the key IDs and the certificate to download.

### Maintain

| To | Do |
|---|---|
| add or revoke a key pair | edit `/persistent/unas-iscsi/s3/auth.env` on the NAS: `RCLONE_AUTH_KEY='"<id 1>,<secret 1>","<id 2>,<secret 2>"'`, an id of 3 letters or digits or more, a secret of 16 or more. Keep both kinds of quotes. Then run `s3-install.sh` again |
| change the names, or renew the certificate after ten years | remove `tls.crt` and `tls.key` from `/persistent/unas-iscsi/s3/`, run `s3-install.sh` again, give the new certificate to every client |
| recover after a firmware update | run `s3-install.sh` again: it keeps the certificate and the key pairs. Experimental |
| stop the server and keep its certificate and key pairs | `systemctl disable --now unas-s3.service` |
| uninstall | `ssh "$NAS" 'bash /persistent/unas-iscsi/s3-uninstall.sh'`: removes the unit, the certificate and the key pairs. The objects stay in the shared drive |

## Warnings and recommendations

Security:

- Every key pair reads, writes and deletes everything in `buckets`: there is no bucket policy and no read-only key. Give each client its own pair, so that it can be revoked.
- The server listens on every network interface.
- The certificate is self-signed: give it to each client instead of turning the verification off.
- The key pairs are in a root-only file and in the environment of the server process, which the processes of Drive can read. The page never shows a secret key.

Data:

- An object deleted over S3 does not go to the recycle bin of Drive.
- No versioning, no object lock, no retention, no lifecycle rule: immutable backups are not possible.
- An object sent in several parts is held in memory, about twice its size. The server is limited to 2 GiB and restarts beyond: keep such objects below about 900 MiB. An object sent in one request is written as it arrives. To change the limit, edit `MemoryMax` in `features/s3/nas/units/unas-s3.service`, then run `deploy.sh` and `s3-install.sh` again.
- From the page, an upload is one object of at most 1 GiB. Use an S3 client for more.
- The content type and the user metadata of an object are lost when the server restarts.

Limits:

- rclone marks `serve s3` as experimental.
- The listings and `HeadObject` return an empty ETag.
- A bucket name has 3 to 63 lower-case letters, digits or dashes.
- From the page, a bucket or a folder is deleted only when it holds at most 1000 objects.
- A folder exists only while it holds an object. A file placed directly in `buckets`, outside a bucket, is not visible over S3.
- Drive is not told about the files S3 clients create and delete: its index, its search, its quotas and its snapshots may not follow them.
- Pool operations in Drive (eject, RAID change) while the server runs are not supported.

## Reference

API of the page, under `/proxy/drive/api/v2/iscsi/ext/s3/`. Every call needs an allowed role, reading included; a change also needs the CSRF token.

| Route | Methods |
|---|---|
| `status`, `certificate` | `GET` |
| `buckets` | `GET`; `POST` with `{"name"}` |
| `buckets/{bucket}?expect=N` | `DELETE` a bucket and its N objects |
| `buckets/{bucket}/objects?prefix=&token=` | `GET` one page of a folder; `DELETE` with `expect=N` |
| `buckets/{bucket}/usage?prefix=` | `GET` the number and size of the objects |
| `buckets/{bucket}/exists?key=` | `GET` |
| `buckets/{bucket}/object?key=` | `GET`, `PUT`, `DELETE` one object |

Tests, in disposable containers, from the root of the repository:

```bash
# s3-install.sh and s3-uninstall.sh
docker run --rm -v "$PWD:/repo:ro" debian:trixie bash /repo/features/s3/tests/test-s3-install.sh
docker run --rm -v "$PWD:/repo:ro" debian:trixie bash /repo/features/s3/tests/test-s3-uninstall.sh

# The server, under a real systemd, with the rclone release of the NAS
docker build -q -t unas-s3-test -f features/s3/tests/s3-server.Dockerfile features/s3/tests
docker run --rm --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock -v "$PWD:/repo:ro" unas-s3-test bash /repo/features/s3/tests/test-s3-server.sh

# The API of the page, against a real rclone
docker build -q -t unas-s3-page-test -f features/s3/tests/s3-page.Dockerfile features/s3/tests
docker run --rm -v "$PWD:/repo:ro" unas-s3-page-test bash /repo/features/s3/tests/test-s3-page.sh
```
