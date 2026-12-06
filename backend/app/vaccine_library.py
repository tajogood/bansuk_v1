"""천등산농장 백신접종 매뉴얼(2025-01-07)의 백신 목록과 프로그램 4개 버전.

- ensure_library(db): 없는 것만 넣는다 (서버를 켤 때마다 불러도 됨). BANSUK_VACCINE_LIBRARY=0이면 끈다.
- 혼합사독 성분은 제품명 약어 기준이다 (A=AI(LPAI H9, Y280), N=ND, B=IB, E=EDS, P=APV). 반석 확인 후 고친다.
- 제조사·판매처는 넣지 않는다 (반석이 확인해 입력).
- 표의 일령·백신·경로는 매뉴얼 '백신프로그램 운영 실적' 표 그대로, 변경 사유는 표 옆 설명 그대로 옮겼다.

python -m app.vaccine_library        라이브러리만 넣기
python -m app.vaccine_library --demo 데모농장 육성 계군에도 적용 (개발 서버 체험용)
"""
from __future__ import annotations

import datetime as dt
import os
import sys

from sqlalchemy.orm import Session

from .models import ProgramItem, Vaccine, VaccineProgram

PROGRAM_NAME = "천등산농장 백신프로그램"
SOURCE = "근거: (주)대상 협력농장 천등산농장 백신접종 매뉴얼 (2025-01-07)"
ABBR = "성분은 제품명 약어 기준 (A=AI Y280, N=ND, B=IB, E=EDS, P=APV), 확인 필요"

# 이름, 종류, 기본 경로, 성분 [(질병, 균주)], 메모
VACCINES: list[tuple[str, str, str, list[tuple[str, str | None]], str | None]] = [
    ("ND 생독 (부화장)", "live", "spray", [("nd", None)], "부화장 접종"),
    ("마렉 (부화장)", "vector", "injection_sc", [("marek", None)], "부화장 접종"),
    ("콕시듐백신 (리바콕스)", "live", "drinking", [("coccidiosis", None)], "평사 육성 농장 7일령. 접종 반응이 약한 백신 선택"),
    ("ND + IB QX 생독", "live", "spray", [("nd", None), ("ib", "QX")], None),
    ("IBD 생독 (GM97)", "live", "drinking", [("ibd", "GM97")], "모체이행항체 수준에 따라 주(약독·중간독·중간독+·Hot) 선택"),
    ("IB 생독 (IB-QX)", "live", "spray", [("ib", "QX")], "분무 원칙"),
    ("IB 생독 (K2)", "live", "drinking", [("ib", "K2")], "115일령 이후 1.5~2개월 간격 정기 음수"),
    ("네모박 (APV 생독)", "live", "spray", [("apv", None)], "오일백신 전에 접종"),
    ("ILT 생독", "live", "eye_drop", [("ilt", None)], "유행 시 26~28일령으로 앞당김"),
    ("MG 생균", "live", "eye_drop", [("mg_ms", None)], "ILT 희석액에 혼합해 점안"),
    ("계두 생독 (FP 쌍침)", "live", "wing_web", [("fowl_pox", None)], "쌍침 익막천자. 5~10일 뒤 발두 확인"),
    ("AEP (AE+계두 생독)", "live", "wing_web", [("ae", None), ("fowl_pox", None)], "AE는 10주령 이후"),
    ("가금티푸스 생균 (SG9R)", "live", "injection_im", [("fowl_typhoid", "SG9R")], "2차는 산란 개시 전"),
    ("가금티푸스 생균 (SR2)", "live", "injection_im", [("fowl_typhoid", "SR2")], None),
    ("CAV 생독 (CIAV)", "live", "injection_im", [("ciav", None)], "가금티푸스 생균과 혼합 주사"),
    ("Y280 단독 (LPAI 사독)", "inactivated", "injection_im", [("lpai", "Y280")], "가슴근육 가능"),
    ("ANBB-Q", "inactivated", "injection_im", [("lpai", "Y280"), ("nd", None), ("ib", None)], ABBR),
    ("ANBBEQ", "inactivated", "injection_im", [("lpai", "Y280"), ("nd", None), ("ib", None), ("eds", None)], ABBR),
    ("ABBNE (Y280)", "inactivated", "injection_im", [("lpai", "Y280"), ("ib", None), ("nd", None), ("eds", None)], ABBR),
    ("PABEN-Q (Y280)", "inactivated", "injection_im", [("apv", None), ("lpai", "Y280"), ("ib", None), ("eds", None), ("nd", None)], ABBR),
    ("BBENPA-Q", "inactivated", "injection_im", [("ib", None), ("eds", None), ("nd", None), ("apv", None), ("lpai", "Y280")], ABBR),
    ("GN oil (ND+IBD 사독)", "inactivated", "injection_sc", [("nd", None), ("ibd", None)], "IBD·ND 유행 시 1~9일령 경부피하"),
    ("대장균 생균 백신", "live", "spray", [("colibacillosis", None)], None),
    ("티아물린 (MG/MS 예방 투약)", "other", "drinking", [("mg_ms", None)], "입추 MG/MS 모체항체 확인 시 21일령 안에 2회, 각 5일간"),
]

