"""'농장 데모 둘러보기'용 데모 DB에 가상 자료를 만든다. 실제 농장 자료는 하나도 쓰지 않는다 (app.demo_rebuild 가 부른다).

    DATABASE_URL=postgresql+psycopg://.../bansuk_demo python -m app.demo_static

- 기본 데모(app.seed)로 농장·계군·부검·백신·검사를 만든 뒤, 이름을 가상 이름으로 바꾸고
- 일일 기록을 최근 6개월(180일)만 남겨 다시 만든다. 곡선(산란율·사료·폐사·난중·규격 비율)은
  산란계 농장에서 흔히 보이는 모양을 몇 개의 매개변수로 흉내 낸 것이며 실제 기록 값을 옮기지 않았다.
- 출하·거래처·약품·방역 기록·단가, 혈청·PCR·세균 성적서(소견 포함)를 더한다.
"""
from __future__ import annotations

import datetime as dt
import math
import os
import random

CONSULTANCY = "그린필드"
LAB_NAME = "그린필드 가금진단연구소"
DAYS = 180
FARM_RENAME = {"데모농장": "햇살농장", "가상농장 가": "푸른들농장", "가상농장 나": "새벽농장", "가상농장 다": "한울농장",
               "가상농장 라": "솔밭농장", "가상농장 마": "들녘농장", "가상농장 바": "늘봄농장", "가상농장 사": "청솔농장"}
USER_RENAME = {"데모 관리자": "김도윤 대표", "데모 수의사": "이서연 수의사", "데모 농장주": "박햇살 농장주"}


# ---------------------------------------------------------------- 곡선 (주령 w 기준)

def lay(w: float, level=1.0, shift=0.0) -> float:
    """산란율 0~1: 18주 무렵 시작, 25주께 0.92 안팎 정점, 40주 뒤 주당 약 0.27%p 하락."""
    if w < 17.5:
        return 0.0
    rise = 1 / (1 + math.exp(-1.15 * (w - 20.6 - shift)))
    peak = 0.925 * level
    decline = 0.0027 * max(0.0, w - 40)
    return max(0.0, min(0.975, peak * rise - decline))


def feed_g(w: float) -> float:
    """수당 사료 섭취량 (g/일)."""
    if w < 13:
        return 18 + (80 - 18) * (w / 13) ** 1.15
    if w < 17.5:
        return 80 + 0.4 * (w - 13)
    if w < 24:
        return 82 + (116 - 82) * (w - 17.5) / 6.5
    return 116 + 0.11 * (w - 24)


def mort_pct(w: float) -> float:
    """하루 폐사율 (%)."""
    if w < 3:
        return 0.04 - 0.011 * w
    if w < 19:
        return 0.006
    if w < 23:
        return 0.006 + 0.004 * (w - 19)
    if w < 60:
        return 0.012 + 0.0001 * (w - 23)
    return 0.016 + 0.0009 * (w - 60)


def egg_w(w: float) -> float:
    if w < 18:
        return 0.0
    if w < 24:
        return 47 + (58 - 47) * (w - 18) / 6
    if w < 36:
        return 58 + (63.2 - 58) * (w - 24) / 12
    return 63.2 + 0.03 * (w - 36)


def grades(ew: float, w: float) -> dict[str, float]:
    """난중으로 규격 비율 (왕·특·대·중·소) + 무대란·깨진 알."""
    def band(lo, hi, s=1.6):  # 정규분포 난중(평균 ew, sd 4.2)이 lo~hi 에 들 비율
        f = lambda x: 0.5 * (1 + math.erf((x - ew) / (4.2 * math.sqrt(2))))  # noqa: E731
        return max(0.0, f(hi) - f(lo))
    g = {"jumbo": band(68, 99), "xl": band(60, 68), "l": band(52, 60), "m": band(44, 52), "s": band(0, 44)}
    tot = sum(g.values()) or 1
    mudae = 0.013 + 0.0006 * max(0, w - 40)
    broken = 0.004 + 0.00008 * max(0, w - 40)
    keep = 1 - mudae - broken - 0.001
    out = {k: v / tot * keep for k, v in g.items()}
    out.update(mudae=mudae, broken=broken, double=0.001 if w < 40 else 0.0004)
    return out


def body_w(w: float) -> float:
    """체중 kg (육성기)."""
    return round(0.04 + 1.62 * (1 - math.exp(-w / 8.5)) ** 1.6, 3)


# ---------------------------------------------------------------- 만들기

