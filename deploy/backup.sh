#!/usr/bin/env bash
# DB와 올린 파일(사진·엑셀)을 /opt/app/backups 에 매일 저장, 14일 지난 것은 지운다.
# 컨설팅 원본 사진 표(ev26_document, 1GB 넘음)는 거의 바뀌지 않아 매일 넣지 않고,
# 바뀌었을 때만 따로 한 벌(photos-*.dump, 최근 2벌) 저장한다 — 디스크가 차지 않게.
set -euo pipefail
DIR=/opt/app/backups
mkdir -p "$DIR"
TS=$(date +%Y%m%d-%H%M)
sudo -u postgres pg_dump -Fc --exclude-table-data=ev26_document farm > "$DIR/db-$TS.dump"
tar -czf "$DIR/files-$TS.tar.gz" -C /opt/app/server/backend data/uploads data/consultation-summaries.json 2>/dev/null || true
if sudo -u postgres psql -d farm -tAc "select to_regclass('ev26_document') is not null" | grep -q t; then
  SIG=$(sudo -u postgres psql -d farm -tAc "select count(*)||'-'||coalesce(md5(string_agg(document_id||coalesce(sha256,''), ',' order by document_id)),'') from ev26_document")
  if [[ "$(cat "$DIR/photos.sig" 2>/dev/null)" != "$SIG" ]]; then
    sudo -u postgres pg_dump -Fc -t ev26_document farm > "$DIR/photos-$TS.dump"
    echo "$SIG" > "$DIR/photos.sig"
    ls -1t "$DIR"/photos-*.dump | tail -n +3 | xargs -r rm -f
  fi
fi
find "$DIR" -type f \( -name 'db-*' -o -name 'files-*' \) -mtime +14 -delete
echo "$(date '+%F %T') 백업 완료 $(du -sh "$DIR" | cut -f1)"
