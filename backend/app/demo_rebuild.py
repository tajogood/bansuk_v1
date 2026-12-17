"""데모 DB를 오늘 날짜 기준으로 새로 만든다 (매일 새벽, 그리고 서버를 새로 띄울 때).

    python -m app.demo_rebuild

DEMO_DATABASE_URL·DEMO_STORAGE_DIR 이 없으면 아무것도 하지 않는다. 실제 DB(DATABASE_URL)는 건드리지 않는다:
데모 DB 주소로 바꾼 별도 프로세스에서 app.demo_static 을 돌린다.
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path


def main() -> int:
    url = os.environ.get("DEMO_DATABASE_URL")
    if not url:
        print("DEMO_DATABASE_URL 이 없어 데모를 만들지 않습니다")
        return 0
    if "demo" not in url.rsplit("/", 1)[-1]:
        print("데모 DB 이름에는 demo가 들어가야 합니다 (실제 DB를 지우는 사고 방지)")
        return 1
    store = os.environ.get("DEMO_STORAGE_DIR") or str(Path(__file__).resolve().parent.parent / "data" / "demo-uploads")
    env = {**os.environ, "DATABASE_URL": url, "STORAGE_DIR": store, "BANSUK_REMINDERS": "0"}
    env.pop("DEMO_DATABASE_URL", None)
    r = subprocess.run([sys.executable, "-m", "app.demo_static"], cwd=Path(__file__).resolve().parent.parent, env=env)
    return r.returncode


if __name__ == "__main__":
    raise SystemExit(main())
