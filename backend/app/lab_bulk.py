"""예전 검사 성적서 엑셀을 한꺼번에 넣는다: 검사 접수를 먼저 만들고, 그 접수에 성적서를 붙인다.

  python -m app.lab_bulk "<폴더 또는 파일>" ... --consultancy 반석 [--dry-run] [--issued]

- 같은 의뢰처 + 같은 의뢰일 + 같은 채취일의 성적서는 한 접수로 묶는다 (한 번 방문해 받아 온 시료).
- 의뢰처: 등록된 농장과 이름이 같으면(띄어쓰기만 무시) 그 농장. 연구기관(과학원·연구센터·연구소·대학 등)은 기관 의뢰처,
  그 밖에 처음 보는 이름은 '검사만 농장'으로 새로 등록한다. 부분 일치로 엉뚱한 농장에 붙이지 않는다.
- 성적서는 기본으로 '입력 완료(발행 결정 대기)'로 넣는다: 검수한 뒤 하나씩 발행한다. --issued 면 발행 상태로.
- 성적서 결과 칸의 사진만 넣는다 (아래쪽 로고·직인, 테두리 밖에 남은 작업용 사진·글씨는 뺀다).
- 이미 들어간 성적서(접수번호 또는 원본 파일·시트 + 검사·농장·계사·채취일·결과가 같은 것)는 건너뛴다:
  다시 돌려도 두 번 들어가지 않는다. 빠졌던 성적서만 들어가고, 같은 접수가 이미 있으면 그 접수에 붙는다.
- 같은 날 같은 검사가 두 번 나오면: 접수번호가 같으면 한 접수의 계사별 성적서, 다르면 계사별로 접수를 나눈다.
"""
from __future__ import annotations

import argparse
import datetime as dt
import os
import re
import sys
import unicodedata
from collections import OrderedDict

from .audit import audit
from .db import SessionLocal
from .lab_catalog import ANTIGENS
from .lab_importers.report import parse
from .models import Consultancy, Farm, House, LabClient, LabImage, LabOrder, LabSubmission, User
from .security import consultancy_scope

INSTITUTE = re.compile(r"과학원|연구센터|연구소|연구원|대학|검역|시험장|진흥원|센터$")


def _key(name: str | None) -> str:
    return re.sub(r"\s", "", name or "").lower()


def _inst_key(name: str) -> str:
    return _key(re.sub(r"^\s*국립\s*", "", name))


def _day(v) -> dt.date | None:
    if v is None or v == "":
        return None
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    try:
        return dt.date.fromisoformat(str(v)[:10])
    except ValueError:
        return None


def _house(x) -> str:
    """성적서의 계사 (엑셀 항목 dict 또는 저장된 성적서)."""
    if isinstance(x, dict):
        return _key(x.get("house_label") or x.get("house"))
    return _key(x.house_label)


def _cut(v, n: int):
    return v[:n] if isinstance(v, str) else v


def _files(paths: list[str]) -> list[str]:
    out = []
    for p in paths:
        if os.path.isdir(p):
            for root, _, names in os.walk(p):
                out += [os.path.join(root, n) for n in names if n.lower().endswith((".xlsx", ".xlsm")) and not n.startswith("~$")]
        elif os.path.isfile(p):
            out.append(p)
    return sorted(out)


def _sero_sig(sero: list) -> list:
    return sorted((s["antigen"], s.get("layer") or "", s.get("position") or "", tuple(int(c or 0) for c in (s.get("counts") or [])))
                  for s in sero)


