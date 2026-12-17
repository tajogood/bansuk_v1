"""나라 공식 가축전염병 발생 받기 (농림축산검역본부 가축질병발생정보).

출처: 농림축산식품 공공데이터포털 data.mafra.go.kr 의 오픈 API "가축질병발생정보"
(서비스 Grid_20151204000000000316_1). 공공데이터포털(data.go.kr 3055523)에는 바로가기로만 걸려 있고,
키는 data.mafra.go.kr 에서 따로 받는다. 무료·자동승인·실시간.

  요청: {MAFRA_API_BASE}/{MAFRA_API_KEY}/json/Grid_20151204000000000316_1/{시작}/{끝}?OCCRRNC_DE=YYYYMMDD
  응답 항목: ICTSD_OCCRRNC_NO 전염병발생번호, LKNTS_NM 가축전염병명, FARM_NM 농장명(농장주),
            FARM_LOCPLC_LEGALDONG_CODE 법정동 코드, FARM_LOCPLC 농장소재지, OCCRRNC_DE 발생일자(진단일),
            LVSTCKSPC_NM 축종, OCCRRNC_LVSTCKCNT 발생두수, DGNSS_ENGN_NM 진단기관, CESSATION_DE 종식일

농장명(농장주 이름)과 번지 주소는 저장하지 않는다. 키가 없으면 아무것도 하지 않는다(작업 상태 '꺼 둠').
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import os
import re
import urllib.parse
import urllib.request

from sqlalchemy import func
from sqlalchemy.orm import Session

log = logging.getLogger("bansuk.official")
SERVICE = "Grid_20151204000000000316_1"
DEFAULT_BASE = "http://211.237.50.150:7080/openapi"
BACKFILL_DAYS = 180  # 처음 받을 때
OVERLAP_DAYS = 14  # 그 뒤로는 마지막으로 받은 날보다 이만큼 앞부터 다시 (늦게 올라온 발생·종식일 반영)
EVERY_S = 3 * 3600

SIDO = {
    "서울특별시": "서울", "부산광역시": "부산", "대구광역시": "대구", "인천광역시": "인천", "광주광역시": "광주",
    "대전광역시": "대전", "울산광역시": "울산", "세종특별자치시": "세종", "경기도": "경기", "강원도": "강원",
    "강원특별자치도": "강원", "충청북도": "충북", "충청남도": "충남", "전라북도": "전북", "전북특별자치도": "전북",
    "전라남도": "전남", "경상북도": "경북", "경상남도": "경남", "제주특별자치도": "제주", "제주도": "제주",
}
SHORT = set(SIDO.values())
POULTRY_WORDS = ("닭", "오리", "메추리", "거위", "칠면조", "꿩", "타조", "가금", "육계", "산란", "종계", "토종")
# 공식 전염병명 → 우리 질병 코드 (아는 것만, 나머지는 이름 그대로 보인다)
DISEASE_MAP = [
    (r"고병원성.*조류\s*인플루엔자|HPAI", "hpai"),
    (r"저병원성.*조류\s*인플루엔자|LPAI", "lpai"),
    (r"조류\s*인플루엔자", "aiv"),
    (r"뉴캣?캐?슬", "nd"),
    (r"가금\s*티푸스", "fowl_typhoid"),
    (r"추백리|살모넬라", "salmonella"),
    (r"마렉", "marek"),
    (r"전염성\s*기관지염", "ib"),
    (r"전염성\s*후두\s*기관염", "ilt"),
    (r"마이코플라즈?스?마", "mg_ms"),
    (r"F낭|감보로|전염성\s*낭", "ibd"),
    (r"뇌척수염", "ae"),
    (r"코라이자", "coryza"),
]
POULTRY_DISEASES = {"hpai", "lpai", "aiv", "nd", "fowl_typhoid", "salmonella", "marek", "ib", "ilt", "mg_ms", "ibd", "ae", "coryza"}


def api_key() -> str | None:
    return (os.environ.get("MAFRA_API_KEY") or "").strip() or None


def enabled() -> bool:
    return api_key() is not None


def disease_code(name: str) -> str | None:
    for pat, code in DISEASE_MAP:
        if re.search(pat, name or ""):
            return code
    return None


def _sido(tok: str) -> str | None:
    """시·도 이름 → 짧은 이름. 행정구역이 바뀐 새 이름(예: 전남광주통합특별시)은 앞에 나오는 옛 시·도 이름으로."""
    if tok in SIDO:
        return SIDO[tok]
    if tok in SHORT:
        return tok
    if re.search(r"(특별시|광역시|특별자치시|특별자치도|도)$", tok):
        hits = sorted((tok.find(k), k) for k in SHORT | {f[:2] for f in SIDO} if k in tok)
        for _, k in hits:
            if k in SHORT:
                return k
            full = next((v for f, v in SIDO.items() if f.startswith(k)), None)
            if full:
                return full
    return None


def split_place(addr: str | None) -> tuple[str | None, str | None, str | None]:
    """'충청남도 논산시 연무읍 ○○리 123' → ('충남', '논산', '충남 논산시 연무읍 ○○리'). 번지는 버린다."""
    toks = (addr or "").split()
    if not toks:
        return None, None, None
    sido = _sido(toks[0])
    rest = toks[1:] if sido else toks
    sigungu = None
    if rest and re.search(r"(시|군|구)$", rest[0]):
        sigungu = re.sub(r"(특례시|시|군|구)$", "", rest[0]) or rest[0]
    # 읍·면·동·리까지만 (숫자가 들어간 번지·산 번지 이후는 버린다)
    keep = []
    for t in rest:
        if re.search(r"\d", t) or t == "산":
            break
        keep.append(t)
        if len(keep) >= 4:
            break
    place = " ".join(([sido] if sido else []) + keep) or None
    return sido, sigungu, place


def _date(s) -> dt.date | None:
    s = re.sub(r"\D", "", str(s or ""))
    if len(s) < 8:
        return None
    try:
        return dt.date(int(s[:4]), int(s[4:6]), int(s[6:8]))
    except ValueError:
        return None


def _int(s) -> int | None:
    try:
        return int(float(str(s).replace(",", "")))
    except (TypeError, ValueError):
        return None


def parse(payload: dict) -> tuple[int, list[dict]]:
    """응답에서 (전체 건수, 행 목록). 오류 응답이면 RuntimeError."""
    body = payload.get(SERVICE) if isinstance(payload, dict) else None
    if body is None and isinstance(payload, dict):
        body = next((v for v in payload.values() if isinstance(v, dict) and ("row" in v or "result" in v)), payload)
    res = (body or {}).get("result") or {}
    code = str(res.get("code") or "")
    if code and not code.startswith("INFO-000") and not code.startswith("INFO-200"):  # 200: 자료 없음
        raise RuntimeError(f"가축질병발생정보 API 오류 {code}: {res.get('message') or ''}".strip())
    rows = body.get("row") or []
    if isinstance(rows, dict):
        rows = [rows]
    return _int(body.get("totalCnt")) or len(rows), rows


def to_record(r: dict) -> dict | None:
    occurred = _date(r.get("OCCRRNC_DE"))
    name = str(r.get("LKNTS_NM") or "").strip()
    if not occurred or not name:
        return None
    sido, sigungu, place = split_place(r.get("FARM_LOCPLC"))
    species = str(r.get("LVSTCKSPC_NM") or "").strip() or None
    code = disease_code(name)
    no = str(r.get("ICTSD_OCCRRNC_NO") or "").strip()
    if not no:  # 번호가 없으면 날짜·병명·장소로 대신
        no = f"x{occurred:%Y%m%d}-{abs(hash((name, place, species))) % 10**8}"
    return {
        "outbreak_no": no[:40], "disease_name": name[:100], "disease": code, "species": species and species[:100],
        "poultry": bool(species and any(w in species for w in POULTRY_WORDS)) or (code in POULTRY_DISEASES and not species),
        "sido": sido, "sigungu": sigungu and sigungu[:30], "place": place and place[:120],
        "legaldong": str(r.get("FARM_LOCPLC_LEGALDONG_CODE") or "")[:12] or None, "occurred_on": occurred,
        "heads": _int(r.get("OCCRRNC_LVSTCKCNT")), "agency": str(r.get("DGNSS_ENGN_NM") or "").strip()[:100] or None,
        "ceased_on": _date(r.get("CESSATION_DE")),
    }


def fetch_day(day: dt.date, *, opener=None) -> list[dict]:
    base = os.environ.get("MAFRA_API_BASE", DEFAULT_BASE).rstrip("/")
    key = api_key()
    if not key:
        raise RuntimeError("MAFRA_API_KEY 가 없습니다")
    out: list[dict] = []
    start = 1
    while True:
        url = f"{base}/{urllib.parse.quote(key)}/json/{SERVICE}/{start}/{start + 999}?OCCRRNC_DE={day:%Y%m%d}"
        raw = (opener or _open)(url)
        total, rows = parse(json.loads(raw))
        out.extend(rows)
        start += 1000
        if not rows or start > total:
            return out


def _open(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "bansuk/1"})
    with urllib.request.urlopen(req, timeout=20) as r:  # noqa: S310 (정해진 공공 API 주소)
        return r.read().decode("utf-8", errors="replace")


def upsert(db: Session, records: list[dict]) -> tuple[int, int]:
    from ..models import OfficialOutbreak

    now = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
    added = updated = 0
    for rec in records:
        row = db.query(OfficialOutbreak).filter(OfficialOutbreak.outbreak_no == rec["outbreak_no"]).first()
        if row is None:
            db.add(OfficialOutbreak(**rec, fetched_at=now))
            added += 1
        else:
            for k, v in rec.items():
                setattr(row, k, v)
            row.fetched_at = now
            updated += 1
    db.commit()
    return added, updated


def sync(db: Session, *, days: int | None = None, today: dt.date | None = None, opener=None, progress=None) -> dict:
    """받을 날짜 범위를 정해 하루씩 받는다. days를 주면 오늘부터 그만큼 앞까지."""
    from ..models import OfficialOutbreak

    today = today or dt.date.today()
    if days:
        start = today - dt.timedelta(days=days - 1)
    else:
        last = db.query(func.max(OfficialOutbreak.occurred_on)).scalar()
        start = (last - dt.timedelta(days=OVERLAP_DAYS)) if last else today - dt.timedelta(days=BACKFILL_DAYS - 1)
        start = max(start, today - dt.timedelta(days=BACKFILL_DAYS - 1))
    records: list[dict] = []
    d = start
    while d <= today:
        if progress:
            progress(d, start, today)
        for r in fetch_day(d, opener=opener):
            rec = to_record(r)
            if rec:
                records.append(rec)
        d += dt.timedelta(days=1)
    added, updated = upsert(db, records)
    log.info("공식 발생 %s~%s: %d건 (새로 %d, 고침 %d)", start, today, len(records), added, updated)
    return {"from": start.isoformat(), "to": today.isoformat(), "rows": len(records), "added": added, "updated": updated}


_last_run = 0.0


def maybe_sync(db: Session) -> None:
    """알림 반복에서 부른다: 키가 있고 마지막으로 받은 지 3시간이 지났으면 받는다."""
    import time

    from . import monitor

    global _last_run
    if not enabled() or time.time() - _last_run < EVERY_S:
        return
    _last_run = time.time()
    with monitor.track("official"):
        sync(db)
