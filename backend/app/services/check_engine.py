"""백신프로그램 점검 엔진 — 규칙은 데이터, 엔진은 템플릿을 해석한다.

- 규칙 하나 = 템플릿(template) + 파라미터(params) + 수준(level) + 이유(reason) + 출처(source).
- 템플릿은 엔진이 아는 검사 방식이다: 일령 범위, 금지 구간, 기간 안 필수 접종, 최소 간격, 앞뒤 순서, 기초접종,
  경로 제한, 약품 금지 기간, N차 기한, 최대 간격, 그리고 형식 검사 몇 가지(builtin_*).
- 기본 규칙(DEFAULT_RULES)은 서버를 켤 때 없는 것만 DB에 넣고, 이후에는 DB 값(사용자가 고친 값)을 쓴다.
- 사용자는 화면에서 규칙을 켜고 끄고, 기준값·수준·이유를 고치고, 템플릿으로 새 규칙을 만든다. 바꿀 때마다 이력이 남는다.
- 추천 규칙(R1~R17)과 엔진 기준값도 같은 표에 kind=suggest / setting으로 둔다.

메시지 = 엔진이 일정에서 찾은 사실(무엇이, 몇 일령에) + 규칙의 이유(왜).
"""
from __future__ import annotations

import copy
from typing import Any

from sqlalchemy.orm import Session

LIVE_KINDS = ("live", "vector")
KIND_WORD = {"live": ("생독", "live"), "live_any": ("생독", "live"), "inactivated": ("사독", "inactivated"), "other": ("약품", "medicine"), "vector": ("벡터", "vector")}
ROUTE_KO = {"spray": "분무", "drinking": "음수", "eye_drop": "점안", "nasal": "점비", "injection_im": "근육 주사", "injection_sc": "피하 주사",
            "wing_web": "익막 천자", "in_ovo": "난내 접종", "other": "기타"}


def _en() -> bool:
    from ..i18n import current_lang

    return current_lang() == "en"


def _t(ko: str, en: str) -> str:
    return en if _en() else ko


def _dname(d: str | None) -> str:
    from .vaccine_rules import dname

    return dname(d)


# ---------------------------------------------------------------------------
# 대상 고르기 (matcher)
#   {"diseases": ["nd","ib"], "kind": "live"|"live_any"|"inactivated"|"other"|"any", "keywords": ["티아물린"], "min_age": 10, "max_age": 140}
# ---------------------------------------------------------------------------

def match(it: dict, m: dict | None) -> bool:
    if not m:
        return True
    ds = m.get("diseases") or []
    if ds and not (set(ds) & set(it.get("diseases") or [])):
        return False
    k = m.get("kind") or "any"
    kind = it.get("kind")
    if k == "live_any" and kind not in LIVE_KINDS:
        return False
    if k not in ("any", "live_any") and kind != k:
        return False
    kws = [w.lower() for w in (m.get("keywords") or []) if w]
    if kws and not any(w in (it.get("vaccine") or "").lower() for w in kws):
        return False
    a = it["age_days"]
    if m.get("min_age") is not None and a < m["min_age"]:
        return False
    if m.get("max_age") is not None and a > m["max_age"]:
        return False
    return True


def match_label(m: dict | None) -> str:
    if not m:
        return _t("모든 항목", "all items")
    parts = []
    if m.get("diseases"):
        parts.append("·".join(_dname(d) for d in m["diseases"]))
    if m.get("keywords"):
        parts.append("/".join(m["keywords"]))
    k = m.get("kind") or "any"
    if k in KIND_WORD:
        parts.append(KIND_WORD[k][1 if _en() else 0])
    return " ".join(parts) or _t("모든 항목", "all items")


def _route(it: dict) -> str:
    return it.get("route") or it.get("default_route") or ""


def _r(code: str) -> str:
    return code if _en() else ROUTE_KO.get(code, code)


# ---------------------------------------------------------------------------
# 템플릿: (items, params) → [(ages, 무엇 ko, 무엇 en)]
# ---------------------------------------------------------------------------

def t_age_window(items, p):
    out = []
    lo, hi = p.get("min_age"), p.get("max_age")
    for it in items:
        if not match(it, p.get("match")):
            continue
        a, v = it["age_days"], it["vaccine"]
        if lo is not None and a < lo:
            out.append(([a], f"{a}일령 {v}: {lo}일령보다 이릅니다", f"Day {a} {v} is earlier than day {lo}"))
        elif hi is not None and a > hi:
            out.append(([a], f"{a}일령 {v}: {hi}일령보다 늦습니다", f"Day {a} {v} is later than day {hi}"))
    return out


