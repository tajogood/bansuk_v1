"""아침 조언: 규칙(AdviceRule)을 오늘 재료(advice_signals)에 대어 농장에 할 말을 고르고, 답과 결과까지 남긴다.

- 규칙은 DB 값만 쓴다. 기본 규칙은 app/advice_rules.py 에서 처음 한 번 넣고, 그 뒤로는 컨설팅사가 고친 값이 그대로 남는다.
- 같은 계사에서 같은 이야기는 한 번만: 여러 신호를 묶은 규칙이 맞으면 그 신호 하나만 보는 규칙은 접는다.
- 날씨가 며칠 이어지는 위험은 기상 위험 엔진(weather_engine)의 규칙을 그대로 가져와 한 장으로 붙인다.
- 하루·규칙마다 한 장으로 저장한다. 일보가 고쳐지면 다시 계산하고, 농장이 답한 장은 그대로 둔다.
- 며칠 뒤 그 계사의 수치가 평소로 돌아왔는지 잰다 (check). 규칙이 맞았는지는 농장의 답과 이 결과로 본다.
"""
from __future__ import annotations

import datetime as dt
import logging
from collections import defaultdict

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..advice_rules import DEFAULT_RULES
from ..models import AdviceNote, AdviceRule, DailyRecord, Farm
from ..security import consultancy_scope
from .advice_signals import FAMILY, LEVELS, METRICS, STATE, Signals, diary

log = logging.getLogger("bansuk.advice")
OPS = {">=": lambda a, b: a >= b, "<=": lambda a, b: a <= b, ">": lambda a, b: a > b, "<": lambda a, b: a < b, "==": lambda a, b: abs(a - b) < 1e-9}
IGNORED_DAYS = 3  # 이만큼 내리 붙어 있었는데 답이 없으면 잠시 뗀다
RANK = {"danger": 0, "warn": 1, "info": 2}
D = dt.timedelta
MONEY_KINDS = {"cull", "prices"}  # 농장주에게만 보낸다
DIARY_KINDS = {"mort", "water", "feed", "lay", "quality"}  # 며칠 뒤 수치로 결과를 잴 수 있는 종류
WX_FAMILY = {"heat": "wx_heat", "humid_heat": "wx_heat", "cold": "wx_cold", "rainy": "wx_rain", "winter_damp": "damp"}


# ---------- 규칙 ----------

def ensure_rules(db: Session, cid: int | None) -> None:
    """이 컨설팅사에 빠진 기본 규칙을 넣는다 (있는 것은 사람이 고친 값을 그대로 둔다)."""
    have = {x for (x,) in db.query(AdviceRule.code).filter(AdviceRule.consultancy_id == cid if cid is not None else AdviceRule.consultancy_id.is_(None))}
    new = [(i, r) for i, r in enumerate(DEFAULT_RULES) if r["code"] not in have]
    if not new:
        return
    try:
        with db.begin_nested():
            for i, r in new:
                db.add(AdviceRule(consultancy_id=cid, builtin=True, sort_order=(i + 1) * 10, **r))
    except IntegrityError:  # 같은 때 다른 요청이 먼저 넣었다
        log.info("기본 조언 규칙은 이미 들어 있습니다")


def rules_of(db: Session, cid: int | None, only_enabled: bool = True) -> list[AdviceRule]:
    ensure_rules(db, cid)
    q = db.query(AdviceRule).filter(AdviceRule.consultancy_id == cid if cid is not None else AdviceRule.consultancy_id.is_(None))
    if only_enabled:
        q = q.filter(AdviceRule.enabled.is_(True))
    return q.order_by(AdviceRule.sort_order, AdviceRule.id).all()


def limit_of(db: Session, cid: int | None, metric: str) -> float | None:
    """켜 둔 규칙이 이 수치에 쓰는 경계값 (다른 화면도 같은 값을 쓰게). 규칙이 없거나 꺼 두었으면 None."""
    return next((c["v"] for r in rules_of(db, cid) for c in r.conditions if c["m"] == metric), None)


def lines(text: str) -> list[str]:
    return [x.strip() for x in (text or "").splitlines() if x.strip()]


