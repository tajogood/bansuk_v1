"""실제 농장 준비 도구.

  python -m app.realfarms purge-virtual            # '가상농장 …' 지우기 (데모농장은 남김)
  python -m app.realfarms setup-dir data/real      # 폴더의 group.json 대로 그룹·농장을 만들고 엑셀을 넣는다
  python -m app.realfarms setup-group 그룹이름 \\
      --farm "가농장:지역:house_ledger" --file 가=파일1.xlsx --file 가=파일2.xlsx \\
      --farm "나농장:지역:feed_prod_book" --file 나=파일3.xlsm

setup-group 은 여러 번 돌려도 된다: 이미 있는 그룹·농장·계사·계군은 그대로 두고 빠진 것만 만들고,
일일 기록은 업로드와 같은 길(미리보기 → 반영)로 넣어 바뀐 날만 고친다.
"""
from __future__ import annotations

import argparse
import datetime as dt
import os
import re
import sys

from sqlalchemy import MetaData, delete, select
from sqlalchemy.orm import Session

from .db import SessionLocal, engine
from .models import Farm, FarmGroup, FarmInputConfig, Flock, FlockLocation, House, User, UserFarm


def purge_farm(db: Session, farm_id: int) -> dict:
    """농장과 거기 딸린 모든 행을 지운다. 외래키를 따라 아래부터 지운다 (테이블 구조를 읽어서)."""
    md = MetaData()
    md.reflect(bind=engine)
    counts: dict[str, int] = {}

    def kill(table: str, col: str, ids: list) -> None:
        if not ids:
            return
        t = md.tables[table]
        pk = list(t.primary_key.columns)
        rows = [r[0] for r in db.execute(select(pk[0]).where(t.c[col].in_(ids)))] if len(pk) == 1 else []
        # 이 행을 가리키는 자식부터
        if len(pk) == 1 and rows:
            for child in md.tables.values():
                for fk in child.foreign_keys:
                    if fk.column.table.name == table and fk.column.name == pk[0].name and child.name != table:
                        if fk.parent.nullable and child.name in ("audit_log", "notification"):
                            db.execute(child.update().where(fk.parent.in_(rows)).values({fk.parent.name: None}))
                        else:
                            kill(child.name, fk.parent.name, rows)
        res = db.execute(delete(t).where(t.c[col].in_(ids)))
        counts[table] = counts.get(table, 0) + (res.rowcount or 0)

    # 감사 기록은 남기고 농장 연결만 끊는다
    db.execute(md.tables["audit_log"].update().where(md.tables["audit_log"].c.target_farm_id == farm_id).values(target_farm_id=None))
    kill("farm", "id", [farm_id])
    return counts


def purge_virtual(db: Session) -> list[str]:
    gone = []
    for f in db.query(Farm).filter(Farm.name.like("가상농장%")).all():
        users = [u for (u,) in db.query(UserFarm.user_id).filter(UserFarm.farm_id == f.id)]
        purge_farm(db, f.id)
        # 그 농장에만 묶여 있던 농장 계정은 끈다 (기록의 작성자로 남아 있을 수 있어 지우지 않음)
        for uid in users:
            if not db.query(UserFarm).filter(UserFarm.user_id == uid).first():
                u = db.get(User, uid)
                if u and u.role.startswith("farm"):
                    u.active = False
        gone.append(f.name)
    db.commit()
    return gone


def _facility(path: str) -> dict[str, dict]:
    """'시설기준현황' 시트에서 동별 바닥 면적과 사육 가능 수수 (1㎡당 9수 기준)."""
    import openpyxl

    out: dict[str, dict] = {}
    try:
        wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
        if "시설기준현황" not in wb.sheetnames:
            return out
        cur = None
        for row in wb["시설기준현황"].iter_rows(values_only=True):
            a, c = row[0], (row[2] or "")
            if isinstance(a, str) and re.match(r"^\d+동$", a.strip()):
                cur = a.strip()
                out[cur] = {}
            if not cur:
                continue
            c = str(c).replace("\n", "")
            if c.strip() == "바닥" and isinstance(row[3], (int, float)):
                out[cur]["area_m2"] = round(float(row[3]), 1)
            if c.startswith("사육가능") and isinstance(row[4], (int, float)):
                out[cur]["capacity"] = int(row[4])
    except Exception:  # noqa: BLE001 — 시설표는 있으면 쓰는 정보
        return out
    return out


