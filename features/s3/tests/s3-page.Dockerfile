# Image of features/s3/tests/test-s3-page.sh: the Go toolchain that builds unas-iscsid, and the rclone release the NAS
# ships, taken from its official image. curl and openssl come with the Go image.
FROM rclone/rclone:1.74.4 AS rclone

FROM golang:1
COPY --from=rclone /usr/local/bin/rclone /usr/sbin/rclone
