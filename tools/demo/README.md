# 정적 화면 데모 만들기

서버 없이 GitHub Pages 등에서 화면을 보여 주는 데모. 실제 농장 자료는 쓰지 않는다.

1. 빈 DB에 가상 자료: `DATABASE_URL=.../bansuk_demo STORAGE_DIR=... python -m app.demo_static`
2. 그 DB로 서버를 :8100 에 띄우고 역할별 토큰을 `toks.json` 에 저장
3. `python3 record.py` — 화면을 돌며 /api 응답을 `demo-data/` 에 받아 둠 (`sessions.json` → `meta.json`)
4. `DEMO_PASS_SHA=<비밀번호의 sha256> build.sh` — `NEXT_PUBLIC_DEMO=1 NEXT_PUBLIC_BASE_PATH=/demopage` 로 빌드해 `frontend/demo-out/` 에 모음
5. `verify.py` — 정적 사이트를 돌며 빠진 응답·화면 오류 확인
6. `demo-out/` 내용을 데모 저장소에 올림

데모 모드는 `frontend/lib/demo.ts` (fetch 대신 받아 둔 응답, 시계 고정, 역할 바꾸기 막대).
