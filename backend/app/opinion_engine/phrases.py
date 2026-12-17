"""구절 학습과 문장 조합 (혈청).

1) 쪼개기: 지난 소견의 항원 문장을 구절로 ('.', ',', '→', 괄호, '~하나/~으나/~며/~지만' 이음말).
   이음말로 끝난 구절은 맺음꼴로 바꾼다 ('양호하나' → '양호함', '낮으며' → '낮음').
2) 묶기: 숫자를 뺀 글이 비슷한(≥ SAME) 구절끼리 한 묶음, 가장 많이 쓴 모양을 대표로.
   주제: 음성/양성 · 권고 · 균일도 · 개체 · 원인 · 백신 · 수준 · 기타 (낱말로 나눈다).
3) 조건: 사례마다 그때 결과로 태그를 단다 — 수준(같은 항원·일령대 사례 평균의 사분위로 낮음/보통/높음, 1군 미만 '없음'),
   균일도(같은 항원 사례 흩어짐 순위 40%/80%), 두 무리, 낮은 개체, 앞뒤 차이, 0군 개체, 음성 검사 양성 여부, 일령대.
4) 연관: 구절 묶음마다 '이 조건일 때 썼나'를 나이브 베이즈로 — P(구절 | 항원, 조건들).
   항원별 사례가 적으면 전체 항원의 빈도로 보탠다(α).
5) 조합: 주제마다 확률이 가장 높은 구절 하나(≥ MIN_P), 많아야 MAX_CLAUSES개, 같은 말 되풀이는 뺀다.
   숫자가 든 구절은 숫자 없는 모양을 쓰고, '개체' 구절의 'N수'는 이번 낮은 개체 수로 채운다.
같은 학습 결과를 성능 검사(한 건씩 빼기)에도 쓴다 — 그 사례가 낸 숫자만 빼고 다시 센다.
"""
from __future__ import annotations

import bisect
import difflib
import math
import re
import time
from collections import Counter, defaultdict

from sqlalchemy import func
from sqlalchemy.orm import Session

from .. import sero_grade
from .text import SHORT
from ..models import LabOpinionCase, OpinionExclude
from .text import norm

SAME = 0.8
MIN_P = 0.4
MIN_USES = 3  # 이보다 적게 쓴 구절은 조합에 쓰지 않는다 (한두 번 쓴 특수한 말이 확률만 높게 나오는 것 방지)
MAX_CLAUSES = 4
ALPHA = 3.0
TOPICS = ["level", "uniform", "individual", "cause", "vaccine", "advice", "negative", "other"]
TOPIC_NAMES = {"level": "수준", "uniform": "균일도", "individual": "개체", "cause": "원인·해석", "vaccine": "백신",
               "advice": "권고", "negative": "음성·양성", "other": "기타"}
TAG_NAMES = {
    "lvl_none": "항체가 거의 없음", "lvl_low": "평균이 같은 일령대보다 낮음", "lvl_mid": "평균이 보통 범위",
    "lvl_high": "평균이 같은 일령대보다 높음", "uni_good": "균일도 좋음", "uni_mid": "균일도 보통", "uni_bad": "균일도 나쁨",
    "split": "두 무리로 갈림", "lowbirds": "낮은 개체 있음", "gap": "앞뒤 차이 1군 이상", "zero_some": "0군 개체 있음",
    "neg_clean": "전수 음성", "neg_pos": "양성 개체 있음", "band_w0_4": "0~4주령", "band_w5_16": "5~16주령", "band_w17": "17주령 이상",
}
TAGS = list(TAG_NAMES)

_TOPIC_RULES = [
    ("negative", r"전수|음성|미검출|양성\s*개체|모든 개체"),
    ("advice", r"요망|필요|권장|요함|관찰|관리|검토|재검|추후|체크|주의|바람|확인\s*바"),
    ("uniform", r"균일|밀집|분포가 넓"),
    ("individual", r"개체|일부|누락|\d+\s*수"),
    ("cause", r"가능성|의심|추정|추측|감염|야외|유행|모체|수평|난계대|앓았|보아"),
    ("vaccine", r"백신|접종|용량|dose"),
    ("level", r"역가|형성|수준|높|낮|양호"),
]