def t_forbidden_window(items, p):
    lo, hi = p.get("min_age", 0), p.get("max_age", 10_000)
    hits = sorted({it["age_days"] for it in items if match(it, p.get("match")) and lo <= it["age_days"] <= hi})
    if not hits:
        return []
    ages = ", ".join(map(str, hits))
    return [(hits, f"{match_label(p.get('match'))}이 {lo}~{hi}일령 사이에 있습니다 ({ages}일령)",
             f"{match_label(p.get('match'))} falls within day {lo}–{hi} (day {ages})")]


def t_required(items, p):
    m = dict(p.get("match") or {})
    lo, hi = p.get("min_age"), p.get("max_age")
    if p.get("only_if_present") and not any(match(it, m) for it in items):
        return []
    if not items:
        return []
    inside = [it["age_days"] for it in items if match(it, m) and (lo is None or it["age_days"] >= lo) and (hi is None or it["age_days"] <= hi)]
    need = p.get("min_count", 1)
    if len(inside) >= need:
        return []
    span_ko = f"{lo}~{hi}일령 안에 " if lo is not None or hi is not None else ""
    span_en = f" within day {lo}–{hi}" if lo is not None or hi is not None else ""
    lab = match_label(m)
    if not inside:
        return [([], f"{span_ko}{lab} 접종이 없습니다", f"No {lab}{span_en}")]
    return [(inside, f"{span_ko}{lab} 접종이 {len(inside)}회입니다 (기준 {need}회 이상)", f"{lab}{span_en}: {len(inside)} doses (at least {need} expected)")]


def t_min_gap(items, p):
    a_m, b_m = p.get("a"), p.get("b") or p.get("a")
    d_min = p.get("min_days", 7)
    same = p.get("b") is None
    out, seen = [], set()
    A = sorted((it for it in items if match(it, a_m)), key=lambda x: x["age_days"])
    B = A if same else sorted((it for it in items if match(it, b_m)), key=lambda x: x["age_days"])
    for x in A:
        for y in B:
            if x is y:
                continue
            gap = abs(x["age_days"] - y["age_days"])
            if 0 < gap < d_min:
                key = tuple(sorted([(x["age_days"], x["vaccine"]), (y["age_days"], y["vaccine"])]))
                if key in seen:
                    continue
                seen.add(key)
                (a1, v1), (a2, v2) = key
                out.append(([a1, a2], f"{a1}일령 {v1}과 {a2}일령 {v2} 간격이 {gap}일입니다 (기준 {d_min}일 이상)",
                            f"Day {a1} {v1} and day {a2} {v2} are {gap} days apart (at least {d_min} expected)"))
    return out


def t_before_first(items, p):
    bs = sorted(it["age_days"] for it in items if match(it, p.get("b")))
    if not bs:
        return []
    fb = bs[0]
    bname = next(it["vaccine"] for it in items if match(it, p.get("b")) and it["age_days"] == fb)
    out = []
    for it in items:
        if match(it, p.get("a")) and it["age_days"] > fb:
            a, v = it["age_days"], it["vaccine"]
            out.append(([a, fb], f"{a}일령 {v}이 {fb}일령 {bname}보다 뒤입니다", f"Day {a} {v} comes after day {fb} {bname}"))
    return out


def t_priming(items, p):
    out = []
    md = p.get("min_days", 21)
    for d in p.get("diseases") or []:
        for it in items:
            if it.get("kind") != "inactivated" or d not in (it.get("diseases") or []) or it["age_days"] < p.get("target_min_age", 10):
                continue
            ok = any(x.get("kind") in LIVE_KINDS and d in (x.get("diseases") or []) and x["age_days"] <= it["age_days"] - md for x in items)
            if not ok:
                a, v = it["age_days"], it["vaccine"]
                out.append(([a], f"{a}일령 {v}: {md}일 이상 앞에 {_dname(d)} 생독 기초접종이 없습니다",
                            f"Day {a} {v}: no {_dname(d)} live priming at least {md} days earlier"))
    return out


def t_route(items, p):
    allowed, forbidden = p.get("allowed") or [], p.get("forbidden") or []
    out = []
    for it in items:
        if not match(it, p.get("match")):
            continue
        r = _route(it)
        if not r:
            continue
        if (allowed and r not in allowed) or (forbidden and r in forbidden):
            a, v = it["age_days"], it["vaccine"]
            out.append(([a], f"{a}일령 {v}: {_r(r)} 접종", f"Day {a} {v}: given by {_r(r)}"))
    return out


def t_drug_window(items, p):
    out = []
    before, after, course = p.get("before_days", 7), p.get("after_days", 21), max(1, p.get("course_days", 1))
    for vac in items:
        if not match(vac, p.get("vaccine")):
            continue
        va = vac["age_days"]
        clash = [d for d in items if d is not vac and match(d, p.get("drug")) and va - before <= d["age_days"] + course - 1 and d["age_days"] <= va + after]
        for d in clash:
            out.append(([va, d["age_days"]], f"{va}일령 {vac['vaccine']} 앞 {before}일~뒤 {after}일 안에 {d['vaccine']}({d['age_days']}일령 시작, {course}일간)이 있습니다",
                        f"{d['vaccine']} (from day {d['age_days']}, {course} days) falls within {before} days before to {after} days after day {va} {vac['vaccine']}"))
    return out