def actions(db: Session, cid: int | None) -> dict[str, str]:
    """이상 종류 → 먼저 할 일 한 줄 (전체 농장 현황의 '다음 조치'). 그 신호 하나만 보는 규칙의 첫 줄을 쓴다."""
    out: dict[str, str] = {}
    for r in sorted(rules_of(db, cid), key=lambda r: len(r.conditions)):
        todo = lines(r.todo)
        if todo and r.group != "entry":
            out.setdefault(r.kind, todo[0])
    for a, b in (("feed_intake", "feed"),):
        if b in out:
            out.setdefault(a, out[b])
    return out


def match(r: AdviceRule, v: dict) -> bool:
    return bool(r.conditions) and all(v.get(c["m"]) is not None and OPS[c["op"]](v[c["m"]], float(c["v"])) for c in r.conditions)


def _families(r: AdviceRule) -> set[str]:
    """이 규칙이 이상으로 짚는 계열 ('평소와 같음' 조건은 뺀다)."""
    return {FAMILY[c["m"]] for c in r.conditions if c["m"] in FAMILY and not (c["m"] in LEVELS and c["op"] in ("==", "<=", "<"))}


def _facts(r: AdviceRule, txt: dict) -> list[str]:
    """근거: 이상으로 짚은 값의 글을 먼저, 평소와 같은 것은 한 줄로 묶어 뒤에."""
    out, calm, told = [], [], set()
    for c in r.conditions:
        m = c["m"]
        if m in LEVELS and c["op"] == "==" and float(c["v"]) == 0:
            calm.append({"lay": "산란율", "water": "음수", "feed": "사료", "mort": "폐사"}[LEVELS[m]])
        elif txt.get(m) and m not in ("age_days", "age_weeks") and FAMILY.get(m, m) not in told:  # 같은 계열은 한 줄만
            told.add(FAMILY.get(m, m))
            out.append(txt[m])
    if calm:
        out.append(f"{'·'.join(calm)}{'는' if (ord(calm[-1][-1]) - 0xAC00) % 28 == 0 else '은'} 평소와 같음")
    return out


def _level(r: AdviceRule, v: dict) -> str:
    """평소 범위를 아주 크게 벗어난 날(정도 2)은 규칙의 수준을 위험으로 올린다."""
    return "danger" if any(c["m"] in LEVELS and c["op"] in (">=", ">") and v.get(c["m"]) == 2 for c in r.conditions) else r.level


def _track(r: AdviceRule, base: dict) -> dict | None:
    for c in r.conditions:
        f = FAMILY.get(c["m"])
        if f in base and not (c["m"] in LEVELS and c["op"] == "=="):
            return {"m": f, "value": round(base[f][0], 2), "base": round(base[f][1], 2)}
    return None


# ---------- 오늘 할 말 고르기 ----------

def _house_hits(rules: list[AdviceRule], it: dict, v: dict, txt: dict, base: dict, month: int, run=None) -> list[dict]:
    """한 계사에 맞는 규칙들. 여러 신호를 함께 보는 규칙이 맞으면 그 일부만 보는 규칙은 접는다."""
    kind = it["house"].kind
    hits = []
    for r in rules:
        if (r.months and month not in r.months) or r.house_kind not in ("all", kind) or not match(r, v) or (r.min_days > 1 and run and not run(r)):
            continue
        hits.append({"rule": r, "fam": _families(r), "level": _level(r, v)})
    keep = []
    for h in hits:
        r = h["rule"]
        covered = any(o is not h and h["fam"] and h["fam"] <= o["fam"] and RANK[o["level"]] <= RANK[h["level"]]
                      and ((len(o["fam"]), len(o["rule"].conditions)) > (len(h["fam"]), len(r.conditions))
                           or ((len(o["fam"]), len(o["rule"].conditions)) == (len(h["fam"]), len(r.conditions)) and o["rule"].sort_order < r.sort_order))
                      for o in hits if o["rule"].group == r.group)
        if not covered:
            keep.append(h)
    return [{"rule": h["rule"], "level": h["level"], "fam": h["fam"],
             "house": {"id": it["house"].id, "flock_id": it["flock"].id, "name": it["house"].name, "level": h["level"], "facts": _facts(h["rule"], txt), "track": _track(h["rule"], base)}} for h in keep]


