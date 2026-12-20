import os

# 다른 시험과 같은 시험 DB를 쓴다 (app.db 를 먼저 불러오면 그 주소로 굳기 때문)
os.environ["DATABASE_URL"] = "sqlite:///./test_bansuk.db"

import datetime as dt
import pytest
from sqlalchemy.orm import Session
from sqlalchemy import create_engine
from fastapi import HTTPException
from app.db import Base
from app.models import Consultancy, UserFarm, Farm, House, DailyRecord, User
from app.routers.consultations import create, change, history, Create, Change, local_today
from app.security import consultancy_scope


@pytest.fixture(autouse=True)
def _scope():
    # 라우터 함수를 직접 부르면 컨설팅사 범위가 이 스레드에 남는다 — 시험마다 되돌려 다른 시험에 새지 않게
    with consultancy_scope(None):
        yield


def test_history():
    engine=create_engine("sqlite://")
    Base.metadata.create_all(engine)
    db=Session(engine,expire_on_commit=False)
    today=local_today()
    a,b=Consultancy(name="반석"),Consultancy(name="새업체")
    db.add_all([a,b]);db.flush()
    f=Farm(name="농장",consultancy_id=a.id)
    vet=User(name="원장",role="bansuk_vet",consultancy_id=a.id,pin_hash="x")
    new=User(name="수의사",role="bansuk_vet",consultancy_id=b.id,pin_hash="x")
    owner=User(name="농장주",role="farm_owner",pin_hash="x")
    db.add_all([f,vet,new,owner]);db.flush()
    h=House(farm_id=f.id,name="1동")
    db.add_all([h,UserFarm(user_id=owner.id,farm_id=f.id)]);db.flush()
    for i in range(15):
        db.add(DailyRecord(farm_id=f.id,house_id=h.id,date=today-dt.timedelta(i),
                           bird_count=1000,water_l=60 if i in [0,10] else 100))
    db.commit()
    body=Create(advisor="원장",visited=today-dt.timedelta(10),house_id=h.id,issue="environment",
                observation="설비",action="확인",private_note="내부")
    vid=create(f.id,body,db,vet)["id"]
    assert not history(f.id,db,owner)["visits"]
    assert history(f.id,db,vet)["signals"][0]["matches"][0]["id"]==vid
    with pytest.raises(HTTPException):
        history(f.id,db,new)
    change(f.id,vid,Change(op="share"),db,vet)
    assert '내부' not in str(history(f.id,db,owner))
    change(f.id,vid,Change(op="follow",outcome="점검 완료"),db,owner)
    assert history(f.id,db,vet)["visits"][0]["outcome"]=="점검 완료"
    with pytest.raises(HTTPException):
        create(f.id,body.model_copy(update={"house_id":99999}),db,vet)
    f.consultancy_id=b.id;db.commit()
    assert not history(f.id,db,new)["visits"]
    assert history(f.id,db,owner)["visits"][0]["provider"]=="반석"
    with pytest.raises(HTTPException):
        history(f.id,db,vet)
    create(f.id,body.model_copy(update={"provider":"외부","private_note":"","issue":"water_l_drop"}),db,owner)
    assert len(history(f.id,db,owner)["signals"][0]["matches"])==2
    assert not history(f.id,db,new)["signals"][0]["matches"]
    db.query(DailyRecord).filter(DailyRecord.date>=today-dt.timedelta(2)).delete();db.commit()
    assert history(f.id,db,owner)["signals"]==[]


def test_http_flow():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy.pool import StaticPool
    from app.routers.consultations import router, current_user, get_db
    engine = create_engine("sqlite://", connect_args={"check_same_thread":False},poolclass=StaticPool)
    Base.metadata.create_all(engine)
    api=FastAPI()
    api.include_router(router)
    db=Session(engine,expire_on_commit=False)
    vet=User(name="담당자",role="bansuk_vet",pin_hash="x")
    farm=Farm(name="검증농장")
    db.add_all([vet,farm]);db.commit()
    api.dependency_overrides[get_db]=lambda: db
    api.dependency_overrides[current_user]=lambda: vet
    client=TestClient(api)
    url=f"/api/farms/{farm.id}/consultations"
    body=dict(visited=str(local_today()),advisor="담당자",observation="상황",action="후속 확인",
              issue="other",source_key="yeongho-20261215-0010:0010-002")
    assert client.post(url,json=body).status_code==200
    assert client.post(url,json=body).status_code==409
    assert client.post(url,json={**body,"visited":"2099-12-12"}).status_code==422
    assert client.get(url).json()["visits"][0]["source_key"]==body["source_key"]
    assert client.get("/api/farms/999/consultations").status_code==403
    db.close()