H, SPR, DRK, EYE, WW, IM = "other", "spray", "drinking", "eye_drop", "wing_web", "injection_im"
IB_REPEAT = [165, 220, 275, 330, 385, 440, 495, 550]  # 115일령 이후 1.5~2개월 간격 정기 음수 (약 55일 간격으로 표시)


def _rows_common_tail():
    return [(a, "IB 생독 (K2)", DRK, "115일령 이후 1.5~2개월 간격 정기 음수 (K2 또는 QX)") for a in IB_REPEAT]


# (기준 입추일, 수수, 항목[(일령, 백신, 경로, 메모)], 변경 기록)
VERSIONS = [
    (
        dt.date(2023, 9, 22), 12000,
        [
            (1, "ND 생독 (부화장)", H, "부화장 접종"), (1, "마렉 (부화장)", H, "부화장 접종"),
            (11, "ND + IB QX 생독", SPR, None), (14, "IBD 생독 (GM97)", DRK, None),
            (22, "IB 생독 (IB-QX)", SPR, "IB 1차"), (24, "IBD 생독 (GM97)", DRK, None),
            (28, "ILT 생독", EYE, "ILT+MG 점안"), (28, "MG 생균", EYE, "ILT 희석액에 혼합"), (28, "계두 생독 (FP 쌍침)", WW, "쌍침 천자"),
            (35, "Y280 단독 (LPAI 사독)", IM, "LPAI(Y280) 단미"),
            (42, "가금티푸스 생균 (SG9R)", IM, "가금티푸스 1차"), (42, "CAV 생독 (CIAV)", IM, "가금티푸스와 혼합"),
            (50, "네모박 (APV 생독)", SPR, None), (55, "ANBB-Q", IM, None), (60, "대장균 생균 백신", SPR, None),
            (65, "IB 생독 (IB-QX)", SPR, "IB 3차"),
            (95, "ILT 생독", EYE, "ILT+AEP 점안"), (95, "AEP (AE+계두 생독)", WW, "쌍침 천자"),
            (105, "BBENPA-Q", IM, None), (115, "가금티푸스 생균 (SG9R)", IM, "가금티푸스 2차"),
        ],
        [
            ("혈청학적 모니터링 결과 MG 야외감염 확인", "MG 생균백신을 28일령에 실시 (ILT 희석액에 혼합)"),
            ("LPAI(Y280) 혼합백신 생산 전", "35일령 Y280 단미백신 적용 불가피"),
            ("CIAV(닭 전염성 빈혈) 감염에 의한 면역저하 방지", "CIAV 백신을 가금티푸스 생균백신에 혼합하여 주사"),
            ("대장균 발생 억제", "대장균 생균백신 분무 실시"),
            ("대장균 2차 감염을 불러오는 APV 예방", "APV 생독백신 적용"),
            ("IB 방어 강화", "IB 백신 일부 분무 적용, 115일령 이후 1.5~2개월 간격으로 정기 음수"),
        ],
    ),
    (
        dt.date(2024, 2, 8), 18000,
        [
            (1, "ND 생독 (부화장)", H, "부화장 접종"), (1, "마렉 (부화장)", H, "부화장 접종"),
            (7, "콕시듐백신 (리바콕스)", DRK, None),
            (11, "ND + IB QX 생독", SPR, None), (14, "IBD 생독 (GM97)", DRK, None),
            (22, "IB 생독 (IB-QX)", SPR, "IB 1차"), (24, "IBD 생독 (GM97)", DRK, None),
            (28, "ILT 생독", EYE, "ILT+MG 점안"), (28, "MG 생균", EYE, "ILT 희석액에 혼합"), (28, "계두 생독 (FP 쌍침)", WW, "쌍침 천자"),
            (40, "가금티푸스 생균 (SG9R)", IM, "가금티푸스 1차"), (40, "CAV 생독 (CIAV)", IM, "가금티푸스와 혼합"),
            (50, "네모박 (APV 생독)", SPR, None), (55, "ABBNE (Y280)", IM, None), (60, "대장균 생균 백신", SPR, None),
            (65, "IB 생독 (IB-QX)", SPR, "IB 2차"),
            (95, "ILT 생독", EYE, "ILT+AEP 점안"), (95, "AEP (AE+계두 생독)", WW, "쌍침 천자"),
            (105, "PABEN-Q (Y280)", IM, None), (115, "가금티푸스 생균 (SG9R)", IM, "가금티푸스 2차"),
        ],
        [
            ("매뉴얼 기재", "APV 생독백신(네모박) 접종방법을 분무에서 음수방법으로 변경 (실적 표에는 50일령 분무로 남아 있음)"),
            ("혈청학적 모니터링에서 MS 항체역가 확인", "티아물린 제제 투약 처방 (22일령, 5일간)"),
            ("매뉴얼 기재", "35일령 ILT+MG+FP, 42일령 SG9R+CAV 접종일정 변경 (실적 표에는 28일령·40일령)"),
        ],
    ),
    (
        dt.date(2024, 9, 9), 18000,
        [
            (1, "ND 생독 (부화장)", H, "부화장 접종"), (1, "마렉 (부화장)", H, "부화장 접종"),
            (7, "콕시듐백신 (리바콕스)", DRK, None),
            (11, "ND + IB QX 생독", SPR, None), (14, "IBD 생독 (GM97)", DRK, None),
            (22, "IB 생독 (IB-QX)", SPR, "IB 1차"), (24, "IBD 생독 (GM97)", DRK, None),
            (28, "네모박 (APV 생독)", DRK, None),
            (35, "ILT 생독", EYE, "ILT+MG 점안"), (35, "MG 생균", EYE, "ILT 희석액에 혼합"), (35, "계두 생독 (FP 쌍침)", WW, "쌍침 천자"),
            (42, "가금티푸스 생균 (SG9R)", IM, "가금티푸스 1차"), (42, "CAV 생독 (CIAV)", IM, "가금티푸스와 혼합"),
            (55, "PABEN-Q (Y280)", IM, None), (60, "대장균 생균 백신", SPR, None),
            (65, "IB 생독 (IB-QX)", SPR, "IB 2차"),
            (95, "ILT 생독", EYE, "ILT+AEP 점안"), (95, "AEP (AE+계두 생독)", WW, "쌍침 천자"),
            (105, "PABEN-Q (Y280)", IM, None), (115, "가금티푸스 생균 (SG9R)", IM, "가금티푸스 2차"),
        ],
        [
            ("인근 육계농장 분진 등으로 APV 발생 가능성", "50일령 ABBNE → PABEN-Q로 변경, 105일령 PABEN-Q로 부스팅 효과 극대화"),
            ("APV 방어 강화", "기존 생독백신 음수 적용을 분무로 전환 (실적 표에는 28일령 음수로 남아 있음)"),
            ("네모박(APV 생균) 조기 예방", "APV 생독 50일령 → 28일령"),
            ("최근 ILT 발생 없음", "ILT+MG+FP 28일령 → 35일령. 유행 시에는 26~28일령으로 수정 운영"),
        ],
    ),
    (
        dt.date(2025, 1, 6), 13000,
        [
            (1, "ND 생독 (부화장)", H, "부화장 접종"), (1, "마렉 (부화장)", H, "부화장 접종"),
            (7, "콕시듐백신 (리바콕스)", DRK, None),
            (11, "ND + IB QX 생독", SPR, None), (14, "IBD 생독 (GM97)", DRK, None),
            (22, "IB 생독 (IB-QX)", SPR, "IB 1차"), (24, "IBD 생독 (GM97)", DRK, None),
            (28, "Y280 단독 (LPAI 사독)", IM, "근육주사 (가슴근육 가능)"), (28, "네모박 (APV 생독)", DRK, None),
            (35, "ILT 생독", EYE, "ILT+MG 점안"), (35, "MG 생균", EYE, "ILT 희석액에 혼합"), (35, "계두 생독 (FP 쌍침)", WW, "쌍침 천자"),
            (42, "가금티푸스 생균 (SG9R)", IM, "가금티푸스 1차"), (42, "CAV 생독 (CIAV)", IM, "가금티푸스와 혼합"),
            (55, "PABEN-Q (Y280)", IM, None), (60, "대장균 생균 백신", SPR, None),
            (65, "IB 생독 (IB-QX)", SPR, "IB 2차"),
            (95, "ILT 생독", EYE, "ILT+AEP 점안"), (95, "AEP (AE+계두 생독)", WW, "쌍침 천자"),
            (105, "PABEN-Q (Y280)", IM, None), (115, "가금티푸스 생균 (SG9R)", IM, "가금티푸스 2차"),
        ],
        [
            ("2020년 이후 유행주가 Y439 → Y280으로 바뀌었고, Y280은 병원성이 높아 사독 2회로 방어가 충분하지 않음 (농장 피해 확인)",
             "28일령 Y280 사독 추가, 총 3회 접종"),
        ],
    ),
]


