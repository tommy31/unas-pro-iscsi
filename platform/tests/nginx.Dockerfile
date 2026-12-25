# Image of the two nginx suites of platform/tests: python3, which nginx-apply.sh reads the manifest of Drive
# with; a real nginx that has the addition and sub modules; curl to ask it what a browser asks; node to run
# the script it serves.
FROM debian:trixie-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl nginx nodejs python3