def build() -> None:
    # 이 작업은 DB를 통째로 지우고 다시 만든다. 이름에 demo가 든 DB에서만 (실제 DB를 지우는 사고 방지)
    if "demo" not in os.environ.get("DATABASE_URL", "").rsplit("/", 1)[-1]:
        raise SystemExit("데모 DB(이름에 demo가 든 DB)에서만 실행합니다. DATABASE_URL을 확인하세요")
    os.environ["BANSUK_CONSULTANCY_NAME"] = CONSULTANCY
    from . import seed as S
    from .db import SessionLocal
    from .models import (Consultancy, DailyRecord, Farm, Flock, FlockLocation, House, LabSubmission, User, VaccineProgram)

    S.seed(reset=True)
    db = SessionLocal()
    today = dt.date.today()
    start = today - dt.timedelta(days=DAYS - 1)
    rnd = random.Random(2026)

    # 1) 이름
    for f in db.query(Farm):
        f.name = FARM_RENAME.get(f.name, f.name)
        f.code = None  # 새 이름으로 약칭을 다시 만든다
    for u in db.query(User):
        u.name = USER_RENAME.get(u.name, u.name)
    for p in db.query(VaccineProgram):
        p.name = p.name.replace("반석 ", "").replace("반석", "기본") or "산란계 기본 프로그램"
        if p.description:
            p.description = p.description.replace("반석", "컨설팅사")
    for fl in db.query(Flock):
        if fl.program_name:
            fl.program_name = fl.program_name.replace("반석 ", "")
    for s in db.query(LabSubmission):
        if s.report_no:
            s.report_no = s.report_no.replace("DEMO-SERO-", "GF26-SERO-").replace("DEMO-PCR-", "GF26-PCR-")
    c = db.query(Consultancy).first()
    c.name = CONSULTANCY
    db.commit()

    # 2) 일일 기록: 최근 180일만, 곡선으로 다시
    db.query(DailyRecord).delete()
    db.commit()
    scen = {  # (농장, 동): (수준, 성성숙 이동(주), 최근 급락 시작 며칠 전, 마지막 입력 며칠 전)
        ("새벽농장", "2동"): (0.97, 0.2, 9, 0), ("한울농장", None): (1.0, 0.0, None, 1), ("솔밭농장", None): (0.93, 0.4, None, 1),
        ("들녘농장", None): (1.02, -0.2, None, 0), ("늘봄농장", None): (0.95, 0.3, None, 4), ("햇살농장", "3동"): (1.0, -0.3, None, 1),
    }
    farm_of = {f.id: f for f in db.query(Farm)}
    house_of = {h.id: h for h in db.query(House)}
    n_rec = 0
    for loc in db.query(FlockLocation).all():
        h, fl = house_of[loc.house_id], db.get(Flock, loc.flock_id)
        f = farm_of[h.farm_id]
        if f.name not in FARM_RENAME.values() or not db.query(House).filter_by(farm_id=f.id).count():
            continue
        d0 = max(loc.from_date, start)
        last_lag = 1
        lvl, sh, drop = rnd.uniform(0.95, 1.0), rnd.uniform(-0.2, 0.6), None
        key = (f.name, h.name) if (f.name, h.name) in scen else (f.name, None)
        if key in scen:
            lvl, sh, drop, last_lag = scen[key]
        d1 = loc.to_date or (today - dt.timedelta(days=last_lag))
        if d1 < d0:
            continue
        # 시작 수수: 전입 수수에서 그동안 폐사를 대충 뺀다
        count = loc.start_count or 50000
        if d0 > loc.from_date:
            wk0, wk1 = (loc.from_date - fl.placed_on).days / 7, (d0 - fl.placed_on).days / 7
            count = int(count * (1 - sum(mort_pct(wk0 + i / 7) for i in range(int((wk1 - wk0) * 7))) / 100))
        brand = rnd.choice(["대한사료", "우리사료", "새날사료"])
        d = d0
        while d <= d1:
            age = (d - fl.placed_on).days + 1
            w = age / 7
            back = (today - d).days
            factor = 1.0
            if drop is not None and back <= drop:
                factor = 1 - 0.018 * (drop - back + 1)
            season = 1 + 0.004 * math.sin((d.timetuple().tm_yday - 200) / 365 * 2 * math.pi)  # 여름 더위
            mort = max(0, int(rnd.gauss(count * mort_pct(w) / 100 * (3.2 if factor < 1 else 1), max(1.5, count * 0.00004))))
            count -= mort
            rec = dict(farm_id=f.id, house_id=h.id, flock_id=fl.id, date=d, bird_count=count, mortality=mort, source="manual")
            fg = feed_g(w) * season * (0.96 if factor < 1 else 1) * rnd.gauss(1, 0.012)
            rec["feed_kg"] = round(count * fg / 1000, -1)
            rec["water_l"] = round(rec["feed_kg"] * rnd.gauss(1.76, 0.05), -1)
            doy = d.timetuple().tm_yday
            base_t = 22 + 4 * math.sin((doy - 110) / 365 * 2 * math.pi)
            rec["temp_min"], rec["temp_max"] = round(base_t - 3 + rnd.gauss(0, 0.8), 1), round(base_t + 3 + rnd.gauss(0, 0.9), 1)
            out_t = 12 + 14 * math.sin((doy - 110) / 365 * 2 * math.pi)
            rec["out_temp_min"], rec["out_temp_max"] = round(out_t - 5 + rnd.gauss(0, 2), 1), round(out_t + 5 + rnd.gauss(0, 2), 1)
            rec["humidity"] = round(rnd.gauss(62, 6))
            rec["feed_brand"] = brand
            if h.kind == "rearing":
                if age % 7 == 0:
                    rec["body_weight"] = round(body_w(w) * rnd.gauss(1, 0.02), 3)
                    rec["uniformity"] = round(rnd.gauss(86, 3), 1)
                rec["feed_type"] = "육추" if w < 6 else "육성전기" if w < 12 else "육성후기"
                rec["light_hours"] = max(10, 23 - int(w))
            else:
                r = lay(w, lvl, sh) * factor * rnd.gauss(1, 0.011)
                eggs = int(count * max(0.0, r))
                ew = egg_w(w)
                if eggs:
                    for g, share in grades(ew, w).items():
                        rec[f"egg_{g}"] = round(eggs * share / 30) * 30
                    rec["egg_weight"] = round(ew + rnd.gauss(0, 0.35), 2)
                rec["feed_type"] = "산란초기" if w < 30 else "산란중기" if w < 55 else "산란후기"
                rec["light_hours"] = 16
            if d.weekday() == 1:
                rec["feed_in_kg"] = round(rec["feed_kg"] * 7 * rnd.uniform(0.95, 1.05), -2)
            db.add(DailyRecord(**rec))
            n_rec += 1
            d += dt.timedelta(days=1)
    db.commit()
    print(f"일일 기록 {n_rec}건 (최근 {DAYS}일)")

    farm = db.query(Farm).filter_by(name="햇살농장").one()
    owner = db.query(User).filter_by(role="farm_owner").first()
    vet = db.query(User).filter_by(role="bansuk_vet").first()
    _extras(db, farm, owner, vet, today, rnd)
    _lab(db, vet, today, rnd)
    _lab_more(db, vet, today)
    _consult(db, farm, vet, today)
    _weather(db, farm, today)
    _refs(db)
    db.close()
    print("데모 자료 완료")


