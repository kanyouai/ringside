#!/bin/sh
# /data is a bind mount from the host. Make it writable for the unprivileged
# "node" user, then drop root and run the app as "node".
set -e
mkdir -p /data/recordings /data/backups
chown -R node:node /data
exec setpriv --reuid=node --regid=node --init-groups "$@"