def _mix_groups(rows) -> dict[tuple[int, str], str]:
    """같은 날 같이 하는 접종 묶음: ILT+MG+계두(쌍침) A, 가금티푸스+CAV B, ILT+AEP C."""
    by_age: dict[int, list[str]] = {}
    for age, name, _, _ in rows:
        by_age.setdefault(age, []).append(name)
    out = {}
    for age, names in by_age.items():
        has = lambda k: [n for n in names if k in n]  # noqa: E731
        if has("ILT") and has("AEP"):
            for n in has("ILT") + has("AEP"):
                out[(age, n)] = "C"
        elif has("ILT") and (has("MG") or has("계두")):
            for n in has("ILT") + has("MG") + has("계두"):
                out[(age, n)] = "A"
        if has("가금티푸스") and has("CAV"):
            for n in has("가금티푸스") + has("CAV"):
                out[(age, n)] = "B"
    return out


def ensure_vaccines(db: Session) -> dict[str, Vaccine]:
    """지금 컨설팅사의 백신 목록에 기본 제품이 없으면 넣는다 (제품 정보는 공통, 메모·단가는 컨설팅사마다)."""
    from .security import cid_eq, current_cid

    have = {v.name: v for v in db.query(Vaccine).filter(cid_eq(Vaccine.consultancy_id))}
    for name, kind, route, comps, note in VACCINES:
        if name in have:
            continue
        v = Vaccine(name=name, kind=kind, route=route, components=[{"disease": d, "strain": s} for d, s in comps], note=note,
                    consultancy_id=current_cid())
        db.add(v)
        db.flush()
        have[name] = v
    return have


