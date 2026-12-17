#!/usr/bin/env bash
# '농장 데모 둘러보기'를 켠다: 실제 DB와 떨어진 데모 DB(farm_demo)와 데모 파일 폴더를 만들고,
# 매일 새벽 데모 자료를 오늘 날짜로 새로 만든다. 여러 번 실행해도 안전하다.
#   sudo bash deploy/demo-setup.sh   (그다음 sudo systemctl restart farm)
set -euo pipefail
APP_USER=app
HOME_DIR=/opt/app
APP_DIR=$HOME_DIR/server
DEMO_DB=farm_demo
ENV_FILE=$APP_DIR/backend/.env
say() { printf '\033[1;32m▶ %s\033[0m\n' "$*"; }

[[ $EUID -eq 0 ]] || { echo "sudo 로 실행하세요"; exit 1; }
[[ -f $ENV_FILE ]] || { echo "$ENV_FILE 이 없습니다. 먼저 install-ubuntu.sh 를 실행하세요"; exit 1; }
DB_PASS="$(cat "$HOME_DIR/.db_pass")"

say "데모 DB ($DEMO_DB)"
sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DEMO_DB'" | grep -q 1 \
  || sudo -u postgres createdb -O "$APP_USER" "$DEMO_DB"

say "서버 설정에 데모 DB 주소"
if ! grep -q '^DEMO_DATABASE_URL=' "$ENV_FILE"; then
  {
    echo "# 농장 데모 둘러보기 (가상 자료만 든 따로 된 DB, 매일 새로 만듦)"
    echo "DEMO_DATABASE_URL=postgresql+psycopg://$APP_USER:$DB_PASS@localhost:5432/$DEMO_DB"
    echo "DEMO_STORAGE_DIR=$APP_DIR/backend/data/demo-uploads"
  } >> "$ENV_FILE"
fi

say "매일 새벽 3시 40분 데모 자료 새로 만들기"
cat > /etc/cron.d/farm-demo <<CRON
40 3 * * * $APP_USER cd $APP_DIR/backend && set -a && . ./.env && set +a && .venv/bin/python -m app.demo_rebuild >> data/demo-rebuild.log 2>&1
CRON
chmod 644 /etc/cron.d/farm-demo
echo "끝 — sudo systemctl restart farm 하면 데모 자료를 만들고 로그인 화면에 '농장 데모 둘러보기'가 나옵니다"
