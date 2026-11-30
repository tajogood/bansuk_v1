"""백신프로그램 추천·검증 규칙.

근거: (주)대상 협력농장 천등산농장 백신접종 매뉴얼 (2025-01-07).
매뉴얼의 원칙대로 백신프로그램은 아래 근거로 바뀐다.
  - 국내·지역 가금질병 발생 (반석 부검·검사 데이터 + 수의사가 등록한 상황 신호)
  - 해당 농장의 최근 질병 발생, 농장 특성 (평사 육성, CIAV 피해 이력, 인근 육계농장 …)
  - 입추 초생추 모체이행항체, 육성기 혈청 모니터링 결과

추천은 '제안'일 뿐이고, 수의사가 골라 승인해야 새 버전이 된다.
규칙 번호(R1…)는 화면과 변경 기록에 그대로 남는다.

임계값은 운영하며 조정하는 출발값이다 (metrics.py와 같은 방식).
"""
from __future__ import annotations

import datetime as dt
from dataclasses import asdict, dataclass, field

from sqlalchemy.orm import Session

from ..models import (
    Farm,
    FarmVaccineProfile,
    Flock,
    LabSubmission,
    ProgramItem,
    SeroResult,
    Vaccination,
    Vaccine,
    VaccineSignal,
)

# --- 출발값 ---
LOOKBACK_DAYS = 90  # 유행 판단에 보는 기간
ALL_FARMS_MIN = 3  # 반석 전체 농장에서 이 건수 이상이면 '유행'
MATERNAL_MAX_AGE = 7  # 이 일령 이하에서 채혈하면 모체이행항체로 본다
MG_MS_MATERNAL_MEAN = 1.0  # MG/MS ELISA 평균 역가군이 이 이상이면 모체이행항체 확인
IBD_MATERNAL_HIGH = 10.0  # IBD ELISA 평균 역가군 (높음)
IBD_MATERNAL_LOW = 5.0  # (낮음)
MG_FIELD_MEAN = 3.0  # MG 생균 접종 전 MG ELISA 평균이 이 이상이면 야외감염 의심
APV_CHECK_AGES = (70, 90)  # 80일령 전후 APV 항체 확인
APV_LOW_MEAN = 3.0
LAY_START_AGE = 120  # 산란 개시 전 기준 (가금티푸스 2차 등)
AE_MIN_AGE = 70  # AE 모체이행항체가 사라지는 10주령

# 농장 특성 (FarmVaccineProfile.flags)
PROFILE_FLAGS = {
    "floor_rearing": "평사 육성",
    "ciav_damage": "CIAV 피해 이력",
    "nearby_broiler": "인근 육계농장 (분진·APV 위험)",
    "apv_damage": "APV 피해 지속",
    "lpai_damage": "LPAI(Y280) 피해 확인",
    "fowl_typhoid_risk": "가금티푸스 우려",
    "own_vaccinators": "농장 자체 인력 접종",
}

RESPIRATORY_LIVE = {"nd", "ib", "apv"}

PROFILE_FLAGS_EN = {
    "floor_rearing": "Floor rearing",
    "ciav_damage": "History of CIAV losses",
    "nearby_broiler": "Broiler farm nearby (dust, APV risk)",
    "apv_damage": "Ongoing APV losses",
    "lpai_damage": "LPAI (Y280) losses confirmed",
    "fowl_typhoid_risk": "Fowl typhoid concern",
    "own_vaccinators": "Farm staff vaccinate",
}

# 질병 짧은 이름 (한국어, 영어)
DIS = {
    "ibd": ("IBD(감보로)", "IBD (Gumboro)"), "nd": ("ND", "ND"), "ib": ("IB", "IB"), "ilt": ("ILT", "ILT"),
    "fowl_pox": ("계두", "Fowl pox"), "mg_ms": ("MG/MS", "MG/MS"), "ciav": ("CIAV", "CIAV"), "apv": ("APV", "APV"),
    "lpai": ("LPAI", "LPAI"), "fowl_typhoid": ("가금티푸스", "Fowl typhoid"), "ae": ("AE", "AE"), "eds": ("EDS", "EDS"),
    "coccidiosis": ("콕시듐", "Coccidiosis"), "coryza": ("코라이자", "Coryza"), "colibacillosis": ("대장균증", "Colibacillosis"),
    "hpai": ("HPAI", "HPAI"), "marek": ("마렉", "Marek's"), "salmonella": ("살모넬라", "Salmonella"),
}


def _en() -> bool:
    from ..i18n import current_lang

    return current_lang() == "en"


def _t(ko: str, en: str) -> str:
    return en if _en() else ko


def dname(code: str | None) -> str:
    if not code:
        return ""
    if code in DIS:
        return DIS[code][1 if _en() else 0]
    from ..lab_catalog import DISEASE_LABELS

    return DISEASE_LABELS.get(code, code)


@dataclass
class Signal:
    code: str  # 예: outbreak:ibd, maternal:mg_ms, profile:floor_rearing
    disease: str | None
    level: str  # flock | farm | region | all | national | profile
    title: str
    detail: str
    source: str  # epidemic | manual | lab | profile
    refs: list[dict] = field(default_factory=list)


@dataclass
class Suggestion:
    id: str
    rule: str
    title: str
    reason: str
    severity: str  # high | medium | info
    action: dict
    evidence: list[str] = field(default_factory=list)
    applicable: bool = True  # 진행 중 계군에서 이미 지난 일령이면 False
    missing_vaccine: str | None = None  # 카탈로그에 맞는 백신이 없을 때 설명


# ---------------------------------------------------------------------------
# 근거 모으기
# ---------------------------------------------------------------------------

def _region_of(farm: Farm | None) -> str:
    return (farm.region or "").split()[0] if farm and farm.region else ""


KIND_KO = {"outbreak": "발생", "damage": "피해 확인", "risk": "위험"}
KIND_EN = {"outbreak": "outbreak", "damage": "losses confirmed", "risk": "risk"}


