"""나라 공식 가축전염병 발생을 지금 받는다 (서버 컴퓨터에서 직접 실행).

  python -m app.official_sync            # 마지막으로 받은 날 14일 전부터 오늘까지 (처음이면 180일)
  python -m app.official_sync --days 30  # 오늘부터 30일 앞까지

키: backend/.env 의 MAFRA_API_KEY (data.mafra.go.kr 에서 '가축질병발생정보' 오픈 API 신청).
"""
from __future__ import annotations

import argparse
import sys

from .db import SessionLocal
from .services import monitor
from .services.official_outbreaks import enabled, sync


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="python -m app.official_sync", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--days", type=int)
    a = ap.parse_args(argv)
    if not enabled():
        print("MAFRA_API_KEY 가 없습니다. backend/.env 에 MAFRA_API_KEY=<키> 를 넣고 서버를 다시 시작하세요.")
        return 2
    with monitor.track("official"), SessionLocal() as db:
        def show(d, start, end):
            n, i = (end - start).days + 1, (d - start).days + 1
            print(f"  {d:%m-%d} 받는 중 ({i}/{n})", flush=True)

        print("  (서버는 따로 돌고 있어 이 단계에서 창을 닫아도 됩니다)", flush=True)
        r = sync(db, days=a.days, progress=show)
    print(f"받았습니다: {r['from']} ~ {r['to']} {r['rows']}건 (새로 {r['added']}, 고침 {r['updated']})")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
