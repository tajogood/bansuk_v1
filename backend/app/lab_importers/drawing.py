"""엑셀 시트의 그림을 그 위에 얹은 글상자(겔 레인 이름 'M 양성대조 음성대조 …', '115bp→' 같은 표시)와 함께 한 장으로 만든다.

엑셀에서 겔 사진의 레인 이름·밴드 크기는 사진 위에 띄운 글상자라, 그림만 꺼내면 어느 레인이 대조군인지 알 수 없다.
그림과 가까이 있는 글상자를 엑셀에서 보이던 자리 그대로 그려 넣는다.

- 글자 폭은 엑셀이 쓰던 글꼴의 폭(Calibri, 굴림 등)으로 맞춰 띄어쓰기로 맞춘 레인 위치가 어긋나지 않게 한다.
  실제 그리는 글꼴은 이 컴퓨터에 있는 한글 글꼴(맥: Apple SD Gothic Neo, 리눅스: Noto Sans CJK).
- 잘라 낸(자르기) 그림은 잘린 대로. 묶은 도형 안의 글상자도 읽는다.
"""
from __future__ import annotations

import io
import posixpath
import re
import zipfile
from functools import lru_cache
from xml.etree import ElementTree as ET

NS = {
    "xdr": "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "rel": "http://schemas.openxmlformats.org/package/2006/relationships",
}
EMU_PT = 12700
# Calibri 글자 폭 (1000 = 1em, 공백 ~ '~')
_CAL = {
    False: [226, 326, 401, 498, 507, 715, 682, 221, 303, 303, 498, 498, 250, 306, 252, 386, 507, 507, 507, 507, 507, 507, 507, 507, 507, 507,
            268, 268, 498, 498, 498, 463, 894, 579, 544, 533, 615, 488, 459, 631, 623, 252, 319, 520, 420, 855, 646, 662, 517, 673, 543, 459,
            487, 642, 567, 890, 519, 487, 468, 307, 386, 307, 498, 498, 291, 479, 525, 423, 525, 498, 305, 471, 525, 230, 239, 455, 230, 799,
            525, 527, 525, 525, 349, 391, 335, 525, 452, 715, 433, 453, 395, 314, 460, 314, 498],
    True: [226, 326, 438, 498, 507, 729, 705, 233, 312, 312, 498, 498, 258, 306, 267, 430, 507, 507, 507, 507, 507, 507, 507, 507, 507, 507,
           276, 276, 498, 498, 498, 463, 898, 606, 561, 529, 630, 488, 459, 637, 631, 267, 331, 547, 423, 874, 659, 676, 532, 686, 563, 473,
           495, 653, 591, 906, 551, 520, 478, 325, 430, 325, 498, 498, 300, 494, 537, 418, 537, 503, 316, 474, 537, 246, 255, 480, 246, 813,
           537, 538, 537, 537, 355, 399, 347, 537, 473, 745, 459, 474, 397, 344, 475, 344, 498],
}
_MONO_KO = ("굴림", "돋움", "바탕", "궁서", "gulim", "dotum", "batang", "gungsuh")

_FONT_FILES = [
    # 맥
    ("/System/Library/Fonts/AppleSDGothicNeo.ttc", "ko"),
    ("/System/Library/Fonts/Supplemental/AppleGothic.ttf", "ko"),
    ("/System/Library/Fonts/Supplemental/Arial.ttf", "latin"),
    ("/System/Library/Fonts/Supplemental/Arial Bold.ttf", "latin"),
    ("/Library/Fonts/Arial.ttf", "latin"),
    # 리눅스
    ("/usr/share/fonts/truetype/crosextra/Carlito-Regular.ttf", "latin"),
    ("/usr/share/fonts/truetype/crosextra/Carlito-Bold.ttf", "latin"),
    ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "ko"),
    ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", "ko"),
    ("/usr/share/fonts/truetype/nanum/NanumGothic.ttf", "ko"),
    ("/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf", "ko"),
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "latin"),
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "latin"),
]