def gather_signals(db: Session, farm: Farm | None, flock: Flock | None, as_of: dt.date) -> list[Signal]:
    from ..routers.epidemic import collect

    out: list[Signal] = []
    region = _region_of(farm)
    events = collect(db, as_of - dt.timedelta(days=LOOKBACK_DAYS), as_of)
    by_d: dict[str, dict] = {}
    for e in events:
        d = by_d.setdefault(e["disease"], {"all": 0, "region": 0, "farm": 0, "last": None})
        d["all"] += 1
        if region and e["region"] == region:
            d["region"] += 1
        if farm and e["farm_id"] == farm.id:
            d["farm"] += 1
        d["last"] = max(d["last"], e["date"]) if d["last"] else e["date"]
    for disease, d in sorted(by_d.items()):
        if d["farm"]:
            level = "farm"
        elif d["region"]:
            level = "region"
        elif d["all"] >= ALL_FARMS_MIN:
            level = "all"
        else:
            continue
        out.append(Signal(
            code=f"outbreak:{disease}", disease=disease, level=level,
            title=_t(f"{dname(disease)} 발생", f"{dname(disease)} cases"),
            detail=_t(
                f"최근 {LOOKBACK_DAYS}일 반석 부검·검사 {d['all']}건 (같은 지역 {d['region']}건, 이 농장 {d['farm']}건), 마지막 {d['last']:%m/%d}",
                f"{d['all']} Bansuk necropsy/lab cases in the last {LOOKBACK_DAYS} days ({d['region']} same region, {d['farm']} this farm), last {d['last']:%m/%d}",
            ),
            source="epidemic",
            refs=[{"type": "epidemic", "count": d["all"], "region": d["region"], "farm": d["farm"], "last": d["last"].isoformat()}],
        ))

    # 수의사가 등록한 상황 신호
    for s in db.query(VaccineSignal).filter(VaccineSignal.from_date <= as_of):
        if s.to_date and s.to_date < as_of:
            continue
        if s.scope == "farm" and (not farm or s.farm_id != farm.id):
            continue
        if s.scope == "region" and (not region or (s.region or "").split()[0] != region):
            continue
        kind = s.kind if s.kind in KIND_KO else "risk"
        where = {"national": _t("국내", "Nationwide"), "region": s.region or "", "farm": _t("이 농장", "This farm")}[s.scope]
        out.append(Signal(
            code=f"{kind}:{s.disease}", disease=s.disease, level=s.scope,
            title=_t(f"{where} {dname(s.disease)} {KIND_KO[kind]}", f"{where}: {dname(s.disease)} {KIND_EN[kind]}"),
            detail=s.note or "", source="manual", refs=[{"type": "signal", "id": s.id, "from": s.from_date.isoformat()}],
        ))

    # 농장 특성
    if farm:
        prof = db.get(FarmVaccineProfile, farm.id)
        for flag in (prof.flags if prof else []) or []:
            if flag in PROFILE_FLAGS:
                out.append(Signal(code=f"profile:{flag}", disease=None, level="profile",
                                  title=_t(PROFILE_FLAGS[flag], PROFILE_FLAGS_EN[flag]), detail="", source="profile"))

    # 계군 혈청 (모체이행항체·야외감염·APV 항체)
    if flock:
        out.extend(_sero_signals(db, flock))
    return out


def _sero_signals(db: Session, flock: Flock) -> list[Signal]:
    out: list[Signal] = []
    rows = (
        db.query(SeroResult, LabSubmission)
        .join(LabSubmission, LabSubmission.id == SeroResult.submission_id)
        .filter(LabSubmission.flock_id == flock.id, LabSubmission.status == "issued")
        .order_by(LabSubmission.sampled_on)
        .all()
    )
    mg_vaccinated_on = None
    for v, vac in db.query(Vaccination, Vaccine).join(Vaccine, Vaccine.id == Vaccination.vaccine_id).filter(Vaccination.flock_id == flock.id):
        if vac.kind == "live" and any(c.get("disease") == "mg_ms" for c in vac.components or []):
            mg_vaccinated_on = min(mg_vaccinated_on, v.date) if mg_vaccinated_on else v.date
    seen: set[str] = set()
    for r, sub in rows:
        age = sub.age_days
        if age is None and sub.sampled_on:
            age = (sub.sampled_on - flock.placed_on).days + 1
        if age is None or r.mean is None:
            continue
        ag = r.antigen.split("_")[0].upper()
        ref = [{"type": "lab", "id": sub.id, "date": sub.sampled_on.isoformat() if sub.sampled_on else None, "antigen": r.antigen, "mean": r.mean, "age": age}]
        det = _t(f"{age}일령 {ag} ELISA 평균 역가군 {r.mean}", f"{ag} ELISA mean titer group {r.mean} at day {age}")
        if age <= MATERNAL_MAX_AGE and r.antigen in ("mg_elisa", "ms_elisa") and r.mean >= MG_MS_MATERNAL_MEAN and "maternal:mg_ms" not in seen:
            seen.add("maternal:mg_ms")
            out.append(Signal("maternal:mg_ms", "mg_ms", "flock", _t("입추 MG/MS 모체이행항체 확인", "MG/MS maternal antibody at placement"), det, "lab", ref))
        if age <= MATERNAL_MAX_AGE and r.antigen == "ibd_elisa":
            high = r.mean >= IBD_MATERNAL_HIGH
            code = "maternal:ibd_high" if high else "maternal:ibd_low" if r.mean <= IBD_MATERNAL_LOW else None
            if code and code not in seen:
                seen.add(code)
                out.append(Signal(code, "ibd", "flock",
                                  _t("IBD 모체이행항체 높음", "High IBD maternal antibody") if high else _t("IBD 모체이행항체 낮음", "Low IBD maternal antibody"),
                                  det, "lab", ref))
        if (age > 21 and r.antigen == "mg_elisa" and r.mean >= MG_FIELD_MEAN and "field:mg_ms" not in seen
                and (not mg_vaccinated_on or (sub.sampled_on and sub.sampled_on < mg_vaccinated_on))):
            seen.add("field:mg_ms")
            out.append(Signal("field:mg_ms", "mg_ms", "flock", _t("MG 야외감염 의심 (혈청)", "Suspected MG field infection (serology)"),
                              det + _t(" (MG 생균 접종 전)", " (before MG live vaccine)"), "lab", ref))
        if APV_CHECK_AGES[0] <= age <= APV_CHECK_AGES[1] and r.antigen == "apv_elisa" and "apv_titer" not in seen:
            seen.add("apv_titer")
            low = r.mean < APV_LOW_MEAN
            out.append(Signal("apv_titer:low" if low else "apv_titer:ok", "apv", "flock",
                              _t("80일령 APV 항체 낮음", "Low APV antibody around day 80") if low else _t("80일령 APV 항체 충분", "APV antibody adequate around day 80"),
                              det, "lab", ref))
    return out


# ---------------------------------------------------------------------------
# 프로그램 항목 다루기
# ---------------------------------------------------------------------------

def items_of(db: Session, program_id: int | None) -> list[dict]:
    if not program_id:
        return []
    vac = {v.id: v for v in db.query(Vaccine)}
    out = []
    for it in db.query(ProgramItem).filter(ProgramItem.program_id == program_id).order_by(ProgramItem.age_days, ProgramItem.sort_order):
        d = item_dict(vac.get(it.vaccine_id), it.age_days, it.route, it.note, it.vaccine_id)
        d.update(dose=it.dose, mix_group=it.mix_group, optional=bool(it.optional), condition=it.condition, window_days=it.window_days)
        out.append(d)
    return out


def item_dict(v: Vaccine | None, age: int, route: str | None, note: str | None, vaccine_id: int | None = None) -> dict:
    return {
        "age_days": age,
        "vaccine_id": v.id if v else vaccine_id,
        "vaccine": v.name if v else "",
        "kind": v.kind if v else None,
        "diseases": sorted({c.get("disease") for c in (v.components or []) if c.get("disease")}) if v else [],
        "route": route,
        "default_route": v.route if v else None,
        "note": note,
    }


def _has(it: dict, disease: str, kind: str | None = None) -> bool:
    return disease in it["diseases"] and (kind is None or it["kind"] == kind)


def _find(items: list[dict], disease: str, kind: str | None = None, lo: int = 0, hi: int = 10_000) -> list[int]:
    return [i for i, it in enumerate(items) if _has(it, disease, kind) and lo <= it["age_days"] <= hi]


def _route(it: dict) -> str | None:
    return it["route"] or it["default_route"]