def _extras(db, farm, owner, vet, today, rnd) -> None:
    from .models import (BiosecurityLog, BirdShipment, DailyRecord, EggShipment, FarmEconomics, FeedProduct, Flock, FlockLocation,
                         House, Medicine, MedicationLog, Partner)

    buyers = [("한빛유통", {"jumbo": 6100, "xl": 5700, "l": 5200, "m": 4700}), ("푸른마트 물류", {"xl": 5800, "l": 5300}),
              ("새날식품", {"jumbo": 6000, "xl": 5650, "l": 5150, "m": 4650, "mudae": 3000})]
    for name, prices in buyers:
        db.add(Partner(farm_id=farm.id, kind="egg", name=name, contact="담당 " + rnd.choice(["김", "이", "최"]) + "과장",
                       phone=f"010-{rnd.randint(2000, 9999)}-{rnd.randint(1000, 9999)}", prices=prices))
    db.add(Partner(farm_id=farm.id, kind="bird", name="동산 노계상회", prices={"bird": 900}))
    feed_p = Partner(farm_id=farm.id, kind="feed", name="대한사료")
    db.add(feed_p)
    db.add(Partner(farm_id=farm.id, kind="medicine", name="그린동물약품"))
    db.flush()
    for nm, stg, pr in (("산란초기", "peak", 620), ("산란중기", "mid", 600), ("산란후기", "late", 585), ("육성후기", "grower", 640)):
        db.add(FeedProduct(farm_id=farm.id, partner_id=feed_p.id, name=nm, stage=stg, price_per_kg=pr))
    db.merge(FarmEconomics(farm_id=farm.id, egg_prices={"jumbo": 6050, "xl": 5650, "l": 5150, "m": 4650, "s": 4100, "double": 5000, "mudae": 3000,
                                                       "muzung": 3500, "crack": 2500, "broken": 0},
                           feed_price=605, other_cost=11.5))

    # 계란 출고: 사흘마다 거래처별로 그동안 낳은 만큼
    recs = db.query(DailyRecord).filter(DailyRecord.farm_id == farm.id).all()
    by_day: dict[dt.date, dict[str, int]] = {}
    for r in recs:
        dd = by_day.setdefault(r.date, {})
        for g in ("jumbo", "xl", "l", "m", "mudae"):
            dd[g] = dd.get(g, 0) + (getattr(r, f"egg_{g}") or 0)
    days = sorted(by_day)
    acc: dict[str, int] = {}
    for i, d in enumerate(days):
        for g, v in by_day[d].items():
            acc[g] = acc.get(g, 0) + v
        if i % 3 == 2:
            for g, v in acc.items():
                if v < 300:
                    continue
                b = buyers[0] if g in ("jumbo", "m") else buyers[i % 2 + 1] if g != "mudae" else buyers[2]
                price = b[1].get(g, 5000) + rnd.choice([-100, 0, 0, 100])
                db.add(EggShipment(farm_id=farm.id, date=d, buyer=b[0], grade=g, trays=round(v / 30 * rnd.uniform(0.97, 1.0)),
                                   price=price, created_by=owner.id))
            acc = {}

    # 노계 출하: 최근 6개월 안에 끝난 계군
    for loc in db.query(FlockLocation).join(House).filter(House.farm_id == farm.id, FlockLocation.to_date.isnot(None),
                                                           FlockLocation.to_date >= today - dt.timedelta(days=DAYS)):
        fl = db.get(Flock, loc.flock_id)
        last = db.query(DailyRecord).filter_by(flock_id=fl.id).order_by(DailyRecord.date.desc()).first()
        if last:
            db.add(BirdShipment(farm_id=farm.id, flock_id=fl.id, house_id=loc.house_id, date=loc.to_date, count=last.bird_count,
                                buyer="동산 노계상회", price=900, avg_weight=1.92, full=True, created_by=owner.id))
            fl.status, fl.closed_on, fl.close_reason = "closed", loc.to_date, "shipped"

    # 약품·투약·방역
    meds = [Medicine(farm_id=farm.id, kind="drug", name="아목시실린 수용산", ingredient="아목시실린", withdrawal_days=7, unit="g"),
            Medicine(farm_id=farm.id, kind="supplement", name="종합 비타민", withdrawal_days=0, unit="ml"),
            Medicine(farm_id=farm.id, kind="disinfectant", name="복합 소독제 A", ingredient="4급 암모늄", withdrawal_days=0, unit="ml"),
            Medicine(farm_id=farm.id, kind="insecticide", name="닭진드기 살충제", withdrawal_days=0, unit="ml")]
    db.add_all(meds)
    db.flush()
    houses = {h.name: h for h in db.query(House).filter_by(farm_id=farm.id)}
    db.add(MedicationLog(farm_id=farm.id, medicine_id=meds[0].id, medicine_name=meds[0].name, house_ids=[houses["4동"].id],
                         start_date=today - dt.timedelta(days=8), end_date=today - dt.timedelta(days=4), dose="물 1톤당 500g",
                         route="water", reason="대장균증 의심 (부검 후 처방)", prescriber="이서연 수의사", withdrawal_days=7, created_by=owner.id))
    db.add(MedicationLog(farm_id=farm.id, medicine_id=meds[1].id, medicine_name=meds[1].name,
                         house_ids=[houses["1동"].id, houses["2동"].id], start_date=today - dt.timedelta(days=30),
                         end_date=today - dt.timedelta(days=26), dose="물 1톤당 1L", route="water", reason="더위 스트레스 완화",
                         withdrawal_days=0, created_by=owner.id))
    vis = [("사료 배송", "대한사료", "82가 1234"), ("계란 수거", "한빛유통", "91나 5678"), ("백신 접종", CONSULTANCY, None),
           ("정기 점검", CONSULTANCY, None), ("약품 배송", "그린동물약품", "33다 2468")]
    for k in range(DAYS):
        d = today - dt.timedelta(days=k)
        if d.weekday() in (0, 3):
            db.add(BiosecurityLog(farm_id=farm.id, date=d, time="08:30", kind="disinfect", area="농장 입구·차량 소독조",
                                  medicine_id=meds[2].id, product=meds[2].name, dilution="1:500", person="정현우", created_by=owner.id))
        if d.weekday() == 4:
            db.add(BiosecurityLog(farm_id=farm.id, date=d, time="14:00", kind="disinfect", area="계사 내부",
                                  house_ids=[h.id for h in houses.values()], medicine_id=meds[2].id, product=meds[2].name,
                                  dilution="1:1000", person="정현우", created_by=owner.id))
        if rnd.random() < 0.5:
            p, org, car = rnd.choice(vis)
            db.add(BiosecurityLog(farm_id=farm.id, date=d, time=f"{rnd.randint(9, 16):02d}:{rnd.choice(['00', '20', '40'])}",
                                  kind="vehicle" if car else "visitor", person=rnd.choice(["최민수", "한지훈", "오세영", "이서연"]),
                                  org=org, purpose=p, vehicle_no=car, disinfected=True, created_by=owner.id))
    db.commit()


