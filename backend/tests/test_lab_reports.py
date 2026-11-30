"""성적서 엑셀 인식(ELISA·겔 PCR·qPCR) → 미리보기 → 반영, 이미지 올리기·보기·지우기, 원본 파일."""
import io
import os
import tempfile

os.environ.setdefault("STORAGE_DIR", tempfile.mkdtemp(prefix="lab_store_"))

from PIL import Image, ImageDraw  # noqa: E402

from app.lab_importers import report, sample_forms as F  # noqa: E402
from tests.test_lab import H, client  # noqa: E402,F401

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def gel_png() -> bytes:
    im = Image.new("RGB", (300, 200), (220, 220, 220))
    d = ImageDraw.Draw(im)
    for y in range(20, 180, 18):
        d.rectangle([20, y, 60, y + 4], fill=(60, 60, 60))
    d.rectangle([100, 120, 150, 128], fill=(20, 20, 20))
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def files(*named):
    return [("files", (n, F.to_bytes(wb), XLSX)) for n, wb in named]


def test_parser_reads_three_forms():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "a.xlsx")
        F.gel_pcr(image=gel_png()).save(p)
        g = report.parse(p)[0]
        assert g["form"] == "gel" and g["report_no"] == "BS26-PCR-0040" and g["age_days"] == 163 and g["disease"] == "apv"
        assert [x["sample"] for x in g["samples"]] == ["APV 양성 대조", "APV 음성 대조", "기관, 맹장편도 등"]
        assert [x["control"] for x in g["samples"]] == [True, True, False] and g["images"][0]["kind"] == "gel"
        assert str(g["placed_on"]) == "2026-04-23" and str(g["issued_on"]) == "2026-10-06"

        F.qpcr(positive=True).save(p)
        q = report.parse(p)[0]
        assert q["form"] == "qpcr" and q["samples"][1] == {"sample": "기관, 맹장편도 등", "result": "positive", "value": "22.419", "control": False}
        assert q["disease"] == "aiv"

        F.elisa().save(p)
        e = report.parse(p)[0]
        assert e["form"] == "elisa" and e["kind"] == "serology" and e["title"] == "MS ELISA 검사결과서"
        assert e["sero"] == [{"antigen": "ms_elisa", "group_label": None, "counts": [0, 0, 1, 0, 1, 1, 4, 1] + [0] * 11}]
        assert e["samples"][0]["titer"] == 3217 and e["samples"][0]["sp"] == 1.365 and e["samples"][6]["titer_group"] == 2
        assert e["elisa"]["cutoff_sp"] == 0.5 and e["elisa"]["cutoff_titer"] == 1076 and e["elisa"]["ranges"][18] == [18, 32000, None]
        assert e["house"] == "3동-1호차(봉산부화장)" and e["head_count"] is None


