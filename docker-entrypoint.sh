#!/bin/sh
# HOME is temporary, so put the prepared font cache back on every start.
set -e
# Temporary render files go to the data volume: /tmp is memory and counts towards the container limit.
rm -rf "$TMPDIR"
mkdir -p "$HOME" "$TMPDIR"
cp -r /opt/home-seed/. "$HOME/"
# These settings keep the idle server small. They are for the server only, not for the renders it starts.
exec node --max-old-space-size=256 --max-semi-space-size=1 --optimize-for-size dist/index.js "$@"
