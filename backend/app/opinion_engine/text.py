"""소견 글 다루기: 항원별 문장으로 나누기, 항원 이름, 조사, 초안 묶기."""
from __future__ import annotations

import re


SHORT = {
    "nd_hi": "ND", "lpai_hi": "LPAI", "eds_hi": "EDS", "sg_agg": "SG/SP", "ib_elisa": "IB", "mg_elisa": "MG",
    "ms_elisa": "MS", "apv_elisa": "APV", "ciav_elisa": "CIAV", "ibd_elisa": "IBD-XR", "ae_elisa": "AE",
    "reo_elisa": "REO", "fadv_elisa": "FAdV", "nd_elisa": "ND", "ai_elisa": "AI", "ilt_elisa": "ILT",
    "alv_elisa": "ALV", "rev_elisa": "REV", "se_elisa": "SE",
}
# 소견에 적힌 항원 이름 → 코드

TOKENS = {
    "ND": ["nd_hi"], "NDV": ["nd_hi"], "LPAI": ["lpai_hi"], "AI": ["lpai_hi"], "AIV": ["lpai_hi"], "H9": ["lpai_hi"],
    "H9N2": ["lpai_hi"], "SG": ["sg_agg"], "SP": ["sg_agg"], "SGSP": ["sg_agg"], "가금티푸스": ["sg_agg"],
    "IB": ["ib_elisa"], "IBV": ["ib_elisa"], "IBD": ["ibd_elisa"], "IBDXR": ["ibd_elisa"], "MG": ["mg_elisa"],
    "MS": ["ms_elisa"], "APV": ["apv_elisa"], "AMPV": ["apv_elisa"], "CIAV": ["ciav_elisa"], "CAV": ["ciav_elisa"],
    "AE": ["ae_elisa"], "REO": ["reo_elisa"], "FADV": ["fadv_elisa"], "EDS": ["eds_hi"], "ALV": ["alv_elisa"],
    "REV": ["rev_elisa"], "SE": ["se_elisa"], "ILT": ["ilt_elisa"],
}

_LINE = re.compile(r"^\s*[*•·\-]?\s*([A-Za-z0-9가-힣/,·\s\-]{1,30}?)\s*[:：]\s*(.*)$")

def norm(text: str) -> str:
    return " ".join((text or "").replace("　", " ").split())

def _ags(label: str) -> list[str]:
    out: list[str] = []
    for tok in re.split(r"[,/·&\s]+|및", label):
        t = re.sub(r"[^A-Za-z0-9가-힣]", "", tok).upper()
        if not t:
            continue
        if t not in TOKENS:
            return []  # 항원 이름이 아닌 말이 섞이면 항원 줄이 아니다 ("결과 : …" 같은 줄)
        for a in TOKENS[t]:
            if a not in out:
                out.append(a)
    return out

# 'CAV - 12수 중 …', 'IBV - 항체역가 …' 처럼 줄표로 쓴 항원 줄
_DASH = re.compile(r"^\s*[*•·]?\s*([A-Za-z][A-Za-z0-9/,·\s]{0,20}?)\s*[-–—]\s+(.*)$")
# 'SG(가금티푸스) 항체역가 …', 'MS항체역가가 …' 처럼 항원 이름으로 바로 시작하는 문장
_LEAD = re.compile(r"^\s*[*•·]?\s*([A-Za-z][A-Za-z0-9/-]{1,10})(\([^)]{0,20}\))?\s*(?=항체|전수|모든|역가|양성|음성)(.*)$")


def _lines(opinion: str) -> list[str]:
    """줄 나누기 + 한 줄 안에 '*'로 이어 쓴 항목도 나눈다."""
    out: list[str] = []
    for raw in (opinion or "").replace("\r", "").split("\n"):
        parts = re.split(r"\s\*(?=\s*\S)", raw)
        out.append(parts[0])
        out += ["*" + p for p in parts[1:]]
    return out


def segments(opinion: str) -> list[dict]:
    """소견 → [{ags, label, text}]."""
    segs: list[dict] = []
    for raw in _lines(opinion):
        if not raw.strip():
            continue
        m = _LINE.match(raw)
        ags = _ags(m.group(1)) if m else []
        if m and ags:
            segs.append({"ags": ags, "label": norm(m.group(1)), "text": norm(m.group(2))})
            continue
        m = _DASH.match(raw)
        ags = _ags(m.group(1)) if m else []
        if m and ags:
            segs.append({"ags": ags, "label": norm(m.group(1)), "text": norm(m.group(2))})
            continue
        m = _LEAD.match(raw)
        ags = _ags(m.group(1)) if m else []
        if m and ags:
            segs.append({"ags": ags, "label": norm(m.group(1)), "text": norm(raw.lstrip("*•· "))})
            continue
        line = norm(raw.lstrip("*•·- "))
        cont = segs and (raw[:1].isspace() or line.startswith(("(", "→", "-", "※")) or segs[-1]["text"].endswith((",", "며", "고", "나", "는")))
        if cont:
            segs[-1]["text"] = norm(segs[-1]["text"] + " " + line)
        else:
            segs.append({"ags": [], "label": "", "text": line})
    return [s for s in segs if s["text"]]

def _compose(lines: list[tuple[str, str]]) -> str:
    """[(항원 이름, 문장)] → '* ND, LPAI : 문장' 줄들 (같은 문장은 묶는다)."""
    groups: list[list] = []
    for label, text in lines:
        g = next((g for g in groups if g[1] == text), None)
        if g:
            g[0].append(label)
        else:
            groups.append([[label], text])
    return "\n".join(f"* {', '.join(ls)} : {t}" for ls, t in groups)

def _short_target(t: str) -> str:
    """'RA(338 bp)', 'AIV qPCR', 'SG/SP PCR' → 'RA', 'AIV', 'SG/SP'."""
    t = re.sub(r"\(.*?\)", " ", t or "")
    t = re.sub(r"\b(q?PCR|RT-?PCR|real[- ]?time|검사|결과서?)\b", " ", t, flags=re.I)
    return norm(t) or "검사 대상"

def josa(word: str, with_final: str = "이", without: str = "가") -> str:
    """받침 있으면 '이', 없으면 '가' (영문 약어는 읽는 소리로: L·M·N·R과 0·1·3·6·7·8은 받침)."""
    w = re.sub(r"[^0-9A-Za-z가-힣]", "", word or "")
    if not w:
        return without
    ch = w[-1]
    if "가" <= ch <= "힣":
        return with_final if (ord(ch) - 0xAC00) % 28 else without
    if ch.upper() in "LMNR" or ch in "013678":
        return with_final
    return without
