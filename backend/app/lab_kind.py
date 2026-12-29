"""양식만으로는 '기타'가 되는 성적서의 분야 가리기 (세균 배양·동정, 응집·항원 ELISA 같은 혈청, 표가 없는 PCR)."""
from __future__ import annotations

import re

_BACT = re.compile(r"세균|배양|동정|미생물|건조필름|항생제\s*감수성|원판\s*확산|살모넬라|salmonella|staphylococcus|s\.\s*aureus|e\.?\s*coli|대장균", re.I)
_BACT_NO = re.compile(r"-(bact|bac|sal|e\.?coli|s\.?aureus)", re.I)
_PCR = re.compile(r"\bpcr\b", re.I)
_SERO = re.compile(r"혈청|elisa|응집|항체|\bHI\b|ALV\s*Ag", re.I)


def guess(title: str | None, target: str | None, method: str | None, report_no: str | None) -> str | None:
    """culture | pcr | serology | None(그대로 기타)"""
    text = " ".join(x for x in (title, target, method) if x)
    if _BACT_NO.search(report_no or ""):
        return "culture"
    if _PCR.search(text):
        return "pcr"
    if _SERO.search(text):
        return "serology"
    return "culture" if _BACT.search(text) else None
