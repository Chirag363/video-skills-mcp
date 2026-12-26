#!/bin/sh
# Stands in for FFmpeg when HyperFrames encodes. It passes everything on and only shortens x264's look-ahead,
# which nearly halves the encoder's memory (305 MB -> 169 MB at 1080p). HyperFrames has no option for this.
for arg in "$@"; do
  shift
  case "$arg" in aq-mode=*) arg="$arg:rc-lookahead=10:sync-lookahead=0" ;; esac
  set -- "$@" "$arg"
done
exec "$REAL_FFMPEG" "$@"
