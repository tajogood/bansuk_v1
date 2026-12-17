"""농장 엑셀 양식 점검.

농장 엑셀은 농장이 손으로 고쳐 가며 쓰기 때문에, 항목 이름을 바꾸거나 줄·시트를 더하면
파서가 오류 없이 돌면서도 일부 항목을 조용히 못 읽을 수 있다. 그래서 읽을 때마다 '양식 지문'을 만들어
지난번 기준 지문과 견주고, 달라진 점을 FormatCheck 로 남겨 플랫폼 관리자 콘솔에 보인다.

지문 (값은 두지 않는다 — 플랫폼 관리자는 생산 기록을 보지 않는다)
- labels: 시트의 이름표 칸(위쪽 몇 줄 · 왼쪽 몇 칸)에 있는 글자들. 숫자는 #로 바꿔 날짜·동 번호가 바뀌어도 같게 본다.
- sheets: 시트 이름 모양 (숫자 → #)
- metrics: 파서가 읽어 낸 항목마다 채워진 비율
- houses, rows, first/last: 계사 이름, 읽은 기록 수, 기간
"""
from __future__ import annotations

import datetime as dt
import re
from collections import Counter

from sqlalchemy.orm import Session

from ..models import FormatCheck

HEAD_ROWS, HEAD_COLS = 12, 40  # 위쪽 이름표 줄
SIDE_ROWS, SIDE_COLS = 300, 3  # 왼쪽 이름표 칸
MAX_LABELS = 1500
RECENT_DAYS = 14  # 항목 채움 비율은 파일의 마지막 2주로 본다 (양식은 보통 새 달부터 바뀐다)
_YM = re.compile(r"^\s*(\d{2}|\d{4})\s*[.\-_/년]?\s*(\d{1,2})\s*월?\s*$")
LEVELS = ["ok", "new", "info", "warn", "error"]
AUTO_ACCEPT = {"ok", "new", "info"}

METRIC_NAMES = {
    "bird_count": "사육 수수", "mortality": "폐사", "cull": "도태", "egg_jumbo": "왕란", "egg_xl": "특란", "egg_l": "대란",
    "egg_m": "중란", "egg_s": "소란", "egg_double": "쌍란", "egg_mudae": "무대란", "egg_muzung": "무정란", "egg_crack": "파란",
    "egg_broken": "깨진 알", "egg_weight": "난중", "body_weight": "체중", "feed_kg": "사료 섭취", "water_l": "급수량",
    "temp_min": "최저 온도", "temp_max": "최고 온도", "humidity": "습도", "out_temp_min": "바깥 최저 온도",
    "out_temp_max": "바깥 최고 온도", "uniformity": "균일도", "feed_in_kg": "사료 입고", "feed_brand": "사료 회사",
    "feed_type": "사료 종류", "shipped": "출하", "male_count": "수컷 수", "male_mortality": "수컷 폐사", "light_hours": "점등 시간",
    "memo": "메모", "egg_pass": "합격란", "egg_light": "경란", "egg_dirty": "오란", "egg_fertile": "유정란", "egg_smallmed": "중·소란",
    "egg_blood": "혈란", "egg_floor": "바닥란",
}

_HAS_LETTER = re.compile(r"[가-힣A-Za-z]")
_HOUSE = re.compile(r"^(#+동|육성(사|동)?#*|육추(사|동)?#*|#+-#+동?|#+계사)(\(.*\))?$")  # 계사 이름 (사료 회사 괄호 포함)
_DATEISH = re.compile(r"^[#.\-/년월일()~:시분 ]+$")
_XLERR = re.compile(r"^#(DIV/#|REF|VALUE|NAME\?|N/A|NUM|NULL)!?$")


def _norm(v) -> str | None:
    if v is None or isinstance(v, (int, float, dt.date, dt.datetime)):
        return None
    s = re.sub(r"\s+", "", str(v))
    if not s or len(s) > 24 or not _HAS_LETTER.search(s):
        return None
    s = re.sub(r"\d+(\.\d+)?", "#", s)
    if _DATEISH.match(s) or _XLERR.match(s):
        return None
    return s


def _sheet_shape(name: str) -> str:
    return re.sub(r"\d+", "#", re.sub(r"\s+", "", name or ""))[:40]


