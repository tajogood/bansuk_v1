# 서버 배포 (Ubuntu 24.04)

## 처음 설치
EC2 등 Ubuntu 서버에서 (EC2 콘솔의 "연결 → EC2 Instance Connect" 브라우저 터미널이면 충분):

    curl -fsSL https://raw.githubusercontent.com/tajogood/bansuk_v1/main/deploy/install-ubuntu.sh -o install.sh
    sudo bash install.sh

관리자 이메일을 물은 뒤 5~10분 걸린다. 끝에 나오는 **암호화 키**와 **관리자 임시 비밀번호**를 보관한다.

## 자주 쓰는 명령
- 최신 코드로 업데이트(받기·빌드·재시작): `sudo systemctl restart farm`
- 상태: `sudo systemctl status farm` · 기록: `sudo -u app /opt/app/server/start.sh logs`
- 수동 백업: `sudo farm-backup` (매일 03:00 자동, `/opt/app/backups`, 14일 보관)

### 백업 되살리기 참고

매일 백업(`db-*.dump`)에는 컨설팅 원본 사진 표(`ev26_document`)의 내용이 빠져 있다 (크기 때문). 사진은 바뀔 때만 `photos-*.dump` 로 따로 저장된다.
DB를 되살릴 때는 `db-*.dump` 를 넣은 뒤 가장 최근 `photos-*.dump` 도 넣는다:

    sudo -u postgres pg_restore --no-owner --role=app --data-only -t ev26_document -d farm photos-YYYYMMDD-HHMM.dump

## 농장 데모 둘러보기

로그인 화면의 '농장 데모 둘러보기'는 실제 DB와 떨어진 데모 DB(`farm_demo`)의 가상 농장을 농장주 화면으로 보여 준다.
데모 요청은 데모 DB와 데모 파일 폴더만 쓰고, 저장하는 요청은 막는다. 데모 자료는 서버를 다시 띄울 때와 매일 새벽 3시 40분에 오늘 날짜로 새로 만든다.

    sudo bash deploy/demo-setup.sh && sudo systemctl restart farm

`DEMO_DATABASE_URL` 이 없으면(맥 등) 버튼이 나오지 않는다.

## 도메인·HTTPS
도메인의 A 레코드를 서버 IP로 맞춘 뒤 `/etc/caddy/Caddyfile` 의 `:80` 을 도메인으로 바꾸고 `sudo systemctl reload caddy`.

## 저장소가 비공개일 때 (배포 키)
    sudo -u app ssh-keygen -t ed25519 -N "" -f /opt/app/.ssh/deploy -C farm-server
    sudo cat /opt/app/.ssh/deploy.pub     # GitHub 저장소 Settings → Deploy keys → Add (읽기 전용)
    sudo -u app git -C /opt/app/server config core.sshCommand "ssh -i /opt/app/.ssh/deploy -o StrictHostKeyChecking=accept-new"
    sudo -u app git -C /opt/app/server remote set-url origin git@github.com:tajogood/bansuk_v1.git

## 다른 서버의 자료 옮겨 오기
보내는 쪽에서 `db.dump`(pg_dump -Fc) · `uploads.tgz`(backend/data/uploads) · `real.tgz`(backend/data/real)를 한 묶음(bundle.tgz)으로 만들어 이 서버에 올린 뒤:

    grep '^BANSUK_DATA_KEY=' 보내는쪽/backend/.env | cut -d= -f2- | ssh 서버 'sudo bash restore.sh bundle.tgz'

암호화 키는 보내는 쪽 것으로 맞춘다 (그래야 저장된 이메일·연락처를 읽음). 이 서버의 예전 자료는 먼저 백업된다.