def t_nth_dose(items, p):
    ages = sorted(it["age_days"] for it in items if match(it, p.get("match")))
    n, hi = p.get("n", 2), p.get("max_age")
    if len(ages) >= n and hi is not None and ages[n - 1] > hi:
        a = ages[n - 1]
        lab = match_label(p.get("match"))
        return [([a], f"{lab} {n}차({a}일령)가 {hi}일령보다 늦습니다", f"{lab} dose {n} (day {a}) is later than day {hi}")]
    return []


def t_max_interval(items, p):
    ages = sorted({it["age_days"] for it in items if match(it, p.get("match"))})
    mx = p.get("max_days", 70)
    lab = match_label(p.get("match"))
    return [([a, b], f"{lab} {a}→{b}일령 간격이 {b - a}일입니다 (기준 {mx}일 이하)", f"{lab} day {a}→{b} interval is {b - a} days ({mx} or less expected)")
            for a, b in zip(ages, ages[1:]) if b - a > mx]


def t_duplicate(items, p):
    seen, out = set(), []
    for it in items:
        k = (it["age_days"], it["vaccine_id"])
        if k in seen:
            out.append(([it["age_days"]], f"{it['age_days']}일령 {it['vaccine']}이 두 번 들어 있습니다", f"Day {it['age_days']} {it['vaccine']} appears twice"))
        seen.add(k)
    return out


def t_mix_group(items, p):
    groups: dict[str, set[int]] = {}
    for it in items:
        if it.get("mix_group"):
            groups.setdefault(it["mix_group"], set()).add(it["age_days"])
    return [(sorted(a), f"묶음 {g}의 항목 일령이 서로 다릅니다 ({', '.join(map(str, sorted(a)))}일령)", f"Items in group {g} have different ages (day {', '.join(map(str, sorted(a)))})")
            for g, a in groups.items() if len(a) > 1]


def t_optional_condition(items, p):
    return [([it["age_days"]], f"{it['age_days']}일령 {it['vaccine']}: 조건부 항목에 조건이 없습니다", f"Day {it['age_days']} {it['vaccine']}: conditional item has no condition")
            for it in items if it.get("optional") and not (it.get("condition") or "").strip()]


def t_injections(items, p):
    mx = p.get("max_per_day", 2)
    by_age: dict[int, list[dict]] = {}
    for it in items:
        if _route(it).startswith("injection"):
            by_age.setdefault(it["age_days"], []).append(it)
    out = []
    for a, its in sorted(by_age.items()):
        units = len({it.get("mix_group") or f"_{i}" for i, it in enumerate(its)})
        if units > mx:
            out.append(([a], f"{a}일령 주사가 {units}번입니다 (기준 {mx}번 이하, 묶음은 1번)", f"{units} separate injections on day {a} ({mx} or fewer expected; a group counts once)"))
    return out