def test_office_scope_and_import_queue():
    from app.routers.consultations import office
    from sqlalchemy import text
    engine= create_engine("sqlite://")
    Base.metadata.create_all(engine)
    db = Session(engine, expire_on_commit=False)
    db.add_all([Consultancy(id=1,name="반석"),Consultancy(id=2,name="다른 회사")])
    db.flush()
    db.add_all([Farm(id=i,name=f"농장{i}",consultancy_id=i) for i in (1,2)])
    vet=User(name="수의사",role="bansuk_vet",pin_hash="x",consultancy_id=1)
    other=User(name="다른 수의사",role="admin",pin_hash="x",consultancy_id=2)
    db.add_all([vet,other]);db.commit()
    assert office(db,vet)["notes"]==[]
    with pytest.raises(HTTPException):
        office(db,User(role="farm_owner"))
    db.execute(text("create table ev26_note(note_id text,title text,date_hint text,farm_id int,consultancy_id int,category text,body text)"))
    db.execute(text("create table ev26_document(note_id text,document_id text,transcription text,kind text,status text,sha256 text,file_data blob)"))
    db.execute(text("insert into ev26_note values ('yeongho-20261215-0010','농장1','2026-11-17',1,1,'사진',''),('bad','잘못된 연결','2026-11-17',2,1,'사진','')"))
    db.execute(text("insert into ev26_document(note_id,document_id,transcription,kind,status) values ('yeongho-20261215-0010','0010-002','확인','consult','partial'),('bad','0022-001','미연결','consult','partial')"))
    assert [n["saved"] for n in office(db,vet)["notes"]]==[False]
    assert not office(db,other)["notes"]
    create(1,Create(advisor="원장",visited=local_today(),issue="other",observation="점검",action="후속 확인",
                    source_key="yeongho-20261215-0010:0010-002"),db,vet)
    assert len(office(db,vet)["visits"])==1
    assert [n["saved"] for n in office(db,vet)["notes"]]==[True]
    assert not office(db,other)["visits"]
    from app.routers.consultations import photo
    from PIL import Image
    from io import BytesIO
    buf=BytesIO()
    Image.new("RGB",(1400,200)).save(buf,"JPEG")
    db.execute(text("update ev26_document set file_data=:data"),{"data":buf.getvalue()})
    assert office(db,vet)["notes"][0]["pages"][0]["document_id"]=="0010-002"
    assert photo("0010-002",False,db,vet).body==buf.getvalue()
    from app.routers.consultations import history
    assert history(1,db,vet)["visits"][0]["photos"]==["0010-002"]  # 방문 기록에 원본 사진이 붙는다
    db.execute(text("insert into ev26_document(note_id,document_id,kind,status,file_data) values ('yeongho-20261215-0010','0010-003','consult','partial',x'00')"))
    assert history(1,db,vet)["visits"][0]["photos"]==["0010-002"]  # 사진 하나에서 만든 기록은 그 사진만
    db.execute(text("update consultation_visit set source_key='yeongho-20261215-0010'"))
    assert history(1,db,vet)["visits"][0]["photos"]==["0010-002","0010-003"]  # 노트에서 옮긴 기록은 노트의 사진 전부
    db.execute(text("update consultation_visit set source_key='yeongho-20261215-0010:0010-002'"))
    db.execute(text("delete from ev26_document where document_id='0010-003'"))
    assert Image.open(BytesIO(photo("0010-002",True,db,vet).body)).width==1200
    for actor,key in [(other,"0010-002"),(vet,"0022-001"),(User(role="farm_owner"),"0010-002")]:
        with pytest.raises(HTTPException):
            photo(key,False,db,actor)
    db.execute(text("update ev26_note set farm_id=null where note_id='bad'"))
    assert len(office(db,vet)["notes"])==2
    assert not office(db,other)["notes"]
    db.execute(text("update ev26_document set kind='other'"))
    assert not office(db,vet)["notes"]
    with pytest.raises(HTTPException):
        photo("0010-002",False,db,vet)
    db.close()