def ensure_library(db: Session) -> bool:
    """매뉴얼 백신과 천등산 프로그램 4개 버전을 없으면 넣는다. 새로 넣었으면 True."""
    if os.environ.get("BANSUK_VACCINE_LIBRARY", "1") == "0":
        return False
    from .security import cid_eq, current_cid

    vac = ensure_vaccines(db)
    if db.query(VaccineProgram).filter(VaccineProgram.name == PROGRAM_NAME, cid_eq(VaccineProgram.consultancy_id)).first():
        db.commit()
        return False
    prev = None
    for ver, (ref, birds, rows, log) in enumerate(VERSIONS, start=1):
        p = VaccineProgram(
            name=PROGRAM_NAME, consultancy_id=current_cid(), version=ver, based_on_id=prev.id if prev else None, active=ver == len(VERSIONS), ref_date=ref,
            description=f"{ref:%Y년 %-m월 %-d일} 입추 계군 ({birds:,}수) 기준. {SOURCE}",
            change_log=[{"rule": "manual", "text": text, "reason": reason} for reason, text in log],
        )
        db.add(p)
        db.flush()
        rows_all = rows + _rows_common_tail()
        groups = _mix_groups(rows_all)
        for i, (age, vname, route, note) in enumerate(rows_all):
            db.add(ProgramItem(program_id=p.id, age_days=age, vaccine_id=vac[vname].id, route=route, note=note, sort_order=i,
                               mix_group=groups.get((age, vname))))
        db.flush()
        from .services.programs import record

        record(db, p, "import", None, f"{SOURCE} · " + " / ".join(text for _, text in log), source=prev, force=True)
        prev = p
    db.commit()
    return True