def topic_of(clause: str) -> str:
    for t, pat in _TOPIC_RULES:
        if re.search(pat, clause):
            return t
    return "other"


def shape(text: str) -> str:
    """묶을 때 비교용: 숫자는 #, 띄어쓰기·꾸밈말(매우·다소·비교적·전반적으로·대체로)·'및/과/와'는 뺀다."""
    t = re.sub(r"\d+([.,]\d+)?", "#", norm(text)).strip(" .")
    t = re.sub(r"매우|다소|비교적|전반적으로|대체로|모두", "", t)
    t = re.sub(r"(?<=[가-힣])(과|와|및)(?=\s)|\s+및\s+", " ", t)
    return re.sub(r"\s+", "", t)


# ---------- 쪼개기 ----------

def _close(c: str) -> str:
    """이음말로 끝난 구절을 맺음꼴로: '양호하나' → '양호함', '낮으며' → '낮음', '보이나' → '보임', '계군이며' → '계군임'."""
    c = c.strip(" ,.")
    m = re.search(r"(으나|으며|하나|하며|하고|이나|이며|지만|나|며|고)$", c)
    if not m or len(c) <= len(m.group(1)) + 1:
        return c
    end, stem = m.group(1), c[: m.start()]
    if end in ("하나", "하며", "하고"):
        return stem + "함"
    if end in ("이나", "이며"):
        return stem + "임"
    if end in ("으나", "으며"):
        return stem + "음"
    if end == "지만":
        return stem + "음"
    last = stem[-1]
    if "가" <= last <= "힣" and (ord(last) - 0xAC00) % 28 == 0:  # 받침 없음 → ㅁ 받침 ('되며' → '됨')
        return stem[:-1] + chr(ord(last) + 16)
    return stem + "음" if "가" <= last <= "힣" else stem


_KEEP_SHORT = re.compile(r"(양호|정상|필요|확인|요망|음성|양성|증량|권장|낮음|높음|없음|있음)$")


def clauses(sentence: str) -> list[str]:
    s = norm(sentence)
    s = re.sub(r"[()（）]", " , ", s)
    parts = re.split(r"\s*(?:[.,;→]|(?<=[가-힣])\s*-\s+)\s*", s)
    out: list[str] = []
    for p in parts:
        # 이음말 뒤에서 한 번 더 나눈다 ('양호하나 항체가 …')
        for q in re.split(r"(?<=하나|으나|이나|하며|으며|이며|지만)\s+", p):
            q = _close(q)
            # 괄호 속 백신 이름처럼 말이 아닌 짧은 조각은 뺀다
            if 3 <= len(q) <= 80 and len(re.findall(r"[가-힣]", q)) >= 4 and (len(q) >= 7 or _KEEP_SHORT.search(q)):
                out.append(q)
    return out


# ---------- 조건 ----------

