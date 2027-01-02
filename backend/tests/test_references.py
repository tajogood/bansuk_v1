"""비교 기준: 출처 있는 DB 기준만 쓰고, 없으면 비교하지 않는다. 코드에 기준표 숫자를 두지 않는다."""
import ast
import datetime as dt
import glob
import io
import os

os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import DailyRecord, Farm, Flock, FlockLocation, House, ReferenceSet  # noqa: E402
from app.services.advice import evaluate  # noqa: E402
from app.services.farmops import briefing  # noqa: E402
from app.services.reference_data import compute  # noqa: E402
from app.services.references import resolver, standard  # noqa: E402
from app.services.vaccines import local_today  # noqa: E402
from tests.helpers import make_user, em  # noqa: E402

T = local_today()


def _farm(db, name, n_flocks, lay_eggs):
    f = Farm(name=name)
    db.add(f)
    db.flush()
    for i in range(n_flocks):
        h = House(farm_id=f.id, name=f"{i + 1}동", kind="laying")
        db.add(h)
        db.flush()
        fl = Flock(farm_id=f.id, placed_on=T - dt.timedelta(days=200 + i * 3), placed_count=10000, breed="시험브라운")
        db.add(fl)
        db.flush()
        db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=fl.placed_on, start_count=10000))
        for d in range(60, 0, -1):
            db.add(DailyRecord(farm_id=f.id, house_id=h.id, flock_id=fl.id, date=T - dt.timedelta(days=d), bird_count=10000,
                               mortality=2, egg_xl=lay_eggs + i * 100, feed_kg=1150, egg_weight=61))
    return f


@pytest.fixture()
def db():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    s = SessionLocal()
    yield s
    s.close()


def test_no_reference_means_no_comparison(db):
    f = _farm(db, "기준없는농장", 1, 9000)
    db.commit()
    b = briefing(db, f, T)
    row = next(h for h in b["houses"] if h.get("flock_id"))
    assert row["std_lay"] is None and row["std_feed_g"] is None and row["reference_id"] is None
    assert b["references"] == []
    assert not [x for x in evaluate(db, f, T)[0] if x["kind"] == "std"]


def test_data_reference_records_its_sample_and_method(db):
    _farm(db, "가농장", 2, 9000)
    f = _farm(db, "나농장", 2, 9200)
    db.commit()
    made = compute(db, None)
    assert "자체 데이터 · 전체 계군" in made and "자체 데이터 · 시험브라운" in made
    s = db.query(ReferenceSet).filter_by(kind="data", breed=None).one()
    assert s.sample_flocks == 4 and "중앙값" in s.method and "계군 3개 이상" in s.method
    flock = db.query(Flock).filter_by(farm_id=f.id).first()
    cur = resolver(db, f.id).of(flock)
    assert cur.kind == "data" and cur.breed == "시험브라운" and cur.how == "같은 품종 자체 데이터"
    wk = (T - dt.timedelta(days=5) - flock.placed_on).days // 7 + 0.5
    assert 89 < standard(cur, "lay", wk) < 93  # 네 계군(90~93%)의 가운데
    b = briefing(db, f, T)
    assert b["references"][0]["kind"] == "data" and "계군 4개" in b["references"][0]["source"]


