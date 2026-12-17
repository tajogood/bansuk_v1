#!/bin/bash
# 정적 데모 빌드: demo-out/ 에 화면 + demo-data(가상 응답) 를 모은다
set -e
cd /home/claude/bansuk_v1/frontend
rm -rf demo-out
BUILD=$(date +%Y%m%d%H%M%S)
META=$(python3 -c "import json,os;r=os.environ.get('DEMO_ROLES','farm_owner').split(',');m=json.load(open('/home/claude/demo_work/meta.json'));m['sessions']={k:v for k,v in m['sessions'].items() if k in r};print(json.dumps(m,ensure_ascii=False,separators=(',',':')))")
NEXT_PUBLIC_DEMO_BUILD=$BUILD NEXT_PUBLIC_DEMO_PASS_SHA="${DEMO_PASS_SHA:?DEMO_PASS_SHA 필요}" NEXT_PUBLIC_COPYRIGHT="© 2026 tajogood. All rights reserved. 이 화면과 코드의 무단 복제·배포·이용을 금합니다." NEXT_PUBLIC_DEMO_META="$META" NEXT_PUBLIC_DEMO=1 NEXT_PUBLIC_BASE_PATH=/demopage NEXT_PUBLIC_APP_TITLE="가금 농장 관리 플랫폼 · 데모" NEXT_DIST_DIR=demo-out \
  NEXT_TELEMETRY_DISABLED=1 npx next build > /tmp/demo-build.log 2>&1 || { tail -30 /tmp/demo-build.log; exit 1; }
# 빌드 중간 파일은 빼고 내보낸 정적 파일만
rm -rf demo-out/cache demo-out/server demo-out/types demo-out/*.json demo-out/trace demo-out/diagnostics 2>/dev/null || true
# 농장주 화면만: 농장주 자료만 남기고, 컨설팅사·수의사 전용 화면은 뺀다
ROLES="${DEMO_ROLES:-farm_owner}"
STAFF_ROUTES="admin analysis benchmark biosec clients desk group lab-farms opinion-engine photos references sero vaccines"
mkdir -p demo-out/demo-data/r
python3 - "$ROLES" <<'PY'
import json, shutil, sys
roles = sys.argv[1].split(",")
src = "/home/claude/demo_work"
idx = json.load(open(f"{src}/demo-data/index.json"))["map"]
keep = {k: v for k, v in idx.items() if k.split("|", 1)[0] in roles}
json.dump({"map": keep}, open("demo-out/demo-data/index.json", "w"), ensure_ascii=False)
for f in {v["f"] for v in keep.values()}:
    shutil.copy(f"{src}/demo-data/r/{f}", f"demo-out/demo-data/r/{f}")
meta = json.load(open(f"{src}/meta.json"))
meta["sessions"] = {r: s for r, s in meta["sessions"].items() if r in roles}
json.dump(meta, open("demo-out/demo-data/meta.json", "w"), ensure_ascii=False)
print("자료", len(keep), "건 (", ",".join(roles), ")")
PY
if [ "$ROLES" = "farm_owner" ]; then
  for r in $STAFF_ROUTES; do rm -rf "demo-out/$r" "demo-out/_next/static/chunks/app/$r"; done
fi
# CSS 안의 /fonts/ 를 하위 경로로
grep -rl "url(/fonts/" demo-out/_next/static/css | xargs -r sed -i 's#url(/fonts/#url(/demopage/fonts/#g'
rm -f demo-out/sw.js
touch demo-out/.nojekyll
du -sh demo-out
