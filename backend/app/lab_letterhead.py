"""성적서 아래쪽 발행 기관 정보 (로고·직인·상호·주소·연락처·안내 문구).

- 예전 엑셀 성적서의 '검사소견' 아래 칸에서 꺼낸다: 글은 줄마다 상호·영문 이름·주소·연락처·안내 문구로 나누고,
  그림은 왼쪽 것을 로고, 오른쪽 것을 직인으로 본다.
- 엑셀을 가져올 때(lab_bulk) 아직 정보가 없으면 자동으로 넣는다. 화면에서 바꿀 수 있다.

  python -m app.lab_letterhead --consultancy 반석 --from "성적서.xlsx" [--force]
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import io
import re
import secrets
import sys
import time
import zipfile

from PIL import Image, ImageOps

from .crypto import _keys
from .models import LabLetterhead
from .storage import LINK_SECONDS, storage

WHICH = ("logo", "stamp")
FIELDS = ("name", "name_en", "address", "contact", "note")
MAX_SIDE = 1400


# ---------- 그림 저장·서명 링크 ----------

def save_image(cid: int, which: str, data: bytes) -> str:
    """로고·직인을 PNG로 (직인의 투명한 바탕은 그대로) 저장하고 key를 돌려준다."""
    if len(data) > 10 * 1024 * 1024:
        raise ValueError("그림이 너무 큽니다 (10MB 이하)")
    try:
        img = Image.open(io.BytesIO(data))
        img.load()
    except Exception as e:  # noqa: BLE001
        raise ValueError("그림 파일을 읽을 수 없습니다 (PNG·JPEG)") from e
    img = ImageOps.exif_transpose(img)
    img = img.convert("RGBA") if img.mode in ("P", "LA", "RGBA") or "transparency" in img.info else img.convert("RGB")
    img.thumbnail((MAX_SIDE, MAX_SIDE))
    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=True)
    key = f"lab/letterhead/{cid}/{which}-{secrets.token_hex(6)}.png"
    storage.put(key, buf.getvalue())
    return key


def _sig(cid: int, which: str, key: str, exp: int) -> str:
    from .demo_mode import sig_tag

    return hmac.new(_keys()[1], f"{sig_tag()}lh:{cid}:{which}:{key}:{exp}".encode(), hashlib.sha256).hexdigest()[:32]


def signed_url(cid: int, which: str, key: str) -> str:
    # 한 시간 단위로 같은 주소 (브라우저가 다시 받지 않게), 그림을 바꾸면 key가 바뀐다
    exp = (int(time.time()) // 3600 + 2) * 3600
    from .demo_mode import url_suffix

    return f"/api/lab/letterhead/file/{cid}/{which}?exp={exp}&sig={_sig(cid, which, key, exp)}{url_suffix()}"


def check_sig(cid: int, which: str, key: str, exp: int, sig: str) -> bool:
    return exp >= time.time() and exp <= time.time() + LINK_SECONDS * 3 and hmac.compare_digest(_sig(cid, which, key, exp), sig)


def public(lh: LabLetterhead | None) -> dict | None:
    """성적서에 그릴 정보 (서명된 그림 주소 포함)."""
    if lh is None:
        return None
    out = {f: getattr(lh, f) for f in FIELDS}
    out["logo"] = signed_url(lh.consultancy_id, "logo", lh.logo_key) if lh.logo_key else None
    out["stamp"] = signed_url(lh.consultancy_id, "stamp", lh.stamp_key) if lh.stamp_key else None
    if not any(out.values()):
        return None
    return out


# ---------- 엑셀에서 꺼내기 ----------

_EN = re.compile(r"^[\sA-Za-z0-9&/.,()'\-]+$")


def classify(lines: list[str]) -> dict:
    """꼬리 글 줄들 → 상호·영문 이름·주소·연락처·안내 문구"""
    out: dict[str, str | None] = dict.fromkeys(FIELDS)
    rest = []
    for ln in lines:
        s = re.sub(r"\s+", " ", ln).strip()
        if not s:
            continue
        if s.startswith("*") or s.startswith("※") or "사용할 수 없" in s:
            out["note"] = out["note"] or s
        elif re.search(r"\bTEL\b|\bFAX\b|전화|팩스|\d{2,4}-\d{3,4}-\d{4}|@", s, re.I):
            out["contact"] = out["contact"] or s
        elif _EN.match(s) and re.search(r"[A-Za-z]{3}", s):
            out["name_en"] = out["name_en"] or s
        elif re.search(r"(도|시|군|구|읍|면|동|로|길)\s|\d+번길|\d+-\d+$", s) and not out["address"] and out["name"]:
            out["address"] = s
        elif not out["name"]:
            out["name"] = s
        else:
            rest.append(s)
    if not out["address"] and rest:
        out["address"] = rest.pop(0)
    return out


def from_xlsx(path: str) -> dict | None:
    """엑셀 성적서 하나에서 꼬리 정보: {name, name_en, address, contact, note, logo: bytes|None, stamp: bytes|None}"""
    from openpyxl import load_workbook

    from .lab_importers.drawing import read_drawing, sheet_drawings
    from .lab_importers.report import report_edge

    wb = load_workbook(path, data_only=True)
    try:
        zf = zipfile.ZipFile(path)
        drawings = sheet_drawings(zf)
    except (zipfile.BadZipFile, KeyError):
        zf, drawings = None, {}
    for ws in wb.worksheets:
        op_row = None
        for row in ws.iter_rows():
            for c in row:
                if isinstance(c.value, str) and re.sub(r"\s", "", c.value) in ("검사소견", "소견", "검사의견"):
                    op_row = c.row
                    break
            if op_row:
                break
        if not op_row:
            continue
        edge = report_edge(ws) or ws.max_column
        lines = []
        for r in range(op_row + 1, ws.max_row + 1):
            texts = [str(c.value).strip() for c in ws[r][: edge] if isinstance(c.value, str) and c.value.strip()]
            if texts:
                lines.append(" ".join(texts))
        info = classify(lines)
        if not info["name"]:
            continue
        pics = []
        if zf and ws.title in drawings:
            pics = [p for p in read_drawing(zf, drawings[ws.title]) if p["kind"] == "pic" and p["cell"][0] > op_row and p["cell"][1] <= edge]
        pics.sort(key=lambda p: p["cell"][1])
        info["logo"] = pics[0]["data"] if pics else None
        info["stamp"] = pics[-1]["data"] if len(pics) > 1 else None
        return info
    return None


def seed(db, cid: int, path: str, force: bool = False) -> str:
    """엑셀에서 꺼낸 꼬리 정보를 넣는다. 이미 있으면 force 일 때만 바꾼다."""
    lh = db.query(LabLetterhead).filter(LabLetterhead.consultancy_id == cid).first()
    if lh and not force:
        return "이미 있어 그대로 둡니다"
    info = from_xlsx(path)
    if not info:
        return "엑셀에서 '검사소견' 아래 발행 기관 정보를 찾지 못했습니다"
    if lh is None:
        lh = LabLetterhead(consultancy_id=cid)
        db.add(lh)
    for f in FIELDS:
        setattr(lh, f, (info.get(f) or None) and str(info[f])[: LabLetterhead.__table__.c[f].type.length])
    for w in WHICH:
        if info.get(w):
            old = getattr(lh, f"{w}_key")
            try:
                setattr(lh, f"{w}_key", save_image(cid, w, info[w]))
            except ValueError:
                continue
            if old:
                storage.delete(old)
    db.flush()
    got = [k for k, v in (("로고", lh.logo_key), ("직인", lh.stamp_key)) if v]
    return f"넣었습니다: {lh.name or '-'} (그림: {', '.join(got) or '없음'})"


def main(argv: list[str] | None = None) -> int:
    from .db import SessionLocal
    from .models import Consultancy
    from .security import consultancy_scope

    ap = argparse.ArgumentParser(description="엑셀 성적서에서 성적서 아래쪽 발행 기관 정보(로고·직인·주소) 넣기")
    ap.add_argument("--consultancy", required=True)
    ap.add_argument("--from", dest="path", required=True)
    ap.add_argument("--force", action="store_true", help="이미 있어도 엑셀 것으로 바꾸기")
    a = ap.parse_args(argv)
    db = SessionLocal()
    try:
        cons = db.query(Consultancy).filter(Consultancy.name.contains(a.consultancy)).all()
        if len(cons) != 1:
            print(f"컨설팅사를 하나로 찾지 못했습니다: {a.consultancy}")
            return 2
        with consultancy_scope(cons[0].id):
            print("  · 성적서 발행 기관 정보:", seed(db, cons[0].id, a.path, a.force))
            db.commit()
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