def test_official_reference_needs_source_and_reads_template(db):
    db.add(make_user("관리자", "01000000001", "admin"))
    db.commit()
    with TestClient(app) as c:
        h = {"Authorization": "Bearer " + c.post("/api/auth/login", json={"login": em("01000000001"), "pin": "1234"}).json()["token"]}
        tpl = c.get("/api/references-template.xlsx", headers=h)
        assert tpl.status_code == 200
        import openpyxl

        wb = openpyxl.load_workbook(io.BytesIO(tpl.content))
        ws = wb.active
        head = [c.value for c in ws[1]]
        ws.delete_rows(2)
        ws.append([20 if x == "주령" else (55.0 if x == "산란율(%)" else (50.0 if x == "산란율 하한(%)" else None)) for x in head])
        ws.append([30 if x == "주령" else (95.0 if x == "산란율(%)" else (112.0 if x == "수당 사료(g/일)" else None)) for x in head])
        buf = io.BytesIO()
        wb.save(buf)
        r = c.post("/api/references/preview", headers=h, files={"file": ("std.xlsx", buf.getvalue())})
        assert r.status_code == 200, r.text
        pts = r.json()["points"]
        assert {"metric": "lay", "week": 19.5, "value": 55.0, "low": 50.0, "high": None} in pts  # 20번째 주의 가운데
        body = {"name": "시험 공식", "breed": "시험브라운", "points": pts}
        assert c.post("/api/references", headers=h, json=body).status_code == 422  # 출처 없이 등록 불가
        r = c.post("/api/references", headers=h, json={**body, "source_title": "시험 관리 가이드", "source_date": "2024-01",
                                                       "source_note": "5쪽 생산기 성적표"})
        assert r.status_code == 200, r.text
        assert r.json()["source"] == f"시험 관리 가이드 · 2024-01 발행 · {local_today():%Y-%m-%d} 받음"
        assert r.json()["retrieved_on"] == local_today().isoformat() and r.json()["created_at"]
        ids = [x["id"] for x in c.get("/api/references", headers=h).json()["references"]]
        assert r.json()["id"] in ids


def test_no_hardcoded_reference_tables_in_code():
    """주령→값 표(숫자 쌍이 길게 늘어선 목록)를 코드에 두지 않는다. 기준은 DB(ReferenceSet)에만."""
    bad = []
    for p in glob.glob("app/**/*.py", recursive=True):
        if p.endswith(("seed.py", "demo_excel.py")):
            continue
        tree = ast.parse(open(p, encoding="utf-8").read())
        for node in ast.walk(tree):
            if isinstance(node, (ast.List, ast.Tuple)) and len(node.elts) >= 6:
                pairs = [e for e in node.elts if isinstance(e, ast.Tuple) and len(e.elts) == 2
                         and all(isinstance(x, ast.Constant) and isinstance(x.value, (int, float)) for x in e.elts)]
                if len(pairs) >= 6:
                    bad.append(f"{p}:{node.lineno}")
    assert not bad, f"코드에 기준표처럼 보이는 숫자 목록: {bad}"


def test_no_prices_no_profit(db):
    """단가를 넣지 않은 농장은 수익을 계산하지 않고 빠진 단가를 알려 준다 (예시 단가로 채우지 않는다)."""
    from app.services import farmops

    f = _farm(db, "단가없는농장", 1, 9000)
    db.commit()
    e = farmops.economics(db, f.id)
    assert e.feed_price is None and e.other_cost is None and not e.egg_prices
    gaps = farmops.price_gaps(db, e)
    assert "사료 단가" in gaps and "기타 비용" in gaps
    r = db.query(DailyRecord).filter_by(farm_id=f.id).first()
    assert farmops.day_money(r, e.egg_prices, e.feed_price, e.other_cost) is None
    assert farmops.day_money(r, {"xl": 5000}, 600, 45)["revenue"] > 0
    b = briefing(db, f, T)
    assert b["money"]["farm"] is None and b["money"]["missing"]
    assert any(x["kind"] == "prices" for x in evaluate(db, f, T)[0])


