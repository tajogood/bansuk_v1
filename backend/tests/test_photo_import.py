"""부검 사진 주석 자료 가져오기와 소견 부위·학습용 설명 고치기."""
import io
import json
import os
import zipfile

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from PIL import Image  # noqa: E402

from app import photo_import  # noqa: E402
from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import CasePhoto, Consultancy, PhotoRegion  # noqa: E402
from tests.helpers import em, make_user  # noqa: E402


def jpg(w=600, h=800) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (w, h), (150, 60, 70)).save(buf, "JPEG")
    return buf.getvalue()


@pytest.fixture()
def client():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    with TestClient(app) as c:
        db = SessionLocal()
        co = Consultancy(name="시험 컨설팅")
        db.add(co)
        db.flush()
        v = make_user("수의", "01011111111", "bansuk_vet")
        v.consultancy_id = co.id
        db.add(v)
        db.commit()
        db.close()
        c.h = {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em("01011111111"), "pin": "1234"}).json()["token"]}
        yield c


def make_folder(tmp_path):
    root = tmp_path / "주석"
    (root / "splits").mkdir(parents=True)
    a, b = jpg(), jpg(700, 500)
    (tmp_path / "간 사진 (1).jpg").write_bytes(a)
    (tmp_path / "장갑.jpg").write_bytes(b)
    import hashlib
    rows = [
        {"id": "C0001", "image": "../간 사진 (1).jpg", "width": 600, "height": 800, "source_group": "G01", "scene_link": None,
         "vet_verified": False, "coverage": "partial",
         "organs": [{"id": "a", "label": "간", "polygon": [[60, 80], [300, 80], [300, 400], [60, 400]]},
                    {"id": "b", "label": "결절상조직", "polygon": [[400, 500], [500, 500], [500, 600]]}],
         "findings": [{"id": "f1", "organ_id": "a", "label": "원형암적색반", "polygon": [[100, 100], [150, 100], [150, 160]]}],
         "observation": "두 간엽 중 오른쪽이 밝다.", "limitations": "반사광이 겹친다.", "filename_hints": ["콕시듐"],
         "aliases": ["간 사진 (2).jpg"], "sha256": hashlib.sha256(a).hexdigest()},
        {"id": "C0002", "image": "../장갑.jpg", "width": 700, "height": 500, "source_group": "G01", "scene_link": None,
         "organs": [], "findings": [], "observation": "식별용 사진", "limitations": "", "sha256": hashlib.sha256(b).hexdigest()},
    ]
    (root / "review.jsonl").write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows), encoding="utf-8")
    (root / "splits" / "index.csv").write_text("id,split\nC0001,val\n", encoding="utf-8")
    return root