def _pick_vaccine(catalog: list[Vaccine], kind: str | None, must: set[str], prefer: tuple[str, ...] = ()) -> Vaccine | None:
    """카탈로그에서 조건에 맞는 백신. prefer 낱말이 이름·균주에 있으면 먼저, 성분이 적을수록 먼저."""
    cands = []
    for v in catalog:
        if not v.active or (kind and v.kind != kind):
            continue
        ds = {c.get("disease") for c in v.components or []}
        if not must <= ds:
            continue
        text = (v.name + " " + " ".join((c.get("strain") or "") for c in v.components or [])).lower()
        score = sum(10 for p in prefer if p.lower() in text) - len(ds)
        cands.append((score, v.id, v))
    cands.sort(key=lambda x: (-x[0], x[1]))
    return cands[0][2] if cands else None


# ---------------------------------------------------------------------------
# 규칙
# ---------------------------------------------------------------------------

def suggest(db: Session, items: list[dict], signals: list[Signal], current_age: int | None = None) -> list[Suggestion]:
    catalog = db.query(Vaccine).all()
    codes = {s.code for s in signals}

    def has_sig(*cs: str) -> list[str]:
        return [c for c in cs if c in codes]

    def outbreak(d: str) -> list[str]:
        return has_sig(f"outbreak:{d}", f"damage:{d}", f"risk:{d}")

    out: list[Suggestion] = []

    def S(sid, rule, title, reason, severity, action, evidence, need: tuple | None = None, missing: str | None = None):
        s = Suggestion(sid, rule, title, reason, severity, action, list(evidence))
        if need is not None:
            kind, must, prefer = need
            v = _pick_vaccine(catalog, kind, set(must), prefer)
            if v:
                s.action = {**action, "vaccine_id": v.id, "vaccine": v.name}
            else:
                kinds = {"live": _t("생독", "live"), "inactivated": _t("사독", "inactivated")}.get(kind or "", "")
                names = "·".join(dname(m) for m in must)
                s.missing_vaccine = missing or _t(f"{names} {kinds} 백신이 카탈로그에 없습니다", f"No {names} {kinds} vaccine in the catalog")
        out.append(s)
        return s

    def A(i):
        return items[i]["age_days"]

    # R1·R2·R3 IBD/ND 조기 오일백신
    ibd_out = outbreak("ibd")
    early_oil = [i for i, it in enumerate(items) if it["kind"] == "inactivated" and it["age_days"] <= 9 and ({"ibd", "nd"} & set(it["diseases"]))]
    if ibd_out:
        if not _find(items, "ibd", "inactivated", 0, 9):
            S("R1-gn-oil", "R1", _t("1~9일령 GN(GNI) 오일백신 경부피하 추가", "Add GN(GNI) oil vaccine, neck SC, day 1–9"),
              _t("감보로병 유행 시 생독만으로는 완벽히 막을 수 없어 조기일령 사독이 필요합니다. 접종 후 3주령에 항체가 올라 40일령 전후 호발기를 막습니다.",
                 "During IBD outbreaks live vaccines alone cannot fully protect; an early inactivated dose is needed. Titers rise by week 3 and cover the peak risk around day 40."),
              "high", {"type": "add", "age_days": 3, "route": "injection_sc", "note": _t("GN(GNI) oil 경부피하 (1~9일령)", "GN(GNI) oil, neck SC (day 1–9)")},
              ibd_out, need=("inactivated", ("ibd",), ("gn", "oil", "gni")))
        if not _find(items, "ibd", "live", 30, 38):
            S("R1-ibd-34", "R1", _t("34일령경 IBD 생독 추가접종", "Extra IBD live dose around day 34"),
              _t("IBD 유행·위험 시기에는 34일령경 추가접종을 고려합니다.", "In IBD outbreak or high-risk periods, consider an extra dose around day 34."),
              "medium", {"type": "add", "age_days": 34, "route": "drinking", "note": _t("IBD 유행기 추가접종", "IBD outbreak booster")},
              ibd_out, need=("live", ("ibd",), ("plus", "중간독", "gm97")))
        for i in _find(items, "ibd", "live", 0, 40):
            n = (items[i]["note"] or "").lower()
            if "중간독+" not in n and "hot" not in n:
                S(f"R1-ibd-strain-{A(i)}", "R1", _t(f"{A(i)}일령 IBD 생독: 병원성 높은 주 선택", f"Day {A(i)} IBD live: use a hotter strain"),
                  _t("유행 시기에는 모체이행항체를 고려하지 않고 병원성이 높은 백신주(중간독+, Hot)를 고릅니다.",
                     "During outbreaks choose a more virulent strain (intermediate-plus, hot) regardless of maternal antibody."),
                  "medium", {"type": "note", "index": i, "age_days": A(i), "note": _t("유행기: 중간독+/Hot 주", "Outbreak: intermediate-plus/hot strain")}, ibd_out)
    elif early_oil and not outbreak("nd"):
        for i in early_oil:
            S(f"R2-drop-oil-{A(i)}", "R2", _t(f"{A(i)}일령 {items[i]['vaccine']} 빼기 검토", f"Consider removing day {A(i)} {items[i]['vaccine']}"),
              _t("감보로병·뉴캣슬병이 유행하지 않는 시기에는 조기 오일백신을 적용하지 않고 생독을 2~3회 접종합니다.",
                 "When IBD and ND are not circulating, skip early oil vaccines and give 2–3 live doses."),
              "info", {"type": "remove", "index": i, "age_days": A(i)}, [])
    nd_out = outbreak("nd")
    if nd_out and not _find(items, "nd", "inactivated", 0, 9):
        S("R3-nd-oil", "R3", _t("조기일령 ND 사독 추가", "Add early ND inactivated dose"),
          _t("ND 유행 시 감보로와 같은 목적으로 조기일령 접종을 둡니다.", "During ND outbreaks add an early dose for the same reason as IBD."),
          "high", {"type": "add", "age_days": 3, "route": "injection_sc", "note": _t("ND 조기 사독 (유행기)", "Early ND inactivated (outbreak)")}, nd_out,
          need=("inactivated", ("nd",), ("gn", "oil")))

    # R4 IBD 모체이행항체
    ibd_live = _find(items, "ibd", "live", 0, 45)
    if "maternal:ibd_high" in codes and len(ibd_live) >= 2:
        i = ibd_live[1]
        S("R4-ibd-later", "R4", _t(f"IBD 2차 {A(i)}→{A(i) + 4}일령으로 늦추기", f"Delay 2nd IBD from day {A(i)} to {A(i) + 4}"),
          _t("모체이행항체가 높으면 2차 접종을 가급적 늦추고 중간독 플러스를 고릅니다.", "With high maternal antibody, give the 2nd dose later and use intermediate-plus."),
          "medium", {"type": "move", "index": i, "age_days": A(i), "to_age": A(i) + 4, "note": _t("모체항체 높음: 중간독+", "High MDA: intermediate-plus")},
          ["maternal:ibd_high"])
    if "maternal:ibd_low" in codes and ibd_live:
        i = ibd_live[0]
        S("R4-ibd-mild", "R4", _t("IBD 생독: 중간독 이하 주 선택", "IBD live: use intermediate or milder strain"),
          _t("모체이행항체가 낮은 시기에는 중간독 이하 백신주를 고릅니다.", "When maternal antibody is low, choose intermediate or milder strains."),
          "info", {"type": "note", "index": i, "age_days": A(i), "note": _t("모체항체 낮음: 중간독 이하", "Low MDA: intermediate or milder")}, ["maternal:ibd_low"])

    # R5 평사 육성 → 7일령 콕시듐
    if "profile:floor_rearing" in codes and not _find(items, "coccidiosis"):
        S("R5-cocci", "R5", _t("7일령 콕시듐 백신 추가", "Add coccidiosis vaccine at day 7"),
          _t("평사에서 기르는 산란계는 콕시듐에 약합니다. 접종 반응이 약한 백신을 고릅니다.", "Floor-reared layers are vulnerable to coccidiosis. Choose a vaccine with mild reactions."),
          "high", {"type": "add", "age_days": 7, "route": "drinking", "note": _t("반응 약한 콕시듐 백신", "Mild-reaction coccidiosis vaccine")},
          ["profile:floor_rearing"], need=("live", ("coccidiosis",), ("리바콕스", "livacox")))

    # R6 IB
    ib_out = outbreak("ib")
    if ib_out:
        if not _find(items, "ib", "live", 29, 36):
            S("R6-ib-32", "R6", _t("32일령경 IB 생독 추가 (분무)", "Extra IB live dose around day 32 (spray)"),
              _t("IB 유행·위험 시기에는 32일령경 추가접종을 권장합니다. 변이가 잦아 분무로 접종합니다.",
                 "In IB outbreak or high-risk periods an extra dose around day 32 is recommended, by spray because the virus varies a lot."),
              "high", {"type": "add", "age_days": 32, "route": "spray", "note": _t("IB 유행기 추가", "IB outbreak booster")}, ib_out,
              need=("live", ("ib",), ("qx", "k2")))
        for i in _find(items, "ib", "live", 0, 120):
            if _route(items[i]) == "drinking":
                S(f"R6-ib-spray-{A(i)}", "R6", _t(f"{A(i)}일령 {items[i]['vaccine']}: 음수 → 분무", f"Day {A(i)} {items[i]['vaccine']}: drinking water → spray"),
                  _t("분무접종이 음수보다 IB 방어 효과가 훨씬 큽니다.", "Spray gives much better IB protection than drinking water."),
                  "medium", {"type": "route", "index": i, "age_days": A(i), "route": "spray"}, ib_out)

    # R7 ILT 접종 일령
    ilt_out = outbreak("ilt")
    ilt_first = next(iter(_find(items, "ilt", "live", 0, 60)), None)
    if ilt_first is not None:
        a = A(ilt_first)
        if ilt_out and a > 28:
            S("R7-ilt-early", "R7", _t(f"ILT 1차 {a}→26일령으로 앞당기기", f"Move 1st ILT from day {a} to day 26"),
              _t("최근 ILT가 백신 접종일령보다 이르게 발생하고 있어, 국내 유행이 확인되면 26일령경으로 앞당깁니다.",
                 "ILT has recently appeared before the usual vaccination age; when it is circulating, vaccinate around day 26."),
              "high", {"type": "move", "index": ilt_first, "age_days": a, "to_age": 26, "note": _t("ILT 유행: 앞당김", "ILT outbreak: moved earlier")}, ilt_out)
        elif not ilt_out and a < 30:
            S("R7-ilt-35", "R7", _t(f"ILT 1차 {a}→35일령으로 되돌리기", f"Move 1st ILT back from day {a} to day 35"),
              _t("ILT 발생이 없으면 35일령으로 두고, 유행할 때만 26~28일령으로 당깁니다.", "With no ILT around keep day 35; move to day 26–28 only during outbreaks."),
              "info", {"type": "move", "index": ilt_first, "age_days": a, "to_age": 35}, [])

    # R8·R9 계두
    fp = _find(items, "fowl_pox")
    fp_out = outbreak("fowl_pox")
    if fp_out and len(fp) < 3:
        age = min((A(fp[-1]) if fp else 75) + 30, LAY_START_AGE - 5)
        S("R8-fp-3rd", "R8", _t(f"{age}일령 계두 3차 접종 추가", f"Add 3rd fowl pox dose at day {age}"),
          _t("계두 유행 시기에는 3차 접종을 고려합니다 (시기는 수의사 판단).", "During fowl pox outbreaks consider a 3rd dose (timing at the vet's discretion)."),
          "medium", {"type": "add", "age_days": age, "route": "wing_web", "note": _t("계두 유행기 3차", "Fowl pox outbreak 3rd dose")}, fp_out,
          need=("live", ("fowl_pox",), ("fp",)))
    for i in fp:
        if "발두" not in (items[i]["note"] or "") and "take" not in (items[i]["note"] or "").lower():
            S(f"R9-fp-check-{A(i)}", "R9", _t(f"{A(i)}일령 계두: 발두 확인 메모", f"Day {A(i)} fowl pox: add a take-check note"),
              _t("익막천자 후 5~10일에 발두를 확인하고, 발두율이 낮으면 재접종합니다. 주사침은 자주 바꿉니다.",
                 "Check takes 5–10 days after wing-web vaccination and revaccinate if the take rate is low. Change needles often."),
              "info", {"type": "note", "index": i, "age_days": A(i), "note": _t("5~10일 뒤 발두 확인, 낮으면 재접종", "Check takes after 5–10 days, revaccinate if low")}, [])

    # R10 MG 야외감염 → ILT 접종 때 MG 생균 혼합
    mg_local = [s.code for s in signals if s.disease == "mg_ms" and (s.level in ("farm", "flock") or s.code == "field:mg_ms")]
    if mg_local and not _find(items, "mg_ms", "live"):
        age = A(ilt_first) if ilt_first is not None else 35
        S("R10-mg-live", "R10", _t(f"{age}일령 MG 생균 추가 (ILT 희석액에 혼합)", f"Add MG live at day {age} (mixed into ILT diluent)"),
          _t("MG 발생·야외감염이 확인되면 ILT 접종 때 희석액에 MG 백신을 섞어 점안합니다.", "When MG infection is confirmed, mix MG vaccine into the ILT diluent and give by eye drop."),
          "high", {"type": "add", "age_days": age, "route": "eye_drop", "note": _t("ILT 희석액에 혼합", "Mixed into ILT diluent")}, sorted(set(mg_local)),
          need=("live", ("mg_ms",), ("mg", "ts-11")))

    # R11 MG/MS 모체이행항체 → 21일령 안에 티아물린 2회
    if "maternal:mg_ms" in codes and not any("티아물린" in it["vaccine"] or "tiamulin" in it["vaccine"].lower() for it in items if it["age_days"] <= 21):
        for n, age in ((1, 5), (2, 15)):
            S(f"R11-tiamulin-{n}", "R11", _t(f"{age}일령 티아물린 {n}차 (5일간 음수)", f"Tiamulin course {n} at day {age} (5 days, drinking water)"),
              _t("MG/MS는 난계대 질병이라 60~90일령에 증체불량·관절이상이 옵니다. 입추 모체이행항체가 확인되면 21일령 안에 티아물린을 2회 투여합니다.",
                 "MG/MS is egg-transmitted and causes poor growth and joint problems at day 60–90. If maternal antibody is found at placement, give tiamulin twice before day 21."),
              "high", {"type": "add", "age_days": age, "route": "drinking", "note": _t("MG/MS 예방 투약, 5일간", "MG/MS prevention, 5 days")}, ["maternal:mg_ms"],
              need=("other", ("mg_ms",), ("티아물린", "tiamulin")),
              missing=_t("티아물린 제제를 '백신·약품' 목록에 등록하세요 (종류: 기타)", "Register a tiamulin product in the catalog (kind: other)"))

    # R12 CIAV → 가금티푸스 1차에 CAV 혼합
    ciav = has_sig("profile:ciav_damage") + outbreak("ciav")
    sg = _find(items, "fowl_typhoid", "live")
    if ciav and not _find(items, "ciav"):
        age = A(sg[0]) if sg else 42
        S("R12-cav", "R12", _t(f"{age}일령 CIAV 생독 추가 (가금티푸스 생균과 혼합)", f"Add CIAV live at day {age} (mixed with fowl typhoid live)"),
          _t("CIAV 피해가 잦은 농장에 들어가는 계군은 가금티푸스 백신에 CIAV 생독을 섞어 면역저하를 막습니다.",
             "Flocks going to farms with frequent CIAV losses get CIAV live mixed with the fowl typhoid vaccine to prevent immunosuppression."),
          "high", {"type": "add", "age_days": age, "route": "injection_im", "note": _t("가금티푸스 생균과 혼합 주사", "Mixed with fowl typhoid live")}, ciav,
          need=("live", ("ciav",), ("cav",)))

    # R13·R14 APV
    apv = outbreak("apv") + has_sig("profile:nearby_broiler", "profile:apv_damage")
    oil50 = [i for i, it in enumerate(items) if it["kind"] == "inactivated" and 45 <= it["age_days"] <= 65 and ({"nd", "lpai"} & set(it["diseases"]))]
    oil105 = [i for i, it in enumerate(items) if it["kind"] == "inactivated" and 95 <= it["age_days"] <= 112 and ({"nd", "ib", "eds"} & set(it["diseases"]))]
    apv_live = _find(items, "apv", "live", 0, 70)
    if apv:
        for i in oil50 + oil105:
            if "apv" in items[i]["diseases"]:
                continue
            want = set(items[i]["diseases"]) | {"apv"}
            v = _pick_vaccine(catalog, "inactivated", want, ("paben", "bbenpa")) or _pick_vaccine(catalog, "inactivated", {"apv", "nd"}, ("paben", "bbenpa"))
            s = S(f"R13-apv-oil-{A(i)}", "R13", _t(f"{A(i)}일령 {items[i]['vaccine']} → APV 포함 혼합사독", f"Day {A(i)} {items[i]['vaccine']} → combined inactivated with APV"),
                  _t("APV 위험이 있으면 50일령 사독을 APV가 들어간 혼합백신(PABEN-Q·BBENPA-Q)으로 바꾸고, 105일령에도 접종해 부스팅을 극대화합니다.",
                     "With APV risk, switch the day-50 inactivated dose to a combination containing APV (PABEN-Q, BBENPA-Q) and repeat at day 105 to maximise boosting."),
                  "high", {"type": "replace", "index": i, "age_days": A(i)}, apv)
            if v:
                s.action.update({"vaccine_id": v.id, "vaccine": v.name})
            else:
                s.missing_vaccine = _t("APV가 들어간 혼합사독이 카탈로그에 없습니다", "No combined inactivated vaccine with APV in the catalog")
        if not apv_live:
            S("R13-apv-live", "R13", _t("28일령 APV 생독(네모박) 추가 (분무)", "Add APV live (Nemovac) at day 28 (spray)"),
              _t("APV는 대장균 2차감염을 부르므로 오일백신 전, 혼합사독 7일 이상 전에 생독을 접종합니다.",
                 "APV leads to secondary E. coli infection; give the live vaccine before oil vaccines, at least 7 days before the combined inactivated dose."),
              "high", {"type": "add", "age_days": 28, "route": "spray", "note": _t("APV 생독, 오일백신 전", "APV live, before oil vaccines")}, apv,
              need=("live", ("apv",), ("네모박", "nemovac")))
        for i in apv_live:
            a = A(i)
            if a > 30:
                S(f"R13-apv-28-{a}", "R13", _t(f"APV 생독 {a}→28일령으로 앞당기기", f"Move APV live from day {a} to day 28"),
                  _t("조기 발생이 확인돼 혼합사독 7일 전보다 이르게, 28일령에 접종합니다.", "Early APV cases were seen, so vaccinate at day 28, well before the combined inactivated dose."),
                  "medium", {"type": "move", "index": i, "age_days": a, "to_age": 28}, apv)
            if _route(items[i]) == "drinking":
                S(f"R13-apv-spray-{a}", "R13", _t(f"{a}일령 APV 생독: 음수 → 분무", f"Day {a} APV live: drinking water → spray"),
                  _t("APV 방어를 강화하려면 음수 대신 분무로 접종합니다.", "Spray instead of drinking water strengthens APV protection."),
                  "medium", {"type": "route", "index": i, "age_days": a, "route": "spray"}, apv)
    elif not any("apv" in items[i]["diseases"] for i in oil50) and not _find(items, "apv", None, 75, 95) and items:
        low = "apv_titer:low" in codes
        S("R14-apv-90", "R14", _t("90일령 APV 접종 (80일령 항체 확인 후)", "APV at day 90 (after checking day-80 titers)"),
          _t("50일령에 APV를 접종하지 않았다면 70~90일령에 접종합니다. 80일령 항체가를 보고 결정합니다.",
             "If APV was not given at day 50, vaccinate at day 70–90, decided from day-80 titers."),
          "high" if low else "medium", {"type": "add", "age_days": 90, "route": "spray", "note": _t("80일령 APV 항체 확인 후 결정", "Decide after day-80 APV titers")},
          ["apv_titer:low"] if low else [], need=(None, ("apv",), ("apv",)))

    # R15 LPAI Y280 3회
    lp = outbreak("lpai") + has_sig("profile:lpai_damage")
    if lp and len(_find(items, "lpai", "inactivated")) < 3:
        S("R15-y280-28", "R15", _t("28일령 LPAI(Y280) 사독 추가 (총 3회)", "Add LPAI (Y280) inactivated at day 28 (3 doses total)"),
          _t("Y280주는 Y439주보다 병원성이 높아 2회로는 방어가 충분하지 않습니다. 28일령에 추가해 3회 접종합니다.",
             "Y280 is more pathogenic than Y439 and two doses are not enough. Add a day-28 dose for three in total."),
          "high", {"type": "add", "age_days": 28, "route": "injection_im", "note": _t("가슴근육 가능, 주의해서 접종", "Breast muscle allowed, inject carefully")}, lp,
          need=("inactivated", ("lpai",), ("y280", "단독")))

    # R16·R17 가금티푸스
    for i in sg:
        if "폐사" not in (items[i]["note"] or "") and "mortality" not in (items[i]["note"] or "").lower():
            S(f"R16-sg-watch-{A(i)}", "R16", _t(f"{A(i)}일령 가금티푸스: 7일 뒤 폐사 관찰 메모", f"Day {A(i)} fowl typhoid: note to watch mortality after 7 days"),
              _t("이미 감염된 계군은 접종 7일 뒤 폐사가 늘어납니다. 폐사가 늘면 폐사체에서 가금티푸스균을 검사합니다.",
                 "Already infected flocks show more deaths about 7 days after vaccination. If deaths rise, test carcasses for S. Gallinarum."),
              "info", {"type": "note", "index": i, "age_days": A(i), "note": _t("7일 뒤 폐사 증가 시 SG 검사", "Test for SG if deaths rise after 7 days")}, [])
    sg_ev = sorted({s.code for s in signals if s.disease == "fowl_typhoid" and s.level in ("farm", "region", "flock")}) + has_sig("profile:fowl_typhoid_risk")
    if sg_ev and sg:
        age = max(A(i) for i in sg) + 90
        S("R17-sg-booster", "R17", _t(f"{age}일령 가금티푸스 추가 접종", f"Extra fowl typhoid dose at day {age}"),
          _t("생균백신 방어기간은 수개월이라 본 병이 우려되거나 계군에서 확인되면 추가 접종합니다.",
             "Live vaccine protection lasts only months; give an extra dose when the disease is a concern or found in the flock."),
          "medium", {"type": "add", "age_days": age, "route": "injection_im", "note": _t("가금티푸스 우려: 추가", "Fowl typhoid concern: extra dose")}, sg_ev,
          need=("live", ("fowl_typhoid",), ("sg9r", "9r")))

    if current_age is not None:
        for s in out:
            a = s.action
            ages = [x for x in (a.get("age_days"), a.get("to_age")) if x is not None]
            s.applicable = bool(ages) and min(ages) > current_age
    rank = {"high": 0, "medium": 1, "info": 2}
    out.sort(key=lambda s: (not s.applicable, rank[s.severity], s.action.get("to_age", s.action.get("age_days", 0))))
    return out


