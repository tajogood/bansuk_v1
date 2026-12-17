#!/usr/bin/env bash
# DB와 올린 파일(사진·엑셀)을 /opt/app/backups 에 매일 저장, 14일 지난 것은 지운다.
set -euo pipefail
DIR=/opt/app/backups
mkdir -p "$DIR"
TS=$(date +%Y%m%d-%H%M)
sudo -u postgres pg_dump -Fc farm > "$DIR/db-$TS.dump"
tar -czf "$DIR/files-$TS.tar.gz" -C /opt/app/server/backend data/uploads 2>/dev/null || true
find "$DIR" -type f -mtime +14 -delete
echo "$(date '+%F %T') 백업 완료 $(du -sh "$DIR" | cut -f1)"
