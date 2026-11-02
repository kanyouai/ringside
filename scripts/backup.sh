#!/bin/sh
# Nightly backup of the database and recordings. Keeps 14 days.
# Install (as root):  crontab -e   then add:
#   30 2 * * * /opt/kanyou-dialer/scripts/backup.sh >> /var/log/kanyou-backup.log 2>&1
set -e
cd "$(dirname "$0")/.."
STAMP=$(date +%F)
mkdir -p backups
docker compose exec -T app node server/backup.js
tar -czf "backups/kanyou-$STAMP.tar.gz" -C data backups/dialer-latest.db recordings
find backups -name 'kanyou-*.tar.gz' -mtime +14 -delete
echo "$(date -Iseconds) backup ok: backups/kanyou-$STAMP.tar.gz"