# ---------------------------------------------------------------------------
# 검증 (경고)
# ---------------------------------------------------------------------------

LAY_ONSET_AGE = 126  # 산란 개시 (약 18주령) — 사독 마무리·AE 접종 기한 계산용
MIX_ANTIBIOTIC = ("티아물린", "tiamulin", "타이로신", "tylosin", "틸미코신", "tilmicosin", "독시", "doxy", "엔로", "enro", "항생")


def _route_of(it: dict) -> str:
    return (it.get("route") or it.get("default_route") or "") or ""


def _is_antibiotic(it: dict) -> bool:
    name = (it.get("vaccine") or "").lower()
    return it.get("kind") == "other" and any(k.lower() in name for k in MIX_ANTIBIOTIC)


def validate(items: list[dict]) -> list[dict]:
    """프로그램 점검. 매뉴얼 원칙 + 산란계 백신 일반 원칙.
    level: error(고쳐야 함) | warn(확인 필요) | info(참고)."""
    w: list[dict] = []

    def warn(code, level, ko, en, ages):
        w.append({"code": code, "level": level, "text": _t(ko, en), "ages": sorted(set(ages))})

    by_age: dict[int, list[dict]] = {}
    for it in items:
        by_age.setdefault(it["age_days"], []).append(it)

    # --- 기본 형식 ---
    seen = set()
    for it in items:
        k = (it["age_days"], it["vaccine_id"])
        if k in seen:
            warn("duplicate", "error", f"{it['age_days']}일령 {it['vaccine']}이 두 번 들어 있습니다",
                 f"Day {it['age_days']} {it['vaccine']} appears twice", [it["age_days"]])
        seen.add(k)
    for it in items:
        r = _route_of(it)
        if it["kind"] == "inactivated" and r in ("drinking", "spray", "eye_drop", "nasal_drop"):
            warn("inactivated_route", "error", f"{it['age_days']}일령 {it['vaccine']}: 사독(오일)백신은 주사로 접종합니다",
                 f"Day {it['age_days']} {it['vaccine']}: inactivated (oil) vaccines are injected", [it["age_days"]])
        if _has(it, "fowl_pox", "live") and r and r != "wing_web":
            warn("fp_route", "error", f"{it['age_days']}일령 계두 백신은 익막천자로 접종합니다",
                 f"Day {it['age_days']} fowl pox vaccine is given by wing web", [it["age_days"]])
        if _has(it, "ilt", "live") and r in ("drinking", "spray"):
            warn("ilt_route", "warn", f"{it['age_days']}일령 ILT 생독은 점안이 원칙입니다 (음수·분무는 방어가 고르지 않고 역병원성 위험)",
                 f"Day {it['age_days']} ILT live should be given by eye drop (water/spray gives uneven protection and reversion risk)", [it["age_days"]])
        if it.get("optional") and not (it.get("condition") or "").strip():
            warn("optional_no_condition", "info", f"{it['age_days']}일령 {it['vaccine']}: 조건부 항목에 조건을 적어 주세요",
                 f"Day {it['age_days']} {it['vaccine']}: write the condition for this conditional item", [it["age_days"]])
    groups: dict[str, set[int]] = {}
    for it in items:
        if it.get("mix_group"):
            groups.setdefault(it["mix_group"], set()).add(it["age_days"])
    for g, ages in groups.items():
        if len(ages) > 1:
            warn("mix_group_age", "error", f"묶음 {g}의 항목 일령이 서로 다릅니다 ({', '.join(map(str, sorted(ages)))}일령)",
                 f"Items in group {g} have different ages (day {', '.join(map(str, sorted(ages)))})", list(ages))

    # --- 부화장·기본 백신 ---
    if items and not any(_has(it, "marek") and it["age_days"] <= 1 for it in items):
        warn("no_marek", "info", "1일령 마렉 백신(부화장)이 없습니다. 부화장 접종 여부를 확인해 메모로 남기세요",
             "No day-1 Marek's vaccine (hatchery). Check whether the hatchery vaccinated and note it", [])

    # --- AE ---
    for it in items:
        if _has(it, "ae", "live") and it["age_days"] < AE_MIN_AGE:
            warn("ae_early", "error",
                 f"{it['age_days']}일령 AE 생독: AE 모체이행항체는 10주령 이후 사라지므로 70일령 전 접종은 위험합니다",
                 f"Day {it['age_days']} AE live: maternal AE antibody lasts until week 10, so vaccinating before day 70 is risky", [it["age_days"]])
        if _has(it, "ae", "live") and LAY_ONSET_AGE - 28 < it["age_days"]:
            warn("ae_late", "warn", f"{it['age_days']}일령 AE 생독: 산란 개시(약 {LAY_ONSET_AGE}일령) 4주 전까지 끝내야 산란 중 전파·산란 저하를 막습니다",
                 f"Day {it['age_days']} AE live: finish at least 4 weeks before lay (about day {LAY_ONSET_AGE}) to avoid spread and egg drop", [it["age_days"]])

    # --- 생독 기초접종 → 사독 ---
    for it in items:
        if it["kind"] != "inactivated" or it["age_days"] <= 9:
            continue
        for d in ("nd", "ib"):
            if d in it["diseases"] and not any(_has(x, d, "live") and x["age_days"] <= it["age_days"] - 21 for x in items):
                warn(f"no_priming_{d}", "warn",
                     f"{it['age_days']}일령 {it['vaccine']}: {dname(d)} 생독 기초접종이 3주 이상 앞에 없습니다. 생독으로 기초면역을 만든 뒤 사독을 놓아야 부스팅됩니다",
                     f"Day {it['age_days']} {it['vaccine']}: no {dname(d)} live priming at least 3 weeks earlier. Prime with live vaccine before the inactivated dose", [it["age_days"]])
    late_oil = [it["age_days"] for it in items if it["kind"] == "inactivated" and LAY_ONSET_AGE - 14 < it["age_days"] <= LAY_ONSET_AGE + 28]
    if late_oil:
        warn("oil_near_lay", "warn", f"산란 개시 직전 사독({', '.join(map(str, late_oil))}일령): 마지막 오일백신은 산란 개시 2~4주 전(16~17주령)까지 끝내야 스트레스·산란 지연이 없습니다",
             f"Inactivated just before lay (day {', '.join(map(str, late_oil))}): finish the last oil vaccine 2–4 weeks before lay (week 16–17)", late_oil)

    # --- APV ---
    first_oil = min((it["age_days"] for it in items if it["kind"] == "inactivated" and it["age_days"] > 9), default=None)
    for it in items:
        if _has(it, "apv", "live") and first_oil is not None and first_oil < it["age_days"] < 70:
            warn("apv_after_oil", "warn",
                 f"{it['age_days']}일령 APV 생독이 {first_oil}일령 오일(사독)백신보다 뒤입니다. APV 생독은 오일백신 전에 접종합니다",
                 f"Day {it['age_days']} APV live comes after the day {first_oil} oil vaccine. Give APV live before oil vaccines", [it["age_days"], first_oil])
    apv_live = [it["age_days"] for it in items if _has(it, "apv", "live")]
    ibnd_live = [(it["age_days"], it["vaccine"]) for it in items if it["kind"] == "live" and ({"ib", "nd"} & set(it["diseases"]))]
    for a in apv_live:
        near = [(b, n) for b, n in ibnd_live if 0 < abs(a - b) < 7]
        if near:
            ko = ", ".join(f"{b}일령 {n}" for b, n in near)
            en = ", ".join(f"day {b} {n}" for b, n in near)
            warn("apv_ib_gap", "info", f"{a}일령 APV 생독과 가까운 IB·ND 생독 ({ko}): 서로 간섭하므로 7일 이상 띄웁니다",
                 f"IB/ND live vaccines close to day {a} APV live ({en}): they interfere, keep at least 7 days apart", [a] + [b for b, _ in near])

    # --- 가금티푸스 ---
    sg = sorted(it["age_days"] for it in items if _has(it, "fowl_typhoid", "live"))
    if len(sg) >= 2 and sg[1] > LAY_START_AGE:
        warn("sg_after_lay", "warn", f"가금티푸스 2차({sg[1]}일령)는 산란 개시({LAY_START_AGE}일령) 전에 접종합니다",
             f"Give the 2nd fowl typhoid dose (day {sg[1]}) before lay starts (day {LAY_START_AGE})", [sg[1]])

    # --- EDS ---
    rearing_oil = [it for it in items if it["kind"] == "inactivated" and it["age_days"] <= 140]
    if rearing_oil and not any("eds" in it["diseases"] for it in rearing_oil):
        warn("no_eds", "warn", "산란 전 혼합사독에 EDS가 없습니다. EDS를 생략하면 유행 시 큰 경제적 피해를 입을 수 있습니다",
             "No EDS in the pre-lay inactivated vaccines. Skipping EDS can cause heavy losses in an outbreak", [])

    # --- 같은 항원 생독 간격 ---
    for d, label_ko in (("ibd", "IBD"), ("nd", "ND"), ("ib", "IB")):
        ages = sorted({it["age_days"] for it in items if _has(it, d, "live") and it["age_days"] <= 140})
        for a, b in zip(ages, ages[1:]):
            if 0 < b - a < 7:
                warn(f"{d}_gap", "warn", f"{label_ko} 생독 {a}일령과 {b}일령 간격이 7일보다 짧습니다 (앞 접종 항체가 다음 접종을 막음)",
                     f"{label_ko} live doses at day {a} and {b} are less than 7 days apart", [a, b])
    ibd_first = min((it["age_days"] for it in items if _has(it, "ibd", "live")), default=None)
    if ibd_first is not None and ibd_first < 10:
        warn("ibd_too_early", "info", f"IBD 생독 1차가 {ibd_first}일령입니다. 모체이행항체에 중화되기 쉬우니 입추 모체항체를 보고 정하세요 (보통 14~21일령)",
             f"First IBD live dose is at day {ibd_first}. Maternal antibody may neutralise it; decide from placement MDA (usually day 14–21)", [ibd_first])

    # --- 산란기 IB 정기 접종 간격 ---
    lay_ib = sorted({it["age_days"] for it in items if _has(it, "ib", "live") and it["age_days"] > LAY_START_AGE})
    for a, b in zip(lay_ib, lay_ib[1:]):
        if b - a > 70:
            warn("lay_ib_gap", "info", f"산란기 IB 접종 {a}→{b}일령 간격이 10주를 넘습니다 (6~8주 간격 권장)",
                 f"Laying-period IB doses at day {a}→{b} are more than 10 weeks apart (6–8 weeks recommended)", [a, b])

    # --- ILT 상호간섭 ---
    resp = [(it["age_days"], it["vaccine"]) for it in items if it["kind"] == "live" and RESPIRATORY_LIVE & set(it["diseases"])]
    for a in sorted({it["age_days"] for it in items if _has(it, "ilt", "live")}):
        near = [(b, n) for b, n in resp if 0 < abs(a - b) < 7]
        if near:
            ko = ", ".join(f"{b}일령 {n}" for b, n in near)
            en = ", ".join(f"day {b} {n}" for b, n in near)
            warn("ilt_interference", "info", f"{a}일령 ILT와 가까운 호흡기 생독 ({ko}): 상호간섭을 고려해 간격을 확인하세요",
                 f"Respiratory live vaccines close to day {a} ILT ({en}): check spacing for interference", [a] + [b for b, _ in near])

    # --- MG 생균 앞뒤 항생제 ---
    for mg in [it["age_days"] for it in items if _has(it, "mg_ms", "live")]:
        clash = [it["age_days"] for it in items if _is_antibiotic(it) and mg - 7 <= it["age_days"] + 4 and it["age_days"] <= mg + 21]
        if clash:
            warn("mg_antibiotic", "warn", f"{mg}일령 MG 생균 앞뒤에 항마이코플라즈마 약({', '.join(map(str, clash))}일령 시작)이 있습니다. 생균이 죽으므로 접종 7일 전 ~ 3주 뒤에는 투약하지 않습니다",
                 f"Anti-mycoplasma drug (starting day {', '.join(map(str, clash))}) near the day {mg} MG live vaccine kills it; avoid from 7 days before to 3 weeks after", [mg] + clash)

    # --- 같은 날 주사 횟수 ---
    for age, its in by_age.items():
        inj = [it for it in its if _route_of(it).startswith("injection")]
        units = len({it.get("mix_group") or f"_{i}" for i, it in enumerate(inj)})
        if units > 2:
            warn("many_injections", "info", f"{age}일령 주사가 {units}번입니다. 섞을 수 있는 것은 묶음으로 표시하고, 따로 놓으면 스트레스를 줄일 계획을 세우세요",
                 f"{units} separate injections on day {age}. Group what can be mixed, or plan to reduce stress", [age])

    # --- 보통 접종 시기를 벗어남 (시기가 분명한 항원만) ---
    from .vaccine_knowledge import ANTIGEN as KB

    for it in items:
        for d in ("marek", "coccidiosis", "eds"):
            k = KB.get((d, it["kind"] or ""))
            if d in it["diseases"] and k and not (k["ages"][0] <= it["age_days"] <= k["ages"][1]):
                desc = k["ages"][2]
                warn(f"timing_{d}", "info", f"{it['age_days']}일령 {it['vaccine']}: {dname(d)}은 보통 {desc[0]}에 접종합니다",
                     f"Day {it['age_days']} {it['vaccine']}: {dname(d)} is usually given {desc[1].lower()}", [it["age_days"]])

    # --- LPAI 횟수 ---
    lpai = [it["age_days"] for it in items if _has(it, "lpai", "inactivated")]
    if 0 < len(lpai) < 3:
        warn("lpai_two", "info", f"LPAI(Y280) 사독이 {len(lpai)}회입니다. Y280 피해가 확인된 농장은 3회를 권장합니다",
             f"LPAI (Y280) inactivated is given {len(lpai)} times. Three doses are recommended where Y280 losses were seen", lpai)
    rank = {"error": 0, "warn": 1, "info": 2}
    w.sort(key=lambda x: (rank[x["level"]], x["ages"][0] if x["ages"] else -1))
    return w