ANT = ["nd_hi", "lpai_hi", "ib_elisa", "mg_elisa", "apv_elisa"]
CENTER = {"nd_hi": 8.2, "lpai_hi": 7.1, "ib_elisa": 6.6, "mg_elisa": 3.4, "apv_elisa": 6.0}
OPINIONS = {
    "good": "* {ag} : 항체역가가 양호하게 형성되어 있고 균일도도 좋습니다.",
    "split": "* {ag} : 일부 개체의 항체역가가 낮아 두 무리로 나뉩니다. 접종 누락 가능성이 있어 다음 접종 때 확인이 필요합니다.",
    "low": "* {ag} : 평균 역가가 같은 일령대보다 낮습니다. 백신 보관·접종 방법을 점검하고 2~3주 뒤 재검사를 권합니다.",
    "back": "* {ag} : 계사 뒤쪽 시료의 역가가 앞쪽보다 높습니다. 야외 감염이 뒤쪽에서 시작됐을 수 있어 관찰이 필요합니다.",
}


def _lab(db, vet, today, rnd) -> None:
    """혈청(앞·뒤, 층별) 성적서를 여러 농장에 걸쳐 만들고 소견을 붙인다. 세균 배양 성적서와 발행 기관 정보도."""
    from .lab_catalog import ANTIGENS, mean_of
    from .models import Farm, Flock, FlockLocation, House, LabLetterhead, LabSample, LabSubmission, SeroResult
    from .services.flocks import age_days as _age

    c = db.query(Farm).filter_by(name="햇살농장").one().consultancy_id
    db.merge(LabLetterhead(consultancy_id=c, numbering={"prefix": "GF"}, name=LAB_NAME, name_en="GREENFIELD POULTRY LAB (DEMO)",
                           address="충청북도 가상시 데모로 123", contact="TEL 000-0000-0000 · FAX 000-0000-0001",
                           note="* 이 결과서는 데모용 가상 자료입니다."))

    def dist(center, n, spread=1.5, split=False):
        counts = [0] * 19
        for i in range(n):
            ctr = center - 4.5 if split and i < n // 4 else center
            counts[max(0, min(18, round(rnd.gauss(ctr, spread))))] += 1
        while counts and counts[-1] == 0:
            counts.pop()
        return counts

    no = 300
    farms = [f for f in db.query(Farm).filter(Farm.name.in_(list(FARM_RENAME.values())))
             if db.query(FlockLocation).join(House).filter(House.farm_id == f.id).count()]
    for f in farms:
        for h in db.query(House).filter_by(farm_id=f.id, kind="laying"):
            loc = db.query(FlockLocation).filter(FlockLocation.house_id == h.id, FlockLocation.to_date.is_(None)).first()
            if not loc:
                continue
            fl = db.get(Flock, loc.flock_id)
            for ago in sorted(rnd.sample(range(5, DAYS - 5), 2 if f.name == "햇살농장" else 1), reverse=True):
                day = today - dt.timedelta(days=ago)
                if day < loc.from_date:
                    continue
                no += 1
                s = LabSubmission(consultancy_id=c, farm_id=f.id, house_id=h.id, flock_id=fl.id, kind="serology", status="issued",
                                  sampled_on=day, requested_on=day, issued_on=day + dt.timedelta(days=3), method="HI/ELISA",
                                  age_days=_age(fl, day), report_no=f"GF26-SERO-{no:04d}", requester="김도윤 대표",
                                  head_count=loc.start_count, created_by=vet.id)
                db.add(s)
                db.flush()
                lines, k = [], 0
                pick = rnd.sample(ANT, 3)
                for ag in pick:
                    mode = rnd.choices(["good", "split", "low", "back"], [5, 2, 1, 1])[0]
                    ctr = CENTER[ag] - (2.2 if mode == "low" else 0)
                    for pos in ("front", "back"):
                        boost = 1.6 if mode == "back" and pos == "back" else 0
                        counts = dist(ctr + boost, 10, split=(mode == "split" and pos == "front"))
                        db.add(SeroResult(submission_id=s.id, antigen=ag, group_label="앞" if pos == "front" else "뒤",
                                          position=pos, counts=counts, n=sum(counts), mean=mean_of(counts), sort_order=k))
                        k += 1
                    lines.append(OPINIONS[mode].format(ag=ANTIGENS[ag][0].split(" ")[0]))
                s.opinion = "\n".join(lines)
    # 한 계군을 다섯 번 이어서: 1층 앞에서 먼저 오르고 3층 뒤(대각선 끝)가 두 달 뒤 따라 오르는 흐름
    f = db.query(Farm).filter_by(name="햇살농장").one()
    h = db.query(House).filter_by(farm_id=f.id, name="3동").one()
    loc = (db.query(FlockLocation).filter(FlockLocation.house_id == h.id).order_by(FlockLocation.from_date.desc()).first())
    if loc:
        fl = db.get(Flock, loc.flock_id)
        cells = [("1층", "front"), ("1층", "back"), ("3층", "front"), ("3층", "back")]
        story = {"ib_elisa": [(3, 3, 3, 3), (7, 4, 5, 3), (9, 7, 8, 5), (10, 9, 9, 8), (10, 10, 10, 10)],
                 "nd_hi": [(6, 6, 6, 6), (8, 8, 8, 8), (8, 8, 8, 7), (7, 8, 7, 7), (8, 8, 8, 8)]}
        for step, ago in enumerate((150, 118, 88, 55, 24)):
            day = today - dt.timedelta(days=ago)
            if day < fl.placed_on:
                continue
            no += 1
            s = LabSubmission(consultancy_id=c, farm_id=f.id, house_id=h.id, flock_id=fl.id, kind="serology", form="sero_table", status="issued",
                              sampled_on=day, requested_on=day, issued_on=day + dt.timedelta(days=3), method="HI/ELISA", age_days=_age(fl, day),
                              report_no=f"GF26-SERO-{no:04d}", requester="김도윤 대표", head_count=loc.start_count, created_by=vet.id,
                              opinion="계사 앞쪽과 뒤쪽, 아래층과 위층을 나눠 채혈했습니다. 이전 채혈과 이어서 봐 주세요.")
            db.add(s)
            db.flush()
            k = 0
            for ag, steps in story.items():
                for (lay, pos), m in zip(cells, steps[step]):
                    counts = dist(m, 10)
                    db.add(SeroResult(submission_id=s.id, antigen=ag, group_label=f"{lay} {'앞' if pos == 'front' else '뒤'}", layer=lay, position=pos,
                                      counts=counts, n=sum(counts), mean=mean_of(counts), sort_order=k))
                    k += 1
    # 세균 배양 (대장균 분리 + 약제 감수성은 메모로)
    f = db.query(Farm).filter_by(name="햇살농장").one()
    h = db.query(House).filter_by(farm_id=f.id, name="4동").one()
    day = today - dt.timedelta(days=9)
    s = LabSubmission(consultancy_id=c, farm_id=f.id, house_id=h.id, kind="culture", form="culture", status="issued", sampled_on=day, requested_on=day,
                      issued_on=day + dt.timedelta(days=4), method="세균 배양·동정", target="E. coli", disease="colibacillosis",
                      report_no="GF26-Bact-0012", created_by=vet.id,
                      opinion="간·심장에서 대장균(E. coli)이 분리되었습니다. 약제 감수성: 아목시실린 감수성, 엔로플록사신 중간, "
                              "테트라사이클린 내성. 처방 약제로 5일 투약 뒤 경과를 봐 주세요.")
    db.add(s)
    db.flush()
    for i, (smp, res) in enumerate([("간", "positive"), ("심장", "positive"), ("비장", "negative")]):
        db.add(LabSample(submission_id=s.id, sample=smp, result=res, value="E. coli" if res == "positive" else None, sort_order=i))
    db.commit()


