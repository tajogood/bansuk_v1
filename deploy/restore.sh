#!/usr/bin/env bash
# 다른 서버(개발 맥 등)에서 만든 자료 묶음을 이 서버에 넣는다. 지금 이 서버의 DB 내용은 바뀐다 (그 전에 백업함).
#
#   (보낸 쪽 암호화 키를 표준 입력으로)  echo "$KEY" | sudo bash restore.sh bundle.tgz
#
# 묶음(bundle.tgz): db.dump (pg_dump -Fc) · uploads.tgz (backend/data/uploads) · real.tgz (backend/data/real, 없어도 됨)
set -euo pipefail
BUNDLE="${1:?자료 묶음 파일을 주세요}"
APP_DIR=/opt/app/server
ENV_FILE=$APP_DIR/backend/.env
say() { printf '\n\033[1;32m▶ %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m✕ %s\033[0m\n' "$*" >&2; exit 1; }
[[ $EUID -eq 0 ]] || die "sudo 로 실행하세요"
KEY="$(cat | tr -d '[:space:]')"
[[ -n "$KEY" ]] || die "보낸 쪽 암호화 키(BANSUK_DATA_KEY)가 없습니다"

W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
tar -xzf "$BUNDLE" -C "$W"
[[ -f $W/db.dump ]] || die "묶음에 db.dump 가 없습니다"

say "지금 서버 자료를 먼저 백업합니다"
/usr/local/bin/farm-backup || true

say "서버를 멈춥니다"
systemctl stop farm || true

say "데이터베이스를 바꿉니다"
cd /tmp
sudo -u postgres dropdb --if-exists farm
sudo -u postgres createdb -O app farm
cp "$W/db.dump" /tmp/farm-restore.dump && chmod 644 /tmp/farm-restore.dump
sudo -u postgres pg_restore --no-owner --no-privileges --role=app -d farm /tmp/farm-restore.dump || echo "  (일부 경고는 무시해도 됩니다)"
rm -f /tmp/farm-restore.dump

say "올린 파일(사진·엑셀)을 넣습니다"
mkdir -p $APP_DIR/backend/data
[[ -f $W/uploads.tgz ]] && { rm -rf $APP_DIR/backend/data/uploads; tar -xzf "$W/uploads.tgz" -C $APP_DIR/backend/data; }
[[ -f $W/real.tgz ]] && tar -xzf "$W/real.tgz" -C $APP_DIR/backend/data
touch $APP_DIR/backend/data/real/.done 2>/dev/null || true   # 서버에서 엑셀을 다시 반영하지 않게
chown -R app: $APP_DIR/backend/data

say "암호화 키를 보낸 쪽과 같게 맞춥니다 (예전 설정은 .env.before-restore 로 보관)"
cp -p "$ENV_FILE" "$ENV_FILE.before-restore"
sed -i "s|^BANSUK_DATA_KEY=.*|BANSUK_DATA_KEY=$KEY|" "$ENV_FILE"

say "서버를 켭니다"
systemctl start farm || { journalctl -u farm -n 30 --no-pager; die "서버를 켜지 못했습니다"; }
sleep 3
curl -fsS http://127.0.0.1:8000/api/health >/dev/null && say "끝났습니다. 예전 개발 서버의 계정·비밀번호로 로그인하면 됩니다" || die "서버 응답이 없습니다"