def test_import_review_and_export(client, tmp_path):
    root = make_folder(tmp_path)
    assert photo_import.run(str(root), "시험 컨설팅", apply=False) == 0
    db = SessionLocal()
    assert db.query(CasePhoto).count() == 0  # 확인만
    assert photo_import.run(str(root), "시험 컨설팅", apply=True) == 0
    assert photo_import.run(str(root), "시험 컨설팅", apply=True) == 0  # 두 번 돌려도 그대로
    p1 = db.query(CasePhoto).filter_by(ext_id="C0001").one()
    p2 = db.query(CasePhoto).filter_by(ext_id="C0002").one()
    assert p1.label_status == "todo" and p2.label_status == "skip"
    assert p1.dataset["split"] == "val" and p1.dataset["filename_hints"] == ["콕시듐"]
    regs = db.query(PhotoRegion).filter_by(photo_id=p1.id).all()
    assert len(regs) == 3 and all(r.status == "suggested" and r.source == "import" for r in regs)
    liver = next(r for r in regs if r.label == "간")
    other = next(r for r in regs if r.label == "결절상조직")
    spot = next(r for r in regs if r.kind == "finding")
    assert liver.organ == "liver" and other.organ == "other"
    assert spot.parent_id == liver.id and spot.organ == "liver"
    assert liver.points[0] == [0.1, 0.1] and liver.points[2] == [0.5, 0.5]  # 픽셀 → 비율
    pid = p1.id
    db.close()

    c = client
    g = c.get(f"/api/labeling/photos/{pid}?queue=suggested", headers=c.h).json()
    assert g["ext_id"] == "C0001" and g["observation"].startswith("두 간엽")
    assert "원형암적색반" in g["label_suggestions"]["finding"]
    found = c.get("/api/labeling/photos?status=suggested&q=암적색", headers=c.h).json()
    assert [x["ext_id"] for x in found["items"]] == ["C0001"]
    # 확인 전 표시가 남아 있으면 완료할 수 없다
    body = {"regions": g["regions"], "diseases": [], "normal": False, "note": None, "status": "done"}
    assert c.put(f"/api/labeling/photos/{pid}", headers=c.h, json=body).status_code == 400
    # 수의사: 좌표를 고치고, 소견 이름을 바꾸고, 설명을 고친 뒤 확인
    regions = []
    for r in g["regions"]:
        r = {**r, "key": f"r{r['id']}", "status": "confirmed"}
        if r["kind"] == "finding":
            r["label"] = "원형적색반"
            r["points"] = [[0.2, 0.2], [0.3, 0.2], [0.3, 0.3]]
        regions.append(r)
    # 새 소견 부위를 그려 장기에 잇는다
    liver_key = next(r["key"] for r in regions if r["label"] == "간")
    regions.append({"key": "n1", "kind": "finding", "label": "황색과립군", "organ": "liver", "lesions": [],
                    "points": [[0.15, 0.3], [0.25, 0.3], [0.2, 0.4]], "status": "confirmed", "parent_key": liver_key})
    body = {"regions": regions, "diseases": ["coccidiosis"], "normal": False, "note": None, "status": "done",
            "observation": "왼쪽 엽 가운데 암적색 반점.", "limitations": "반사광"}
    r = c.put(f"/api/labeling/photos/{pid}", headers=c.h, json=body)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["observation"] == "왼쪽 엽 가운데 암적색 반점." and out["status"] == "done"
    fs = [x for x in out["regions"] if x["kind"] == "finding"]
    liver_id = next(x["id"] for x in out["regions"] if x["label"] == "간")
    assert {x["label"] for x in fs} == {"원형적색반", "황색과립군"}
    assert all(x["parent_key"] == f"r{liver_id}" for x in fs)
    # 장기 영역을 지우면 그 위 소견은 장기 없음으로 남는다
    body["regions"] = [{**x, "key": f"r{x['id']}"} for x in out["regions"] if x["label"] != "간"]
    out = c.put(f"/api/labeling/photos/{pid}", headers=c.h, json=body).json()
    assert all(x["parent_key"] is None for x in out["regions"] if x["kind"] == "finding")
    # 학습 데이터: coco 에는 장기만, dataset.json 에 소견·설명·분할
    z = zipfile.ZipFile(io.BytesIO(c.get("/api/labeling/export.zip", headers=c.h).content))
    ds = json.loads(z.read("dataset.json"))
    img = ds["images"][0]
    assert img["observation"] == "왼쪽 엽 가운데 암적색 반점." and img["split"] == "val" and img["group"] == "G01"
    assert {x["kind"] for x in img["regions"]} == {"organ", "finding"}
    coco = json.loads(z.read("coco.json"))
    assert len(coco["annotations"]) == 1  # 결절상조직(기타) 장기 하나


def test_region_condition_normal_abnormal(client):
    """장기 영역마다 정상·비정상: 직접 고른 값, 소견을 고르면 비정상, '이상 없음'만이면 정상. 장기별 개수에 반영."""
    c = client
    assert c.post("/api/labeling/upload", headers=c.h, files=[("files", ("a.jpg", jpg(), "image/jpeg"))]).status_code == 200
    pid = c.get("/api/labeling/photos", headers=c.h).json()["items"][0]["id"]
    sq = [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]]
    body = {"regions": [
        {"organ": "liver", "points": sq, "condition": "normal"},
        {"organ": "liver", "points": sq, "lesions": ["hemorrhage"], "condition": "normal"},  # 소견이 있으면 비정상
        {"organ": "ovary", "points": sq, "lesions": ["normal"]},  # 이상 없음 → 정상
        {"organ": "ovary", "points": sq},  # 판단 전
    ], "diseases": [], "normal": False, "status": "done", "observation": "고친 관찰", "limitations": "고친 한계"}
    assert c.put(f"/api/labeling/photos/{pid}", headers=c.h, json=body).status_code == 200
    got = c.get(f"/api/labeling/photos/{pid}", headers=c.h).json()
    assert [r["condition"] for r in got["regions"]] == ["normal", "abnormal", "normal", None]
    assert got["observation"] == "고친 관찰" and got["limitations"] == "고친 한계"
    org = {o["organ"]: o for o in c.get("/api/labeling/summary", headers=c.h).json()["organs"]}
    assert (org["liver"]["normal"], org["liver"]["abnormal"]) == (1, 1)
    assert (org["ovary"]["normal"], org["ovary"]["unknown"]) == (1, 1)
    bad = {**body, "regions": [{"organ": "liver", "points": sq, "condition": "maybe"}]}
    assert c.put(f"/api/labeling/photos/{pid}", headers=c.h, json=bad).status_code == 400