def test_breeder_pdf_table_is_parsed_and_self_checked():
    """품종사 가이드 PDF 성적표: 범위 칸을 가운데·아래·위로 읽고, 누적 산란수 검산이 맞을 때만 받는다."""
    from app.services.reference_pdf import parse_pages

    lines, cum = [], 0.0
    for w in range(18, 40):
        lay = min(95.0, 10 + (w - 18) * 12)
        cum += lay * 7 / 100
        lines.append(f"{w} {lay - 1:.1f}–{lay + 1:.1f} {cum - 0.5:.1f}–{cum + 0.5:.1f} {cum - 1:.1f}–{cum:.1f} {(w - 17) * 0.1:.1f} "
                     f"1700–1800 180–200 100–110 1.0–1.2 60.0–62.0")
    page = "HY-LINE BROWN COMMERCIAL LAYERS (INTERNATIONAL STANDARDS)\nAGE % HEN-DAY ...\n" + "\n".join(lines) + "\nDECEMBER 2025"
    r = parse_pages(["cover", page], "BRN STD ENG.pdf")
    assert not r["errors"], r["errors"]
    lay = {p["week"]: p for p in r["points"] if p["metric"] == "lay"}
    assert lay[25.5] == {"metric": "lay", "week": 25.5, "value": 95.0, "low": 94.0, "high": 96.0}  # 26번째 주의 가운데
    assert r["suggest"]["source_date"] == "2025-12" and r["suggest"]["breed"] == "하이라인브라운"
    assert r["checks"]["hen_day_sum_ok"] == r["checks"]["hen_day_sum_total"]
    # 칸 순서가 다르면(검산 실패) 받지 않는다
    swapped = [" ".join([ln.split()[0], ln.split()[2], ln.split()[1], *ln.split()[3:]]) for ln in lines]
    bad = parse_pages(["AGE HEN\n" + "\n".join(swapped)], "x.pdf")
    assert bad["errors"] and not bad["points"]


def _cycle_farm(db, name, n, lay_eggs, start_days_ago):
    """출하 끝난 사이클 n개 (각 70일 기록)를 가진 농장."""
    f = Farm(name=name)
    db.add(f)
    db.flush()
    h = House(farm_id=f.id, name="1동", kind="laying")
    db.add(h)
    db.flush()
    for i in range(n):
        placed = T - dt.timedelta(days=start_days_ago + i * 400)
        fl = Flock(farm_id=f.id, placed_on=placed, placed_count=10000, status="closed", closed_on=placed + dt.timedelta(days=270))
        db.add(fl)
        db.flush()
        db.add(FlockLocation(flock_id=fl.id, house_id=h.id, from_date=placed, start_count=10000, to_date=fl.closed_on))
        for d in range(180, 250):
            db.add(DailyRecord(farm_id=f.id, house_id=h.id, flock_id=fl.id, date=placed + dt.timedelta(days=d), bird_count=10000,
                               mortality=1, egg_xl=lay_eggs + (i % 3 - 1) * 150, feed_kg=1150, egg_weight=61))
    return f


def test_farm_model_is_used_only_when_it_beats_the_shared_curve(db):
    """농장별 예측 모델: 늘 높게 나오는 농장은 모델을 쓰고, 다른 농장과 다를 게 없는 농장은 쓰지 않는다(이유를 남긴다)."""
    _cycle_farm(db, "보통농장", 6, 8800, 3000)
    good = _cycle_farm(db, "잘하는농장", 4, 9400, 3100)
    same = _cycle_farm(db, "비슷한농장", 3, 8800, 3200)
    db.commit()
    compute(db, None)
    m = db.query(ReferenceSet).filter_by(kind="model", farm_id=good.id, active=True).one()
    st = m.model_stats
    assert st["adopted"] and st["cycles"] == 4 and st["metrics"]["lay"]["mae"] < st["metrics"]["lay"]["mae_base"]
    assert "검증" in m.method
    s2 = db.query(ReferenceSet).filter_by(kind="model", farm_id=same.id).one()
    assert not s2.active and not s2.model_stats["adopted"] and s2.model_stats["why"]
    # 이 농장 계군 평가는 모델로, 농장끼리 비교는 같은 잣대(모델 제외)로
    fl = db.query(Flock).filter_by(farm_id=good.id).first()
    assert resolver(db, good.id).of(fl).kind == "model"
    assert resolver(db, good.id, farm_model=False).of(fl).kind == "data"
    # 같은 사이클이면 다음 날 다시 만들지 않는다
    compute(db, None)
    assert db.query(ReferenceSet).filter_by(kind="model", farm_id=good.id).count() == 1
