#!/bin/sh
# Run in the benchmark directory. Omit player labels and reverse order for reviewer two.
set -eu
for stage in playback playback-edit; do
  for order in 1 2; do
    x=0
    if [ "$order" = 2 ]; then x=540; fi
    ffmpeg -loglevel error -y -i "$stage.mp4" -filter_complex \
      "select='eq(mod(n,8),2)',split[a][b];[a]crop=540:540:${x}:64,scale=354:354,tile=3x2[top];[b]crop=540:540:$((540-x)):64,scale=354:354,tile=3x2[bottom];[top][bottom]vstack" \
      -frames:v 1 "$1/$stage-$order.png"
  done
done