def apply_demo(db: Session, today: dt.date | None = None) -> str:
    """데모농장의 컨설팅사 범위에서 _apply_demo를 돌린다."""
    from .models import Farm
    from .security import consultancy_scope
    from .seed import DEMO_FARM

    farm = db.query(Farm).filter(Farm.name == DEMO_FARM).first()
    if not farm:
        return "데모농장이 없어 건너뜀"
    with consultancy_scope(farm.consultancy_id):
        return _apply_demo(db, farm, today)


def _apply_demo(db: Session, farm, today: dt.date | None = None) -> str:
    """개발 서버 체험용: 데모농장 육성 계군에 최신 천등산 프로그램을 적용하고, 지난 항목은 접종 기록으로 채운다.
    입추 모체이행항체(MS ELISA) 결과와 평사 육성 특성, 국내 ILT 상황 신호도 하나씩 넣는다. 이미 했으면 건너뛴다."""
    from .models import (
        FarmVaccineProfile,
        Flock,
        FlockLocation,
        FlockProgram,
        LabSubmission,
        SeroResult,
        User,
        Vaccination,
        VaccineOffer,
        VaccineSignal,
        VaccineSupplier,
    )
    from .services.vaccines import assign, local_today, planned_date

    from .security import cid_eq, current_cid, staff_filter

    today = today or local_today()
    ensure_library(db)
    vet = (db.query(User).filter(staff_filter(), User.role == "bansuk_vet").first()
           or db.query(User).filter(staff_filter(), User.role == "admin").first())
    if not farm or not vet:
        return "데모농장이 없어 건너뜀"
    flock = db.query(Flock).filter(Flock.farm_id == farm.id, Flock.status == "rearing").order_by(Flock.placed_on.desc()).first()
    if not flock:
        return "육성 계군이 없어 건너뜀"
    prog = (db.query(VaccineProgram).filter(VaccineProgram.name == PROGRAM_NAME, cid_eq(VaccineProgram.consultancy_id))
            .order_by(VaccineProgram.version.desc()).first())
    msgs = []
    if not db.query(FlockProgram).filter(FlockProgram.flock_id == flock.id).first():
        assign(db, flock, prog, flock.placed_on, "천등산 매뉴얼 최신 버전 적용 (데모)", vet.id)
        loc = db.query(FlockLocation).filter(FlockLocation.flock_id == flock.id).order_by(FlockLocation.from_date).first()
        for it in db.query(ProgramItem).filter(ProgramItem.program_id == prog.id):
            day = planned_date(flock, it.age_days)
            if day >= today - dt.timedelta(days=1):
                continue
            db.add(Vaccination(flock_id=flock.id, house_id=loc.house_id if loc else None, date=day, vaccine_id=it.vaccine_id,
                               program_item_id=it.id, birds=flock.placed_count, lot=f"L{day:%y%m}{it.age_days:03d}",
                               performed_by=vet.id, created_by=vet.id))
        msgs.append("육성 계군에 프로그램 적용")
    if not db.query(LabSubmission).filter(LabSubmission.flock_id == flock.id, LabSubmission.kind == "serology").first():
        sub = LabSubmission(farm_id=farm.id, flock_id=flock.id, kind="serology", status="issued", sampled_on=flock.placed_on,
                            issued_on=flock.placed_on + dt.timedelta(days=3), age_days=1, method="ELISA", target="MG·MS 모체이행항체",
                            disease="mg_ms", report_no="DEMO-SERO-MS01", created_by=vet.id,
                            opinion="입추 초생추 MS 항체역가 확인 (데모)")
        db.add(sub)
        db.flush()
        db.add_all([
            SeroResult(submission_id=sub.id, antigen="ms_elisa", group_label="부화장 A", counts=[8, 0, 0, 1, 1, 1, 4, 1], n=16, mean=3.1, sort_order=0),
            SeroResult(submission_id=sub.id, antigen="mg_elisa", group_label="부화장 A", counts=[16], n=16, mean=0.0, sort_order=1),
        ])
        msgs.append("입추 MS 항체 결과")
    prof = db.get(FarmVaccineProfile, farm.id)
    if not prof:
        db.add(FarmVaccineProfile(farm_id=farm.id, flags=["floor_rearing"], note="육성사 평사 (데모)"))
        msgs.append("농장 특성")
    if not db.query(VaccineSignal).filter(cid_eq(VaccineSignal.consultancy_id)).first():
        db.add(VaccineSignal(consultancy_id=current_cid(), scope="national", disease="ilt", kind="outbreak", from_date=today - dt.timedelta(days=20),
                             note="예시: 국내 ILT 조기 발생 보고 (데모용 신호)", created_by=vet.id))
        msgs.append("상황 신호")
    if not db.query(VaccineSupplier).filter(cid_eq(VaccineSupplier.consultancy_id)).first():
        a = VaccineSupplier(consultancy_id=current_cid(), name="예시 동물약품 A", contact="담당자", phone="000-0000-0000", region="충청", note="데모용 예시 판매처")
        b = VaccineSupplier(consultancy_id=current_cid(), name="예시 동물약품 B", region="전국", note="데모용 예시 판매처")
        db.add_all([a, b])
        db.flush()
        names = {v.name: v for v in db.query(Vaccine).filter(cid_eq(Vaccine.consultancy_id))}
        for vname, unit, pa, pb in [("PABEN-Q (Y280)", "1,000수", 98000, 102000), ("네모박 (APV 생독)", "1,000수", 42000, None),
                                    ("Y280 단독 (LPAI 사독)", "1,000수", 55000, 53000), ("ILT 생독", "1,000수", None, 36000)]:
            if vname in names:
                if pa is not None:
                    db.add(VaccineOffer(vaccine_id=names[vname].id, supplier_id=a.id, unit=unit, price=pa, note="예시 단가"))
                if pb is not None:
                    db.add(VaccineOffer(vaccine_id=names[vname].id, supplier_id=b.id, unit=unit, price=pb, note="예시 단가"))
        msgs.append("예시 판매처")
    db.commit()
    return ", ".join(msgs) or "이미 적용됨"


if __name__ == "__main__":
    from .db import Base, SessionLocal, engine

    if engine.dialect.name == "sqlite":
        Base.metadata.create_all(engine)
    with SessionLocal() as s:
        added = ensure_library(s)
        print("천등산 백신 라이브러리:", "추가함" if added else "이미 있음")
        if "--demo" in sys.argv:
            print("데모:", apply_demo(s))
