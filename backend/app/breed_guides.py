"""국내에서 쓰는 산란계 품종사 사양관리 지침의 주령별 기준표 (모든 컨설팅사 공용 품종사 기준표).

표의 숫자는 지침서에 적힌 그대로 data/breed_guides/*.txt 에 옮겼다 (문서 쪽은 각 파일 첫 줄과 GUIDES 의 source_note). 서버가 켜질 때 ensure() 가 없는 것만 등록한다.
같은 내용이면 다시 등록하지 않고(내용 지문 source_sha256), 숫자를 고치면 지문이 바뀌어 새 기준표로 등록되고
예전 것은 쓰지 않음으로 돌린다 (지운 것이 아니라 기록으로 남는다).

주령: 지침의 N주령 = N번째 주(일령 7N-6 ~ 7N) → 이 시스템에서는 그 주 가운데 N - 0.5 에 점을 둔다
      (services/reference_pdf.py·엑셀 양식과 같은 규칙).
범위(최소~최대)로 적힌 값은 가운데를 기준값, 양 끝을 하한·상한으로 둔다.
표 안에서 스스로 맞지 않는 칸(누적값이 줄어드는 곳 등, 인쇄 오류로 보이는 것)은 그 점만 빼고, 앞뒤 점을 이어 쓴다.
빼는 칸은 ISA_SKIP 에 적어 둔다 (숫자를 만들어 넣지 않는다).
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
from pathlib import Path

DATA = Path(__file__).parent / "data" / "breed_guides"  # 표 원문 (한 줄 = 한 주령, 칸 설명은 파일 첫 줄 #)


def _rows(name: str) -> list[list[str]]:
    text = (DATA / f"{name}.txt").read_text(encoding="utf-8")
    return [ln.split() for ln in text.splitlines() if ln.strip() and not ln.lstrip().startswith("#")]


def _f(s: str) -> float:
    return float(s.replace(",", ""))


def _rng(s: str) -> tuple[float, float, float]:
    a, b = (_f(x) for x in s.split("-"))
    return round((a + b) / 2, 3), a, b


def _pt(out: dict, metric: str, week: int, value: float, low: float | None = None, high: float | None = None) -> None:
    """지침의 N주령 → 그 주 가운데(N-0.5). 같은 주령·지표가 두 표에 있으면 먼저 넣은 것(범위가 있는 표)을 둔다."""
    out.setdefault((metric, week - 0.5), {"metric": metric, "week": week - 0.5, "value": round(value, 3),
                                          "low": low, "high": high})


def _lohmann() -> dict:
    out: dict = {}
    for w, avg, lo, hi, _kj, feed, _cum in _rows("lohmann_rear"):
        _pt(out, "body_weight", int(w), _f(avg), _f(lo), _f(hi))
        _pt(out, "feed_g", int(w), _f(feed))
    for w, lo, hi in _rows("lohmann_bw"):
        _pt(out, "body_weight", int(w), (_f(lo) + _f(hi)) / 2, _f(lo), _f(hi))
    for w, hh_cum, _hh, hd, ew, _ewc, _m, _mc in _rows("lohmann_lay"):
        _pt(out, "lay", int(w), _f(hd))
        _pt(out, "hh_eggs_cum", int(w), _f(hh_cum))
        _pt(out, "egg_weight", int(w), _f(ew))
    return out


def _hyline() -> dict:
    out: dict = {}
    for w, bw_lo, bw_hi, f_lo, f_hi, wa_lo, wa_hi in _rows("hyline_rear"):
        _pt(out, "body_weight", int(w), (_f(bw_lo) + _f(bw_hi)) / 2, _f(bw_lo), _f(bw_hi))
        _pt(out, "feed_g", int(w), (_f(f_lo) + _f(f_hi)) / 2, _f(f_lo), _f(f_hi))
        _pt(out, "water_ml", int(w), (_f(wa_lo) + _f(wa_hi)) / 2, _f(wa_lo), _f(wa_hi))
    for w, bw, feed, hd, _hdc, hhc, ew, _mass, mort in _rows("hyline_lay"):
        v, lo, hi = _rng(bw)
        _pt(out, "body_weight", int(w), v * 1000, lo * 1000, hi * 1000)
        _pt(out, "feed_g", int(w), *_rng(feed))
        _pt(out, "lay", int(w), *_rng(hd))
        _pt(out, "hh_eggs_cum", int(w), *_rng(hhc))
        _pt(out, "egg_weight", int(w), *_rng(ew))
        _pt(out, "mort_cum", int(w), _f(mort))
    return out


# 이사브라운 산란 표에서 표 안의 다른 칸과 맞지 않아 빼는 점 (인쇄 오류로 보임)
#   수당 생산계란수: 35주령 94(34주령과 같음), 63주령 279·64주령 271(누계가 줄어듦)
#   생존율: 36주령 94.4·79주령 94.0 (앞뒤 주령은 98.5→98.4, 94.9→94.8 로 이어짐)
ISA_SKIP = {("hh_eggs_cum", 35), ("hh_eggs_cum", 63), ("hh_eggs_cum", 64), ("mort_cum", 36), ("mort_cum", 79)}


def _isa() -> dict:
    out: dict = {}
    for w, f_lo, f_hi, _c_lo, _c_hi, bw_lo, bw_hi in _rows("isa_rear"):
        _pt(out, "feed_g", int(w), (_f(f_lo) + _f(f_hi)) / 2, _f(f_lo), _f(f_hi))
        _pt(out, "body_weight", int(w), (_f(bw_lo) + _f(bw_hi)) / 2, _f(bw_lo), _f(bw_hi))
    for w, hd, ew, _mass, feed, _fcr, hh, _hm, _hf, _hfcr, surv, bw in _rows("isa_lay"):
        wk = int(w)
        vals = {"lay": _f(hd), "egg_weight": _f(ew), "feed_g": _f(feed), "hh_eggs_cum": _f(hh),
                "mort_cum": round(100 - _f(surv), 2), "body_weight": _f(bw)}
        for m, v in vals.items():
            if (m, wk) not in ISA_SKIP:
                _pt(out, m, wk, v)
    return out


GUIDES = [
    {"key": "lohmann_brown_lite", "build": _lohmann,
     "name": "로만 브라운-라이트 (국내 사양관리 지침서)", "breed": "로만 브라운-라이트",
     "aliases": ["로만브라운", "로만 브라운", "로만브라운라이트", "로만", "Lohmann Brown", "Lohmann Brown-Lite"],
     "source_title": "로만 브라운-라이트 산란계 사양관리 지침서 (로만 양계육종회사)", "source_date": "2008",
     "source_note": "4쪽 성장 곡선 체중 범위, 6쪽 육성계 체중·사료, 23~24쪽 산란능력 표준 (산란율은 헨데이). "
                    "발행일 표기가 없어 파일 작성 연도(2008)를 적음. 산란기 사료·폐사 표는 지침서에 없음",
     "file": "로만브라운_사양관리_매뉴얼.pdf"},
    {"key": "hyline_brown_kr2021", "build": _hyline,
     "name": "하이라인 브라운 (국내 사양관리 지침 2021)", "breed": "하이라인 브라운",
     "aliases": ["하이라인브라운", "하이라인", "Hy-Line Brown", "HyLine Brown", "HLB"],
     "source_title": "하이라인 브라운 사양관리 기록부 (하이라인브라운 사양관리 지침 2021)", "source_date": "2021",
     "source_note": "5쪽 표1 산란기간 표준 능력표(범위), 15쪽 표3 육성기간 표준체중(케이지 사육 칸)·사료·음수. "
                    "평사·방목 육성 체중은 표3 의 별도 칸(조금 낮음)",
     "file": "하이라인.pdf"},
    {"key": "isa_brown_update", "build": _isa,
     "name": "이사 브라운 (업데이트 표준)", "breed": "이사 브라운",
     "aliases": ["이사브라운", "이사", "ISA Brown", "Isa Brown", "ISA"],
     "source_title": "이사브라운 사양관리 매뉴얼 · 업데이트된 육성기 체중·사료섭취량 표와 산란능력 표준(HD·HH)", "source_date": None,
     "source_note": "2003년 매뉴얼의 표를 대신하는 업데이트 표(사진 2장, 발행일 표기 없음). 표 안에서 맞지 않는 "
                    "수당 생산계란수 35·63·64주령, 생존율 36·79주령은 빼고 앞뒤를 이어 씀",
     "file": "이사브라운_사양관리_매뉴얼.pdf + 업데이트 표 사진 2장"},
]
RETRIEVED = dt.date(2026, 12, 23)  # 지침서를 받은 날


def points(g: dict) -> list[dict]:
    return sorted(g["build"]().values(), key=lambda p: (p["metric"], p["week"]))


def fingerprint(g: dict) -> str:
    meta = {k: g[k] for k in ("key", "name", "breed", "aliases", "source_title", "source_date", "source_note")}
    return hashlib.sha256(json.dumps([meta, points(g)], ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def ensure(db) -> list[int]:
    """없는 기준표만 등록한다. 숫자를 고친 새 판이면 새로 등록하고 예전 판을 가리키던 농장·계사·계군 설정을 새 판으로 옮긴다."""
    from .models import Farm, FarmEconomics, Flock, House, ReferencePoint, ReferenceSet  # noqa: F401

    made = []
    for g in GUIDES:
        sha = fingerprint(g)
        tag = f"breed_guides:{g['key']}"
        if db.query(ReferenceSet.id).filter(ReferenceSet.source_sha256 == sha).first():
            continue
        old = [s.id for s in db.query(ReferenceSet).filter(ReferenceSet.source_file == tag, ReferenceSet.active.is_(True))]
        s = ReferenceSet(kind="official", consultancy_id=None, name=g["name"], breed=g["breed"], breed_aliases=g["aliases"],
                         source_title=g["source_title"], source_date=g["source_date"], source_note=g["source_note"][:300],
                         retrieved_on=RETRIEVED, source_file=tag, source_sha256=sha, active=True)
        db.add(s)
        db.flush()
        for p in points(g):
            db.add(ReferencePoint(set_id=s.id, **p))
        if old:
            for model in (FarmEconomics, Flock, House):
                db.query(model).filter(model.reference_set_id.in_(old)).update({model.reference_set_id: s.id}, synchronize_session=False)
            db.query(ReferenceSet).filter(ReferenceSet.id.in_(old)).update({ReferenceSet.active: False}, synchronize_session=False)
        made.append(s.id)
    if made:
        db.commit()
    return made