def scan(path: str) -> dict:
    """원본 통합문서의 이름표·시트 모양. 읽지 못하면 빈 값.

    labels: 이름표마다 그것이 있는 시트 비율 · recent: 가장 최근 데이터 시트의 이름표."""
    sheets: list[str] = []
    per_sheet: list[set[str]] = []
    try:
        if path.lower().endswith(".xls"):
            import xlrd

            wb = xlrd.open_workbook(path, on_demand=True)
            for sh in wb.sheets():
                sheets.append(sh.name)
                seen = set()
                for r in range(min(sh.nrows, SIDE_ROWS)):
                    for c in range(min(sh.ncols, HEAD_COLS if r < HEAD_ROWS else SIDE_COLS)):
                        k = _norm(sh.cell_value(r, c))
                        if k:
                            seen.add(k)
                per_sheet.append(seen)
        else:
            import openpyxl

            wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
            for ws in wb.worksheets:
                sheets.append(ws.title)
                seen = set()
                for r, row in enumerate(ws.iter_rows(min_row=1, max_row=SIDE_ROWS, max_col=HEAD_COLS, values_only=True)):
                    for c, v in enumerate(row if r < HEAD_ROWS else row[:SIDE_COLS]):
                        k = _norm(v)
                        if k:
                            seen.add(k)
                per_sheet.append(seen)
            wb.close()
    except Exception:  # noqa: BLE001 — 지문은 도움 정보라 실패해도 업로드를 막지 않는다
        return {"sheets": {}, "labels": {}, "recent": [], "n_sheets": 0}
    return summarize(sheets, per_sheet)


def summarize(sheets: list[str], per_sheet: list[set[str]]) -> dict:
    shapes = Counter(_sheet_shape(s) for s in sheets)
    n = len(per_sheet) or 1
    cnt: Counter = Counter()
    for st in per_sheet:
        cnt.update(st)
    labels = {k: round(c / n, 3) for k, c in cnt.most_common(MAX_LABELS)}
    struct = {k for k, v in labels.items() if v >= 0.5}
    # 데이터 시트: 뼈대 이름표의 절반 이상을 가진 시트 ('Sheet1' 같은 빈 시트·메모 시트는 뺀다)
    data = [(name, st) for name, st in zip(sheets, per_sheet) if not struct or len(st & struct) >= 0.5 * len(struct)]
    data = data or list(zip(sheets, per_sheet))
    # '이번 양식' = 가장 최근 데이터 시트. 시트 이름이 대부분 연월이면 연월로, 아니면 시트 순서로 고른다
    # ('복사본' 같은 옛 시트가 맨 뒤에 있어도 속지 않게)
    dated = []
    for name, st in data:
        m = _YM.match(name or "")
        if m and 1 <= int(m.group(2)) <= 12:
            y = int(m.group(1))
            dated.append(((y + 2000 if y < 100 else y, int(m.group(2))), st))
    if data and len(dated) >= 0.5 * len(data):
        last = max(dated, key=lambda x: x[0])[1]
    else:
        last = data[-1][1] if data else set()
    recent = sorted(last)
    return {"sheets": dict(shapes.most_common(40)), "labels": labels, "recent": recent[:MAX_LABELS], "n_sheets": len(sheets)}


def fingerprint(raw: dict, rows: list[dict] | None) -> dict:
    fp = dict(raw)
    rows = rows or []
    cnt: Counter = Counter()
    dates = sorted(r["date"] for r in rows)
    cut = (dt.date.fromisoformat(dates[-1]) - dt.timedelta(days=RECENT_DAYS - 1)).isoformat() if dates else ""
    window = [r for r in rows if r["date"] >= cut]
    for r in window:
        cnt.update(k for k, v in (r.get("values") or {}).items() if v not in (None, ""))
    total = len(window) or 1
    fp["metrics"] = {k: round(v / total, 3) for k, v in cnt.items()}
    fp["houses"] = sorted({r["house"] for r in rows})
    fp["rows"] = len(rows)
    fp["first"], fp["last"] = (dates[0], dates[-1]) if dates else (None, None)
    return fp


def _mname(k: str) -> str:
    return METRIC_NAMES.get(k, k)


