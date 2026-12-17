#!/bin/bash
# 정적 데모 빌드: demo-out/ 에 화면 + demo-data(가상 응답) 를 모은다
set -e
cd /home/claude/bansuk_v1/frontend
rm -rf demo-out
BUILD=$(date +%Y%m%d%H%M%S)
META=$(python3 -c "import json;m=json.load(open('/home/claude/demo_work/meta.json'));print(json.dumps(m,ensure_ascii=False,separators=(',',':')))")
NEXT_PUBLIC_DEMO_BUILD=$BUILD NEXT_PUBLIC_DEMO_PASS_SHA="${DEMO_PASS_SHA:?DEMO_PASS_SHA 필요}" NEXT_PUBLIC_COPYRIGHT="© 2026 tajogood. All rights reserved. 이 화면과 코드의 무단 복제·배포·이용을 금합니다." NEXT_PUBLIC_DEMO_META="$META" NEXT_PUBLIC_DEMO=1 NEXT_PUBLIC_BASE_PATH=/demopage NEXT_PUBLIC_APP_TITLE="가금 농장 관리 플랫폼 · 데모" NEXT_DIST_DIR=demo-out \
  NEXT_TELEMETRY_DISABLED=1 npx next build > /tmp/demo-build.log 2>&1 || { tail -30 /tmp/demo-build.log; exit 1; }
# 빌드 중간 파일은 빼고 내보낸 정적 파일만
rm -rf demo-out/cache demo-out/server demo-out/types demo-out/*.json demo-out/trace demo-out/diagnostics 2>/dev/null || true
cp -r /home/claude/demo_work/demo-data demo-out/demo-data
cp /home/claude/demo_work/meta.json demo-out/demo-data/meta.json
# CSS 안의 /fonts/ 를 하위 경로로
grep -rl "url(/fonts/" demo-out/_next/static/css | xargs -r sed -i 's#url(/fonts/#url(/demopage/fonts/#g'
rm -f demo-out/sw.js
touch demo-out/.nojekyll
du -sh demo-out
