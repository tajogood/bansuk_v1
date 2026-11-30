"""백신프로그램 엔진 규칙: 규칙 데이터로 점검이 바뀌는지, 이력·검토·되돌리기·새 규칙·미리보기·추천 설정."""
from tests.test_program_engine import catalog, client  # noqa: F401


def rules(c):
    return c.get("/api/engine/rules", headers=c.h).json()


def rule(c, code):
    r = rules(c)
    return next(x for x in r["checks"] + r["suggests"] if x["code"] == code)


def check(c, items):
    return c.post("/api/programs/check", headers=c.h, json={"items": items}).json()["validation"]


def test_rule_edit_changes_check(client):  # noqa: F811
    c = client
    v = catalog(c)
    lst = rules(c)
    assert len(lst["checks"]) >= 25 and len(lst["suggests"]) == 17 and lst["settings"]["params"]["lookback_days"] == 90
    assert {t["key"] for t in lst["templates"]} >= {"age_window", "required", "min_gap", "drug_window"}
    eds = rule(c, "eds_required")
    assert eds["source"] == "manual" and eds["params"]["min_age"] == 84

    items = [{"age_days": 70, "vaccine_id": v["oil"]}]
    assert "eds_required" in {w["code"] for w in check(c, items)}
    hit = next(w for w in check(c, items) if w["code"] == "eds_required")
    assert hit["source"] == "manual" and hit["rule"] == "산란 전 EDS" and "매뉴얼" in hit["text"]

    # 기준을 63일령부터로 넓히면 70일령 EDS로 충족
    p = {**eds["params"], "min_age": 63}
    assert c.put(f"/api/engine/rules/{eds['id']}", headers=c.h, json={"params": p, "change_reason": "농장 사정"}).json()["changed"]
    assert "eds_required" not in {w["code"] for w in check(c, items)}
    assert rule(c, "eds_required")["customized"]

    # 끄기
    nd = rule(c, "nd_gap")
    two = [{"age_days": 7, "vaccine_id": v["nd"]}, {"age_days": 10, "vaccine_id": v["nd"]}]
    assert "nd_gap" in {w["code"] for w in check(c, two)}
    c.put(f"/api/engine/rules/{nd['id']}", headers=c.h, json={"enabled": False})
    assert "nd_gap" not in {w["code"] for w in check(c, two)}

    # 검토 표시 → 고치면 검토 풀림
    c.put(f"/api/engine/rules/{eds['id']}", headers=c.h, json={"review": True, "review_note": "수의사 확인"})
    assert rule(c, "eds_required")["reviewed_by"] == "수의"
    c.put(f"/api/engine/rules/{eds['id']}", headers=c.h, json={"level": "error"})
    assert rule(c, "eds_required")["reviewed_by"] is None

    hist = c.get(f"/api/engine/rules/{eds['id']}/history", headers=c.h).json()["changes"]
    assert [x["action"] for x in hist] == ["edit", "review", "edit"]
    assert hist[2]["before"]["params"]["min_age"] == 84 and hist[2]["after"]["params"]["min_age"] == 63 and hist[2]["reason"] == "농장 사정"

    # 기본값으로
    c.post(f"/api/engine/rules/{eds['id']}/reset", headers=c.h, json={})
    back = rule(c, "eds_required")
    assert back["params"]["min_age"] == 84 and back["level"] == "warn" and not back["customized"]
    assert c.delete(f"/api/engine/rules/{eds['id']}", headers=c.h).status_code == 400


def test_custom_rule_and_preview(client):  # noqa: F811
    c = client
    v = catalog(c)
    c.post("/api/programs", headers=c.h, json={"name": "가 육성", "items": [{"age_days": 7, "vaccine_id": v["ib"]}, {"age_days": 40, "vaccine_id": v["ilt"]}]})
    body = {"template": "age_window", "params": {"match": {"diseases": ["ilt"], "kind": "live_any"}, "max_age": 35}, "level": "warn",
            "title": "ILT는 35일령까지", "reason": "우리 지역은 ILT가 빨리 옵니다."}
    pv = c.post("/api/engine/rules/preview", headers=c.h, json=body).json()
    assert pv["total"] == 1 and pv["programs"][0]["hits"][0]["ages"] == [40]

    assert c.post("/api/engine/rules", headers=c.h, json={**body, "title": ""}).status_code == 400
    assert c.post("/api/engine/rules", headers=c.h, json={"template": "route", "title": "x", "params": {"match": {"diseases": ["ilt"]}}}).status_code == 400
    r = c.post("/api/engine/rules", headers=c.h, json=body).json()
    assert r["code"] == "custom_1"
    w = next(x for x in check(c, [{"age_days": 40, "vaccine_id": v["ilt"]}]) if x["code"] == "custom_1")
    assert w["source"] == "bansuk" and w["text"].endswith("우리 지역은 ILT가 빨리 옵니다.")
    assert c.delete(f"/api/engine/rules/{r['id']}", headers=c.h).json()["ok"]
    assert "custom_1" not in {x["code"] for x in rules(c)["checks"]}


def test_suggest_settings_and_permission(client):  # noqa: F811
    c = client
    r7 = rule(c, "R7")
    assert r7["params"]["to_age"] == 26
    c.put(f"/api/engine/rules/{r7['id']}", headers=c.h, json={"params": {"to_age": 24, "bogus": 1}})
    assert rule(c, "R7")["params"] == {"to_age": 24, "normal_age": 35}
    s = rules(c)["settings"]
    c.put(f"/api/engine/rules/{s['id']}", headers=c.h, json={"params": {"lookback_days": 60}})
    assert rules(c)["settings"]["params"]["lookback_days"] == 60
    assert c.put(f"/api/engine/rules/{s['id']}", headers=c.h, json={"params": {"lookback_days": "abc"}}).status_code == 400
    assert c.get("/api/engine/rules").status_code == 401
