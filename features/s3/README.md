# S3

An S3 server on a UNAS Pro, served from a UniFi Drive shared drive, and a page for it in the Drive interface. Optional. Paths are given from the root of the repository.

It needs the platform installed first: see [docs/installation.md](../../docs/installation.md).

## S3 server (optional)

Serves one UniFi Drive shared drive over S3 and HTTPS, for example as a backup target for a Kubernetes cluster. It uses the `rclone` binary Ubiquiti ships on the NAS (`/usr/sbin/rclone`, package `unifi-rclone`, version 1.74.4-DEV on the test NAS) through its `serve s3` command. Nothing is downloaded: the installation adds one systemd unit, one certificate and one file of key pairs. The iSCSI installation does not need it and ignores its settings. It is installed on its own, from the files `deploy.sh` copies.

Status: the two scripts are tested in containers, and the unit runs in a container under the same systemd version as the NAS (257) with rclone 1.74.4 (see [Tests](#tests)). It was installed once, on the test NAS, on 2026-12-24: what was checked there and what was not is at the end of [Limits](#limits-of-the-s3-server).

### How the S3 server works

- The buckets are the folders of the folder `buckets`, at the root of the shared drive. `s3-install.sh` creates this folder; nothing else of the shared drive is served. Each object is a plain file below its bucket, which Drive and SMB show in the folder `buckets`, with the group and permissions of their own files. A file written there by Drive or over SMB becomes an object within about five seconds.
- The server runs as `unifi-drive`, the user Drive runs as, and creates files `0660` and folders `0770`, as SMB does. It can write to the folder `buckets` of the shared drive of `S3_SHARE` and nowhere else.
- It mounts nothing. Its unit is ordered after `usd` and `unifi-drive`, and refuses to start when the Drive volume is not mounted or when the folder `buckets` no longer exists.
- HTTPS only, TLS 1.2 or later, on its own port, on every network interface. `s3-install.sh` creates one self-signed certificate for the addresses and names of `S3_HOSTS`. The clients are given this certificate and trust nothing else.
- A client signs its requests with a key pair (AWS signature version 4). The key pairs are in a root-only file that systemd reads; they never appear on a command line. They are in the environment of the server process, which root and the processes of Drive can read. Without any key pair rclone would serve everyone: the unit refuses to start instead.

### Install the S3 server

**1. Drive: create the shared drive**

Create a shared drive that will hold the buckets, for example `s3`. Its name must only use letters, digits, dots, dashes and underscores. A shared drive that already holds files can be used: only its folder `buckets` is served.

**2. Workstation: settings, then copy**

In `platform/nas/settings.env`, set `S3_SHARE` to the name of the shared drive and `S3_HOSTS` to the addresses and names the clients will use, for example `S3_HOSTS=192.168.1.106,unas.lan`. `S3_PORT` is `9000` in the example file. Then copy the files again:

```bash
./deploy.sh "$NAS"
```

**3. NAS: install and start**

```bash
ssh "$NAS" 'bash /persistent/unas-iscsi/s3-install.sh'
```

It checks its preconditions before changing anything: the settings, rclone, the Drive volume, the shared drive, the port. On the first run it creates the folder `buckets` at the root of the shared drive, as the user of Drive, then the certificate and one random key pair in `/persistent/unas-iscsi/s3/`. It then writes `unas-s3.service`, enables it, restarts it, and waits until the server answers. It prints where the key pair is, never the key pair.

**4. Workstation: get the certificate and a key pair**

```bash
ssh "$NAS" 'cat /persistent/unas-iscsi/s3/tls.crt' > unas-s3.crt
ssh "$NAS" 'cat /persistent/unas-iscsi/s3/auth.env'
```

The second command prints one line, `RCLONE_AUTH_KEY='"<access key id>,<secret access key>"'`.

### Example with the AWS CLI

```bash
export AWS_ACCESS_KEY_ID='<access key id>' AWS_SECRET_ACCESS_KEY='<secret access key>'
export AWS_CA_BUNDLE="$PWD/unas-s3.crt" AWS_DEFAULT_REGION=us-east-1
export AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
aws --endpoint-url https://192.168.1.106:9000 s3 mb s3://backups
aws --endpoint-url https://192.168.1.106:9000 s3 cp README.md s3://backups/README.md
aws --endpoint-url https://192.168.1.106:9000 s3 ls s3://backups
```

The folder `backups` now exists in the shared drive, with `README.md` in it. The address must be one of `S3_HOSTS`. The region can be any value. The test of the server runs these commands with the AWS CLI 2.23.6.

The two `CHECKSUM` variables are needed with the AWS CLI 2.23 or later: by default it adds a checksum trailer to every upload, which rclone refuses with `MissingContentLength`. Other recent AWS SDKs have the same two settings. The bucket goes in the path of the address, not in the host name (path-style addressing).

### More key pairs

Every key pair has full access to every bucket. To give each client its own, edit `/persistent/unas-iscsi/s3/auth.env` on the NAS and add pairs to its single line:

```
RCLONE_AUTH_KEY='"<id 1>,<secret 1>","<id 2>,<secret 2>"'
```

An id is 3 letters or digits or more, a secret 16 or more. Keep both kinds of quotes: rclone needs the double quotes, and systemd would remove them without the single quotes. Then run `s3-install.sh` again: it checks the file and restarts the server. Removing a pair the same way revokes it.

### Change the names, renew the certificate

`s3-install.sh` never replaces the certificate by itself, because every client holds a copy. When `S3_HOSTS` gains a name the certificate does not cover, or when the certificate expires (after ten years), the script stops and says so. Remove `tls.crt` and `tls.key` from `/persistent/unas-iscsi/s3/`, run the script again, and give the new certificate to every client.

### After a firmware update, with the S3 server

Not tested. `/etc` is expected to be reset and `/persistent` kept: run `s3-install.sh` again. It finds the certificate and the key pairs and keeps them. If the update changed rclone and it no longer serves S3 with the options of the unit, the script says so.

### Uninstall the S3 server

```bash
ssh "$NAS" 'bash /persistent/unas-iscsi/s3-uninstall.sh'
```

It stops the server and removes its unit, its certificate, its private key and its key pairs. The objects are never touched: they stay in the shared drive. A later `s3-install.sh` creates a new certificate and a new key pair.

To stop the server and keep the certificate and the key pairs:

```bash
ssh "$NAS" 'systemctl disable --now unas-s3.service'
```

### What the S3 server changes on the NAS

| Where | What |
|---|---|
| `/persistent/unas-iscsi/s3/` | `tls.crt`, `tls.key` and `auth.env`, readable by root only |
| `/etc/systemd/system/` | `unas-s3.service` and the link that enables it |
| the shared drive of `S3_SHARE` | the folders and files the S3 clients write |
| network | one more open port, `S3_PORT` |

### Limits of the S3 server

rclone marks `serve s3` as experimental. The figures below were measured in the test container with rclone 1.74.4, not on the NAS.

- **An object sent in several parts is held in memory.** rclone keeps every part in memory, then a second copy to assemble them: a 300 MiB object sent in 8 MiB parts took 663 MiB. The unit limits the server to 2 GiB, without swap. At the same ratio an object sent in parts cannot exceed roughly 900 MiB, less when several are sent at once. Past the limit the kernel stops the server, systemd restarts it five seconds later, the uploads in progress fail, and nothing partial is left in the bucket. An object sent in one request is written as it arrives (about 60 MiB of memory for 300 MiB). Keep the objects a client sends in parts well below this size. To change the limit, edit `MemoryMax` in `nas/units/unas-s3.service`, then run `deploy.sh` and `s3-install.sh` again.
- **No versioning, no object lock, no retention, no lifecycle rule.** A client that needs immutable backups cannot get them here. rclone implements the bucket and object operations listed in its documentation of `serve s3`, and answers `Unimplemented` to the rest.
- **One level of access.** Every key pair reads, writes and deletes everything in the folder `buckets`. There is no bucket policy, no ACL, no read-only key.
- **No ETag in the listings.** The unit turns it off (`--etag-hash=`): with the default of rclone, listing a folder reads every object of it entirely the first time (300 MiB read to list one 300 MiB object). An upload still returns the MD5 of what was received. A client that relies on the ETag of a listing or of `HeadObject` gets an empty one.
- **Metadata are kept in memory only**, according to the documentation of rclone: the content type and the user metadata of an object are lost when the server restarts. The modification time is kept.
- Files placed directly in the folder `buckets`, outside any bucket, are not visible over S3. Deleting the last object of a folder removes the folder. Creating a bucket whose name is shorter than 3 characters is refused.
- rclone deletes the file of an object directly: an object deleted over S3 does not go to the recycle bin of Drive.
- The certificate is self-signed: each client must be given it.
- The server listens on every network interface, like the iSCSI portal.

Checked on the test NAS (UniFi OS 6.0.20, Drive 4.7.13, rclone 1.74.4-DEV): `s3-install.sh` on a shared drive that already held folders, the folder `buckets` created, the unit started under the systemd of the NAS with its certificate handed over by systemd (`LoadCredential`), HTTPS trusted with the certificate under both names of `S3_HOSTS`, a signed listing accepted, a wrong secret and an unsigned request refused, a bucket created from the S3 page.

Not verified on a NAS:

- the start of the unit at boot, after `usd` and Drive: the NAS was not restarted since;
- an upload, a download and a removal by an S3 client;
- how Drive reacts to files created and deleted in a shared drive by another program than itself or SMB: index, search, quotas, snapshots;
- pool operations in Drive (eject, RAID change) while the server runs: it keeps the shared drive in use;
- throughput.

## S3 page in Drive

Drive has no screen for S3. When the [S3 server](#s3-server-optional) is set up, this repository adds one, without modifying any Ubiquiti file: an "S3" entry in the navigation rail, next to iSCSI, and a page in the layout of the iSCSI screen.

| Address | Shows |
|---|---|
| `/drive/s3` | the buckets, with their number of objects, their size and their folder in Drive; "Create Bucket" |
| `/drive/s3/<bucket>/` | the folders and objects of a bucket; upload, new folder, download, delete; a card with the size of the bucket and the endpoint, bucket name and access key to copy |
| `/drive/s3/<bucket>/<folder>/` | the same, inside a folder; each part of the address is percent-encoded |

![The S3 page in Drive, at /drive/s3: the list of the buckets](../../docs/images/drive-s3-buckets.png)

*`/drive/s3`: the buckets, with the S3 entry in the rail on the left.*

![The view of a bucket, with its objects and the card of the values a client needs](../../docs/images/drive-s3-bucket.png)

*`/drive/s3/test/`: the objects of a bucket and its card. The access key is masked in this capture.*

"Connection Details", in the left column, opens a panel with the state of the server, the endpoints, the key IDs and the certificate to download. The page never shows a secret key: `unas-iscsid` does not send one.

### How the S3 page works

1. `server/ext/drive.js` loads `server/ext/s3.js`, a script of its own that `unas-iscsid` serves behind the UniFi OS session.
2. `unas-iscsid` answers the calls of the page as an S3 client of the local server: it signs each call with the first key pair of `/persistent/unas-iscsi/s3/auth.env` and trusts only `/persistent/unas-iscsi/s3/tls.crt`. rclone stays the only program that writes in the shared drive.
3. Drive has no route for `/drive/s3` and sends the browser to its dashboard when it sees such an address. Two rules of `platform/nas/nginx/shared-runnable-iscsi-ext.conf` prevent that:
   - the loader sets a guard before Drive starts. While the address is one of the S3 page, the guard keeps the history events (`popstate`, and the `pushstate` and `replacestate` events that UniFi OS adds) from Drive. Without the guard, `s3.js` adds nothing and says so in the console of the browser;
   - a reload or a link asks nginx for `/drive/s3/...`: nginx answers with a redirect to `/drive/iscsi/luns` and carries the address in the fragment. The page takes it back once Drive is up.

The entry is a copy of the iSCSI entry of the rail, found by the names Drive gives to the parts of its rail (`NavigationRoot`, `NavigationEntry`, a child with the role `link` and the label `iSCSI`). When Drive draws its rail differently, no entry is added and Drive is left as it is.

| Call | Role |
|---|---|
| `GET /api/v2/iscsi/ext/s3.js` | the script of the page |
| `GET /api/v2/iscsi/ext/s3/status` | state of the server (`running`, `stopped`, `not_installed`, `not_configured`, `error`), shared drive, folder of the buckets, endpoints, key IDs, end of validity of the certificate |
| `GET /api/v2/iscsi/ext/s3/certificate` | the certificate of the server |
| `GET`, `POST /api/v2/iscsi/ext/s3/buckets` | list the buckets; create one, `{"name"}` |
| `DELETE /api/v2/iscsi/ext/s3/buckets/{bucket}?expect=N` | delete a bucket and its N objects |
| `GET /api/v2/iscsi/ext/s3/buckets/{bucket}/objects?prefix=&token=` | one page of a folder: its folders, up to 1000 objects, the token of the next page |
| `DELETE /api/v2/iscsi/ext/s3/buckets/{bucket}/objects?prefix=&expect=N` | delete a folder and its N objects |
| `GET /api/v2/iscsi/ext/s3/buckets/{bucket}/usage?prefix=` | number and size of the objects below a prefix |
| `GET /api/v2/iscsi/ext/s3/buckets/{bucket}/exists?key=` | whether an object exists |
| `GET`, `PUT`, `DELETE /api/v2/iscsi/ext/s3/buckets/{bucket}/object?key=` | download, upload or delete one object |

Every call needs an allowed role, reading included: listing and downloading objects is access to data. A change also needs the CSRF token of the session and is recorded, with the bucket and the object, never with a secret.

### Limits of the S3 page

- A bucket name has 3 to 63 lower-case letters, digits or dashes. A folder created in Drive with another name is listed with a grey dot: some S3 clients refuse it.
- An upload is one object of at most 1 GiB, the largest body nginx accepts. Use an S3 client for more.
- A bucket or a folder is deleted from the page only when it holds at most 1000 objects, after its name is typed. `expect` is the number of objects the user was shown: the service refuses when it has changed.
- A size is measured for at most 5 seconds and 50 000 objects; above that the page says "More than".
- A folder exists only while it holds an object: "New Folder" creates nothing until an object is uploaded into it.
- A download is always sent as a file to save, so that an object can never run as a page of the NAS.
- The guard of the history events and the redirect were checked against a stand-in for Drive built from its 4.7.13 scripts, and the redirect on the NAS with `curl`. In a real Drive 4.7.13 session on the test NAS, the entry, the page, the creation of a bucket and its view were used from the entry of the rail. Not checked there: a link to `/drive/s3/...` opened before the UniFi OS login, the back and forward buttons, Safari.

## Files

| Path, under `features/s3/` | Role |
|---|---|
| `nas/s3-install.sh` | installs and starts the S3 server |
| `nas/s3-uninstall.sh` | removes the S3 server and keeps the objects |
| `nas/units/unas-s3.service` | unit of the server, a template filled in by `s3-install.sh` |
| `tests/` | tests of the two scripts, of the server and of the API of the page |

The API of the page and its script are part of `unas-iscsid`, in `server/` (`s3.go`, `ext/s3.js`). The rules that keep the `/drive/s3` addresses are in `platform/nas/nginx/shared-runnable-iscsi-ext.conf`.

## Tests

All tests run in disposable containers, from the root of the repository.

`s3-install.sh` and `s3-uninstall.sh`, against fake system commands and the real `openssl`:

```bash
docker run --rm -v "$PWD:/repo:ro" debian:trixie bash /repo/features/s3/tests/test-s3-install.sh
```

```bash
docker run --rm -v "$PWD:/repo:ro" debian:trixie bash /repo/features/s3/tests/test-s3-uninstall.sh
```

The S3 server itself. The container plays the NAS: a real systemd runs the unit installed by `s3-install.sh`, with the rclone release of the NAS, and the AWS CLI and rclone talk to it. The first command builds the image, the second needs a privileged container:

```bash
docker build -q -t unas-s3-test -f features/s3/tests/s3-server.Dockerfile features/s3/tests
```

```bash
docker run --rm --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock -v "$PWD:/repo:ro" unas-s3-test bash /repo/features/s3/tests/test-s3-server.sh
```

The API of the S3 page. `unas-iscsid`, built from `server/`, talks to the rclone release of the NAS, started with the options of `unas-s3.service`; `curl` plays nginx and the page. The first command builds the image:

```bash
docker build -q -t unas-s3-page-test -f features/s3/tests/s3-page.Dockerfile features/s3/tests
```

```bash
docker run --rm -v "$PWD:/repo:ro" unas-s3-page-test bash /repo/features/s3/tests/test-s3-page.sh
```