@lru_cache(maxsize=None)
def _faces() -> dict:
    """{('ko'|'latin', bold): (경로, index)} — 있는 글꼴 중에서 고른다."""
    import os

    from PIL import ImageFont

    out: dict = {}
    for path, kind in _FONT_FILES:
        if not os.path.exists(path):
            continue
        for idx in range(0, 24 if path.endswith(".ttc") else 1):
            try:
                f = ImageFont.truetype(path, 20, index=idx)
            except OSError:
                break
            fam, style = f.getname()
            if kind == "ko" and path.endswith(".ttc") and "CJK" in fam and "KR" not in fam:
                continue
            bold = bool(re.search(r"bold|heavy|black|semibold", f"{style} {path}", re.I))
            for k in ((kind, bold),) if kind == "latin" else (("ko", bold), ("latin", bold)):
                out.setdefault(k, (path, idx))
    return out


@lru_cache(maxsize=256)
def _font(kind: str, bold: bool, px: int):
    from PIL import ImageFont

    faces = _faces()
    for k in ((kind, bold), (kind, not bold), ("ko", bold), ("ko", not bold)):
        if k in faces:
            path, idx = faces[k]
            return ImageFont.truetype(path, max(px, 4), index=idx)
    return ImageFont.load_default()


def fonts_ok() -> bool:
    return any(k[0] == "ko" for k in _faces())


# ── XML 읽기 ──────────────────────────────────────────────────────────────

def _rels(zf: zipfile.ZipFile, part: str) -> dict:
    d, n = posixpath.split(part)
    path = posixpath.join(d, "_rels", n + ".rels")
    if path not in zf.namelist():
        return {}
    root = ET.fromstring(zf.read(path))
    return {r.get("Id"): posixpath.normpath(posixpath.join(d, r.get("Target")))
            for r in root.findall("rel:Relationship", NS) if r.get("TargetMode") != "External"}


def sheet_drawings(zf: zipfile.ZipFile) -> dict[str, str]:
    """시트 이름 → drawing xml 경로"""
    wb = ET.fromstring(zf.read("xl/workbook.xml"))
    wrels = _rels(zf, "xl/workbook.xml")
    out = {}
    for sh in wb.findall("m:sheets/m:sheet", NS):
        part = wrels.get(sh.get(f"{{{NS['r']}}}id"))
        if not part or part not in zf.namelist():
            continue
        ws = ET.fromstring(zf.read(part))
        dr = ws.find("m:drawing", NS)
        if dr is None:
            continue
        target = _rels(zf, part).get(dr.get(f"{{{NS['r']}}}id"))
        if target:
            out[sh.get("name")] = target
    return out


def _theme_fonts(zf: zipfile.ZipFile) -> tuple[str, str]:
    for n in zf.namelist():
        if re.match(r"xl/theme/theme\d+\.xml$", n):
            s = zf.read(n).decode("utf8", "ignore")
            m = re.search(r"<a:minorFont>(.*?)</a:minorFont>", s, re.S)
            if m:
                lat = re.search(r'<a:latin typeface="([^"]*)"', m.group(1))
                hang = re.search(r'<a:font script="Hang" typeface="([^"]*)"', m.group(1))
                return (lat.group(1) if lat else "Calibri"), (hang.group(1) if hang else "맑은 고딕")
    return "Calibri", "맑은 고딕"


def _xfrm(el, parent=None):
    """(x, y, w, h) EMU, 묶은 도형이면 바깥 좌표로 바꿔서."""
    x = el.find("a:xfrm", NS)
    if x is None:
        return None
    off, ext = x.find("a:off", NS), x.find("a:ext", NS)
    if off is None or ext is None:
        return None
    box = [int(off.get("x")), int(off.get("y")), int(ext.get("cx")), int(ext.get("cy"))]
    if parent:
        box = parent(box)
    return tuple(box)


def _group_map(grpsppr, parent):
    x = grpsppr.find("a:xfrm", NS)
    if x is None:
        return parent
    off, ext, choff, chext = (x.find(f"a:{t}", NS) for t in ("off", "ext", "chOff", "chExt"))
    if None in (off, ext, choff, chext):
        return parent
    ox, oy, ew, eh = int(off.get("x")), int(off.get("y")), int(ext.get("cx")), int(ext.get("cy"))
    cx, cy, cw, ch = int(choff.get("x")), int(choff.get("y")), int(chext.get("cx")) or 1, int(chext.get("cy")) or 1

    def f(b):
        b = [ox + (b[0] - cx) * ew / cw, oy + (b[1] - cy) * eh / ch, b[2] * ew / cw, b[3] * eh / ch]
        return parent(b) if parent else b
    return f


