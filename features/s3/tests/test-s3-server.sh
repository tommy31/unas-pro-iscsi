#!/bin/bash
# Test the S3 server for real. The container plays the NAS: a real systemd runs the unit installed by the
# unmodified s3-install.sh, with the rclone release the NAS ships, and S3 clients talk to it over HTTPS.
# Usage, from the root of the repository (systemd needs a privileged container; it is disposable):
#   docker build -q -t unas-s3-test -f features/s3/tests/s3-server.Dockerfile features/s3/tests
#   docker run --rm --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock -v "$PWD:/repo:ro" unas-s3-test bash /repo/features/s3/tests/test-s3-server.sh
# The script starts as the first process of the container and hands over to systemd, which runs it again as a
# unit (argument "run") and ends the container with its status.
set -uo pipefail

SELF=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
NAS=$(dirname "$SELF")/../nas
LOG=/var/log/s3-test.log
UUID=11111111-2222-3333-4444-555555555555
BASE=/persistent/unas-iscsi
S3DIR=$BASE/s3
UNIT=unas-s3.service
UNITDIR=/etc/systemd/system
DROPIN=$UNITDIR/$UNIT.d/test-memory.conf
VOLUME=/volume/$UUID
SHARES=$VOLUME/.srv/.unifi-drive
SHARE=$SHARES/s3/.data
# The folder of the buckets, that s3-install.sh creates at the root of the shared drive.
DATA=$SHARE/buckets
PORT=9000
ENDPOINT=https://unas.test:$PORT
# Size of the object sent in parts, and the memory limit that must stop a server holding it in memory.
BIG_MIB=300
SMALL_LIMIT=256M
failures=0

# Report one expectation and count it when it fails.
check() {
    local label=$1
    shift
    if "$@"; then
        echo "ok   $label"
    else
        echo "FAIL $label"
        failures=$((failures + 1))
    fi
}

# Hand over to systemd, which runs the checks as a unit and ends the container with their status.
boot() {
    [ $$ -eq 1 ] || { echo "run as the command of a disposable container (see the header)"; exit 2; }
    cat > "$UNITDIR/s3-test.service" <<UNIT
[Unit]
Description=Checks of the S3 server
After=basic.target

[Service]
Type=oneshot
TimeoutStartSec=900
StandardOutput=append:$LOG
StandardError=append:$LOG
ExecStart=/bin/bash $SELF run
# A check that was killed has no numeric status. The pause lets the relay print the last lines.
ExecStopPost=/bin/sh -c 'sleep 1; case "\$\$EXIT_STATUS" in ""|*[!0-9]*) systemctl exit 1 ;; *) systemctl exit "\$\$EXIT_STATUS" ;; esac'
UNIT
    mkdir -p "$UNITDIR/multi-user.target.wants"
    ln -s ../s3-test.service "$UNITDIR/multi-user.target.wants/s3-test.service"
    : > "$LOG"
    # On a real host systemd shares the mounts between namespaces, which the credentials of a unit rely on.
    # In a container it leaves that to the container manager, and Docker does not do it.
    mount --make-rshared / || { echo "cannot share the mounts: is the container privileged?"; exit 2; }
    # systemd closes the output of the container: this relay keeps printing what the checks write.
    tail -n +1 -f "$LOG" &
    exec /lib/systemd/systemd --log-target=null
}

# Make the container look like the NAS after deploy.sh: the Drive user, a mounted Drive volume holding two
# shared drives, and /persistent/unas-iscsi reserved to root with the scripts, the unit and the settings.
prepare_nas() {
    useradd --system --uid 988 --user-group --no-create-home --shell /usr/sbin/nologin unifi-drive || return 1
    mkdir -p /pool "$VOLUME" && mount --bind /pool "$VOLUME" || return 1
    install -d -o 988 -g 988 -m 0755 "$VOLUME/.srv" "$SHARES" || return 1
    install -d -o 988 -g 988 -m 0750 "$SHARES/s3" "$SHARES/other" || return 1
    install -d -o 988 -g 988 -m 0770 "$SHARE" "$SHARES/other/.data" || return 1
    install -d -m 0700 "$BASE" && cp -R "$NAS/s3-install.sh" "$NAS/s3-uninstall.sh" "$NAS/units" "$BASE/" || return 1
    printf 'POOL_UUID=%s\nS3_SHARE=s3\nS3_PORT=%s\nS3_HOSTS=127.0.0.1,unas.test\n' "$UUID" "$PORT" > "$BASE/settings.env" || return 1
    echo "127.0.0.1 unas.test" >> /etc/hosts
}