# 템플릿 정의: 화면 입력 양식(필드)도 여기서 나온다.
#   필드 종류: match(대상), int(숫자), routes(경로 여러 개), diseases(질병 여러 개), bool
TEMPLATES: dict[str, dict] = {
    "age_window": {"fn": t_age_window, "label": ("일령 범위", "Age range"), "help": ("대상 항목은 이 일령 범위 안에 있어야 합니다", "Matching items must be within this age range"),
                   "fields": [("match", "match", ("대상", "Target")), ("min_age", "int", ("최소 일령", "Min age")), ("max_age", "int", ("최대 일령", "Max age"))]},
    "forbidden_window": {"fn": t_forbidden_window, "label": ("금지 구간", "Forbidden window"), "help": ("대상 항목이 이 일령 구간에 있으면 안 됩니다", "Matching items must not fall in this window"),
                         "fields": [("match", "match", ("대상", "Target")), ("min_age", "int", ("시작 일령", "From day")), ("max_age", "int", ("끝 일령", "To day"))]},
    "required": {"fn": t_required, "label": ("기간 안 필수 접종", "Required in window"), "help": ("이 기간 안에 대상 접종이 정한 횟수 이상 있어야 합니다", "At least this many matching doses within the window"),
                 "fields": [("match", "match", ("대상", "Target")), ("min_age", "int", ("시작 일령", "From day")), ("max_age", "int", ("끝 일령", "To day")),
                            ("min_count", "int", ("최소 횟수", "Min doses")), ("only_if_present", "bool", ("대상이 하나라도 있을 때만 검사", "Only check if any matching item exists"))]},
    "min_gap": {"fn": t_min_gap, "label": ("최소 간격", "Minimum gap"), "help": ("A 접종과 B 접종 사이를 정한 일수 이상 띄워야 합니다 (같은 날 함께 놓는 것은 괜찮음). B를 비우면 A끼리 비교합니다", "Keep doses A and B at least this many days apart (giving them on the same day is fine). Leave B empty to compare A doses with each other"),
                "fields": [("a", "match", ("첫째 접종 (A)", "First dose (A)")), ("b", "match", ("둘째 접종 (B) · 비우면 A끼리", "Second dose (B) · empty = A with itself")), ("min_days", "int", ("최소 간격(일)", "Min gap (days)"))]},
    "before_first": {"fn": t_before_first, "label": ("앞뒤 순서", "Order"), "help": ("먼저 할 접종(A)은 모두 나중에 할 접종(B)의 첫 번째보다 앞 일령에 있어야 합니다. B가 프로그램에 없으면 검사하지 않습니다", "Every earlier dose (A) must come before the first later dose (B). Not checked if the program has no B"),
                     "fields": [("a", "match", ("먼저 할 접종 (A)", "Earlier dose (A)")), ("b", "match", ("나중에 할 접종 (B)", "Later dose (B)"))]},
    "priming": {"fn": t_priming, "label": ("생독 기초접종 후 사독", "Live priming before inactivated"), "help": ("사독 전에 같은 질병 생독이 정한 일수 이상 앞에 있어야 합니다", "A live dose of the same disease must come at least this many days before the inactivated dose"),
                "fields": [("diseases", "diseases", ("질병", "Diseases")), ("min_days", "int", ("최소 일수", "Min days")), ("target_min_age", "int", ("검사할 사독 최소 일령", "Check inactivated from day"))]},
    "route": {"fn": t_route, "label": ("경로 제한", "Route restriction"), "help": ("대상의 접종 경로를 허용 목록으로 제한하거나 금지 목록을 막습니다", "Limit matching items to allowed routes or block forbidden routes"),
              "fields": [("match", "match", ("대상", "Target")), ("allowed", "routes", ("허용 경로 (비우면 제한 없음)", "Allowed routes (empty = any)")), ("forbidden", "routes", ("금지 경로", "Forbidden routes"))]},
    "drug_window": {"fn": t_drug_window, "label": ("약품 금지 기간", "Drug exclusion window"), "help": ("백신 접종 앞뒤 기간에 약품 투여가 겹치면 안 됩니다", "A drug course must not overlap the window around the vaccine"),
                    "fields": [("vaccine", "match", ("백신", "Vaccine")), ("drug", "match", ("약품", "Drug")), ("before_days", "int", ("접종 전 (일)", "Days before")),
                               ("after_days", "int", ("접종 후 (일)", "Days after")), ("course_days", "int", ("투약 기간 (일)", "Course length (days)"))]},
    "nth_dose": {"fn": t_nth_dose, "label": ("N차 접종 기한", "Nth dose deadline"), "help": ("대상의 N번째 접종은 이 일령까지 해야 합니다", "The Nth matching dose must be given by this age"),
                 "fields": [("match", "match", ("대상", "Target")), ("n", "int", ("몇 차", "Dose number")), ("max_age", "int", ("기한 일령", "By day"))]},
    "max_interval": {"fn": t_max_interval, "label": ("최대 간격", "Maximum interval"), "help": ("대상 접종 사이 간격이 정한 일수를 넘으면 안 됩니다", "Intervals between matching doses must not exceed this"),
                     "fields": [("match", "match", ("대상", "Target")), ("max_days", "int", ("최대 간격(일)", "Max interval (days)"))]},
    "builtin_duplicate": {"fn": t_duplicate, "label": ("같은 날 같은 백신 중복", "Duplicate item"), "help": ("형식 검사", "Format check"), "fields": []},
    "builtin_mix_group": {"fn": t_mix_group, "label": ("묶음 일령 불일치", "Group age mismatch"), "help": ("형식 검사", "Format check"), "fields": []},
    "builtin_optional": {"fn": t_optional_condition, "label": ("조건 없는 조건부", "Conditional without condition"), "help": ("형식 검사", "Format check"), "fields": []},
    "builtin_injections": {"fn": t_injections, "label": ("같은 날 주사 횟수", "Injections per day"), "help": ("같은 날 주사 횟수 (묶음은 1번)", "Injections on one day (a group counts once)"),
                           "fields": [("max_per_day", "int", ("하루 최대", "Max per day"))]},
}


def M(diseases=None, kind="any", keywords=None, min_age=None, max_age=None) -> dict:
    d: dict[str, Any] = {"kind": kind}
    if diseases:
        d["diseases"] = list(diseases)
    if keywords:
        d["keywords"] = list(keywords)
    if min_age is not None:
        d["min_age"] = min_age
    if max_age is not None:
        d["max_age"] = max_age
    return d