def _anchor_cell(anchor) -> tuple[int, int]:
    fr = anchor.find("xdr:from", NS)
    if fr is None:
        return 0, 0
    return int(fr.findtext("xdr:row", "0", NS)) + 1, int(fr.findtext("xdr:col", "0", NS)) + 1


def _color(rpr) -> tuple[int, int, int]:
    if rpr is not None:
        c = rpr.find("a:solidFill/a:srgbClr", NS)
        if c is not None and re.fullmatch(r"[0-9A-Fa-f]{6}", c.get("val") or ""):
            v = c.get("val")
            return int(v[:2], 16), int(v[2:4], 16), int(v[4:], 16)
    return 0, 0, 0


def _text_shape(sp, box, cell, theme) -> dict | None:
    tx = sp.find("xdr:txBody", NS)
    if tx is None:
        return None
    body = tx.find("a:bodyPr", NS)
    b = body.attrib if body is not None else {}
    paras = []
    for p in tx.findall("a:p", NS):
        ppr = p.find("a:pPr", NS)
        algn = ppr.get("algn") if ppr is not None else None
        defsz = None
        end = p.find("a:endParaRPr", NS)
        runs = []
        for r in p:
            tag = r.tag.split("}")[1]
            if tag not in ("r", "br", "fld"):
                continue
            if tag == "br":
                runs.append({"br": True})
                continue
            rpr = r.find("a:rPr", NS)
            t = r.findtext("a:t", "", NS)
            sz = (int(rpr.get("sz")) / 100 if rpr is not None and rpr.get("sz") else None)
            bold = rpr is not None and rpr.get("b") == "1"
            lat = rpr.find("a:latin", NS) if rpr is not None else None
            ea = rpr.find("a:ea", NS) if rpr is not None else None
            latf = (lat.get("typeface") if lat is not None else None) or "+mn-lt"
            eaf = (ea.get("typeface") if ea is not None else None) or "+mn-ea"
            latf = theme[0] if latf.startswith("+") else latf
            eaf = theme[1] if eaf.startswith("+") else eaf
            runs.append({"t": t, "sz": sz, "b": bold, "lat": latf, "ea": eaf, "color": _color(rpr)})
            defsz = defsz or sz
        if end is not None and end.get("sz"):
            defsz = defsz or int(end.get("sz")) / 100
        for rr in runs:
            if not rr.get("br") and rr["sz"] is None:
                rr["sz"] = defsz or 11
        paras.append({"algn": algn or "l", "runs": runs, "sz": defsz or 11})
    if not any(rr.get("t", "").strip() for p in paras for rr in p["runs"]):
        return None
    ins = {k: int(b.get(k, d)) for k, d in (("lIns", 91440), ("tIns", 45720), ("rIns", 91440), ("bIns", 45720))}
    return {"kind": "text", "box": box, "cell": cell, "paras": paras, "anchor": b.get("anchor", "t"),
            "wrap": b.get("wrap", "square") != "none", **ins}


def read_drawing(zf: zipfile.ZipFile, part: str) -> list[dict]:
    """그림({kind:'pic', box, cell, data, crop})과 글상자({kind:'text', ...}) 목록."""
    root = ET.fromstring(zf.read(part))
    rels = _rels(zf, part)
    theme = _theme_fonts(zf)
    out: list[dict] = []

    def walk(el, cell, parent):
        for ch in el:
            tag = ch.tag.split("}")[1]
            if tag == "pic":
                box = _xfrm(ch.find("xdr:spPr", NS), parent)
                blip = ch.find("xdr:blipFill/a:blip", NS)
                rid = blip.get(f"{{{NS['r']}}}embed") if blip is not None else None
                target = rels.get(rid)
                if not target or target not in zf.namelist():
                    continue
                src = ch.find("xdr:blipFill/a:srcRect", NS)
                crop = tuple(int(src.get(k, 0)) / 100000 for k in ("l", "t", "r", "b")) if src is not None else (0, 0, 0, 0)
                out.append({"kind": "pic", "box": box, "cell": cell, "data": zf.read(target), "crop": crop})
            elif tag == "sp":
                box = _xfrm(ch.find("xdr:spPr", NS), parent)
                if box:
                    t = _text_shape(ch, box, cell, theme)
                    if t:
                        out.append(t)
            elif tag == "grpSp":
                walk(ch, cell, _group_map(ch.find("xdr:grpSpPr", NS), parent))

    for anchor in root:
        walk(anchor, _anchor_cell(anchor), None)
    return out