def _lab_more(db, vet, today) -> None:
    """햇살농장 성적서 보강: 소견이 빈 혈청 성적서에 소견을 달고, PCR 성적서(AI·MG/MS)를 더한다."""
    from .lab_catalog import ANTIGENS
    from .models import Farm, FlockLocation, House, LabSample, LabSubmission, SeroResult
    from .services.flocks import age_days as _age

    farm = db.query(Farm).filter_by(name="햇살농장").one()
    for s in db.query(LabSubmission).filter_by(farm_id=farm.id, kind="serology", status="issued"):
        if s.opinion:
            continue
        lines = []
        for ag in dict.fromkeys(r.antigen for r in db.query(SeroResult).filter_by(submission_id=s.id).order_by(SeroResult.sort_order)):
            means = [r.mean for r in db.query(SeroResult).filter_by(submission_id=s.id, antigen=ag) if r.mean is not None]
            avg = sum(means) / len(means) if means else None
            name = ANTIGENS.get(ag, (ag,))[0].split(" ")[0]
            if avg is None:
                continue
            low = CENTER.get(ag, 6.0) - 1.6
            lines.append(OPINIONS["low" if avg < low else "good"].format(ag=name))
        s.opinion = "\n".join(lines) or None
    houses = {h.name: h for h in db.query(House).filter_by(farm_id=farm.id)}

    def pcr(house, ago, no, target, disease, samples, opinion):
        h = houses[house]
        day = today - dt.timedelta(days=ago)
        loc = (db.query(FlockLocation).filter(FlockLocation.house_id == h.id, FlockLocation.from_date <= day)
               .filter((FlockLocation.to_date.is_(None)) | (FlockLocation.to_date >= day)).first())
        from .models import Flock
        fl = db.get(Flock, loc.flock_id) if loc else None
        s = LabSubmission(consultancy_id=farm.consultancy_id, farm_id=farm.id, house_id=h.id, flock_id=fl.id if fl else None,
                          kind="pcr", status="issued", sampled_on=day, requested_on=day, issued_on=day + dt.timedelta(days=2),
                          method="RT-PCR" if disease == "ai" else "PCR", target=target, disease=disease, report_no=no,
                          age_days=_age(fl, day) if fl else None, requester="김도윤 대표", created_by=vet.id, opinion=opinion)
        db.add(s)
        db.flush()
        for i, (smp, res, ctl) in enumerate(samples):
            db.add(LabSample(submission_id=s.id, sample=smp, result=res, control=ctl, sort_order=i))

    pcr("2동", 34, "GF26-PCR-0007", "AI (M gene, H5·H9)", "ai",
        [("AI 양성 대조", "positive", True), ("AI 음성 대조", "negative", True), ("구강·총배설강 스왑 (10수 합침)", "negative", False)],
        "정기 예찰 시료에서 AI 유전자가 검출되지 않았습니다 (음성). 겨울철 철새 도래기에는 차단방역을 계속 강화해 주세요.")
    pcr("5동", 52, "GF26-PCR-0011", "MG·MS (PCR)", "mg",
        [("MG 양성 대조", "positive", True), ("MS 양성 대조", "positive", True), ("음성 대조", "negative", True),
         ("기관 스왑 (MG)", "negative", False), ("기관 스왑 (MS)", "positive", False)],
        "MG는 음성, MS는 양성입니다. 산란율·난각 질(난각 끝 얇아짐)을 함께 보고, 호흡기 증상이 늘면 투약을 검토합니다. "
        "다음 계군 입추 전 MS 백신 프로그램을 상의해 주세요.")
    db.commit()