def setup_group(db: Session, group: str | None, farms: list[tuple[str, str, str]], files: dict[str, list[str]]) -> list[str]:
    from .importers import get_adapter
    from .services import imports as imp

    from .security import cid_eq, current_cid, staff_filter

    log: list[str] = []
    # 그룹 없이 혼자인 농장은 group 을 비워 둔다 (그룹 현황에 나오지 않음)
    g = db.query(FarmGroup).filter(FarmGroup.name == group, cid_eq(FarmGroup.consultancy_id)).one_or_none() if group else None
    if group and not g:
        g = FarmGroup(name=group, consultancy_id=current_cid())
        db.add(g)
        db.flush()
        log.append(f"그룹 '{group}' 만듦")
    admin = db.query(User).filter(staff_filter(), User.role == "admin", User.active.is_(True)).order_by(User.id).first()
    for spec in farms:
        name, region, importer = spec[:3]
        since = dt.date.fromisoformat(spec[3]) if len(spec) > 3 and spec[3] else None
        f = db.query(Farm).filter(Farm.name == name, cid_eq(Farm.consultancy_id)).one_or_none()
        if not f:
            f = Farm(name=name, consultancy_id=current_cid(), region=region, contract_type="program", active=True, importer=importer,
                     group_id=g.id if g else None)
            db.add(f)
            db.flush()
            log.append(f"농장 '{name}' 만듦")
        f.group_id, f.importer = (g.id if g else None), importer
        if since:
            f.import_since = since  # 이 날짜 이전 기록은 넣지 않는다 (업로드에도 적용)
        if not f.region:
            f.region = region
        key = name.replace("농장", "")
        paths = list(dict.fromkeys(files.get(key, []) + files.get(name, [])))  # 이름에 '농장'이 없으면 같은 키
        adapter = get_adapter(importer)
        parsed = []
        for p in paths:
            days, rep = adapter.parse_workbook(p)
            if since:
                days = [d for d in days if d.date >= since]
                if importer == "sayang_monthly":
                    from .importers import sayang as _sy
                    rep.flocks = _sy.infer_flocks(days)
            parsed.append((p, days, rep))
        # 계사
        houses = {h.name: h for h in f.houses}
        all_houses = sorted({d.house for _, ds, _ in parsed for d in ds}, key=lambda h: int(re.sub(r"\D", "", h) or 99))
        rearing = {fl["house"] for _, _, rep in parsed for fl in rep.flocks if fl.get("kind") == "rearing"}
        rearing |= {hn for hn in all_houses if hn.startswith(("육성",))}
        fac: dict[str, dict] = {}
        for p, _, _ in parsed:
            fac.update(_facility(p))
        for i, hn in enumerate(all_houses):
            h = houses.get(hn)
            if not h:
                h = House(farm_id=f.id, name=hn, kind="rearing" if hn in rearing else "laying", sort_order=i, active=True)
                db.add(h)
                db.flush()
                houses[hn] = h
            if hn in fac:
                h.area_m2 = h.area_m2 or fac[hn].get("area_m2")
                h.capacity = h.capacity or fac[hn].get("capacity")
                h.housing = h.housing or "floor"
        if not f.config:
            grades = {"house_ledger": ["pass", "light", "double", "dirty", "broken"],
                      "sayang_monthly": ["jumbo", "xl", "l", "m", "s", "double", "mudae", "muzung", "crack", "broken"],
                      }.get(importer, ["jumbo", "fertile", "smallmed", "dirty", "blood"])
            db.add(FarmInputConfig(farm_id=f.id, egg_unit="egg", eggs_per_tray=30, grades=grades, show_cull=True))
        db.flush()
        # 계군: 파일에서 읽은 입식일·이동일로
        if importer == "sayang_monthly":
            from .importers import sayang as _sy
            for _, days, rep in parsed:
                _sy.build_flocks(db, f, houses, days, rep.flocks)
                log.append(f"{name} 계군 {len({id(x) for x in rep.flocks})}개 구간 (주령으로 입추일 추정)")
            parsed_for_flocks = []
        else:
            parsed_for_flocks = parsed
        for _, days, rep in parsed_for_flocks:
            last_by_house: dict[str, dt.date] = {}
            for d in days:
                last_by_house[d.house] = max(last_by_house.get(d.house, d.date), d.date)
            for fl in rep.flocks:
                if not fl.get("placed_on"):
                    continue
                h = houses[fl["house"]]
                placed = dt.date.fromisoformat(fl["placed_on"])
                start = dt.date.fromisoformat(fl.get("from") or fl.get("first") or fl["placed_on"])
                exists = (db.query(FlockLocation).join(Flock).filter(FlockLocation.house_id == h.id, Flock.placed_on == placed).first())
                if exists:
                    continue
                last = dt.date.fromisoformat(fl["last"]) if fl.get("last") else None
                rear = fl["kind"] == "rearing"
                closed = rear and last and last < max(last_by_house.values()) - dt.timedelta(days=7)
                count = fl.get("start_count") or fl.get("hens") or 0
                flock = Flock(farm_id=f.id, name=f"{placed:%y%m%d} {fl['house']}" + (" 육성" if rear else ""), placed_on=placed,
                              placed_count=int(count), breed=fl.get("breed") or None,  # 일보에 품종이 없으면 비워 둔다 (추측하지 않는다)
                              source="own" if rear or importer == "feed_prod_book" else "pullet",
                              status="closed" if closed else ("rearing" if rear else "laying"),
                              closed_on=last if closed else None, close_reason="other" if closed else None,
                              close_note="산란동으로 이동 (엑셀 기록에서)" if closed else None)
                db.add(flock)
                db.flush()
                db.add(FlockLocation(flock_id=flock.id, house_id=h.id, from_date=start, to_date=last if closed else None, start_count=int(count)))
                log.append(f"{name} {fl['house']} 계군 {flock.name} ({'육성' if rear else '산란'}, {start} 부터{', 종료' if closed else ''})")
        db.commit()
        # 일일 기록: 업로드와 같은 길
        for p, _, _ in parsed:
            with open(p, "rb") as fh:
                data = fh.read()
            b = imp.create_preview(db, f, data, os.path.basename(p), admin.id if admin else None, overwrite_manual=False)
            imp.apply(db, b, admin.id if admin else None)
            t = b.summary.get("applied", {})
            log.append(f"{name} ← {os.path.basename(p)}: 새로 {t.get('new', 0)}일, 고침 {t.get('overwrite', 0)}일")
        from .services.input_fit import fit

        if fit(db, f):
            db.flush()
            fc = db.get(FarmInputConfig, f.id)
            log.append(f"{name} 입력 화면을 일보 칸에 맞춤: {', '.join(fc.grades or [])}")
    return log


