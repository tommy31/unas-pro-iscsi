# Image of features/s3/tests/test-s3-server.sh: Debian 13 with the systemd of the NAS, the rclone release the NAS ships,
# taken from its official image, and two S3 clients (the AWS CLI, and rclone itself).
FROM rclone/rclone:1.74.4 AS rclone

FROM debian:trixie
RUN apt-get update -qq \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
        systemd openssl curl ca-certificates awscli python3 iproute2 procps > /dev/null
COPY --from=rclone /usr/local/bin/rclone /usr/sbin/rclone