ANTIBIOTIC_WORDS = ["티아물린", "tiamulin", "타이로신", "tylosin", "틸미코신", "tilmicosin", "독시", "doxy", "엔로", "enro", "항생"]

# (code, template, source, level, (제목 ko, en), (이유 ko, en), params)
DEFAULT_RULES: list[tuple] = [
    ("duplicate", "builtin_duplicate", "general", "error", ("같은 날 같은 백신 중복", "Duplicate item"), ("한 번만 남기세요.", "Keep only one."), {}),
    ("mix_group_age", "builtin_mix_group", "general", "error", ("묶음 일령 불일치", "Group age mismatch"), ("같은 묶음은 같은 날 같이 하는 접종입니다.", "A group is given together on the same day."), {}),
    ("optional_no_condition", "builtin_optional", "general", "info", ("조건 없는 조건부 항목", "Conditional item without condition"), ("언제 접종할지 조건을 적어 두세요.", "Write down when it should be given."), {}),
    ("many_injections", "builtin_injections", "general", "info", ("같은 날 주사 횟수", "Injections per day"),
     ("섞을 수 있는 것은 묶음으로 표시하고, 따로 놓으면 스트레스를 줄일 계획을 세우세요.", "Group what can be mixed, or plan to reduce stress."), {"max_per_day": 2}),
    ("inactivated_route", "route", "general", "error", ("사독은 주사로", "Inactivated vaccines are injected"), ("사독(오일)백신은 근육·피하 주사로 접종합니다.", "Inactivated (oil) vaccines are given by IM or SC injection."),
     {"match": M(kind="inactivated"), "forbidden": ["drinking", "spray", "eye_drop", "nasal"]}),
    ("fp_route", "route", "general", "error", ("계두는 익막천자", "Fowl pox by wing web"), ("계두 백신은 날개막 쌍침 접종입니다.", "Fowl pox vaccine is given by double-needle wing web."),
     {"match": M(["fowl_pox"], "live_any"), "allowed": ["wing_web"]}),
    ("ilt_route", "route", "general", "warn", ("ILT는 점안", "ILT by eye drop"), ("ILT 생독은 점안이 원칙입니다. 음수·분무는 방어가 고르지 않고 역병원성 위험이 있습니다.",
                                                                              "ILT live should be given by eye drop; water or spray gives uneven protection and reversion risk."),
     {"match": M(["ilt"], "live_any"), "forbidden": ["drinking", "spray"]}),
    ("no_marek", "required", "general", "info", ("1일령 마렉", "Day-1 Marek's"), ("부화장 접종 여부를 확인해 메모로 남기세요.", "Check whether the hatchery vaccinated and note it."),
     {"match": M(["marek"]), "min_age": 0, "max_age": 1, "min_count": 1}),
    ("ae_early", "age_window", "manual", "error", ("AE는 10주령 이후", "AE after week 10"), ("AE 모체이행항체는 10주령 이후 사라지므로 그 전 접종은 위험합니다 (매뉴얼).",
                                                                                     "Maternal AE antibody lasts until week 10, so earlier vaccination is risky (manual)."),
     {"match": M(["ae"], "live_any"), "min_age": 70}),
    ("ae_late", "age_window", "general", "warn", ("AE는 산란 4주 전까지", "AE 4 weeks before lay"), ("산란 중 접종·전파는 산란 저하를 부르므로 산란 개시(약 18주령) 4주 전까지 끝냅니다.",
                                                                                          "Vaccination or spread during lay causes egg drop; finish 4 weeks before lay (about week 18)."),
     {"match": M(["ae"], "live_any"), "max_age": 98}),
    ("priming", "priming", "general", "warn", ("생독 기초접종 후 사독", "Live priming before inactivated"), ("생독으로 기초면역을 만든 뒤 사독을 놓아야 부스팅됩니다.",
                                                                                                  "Prime with live vaccine before the inactivated dose to get a boost."),
     {"diseases": ["nd", "ib"], "min_days": 21, "target_min_age": 10}),
    ("oil_near_lay", "forbidden_window", "general", "warn", ("산란 직전 사독", "Oil vaccine just before lay"), ("마지막 오일백신은 산란 개시 2~4주 전(16~17주령)까지 끝내야 스트레스·산란 지연이 없습니다.",
                                                                                                  "Finish the last oil vaccine 2–4 weeks before lay (week 16–17) to avoid stress and delayed lay."),
     {"match": M(kind="inactivated"), "min_age": 113, "max_age": 154}),
    ("apv_after_oil", "before_first", "manual", "warn", ("APV 생독은 오일백신 전", "APV live before oil vaccines"), ("APV 생독은 오일(사독)백신 전에 접종합니다 (매뉴얼).", "Give APV live before oil vaccines (manual)."),
     {"a": M(["apv"], "live_any", max_age=69), "b": M(kind="inactivated", min_age=10)}),
    ("apv_ib_gap", "min_gap", "general", "info", ("APV↔IB·ND 생독 간격", "APV vs IB/ND live gap"), ("서로 간섭하므로 7일 이상 띄우거나 같은 날 놓습니다.", "They interfere; keep ≥7 days apart or give on the same day."),
     {"a": M(["apv"], "live_any"), "b": M(["ib", "nd"], "live_any"), "min_days": 7}),
    ("ilt_interference", "min_gap", "general", "info", ("ILT↔호흡기 생독 간격", "ILT vs respiratory live gap"), ("상호간섭을 고려해 간격을 확인하세요.", "Check spacing for interference."),
     {"a": M(["ilt"], "live_any"), "b": M(["nd", "ib", "apv"], "live_any"), "min_days": 7}),
    ("sg_after_lay", "nth_dose", "manual", "warn", ("가금티푸스 2차는 산란 전", "Fowl typhoid 2nd dose before lay"), ("가금티푸스 2차는 산란 개시 전에 접종합니다 (매뉴얼).", "Give the 2nd fowl typhoid dose before lay (manual)."),
     {"match": M(["fowl_typhoid"], "live_any"), "n": 2, "max_age": 120}),
    ("eds_required", "required", "manual", "warn", ("산란 전 EDS", "EDS before lay"), ("EDS는 산란 전 12~18주령 혼합사독으로 접종합니다. 생략하면 유행 시 피해가 큽니다 (매뉴얼).",
                                                                                   "Give EDS in a combined oil vaccine at week 12–18. Skipping it risks heavy losses (manual)."),
     {"match": M(["eds"], "inactivated"), "min_age": 84, "max_age": 126, "min_count": 1}),
    ("ibd_gap", "min_gap", "general", "warn", ("IBD 생독 간격", "IBD live interval"), ("앞 접종 항체가 다음 접종을 막으므로 7일 이상 띄웁니다.", "Antibody from the previous dose blocks the next; keep ≥7 days apart."),
     {"a": M(["ibd"], "live_any", max_age=140), "min_days": 7}),
    ("nd_gap", "min_gap", "general", "warn", ("ND 생독 간격", "ND live interval"), ("앞 접종 항체가 다음 접종을 막으므로 7일 이상 띄웁니다.", "Antibody from the previous dose blocks the next; keep ≥7 days apart."),
     {"a": M(["nd"], "live_any", max_age=140), "min_days": 7}),
    ("ib_gap", "min_gap", "general", "warn", ("IB 생독 간격", "IB live interval"), ("앞 접종 항체가 다음 접종을 막으므로 7일 이상 띄웁니다.", "Antibody from the previous dose blocks the next; keep ≥7 days apart."),
     {"a": M(["ib"], "live_any", max_age=140), "min_days": 7}),
    ("ibd_too_early", "age_window", "general", "info", ("IBD 생독 너무 이른 접종", "IBD live too early"), ("모체이행항체에 중화되기 쉬우니 입추 모체항체를 보고 정하세요 (보통 14~21일령).",
                                                                                               "Maternal antibody may neutralise it; decide from placement MDA (usually day 14–21)."),
     {"match": M(["ibd"], "live_any"), "min_age": 10}),
    ("lay_ib_gap", "max_interval", "general", "info", ("산란기 IB 접종 간격", "Laying-period IB interval"), ("산란기 IB는 6~8주 간격 부스터를 권장합니다 (매뉴얼: 1.5~2개월).",
                                                                                               "Boost IB every 6–8 weeks in lay (manual: every 1.5–2 months)."),
     {"match": M(["ib"], "live_any", min_age=121), "max_days": 70}),
    ("mg_antibiotic", "drug_window", "general", "warn", ("MG 생균 앞뒤 항생제", "Antibiotics around MG live"), ("항마이코플라즈마제는 생균을 죽이므로 접종 7일 전~3주 뒤에는 투약하지 않습니다.",
                                                                                                 "Anti-mycoplasma drugs kill the live vaccine; avoid from 7 days before to 3 weeks after."),
     {"vaccine": M(["mg_ms"], "live_any"), "drug": M(kind="other", keywords=ANTIBIOTIC_WORDS), "before_days": 7, "after_days": 21, "course_days": 5}),
    ("lpai_count", "required", "manual", "info", ("LPAI(Y280) 3회", "LPAI (Y280) three doses"), ("Y280 피해가 확인된 농장은 3회를 권장합니다 (매뉴얼).", "Three doses are recommended where Y280 losses were seen (manual)."),
     {"match": M(["lpai"], "inactivated"), "min_count": 3, "only_if_present": True}),
    ("timing_marek", "age_window", "general", "info", ("마렉 접종 시기", "Marek's timing"), ("마렉은 부화장 1일령(또는 난내)에 접종합니다.", "Marek's is given at the hatchery on day 1 (or in ovo)."),
     {"match": M(["marek"]), "max_age": 1}),
    ("timing_coccidiosis", "age_window", "general", "info", ("콕시듐 접종 시기", "Coccidiosis timing"), ("콕시듐 생충란 백신은 보통 1~10일령에 접종합니다.", "Live coccidiosis vaccines are usually given on day 1–10."),
     {"match": M(["coccidiosis"], "live_any"), "max_age": 14}),
]

