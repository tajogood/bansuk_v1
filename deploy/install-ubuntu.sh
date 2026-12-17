#!/usr/bin/env bash
# Ubuntu 24.04 서버에 한 번에 설치한다 (AWS EC2 등).
#
#   curl -fsSL https://raw.githubusercontent.com/tajogood/bansuk_v1/main/deploy/install-ubuntu.sh -o install.sh
#   sudo bash install.sh
#
# 하는 일: 필요한 프로그램(Python·PostgreSQL·Node 22·Caddy) 설치 → 메모리가 작으면 스왑 →
#   전용 사용자(app) · DB 만들기 → 코드 받기 → 설정 파일·암호화 키 → 화면 빌드·서버 시작(systemd) →
#   80번 포트 연결(Caddy, 도메인을 넣으면 HTTPS 자동) → 매일 새벽 백업
# 다시 실행해도 된다 (이미 된 것은 건너뜀).
set -euo pipefail

REPO="${REPO:-https://github.com/tajogood/bansuk_v1.git}"
APP_USER=app
HOME_DIR=/opt/app
APP_DIR=$HOME_DIR/server
DB_NAME=farm
say()  { printf '\n\033[1;32m▶ %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m✕ %s\033[0m\n' "$*" >&2; exit 1; }
[[ $EUID -eq 0 ]] || die "sudo bash install.sh 로 실행하세요"

say "필요한 프로그램을 설치합니다 (몇 분 걸립니다)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git curl ca-certificates gnupg build-essential python3 python3-venv python3-dev \
  postgresql postgresql-contrib debian-keyring debian-archive-keyring apt-transport-https cron >/dev/null
if ! command -v node >/dev/null || [[ "$(node -v | sed 's/^v//; s/\..*//')" -lt 20 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq && apt-get install -y -qq caddy >/dev/null
fi

# 메모리가 3GB보다 작으면 스왑 2GB (화면 빌드 때 모자라지 않게)
if [[ "$(awk '/MemTotal/ {print $2}' /proc/meminfo)" -lt 3000000 && ! -f /swapfile ]]; then
  say "스왑 2GB를 만듭니다"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

say "전용 사용자와 데이터베이스를 준비합니다"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir "$HOME_DIR" --shell /bin/bash "$APP_USER"
systemctl enable --now postgresql >/dev/null
DB_PASS_FILE=$HOME_DIR/.db_pass
if [[ ! -f $DB_PASS_FILE ]]; then
  head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' > "$DB_PASS_FILE"
  chown "$APP_USER": "$DB_PASS_FILE"; chmod 600 "$DB_PASS_FILE"
fi
DB_PASS="$(cat "$DB_PASS_FILE")"
sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='$APP_USER'" | grep -q 1 \
  || sudo -u postgres psql -qc "CREATE ROLE $APP_USER LOGIN PASSWORD '$DB_PASS'"
sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1 \
  || sudo -u postgres createdb -O "$APP_USER" "$DB_NAME"

say "코드를 받습니다"
if [[ ! -d $APP_DIR/.git ]]; then
  sudo -u "$APP_USER" git clone -q "$REPO" "$APP_DIR" || die "코드를 받지 못했습니다 (저장소가 비공개면 deploy/README.md 의 배포 키 안내)"
fi

ENV_FILE=$APP_DIR/backend/.env
NEW_KEY=""
if [[ ! -f $ENV_FILE ]]; then
  say "첫 관리자 계정"
  read -r -p "  관리자 로그인 이메일: " ADMIN_EMAIL </dev/tty
  read -r -p "  관리자 이름 [관리자]: " ADMIN_NAME </dev/tty
  NEW_KEY="$(python3 -c 'import base64,os;print(base64.b64encode(os.urandom(32)).decode())')"
  umask 077
  cat > "$ENV_FILE" <<ENV
# 서버 설정 (GitHub에 올라가지 않음)
BANSUK_ENV=production
BANSUK_DATA_KEY=$NEW_KEY
BANSUK_ADMIN_EMAIL="${ADMIN_EMAIL:-admin@example.com}"
BANSUK_ADMIN_NAME="${ADMIN_NAME:-관리자}"
PORT=8000
DATABASE_URL=postgresql+psycopg://$APP_USER:$DB_PASS@localhost:5432/$DB_NAME
ENV
  umask 022
  chown "$APP_USER": "$ENV_FILE"
fi

say "서버를 등록합니다 (재부팅해도 자동으로 켜짐)"
cat > /etc/systemd/system/farm.service <<UNIT
[Unit]
Description=Farm platform server
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
Type=forking
User=$APP_USER
WorkingDirectory=$APP_DIR
# 켤 때마다 최신 코드 받기 → DB 구조 맞추기 → 바뀌었으면 화면 빌드 → 서버 시작
ExecStart=$APP_DIR/start.sh
ExecStop=$APP_DIR/start.sh stop
PIDFile=$APP_DIR/backend/data/server.pid
TimeoutStartSec=1200
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target
UNIT
mkdir -p "$APP_DIR/backend/data" && chown -R "$APP_USER": "$APP_DIR/backend/data"
systemctl daemon-reload
systemctl enable farm >/dev/null
say "화면을 빌드하고 서버를 켭니다 (처음은 5~10분)"
systemctl restart farm || { journalctl -u farm -n 40 --no-pager; tail -30 "$APP_DIR/backend/data/server.log" 2>/dev/null; die "서버를 켜지 못했습니다"; }

say "웹 주소 연결 (Caddy)"
if [[ ! -f /etc/caddy/Caddyfile.farm ]]; then
  cat > /etc/caddy/Caddyfile <<'CADDY'
# 도메인을 연결하면 아래 :80 을 도메인 이름(예: farm.example.com)으로 바꾸고 `sudo systemctl reload caddy`
# → HTTPS 인증서를 자동으로 받습니다.
:80 {
	encode gzip
	reverse_proxy 127.0.0.1:8000
}
CADDY
  touch /etc/caddy/Caddyfile.farm
fi
systemctl enable --now caddy >/dev/null && systemctl reload caddy

say "매일 새벽 3시 백업 (14일 보관)"
install -m 755 "$APP_DIR/deploy/backup.sh" /usr/local/bin/farm-backup
echo "0 3 * * * root /usr/local/bin/farm-backup >> /var/log/farm-backup.log 2>&1" > /etc/cron.d/farm-backup

bash "$APP_DIR/deploy/demo-setup.sh" >/dev/null && systemctl restart farm || true

IP="$(curl -fsS --max-time 3 https://checkip.amazonaws.com 2>/dev/null || hostname -I | awk '{print $1}')"
say "끝났습니다"
echo "  주소: http://$IP"
grep -a '관리자 계정을 만들었습니다' "$APP_DIR/backend/data/server.log" | tail -1 | sed 's/^/  /' || true
if [[ -n $NEW_KEY ]]; then
  cat <<KEY

  ──────────────────────────────────────────────────────────────
   암호화 키 (반드시 따로 보관 — 잃으면 저장된 이메일·연락처를 읽을 수 없음)

     $NEW_KEY

   다시 보기: sudo -u $APP_USER $APP_DIR/start.sh key
  ──────────────────────────────────────────────────────────────
KEY
fi
echo "  업데이트: sudo systemctl restart farm   기록: sudo -u $APP_USER $APP_DIR/start.sh logs"