CONSULT = [  # (며칠 전, 동, 주제, 관찰, 조치, 결과 확인 며칠 뒤 · 결과)  — 데모용 가상 방문 기록
    (3, "3동", "lay_drop",
     "산란율이 2주째 조금씩 내려감 (주당 약 0.5%p)\n사료 섭취량은 평소 수준, 급수도 정상\n점등 시간 16시간 유지 중, 계사 안쪽 조도 고르지 않음 (안쪽 2줄 어두움)",
     "안쪽 전구 교체·청소로 조도 맞추기, 1주 뒤 산란율 다시 확인", None),
    (8, "4동", "disease",
     "하루 폐사 15수 안팎으로 늘어 부검 5수\n간·심장 표면 섬유소성 삼출물, 난황성 복막염 1수\n대장균증 의심",
     "간·심장 시료로 세균 배양·약제 감수성 의뢰 (GF26-Bact-0012)\n아목시실린 음수투약 5일, 휴약 7일 지키기\n깔짚·급수라인 소독", (6, "투약 뒤 폐사가 하루 4~5수로 줄어 평소 수준으로 돌아옴. 배양 결과 아목시실린 감수성 확인")),
    (24, None, "environment",
     "낮 최고 계사 온도 30℃ 넘는 날이 이어짐\n휀 2대 벨트 늘어짐, 쿨링패드 한쪽 막힘",
     "휀 벨트 교체, 쿨링패드 세척\n더운 날 오후 비타민·전해질 음수 급여", (10, "계사 최고 온도 2~3℃ 낮아지고 사료 섭취 회복")),
    (41, "2동", "vaccine",
     "혈청검사에서 ND 역가가 두 무리로 나뉨 (일부 개체 낮음)\n분무 접종 때 계사 끝쪽까지 닿지 않았을 가능성",
     "다음 ND 접종은 음수로, 접종 전 2시간 절수·물 소비 확인\n4주 뒤 재검사", (30, "재검사에서 ND 역가가 고르게 올라옴 (평균 8.1)")),
    (68, "육성사", "growth",
     "12주령 체중 평균이 기준보다 약 60g 가벼움, 균일도 79%\n사료통 높이가 일정하지 않아 작은 개체 섭취 불리",
     "사료통 높이 조정, 급이 횟수 하루 3회로\n2주 뒤 체중·균일도 다시 측정", (14, "체중 차이 20g 안으로 줄고 균일도 85%")),
    (97, None, "biosecurity",
     "농장 입구 소독조 약제 농도가 낮음 (희석 1:1500)\n출입 차량 기록은 잘 되어 있음",
     "소독조 1:500으로 맞추고 사흘마다 교체\n외부인 출입 때 장화·방역복 갈아입기 안내판 설치", (7, "소독조 교체 기록 매주 확인됨")),
    (128, "1동", "water_l_drop",
     "1동 급수량이 다른 동보다 10% 적음\n니플 수압 낮고 말단 니플 몇 개 막힘",
     "급수라인 플러싱, 수압 조절기 점검\n막힌 니플 교체", (5, "급수량 다른 동 수준으로 회복")),
]