# 추천 규칙 (vaccine_rules.suggest): 켜기·끄기와 주요 일령
SUGGEST_RULES: list[tuple] = [
    ("R1", ("IBD 유행 → 조기 GN 오일·34일령 추가·강한 주", "IBD outbreak → early GN oil, day-34 booster, hotter strain"), {"oil_age": 3, "extra_age": 34}),
    ("R2", ("IBD·ND 비유행 → 조기 오일 빼기", "No IBD/ND → drop early oil"), {}),
    ("R3", ("ND 유행 → 조기 ND 사독", "ND outbreak → early ND inactivated"), {"oil_age": 3}),
    ("R4", ("IBD 모체항체 높음/낮음 → 2차 늦춤·주 선택", "IBD MDA high/low → delay 2nd dose, strain choice"), {"delay_days": 4}),
    ("R5", ("평사 육성 → 콕시듐", "Floor rearing → coccidiosis"), {"age": 7}),
    ("R6", ("IB 유행 → 추가접종·분무", "IB outbreak → extra dose, spray"), {"age": 32}),
    ("R7", ("ILT 유행 → 앞당김 / 없으면 35일령", "ILT outbreak → earlier / otherwise day 35"), {"to_age": 26, "normal_age": 35}),
    ("R8", ("계두 유행 → 3차", "Fowl pox outbreak → 3rd dose"), {}),
    ("R9", ("계두 발두 확인 메모", "Fowl pox take-check note"), {}),
    ("R10", ("MG 야외감염 → ILT 희석액에 MG 생균", "MG field infection → MG live in ILT diluent"), {}),
    ("R11", ("MG/MS 모체항체 → 티아물린 2회", "MG/MS MDA → tiamulin twice"), {"age1": 5, "age2": 15}),
    ("R12", ("CIAV → 가금티푸스에 CAV 혼합", "CIAV → CAV with fowl typhoid"), {}),
    ("R13", ("APV 위험 → APV 혼합사독·생독 앞당김·분무", "APV risk → APV combo, earlier live, spray"), {"live_age": 28}),
    ("R14", ("APV 미접종 → 90일령 (80일령 항체 확인)", "No APV → day 90 (after day-80 titres)"), {"age": 90}),
    ("R15", ("LPAI Y280 피해 → 추가 접종 (총 3회)", "LPAI Y280 losses → extra dose (3 total)"), {"age": 28}),
    ("R16", ("가금티푸스 접종 7일 뒤 폐사 관찰 메모", "Fowl typhoid: watch mortality after 7 days"), {}),
    ("R17", ("가금티푸스 우려 → 추가 접종", "Fowl typhoid concern → extra dose"), {"after_days": 90}),
]