def evaluate(db: Session, farm: Farm, today: dt.date, sig: Signals | None = None) -> tuple[list[dict], Signals]:
    """오늘 맞는 규칙들: [{rule|wx, level, kind, group, title, why, todo, houses, source…}] 급한 순."""
    sig = sig or Signals(db, farm, today)
    rules = [r for r in rules_of(db, farm.consultancy_id) if r.group != "entry"]
    metrics = lambda r: {c["m"] for c in r.conditions}  # noqa: E731
    fv, ft, hv, ht = sig.state()
    wv, wt = sig.weather(today, sig.as_of)
    farm_rules = [r for r in rules if metrics(r) and all(m in fv or m.startswith("wx_") or METRICS[m][2] == "방역" or m in ("case_wait", "price_missing", "egg_short") for m in metrics(r))]
    ids = {r.id for r in farm_rules}
    house_rules = [r for r in rules if r.id not in ids]
    by_rule: dict[int, dict] = {}

    def add(h: dict):
        x = by_rule.setdefault(h["rule"].id, {"rule": h["rule"], "level": h["level"], "fam": h["fam"], "houses": []})
        if RANK[h["level"]] < RANK[x["level"]]:
            x["level"] = h["level"]
        x["houses"].append(h["house"])

    stale = sig.as_of is None or (today - sig.as_of).days > 7  # 기록이 오래 끊긴 농장: 지난 수치로 조언하지 않는다
    for it in sig.items:
        hid = it["house"].id
        v, txt, base = {}, {}, {}
        if not stale and not hv[hid].get("stopped") and (x := sig.house(it, sig.as_of)):
            v, txt, base = x
        v = {**wv, **v, **hv[hid]}
        txt = {**wt, **txt, **ht[hid]}

        def run(r, it=it):
            for i in range(1, r.min_days):
                y = sig.house(it, sig.as_of - D(days=i))
                if not y or not match(r, {**sig.weather(today - D(days=i), sig.as_of - D(days=i))[0], **y[0], **{k: v.get(k) for k in metrics(r) & STATE}}):
                    return False
            return True
        for h in _house_hits(house_rules, it, v, txt, base, today.month, run):
            add(h)
    v, txt = {**wv, **fv}, {**wt, **ft}
    for r in farm_rules:
        if (r.months and today.month not in r.months) or not match(r, v):
            continue
        fam = _families(r)
        if any(fam and fam <= x["fam"] and RANK[x["level"]] <= RANK[r.level] for x in by_rule.values() if not x["houses"][0]["id"]):
            continue
        add({"rule": r, "level": r.level, "fam": fam, "house": {"id": None, "name": None, "level": r.level, "facts": _facts(r, txt), "track": None}})
    out = []
    for x in by_rule.values():
        r = x["rule"]
        out.append({"code": r.code, "rule_id": r.id, "group": r.group, "kind": r.kind, "level": x["level"], "rank": r.sort_order, "title": r.title, "why": r.why,
                    "todo": lines(r.todo), "houses": x["houses"], "source": r.source, "source_url": r.source_url, "quiet": r.quiet_days, "check": r.check_days, "fam": x["fam"]})
    out += _weather_notes(db, farm, today, {f for x in out for f in x["fam"]})
    out.sort(key=lambda x: (RANK[x["level"]], x["rank"]))
    return out, sig