# Read the first key pair into the variables the AWS CLI uses. Nothing is printed.
load_key_pair() {
    local pair
    pair=$(sed -n "s/^RCLONE_AUTH_KEY='\"\([^\"]*\)\".*/\1/p" "$S3DIR/auth.env")
    export AWS_ACCESS_KEY_ID=${pair%%,*} AWS_SECRET_ACCESS_KEY=${pair#*,}
}

# Run the AWS CLI against the server.
s3() { aws --endpoint-url "$ENDPOINT" "$@"; }

# Tell whether the command fails with an output naming the given text.
refused_with() {
    local text=$1 output
    shift
    output=$("$@" 2>&1) && return 1
    [[ "$output" == *"$text"* ]]
}

# Tell whether the server answers over HTTPS, within the given number of seconds.
answers_within() {
    local tries=0
    until curl -sS -o /dev/null --max-time 2 --cacert "$S3DIR/tls.crt" "$ENDPOINT/" 2>/dev/null; do
        tries=$((tries + 1))
        [ "$tries" -lt "$1" ] || return 1
        sleep 1
    done
}

# Tell whether the server, started again, answers. Show the state of the unit when systemd cannot start it.
restarts_and_answers() {
    # The checks start the unit more often than systemd allows in ten seconds: forget the earlier starts.
    systemctl reset-failed "$UNIT" 2> /dev/null
    if ! systemctl restart "$UNIT" 2> /dev/null; then
        systemctl status "$UNIT" --no-pager 2>&1 | sed -n 3,10p
        return 1
    fi
    answers_within 20
}

# Tell whether nothing listens on the S3 port.
port_closed() { [ -z "$(ss -Hltn "sport = :$PORT")" ]; }

# Print the process identifier of the server.
server_pid() { systemctl show -p MainPID --value "$UNIT"; }

# Tell whether the path has this owner, group and octal mode, given as "uid:gid mode".
owned_as() { [ "$(stat -c '%u:%g %a' "$1" 2>/dev/null)" = "$2" ]; }

# Tell whether both files hold the same bytes.
same_content() { [ "$(sha256sum < "$1")" = "$(sha256sum < "$2")" ]; }

# Tell whether the bucket listing shows the key, within ten seconds: the server caches a folder for five.
listed_within_ten_seconds() {
    local tries=0 keys
    until keys=$(s3 s3api list-objects-v2 --bucket "$1" --query 'Contents[].Key' --output text 2>/dev/null) \
        && [[ $'\t'"$keys"$'\t' == *$'\t'"$2"$'\t'* ]]; do
        tries=$((tries + 1))
        [ "$tries" -lt 10 ] || return 1
        sleep 1
    done
}

# Tell whether a TLS client limited to this protocol version is refused by the server itself.
refused_tls() {
    local output
    output=$(openssl s_client -connect "127.0.0.1:$PORT" "$1" -cipher 'DEFAULT@SECLEVEL=0' < /dev/null 2>&1)
    [[ "$output" == *"alert protocol version"* ]]
}

# Tell whether Python, whose default TLS settings are strict, trusts the server with the certificate alone.
python_trusts() {
    python3 - "$S3DIR/tls.crt" "$PORT" <<'PY'
import socket, ssl, sys
context = ssl.create_default_context(cafile=sys.argv[1])
with socket.create_connection(("127.0.0.1", int(sys.argv[2])), timeout=5) as plain:
    with context.wrap_socket(plain, server_hostname="unas.test") as tls:
        sys.exit(0 if tls.version() in ("TLSv1.2", "TLSv1.3") else 1)
PY
}

# Run rclone as an S3 client: a Go program, with another TLS library than the AWS CLI.
rclone_client() {
    RCLONE_CONFIG_NAS_TYPE=s3 RCLONE_CONFIG_NAS_PROVIDER=Rclone RCLONE_CONFIG_NAS_ENDPOINT=$ENDPOINT \
        RCLONE_CONFIG_NAS_ACCESS_KEY_ID=$AWS_ACCESS_KEY_ID RCLONE_CONFIG_NAS_SECRET_ACCESS_KEY=$AWS_SECRET_ACCESS_KEY \
        rclone --config /notfound --ca-cert "$S3DIR/tls.crt" --retries 1 --low-level-retries 1 "$@" 2>/dev/null
}

# Run a command as the Drive user inside the file system view of the server.
as_server() { nsenter --target "$(server_pid)" --mount --setgid 988 --setuid 988 -- "$@" 2>/dev/null; }

# Print how many processes the kernel has killed for their memory among the services of systemd.
memory_kills() { awk '$1 == "oom_kill" { print $2 }' /sys/fs/cgroup/system.slice/memory.events; }

# Run a command without its output.
quiet() { "$@" > /dev/null 2>&1; }

# Print how many bytes the server has read since its start, from files and from the network.
server_read_bytes() { awk '$1 == "rchar:" { print $2 }' "/proc/$(server_pid)/io"; }

# Print the highest resident memory of the server since its start, in MiB.
server_peak_mib() { awk '/^VmHWM:/ { print int($2 / 1024) }' "/proc/$(server_pid)/status"; }

# Install, then check the server from its process down to the files it writes.
run() {
    local secret big=/var/tmp/big.bin back=/var/tmp/back.bin peak kills read_before read_mib

    prepare_nas || { echo "cannot prepare the container: is it privileged?"; return 2; }
    export AWS_CA_BUNDLE=$S3DIR/tls.crt AWS_DEFAULT_REGION=us-east-1 AWS_MAX_ATTEMPTS=1 AWS_EC2_METADATA_DISABLED=true
    # Recent AWS clients add a checksum trailer to each upload by default, which rclone refuses.
    export AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
    head -c $((BIG_MIB * 1048576)) /dev/urandom > "$big"

    echo "== s3-install.sh on the NAS, under a real systemd"
    bash "$BASE/s3-install.sh" > /var/tmp/install.out 2>&1
    check "exit status 0" test $? -eq 0
    load_key_pair
    secret=$AWS_SECRET_ACCESS_KEY
    check "systemd finds nothing to say about the unit" test -z "$(systemd-analyze verify "$UNITDIR/$UNIT" 2>&1)"
    check "service active and enabled" test "$(systemctl is-active "$UNIT") $(systemctl is-enabled "$UNIT")" = "active enabled"
    check "server runs as the Drive user" test "$(ps -o user= -p "$(server_pid)")" = unifi-drive
    check "no secret on the command line of the server" test "$(tr '\0' ' ' < "/proc/$(server_pid)/cmdline" | grep -c "$secret")" = 0
    check "systemd handed rclone the key pair still in its quotes" test "$(tr '\0' '\n' < "/proc/$(server_pid)/environ" | grep -c '^RCLONE_AUTH_KEY="[^"]*,[^"]*"$')" = 1
    check "secret not printed by the install script" test "$(grep -c "$secret" /var/tmp/install.out)" = 0
    check "listens on every address" test -n "$(ss -Hltn "sport = :$PORT" | grep -E '(\*|\[::\]):'"$PORT")"
    check "server sees the certificate, not the directory reserved to root" as_server test -r "/run/credentials/$UNIT/tls.crt" -a ! -r "$S3DIR/auth.env"
    check "folder of the buckets created at the root of the shared drive, as Drive creates a folder" owned_as "$DATA" "988:988 770"
    check "server can write to the folder of the buckets" as_server touch "$DATA/write-check"
    check "server cannot write to the rest of the shared drive" test "$(as_server touch "$SHARE/write-check"; echo $?)" != 0
    check "server cannot write to another shared drive" test "$(as_server touch "$SHARES/other/.data/write-check"; echo $?)" != 0
    as_server unlink "$DATA/write-check"

    echo "== HTTPS"
    check "trusted with the generated certificate, by address" curl -sS -o /dev/null --cacert "$S3DIR/tls.crt" "https://127.0.0.1:$PORT/"
    check "trusted with the generated certificate, by name" curl -sS -o /dev/null --cacert "$S3DIR/tls.crt" "$ENDPOINT/"
    check "not trusted without the certificate" test "$(curl -sS -o /dev/null "$ENDPOINT/" 2>/dev/null; echo $?)" = 60
    check "not trusted under a name absent from S3_HOSTS" test "$(curl -sS -o /dev/null --cacert "$S3DIR/tls.crt" "https://localhost:$PORT/" 2>/dev/null; echo $?)" = 60
    check "plain HTTP refused" test "$(curl -sS "http://127.0.0.1:$PORT/" 2>/dev/null | grep -c 'HTTP request to an HTTPS server')" = 1
    check "TLS 1.1 refused by the server" refused_tls -tls1_1
    check "TLS 1.2 accepted" test "$(refused_tls -tls1_2; echo $?)" = 1
    check "trusted by Python with its strict defaults" python_trusts

    echo "== key pairs"
    check "right key pair: bucket created" quiet s3 s3 mb s3://backups
    check "bucket is a folder of the folder of the buckets, as Drive creates them" owned_as "$DATA/backups" "988:988 770"
    check "wrong secret refused" refused_with SignatureDoesNotMatch env AWS_SECRET_ACCESS_KEY="$(openssl rand -hex 20)" aws --endpoint-url "$ENDPOINT" s3 ls
    check "unknown key refused" refused_with InvalidAccessKeyId env AWS_ACCESS_KEY_ID=UNKNOWNKEY0000000000 aws --endpoint-url "$ENDPOINT" s3 ls
    check "unsigned request refused" refused_with UnsupportedAlgorithm aws --endpoint-url "$ENDPOINT" --no-sign-request s3 ls

    echo "== objects"
    echo "hello from S3" > /var/tmp/hello.txt
    check "put" s3 s3 cp /var/tmp/hello.txt s3://backups/a/b/hello.txt --only-show-errors
    check "object is a plain file, written like a file of SMB" owned_as "$DATA/backups/a/b/hello.txt" "988:988 660"
    check "its folders too" owned_as "$DATA/backups/a/b" "988:988 770"
    check "file holds the bytes sent" cmp -s /var/tmp/hello.txt "$DATA/backups/a/b/hello.txt"
    check "list" listed_within_ten_seconds backups a/b/hello.txt
    check "head gives the size" test "$(s3 s3api head-object --bucket backups --key a/b/hello.txt --query ContentLength --output text)" = 14
    check "get" s3 s3 cp s3://backups/a/b/hello.txt "$back" --only-show-errors
    check "get returns the bytes sent" cmp -s /var/tmp/hello.txt "$back"
    check "delete" s3 s3 rm s3://backups/a/b/hello.txt --only-show-errors
    check "file and emptied folders gone, bucket kept" test ! -e "$DATA/backups/a" -a -d "$DATA/backups"
    check "known limit: the default checksum trailer of recent AWS clients is refused" refused_with MissingContentLength \
        env AWS_REQUEST_CHECKSUM_CALCULATION=when_supported aws --endpoint-url "$ENDPOINT" s3 cp /var/tmp/hello.txt s3://backups/trailer.txt --only-show-errors
    check "second client, rclone: lists the bucket" test "$(rclone_client lsf nas: | tr -d '\n')" = backups/
    check "second client, rclone: put and get" test "$(rclone_client copyto /var/tmp/hello.txt nas:backups/rclone.txt && rclone_client cat nas:backups/rclone.txt)" = "hello from S3"

    echo "== files written outside S3, as over SMB"
    install -d -o 977 -g 988 -m 0770 "$DATA/from-smb"
    install -o 977 -g 988 -m 0660 /var/tmp/hello.txt "$DATA/from-smb/note.txt"
    install -o 977 -g 988 -m 0660 /var/tmp/hello.txt "$DATA/root-file.txt"
    install -d -o 977 -g 988 -m 0770 "$SHARE/photos"
    install -o 977 -g 988 -m 0660 /var/tmp/hello.txt "$SHARE/photos/picture.txt"
    check "file visible as an object within ten seconds" listed_within_ten_seconds from-smb note.txt
    check "its folder is a bucket; a file beside the buckets and a folder of the shared drive outside them are not" test "$(s3 s3api list-buckets --query 'Buckets[].Name' --output text | tr '\t' '\n' | sort | tr '\n' ' ')" = "backups from-smb "
    check "object readable" test "$(s3 s3 cp s3://from-smb/note.txt - 2>/dev/null)" = "hello from S3"
    check "object deletable" s3 s3 rm s3://from-smb/note.txt --only-show-errors
    check "file gone from the shared drive" test ! -e "$DATA/from-smb/note.txt"

    echo "== object of $BIG_MIB MiB sent in parts of 8 MiB, under the memory limit of the unit"
    check "server restarted, to measure its memory from zero" restarts_and_answers
    check "multipart upload" s3 s3 cp "$big" s3://backups/big.bin --only-show-errors
    peak=$(server_peak_mib)
    echo "     memory of the server at its highest: $peak MiB, limit of the unit $(($(systemctl show -p MemoryMax --value "$UNIT") / 1048576)) MiB"
    check "file holds the bytes sent" same_content "$big" "$DATA/backups/big.bin"
    check "file written like a file of SMB" owned_as "$DATA/backups/big.bin" "988:988 660"
    check "known limit: the parts were held in memory (more than the object size)" test "$peak" -gt "$BIG_MIB"
    check "server restarted, to forget what it knows of the object" restarts_and_answers
    read_before=$(server_read_bytes)
    check "listing" listed_within_ten_seconds backups big.bin
    read_mib=$((($(server_read_bytes) - read_before) / 1048576))
    echo "     read by the server to list the bucket: $read_mib MiB"
    check "the listing did not read the object" test "$read_mib" -lt 1
    read_before=$(server_read_bytes)
    check "download in ranges" s3 s3 cp s3://backups/big.bin "$back" --only-show-errors
    read_mib=$((($(server_read_bytes) - read_before) / 1048576))
    check "download returns the bytes sent" same_content "$big" "$back"
    echo "     read by the server for the download: $read_mib MiB, memory at its highest: $(server_peak_mib) MiB"
    check "the download read the object once" test "$read_mib" -lt $((BIG_MIB * 11 / 10))

    echo "== same object sent in one request"
    printf '[default]\ns3 =\n    multipart_threshold = 1GB\n' > /var/tmp/one-request.cfg
    check "server restarted" restarts_and_answers
    check "upload in one request" env AWS_CONFIG_FILE=/var/tmp/one-request.cfg aws --endpoint-url "$ENDPOINT" s3 cp "$big" s3://backups/big-one.bin --only-show-errors
    peak=$(server_peak_mib)
    echo "     memory of the server at its highest: $peak MiB"
    check "file holds the bytes sent" same_content "$big" "$DATA/backups/big-one.bin"
    check "the object went to the disk as it arrived (less memory than its size)" test "$peak" -lt "$BIG_MIB"

    echo "== upload in parts again, with the memory limit lowered to $SMALL_LIMIT"
    mkdir -p "$(dirname "$DROPIN")" && printf '[Service]\nMemoryMax=%s\n' "$SMALL_LIMIT" > "$DROPIN"
    systemctl daemon-reload
    check "server restarted with the lower limit" restarts_and_answers
    kills=$(memory_kills)
    check "upload fails" test "$(s3 s3 cp "$big" s3://backups/too-big.bin --only-show-errors > /dev/null 2>&1; echo $?)" != 0
    check "the kernel stopped the server for its memory" test "$(memory_kills)" -gt "$kills"
    check "systemd restarted it: the server answers again within twenty seconds" answers_within 20
    check "no object, whole or partial, left by the failed upload" test -z "$(find "$DATA" -name 'too-big.bin*')"
    check "earlier objects intact" same_content "$big" "$DATA/backups/big.bin"
    unlink "$DROPIN" && rmdir "$(dirname "$DROPIN")" && systemctl daemon-reload
    check "server restarted with the limit of the unit" restarts_and_answers

    echo "== a second key pair added by hand, then s3-install.sh again"
    cp -p "$S3DIR/tls.crt" /var/tmp/tls.crt.first
    sed -i "s/'\$/,\"cluster,$(openssl rand -hex 20)\"'/" "$S3DIR/auth.env"
    check "exit status 0, the server running on its port" quiet bash "$BASE/s3-install.sh"
    check "certificate kept" cmp -s "$S3DIR/tls.crt" /var/tmp/tls.crt.first
    check "first pair still accepted" quiet s3 s3 ls s3://backups
    check "second pair accepted" quiet env AWS_ACCESS_KEY_ID=cluster AWS_SECRET_ACCESS_KEY="$(sed -n 's/.*"cluster,\([a-f0-9]*\)".*/\1/p' "$S3DIR/auth.env")" aws --endpoint-url "$ENDPOINT" s3 ls s3://backups

    echo "== key pair file emptied by hand: rclone alone would then serve everyone"
    cp -p "$S3DIR/auth.env" /var/tmp/auth.env.saved
    printf "RCLONE_AUTH_KEY=''\n" > "$S3DIR/auth.env"
    systemctl restart "$UNIT" 2>/dev/null
    sleep 2
    check "service refuses to start" test "$(systemctl is-active "$UNIT")" != active
    check "port closed" port_closed
    cp -p /var/tmp/auth.env.saved "$S3DIR/auth.env"
    check "service back with its key pairs" restarts_and_answers

    echo "== Drive volume not mounted, its bare directory holding a look-alike of the shared drive"
    systemctl stop "$UNIT"
    check "a stop is not recorded as a failure" test "$(systemctl is-failed "$UNIT")" = inactive
    umount "$VOLUME"
    install -d -o 988 -g 988 -m 0770 "$VOLUME/.srv" "$SHARES" "$SHARES/s3" "$SHARE" "$DATA"
    check "service refuses to start" test "$(systemctl start "$UNIT" 2>/dev/null; echo $?)" != 0
    check "port closed" port_closed
    check "nothing written under the bare directory" test -z "$(ls -A "$DATA")"
    rmdir "$DATA" "$SHARE" "$SHARES/s3" "$SHARES" "$VOLUME/.srv" && mount --bind /pool "$VOLUME"
    check "service back with the Drive volume" restarts_and_answers

    echo "== shared drive deleted in Drive"
    systemctl stop "$UNIT" && mv "$SHARES/s3" "$SHARES/s3.deleted"
    check "service refuses to start" test "$(systemctl start "$UNIT" 2>/dev/null; echo $?)" != 0
    check "shared drive not created again by the server" test ! -e "$SHARES/s3"
    mv "$SHARES/s3.deleted" "$SHARES/s3"
    check "service back with the shared drive" restarts_and_answers

    echo "== folder of the buckets deleted in Drive"
    systemctl stop "$UNIT" && mv "$DATA" "$SHARE/buckets.deleted"
    check "service refuses to start" test "$(systemctl start "$UNIT" 2>/dev/null; echo $?)" != 0
    check "folder not created again by the server" test ! -e "$DATA"
    mv "$SHARE/buckets.deleted" "$DATA"
    check "service back with the folder of the buckets" restarts_and_answers

    echo "== s3-uninstall.sh"
    check "exit status 0" quiet bash "$BASE/s3-uninstall.sh"
    check "service stopped, port closed" port_closed
    check "unit removed and no longer enabled" test ! -e "$UNITDIR/$UNIT" -a ! -e "$UNITDIR/multi-user.target.wants/$UNIT"
    check "certificate and key pairs removed" test ! -e "$S3DIR"
    check "objects still in the shared drive" same_content "$big" "$DATA/backups/big.bin"
    check "scripts and settings kept" test -r "$BASE/s3-install.sh" -a -r "$BASE/settings.env"

    echo "failures: $failures"
    [ "$failures" -eq 0 ]
}

case ${1:-boot} in
    boot) boot ;;
    run) run ;;
    *) echo "usage: see the header"; exit 2 ;;
esac