def test_preview_commit_images_and_replace(client):
    c, ids = client, client.ids
    v, o = H(c, "01011111111"), H(c, "01000000000")
    head = [("접수번호", "BS26 - PCR - 0040", "발행일자", "2026.10.06."), None, ("의 뢰 자", "손영호", "입 추 일", "2026.04.23."),
            ("농 장 명", "검사농장(공주)"), ("계 사 명", "4동", "일    령", "163일령"), ("의 뢰 일", "2026.10.02.", "시료채취일", "2026.10.02."),
            None, ("검사방법", "RT-PCR", "검사질병", "APV(115 bp)")]
    pv = c.post("/api/lab/import/preview", headers=v, files=files(("apv.xlsx", F.gel_pcr(head=head, image=gel_png())), ("ms.xlsx", F.elisa()),
                                                                  )).json()
    assert len(pv["items"]) == 2 and not pv["errors"]
    gel, el = pv["items"]
    assert gel["farm_id"] == ids["farm"] and gel["house_id"] == ids["house"]  # '검사농장(공주)' → 검사농장, '4동'
    assert gel["images"][0]["kind"] == "gel" and gel["images"][0]["thumb"].startswith("data:image/jpeg")
    assert el["farm_id"] is None and el["form"] == "elisa"  # 장연양계 평택농장은 없음
    # 농장을 안 고르면 거부
    assert c.post("/api/lab/import/commit", headers=v, json={"token": pv["token"], "items": [{"index": 1}]}).status_code == 400
    r = c.post("/api/lab/import/commit", headers=v, json={"token": pv["token"], "items": [
        {"index": 0, "farm_id": gel["farm_id"], "house_id": gel["house_id"]},
        {"index": 1, "farm_id": ids["farm"], "house_id": None}]}).json()
    assert len(r["created"]) == 2
    d = c.get(f"/api/lab/{r['created'][0]}", headers=v).json()
    assert d["status"] == "draft" and d["form"] == "gel" and d["title"] == "APV PCR" and d["issued_on"] == "2026-10-06"
    assert d["placed_on"] == "2026-04-23" and d["farm_label"] == "검사농장(공주)" and d["age_days"] == 163 and d["has_file"]
    assert len(d["images"]) == 1 and d["images"][0]["kind"] == "gel"
    img = c.get(d["images"][0]["url"])
    assert img.status_code == 200 and img.headers["content-type"] == "image/png"
    assert c.get(d["images"][0]["url"].replace("sig=", "sig=0")).status_code == 403
    assert c.get(f"/api/lab/{d['id']}/file", headers=v).content[:2] == b"PK"
    e = c.get(f"/api/lab/{r['created'][1]}", headers=v).json()
    assert e["kind"] == "serology" and e["sero"][0]["mean"] == 5.3 and e["samples"][3]["titer"] == 6818 and e["elisa"]["cutoff_titer"] == 1076
    assert e["house_label"] == "3동-1호차(봉산부화장)"

    # 농장은 작성 중인 결과를 못 본다 → 발행하면 본다 (원본 파일은 수의사만)
    assert c.get(f"/api/lab/{d['id']}", headers=o).status_code == 404
    c.post(f"/api/lab/{d['id']}/issue", headers=v)
    fd = c.get(f"/api/lab/{d['id']}", headers=o).json()
    assert fd["issued_on"] == "2026-10-06" and len(fd["images"]) == 1 and not fd["has_file"]
    assert c.get(f"/api/lab/{d['id']}/file", headers=o).status_code == 403

    # 같은 접수번호·검사 다시 올리기 → 중복 표시, 발행한 건 바꾸기 거부
    pv2 = c.post("/api/lab/import/preview", headers=v, files=files(("apv.xlsx", F.gel_pcr(head=head)))).json()
    assert pv2["items"][0]["duplicate"] == {"id": d["id"], "status": "issued"}
    assert c.post("/api/lab/import/commit", headers=v, json={"token": pv2["token"], "items": [
        {"index": 0, "action": "replace", "farm_id": ids["farm"]}]}).status_code == 409
    c.post(f"/api/lab/{d['id']}/unissue", headers=v)
    rr = c.post("/api/lab/import/commit", headers=v, json={"token": pv2["token"], "items": [
        {"index": 0, "action": "replace", "farm_id": ids["farm"], "house_id": ids["house"]}]}).json()
    assert rr["replaced"] == [d["id"]] and len(rr["created"]) == 1
    assert c.get(f"/api/lab/{d['id']}", headers=v).status_code == 404
    # 미리보기는 반영 뒤 사라진다
    assert c.post("/api/lab/import/commit", headers=v, json={"token": pv2["token"], "items": [{"index": 0, "farm_id": ids["farm"]}]}).status_code == 410

    # 웹에서 이미지 올리기·종류 바꾸기·지우기
    nid = rr["created"][0]
    up = c.post(f"/api/lab/{nid}/images?kind=photo", headers=v, files=[("files", ("g.png", gel_png(), "image/png"))]).json()
    assert [x["kind"] for x in up["images"]] == ["photo"]
    iid = up["images"][0]["id"]
    assert c.patch(f"/api/lab/{nid}/images/{iid}", headers=v, json={"kind": "gel", "caption": "1% 아가로스"}).json()["images"][0]["caption"] == "1% 아가로스"
    assert c.post(f"/api/lab/{nid}/images", headers=v, files=[("files", ("x.png", b"not an image", "image/png"))]).status_code == 400
    assert c.post(f"/api/lab/{nid}/images", headers=o, files=[("files", ("g.png", gel_png(), "image/png"))]).status_code == 403
    assert c.delete(f"/api/lab/{nid}/images/{iid}", headers=v).json()["images"] == []


def test_web_entry_elisa_and_bad_file(client):
    c, ids = client, client.ids
    v = H(c, "01011111111")
    body = {"kind": "serology", "form": "elisa", "farm_id": ids["farm"], "house_id": ids["house"], "title": "FAdV ELISA 검사결과서",
            "report_no": "BS26-FAdV-E0009", "method": "ELISA", "target": "FAdV (아데노바이러스)", "placed_on": "2026-08-18",
            "head_count": 30000, "elisa": {"cutoff_sp": 0.5, "cutoff_titer": 1070, "op": ">=", "ranges": [[0, 1, 1069], [1, 1070, 1998]]},
            "samples": [{"sample": "1", "result": "positive", "od": 4.45, "sp": 8.126, "titer": 23007, "titer_group": 14},
                        {"sample": "2", "result": "negative", "od": 0.393, "sp": 0.285, "titer": 578, "titer_group": 0}],
            "sero": [{"antigen": "fadv_elisa", "counts": [1] + [0] * 13 + [1]}]}
    d = c.post("/api/lab", headers=v, json=body).json()
    assert d["form"] == "elisa" and d["head_count"] == 30000 and d["samples"][0]["titer_group"] == 14 and d["elisa"]["op"] == ">="
    assert d["sero"][0]["mean"] == 7.0
    bad = c.post("/api/lab/import/preview", headers=v, files=[("files", ("a.txt", b"hello", "text/plain"))]).json()
    assert bad["items"] == [] and "엑셀" in bad["errors"][0]["error"]