class Stats:
    """항원별 지난 사례 평균(일령대별)과 흩어짐 분포 — 태그 기준."""

    def __init__(self, feats: list[tuple[str, dict]]):
        self.means: dict[tuple[str, str], list[float]] = defaultdict(list)
        self.sds: dict[str, list[float]] = defaultdict(list)
        for ag, f in feats:
            self.means[(ag, "all")].append(f["mean"])
            if f.get("band"):
                self.means[(ag, f["band"])].append(f["mean"])
            self.sds[ag].append(f["sd"])
        for v in list(self.means.values()) + list(self.sds.values()):
            v.sort()

    def quart(self, ag: str, band: str | None):
        v = self.means.get((ag, band or "all"), [])
        if len(v) < 8:
            v = self.means.get((ag, "all"), [])
        if len(v) < 4:
            return None
        return v[len(v) // 4], v[(3 * len(v)) // 4]

    def sd_pct(self, ag: str, sd: float):
        v = self.sds.get(ag, [])
        if len(v) < 8:
            return None
        return 100 * bisect.bisect_left(v, sd) / len(v)


def tags_of(ag: str, f: dict, st: Stats) -> set[str]:
    t: set[str] = set()
    if f.get("band"):
        t.add(f"band_{f['band']}")
    if ag in sero_grade.EXPECT_NEG:
        t.add("neg_pos" if f.get("pos") else "neg_clean")
        return t
    m = f["mean"]
    q = st.quart(ag, f.get("band"))
    if m < 1:
        t.add("lvl_none")
    elif q:
        t.add("lvl_low" if m < q[0] - 0.3 else "lvl_high" if m > q[1] + 0.3 else "lvl_mid")
    p = st.sd_pct(ag, f["sd"])
    if p is not None:
        t.add("uni_good" if p <= sero_grade.GOOD_PCT else "uni_bad" if p > sero_grade.BAD_PCT else "uni_mid")
    if f.get("split"):
        t.add("split")
    if f.get("low_k"):
        t.add("lowbirds")
    if f.get("gap") is not None and abs(f["gap"]) >= 1:
        t.add("gap")
    if 0 < f.get("zero", 0) < 1 and m >= 2:
        t.add("zero_some")
    return t


# ---------- 학습 ----------

_ENDS = re.compile(r"(음|함|됨|임|요망|필요|양호|바람직|보임|확인|여부|의심|요함|권장|권고|음성|양성|예상|추정|불량|미흡|상태|과정|정상|단계)\.?\s*$")
_FACT = re.compile(r"미접종|접종하지 않|접종 안 ?(함|한)|접종한 적")
_POS_TOPICS = ("level", "uniform", "vaccine", "individual")
_POS = re.compile(r"양호|좋|잘\s?되|잘\s?형성|높게 형성")
_UNI_POS = re.compile(r"균일[^,]*?(양호|좋)|(양호|좋)[^,]*균일")
_UNI_NEG = re.compile(r"균일[^,]*?(낮|불량|나쁘|떨어|미흡)|불균일|편차가 (크|심)")
_LVL_POS = re.compile(r"(역가|항체|수준|형성)[^,]*?(양호|높|잘)")
_LVL_NEG = re.compile(r"(역가|수준|형성)[^,]*?(낮|미흡|되지 ?않|안 ?됨)")


_AG_WORDS = sorted({w for v in SHORT.values() for w in re.split(r"[/\s-]", v) if len(w) >= 2 and w.isascii()}, key=len, reverse=True)


def _other_antigen(text: str, ag: str) -> bool:
    own = {w for w in re.split(r"[/\s-]", SHORT.get(ag, ag)) if w}
    for w in _AG_WORDS:
        if w not in own and re.search(rf"(?<![A-Za-z]){re.escape(w)}(?![A-Za-z])", text):
            return True
    return False


def consistent(text: str, topic: str, tags: set[str]) -> bool:
    """구절이 이번 검사 조건과 반대말을 하지 않는지: 균일도 나쁜데 '균일도 양호', 수준 낮은데 '역가 양호' 같은 것."""
    if _UNI_POS.search(text) and not tags & {"uni_good", "uni_mid"}:
        return False
    if _UNI_NEG.search(text) and not tags & {"uni_bad", "split", "lowbirds", "zero_some"}:
        return False
    if topic in ("level", "uniform", "vaccine"):
        if _LVL_POS.search(text) and not tags & {"lvl_mid", "lvl_high"}:
            return False
        if _LVL_NEG.search(text) and not tags & {"lvl_low", "lvl_none"}:
            return False
    return True


class Model:
    def __init__(self, cases: list[LabOpinionCase], excluded: list[str] | None = None):
        feats = [(ag, f) for c in cases for ag, f in (c.features or {}).items() if f.get("n")]
        self.stats = Stats(feats)
        self.fams: list[dict] = []  # {id, topic, forms: Counter, shape}
        self.units: list[dict] = []  # {case, ag, tags, fams}
        ex = [shape(x) for x in (excluded or [])]
        for c in cases:
            for seg in c.segments or []:
                for ag in seg.get("ags") or []:
                    f = (c.features or {}).get(ag)
                    if not f or not f.get("n"):
                        continue
                    fams = set()
                    for cl in clauses(seg.get("text", "")):
                        fid = self._family(cl)
                        fams.add(fid)
                    if fams:
                        self.units.append({"case": c.id, "farm": c.farm_label, "date": c.sampled_on, "ag": ag,
                                           "tags": tags_of(ag, f, self.stats), "fams": fams, "text": seg.get("text", "")})
        for fam in self.fams:
            fam["text"] = self._best_form(fam)
            fam["topic"] = topic_of(fam["text"])  # 주제는 대표 구절로 다시
            fam["excluded"] = any(difflib.SequenceMatcher(None, e, fam["shape"]).ratio() >= 0.9 for e in ex)
        self.N = len(self.units)
        self.n_ag = Counter(u["ag"] for u in self.units)
        self.fam_n = Counter(f for u in self.units for f in u["fams"])
        self.fam_ag = Counter((f, u["ag"]) for u in self.units for f in u["fams"])
        self.tag_n = Counter(t for u in self.units for t in u["tags"])
        self.fam_tag = Counter((f, t) for u in self.units for f in u["fams"] for t in u["tags"])

    def _family(self, clause: str) -> int:
        sh = shape(clause)
        for fam in self.fams:
            if fam["shape"] == sh or difflib.SequenceMatcher(None, fam["shape"], sh).ratio() >= SAME:
                fam["forms"][clause] += 1
                return fam["id"]
        self.fams.append({"id": len(self.fams), "topic": topic_of(clause), "forms": Counter({clause: 1}), "shape": sh})
        return len(self.fams) - 1

    @staticmethod
    def _best_form(fam: dict) -> str:
        forms = sorted(fam["forms"].items(), key=lambda kv: (bool(re.search(r"\d", kv[0])), -kv[1], len(kv[0])))
        return forms[0][0]

    # P(구절 | 항원, 조건) — leave 가 있으면 그 사례가 낸 숫자를 빼고 센다
    def prob(self, fid: int, ag: str, tags: set[str], leave: dict | None = None) -> tuple[float, list[tuple[str, float]]]:
        d = 1 if leave else 0
        has = leave is not None and fid in leave["fams"]
        N = self.N - d
        fn = self.fam_n[fid] - (1 if has else 0)
        if N <= 1 or fn <= 0:
            return 0.0, []
        nag = self.n_ag[ag] - (1 if leave and leave["ag"] == ag else 0)
        fag = self.fam_ag[(fid, ag)] - (1 if has and leave["ag"] == ag else 0)
        prior = (fag + ALPHA * fn / N) / (nag + ALPHA)
        prior = min(max(prior, 1e-4), 1 - 1e-4)
        logit = math.log(prior / (1 - prior))
        why = []
        for t in TAGS:
            tn = self.tag_n[t] - (1 if leave and t in leave["tags"] else 0)
            ft = self.fam_tag[(fid, t)] - (1 if has and t in leave["tags"] else 0)
            p1 = (ft + 1) / (fn + 2)
            p0 = (tn - ft + 1) / (N - fn + 2)
            if t in tags:
                lr = math.log(p1 / p0)
                if tn >= 3:
                    why.append((t, ft / fn if fn else 0))
            else:
                lr = math.log((1 - p1) / (1 - p0))
            logit += lr
        p = 1 / (1 + math.exp(-max(-30, min(30, logit))))
        why.sort(key=lambda x: -x[1])
        return p, why[:2]

    def compose(self, ag: str, f: dict, leave: dict | None = None) -> dict:
        tags = tags_of(ag, f, self.stats)
        cand = []
        for fam in self.fams:
            if fam["excluded"] or self.fam_n[fam["id"]] - (1 if leave and fam["id"] in leave["fams"] else 0) < MIN_USES:
                continue
            p, why = self.prob(fam["id"], ag, tags, leave)
            if p >= MIN_P:
                cand.append((p, fam, why))
        cand.sort(key=lambda x: -x[0])
        chosen, used = [], set()
        for p, fam, why in cand:
            if fam["topic"] in used or len(chosen) >= MAX_CLAUSES:
                continue
            text = fam["text"]
            if re.search(r"\d", text):
                if fam["topic"] == "individual" and f.get("low_k") and re.search(r"\d+\s*수", text):
                    text = re.sub(r"\d+(\s*수)", rf"{f['low_k']}\1", text, count=1)
                else:
                    continue
            if any(difflib.SequenceMatcher(None, shape(text), shape(c["text"])).ratio() >= 0.6 for c in chosen):
                continue
            if fam["topic"] == "level" and any(c["topic"] == "uniform" and re.search(r"수준|역가", c["text"]) for c in chosen):
                continue
            if not consistent(text, fam["topic"], tags):
                continue
            if _other_antigen(text, ag):
                continue  # 'ND와 마찬가지로'처럼 다른 항원을 가리키는 구절
            if _FACT.search(text):
                continue  # 접종 여부처럼 검사 수치로 알 수 없는 사실은 자동으로 쓰지 않음
            if _POS.search(text) and fam["topic"] in _POS_TOPICS and \
                    any(_POS.search(c["text"]) and c["topic"] in _POS_TOPICS for c in chosen):
                continue  # '양호' 같은 뜻을 두 번 말하지 않음
            if _UNI_NEG.search(text) and any(_UNI_NEG.search(c["text"]) or _UNI_POS.search(c["text"]) for c in chosen):
                continue
            if _UNI_POS.search(text) and any(_UNI_NEG.search(c["text"]) for c in chosen):
                continue
            if not _ENDS.search(text):
                continue  # '항체역가 수준'처럼 서술어가 없는 조각
            used.add(fam["topic"])
            chosen.append({"text": text, "topic": fam["topic"], "p": round(p, 2), "fid": fam["id"], "uses": self.fam_n[fam["id"]],
                           "why": [{"tag": t, "label": TAG_NAMES[t], "share": round(s, 2)} for t, s in why]})
        chosen.sort(key=lambda c: TOPICS.index(c["topic"]))
        text = ", ".join(c["text"] for c in chosen)
        if text and not text.endswith((".", "음", "함", "됨", "임")):
            text += "."
        elif text and not text.endswith("."):
            text += "."
        return {"text": text, "clauses": chosen, "tags": sorted(tags), "p": round(min((c["p"] for c in chosen), default=0), 2)}


_CACHE: dict = {}


def model(db: Session, cid) -> Model:
    """사례·'쓰지 않기'가 바뀌면 다시 배운다 (아니면 1시간 캐시)."""
    n, mx = db.query(func.count(LabOpinionCase.id), func.max(LabOpinionCase.id)).filter(
        LabOpinionCase.consultancy_id == cid, LabOpinionCase.kind == "serology").one()
    ex = [r.text for r in db.query(OpinionExclude).filter(OpinionExclude.consultancy_id == cid, OpinionExclude.kind == "phrase")]
    from ..demo_mode import is_demo

    ck = (is_demo(), cid)  # 데모 DB와 실제 DB의 컨설팅사 번호가 겹칠 수 있다
    key = (cid, n, mx, len(ex))
    hit = _CACHE.get(ck)
    if hit and hit[0] == key and time.time() - hit[1] < 3600:
        return hit[2]
    cases = db.query(LabOpinionCase).filter(LabOpinionCase.consultancy_id == cid, LabOpinionCase.kind == "serology").all()
    m = Model([c for c in cases if c.features], ex)
    _CACHE[ck] = (key, time.time(), m)
    return m


def evaluate(m: Model) -> dict:
    """한 건씩 빼고 조합한 구절 묶음이 실제 소견의 구절 묶음과 얼마나 겹치나 (F1).
    기준선: 조건을 보지 않고 그 항원에서 자주 쓴 구절을 같은 규칙으로 고른 것."""
    f1s, base = [], []
    for u in m.units:
        truth = u["fams"]
        others = [x for x in m.units if x is not u and not (x["farm"] == u["farm"] and x["date"] == u["date"])]
        if not others:
            continue
        # 조합 (태그로 다시 만든 특징 대신 사례의 실제 특징이 필요하므로 태그 기반 확률로 직접 고른다)
        pred = _pick(m, u["ag"], u["tags"], u)
        f1s.append(_f1(pred, truth))
        pb = _pick(m, u["ag"], set(), u, prior_only=True)
        base.append(_f1(pb, truth))
    n = len(f1s)
    return {"units": n, "f1": round(100 * sum(f1s) / n) if n else None, "baseline_f1": round(100 * sum(base) / n) if n else None,
            "families": len(m.fams), "clauses": sum(sum(f["forms"].values()) for f in m.fams)}


def _pick(m: Model, ag: str, tags: set[str], leave: dict, prior_only: bool = False) -> set[int]:
    cand = []
    for fam in m.fams:
        if fam["excluded"] or m.fam_n[fam["id"]] - (1 if fam["id"] in leave["fams"] else 0) < MIN_USES:
            continue
        if prior_only:
            nag = m.n_ag[ag] - 1
            fag = m.fam_ag[(fam["id"], ag)] - (1 if fam["id"] in leave["fams"] else 0)
            p = fag / nag if nag > 0 else 0
        else:
            p, _ = m.prob(fam["id"], ag, tags, leave)
        if p >= MIN_P:
            cand.append((p, fam))
    cand.sort(key=lambda x: -x[0])
    out, used = set(), set()
    for p, fam in cand:
        if fam["topic"] in used or len(out) >= MAX_CLAUSES:
            continue
        used.add(fam["topic"])
        out.add(fam["id"])
    return out


def _f1(pred: set, truth: set) -> float:
    if not pred and not truth:
        return 1.0
    if not pred or not truth:
        return 0.0
    hit = len(pred & truth)
    if not hit:
        return 0.0
    p, r = hit / len(pred), hit / len(truth)
    return 2 * p * r / (p + r)


def library(m: Model, ag: str | None = None, q: str | None = None) -> list[dict]:
    """구절 사전: 묶음마다 대표 구절·주제·쓴 횟수·잘 쓰인 조건(그 조건일 때 쓴 비율과 평소 대비 몇 배)."""
    out = []
    for fam in m.fams:
        n = m.fam_n[fam["id"]]
        if not n:
            continue
        if ag and not m.fam_ag[(fam["id"], ag)]:
            continue
        if q and q.lower() not in fam["text"].lower():
            continue
        conds = []
        for t in TAGS:
            tn = m.tag_n[t]
            ft = m.fam_tag[(fam["id"], t)]
            if tn >= 3 and ft >= 2:
                share = ft / tn
                lift = share / (n / m.N) if m.N else 0
                if lift >= 1.5:
                    conds.append({"tag": t, "label": TAG_NAMES[t], "share": round(share, 2), "lift": round(lift, 1)})
        conds.sort(key=lambda c: -c["lift"])
        ags = Counter({a: m.fam_ag[(fam["id"], a)] for a in m.n_ag})
        out.append({"id": fam["id"], "text": fam["text"], "topic": fam["topic"], "topic_name": TOPIC_NAMES[fam["topic"]], "count": n,
                    "forms": [f for f, _ in fam["forms"].most_common(4)], "antigens": [a for a, k in ags.most_common(4) if k],
                    "conditions": conds[:3], "excluded": fam["excluded"]})
    out.sort(key=lambda x: (-x["count"], x["text"]))
    return out