def ensure_account(db: Session, name: str, phone: str | None, role: str, farm_names: list[str],
                   pin: str | None = None, pin_hash: str | None = None, display_aliases: dict | None = None,
                   email: str | None = None) -> str:
    """계정을 만들거나 고친다 (이메일, 없으면 휴대폰 번호로 찾는다). 연결 농장은 farm_names 로 맞춘다.
    이메일 없이 번호만 있는 계정은 첫 로그인 때 이메일을 등록한다.
    pin 은 평문 비밀번호, pin_hash 는 미리 만든 scrypt 해시 (group.json 에 평문을 두지 않으려고)."""
    from .models import User, UserFarm
    from .security import find_user_by_email, find_user_by_phone, hash_pin, set_contact

    if role not in ("farm_owner", "farm_manager", "farm_worker", "farm_viewer", "platform_admin"):
        raise ValueError(f"농장 계정 역할이 아님: {role}")
    if role == "platform_admin":
        farm_names = []  # 플랫폼 관리자는 농장을 보지 않는다
    from .security import cid_eq

    farms = []
    for n in farm_names:
        f = db.query(Farm).filter(Farm.name == n, cid_eq(Farm.consultancy_id)).one_or_none()
        if not f:
            raise ValueError(f"농장 없음: {n}")
        farms.append(f)
    u = (find_user_by_email(db, email) if email else None) or (find_user_by_phone(db, phone) if phone else None)
    made = u is None
    if made:
        u = User(name=name, role=role, pin_hash="")
        db.add(u)
    set_contact(db, u, email, phone, email_required=False)
    before = None if made else f"{u.name}({u.role})"
    u.name, u.role, u.active = name, role, True
    if display_aliases is not None:
        u.display_aliases = display_aliases or None
    if pin_hash:
        u.pin_hash = pin_hash
    elif pin:
        u.pin_hash = hash_pin(pin)
    if pin or pin_hash:
        u.must_change_pin = False
        u.temp_expires_at = None
        u.failed_count = 0
        u.locked_until = None
    db.flush()
    want = {f.id for f in farms}
    for uf in db.query(UserFarm).filter_by(user_id=u.id).all():
        if uf.farm_id not in want:
            db.delete(uf)
    have = {uf.farm_id for uf in db.query(UserFarm).filter_by(user_id=u.id).all()}
    for fid in want - have:
        db.add(UserFarm(user_id=u.id, farm_id=fid))
    db.commit()
    farms_txt = ", ".join(farm_names)
    return f"계정 {'만듦' if made else '고침'}: {name} ({role}) → {farms_txt}" + (f" (이전: {before})" if before else "")


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="python -m app.realfarms")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("purge-virtual")
    sd = sub.add_parser("setup-dir", help="폴더의 group.json 대로 (맥 설치 스크립트용)")
    sd.add_argument("dir")
    rg = sub.add_parser("rename-group", help="그룹 이름 바꾸기")
    rg.add_argument("old")
    rg.add_argument("new")
    ug = sub.add_parser("ungroup", help="그룹을 없애고 농장은 그룹 없이 둔다")
    ug.add_argument("name")
    sub.add_parser("clear-aliases", help="모든 계정의 표시 이름 가리기를 끈다")
    sg = sub.add_parser("setup-group")
    sg.add_argument("group")
    sg.add_argument("--farm", action="append", default=[], help="이름:지역:양식")
    sg.add_argument("--file", action="append", default=[], help="농장키=파일경로")
    a = ap.parse_args(argv)
    db = SessionLocal()
    from .consultancies import default_cid
    from .security import cid_eq, consultancy_scope

    scope = consultancy_scope(default_cid(db))
    scope.__enter__()
    try:
        if a.cmd == "setup-dir":
            import json

            cfg = json.load(open(os.path.join(a.dir, "group.json"), encoding="utf-8"))
            if cfg.get("consultancy"):  # 다른 컨설팅사 농장이면 그 컨설팅사 이름
                from .models import Consultancy
                from .security import set_scope

                c = db.query(Consultancy).filter_by(name=cfg["consultancy"]).one_or_none()
                if not c:
                    raise SystemExit(f"컨설팅사 없음: {cfg['consultancy']} (플랫폼 관리 화면에서 먼저 만드세요)")
                set_scope(c.id)
            # 그룹 하나({"group","farms"}) 또는 여러 개({"groups": [{"group","farms"}, ...]})
            for gcfg in cfg.get("groups") or [cfg]:
                farms = [(f["name"], f.get("region", ""), f["importer"], f.get("since")) for f in gcfg["farms"]]
                files = {f["name"]: [os.path.join(a.dir, x) for x in f.get("files", [])] for f in gcfg["farms"]}
                for line in setup_group(db, gcfg.get("group") or None, farms, files):
                    print(line)
            # 계정: {"name","email","phone","role","farms":[...],"pin_hash"} (평문 비밀번호는 두지 않는다. email 이 로그인 아이디)
            for acc in cfg.get("accounts", []):
                role = acc.get("role", "farm_owner")
                print(ensure_account(db, acc["name"], acc.get("phone"), role,
                                     [] if role == "platform_admin" else
                                     acc.get("farms") or [f["name"] for g in (cfg.get("groups") or [cfg]) for f in g["farms"]],
                                     pin=acc.get("pin"), pin_hash=acc.get("pin_hash"),
                                     display_aliases=acc.get("display_aliases"), email=acc.get("email")))
        elif a.cmd == "rename-group":
            g = db.query(FarmGroup).filter(FarmGroup.name == a.old, cid_eq(FarmGroup.consultancy_id)).one_or_none()
            if not g:
                print(f"그룹 없음: {a.old}")
            elif db.query(FarmGroup).filter(FarmGroup.name == a.new, cid_eq(FarmGroup.consultancy_id)).count():
                print(f"이미 있는 이름: {a.new}")
            else:
                g.name = a.new
                db.commit()
                print(f"그룹 이름 바꿈: {a.old} → {a.new}")
        elif a.cmd == "ungroup":
            g = db.query(FarmGroup).filter(FarmGroup.name == a.name, cid_eq(FarmGroup.consultancy_id)).one_or_none()
            if not g:
                print(f"그룹 없음: {a.name}")
            else:
                names = [f.name for f in db.query(Farm).filter(Farm.group_id == g.id)]
                db.query(Farm).filter(Farm.group_id == g.id).update({Farm.group_id: None}, synchronize_session=False)
                db.delete(g)
                db.commit()
                print(f"그룹 '{a.name}' 없앰 (농장은 그대로, 그룹에서만 뺌: {', '.join(names) or '없음'})")
        elif a.cmd == "clear-aliases":
            n = 0
            for u in db.query(User):  # 모든 컨설팅사 계정
                if u.display_aliases:
                    u.display_aliases = None
                    n += 1
            db.commit()
            print(f"이름 가리기를 끈 계정: {n}개")
        elif a.cmd == "purge-virtual":
            gone = purge_virtual(db)
            print("지운 농장:", ", ".join(gone) or "없음")
        else:
            farms = [tuple(x.split(":", 2)) for x in a.farm]
            files: dict[str, list[str]] = {}
            for x in a.file:
                k, p = x.split("=", 1)
                files.setdefault(k, []).append(p)
            for line in setup_group(db, a.group, farms, files):
                print(line)
    finally:
        scope.__exit__(None, None, None)
        db.close()


if __name__ == "__main__":
    main(sys.argv[1:])
