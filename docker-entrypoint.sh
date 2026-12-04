#!/bin/sh
# A volume is mounted owned by root. Make the data folder the app user's, then run the app as that user.
set -e
DATA="${RESUME_DATA_DIR:-$RAILWAY_VOLUME_MOUNT_PATH}"
if [ "$(id -u)" = "0" ]; then
  if [ -n "$DATA" ]; then
    mkdir -p "$DATA"
    # Only walk the tree when the top folder is not already ours (it is after the first start).
    [ "$(stat -c %u "$DATA")" = "$(id -u node)" ] || chown -R node:node "$DATA"
  fi
  exec gosu node "$@"
fi
exec "$@"