def _weather_notes(db: Session, farm: Farm, today: dt.date, taken: set[str]) -> list[dict]:
    """기상 위험 엔진이 찾은 '지금 이어지는·곧 올' 구간을 같은 모양의 한 장으로. 조언 규칙이 이미 같은 이야기를 하면 뺀다."""
    from .weather_engine import alerts, outlook

    out = []
    try:
        o = outlook(db, farm, today)
    except Exception:  # noqa: BLE001 — 날씨 문제로 조언 전체가 깨지면 안 된다
        log.exception("날씨 주의를 읽지 못했습니다")
        return out
    facts = {a["title"]: a["detail"] for a in alerts(db, farm, today, o)}
    seen = set(taken)
    for w in o["warnings"]:
        r = w["rule"]
        fam = WX_FAMILY.get(r["code"], r["code"])
        if w["phase"] == "after" or fam in seen:
            continue
        seen.add(fam)
        ev = w["evidence"]
        fact = [facts.get(f"날씨: {r['title']}", "")] + ([f"다른 농장에서 확인된 사례 {ev['confirmed']}건"] if ev.get("confirmed") else [])
        out.append({"code": f"wx_{r['code']}"[:50], "rule_id": None, "group": "advice", "kind": "weather", "level": w["level"], "rank": 300, "title": f"{r['title'].split(' (')[0]}에 대비하세요"[:120], "why": r["reason"],
                    "todo": r["guidance"], "houses": [{"id": None, "name": None, "level": w["level"], "facts": [f for f in fact if f], "track": None}],
                    "source": "기상 위험 엔진 · " + ("현장 경험" if r["source"] == "experience" else "일반 사양 기준"), "source_url": "", "quiet": 4, "check": 0, "fam": {fam}})
    return out


# ---------- 저장 ----------

def refresh(db: Session, farm: Farm, today: dt.date) -> tuple[list[AdviceNote], dt.date | None]:
    """오늘 조언을 다시 계산해 저장한 목록과 맞춘다. 몇 번 불러도 결과가 같다. 두 번째는 근거가 된 일보 날짜."""
    with consultancy_scope(farm.consultancy_id):
        fired, sig = evaluate(db, farm, today)
    for _ in range(2):
        try:
            with db.begin_nested():
                out = _store(db, farm, today, fired, sig.as_of)
            return out, sig.as_of
        except IntegrityError:  # 같은 때 다른 화면이 먼저 저장했다: 그 위에 다시 맞춘다
            continue
    return db.query(AdviceNote).filter(AdviceNote.farm_id == farm.id, AdviceNote.day == today, AdviceNote.active.is_(True)).all(), sig.as_of


def _store(db: Session, farm: Farm, today: dt.date, fired: list[dict], as_of: dt.date | None) -> list[AdviceNote]:
    notes = {n.code: n for n in db.query(AdviceNote).filter(AdviceNote.farm_id == farm.id, AdviceNote.day == today)}
    codes = [x["code"] for x in fired]
    past: dict[str, list[AdviceNote]] = defaultdict(list)
    for n in (db.query(AdviceNote).filter(AdviceNote.farm_id == farm.id, AdviceNote.code.in_(codes or [""]), AdviceNote.day < today, AdviceNote.day >= today - D(days=60))
              .order_by(AdviceNote.day.desc())):
        past[n.code].append(n)
    live = set()
    for x in fired:
        n = notes.get(x["code"])
        if n and n.answer:
            # 답한 뒤 더 나빠졌거나 다른 동에서도 나오면 다시 붙인다
            if not _worse(n, x["houses"]):
                live.add(n.code)
                continue
            n.answer = n.answered_by = n.answered_at = None
        houses = x["houses"]
        if not n:
            told = next((p for p in past[x["code"]] if p.answer), None)
            if told and (today - told.day).days <= x["quiet"]:
                houses = [h for h in houses if _worse(told, [h])]
                if not houses:
                    continue
        if not n:
            prev = next((p for p in past[x["code"]] if p.active), None)
            # 급하지 않은 메모를 사흘 내리 그냥 두었으면 규칙의 쉬는 날만큼 떼어 둔다 (날마다 같은 잔소리가 되지 않게)
            if (x["level"] == "info" and prev and not prev.answer and (prev.day - prev.first_on).days >= IGNORED_DAYS - 1
                    and (today - prev.day).days <= x["quiet"] and not _worse(prev, houses)):
                continue
            keep = prev and not prev.answer and (today - prev.day).days <= 2
            n = AdviceNote(farm_id=farm.id, code=x["code"], day=today, first_on=prev.first_on if keep else today, answer_note="")
            db.add(n)
        n.consultancy_id, n.rule_id, n.as_of, n.active = farm.consultancy_id, x["rule_id"], as_of, True
        for k in ("group", "kind", "rank", "title", "why", "todo", "source", "source_url"):
            setattr(n, k, x[k])
        n.level = min((h["level"] for h in houses), key=RANK.get)
        n.houses, n.check_days = houses, x["check"] if any(h["track"] for h in houses) else 0
        notes[x["code"]] = n
        live.add(x["code"])
    for c, n in notes.items():
        if c not in live and not n.answer:
            n.active = False
    db.flush()
    return sorted((n for n in notes.values() if n.active), key=lambda n: (RANK[n.level], n.rank))