# 산란계 육성기에 보통 다루는 질병 (커버리지 표 순서)
CORE = ["marek", "nd", "ib", "ibd", "ilt", "ae", "fowl_pox", "eds", "fowl_typhoid", "mg_ms", "apv", "lpai", "ciav", "coccidiosis", "colibacillosis"]
CORE_REQUIRED = {"marek", "nd", "ib", "ibd", "ae", "fowl_pox", "eds"}


def coverage(items: list[dict]) -> list[dict]:
    """질병별 접종 횟수: 생독·사독, 첫·마지막 일령, 산란 전·산란기."""
    rows = []
    found = set()
    for it in items:
        found.update(it["diseases"])
    order = CORE + sorted(d for d in found if d not in CORE)
    for d in order:
        its = [it for it in items if d in it["diseases"]]
        live = [it["age_days"] for it in its if it["kind"] in ("live", "vector")]
        inact = [it["age_days"] for it in its if it["kind"] == "inactivated"]
        other = [it["age_days"] for it in its if it["kind"] not in ("live", "vector", "inactivated")]
        if not its and d not in CORE_REQUIRED:
            continue
        rows.append({
            "disease": d, "label": dname(d), "live": len(live), "inactivated": len(inact), "other": len(other),
            "ages": sorted(live + inact + other), "pre_lay": len([a for a in live + inact if a <= LAY_START_AGE]),
            "in_lay": len([a for a in live + inact if a > LAY_START_AGE]), "optional": len([it for it in its if it.get("optional")]),
            "required": d in CORE_REQUIRED, "missing": not its,
        })
    return rows


