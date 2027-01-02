import asyncio
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from .i18n import I18nJSONResponse, http_exception_handler, lang_middleware

from .bootstrap import ensure_admin
from .crypto import check_key
from .db import Base, SessionLocal, engine
from .services import monitor, reminders
from .routers import barns, consultations, admin, analysis, auth, cases, daily, dashboards, viz, epidemic, farmops, farm_reports, flocks, setup, records, groups, imports, monitoring, outbreaks, platform, platform_console, formats, references, lab, lab_desk, lab_sero, labeling, opinion_engine, overview, reports, vaccine_advice, vaccines, ventilation, weather


@asynccontextmanager
async def lifespan(_: FastAPI):
    check_key()
    monitor.install_log_handler()
    # SQLite(개발·테스트)는 바로 테이블을 만들고, PostgreSQL은 alembic upgrade head(start.sh)로 관리한다.
    if engine.dialect.name == "sqlite":
        Base.metadata.create_all(engine)
    with monitor.track("startup"), SessionLocal() as db:
        ensure_admin(db)
        from .consultancies import seed_all

        seed_all(db)  # 컨설팅사마다 기본 백신 목록·엔진 규칙 (없는 것만), 기본 컨설팅사는 매뉴얼 프로그램도
        from .breed_guides import ensure as ensure_guides

        ensure_guides(db)  # 국내 품종사 사양관리 지침 기준표 (로만·하이라인·이사, 없는 것만)
        from .services.flockcode import ensure_all as ensure_flock_codes

        ensure_flock_codes(db)  # 계군 고유번호가 없는 계군·성적서 (처음 한 번)
        from .services.labno import fill_serology, serology_state

        fill_serology(db)  # 번호 없이 가져온 혈청 성적서
        for row in serology_state(db):
            print("혈청 접수번호", row, flush=True)
        from .models import LabSubmission
        from .services.lab_history import counts

        cum = [c["n"] for c in counts(db, [i for (i,) in db.query(LabSubmission.farm_id).distinct()]).values()]
        print(f"누적 검사 성적서 2회 이상 {sum(n >= 2 for n in cum)}장, 3회 이상 {sum(n >= 3 for n in cum)}장", flush=True)
        from .services.input_fit import fit_all

        fit_all(db)  # 일보를 올렸는데 아직 입력 화면을 맞추지 않은 농장 (한 번만)
    from .services.reference_data import compute_all

    def refs() -> None:
        """자체 데이터 비교 기준(주령별 중앙값·사분위)과 농장별 예측 모델. 수십 초 걸릴 수 있어 서버를 막지 않게 뒤에서."""
        try:
            with monitor.track("references"), SessionLocal() as db2:
                compute_all(db2)
        except Exception:  # noqa: BLE001
            logging.getLogger("bansuk").exception("비교 기준 계산 실패")

    ref_task = None
    if engine.dialect.name == "sqlite":
        refs()  # 시험용 작은 DB는 바로
    elif not reminders.enabled():  # 켜져 있으면 알림 반복(reminders.loop)이 시작하자마자 하루 한 번 계산한다
        ref_task = asyncio.create_task(asyncio.to_thread(refs))
    task = asyncio.create_task(reminders.loop()) if reminders.enabled() else None
    yield
    for t in (task, ref_task):
        if t:
            t.cancel()


from .services.aliases import AliasMiddleware  # noqa: E402

app = FastAPI(
    title="반석 가금 생산·방역 관리 API",
    version="0.1.0",
    lifespan=lifespan,
    default_response_class=I18nJSONResponse,
)
app.middleware("http")(lang_middleware)
app.add_exception_handler(StarletteHTTPException, http_exception_handler)

_origins = os.environ.get("CORS_ORIGINS", "http://localhost:3000").split(",")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in _origins if o.strip()],
    allow_methods=["*"],
    allow_headers=["*"],
)
# 시연용 계정의 표시 이름 가리기 (설정이 있는 계정에만 작동, services/aliases.py)
app.add_middleware(AliasMiddleware)
# 가장 바깥: 처리하지 못한 예외·5xx를 플랫폼 관리자 콘솔(상태 감시)에 기록
app.add_middleware(monitor.MonitorMiddleware)
# 그보다 바깥: '농장 데모 둘러보기' 요청은 따로 된 데모 DB로 (app/demo_mode.py)
from .demo_mode import DemoMiddleware  # noqa: E402

app.add_middleware(DemoMiddleware)


@app.exception_handler(RequestValidationError)
async def _validation(request, exc: RequestValidationError):
    monitor.record_validation(request, exc.errors())
    return await request_validation_exception_handler(request, exc)


@app.get("/api/health")
def health():
    return {"ok": True}


app.include_router(auth.router)
from .routers import demo as demo_router  # noqa: E402

app.include_router(demo_router.router)
app.include_router(daily.router)
app.include_router(reports.router)
app.include_router(analysis.router)
app.include_router(admin.router)
app.include_router(cases.router)
app.include_router(flocks.router)
app.include_router(imports.router)
app.include_router(vaccines.router)
app.include_router(vaccine_advice.router)
from .routers import engine as engine_router  # noqa: E402

app.include_router(engine_router.router)
app.include_router(lab_desk.router)  # /api/lab/orders 등: lab의 /{sid}보다 먼저
app.include_router(lab_sero.router)  # /api/lab/sero/patterns
app.include_router(opinion_engine.router)  # /api/opinion-engine/…
app.include_router(lab.router)
app.include_router(epidemic.router)
app.include_router(labeling.router)
app.include_router(overview.router)
app.include_router(farmops.router)
app.include_router(setup.router)
app.include_router(records.router)
app.include_router(farm_reports.router)
from .routers import advice, flock_compare, house_plan, program_use  # noqa: E402

app.include_router(house_plan.router)
app.include_router(program_use.router)
app.include_router(flock_compare.router)
app.include_router(advice.router)
app.include_router(ventilation.router)
app.include_router(barns.router)
app.include_router(groups.router)
app.include_router(dashboards.router)
app.include_router(viz.router)
app.include_router(platform.router)
app.include_router(platform_console.router)
app.include_router(formats.router)
app.include_router(monitoring.router)
app.include_router(outbreaks.router)
app.include_router(references.router)
app.include_router(consultations.router)
app.include_router(weather.router)


# 운영: 빌드한 화면(frontend/out)을 같은 서버에서 내보낸다 (포트 하나, CORS 불필요).
# API 경로가 먼저 등록되어 있으므로 /api/* 는 영향받지 않는다.
_front = Path(os.environ.get("FRONTEND_DIR", Path(__file__).resolve().parents[2] / "frontend" / "out"))
if _front.is_dir():
    app.mount("/", StaticFiles(directory=_front, html=True), name="frontend")
