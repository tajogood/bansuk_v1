"""점검 서류: 쌓인 기록을 기간으로 묶어 기록부 모양의 표로 만든다. 서류는 한국 점검용이라 한국어로만 낸다.

근거 (가축전염병 예방법 시행규칙): 소독은 주 1회 이상(제20조 제8항), 소독실시기록부는 마지막으로 적은 날부터 1년 보관·전자적 보관 가능
(제20조 제9항), 출입기록(제20조의2). 여기서 만드는 표는 별지 서식을 그대로 옮긴 것이 아니라 같은 내용을 정리한 것이다.

gaps 는 화면에서만 보이는 '빠진 것'이고 서류에는 인쇄하지 않는다. 없는 기록을 지어내지 않는다.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict

from sqlalchemy.orm import Session

from ..models import (BiosecurityLog, DailyRecord, EggShipment, Farm, Flock, FlockLocation, LabSample, LabSubmission, MedicationLog, Vaccination, Vaccine)
from .farmops import GRADE_LABEL
from .check_engine import ROUTE_KO
from .flocks import age_days
from .records import withdrawal_until

KINDS = ["flock", "disinfect", "visit", "med", "vacc", "mort", "feed", "lab", "ship"]
MED_ROUTE = {"water": "음수", "feed": "사료 혼합", "injection": "주사", "spray": "분무", "other": "기타"}
LAB_KIND = {"pcr": "PCR", "serology": "혈청검사", "culture": "세균검사", "other": "기타검사"}
MAX_HOUSES = 8  # 폐사 기록부 한 표에 들어가는 동 수


def _ymd(d: dt.date | None) -> str:
    return d.strftime("%Y.%m.%d") if d else ""


def _n(v) -> str:
    return f"{v:,.0f}" if v is not None else ""


def _ranges(days: list[dt.date], start: dt.date, end: dt.date, limit: int) -> list[str]:
    """start~end 에서 기록이 limit 일 넘게 끊긴 구간."""
    marks = [start - dt.timedelta(days=1), *sorted(set(days)), end + dt.timedelta(days=1)]
    return [f"{_ymd(a + dt.timedelta(days=1))} ~ {_ymd(b - dt.timedelta(days=1))} ({(b - a).days - 1}일)"
            for a, b in zip(marks, marks[1:], strict=False) if (b - a).days - 1 >= limit]


def build(db: Session, farm: Farm, start: dt.date, end: dt.date, kinds: list[str], today: dt.date, ship: bool) -> dict:
    names = {h.id: h.name for h in farm.houses}
    end = min(end, today)
    flocks = {f.id: f for f in db.query(Flock).filter(Flock.farm_id == farm.id)}
    locs = [x for x in db.query(FlockLocation).filter(FlockLocation.flock_id.in_(flocks or {0})).order_by(FlockLocation.house_id, FlockLocation.from_date)
            if x.from_date <= end and (x.to_date is None or x.to_date >= start)]
    hs = lambda ids: ", ".join(names.get(i, "?") for i in (ids or []))  # noqa: E731
    out = []

    def add(key: str, title: str, cols: list[tuple[str, float]], rows: list[list[str]], gaps: list[str] | None = None, note: str | None = None):
        """cols: (이름, 폭 비율)"""
        out.append({"key": key, "title": title, "cols": [{"label": c, "w": w} for c, w in cols], "rows": rows, "gaps": gaps or [], "note": note})

    if "flock" in kinds:
        last = {}
        for hid, d, n in (db.query(DailyRecord.house_id, DailyRecord.date, DailyRecord.bird_count)
                          .filter(DailyRecord.farm_id == farm.id, DailyRecord.date <= end, DailyRecord.date >= start - dt.timedelta(days=60)).order_by(DailyRecord.date)):
            if n is not None:
                last[(hid, d)] = n
        rows = []
        for x in locs:
            f = flocks[x.flock_id]
            until = min(x.to_date or end, end)
            cnt = next((n for (hid, d), n in reversed(last.items()) if hid == x.house_id and x.from_date <= d <= until), None)
            state = f"출하 {_ymd(f.closed_on)}" if f.closed_on and f.closed_on <= end else f"이동 {_ymd(x.to_date)}" if x.to_date and x.to_date <= end else "사육 중"
            rows.append([names.get(x.house_id, "?"), x.code or "", f.breed or "", _ymd(f.placed_on), _n((f.placed_count or 0) + (f.extra_count or 0) or None),
                         f.hatchery or "", f"{age_days(f, until)}일령", _n(cnt), state])
        add("flock", "계군 사육 현황", [("계사", 1), ("계군번호", 2.2), ("품종", 1.6), ("입추일", 1.4), ("입추 수수", 1.2), ("부화장·구입처", 1.7), ("일령", 1.1), ("사육 수수", 1.2), ("상태", 1.7)],
            rows, [f"{r[0]}: 품종이 비어 있음" for r in rows if not r[2]] + [f"{r[0]}: 부화장·구입처가 비어 있음" for r in rows if not r[5]])

    bio = db.query(BiosecurityLog).filter(BiosecurityLog.farm_id == farm.id, BiosecurityLog.date >= start, BiosecurityLog.date <= end)
    bio = bio.order_by(BiosecurityLog.date, BiosecurityLog.time, BiosecurityLog.id).all() if {"disinfect", "visit"} & set(kinds) else []
    if "disinfect" in kinds:
        xs = [b for b in bio if b.kind == "disinfect"]
        gaps = [f"소독 기록이 7일 넘게 없음: {g}" for g in _ranges([b.date for b in xs], start, end, 7)]
        n = sum(1 for b in xs if not b.dilution)
        gaps += [f"희석배수가 비어 있는 기록 {n}건"] if n else []
        n = sum(1 for b in xs if not b.person)
        gaps += [f"실시자가 비어 있는 기록 {n}건"] if n else []
        add("disinfect", "소독 실시 기록부", [("일자", 1.4), ("시각", 0.8), ("소독한 곳", 2), ("계사", 1.6), ("소독약품", 2), ("희석배수", 1.1), ("실시자", 1.2), ("비고", 1.8)],
            [[_ymd(b.date), b.time or "", b.area or "", hs(b.house_ids), b.product or "", b.dilution or "", b.person or "", b.note or ""] for b in xs], gaps,
            "가축전염병 예방법 시행규칙 제20조: 주 1회 이상 소독, 마지막 기재일부터 1년 보관")
    if "visit" in kinds:
        xs = [b for b in bio if b.kind != "disinfect"]
        gaps = [] if xs else ["이 기간의 출입 기록이 없음"]
        for lab, bad in (("성명·차량번호", lambda b: not (b.person or b.vehicle_no)), ("출입 목적", lambda b: not b.purpose), ("연락처", lambda b: not b.phone)):
            n = sum(1 for b in xs if bad(b))
            gaps += [f"{lab}이(가) 비어 있는 기록 {n}건".replace("목적이(가)", "목적이").replace("번호이(가)", "번호가").replace("처이(가)", "처가")] if n else []
        add("visit", "출입 기록부 (사람·차량)", [("일자", 1.4), ("시각", 0.8), ("구분", 0.7), ("차량번호", 1.4), ("성명", 1.1), ("소속", 1.6), ("연락처", 1.6), ("출입 목적", 1.5), ("소독", 0.7)],
            [[_ymd(b.date), b.time or "", "차량" if b.kind == "vehicle" else "사람", b.vehicle_no or "", b.person or "", b.org or "", b.phone or "", b.purpose or "",
              "실시" if b.disinfected else "미실시"] for b in xs], gaps, "가축전염병 예방법 시행규칙 제20조의2")
    if "med" in kinds:
        xs = (db.query(MedicationLog).filter(MedicationLog.farm_id == farm.id, MedicationLog.start_date <= end, MedicationLog.end_date >= start)
              .order_by(MedicationLog.start_date, MedicationLog.id).all())
        gaps = []
        for lab, k in (("처방 수의사가", "prescriber"), ("용량이", "dose"), ("사유가", "reason")):
            n = sum(1 for m in xs if not getattr(m, k))
            gaps += [f"{lab} 비어 있는 기록 {n}건"] if n else []
        add("med", "동물용의약품 투약 기록부", [("투약 기간", 2.1), ("계사", 1.3), ("약품", 1.9), ("방법", 1), ("용량", 1.5), ("투약 사유", 1.6), ("처방 수의사", 1.2), ("휴약일수", 0.9), ("휴약 종료일", 1.4)],
            [[_ymd(m.start_date) + (f" ~ {_ymd(m.end_date)}" if m.end_date != m.start_date else ""), hs(m.house_ids), m.medicine_name, MED_ROUTE.get(m.route, m.route), m.dose or "",
              m.reason or "", m.prescriber or "", f"{m.withdrawal_days or 0}일", _ymd(withdrawal_until(m))] for m in xs], gaps)
    if "vacc" in kinds:
        vs = {v.id: v for v in db.query(Vaccine)}
        xs = (db.query(Vaccination).filter(Vaccination.flock_id.in_(flocks or {0}), Vaccination.date >= start, Vaccination.date <= end)
              .order_by(Vaccination.date, Vaccination.id).all())

        def where(v: Vaccination) -> str:
            if v.house_id:
                return names.get(v.house_id, "")
            return next((names.get(x.house_id, "") for x in locs if x.flock_id == v.flock_id and x.from_date <= v.date and (x.to_date is None or v.date <= x.to_date)), "")

        n = sum(1 for v in xs if not v.lot)
        add("vacc", "백신 접종 기록부", [("접종일", 1.4), ("계사", 1), ("일령", 1), ("백신", 2.6), ("방법", 1.2), ("접종 수수", 1.2), ("제조번호", 1.4), ("비고", 1.8)],
            [[_ymd(v.date), where(v), f"{age_days(flocks[v.flock_id], v.date)}일령", vs[v.vaccine_id].name if v.vaccine_id in vs else "",
              ROUTE_KO.get(v.route or (vs[v.vaccine_id].route if v.vaccine_id in vs else "") or "", ""), _n(v.birds), v.lot or "", v.note or ""] for v in xs],
            [f"제조번호가 비어 있는 기록 {n}건"] if n else [])
    recs = []
    if {"mort", "feed"} & set(kinds):
        recs = (db.query(DailyRecord).filter(DailyRecord.farm_id == farm.id, DailyRecord.date >= start, DailyRecord.date <= end).order_by(DailyRecord.date).all())
    if "mort" in kinds:
        by: dict[dt.date, dict[int, DailyRecord]] = defaultdict(dict)
        for r in recs:
            by[r.date][r.house_id] = r
        order = [h.id for h in sorted(farm.houses, key=lambda h: (h.sort_order or 0, h.id)) if any(h.id in x for x in by.values())]
        gaps = []
        for hid in order:
            miss = 0
            for x in locs:
                if x.house_id != hid:
                    continue
                f = flocks[x.flock_id]
                d, z = max(start, x.from_date), min(end, today - dt.timedelta(days=1), x.to_date or end, f.closed_on or end)  # 오늘은 아직 적기 전일 수 있다
                while d <= z:
                    r = by.get(d, {}).get(hid)
                    miss += r is None or r.mortality is None
                    d += dt.timedelta(days=1)
            if miss:
                gaps.append(f"{names[hid]}: 폐사 기록이 없는 날 {miss}일")

        def cell(r: DailyRecord | None) -> str:
            if r is None or r.mortality is None:
                return ""
            return f"{r.mortality:,}" + (f" (도태 {r.cull:,})" if r.cull else "")

        for k in range(0, max(len(order), 1), MAX_HOUSES):
            part = order[k:k + MAX_HOUSES]
            rows = [[_ymd(d), *[cell(x.get(h)) for h in part], _n(sum((x[h].mortality or 0) + (x[h].cull or 0) for h in part if h in x))]
                    for d, x in sorted(by.items()) if any(h in x for h in part)]
            if rows:
                rows.append(["합계", *[_n(sum((x[h].mortality or 0) + (x[h].cull or 0) for x in by.values() if h in x)) for h in part],
                             _n(sum((x[h].mortality or 0) + (x[h].cull or 0) for x in by.values() for h in part if h in x))])
            add("mort" if k == 0 else f"mort{k}", "폐사 기록부" + (f" ({k // MAX_HOUSES + 1})" if len(order) > MAX_HOUSES else ""),
                [("일자", 1.3), *[(names[h], 1) for h in part], ("계", 0.9)], rows, gaps if k == 0 else [], "단위: 수. 계는 폐사와 도태를 더한 값")
    if "feed" in kinds:
        xs = [r for r in recs if r.feed_in_kg]
        add("feed", "사료 입고 기록부", [("입고일", 1.4), ("계사", 1), ("사료 회사", 1.8), ("사료 종류", 1.8), ("입고량 (kg)", 1.3)],
            [[_ymd(r.date), names.get(r.house_id, ""), r.feed_brand or "", r.feed_type or "", _n(r.feed_in_kg)] for r in xs],
            [f"사료 회사가 비어 있는 기록 {n}건"] if (n := sum(1 for r in xs if not r.feed_brand)) else [])
    if "lab" in kinds:
        xs = (db.query(LabSubmission).filter(LabSubmission.farm_id == farm.id, LabSubmission.status == "issued", LabSubmission.sampled_on >= start, LabSubmission.sampled_on <= end)
              .order_by(LabSubmission.sampled_on, LabSubmission.id).all())
        smp: dict[int, list[LabSample]] = defaultdict(list)
        for x in db.query(LabSample).filter(LabSample.submission_id.in_([s.id for s in xs] or [0]), LabSample.control.is_(False)):
            smp[x.submission_id].append(x)

        def res(s: LabSubmission) -> str:
            ys = smp.get(s.id, [])
            if s.kind == "serology" or not ys:
                return "성적서 참조"
            return f"양성 {sum(y.result == 'positive' for y in ys)} / 시료 {len(ys)}"

        add("lab", "질병검사 실시 내역", [("채취일", 1.4), ("접수번호", 1.9), ("계사", 1.2), ("구분", 1.1), ("검사 항목", 2.6), ("결과", 1.7), ("발행일", 1.4)],
            [[_ymd(s.sampled_on), s.report_no or "", s.house_label or names.get(s.house_id, ""), LAB_KIND.get(s.kind, s.kind), s.target or s.title or "", res(s), _ymd(s.issued_on)] for s in xs])
    if "ship" in kinds and ship:
        xs = db.query(EggShipment).filter(EggShipment.farm_id == farm.id, EggShipment.date >= start, EggShipment.date <= end).order_by(EggShipment.date, EggShipment.id).all()
        add("ship", "계란 출하 기록부", [("출하일", 1.4), ("거래처", 2.4), ("규격", 1.2), ("수량 (판)", 1.3), ("비고", 2)],
            [[_ymd(x.date), x.buyer, GRADE_LABEL.get(x.grade, x.grade), _n(x.trays), x.note or ""] for x in xs])
    return {"farm": {"id": farm.id, "name": farm.name, "region": farm.region}, "from": start.isoformat(), "to": end.isoformat(), "made_on": today.isoformat(), "docs": out}