def _worse(told: AdviceNote, houses: list[dict]) -> bool:
    before = {h["id"]: h["level"] for h in told.houses}
    return any(h["id"] not in before or RANK[h["level"]] < RANK[before[h["id"]]] for h in houses)


def check(db: Session, farm: Farm, today: dt.date) -> int:
    """며칠 전 조언의 결과: 그때 벗어났던 값이 평소 값 쪽으로 절반 넘게 돌아왔는지."""
    done = 0
    q = db.query(AdviceNote).filter(AdviceNote.farm_id == farm.id, AdviceNote.result.is_(None), AdviceNote.check_days > 0, AdviceNote.active.is_(True),
                                    AdviceNote.day == AdviceNote.first_on, AdviceNote.day >= today - D(days=45))
    for n in q:
        due = (n.as_of or n.day) + D(days=n.check_days)
        if due >= today:
            continue
        out = []
        for h in n.houses:
            tr = h.get("track")
            if not tr:
                continue
            r = (db.query(DailyRecord).filter(DailyRecord.house_id == h["id"], DailyRecord.date >= due, DailyRecord.date <= due + D(days=3)).order_by(DailyRecord.date).first())
            old = db.query(DailyRecord).filter(DailyRecord.house_id == h["id"], DailyRecord.date == n.as_of).first()
            if not r or not old or r.flock_id != old.flock_id:
                continue
            before = db.query(DailyRecord).filter(DailyRecord.house_id == h["id"], DailyRecord.date < r.date, DailyRecord.date >= r.date - D(days=7)).order_by(DailyRecord.date).all()
            now = diary(r, before)[2].get(tr["m"])
            if not now:
                continue
            gap = tr["value"] - tr["base"]
            left = (now[0] - tr["base"]) / gap if gap else 0
            out.append({"house": h["name"], "on": r.date.isoformat(), "value": round(now[0], 1), "status": "recovered" if left <= 0.5 else "worse" if left > 1.2 else "same"})
        if out:
            order = ("worse", "same", "recovered")
            n.result = {"status": min((x["status"] for x in out), key=order.index), "houses": out}
            done += 1
        elif due + D(days=4) < today:
            n.result = {"status": "unknown", "houses": []}
    return done


def morning(db: Session, today: dt.date) -> int:
    """아침마다: 농장별로 조언을 만들어 두고, 지난 조언의 결과를 재고, 농장주에게 종 알림을 한 번 보낸다."""
    from ..models import User, UserFarm
    from .reminders import _send

    sent = 0
    since = today - D(days=30)
    for farm in db.query(Farm).filter(Farm.active.is_(True), Farm.contract_type != "test_only").all():
        if not db.query(DailyRecord.id).filter(DailyRecord.farm_id == farm.id, DailyRecord.date >= since).first():
            continue
        try:
            notes, _ = refresh(db, farm, today)
            check(db, farm, today)
            open_ = [n for n in notes if not n.answer and n.kind not in MONEY_KINDS]
            # 새로 붙은 것이 있거나 급한 것이 남아 있을 때만 종을 울린다
            if any(n.level != "info" or n.first_on == today for n in open_):
                owners = [u for (u,) in db.query(UserFarm.user_id).join(User, User.id == UserFarm.user_id)
                          .filter(UserFarm.farm_id == farm.id, User.role.in_(("farm_owner", "farm_manager")), User.active.is_(True))]
                sent += _send(db, owners, "advice_daily", f"ad:{farm.id}:{today.isoformat()}", {
                    "farm": farm.name, "farm_id": farm.id, "count": len(open_), "danger": sum(n.level == "danger" for n in open_), "title": open_[0].title,
                    "house": ", ".join(h["name"] for h in open_[0].houses if h["name"])[:60]})
            db.commit()
        except Exception:  # noqa: BLE001 — 한 농장 때문에 나머지가 멈추면 안 된다
            db.rollback()
            log.exception("조언을 만들지 못했습니다 (농장 %s)", farm.id)
    return sent