def test_sero_sheet_parse_positions():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "cb.xlsx")
        F.cheongbuk().save(p)
        items = report.parse(p)
        assert [str(x["sampled_on"]) for x in items][-1].endswith("-10-28") and len(items) == 4
        first = items[0]
        assert first["form"] == "sero_table" and first["age_days"] == 112 and first["farm"] == "청북농장" and first["house"] == "2동"
        ib = [x for x in first["sero"] if x["antigen"] == "ib_elisa"]
        assert [(x["layer"], x["position"]) for x in ib] == [("1층", "front"), ("1층", "back"), ("2층", "front"), ("2층", "back")]
        assert all(x["layer"] is None and x["position"] is None for x in items[-1]["sero"])  # 합계 한 줄
        assert not any(it["warnings"] for it in items)  # 평균이 성적서와 같다
        F.jangyeon().save(p)
        j = report.parse(p)
        assert [str(x["sampled_on"]) for x in j] == ["2026-08-10", "2026-10-21"] and str(j[0]["placed_on"]) == "2026-08-10"
        assert {(x["antigen"], x["layer"], x["position"]) for x in j[0]["sero"]} >= {("nd_hi", "1호차", None), ("sg_agg", "3호차", None)}
        assert [(x["antigen"], x["position"]) for x in j[1]["sero"] if x["antigen"] == "ib_elisa"] == [("ib_elisa", "front"), ("ib_elisa", "back")]


def test_sero_sheet_import_spread_and_duplicates(client):
    c, ids = client, client.ids
    v, o = H(c, "01011111111"), H(c, "01000000000")
    pv = c.post("/api/lab/import/preview", headers=v, files=files(("cb.xlsx", F.cheongbuk()))).json()
    assert len(pv["items"]) == 4 and pv["items"][0]["form"] == "sero_table" and pv["items"][0]["has_position"]
    assert pv["items"][0]["antigens"] == ["lpai_hi", "ib_elisa", "mg_elisa", "apv_elisa"] and pv["items"][0]["layers"] == ["1층", "2층"]
    r = c.post("/api/lab/import/commit", headers=v, json={"token": pv["token"], "items": [
        {"index": it["index"], "farm_id": ids["farm"], "house_id": ids["house"]} for it in pv["items"]]}).json()
    assert len(r["created"]) == 4
    d = c.get(f"/api/lab/{r['created'][0]}", headers=v).json()
    row = next(x for x in d["sero"] if x["antigen"] == "ib_elisa" and x["position"] == "back" and x["layer"] == "1층")
    assert row["mean"] == 6.8 and row["group_label"] == "1층 뒤"
    t = c.get(f"/api/lab/titers?farm_id={ids['farm']}&house_id={ids['house']}", headers=v).json()
    mg = next(x for x in t["spread"] if x["antigen"] == "mg_elisa")
    assert [x["front"] for x in mg["dates"]] == [2.0, 1.5, 4.6, None] and [x["back"] for x in mg["dates"]] == [2.9, 2.1, 2.5, None]
    assert mg["dates"][3]["all"] == 3.4  # 10/28 합계 한 줄
    assert any(n["kind"] == "front_first" for n in mg["notes"])  # 08/24: 앞 1.5→4.6, 뒤 2.1→2.5
    apv = next(x for x in t["spread"] if x["antigen"] == "apv_elisa")
    assert apv["dates"][2]["layers"][1] == {"layer": "2층", "front": 10.3, "back": 6.5, "all": 8.4}
    # 같은 시트를 다시 올리면 채혈일마다 중복으로 알려 준다
    pv2 = c.post("/api/lab/import/preview", headers=v, files=files(("cb.xlsx", F.cheongbuk()))).json()
    assert all(it["duplicate"] and it["duplicate"]["status"] == "draft" for it in pv2["items"])
    # 농장은 발행된 것만, 앞뒤 비교도 발행된 것으로
    assert c.get(f"/api/lab/titers?farm_id={ids['farm']}&house_id={ids['house']}", headers=o).json()["spread"] == []


def test_manual_sero_with_position(client):
    c, ids = client, client.ids
    v = H(c, "01011111111")
    d = c.post("/api/lab", headers=v, json={"kind": "serology", "form": "sero_table", "farm_id": ids["farm"], "house_id": ids["house"],
                                           "sampled_on": "2026-10-21", "sero": [
                                               {"antigen": "ib_elisa", "layer": "1층", "position": "front", "counts": [0, 0, 0, 0, 0, 0, 0, 2, 2]},
                                               {"antigen": "ib_elisa", "layer": "1층", "position": "back", "counts": [0, 0, 0, 0, 2, 2]}]}).json()
    assert [(x["group_label"], x["mean"]) for x in d["sero"]] == [("1층 앞", 7.5), ("1층 뒤", 4.5)]
    t = c.get(f"/api/lab/titers?farm_id={ids['farm']}&house_id={ids['house']}", headers=v).json()
    assert t["spread"][0]["dates"][0]["gap"] == -3.0 and t["spread"][0]["notes"][0]["kind"] == "gap_front"