def _sero_prepare(items: list[dict]) -> list[dict]:
    """혈청 엑셀 항목 정리: 회사;농장 이름, 검사 이름, 엑셀 평균 공식 확인, 같은 채혈을 하나로."""
    from .lab_catalog import mean_of

    out: list[dict] = []
    seen: dict = {}
    for it in items:
        farm = (it.get("farm") or "").strip()
        it["farm_label"] = farm or None
        if ";" in farm:  # '조인;영암농장' → 농장 '영암농장' (계열사 이름은 표시 이름에 남는다)
            it["farm"] = farm = farm.split(";")[-1].strip() or farm
        m = re.match(r"^(.*\S)\s+(\d+농장)$", farm)
        if m:  # '의성축산 1농장' → 농장 '의성축산', 계사 '1농장 중추3동'
            it["farm"] = m.group(1)
            it["house"] = f"{m.group(2)} {it.get('house') or ''}".strip()
        names = []
        for sr in it.get("sero", []):
            label = ANTIGENS.get(sr["antigen"], (sr["antigen"],))[0]
            if label not in names:
                names.append(label)
            m = mean_of(sr.get("counts") or [])
            mx = sr.get("mean_xlsx")
            if mx is not None and m is not None and abs(m - mx) > 0.06:
                w = "엑셀의 평균 칸이 12군까지만 더하는 식이라 13군 이상이 있는 줄의 평균이 틀림 (역가군 분포로 다시 계산함)"
                if w not in it["warnings"]:
                    it["warnings"].append(w)
        it["target"] = _cut(", ".join(names), 120)
        it["title"] = None  # 제목은 비워 두면 화면에서 '농장 계사 일령 혈청검사'로 자동
        key = (_key(it.get("farm")), _house(it), str(_day(it.get("sampled_on"))))
        first = seen.get(key)
        if first is None:
            seen[key] = it
            out.append(it)
            continue
        # 같은 채혈이 다른 시트에도 있음: 없는 줄만 더하고, 머리 정보가 비어 있으면 채운다
        have = set(_sero_sig(first["sero"]))
        extra = [sr for sr in it["sero"] if _sero_sig([sr])[0] not in have]
        first["sero"] += extra
        first["samples"] += [x for x in it.get("samples", []) if x not in first["samples"]]
        for k in ("requester", "opinion", "method", "head_count", "placed_on", "age_days"):
            if not first.get(k) and it.get(k):
                first[k] = it[k]
        first.setdefault("also_from", []).append(f"{os.path.basename(it['_file'])} · {it.get('sheet')}")
        names = [ANTIGENS.get(sr["antigen"], (sr["antigen"],))[0] for sr in first["sero"]]
        first["target"] = _cut(", ".join(dict.fromkeys(names)), 120)
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="검사 성적서 엑셀 일괄 넣기 (접수 → 성적서)")
    ap.add_argument("paths", nargs="+")
    ap.add_argument("--consultancy", required=True)
    ap.add_argument("--dry-run", action="store_true", help="넣지 않고 무엇이 들어갈지만 보여 준다")
    ap.add_argument("--issued", action="store_true", help="발행 상태로 넣는다 (기본: 입력 완료, 검수 후 발행)")
    ap.add_argument("--year", type=int, help="이 해의 성적서만 (접수번호 BS26 → 2026, 없으면 발행일·의뢰일의 해)")
    ap.add_argument("--kind", choices=["pcr", "serology"], default="pcr",
                    help="pcr: 검사별 성적서 엑셀 (기본) / serology: 농장별 혈청검사결과지 (누적판·성적서판)")
    a = ap.parse_args(argv)

    from .routers.lab import LabIn, SampleIn, SeroIn, _apply, house_fields
    from .routers.lab_desk import next_order_no
    from .storage import save_lab_file, save_lab_image

    db = SessionLocal()
    try:
        cons = db.query(Consultancy).filter(Consultancy.name.contains(a.consultancy)).all()
        if len(cons) != 1:
            print(f"컨설팅사를 하나로 찾지 못했습니다: {a.consultancy} ({len(cons)}곳)")
            return 2
        c = cons[0]
        admin = (db.query(User).filter(User.consultancy_id == c.id, User.role == "admin", User.active.is_(True))
                 .order_by(User.id).first())
        files = _files(a.paths)
        if not files:
            print("엑셀 파일이 없습니다")
            return 2

        # 1) 읽기
        sero_mode = a.kind == "serology"
        if sero_mode:
            from .lab_importers.serology import parse as parse_fn
        else:
            parse_fn = parse
        items: list[dict] = []
        for f in files:
            try:
                parsed = parse_fn(f)
            except Exception as e:  # noqa: BLE001
                print(f"  ✕ 읽지 못함: {os.path.basename(f)} ({e})")
                continue
            for it in parsed:
                it["_file"] = f
                items.append(it)
        print(f"▶ 파일 {len(files)}개, 성적서 {len(items)}장")
        if a.year:
            def year_of(it: dict) -> int | None:
                m = re.match(r"^[A-Za-z]*(\d{2})-", it.get("report_no") or "")
                if m:
                    return 2000 + int(m.group(1))
                if sero_mode:  # 혈청: 채혈일의 해
                    d = _day(it.get("sampled_on"))
                    return d.year if d else None
                d = _day(it.get("issued_on")) or _day(it.get("requested_on")) or _day(it.get("sampled_on"))
                return d.year if d else None
            other = [it for it in items if year_of(it) != a.year]
            items = [it for it in items if year_of(it) == a.year]
            print(f"▶ {a.year}년 성적서 {len(items)}장만 (다른 해 {len(other)}장은 파일에 남아 있던 예전 시트라 뺌)")

        if sero_mode:
            items = _sero_prepare(items)
            print(f"▶ 채혈 {len(items)}건 (같은 농장·계사·채혈일이 다른 시트에도 있으면 하나로 합침)")

        with consultancy_scope(c.id):
            farms = db.query(Farm).filter(Farm.consultancy_id == c.id).all()
            by_name = {_key(x.name): x for x in farms}
            clients = db.query(LabClient).filter(LabClient.consultancy_id == c.id).all()
            by_client: dict[str, LabClient] = {}
            for cl in clients:
                for n in [cl.name, *(cl.aliases or [])]:
                    by_client[_inst_key(n)] = cl
            made_farms: list[str] = []
            made_clients: list[str] = []

            def who(label: str | None) -> tuple[str, object | None, str]:
                """('farm'|'client', 객체 또는 None(새로 만들 것), 표시 이름)"""
                name = (label or "").strip() or "(의뢰처 없음)"
                if _key(name) in by_name:
                    return "farm", by_name[_key(name)], name
                if INSTITUTE.search(name):
                    return "client", by_client.get(_inst_key(name)), name
                return "farm", None, name

            # 2) 접수로 묶기
            raw: OrderedDict = OrderedDict()
            for it in items:
                kind, obj, name = who(it.get("farm"))
                ck = (kind, _inst_key(name) if kind == "client" else _key(name))
                key = (ck, str(_day(it.get("requested_on")) or ""), str(_day(it.get("sampled_on")) or ""))
                raw.setdefault(key, {"kind": kind, "obj": obj, "name": name, "items": []})["items"].append(it)
            # 같은 검사가 두 번 나오면 (같은 날 다른 계사·계통을 따로 의뢰):
            # 접수번호가 같으면 한 접수에서 계사별로 낸 성적서라 그대로 두고, 다르면 계사별로 접수를 나눈다
            groups: OrderedDict = OrderedDict()
            for key, g in raw.items():
                targets = [_key(x.get("target")) for x in g["items"]]
                nos = {(x.get("report_no") or "").replace(" ", "") for x in g["items"]}
                if len(targets) == len(set(targets)) or (len(nos) == 1 and "" not in nos):
                    groups[key] = g
                    continue
                for x in g["items"]:
                    sub = (*key, _key(x.get("house")))
                    groups.setdefault(sub, {**g, "items": []})["items"].append(x)
            print(f"▶ 접수 {len(groups)}건으로 묶음")

            # 이미 있는 성적서: 접수번호·검사만이 아니라 농장·채취일·시료 결과까지 같아야 같은 것 (번호를 다시 쓴 성적서가 있다)
            from .models import LabSample

            def _sig(samples) -> list:
                def g(x, k):
                    return x.get(k) if isinstance(x, dict) else getattr(x, k)
                return sorted((_key(g(x, "sample")), g(x, "result"), str(g(x, "value") or "")) for x in samples)

            def same_source(it: dict):
                """같은 접수번호이거나, 같은 원본 파일·시트에서 온 성적서 (나중에 번호를 고친 것도 찾는다)."""
                from sqlalchemy import and_, or_

                src = and_(LabSubmission.file_name == os.path.basename(it["_file"]), LabSubmission.sheet == it.get("sheet"))
                q = db.query(LabSubmission).filter(LabSubmission.consultancy_id == c.id)
                if it.get("report_no"):
                    return q.filter(or_(LabSubmission.report_no == it["report_no"], src))
                return q.filter(or_(and_(or_(LabSubmission.report_no.is_(None), LabSubmission.report_no_auto), LabSubmission.sheet == it.get("sheet")), src))

            from .models import SeroResult

            def is_dup(it: dict) -> bool:
                t, fl, sd, hs = _key(it.get("target")), _key(it.get("farm_label") or it.get("farm")), _day(it.get("sampled_on")), _house(it)
                if sero_mode:
                    # 혈청: 농장·계사·채혈일이 같고 항원별 분포가 같으면 이미 넣은 것 (어느 시트에서 왔든)
                    mine = _sero_sig(it.get("sero", []))
                    q = db.query(LabSubmission).filter(LabSubmission.consultancy_id == c.id, LabSubmission.kind == "serology",
                                                       LabSubmission.sampled_on == sd)
                    for x in q:
                        if _key(x.farm_label) != fl or _house(x) != hs:
                            continue
                        have = _sero_sig([{"antigen": r.antigen, "layer": r.layer, "position": r.position, "counts": r.counts}
                                          for r in db.query(SeroResult).filter(SeroResult.submission_id == x.id)])
                        if set(mine) <= set(have):
                            return True
                    return False
                mine = _sig(it.get("samples", []))
                for x in same_source(it):
                    if _key(x.target) != t or _key(x.farm_label) != fl or x.sampled_on != sd or _house(x) != hs:
                        continue
                    if _sig(db.query(LabSample).filter(LabSample.submission_id == x.id).all()) == mine:
                        return True
                return False

            # 같은 접수번호를 다른 성적서에 다시 쓴 경우 (검수 때 확인)
            seen_no: dict = {}
            reused: list[str] = []
            for it in items:
                if not it.get("report_no"):
                    continue
                k = (it["report_no"], _key(it.get("target")))
                me = (_key(it.get("farm")), str(_day(it.get("sampled_on"))))  # 같은 농장·같은 날의 다른 계사는 한 접수
                if k in seen_no and seen_no[k][0] != me:
                    reused.append(f"{it['report_no']} {it.get('target')}: {seen_no[k][1]} / {it.get('sheet')}")
                seen_no.setdefault(k, (me, it.get("sheet")))

            status = "issued" if a.issued else "ready"
            skipped: list[str] = []
            accepted: set = set()
            file_keys: dict[str, str] = {}
            n_orders = n_subs = n_imgs = n_skip = 0
            for g in groups.values():
                todo = []
                for it in g["items"]:
                    me = (it.get("report_no") or it.get("sheet"), _key(it.get("target")), _key(it.get("farm")),
                          str(_day(it.get("sampled_on"))), _house(it), tuple(_sig(it.get("samples", []))),
                          tuple(_sero_sig(it.get("sero", []))))
                    if me in accepted or is_dup(it):
                        skipped.append(f"{os.path.basename(it['_file'])} · {it.get('sheet')}")
                    else:
                        accepted.add(me)
                        todo.append(it)
                n_skip += len(g["items"]) - len(todo)
                if not todo:
                    continue
                # 의뢰처 준비 (없으면 새로)
                obj = g["obj"]
                if obj is None:
                    if g["kind"] == "client":
                        obj = by_client.get(_inst_key(g["name"]))
                        if obj is None:
                            obj = LabClient(consultancy_id=c.id, name=g["name"], kind="institute", aliases=[])
                            if not a.dry_run:
                                db.add(obj)
                                db.flush()
                            by_client[_inst_key(g["name"])] = obj
                            made_clients.append(g["name"])
                    else:
                        obj = by_name.get(_key(g["name"]))
                        if obj is None:
                            obj = Farm(name=g["name"], consultancy_id=c.id, contract_type="test_only")
                            if not a.dry_run:
                                db.add(obj)
                                db.flush()
                            by_name[_key(g["name"])] = obj
                            made_farms.append(g["name"])
                    g["obj"] = obj
                elif g["kind"] == "client" and g["name"] != obj.name and g["name"] not in (obj.aliases or []):
                    obj.aliases = [*(obj.aliases or []), g["name"]]  # 다르게 적힌 이름도 기억
                farm = obj if isinstance(obj, Farm) else None
                client = obj if isinstance(obj, LabClient) else None
                houses = db.query(House).filter(House.farm_id == farm.id).all() if farm and farm.id else []

                first = todo[0]
                req = _day(first.get("requested_on"))
                smp = _day(first.get("sampled_on"))
                issued = [d for d in (_day(x.get("issued_on")) for x in todo) if d]
                received = req or smp or (min(issued) if issued else dt.date.today())
                labels = []
                for x in todo:
                    for lb in [r["label"] for r in (x.get("house_rows") or []) if r.get("label")] or [x.get("house")]:
                        if lb and lb not in labels:
                            labels.append(lb)
                ages = {x.get("age_days") for x in todo if x.get("age_days") is not None}
                n_samples = max((sum(1 for s in x.get("samples", []) if not s.get("control")) for x in todo), default=0)
                if sero_mode:  # 혈청: 항원 하나에 들어간 시료 수 (층·앞뒤 합)
                    per = {}
                    for x in todo:
                        for sr in x.get("sero", []):
                            per[sr["antigen"]] = per.get(sr["antigen"], 0) + sum(sr.get("counts") or [])
                    n_samples = max(per.values(), default=0)
                single = None
                if len(labels) == 1 and houses:
                    from .routers.lab import _match_house

                    single = _match_house(houses, labels[0])
                tests = ", ".join(x.get("target") or x.get("title") or "?" for x in todo)
                print(f"  · {received} {g['name']}{' ' + ', '.join(labels) if labels else ''} — {tests}"
                      f"{' (새 의뢰처)' if (g['name'] in made_farms or g['name'] in made_clients) else ''}")
                n_orders += 1
                n_subs += len(todo)
                if a.dry_run:
                    n_imgs += sum(len(x.get("images") or []) for x in todo)
                    continue

                # 같은 접수가 이미 있으면 (빠졌던 성적서만 다시 넣는 경우) 그 접수에 붙인다
                nos = {x.get("report_no") for x in todo if x.get("report_no")}
                o = None
                if (farm or client) and getattr(obj, "id", None) and nos:
                    q = (db.query(LabOrder).join(LabSubmission, LabSubmission.order_id == LabOrder.id)
                         .filter(LabOrder.consultancy_id == c.id, LabOrder.received_on == received, LabOrder.sampled_on == smp,
                                 LabSubmission.report_no.in_(nos)))
                    q = q.filter(LabOrder.farm_id == farm.id) if farm else q.filter(LabOrder.client_id == client.id)
                    o = q.order_by(LabOrder.id).first()
                if o is not None:
                    o.note = ((o.note or "") + "\n빠졌던 성적서 추가: " + ", ".join(
                        f"{os.path.basename(x['_file'])} · {x.get('sheet')}" for x in todo))[:4000]
                    for lb in labels:
                        cur = [v.strip() for v in (o.house_label or "").split(",") if v.strip()]
                        if o.house_id is None and lb not in cur:
                            o.house_label = ", ".join([*cur, lb])[:120]
                    if issued and o.due_manual and (o.due_on is None or max(issued) > o.due_on):
                        o.due_on = max(issued)
                    n_orders -= 1
                    print(f"    (이미 있는 접수 {o.order_no}에 붙임)")
                else:
                    o = LabOrder(
                        consultancy_id=c.id, farm_id=farm.id if farm else None, client_id=client.id if client else None,
                        house_id=single.id if single else None, house_label=None if single else (", ".join(labels) or None),
                        received_on=received, sampled_on=smp, age_days=next(iter(ages)) if len(ages) == 1 else None,
                        samples=[{"kind": "시료", "count": n_samples}] if n_samples else [],
                        note=("예전 성적서 엑셀에서 가져옴: " + ", ".join(sorted({f"{os.path.basename(x['_file'])} · {x.get('sheet')}" for x in todo}
                                                                          | {y for x in todo for y in x.get("also_from", [])}))[:1500]
                              + "".join(f"\n확인 필요: {w}" for x in todo for w in x.get("warnings", [])
                                        if w not in ("houses_unmatched", "no_report_no")))[:4000],
                        due_on=max(issued) if issued else None, due_manual=bool(issued), requested_by=None,
                    )
                    o.order_no = next_order_no(db, received)
                    db.add(o)
                    db.flush()
                for x in todo:
                    fpath = x["_file"]
                    if fpath not in file_keys:
                        with open(fpath, "rb") as fh:
                            file_keys[fpath] = save_lab_file(os.path.basename(fpath), fh.read())
                    el = x.get("elisa")
                    body = LabIn(
                        kind=x.get("kind") or "other", farm_id=farm.id if farm else None, client_id=client.id if client else None,
                        house_id=single.id if single else None, report_no=_cut(x.get("report_no"), 40), requester=_cut(x.get("requester"), 60),
                        requested_on=_day(x.get("requested_on")), sampled_on=_day(x.get("sampled_on")), issued_on=_day(x.get("issued_on")),
                        age_days=x.get("age_days"), method=_cut(x.get("method"), 60), target=_cut(x.get("target"), 120), disease=x.get("disease"),
                        opinion=_cut(x.get("opinion"), 2000), title=_cut(x.get("title"), 120), form=x.get("form"), placed_on=_day(x.get("placed_on")),
                        head_count=x.get("head_count"), status_note=_cut(x.get("status_note"), 500),
                        farm_label=_cut(x.get("farm_label") or x.get("farm"), 120), house_label=_cut(x.get("house_label") or x.get("house"), 120),
                        elisa=el or None,
                        samples=[SampleIn(**{k: (_cut(v, {"sample": 120, "value": 40, "house": 60}.get(k, 999)) if isinstance(v, str) else v)
                                           for k, v in s.items() if k in SampleIn.model_fields}) for s in x.get("samples", [])],
                        sero=[SeroIn(**{k: v for k, v in s.items() if k in SeroIn.model_fields}) for s in x.get("sero", []) if s.get("antigen") in ANTIGENS],
                        **house_fields(db, x, farm.id if farm else None),
                    )
                    s = LabSubmission(created_by=admin.id if admin else None, source="import", order_id=o.id,
                                      file_key=file_keys[fpath], file_name=unicodedata.normalize("NFC", os.path.basename(fpath)), sheet=x.get("sheet"))
                    db.add(s)
                    _apply(db, s, body)
                    s.status = status
                    s.due_on = s.issued_on
                    if status == "ready":
                        s.issued_on = _day(x.get("issued_on"))  # 원래 발행일은 남겨 둔다 (발행할 때 그대로 쓰인다)
                    db.flush()
                    for j, im in enumerate(x.get("images") or []):
                        try:
                            meta = save_lab_image(s.id, im["data"])
                        except ValueError:
                            continue
                        db.add(LabImage(submission_id=s.id, kind=im.get("kind") or "other", source="import", sort_order=j, **meta))
                        n_imgs += 1
            if not a.dry_run:
                audit(db, None, "lab_imported", detail={"orders": n_orders, "reports": n_subs, "by": "cli"})
                # 성적서 아래쪽 발행 기관 정보(로고·직인·주소)가 아직 없으면 엑셀에서 꺼내 기본으로 넣는다
                from . import lab_letterhead
                from .models import LabLetterhead

                if not db.query(LabLetterhead).filter(LabLetterhead.consultancy_id == c.id).first():
                    for f in [p for p in files if p.lower().endswith((".xlsx", ".xlsm"))][:5]:
                        msg = lab_letterhead.seed(db, c.id, f)
                        if msg.startswith("넣었습니다"):
                            print("▶ 성적서 발행 기관 정보", msg)
                            break
                db.commit()
                from .services.labno import fill_serology

                fill_serology(db)  # 원본에 번호가 없는 혈청 성적서
        print(f"▶ {'(시험) ' if a.dry_run else ''}접수 {n_orders}건, 성적서 {n_subs}장, 사진 {n_imgs}장"
              f"{', 이미 있어 건너뜀 ' + str(n_skip) + '장' if n_skip else ''}")
        if made_farms:
            print(f"▶ 새로 등록한 검사만 농장 {len(made_farms)}곳: {', '.join(made_farms)}")
        if made_clients:
            print(f"▶ 새로 등록한 기관 의뢰처 {len(made_clients)}곳: {', '.join(made_clients)}")
        if len(skipped) <= 20:
            for sk in skipped:
                print(f"  - 건너뜀 (같은 내용이 이미 있음): {sk}")
        for r in reused:
            print(f"  ! 접수번호 중복 (내용이 다른 성적서에 같은 번호): {r}")
        if sero_mode:
            for x in items:
                for w in x.get("warnings", []):
                    print(f"  ! 확인 필요: {os.path.basename(x['_file'])} · {x.get('sheet')} ({_day(x.get('sampled_on'))}) — {w}")
        warn = [(os.path.basename(x["_file"]), x.get("sheet"), w) for x in items for w in x.get("warnings", [])
                if w in ("houses_unmatched", "no_report_no")]
        for f, sh, w in warn:
            print(f"  ! 확인 필요: {f} · {sh} — {'계사·입추일·일령 짝이 맞지 않아 원문 그대로 둠' if w == 'houses_unmatched' else '접수번호 없음'}")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