# ---------------------------------------------------------------------------
# 적용
# ---------------------------------------------------------------------------

def apply(db: Session, items: list[dict], chosen: list[Suggestion]) -> tuple[list[dict], list[Suggestion]]:
    """제안을 항목 목록에 반영. 인덱스는 원래 목록 기준이라 추가·삭제는 마지막에 한다. 실제로 반영한 제안을 돌려준다."""
    vac = {v.id: v for v in db.query(Vaccine)}
    new = [dict(it) for it in items]
    removed: set[int] = set()
    adds: list[dict] = []
    done: list[Suggestion] = []

    def addnote(it, note):
        if note and note not in (it.get("note") or ""):
            it["note"] = ((it.get("note") or "") + " / " + note).strip(" /")[:300]

    for s in chosen:
        a = s.action
        t = a["type"]
        i = a.get("index")
        if t != "add" and (i is None or i >= len(new)):
            continue
        if t in ("add", "replace") and not a.get("vaccine_id"):
            continue
        if t == "add":
            adds.append(item_dict(vac.get(a["vaccine_id"]), a["age_days"], a.get("route"), a.get("note")))
        elif t == "move":
            new[i]["age_days"] = a["to_age"]
            addnote(new[i], a.get("note"))
        elif t == "route":
            new[i]["route"] = a["route"]
        elif t == "replace":
            keep = new[i]
            new[i] = item_dict(vac.get(a["vaccine_id"]), keep["age_days"], keep["route"], keep["note"])
        elif t == "note":
            addnote(new[i], a.get("note"))
        elif t == "remove":
            removed.add(i)
        done.append(s)
    result = [it for k, it in enumerate(new) if k not in removed] + adds
    result.sort(key=lambda x: x["age_days"])
    return result, done