ENGINE_SETTINGS: dict[str, tuple] = {
    "lookback_days": (90, ("유행 판단 기간 (일)", "Outbreak lookback (days)")),
    "all_farms_min": (3, ("전체 농장 유행 기준 (건)", "Cases across all farms to count as trending")),
    "mg_ms_maternal_mean": (1.0, ("MG/MS 모체항체 확인 기준 (평균 역가군)", "MG/MS MDA threshold (mean titre group)")),
    "ibd_maternal_high": (10.0, ("IBD 모체항체 높음 기준", "IBD MDA high threshold")),
    "ibd_maternal_low": (5.0, ("IBD 모체항체 낮음 기준", "IBD MDA low threshold")),
    "mg_field_mean": (3.0, ("MG 야외감염 의심 기준 (평균 역가군)", "MG field infection threshold")),
    "apv_low_mean": (3.0, ("80일령 APV 항체 낮음 기준", "Day-80 APV low threshold")),
}


# ---------------------------------------------------------------------------
# DB 규칙 읽기 · 기본값 넣기
# ---------------------------------------------------------------------------

def default_rule_dicts() -> list[dict]:
    out = []
    for i, (code, tpl, src, lvl, title, reason, params) in enumerate(DEFAULT_RULES):
        out.append({"id": None, "code": code, "kind": "check", "template": tpl, "source": src, "level": lvl, "enabled": True,
                    "title": title[0], "title_en": title[1], "reason": reason[0], "reason_en": reason[1], "params": copy.deepcopy(params), "sort_order": i})
    return out