def compare(base: dict | None, cur: dict, error: str | None = None) -> tuple[str, list[dict]]:
    """(level, findings). finding = {level, code, text, items}."""
    out: list[dict] = []

    def add(level, code, text, items=None):
        out.append({"level": level, "code": code, "text": text, "items": list(items or [])[:30]})

    if error:
        add("error", "parse_failed", "파서가 이 파일을 읽지 못했습니다", [error[:300]])
    elif not cur.get("rows"):
        add("error", "no_rows", "읽은 기록이 하나도 없습니다")

    if base:
        bm, cm = base.get("metrics") or {}, cur.get("metrics") or {}
        if not error and cur.get("rows"):
            lost = [k for k, v in bm.items() if v >= 0.4 and cm.get(k, 0) < 0.02]
            if lost:
                add("warn", "metric_lost", "전에 읽던 항목을 이번에는 못 읽었습니다", [_mname(k) for k in lost])
            drop = [k for k, v in bm.items() if v >= 0.6 and k not in lost and cm.get(k, 0) < v * 0.5]
            if drop:
                add("warn", "metric_drop", "채워진 비율이 절반 아래로 줄어든 항목",
                    [f"{_mname(k)} {round(bm[k] * 100)}% → {round(cm.get(k, 0) * 100)}%" for k in drop])
            new_m = [k for k, v in cm.items() if v >= 0.4 and bm.get(k, 0) < 0.02]
            if new_m:
                add("info", "metric_new", "새로 읽히는 항목", [_mname(k) for k in new_m])
        bl, cl = base.get("labels") or {}, cur.get("labels") or {}
        br, cr = set(base.get("recent") or []), set(cur.get("recent") or [])
        if bl and cl and cr:
            # 기준의 마지막 시트들에 있던 뼈대 이름표가 이번 마지막 시트들에 없으면 '없어짐',
            # 이번 마지막 시트들에 처음 보는 이름표가 있으면 '새 이름표'
            gone = sorted(k for k in br if bl.get(k, 0) >= 0.5 and k not in cr and not _HOUSE.match(k))
            new = sorted(k for k in cr if k not in bl and not _HOUSE.match(k))
            if gone:
                add("warn", "label_gone", "전에 있던 이름표가 없어졌습니다 (항목 이름을 바꿨을 수 있음)", gone)
            if new:
                add("warn" if len(new) >= 2 or gone else "info", "label_new",
                    "새 이름표가 생겼습니다 (파서가 모르는 항목일 수 있음)", new)
        bs, cs = base.get("sheets") or {}, cur.get("sheets") or {}
        if bs and cs:
            new_s = [k for k in cs if k not in bs]
            if new_s:
                add("info", "sheet_new", "새 모양의 시트 이름", new_s)
            if not any(k in bs for k in cs):
                add("warn", "sheet_all_new", "시트 이름 모양이 전과 하나도 같지 않습니다", list(cs)[:10])
        bh, ch = set(base.get("houses") or []), set(cur.get("houses") or [])
        if ch and bh:
            if ch - bh:
                add("info", "house_new", "새 계사 이름", sorted(ch - bh))
            if bh - ch and not error:
                add("info", "house_gone", "이번 파일에 없는 계사", sorted(bh - ch))
    level = max((f["level"] for f in out), key=LEVELS.index, default="new" if not base else "ok")
    if not base and level in ("ok", "info"):
        level = "new"
    return level, out


def baseline(db: Session, farm_id: int, importer: str) -> FormatCheck | None:
    return (db.query(FormatCheck)
            .filter(FormatCheck.farm_id == farm_id, FormatCheck.importer == importer, FormatCheck.accepted.is_(True))
            .order_by(FormatCheck.id.desc()).first())


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)


def record(db: Session, *, farm_id: int, importer: str, filename: str, fp: dict, error: str | None = None,
           user_id: int | None = None, file_key: str | None = None) -> FormatCheck:
    base = baseline(db, farm_id, importer)
    level, findings = compare(base.fingerprint if base else None, fp, error)
    c = FormatCheck(farm_id=farm_id, importer=importer, filename=(filename or "")[:255], level=level, findings=findings,
                    fingerprint=fp, error=error, file_key=file_key, base_id=base.id if base else None, accepted=level in AUTO_ACCEPT,
                    created_at=_now(), uploaded_by=user_id)
    if level in AUTO_ACCEPT:
        c.resolved_at, c.resolution = c.created_at, "auto"
    db.add(c)
    db.flush()
    return c


def notice(c: FormatCheck | None) -> dict | None:
    """업로드한 사람에게 보일 짧은 안내 (warn·error 일 때)."""
    if not c or c.level not in ("warn", "error"):
        return None
    return {"level": c.level, "items": [f["text"] for f in (c.findings or []) if f["level"] in ("warn", "error")][:4]}


def recheck(db: Session, c: FormatCheck, user_id: int | None) -> FormatCheck:
    """저장해 둔 원본을 지금 파서로 다시 읽어 새 점검을 남긴다. 일일 기록은 바꾸지 않는다."""
    from ..storage import storage
    from . import imports

    if not c.file_key:
        raise ValueError("다시 점검할 원본이 없습니다")
    data = storage.get(c.file_key)
    try:
        rows, info = imports.parse_file(c.importer, data, c.filename or c.file_key)
    except imports.ImportError_ as e:
        return record(db, farm_id=c.farm_id, importer=c.importer, filename=c.filename, user_id=user_id, file_key=c.file_key,
                      fp=fingerprint(e.scan or {}, None), error=e.cause or str(e))
    return record(db, farm_id=c.farm_id, importer=c.importer, filename=c.filename, user_id=user_id, file_key=c.file_key,
                  fp=fingerprint(info["scan"], rows))
