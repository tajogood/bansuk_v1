import datetime as dt
import pytest
from sqlalchemy.orm import Session
from sqlalchemy import create_engine
from fastapi import HTTPException
from app.db import Base
from app.models import Consultancy, UserFarm, Farm, House, DailyRecord, User
from app.routers.consultations import create, change, history, Create, Change, local_today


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