# ---------- 일보를 저장한 직후 ----------

def entry_warnings(db: Session, cid: int | None, r: DailyRecord, history: list[DailyRecord], rules: list[AdviceRule] | None = None) -> list[dict]:
    """저장 직후 화면에 바로 보여 줄 확인. history 는 같은 계사의 앞 기록 (날짜 오름차순)."""
    if rules is None:
        rules = [x for x in rules_of(db, cid) if x.group == "entry"]
    v, txt, _ = diary(r, [h for h in history if h.flock_id == r.flock_id])
    return [{"level": "error" if x.level == "danger" else "warning", "code": x.code, "message": ". ".join([x.title, *_facts(x, txt)[:1]]) + "."} for x in rules if match(x, v)]


# ---------- 규칙 시험과 성적 ----------

def testable(r: AdviceRule) -> bool:
    return not any(c["m"] in STATE for c in r.conditions)


def preview(db: Session, farms: list[Farm], r: AdviceRule, today: dt.date, days: int = 60) -> dict:
    """이 규칙이 지난 days 일 동안 있었다면 몇 번 나갔을까. 예보 조건은 그날 실제 날씨로 본다."""
    eps: list[dict] = []
    seen_days = 0
    for farm in farms:
        with consultancy_scope(farm.consultancy_id):
            sig = Signals(db, farm, today, past=days)
            for it in sig.items:
                if r.house_kind not in ("all", it["house"].kind):
                    continue
                streak, open_ = 0, None
                for i in range(days, 0, -1):
                    d = today - D(days=i)
                    x = sig.house(it, d)
                    if not x:
                        streak, open_ = 0, None
                        continue
                    seen_days += 1
                    v = {**sig.weather(d + D(days=1), d)[0], **x[0]}
                    ok = match(r, v) and (not r.months or d.month in r.months)
                    streak = streak + 1 if ok else 0
                    if streak < max(1, r.min_days):
                        open_ = None
                        continue
                    if open_:
                        open_["days"] += 1
                    else:
                        open_ = {"farm": farm.name, "farm_id": farm.id, "house": it["house"].name, "date": d.isoformat(), "days": 1, "level": _level(r, v),
                                 "facts": _facts(r, {**sig.weather(d + D(days=1), d)[1], **x[1]})}
                        eps.append(open_)
    eps.sort(key=lambda e: e["date"], reverse=True)
    return {"days": days, "farms": len(farms), "house_days": seen_days, "total": len(eps), "per_farm_month": round(len(eps) / max(1, len(farms)) / days * 30, 1), "episodes": eps[:100]}


def scores(db: Session, cid: int | None, farm_ids: set[int], since: dt.date) -> dict[int, dict]:
    """규칙마다 나간 조언 수, 농장의 답, 며칠 뒤 결과 (이어진 같은 조언은 한 번으로)."""
    out: dict[int, dict] = defaultdict(lambda: {"sent": 0, "found": 0, "ok": 0, "done": 0, "recovered": 0, "checked": 0})
    q = db.query(AdviceNote).filter(AdviceNote.farm_id.in_(farm_ids or {0}), AdviceNote.rule_id.isnot(None), AdviceNote.first_on >= since, AdviceNote.active.is_(True),
                                    AdviceNote.consultancy_id == cid if cid is not None else AdviceNote.consultancy_id.is_(None))
    for n in q:
        x = out[n.rule_id]
        x["sent"] += n.day == n.first_on
        if n.answer:
            x[n.answer] += 1
        if n.result and n.result["status"] != "unknown":
            x["checked"] += 1
            x["recovered"] += n.result["status"] == "recovered"
    return dict(out)


def used_metrics() -> dict:
    return {k: {"label": a, "unit": b, "group": g, "testable": t} for k, (a, b, g, t) in METRICS.items()}