# ── 글자 폭 (엑셀 글꼴 기준) ────────────────────────────────────────────

def _adv(ch: str, run: dict) -> float:
    """글자 한 자의 폭 (em)."""
    o = ord(ch)
    if o < 128:
        face = run["lat"].lower()
        if any(k in face for k in _MONO_KO):
            return 0.5
        if 32 <= o <= 126:
            w = _CAL[run["b"]][o - 32] / 1000
            return w if "calibri" in face else w * 1.1
        return 0.25
    face = run["ea"].lower()
    if any(k in face for k in _MONO_KO):
        return 1.0
    return 0.92


def _lines(sh: dict, maxw: float) -> list[tuple[str, list]]:
    """문단 → 줄 [(algn, [(글자, run), ...])] (자동 줄바꿈 포함). 폭 단위 pt."""
    lines = []
    for p in sh["paras"]:
        cur: list = []
        width = 0.0
        last_space = -1
        for run in p["runs"]:
            if run.get("br"):
                lines.append((p["algn"], cur, p["sz"]))
                cur, width, last_space = [], 0.0, -1
                continue
            for c in run["t"]:
                w = _adv(c, run) * run["sz"]
                if sh["wrap"] and maxw > 0 and width + w > maxw and cur and c != " ":
                    if last_space >= 0:
                        nxt = cur[last_space + 1:]
                        lines.append((p["algn"], cur[:last_space], p["sz"]))
                        cur = nxt
                    else:
                        lines.append((p["algn"], cur, p["sz"]))
                        cur = []
                    width = sum(_adv(x, r) * r["sz"] for x, r in cur)
                    last_space = -1
                if c == " ":
                    last_space = len(cur)
                cur.append((c, run))
                width += w
        lines.append((p["algn"], cur, p["sz"]))
    return lines


# ── 그리기 ────────────────────────────────────────────────────────────────

def _near(pic: dict, sh: dict) -> bool:
    px, py, pw, ph = pic["box"]
    x, y, w, h = sh["box"]
    ex, ey = pw * 0.6, ph * 0.5
    return x < px + pw + ex and x + w > px - ex and y < py + ph + ey and y + h > py - ey


