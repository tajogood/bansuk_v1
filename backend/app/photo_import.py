"""부검 사진 주석 자료(사진 + review.jsonl)를 '부검 사진 태깅'으로 한꺼번에 가져온다.

    python -m app.photo_import <주석 폴더> [--consultancy 이름] [--apply]

주석 폴더 (고객 자료라 저장소에 넣지 않는다):
    review.jsonl       사진마다 한 줄: id(C0001), image(주석 폴더 기준 상대 경로), width·height(EXIF 방향 적용 후),
                       source_group, scene_link, organs[{id,label,polygon}], findings[{id,organ_id,label,polygon}],
                       observation, limitations, filename_hints, aliases, sha256
    splits/index.csv   (있으면) id → train | val | test

- 좌표는 픽셀이라 사진 크기로 나눠 비율(0~1)로 바꾼다. 저장한 사진의 가로세로 비율이 기록과 다르면 영역을 넣지 않는다.
- 가져온 영역은 '확인 전'(점선)으로 넣는다. 수의사가 보고 맞으면 확인, 틀리면 고쳐서 완료한다.
- 장기·구조 이름은 그대로 label 에 두고, 학습용 장기 분류(organ)는 ORGAN_OF 로 고른다. 소견 부위는 놓인 장기 영역에 잇는다.
- 장기도 소견도 없는 사진(식별용·외관 등)은 '건너뜀'으로 넣는다 (화면에서 다시 할 일로 돌릴 수 있다).
- 같은 사진(같은 파일 내용)이 이미 있으면: 이미 가져온 것은 건너뛰고, 직접 올린 사진은 수의사가 확인한 영역이 없을 때만 채운다.
- --apply 가 없으면 바꾸지 않고 무엇을 할지만 보여 준다. 여러 번 실행해도 안전하다.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import sys
from collections import Counter
from pathlib import Path

from PIL import Image, ImageOps

from .db import SessionLocal
from .models import CasePhoto, Consultancy, PhotoRegion
from .storage import save_photo
from .vision.labels import ORGANS

# 주석 자료의 장기·구조 이름 → 학습용 장기 분류 (없는 이름은 other, 화면에서 고칠 수 있다)
ORGAN_OF = {
    "장관": "intestine", "소화관절개면": "intestine",
    "간": "liver", "담낭": "gallbladder", "담낭추정": "gallbladder",
    "난포": "ovary", "난포군": "ovary", "난관추정부": "ovary",
    "비장": "spleen", "폐": "lung", "심장": "heart", "신장": "kidney", "근위": "gizzard", "기관": "trachea",
    "구강·인두부": "oral", "구강": "oral", "구강점막": "oral", "후두구": "oral", "혀": "oral", "인후부": "oral",
    "복강지방": "fat", "지방조직": "fat",
    "흉강": "thorax", "흉강내막": "thorax",
    "발바닥피하조직": "leg_joint", "발바닥절개면": "leg_joint", "발가락": "leg_joint", "다리관절주변조직": "leg_joint",
    "관절부": "leg_joint",
    "복강내_막성조직": "abdomen", "복강": "abdomen", "복벽": "abdomen", "장간막": "abdomen",
    "근육": "muscle", "가슴근육": "muscle", "흉골능선": "muscle",
    "피하조직": "skin_comb",
}


def _ratio(poly: list, w: int, h: int) -> list[list[float]]:
    return [[round(min(1.0, max(0.0, x / w)), 4), round(min(1.0, max(0.0, y / h)), 4)] for x, y in poly]


def run(folder: str, consultancy: str | None, apply: bool) -> int:
    root = Path(folder)
    rows = [json.loads(ln) for ln in (root / "review.jsonl").read_text(encoding="utf-8").splitlines() if ln.strip()]
    split: dict[str, str] = {}
    idx = root / "splits" / "index.csv"
    if idx.exists():
        with idx.open(encoding="utf-8-sig") as f:
            split = {r["id"]: r["split"] for r in csv.DictReader(f)}
    name = root.name
    db = SessionLocal()
    try:
        c = (db.query(Consultancy).filter(Consultancy.name == consultancy).first() if consultancy
             else db.query(Consultancy).order_by(Consultancy.id).first())
        if not c:
            print("컨설팅사를 찾지 못했습니다. 있는 컨설팅사:", [x.name for x in db.query(Consultancy).order_by(Consultancy.id)])
            return 1
        print(f"컨설팅사: {c.name} / 자료: {name} / 사진 {len(rows)}장 / 분할 {len(split)}장")
        n = Counter()
        unknown = Counter()
        for row in rows:
            path = (root / row["image"]).resolve()
            if not path.exists():
                n["파일 없음"] += 1
                print("  파일 없음:", row["id"], row["image"])
                continue
            data = path.read_bytes()
            sha = hashlib.sha256(data).hexdigest()
            if row.get("sha256") and row["sha256"] != sha:
                n["파일 내용 다름"] += 1
                print("  파일 내용이 기록과 다름:", row["id"], path.name)
                continue
            has_regions = bool(row.get("organs") or row.get("findings"))
            p = db.query(CasePhoto).filter(CasePhoto.sha256 == sha, CasePhoto.consultancy_id == c.id).first()
            if p is not None and p.ext_id:
                n["이미 가져옴"] += 1
                continue
            if p is not None and db.query(PhotoRegion.id).filter(PhotoRegion.photo_id == p.id, PhotoRegion.status == "confirmed").first():
                n["직접 태깅한 사진 (설명만 채움)"] += 1
                if apply:
                    p.ext_id = row["id"]
                    p.observation = p.observation or row.get("observation")
                    p.limitations = p.limitations or row.get("limitations")
                continue
            for o in row.get("organs", []):
                if o["label"] not in ORGAN_OF:
                    unknown[o["label"]] += 1
            n["새로 넣음" if p is None else "올려 둔 사진에 주석 붙임"] += 1
            n["영역"] += len(row.get("organs", [])) + len(row.get("findings", []))
            if not has_regions:
                n["건너뜀으로 (장기 없음)"] += 1
            if not apply:
                continue
            # 기록의 가로세로(EXIF 방향 적용 후)와 저장할 사진이 같은 방향인지
            img = ImageOps.exif_transpose(Image.open(io.BytesIO(data)))
            w, h = row["width"], row["height"]
            same = abs(img.width / img.height - w / h) < 0.01
            if not same:
                print("  사진 방향이 기록과 달라 영역을 넣지 않음:", row["id"])
                n["방향 다름 (영역 뺌)"] += 1
            if p is None:
                info = save_photo("archive", data)
                p = CasePhoto(case_id=None, source="archive", farm_id=None, consultancy_id=c.id, stage="archive",
                              caption=Path(row["image"]).name[:200], **info)
                db.add(p)
            p.ext_id = row["id"]
            p.observation = row.get("observation") or None
            p.limitations = row.get("limitations") or None
            p.dataset = {
                "name": name, "source_group": row.get("source_group"), "scene_link": row.get("scene_link"),
                "split": split.get(row["id"]), "coverage": row.get("coverage"),
                "filename_hints": row.get("filename_hints") or [],
                "files": [Path(row["image"]).name, *(row.get("aliases") or [])],
                "vet_verified": bool(row.get("vet_verified")),
            }
            if not has_regions:
                p.label_status = "skip"
                p.label_note = "주석 자료에서 학습 후보로 쓰지 않은 사진"
            db.flush()
            if not (has_regions and same):
                continue
            organ_rows: dict[str, PhotoRegion] = {}
            for o in row.get("organs", []):
                r = PhotoRegion(photo_id=p.id, kind="organ", label=o["label"][:60], organ=ORGAN_OF.get(o["label"], "other"),
                                lesions=[], points=_ratio(o["polygon"], w, h), source="import", status="suggested", model=name[:60])
                db.add(r)
                organ_rows[o["id"]] = r
            db.flush()
            for f in row.get("findings", []):
                par = organ_rows.get(f.get("organ_id"))
                db.add(PhotoRegion(photo_id=p.id, kind="finding", label=f["label"][:60], organ=par.organ if par else "other",
                                   parent_id=par.id if par else None, lesions=[], points=_ratio(f["polygon"], w, h),
                                   source="import", status="suggested", model=name[:60]))
            db.flush()
        assert all(v in ORGANS for v in ORGAN_OF.values())
        for k, v in n.items():
            print(f"  {k}: {v}")
        if unknown:
            print("  장기 분류를 정하지 못한 이름 (기타로 넣음):", dict(unknown))
        if apply:
            db.commit()
            print("반영했습니다")
        else:
            print("확인만 했습니다. 반영하려면 --apply")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    args = sys.argv[1:]
    if not args:
        print(__doc__)
        sys.exit(2)
    cons = None
    if "--consultancy" in args:
        i = args.index("--consultancy")
        cons = args[i + 1]
        del args[i:i + 2]
    sys.exit(run(args[0], cons, "--apply" in args))