def diff(old: list[dict], new: list[dict]) -> list[dict]:
    """두 버전 사이 바뀐 것: added / removed / moved / changed (경로·메모)."""
    def key(it):
        return it["vaccine_id"]

    out: list[dict] = []
    left = list(old)
    matched_new: set[int] = set()
    # 같은 일령·같은 백신 → 그대로 (경로·메모만 비교)
    for j, n in enumerate(new):
        for i, o in enumerate(left):
            if o is not None and key(o) == key(n) and o["age_days"] == n["age_days"]:
                if (o.get("route") or o.get("default_route")) != (n.get("route") or n.get("default_route")):
                    out.append({"type": "route", "age_days": n["age_days"], "vaccine": n["vaccine"],
                                "from": o.get("route") or o.get("default_route"), "to": n.get("route") or n.get("default_route")})
                fields = [f for f in ("dose", "mix_group", "optional", "condition", "window_days", "note") if (o.get(f) or None) != (n.get(f) or None)]
                if fields:
                    out.append({"type": "changed", "age_days": n["age_days"], "vaccine": n["vaccine"], "fields": fields,
                                "before": {f: o.get(f) for f in fields}, "after": {f: n.get(f) for f in fields}})
                left[i] = None
                matched_new.add(j)
                break
    # 같은 백신, 다른 일령 → 옮김
    for j, n in enumerate(new):
        if j in matched_new:
            continue
        cands = [(abs(o["age_days"] - n["age_days"]), i) for i, o in enumerate(left) if o is not None and key(o) == key(n)]
        if cands:
            _, i = min(cands)
            o = left[i]
            out.append({"type": "moved", "vaccine": n["vaccine"], "from_age": o["age_days"], "age_days": n["age_days"]})
            left[i] = None
            matched_new.add(j)
    # 같은 일령, 다른 백신 → 교체
    for j, n in enumerate(new):
        if j in matched_new:
            continue
        cands = [i for i, o in enumerate(left) if o is not None and o["age_days"] == n["age_days"] and o["kind"] == n["kind"]]
        if cands:
            o = left[cands[0]]
            out.append({"type": "replaced", "age_days": n["age_days"], "from": o["vaccine"], "vaccine": n["vaccine"]})
            left[cands[0]] = None
            matched_new.add(j)
    for j, n in enumerate(new):
        if j not in matched_new:
            out.append({"type": "added", "age_days": n["age_days"], "vaccine": n["vaccine"]})
    for o in left:
        if o is not None:
            out.append({"type": "removed", "age_days": o["age_days"], "vaccine": o["vaccine"]})
    out.sort(key=lambda x: x["age_days"])
    return out


def as_dicts(signals: list[Signal], suggestions: list[Suggestion]) -> tuple[list[dict], list[dict]]:
    return [asdict(s) for s in signals], [asdict(s) for s in suggestions]