def test_new_farm_from_visit():
    """방문 기록 중 목록에 없는 농장을 등록하면 의뢰처로 생기고, 바로 기록을 쓸 수 있다. 이름이 겹치면 막는다."""
    from app.routers.consultations import new_farm, NewFarm, office
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    db = Session(engine, expire_on_commit=False)
    c = Consultancy(name="컨설팅A")
    db.add(c); db.flush()
    vet = User(name="수의사", role="bansuk_vet", pin_hash="x", consultancy_id=c.id)
    owner = User(name="농장주", role="farm_owner", pin_hash="x")
    db.add_all([vet, owner]); db.commit()
    made = new_farm(NewFarm(name="  새농장 "), db, vet)
    assert made["name"] == "새농장" and made["test_only"]
    f = db.get(Farm, made["id"])
    assert f.consultancy_id == c.id and f.contract_type == "test_only"
    with pytest.raises(HTTPException) as e:
        new_farm(NewFarm(name="새농장"), db, vet)
    assert e.value.status_code == 409
    with pytest.raises(HTTPException):
        new_farm(NewFarm(name="다른농장"), db, owner)
    create(f.id, Create(advisor="수의사", visited=local_today(), issue="other", observation="첫 방문", action="상담"), db, vet)
    o = office(db, vet)
    assert [x for x in o["farms"] if x["id"] == f.id][0]["test_only"]
    assert o["visits"][0]["farm_id"] == f.id and o["visits"][0]["house"] is None



def test_visit_photos(tmp_path, monkeypatch):
    """현장 사진: 컨설팅사는 자기 기록에 올리고, 농장은 공유된 기록의 공개 사진만 본다."""
    import io, asyncio
    from urllib.parse import parse_qs, urlparse
    from PIL import Image
    from starlette.datastructures import UploadFile
    from app import storage as st
    from app.routers.consultations import add_photos, change_photo, delete_photo, visit_photo_file, PhotoChange
    monkeypatch.setattr(st.storage, "_root", tmp_path)
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    db = Session(engine, expire_on_commit=False)
    a, b = Consultancy(name="반석"), Consultancy(name="새업체")
    db.add_all([a, b]); db.flush()
    f = Farm(name="농장", consultancy_id=a.id)
    vet = User(name="원장", role="bansuk_vet", consultancy_id=a.id, pin_hash="x")
    other = User(name="수의사", role="bansuk_vet", consultancy_id=b.id, pin_hash="x")
    owner = User(name="농장주", role="farm_owner", pin_hash="x")
    db.add_all([f, vet, other, owner]); db.flush()
    db.add(UserFarm(user_id=owner.id, farm_id=f.id)); db.commit()
    v = create(f.id, Create(visited=local_today(), advisor="원장", issue="other", observation="관찰", action="조치"), db, vet)["id"]
    buf = io.BytesIO(); Image.new("RGB", (40, 30), "red").save(buf, "JPEG")
    up = lambda: [UploadFile(io.BytesIO(buf.getvalue()), filename="a.jpg")]
    out = asyncio.run(add_photos(f.id, v, up(), False, db, vet))
    assert out["saved"] == 1 and out["photos"][0]["w"] == 40
    out = asyncio.run(add_photos(f.id, v, up(), True, db, vet))
    pid = out["photos"][1]["id"]
    assert out["photos"][1]["internal"]
    with pytest.raises(HTTPException):  # 농장은 컨설팅사 기록에 사진을 올리지 못한다
        asyncio.run(add_photos(f.id, v, up(), False, db, owner))
    with pytest.raises(HTTPException):  # 다른 컨설팅사는 기록 자체가 보이지 않는다
        asyncio.run(add_photos(f.id, v, up(), False, db, other))
    change(f.id, v, Change(op="share"), db, vet)
    farm_view = history(f.id, db, owner)["visits"][0]
    assert len(farm_view["shots"]) == 1 and not farm_view["can_photo"]  # 내부용 사진은 농장에 안 보임
    change_photo(f.id, v, pid, PhotoChange(internal=False), db, vet)
    assert len(history(f.id, db, owner)["visits"][0]["shots"]) == 2
    url = farm_view["shots"][0]["thumb"]
    q = parse_qs(urlparse(url).query)
    pid0 = int(url.split("?")[0].split("/")[-2])
    assert visit_photo_file(pid0, "thumb", int(q["exp"][0]), q["sig"][0], db).body[:2] == b"\xff\xd8"
    with pytest.raises(HTTPException):  # 크기가 다르면 서명이 맞지 않음
        visit_photo_file(pid0, "full", int(q["exp"][0]), q["sig"][0], db)
    assert len(delete_photo(f.id, v, pid, db, vet)["photos"]) == 1