def ensure_rules(db: Session) -> int:
    """지금 컨설팅사에 없는 기본 규칙·추천 규칙·엔진 설정을 넣는다 (이미 있는 것은 고친 값을 그대로 둔다)."""
    from ..models import CheckRule
    from ..security import NO_CID, cid_eq, current_cid

    cid = current_cid()
    if cid == NO_CID:
        return 0
    have = {c for (c,) in db.query(CheckRule.code).filter(cid_eq(CheckRule.consultancy_id))}
    n = 0
    for d in default_rule_dicts():
        if d["code"] not in have:
            db.add(CheckRule(**{k: v for k, v in d.items() if k != "id"}, builtin=True, consultancy_id=cid))
            n += 1
    for i, (code, title, params) in enumerate(SUGGEST_RULES):
        if code not in have:
            db.add(CheckRule(code=code, consultancy_id=cid, kind="suggest", template="suggest", source="manual", level="info", enabled=True,
                             title=title[0], title_en=title[1], params=params, builtin=True, sort_order=100 + i))
            n += 1
    if "engine" not in have:
        db.add(CheckRule(code="engine", consultancy_id=cid, kind="setting", template="setting", source="general", level="info", enabled=True,
                         title="엔진 기준값", title_en="Engine thresholds", params={k: v[0] for k, v in ENGINE_SETTINGS.items()}, builtin=True, sort_order=200))
        n += 1
    if n:
        db.commit()
    return n


def load_checks(db: Session | None) -> list[dict]:
    if db is None:
        return default_rule_dicts()
    from ..models import CheckRule

    from ..security import cid_eq

    rows = db.query(CheckRule).filter(CheckRule.kind == "check", cid_eq(CheckRule.consultancy_id)).order_by(CheckRule.sort_order, CheckRule.id).all()
    if not rows:
        return default_rule_dicts()
    return [rule_dict(r) for r in rows]


def rule_dict(r) -> dict:
    return {"id": r.id, "code": r.code, "kind": r.kind, "template": r.template, "source": r.source, "level": r.level, "enabled": r.enabled,
            "title": r.title, "title_en": r.title_en, "reason": r.reason, "reason_en": r.reason_en, "params": r.params or {}, "sort_order": r.sort_order}


def suggest_config(db: Session | None) -> dict:
    """{'R7': {'enabled': True, 'to_age': 26, ...}, ..., 'engine': {...}}"""
    cfg = {code: {"enabled": True, **params} for code, _, params in SUGGEST_RULES}
    cfg["engine"] = {k: v[0] for k, v in ENGINE_SETTINGS.items()}
    if db is not None:
        from ..models import CheckRule

        from ..security import cid_eq

        for r in db.query(CheckRule).filter(CheckRule.kind.in_(["suggest", "setting"]), cid_eq(CheckRule.consultancy_id)):
            if r.code == "engine":
                cfg["engine"].update(r.params or {})
            else:
                cfg[r.code] = {**cfg.get(r.code, {}), **(r.params or {}), "enabled": r.enabled}
    return cfg


# ---------------------------------------------------------------------------
# 실행
# ---------------------------------------------------------------------------

def run_rule(rule: dict, items: list[dict]) -> list[dict]:
    tpl = TEMPLATES.get(rule["template"])
    if not tpl:
        return []
    try:
        hits = tpl["fn"](items, rule.get("params") or {})
    except Exception:  # 잘못 저장된 파라미터가 엔진 전체를 멈추지 않게
        return []
    en = _en()
    reason = (rule.get("reason_en") or rule.get("reason")) if en else rule.get("reason")
    title = (rule.get("title_en") or rule.get("title")) if en else rule.get("title")
    out = []
    for ages, ko, eng in hits:
        what = eng if en else ko
        out.append({"code": rule["code"], "level": rule["level"], "text": f"{what}. {reason}" if reason else what, "ages": sorted(set(ages)),
                    "rule_id": rule.get("id"), "rule": title, "source": rule.get("source")})
    return out


def validate(items: list[dict], db: Session | None = None, rules: list[dict] | None = None) -> list[dict]:
    rules = rules if rules is not None else load_checks(db)
    out: list[dict] = []
    for r in rules:
        if r.get("enabled", True):
            out.extend(run_rule(r, items))
    rank = {"error": 0, "warn": 1, "info": 2}
    out.sort(key=lambda x: (rank.get(x["level"], 3), x["ages"][0] if x["ages"] else -1))
    return out


def templates_for_ui() -> list[dict]:
    en = _en()
    return [{"key": k, "label": v["label"][1 if en else 0], "help": v["help"][1 if en else 0],
             "fields": [{"key": f, "type": typ, "label": lab[1 if en else 0]} for f, typ, lab in v["fields"]]}
            for k, v in TEMPLATES.items()]


def settings_for_ui() -> list[dict]:
    en = _en()
    return [{"key": k, "default": v[0], "label": v[1][1 if en else 0]} for k, v in ENGINE_SETTINGS.items()]