def compose(pic: dict, shapes: list[dict]) -> bytes | None:
    """그림 + 가까운 글상자 → PNG. 더할 것이 없으면 None."""
    from PIL import Image, ImageDraw

    texts = [s for s in shapes if s["kind"] == "text" and pic.get("box") and _near(pic, s)]
    crop = pic.get("crop") or (0, 0, 0, 0)
    if not texts and not any(crop):
        return None
    if not pic.get("box") or (texts and not fonts_ok()):
        return None
    img = Image.open(io.BytesIO(pic["data"]))
    img.load()
    img = img.convert("RGBA") if img.mode in ("P", "LA", "RGBA") else img.convert("RGB")
    W, H = img.size
    l, t, r, b = crop
    if any(crop):
        img = img.crop((int(W * l), int(H * t), max(int(W * (1 - r)), int(W * l) + 1), max(int(H * (1 - b)), int(H * t) + 1)))
    px, py, pw, ph = pic["box"]
    # 화면 배율: 그림 원래 해상도, 그래도 1pt = 2.2px 보다는 크게 (글씨가 뭉개지지 않게), 너무 크지 않게
    scale = max(img.width / max(pw, 1), 2.2 / EMU_PT)
    x0 = min([px] + [s["box"][0] for s in texts])
    y0 = min([py] + [s["box"][1] for s in texts])
    x1 = max([px + pw] + [s["box"][0] + s["box"][2] for s in texts])
    y1 = max([py + ph] + [s["box"][1] + s["box"][3] for s in texts])
    if (x1 - x0) * scale > 3200:
        scale = 3200 / (x1 - x0)
    cw, chh = int((x1 - x0) * scale) + 1, int((y1 - y0) * scale) + 1
    canvas = Image.new("RGB", (cw, chh), "white")
    pimg = img.resize((max(int(pw * scale), 1), max(int(ph * scale), 1)), Image.LANCZOS)
    canvas.paste(pimg, (int((px - x0) * scale), int((py - y0) * scale)), pimg if pimg.mode == "RGBA" else None)
    draw = ImageDraw.Draw(canvas)
    pt = EMU_PT * scale  # 1pt 당 픽셀
    for s in texts:
        bx, by, bw, bh = s["box"]
        left, top = (bx + s["lIns"] - x0) * scale, (by + s["tIns"] - y0) * scale
        inner_w = (bw - s["lIns"] - s["rIns"]) * scale
        inner_h = (bh - s["tIns"] - s["bIns"]) * scale
        lines = _lines(s, inner_w / pt)
        heights = [1.2 * max([r["sz"] for _, r in ln] or [sz]) * pt for _, ln, sz in lines]
        total = sum(heights)
        y = top + {"ctr": (inner_h - total) / 2, "b": inner_h - total}.get(s["anchor"], 0)
        clip = (int((bx - x0) * scale), int((by - y0) * scale), int((bx + bw - x0) * scale), int((by + bh - y0) * scale))
        layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        ld = ImageDraw.Draw(layer)
        for (algn, ln, _), lh in zip(lines, heights):
            widths = [_adv(c, r) * r["sz"] * pt for c, r in ln]
            lw = sum(widths)
            x = left + {"ctr": (inner_w - lw) / 2, "r": inner_w - lw}.get(algn, 0)
            base = y + lh * 0.82
            for (c, r), w in zip(ln, widths):
                if c.strip():
                    f = _font("latin" if ord(c) < 128 else "ko", r["b"], int(round(r["sz"] * pt)))
                    gw = f.getlength(c)
                    ld.text((x + (w - gw) / 2, base), c, font=f, fill=(*r["color"], 255), anchor="ls")
                x += w
            y += lh
        mask = Image.new("L", canvas.size, 0)
        ImageDraw.Draw(mask).rectangle(clip, fill=255)
        from PIL import ImageChops

        layer.putalpha(ImageChops.multiply(layer.getchannel("A"), mask))
        canvas.paste(layer, (0, 0), layer)
    # 바깥 흰 여백은 잘라 낸다 (그림은 그대로)
    from PIL import ImageOps

    inv = ImageOps.invert(canvas.convert("L"))
    bbox = inv.point(lambda v: 255 if v > 24 else 0).getbbox()
    if bbox:
        pad = int(6 * pt)
        canvas = canvas.crop((max(bbox[0] - pad, 0), max(bbox[1] - pad, 0), min(bbox[2] + pad, cw), min(bbox[3] + pad, chh)))
    out = io.BytesIO()
    canvas.save(out, "PNG")
    return out.getvalue()


def sheet_images(path: str, edges: dict[str, int | None] | None = None) -> dict[str, list[dict]]:
    """시트 이름 → [{data, row, col, labeled}] (글상자를 얹은 그림). 읽을 수 없으면 빈 dict.
    edges: 시트별 성적서 오른쪽 끝 열 — 그 밖에 남은 글상자(작업용 메모)는 얹지 않는다."""
    out: dict[str, list[dict]] = {}
    try:
        zf = zipfile.ZipFile(path)
        drawings = sheet_drawings(zf)
    except (zipfile.BadZipFile, KeyError, ET.ParseError):
        return out
    for name, part in drawings.items():
        try:
            items = read_drawing(zf, part)
        except (KeyError, ET.ParseError, ValueError):
            continue
        edge = (edges or {}).get(name)
        texts = [s for s in items if s["kind"] == "text" and (not edge or s["cell"][1] <= edge)]
        ims = []
        for p in (s for s in items if s["kind"] == "pic"):
            data, labeled = p["data"], False
            try:
                comp = compose(p, texts)
            except Exception:  # noqa: BLE001 — 그리기에 실패하면 원래 그림
                comp = None
            if comp:
                data, labeled = comp, True
            ims.append({"data": data, "row": p["cell"][0], "col": p["cell"][1], "labeled": labeled})
        out[name] = ims
    return out