def _consult(db, farm, vet, today) -> None:
    """햇살농장 컨설팅 방문 기록 (농장에 공유된 것). 농장주 화면의 '컨설팅 이력'에서 보인다."""
    from .models import ConsultationVisit, House

    houses = {h.name: h.id for h in db.query(House).filter_by(farm_id=farm.id)}
    for ago, house, issue, obs, act, follow in CONSULT:
        day = today - dt.timedelta(days=ago)
        db.add(ConsultationVisit(farm_id=farm.id, house_id=houses.get(house) if house else None, consultancy_id=farm.consultancy_id,
                                 author_id=vet.id, provider=CONSULTANCY, advisor="이서연 수의사", visited=day, issue=issue,
                                 observation=obs, action=act, private_note="", shared=True, external=False,
                                 outcome=follow[1] if follow else None,
                                 followed=day + dt.timedelta(days=follow[0]) if follow else None))
    db.commit()


def _weather(db, farm, today) -> None:
    """가상 날씨 (데모 DB는 밖에서 날씨를 받지 않는다): 지난 400일 + 앞 7일.
    두 주 전 겨울비가 6일 이어진 고습 구간(→ 4동 대장균 폐사 증가와 맞춤)과 모레부터 다시 비 예보를 넣는다."""
    import math

    from .models import WeatherCase, WeatherDay
    from .services import weather_engine as E
    from .services.weather import point_of, weather_farms

    rnd = random.Random(11)
    damp = {today - dt.timedelta(days=d) for d in range(11, 17)} | {today + dt.timedelta(days=d) for d in (2, 3, 4)}
    points = {p[0] for f in weather_farms(db) if (p := point_of(f))}
    for k, point in enumerate(sorted(points)):
        for i in range(-400, 8):
            d = today + dt.timedelta(days=i)
            base = 12 - 14 * math.cos(2 * math.pi * (d.timetuple().tm_yday - 20) / 365) + rnd.gauss(0, 2) - k * 0.4
            summer = 6 <= d.month <= 8
            if d in damp:
                t_mean, rh, rain = base + 3, 92 + rnd.random() * 4, 3 + rnd.random() * 9
                dew = t_mean - 0.6 - rnd.random() * 0.8
            else:
                rh = (76 if summer else 62) + rnd.gauss(0, 8)
                rain = rnd.random() * 18 if rnd.random() < (0.35 if summer else 0.15) else 0.0
                t_mean = base
                dew = t_mean - (100 - min(rh, 97)) / 5
            swing = 5 if d in damp else 9 + rnd.random() * 3
            db.add(WeatherDay(point=point, date=d, t_min=round(t_mean - swing / 2, 1), t_max=round(t_mean + swing / 2, 1),
                              t_mean=round(t_mean, 1), rh_mean=round(min(rh, 99), 1), rh_max=round(min(rh + 12, 100), 1),
                              dew_mean=round(dew, 1), precip_mm=round(rain, 1), precip_hours=round(rain / 1.5) if rain else 0,
                              wind_max=round(8 + rnd.random() * 12, 1), forecast=i > 0, source="demo"))
    db.commit()
    rule = next(r for r in E.rules_of(db, farm.consultancy_id) if r.code == "winter_damp")
    start, end = today - dt.timedelta(days=16), today - dt.timedelta(days=11)
    p = point_of(farm)
    run = [w for w in db.query(WeatherDay).filter(WeatherDay.point == p[0], WeatherDay.date >= start, WeatherDay.date <= end)]
    db.add(WeatherCase(consultancy_id=farm.consultancy_id, rule_id=rule.id, farm_id=farm.id, start=start, end=end, status="confirmed",
                       summary={"weather": E.summarize(sorted(run, key=lambda w: w.date)), "farm": E.effect(db, farm.id, start, end)},
                       note="비가 6일 이어지며 계사 천장 결로가 심했고, 비 그친 뒤 4동부터 폐사가 늘어 부검 — 대장균증 확인"))
    db.commit()
    E.learn(db, today)  # 다른 지난 구간에서 폐사가 늘었던 곳은 '확인 필요' 후보로


def _refs(db) -> None:
    """자체 데이터 기준과 혈청 비교 기준을 계산한다."""
    try:
        from .services.reference_data import compute_all

        compute_all(db)
        db.commit()
    except Exception as e:  # noqa: BLE001
        print("기준 계산 건너뜀:", e)
        db.rollback()


if __name__ == "__main__":
    build()
