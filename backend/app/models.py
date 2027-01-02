"""데이터 모델 (1단계: 생산 MVP 범위).

설계서 6절의 테이블 중 생산 입력에 필요한 것부터 구현한다.
계산값(산란율, 일령 등)은 저장하지 않고 services/metrics.py에서 매번 계산한다.
"""
from __future__ import annotations

import datetime as dt

from sqlalchemy import (
    JSON,
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    false,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base
from .settings import DEFAULT_EGGS_PER_TRAY, DEFAULT_GRADES


class Consultancy(Base):
    """농장 컨설팅사. 농장·직원·백신 목록·프로그램·규칙·공급처는 모두 한 컨설팅사에 속하고,
    다른 컨설팅사의 것은 보이지 않는다. 한 농장은 한 컨설팅사와만 계약한다."""

    __tablename__ = "consultancy"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(100), unique=True)
    note: Mapped[str | None] = mapped_column(String(300))
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class FarmGroup(Base):
    """농장 그룹(회사): 한 회사가 여러 농장을 운영할 때 묶어서 본다."""

    __tablename__ = "farm_group"
    __table_args__ = (UniqueConstraint("consultancy_id", "name", name="uq_group_consultancy_name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    note: Mapped[str | None] = mapped_column(String(300))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class Farm(Base):
    __tablename__ = "farm"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(100))
    code: Mapped[str | None] = mapped_column(String(20))  # 약칭: 계군 고유번호 앞에 붙는다 (예: 다라 → 다라-260608-1L)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    group_id: Mapped[int | None] = mapped_column(ForeignKey("farm_group.id"), index=True)
    region: Mapped[str | None] = mapped_column(String(100))
    # program: 반석 백신프로그램 운영 / test_only: 검사만 의뢰
    contract_type: Mapped[str] = mapped_column(String(20), default="program")
    contract_start: Mapped[dt.date | None] = mapped_column(Date)
    contract_end: Mapped[dt.date | None] = mapped_column(Date)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    # 이 농장 엑셀을 읽는 파서 (app/importers의 FORMATS 키). 새 농장 양식은 개발해서 등록한다.
    importer: Mapped[str | None] = mapped_column(String(40))
    # 이 날짜 이전 기록은 업로드해도 넣지 않는다 (예: 9년치 일보 파일에서 최근 3년만)
    import_since: Mapped[dt.date | None] = mapped_column(Date)
    # 지도 표시용 위치 (관리 화면에서 지도를 눌러 정한다). 없으면 도 중심 근처에 대략 표시한다.
    lat: Mapped[float | None] = mapped_column(Float)
    lng: Mapped[float | None] = mapped_column(Float)
    # 농장주가 설정 화면에서 넣는 정보
    farm_no: Mapped[str | None] = mapped_column(String(30))  # 농장식별번호 (가금 이력)
    egg_code: Mapped[str | None] = mapped_column(String(10))  # 난각 생산자 고유번호 (5자리)
    housing_env: Mapped[int | None] = mapped_column(Integer)  # 사육환경번호 1 방사 2 평사 3 개선케이지 4 기존케이지
    licensed_birds: Mapped[int | None] = mapped_column(Integer)  # 허가(등록) 사육 두수
    address: Mapped[str | None] = mapped_column(String(200))
    owner_name: Mapped[str | None] = mapped_column(String(50))
    phone: Mapped[str | None] = mapped_column(String(30))
    # 컨설팅사가 적어 두는 농장 특이사항 (연구원도 검사할 때 본다)
    note: Mapped[str | None] = mapped_column(Text)

    houses: Mapped[list[House]] = relationship(back_populates="farm", order_by="House.sort_order")
    config: Mapped[FarmInputConfig | None] = relationship(back_populates="farm", uselist=False)


class FarmInputConfig(Base):
    """농장별 일일 입력 화면 설정. 농장마다 기록하는 항목이 달라서 화면을 맞춘다."""

    __tablename__ = "farm_input_config"

    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), primary_key=True)
    egg_unit: Mapped[str] = mapped_column(String(10), default="tray")  # tray(판) | egg(개)
    eggs_per_tray: Mapped[int] = mapped_column(Integer, default=DEFAULT_EGGS_PER_TRAY)
    grades: Mapped[list] = mapped_column(JSON, default=lambda: list(DEFAULT_GRADES))
    show_feed: Mapped[bool] = mapped_column(Boolean, default=True)
    show_water: Mapped[bool] = mapped_column(Boolean, default=True)
    show_temp: Mapped[bool] = mapped_column(Boolean, default=True)
    show_humidity: Mapped[bool] = mapped_column(Boolean, default=True)
    show_egg_weight: Mapped[bool] = mapped_column(Boolean, default=False)
    show_cull: Mapped[bool] = mapped_column(Boolean, default=True)  # 도태
    show_light: Mapped[bool] = mapped_column(Boolean, default=True)  # 점등 시간
    show_out_temp: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")  # 외기 최저·최고
    show_feed_in: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")  # 사료 입고
    show_male: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")  # 수탉 수·폐사 (유정란)
    show_floor: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")  # 방란(바닥란)
    # 올린 일보에 맞춰 입력 항목을 정한 때 (관리자가 직접 고쳐도 적는다: 그 뒤로는 자동으로 바꾸지 않는다)
    fitted_at: Mapped[dt.datetime | None] = mapped_column(DateTime)

    farm: Mapped[Farm] = relationship(back_populates="config")


class House(Base):
    __tablename__ = "house"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    name: Mapped[str] = mapped_column(String(50))
    kind: Mapped[str] = mapped_column(String(20), default="laying")  # laying | rearing
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    capacity: Mapped[int | None] = mapped_column(Integer)  # 수용 두수
    area_m2: Mapped[float | None] = mapped_column(Float)  # 사육 면적 ㎡
    housing: Mapped[str | None] = mapped_column(String(20))  # cage | aviary | floor | free
    tiers: Mapped[int | None] = mapped_column(Integer)  # 케이지 단수
    silo_count: Mapped[int | None] = mapped_column(Integer)
    silo_t: Mapped[float | None] = mapped_column(Float)  # 사일로 전체 용량 t
    # 이 계사의 기준 사양 (품종사 기준표 등). 동마다 품종이 다를 수 있어서. 없으면 농장 기본값 → 계군 품종 순
    reference_set_id: Mapped[int | None] = mapped_column(ForeignKey("reference_set.id", ondelete="SET NULL"))

    farm: Mapped[Farm] = relationship(back_populates="houses")


class Flock(Base):
    """계군: 같은 날 입추한 닭 무리. 모든 기록의 기준 단위."""

    __tablename__ = "flock"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    name: Mapped[str | None] = mapped_column(String(100))
    placed_on: Mapped[dt.date] = mapped_column(Date)
    placed_count: Mapped[int] = mapped_column(Integer)
    breed: Mapped[str | None] = mapped_column(String(50))  # 예: 갈색, 백색, Hy-Line Brown
    # 이 계군만 다른 비교 기준을 쓸 때 (없으면 농장 기본값 → 품종에 맞는 기준)
    reference_set_id: Mapped[int | None] = mapped_column(ForeignKey("reference_set.id", ondelete="SET NULL"))
    hatchery: Mapped[str | None] = mapped_column(String(100))
    placed_age_days: Mapped[int | None] = mapped_column(Integer)  # 입추 때 일령 (중추 구입이면 100일 넘게)
    source: Mapped[str | None] = mapped_column(String(20))  # chick(병아리) | pullet(중추 구입) | own(자체 육성)
    unit_price: Mapped[float | None] = mapped_column(Float)  # 마리당 구입 단가
    extra_count: Mapped[int | None] = mapped_column(Integer)  # 덤 수수 (입추 수수에 포함)
    status: Mapped[str] = mapped_column(String(20), default="laying")  # rearing | laying | closed
    closed_on: Mapped[dt.date | None] = mapped_column(Date)
    close_reason: Mapped[str | None] = mapped_column(String(20))  # shipped(출하) | culled(도태) | other
    close_note: Mapped[str | None] = mapped_column(String(500))
    # 적용 중인 백신프로그램 표시 이름 (분석·보고서용 캐시). 실제 적용 이력은 FlockProgram에 있고,
    # 적용·변경할 때 services.vaccines가 이 값을 함께 고친다. 비어 있으면 미적용.
    program_name: Mapped[str | None] = mapped_column(String(100))

    locations: Mapped[list[FlockLocation]] = relationship(
        back_populates="flock", order_by="FlockLocation.from_date"
    )

    @property
    def code(self) -> str | None:
        """지금(마지막) 계사의 계군 고유번호."""
        return next((x.code for x in reversed(self.locations) if x.code), None)


class FlockLocation(Base):
    """계군이 어느 계사에 언제부터 언제까지 있었는지 (육성사 → 성계사 이동 이력)."""

    __tablename__ = "flock_location"

    id: Mapped[int] = mapped_column(primary_key=True)
    flock_id: Mapped[int] = mapped_column(ForeignKey("flock.id"), index=True)
    house_id: Mapped[int] = mapped_column(ForeignKey("house.id"), index=True)
    from_date: Mapped[dt.date] = mapped_column(Date)
    to_date: Mapped[dt.date | None] = mapped_column(Date)
    start_count: Mapped[int | None] = mapped_column(Integer)  # 전입 수수
    # 이 계사에 있는 동안의 계군 고유번호 (농장-입추일-동+B/L). 저장할 때 자동으로 맞춘다 (services/flockcode.py)
    code: Mapped[str | None] = mapped_column(String(60), index=True)

    flock: Mapped[Flock] = relationship(back_populates="locations")


class User(Base):
    """계정. 로그인 아이디는 이메일. 이메일과 휴대폰 번호(연락처, 선택)는 암호화해 저장하고(*_enc),
    찾을 때는 블라인드 인덱스(*_idx)로 찾는다. 비밀번호는 scrypt 해시만 저장한다.
    이메일을 아직 등록하지 않은 예전 계정만 휴대폰 번호로 로그인할 수 있고, 로그인하면 이메일을 먼저 등록해야 한다."""

    __tablename__ = "app_user"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(50))
    email_enc: Mapped[str | None] = mapped_column(String(400))
    email_idx: Mapped[str | None] = mapped_column(String(64), unique=True)
    phone_enc: Mapped[str | None] = mapped_column(String(200))
    phone_idx: Mapped[str | None] = mapped_column(String(64), unique=True)
    pin_hash: Mapped[str] = mapped_column(String(200))
    # admin(반석 관리자) | bansuk_vet(수의사·연구원) | bansuk_staff(반석 직원) | farm_owner(농장)
    role: Mapped[str] = mapped_column(String(20), default="farm_owner")
    # 컨설팅사 직원(admin·bansuk_vet·bansuk_staff)의 소속. 농장 쪽 계정은 연결된 농장의 컨설팅사를 따른다.
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    # 관리자가 만든 임시 비밀번호 상태. 첫 로그인에서 새 비밀번호를 정해야 다른 화면을 쓸 수 있다.
    must_change_pin: Mapped[bool] = mapped_column(Boolean, default=True)
    # 이 계정에서만 쓰는 표시 이름 가리기: {"replace": {"실제 이름": "보일 이름"}, "mask": ["address", ...]}
    # (시연용 계정에서 농장·지역이 드러나지 않게. 실제 데이터는 바꾸지 않는다 — services/aliases.py)
    display_aliases: Mapped[dict | None] = mapped_column(JSON)
    temp_expires_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    failed_count: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[dt.datetime | None] = mapped_column(DateTime)
    last_login_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    pin_changed_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())

    @property
    def phone(self) -> str:
        from .crypto import decrypt

        return decrypt(self.phone_enc) if self.phone_enc else ""

    def set_phone(self, phone: str | None) -> None:
        from .crypto import blind_index, encrypt
        from .security import normalize_phone

        p = normalize_phone(phone or "")
        self.phone_enc = encrypt(p) if p else None
        self.phone_idx = blind_index(p) if p else None

    @property
    def email(self) -> str:
        from .crypto import decrypt

        return decrypt(self.email_enc) if self.email_enc else ""

    def set_email(self, email: str) -> None:
        from .crypto import blind_index, encrypt
        from .security import normalize_email

        e = normalize_email(email)
        self.email_enc = encrypt(e)
        self.email_idx = blind_index("email:" + e)  # 번호와 같은 글자열이 되지 않게 앞에 표시


class UserFarm(Base):
    __tablename__ = "user_farm"

    user_id: Mapped[int] = mapped_column(ForeignKey("app_user.id"), primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), primary_key=True)


class UserHouse(Base):
    """동 담당 직원이 입력할 수 있는 계사."""

    __tablename__ = "user_house"

    user_id: Mapped[int] = mapped_column(ForeignKey("app_user.id"), primary_key=True)
    house_id: Mapped[int] = mapped_column(ForeignKey("house.id"), primary_key=True)


class AuthToken(Base):
    """로그인 토큰. 토큰 원문은 기기에만 있고 DB에는 SHA-256 값만 둔다."""

    __tablename__ = "auth_token"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("app_user.id"), index=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())
    expires_at: Mapped[dt.datetime] = mapped_column(DateTime)


class AuditLog(Base):
    """계정·농장 관리 기록 (누가 언제 무엇을 바꿨는지). 비밀번호 값은 남기지 않는다."""

    __tablename__ = "audit_log"

    id: Mapped[int] = mapped_column(primary_key=True)
    at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), index=True)
    actor_id: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    action: Mapped[str] = mapped_column(String(40))
    target_user_id: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    target_farm_id: Mapped[int | None] = mapped_column(ForeignKey("farm.id"))
    detail: Mapped[dict | None] = mapped_column(JSON)


class IssuedReport(Base):
    """발행한 정식 보고서. 발행 시점의 계산 결과를 그대로 고정해, 나중에 데이터가 바뀌어도
    같은 번호의 보고서는 같은 내용을 보여준다 (대외 제출용 신뢰성)."""

    __tablename__ = "issued_report"

    id: Mapped[int] = mapped_column(primary_key=True)
    report_no: Mapped[str] = mapped_column(String(40), unique=True)
    kind: Mapped[str] = mapped_column(String(30), default="flock_performance")
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    flock_id: Mapped[int | None] = mapped_column(ForeignKey("flock.id"))
    params: Mapped[dict] = mapped_column(JSON)
    payload: Mapped[dict] = mapped_column(JSON)
    fingerprint: Mapped[str] = mapped_column(String(32))
    reviewer_note: Mapped[str | None] = mapped_column(Text)
    issued_by: Mapped[int] = mapped_column(ForeignKey("app_user.id"))
    issued_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class AnalysisDashboard(Base):
    """반석 분석기에서 만든 편집 가능한 대시보드. 위젯마다 쿼리와 차트 설정을 저장하고, 열 때 다시 계산한다."""

    __tablename__ = "analysis_dashboard"

    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int] = mapped_column(ForeignKey("app_user.id"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    shared: Mapped[bool] = mapped_column(Boolean, default=False)  # 반석 팀 전체에 공유
    widgets: Mapped[list] = mapped_column(JSON, default=list)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class DailyValues:
    """생산일보 한 줄의 수치. 농장의 일일 기록(DailyRecord)과 컨설팅사 보관분(ProgramUseDay)이 같은 칸을 쓴다."""

    mortality: Mapped[int | None] = mapped_column(Integer)
    cull: Mapped[int | None] = mapped_column(Integer)
    shipped: Mapped[int | None] = mapped_column(Integer)  # 일부 출하·전출 (전량 출하는 계군 종료)
    male_count: Mapped[int | None] = mapped_column(Integer)  # 수탉 수 (유정란 농장)
    male_mortality: Mapped[int | None] = mapped_column(Integer)  # 수탉 폐사

    # 규격별 산란수 (개 단위로 저장. 화면에서는 판 단위로 입력 가능)
    egg_jumbo: Mapped[int | None] = mapped_column(Integer)
    egg_xl: Mapped[int | None] = mapped_column(Integer)
    egg_l: Mapped[int | None] = mapped_column(Integer)
    egg_m: Mapped[int | None] = mapped_column(Integer)
    egg_s: Mapped[int | None] = mapped_column(Integer)
    egg_double: Mapped[int | None] = mapped_column(Integer)
    egg_mudae: Mapped[int | None] = mapped_column(Integer)
    egg_muzung: Mapped[int | None] = mapped_column(Integer)
    egg_crack: Mapped[int | None] = mapped_column(Integer)
    egg_broken: Mapped[int | None] = mapped_column(Integer)
    # 농장별 분류 (분류 이름이 농장마다 달라 서로 합치지 않는다)
    egg_pass: Mapped[int | None] = mapped_column(Integer)  # 합격란
    egg_light: Mapped[int | None] = mapped_column(Integer)  # 경란
    egg_dirty: Mapped[int | None] = mapped_column(Integer)  # 오란(오염란)
    egg_fertile: Mapped[int | None] = mapped_column(Integer)  # 유정란
    egg_smallmed: Mapped[int | None] = mapped_column(Integer)  # 중소란
    egg_blood: Mapped[int | None] = mapped_column(Integer)  # 혈란·파기
    egg_floor: Mapped[int | None] = mapped_column(Integer)  # 방란(바닥란): 위치 분류라 총산란에 더하지 않는다

    egg_weight: Mapped[float | None] = mapped_column(Float)  # g
    body_weight: Mapped[float | None] = mapped_column(Float)  # g
    feed_kg: Mapped[float | None] = mapped_column(Float)
    water_l: Mapped[float | None] = mapped_column(Float)
    temp_min: Mapped[float | None] = mapped_column(Float)
    temp_max: Mapped[float | None] = mapped_column(Float)
    humidity: Mapped[float | None] = mapped_column(Float)  # %
    light_hours: Mapped[float | None] = mapped_column(Float)  # 하루 점등 시간
    out_temp_min: Mapped[float | None] = mapped_column(Float)  # 외기온도
    out_temp_max: Mapped[float | None] = mapped_column(Float)
    uniformity: Mapped[float | None] = mapped_column(Float)  # 체중 균일도 %
    feed_in_kg: Mapped[float | None] = mapped_column(Float)  # 사료 입고
    feed_brand: Mapped[str | None] = mapped_column(String(40))  # 사료 회사
    feed_type: Mapped[str | None] = mapped_column(String(40))  # 사료 종류 (산란중기, 피크사료 등)

    def egg(self, grade: str) -> int | None:
        return getattr(self, f"egg_{grade}")


class DailyRecord(DailyValues, Base):
    """계사별 하루 생산 기록. 원자료만 저장한다."""

    __tablename__ = "daily_record"
    __table_args__ = (UniqueConstraint("house_id", "date", name="uq_daily_house_date"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    house_id: Mapped[int] = mapped_column(ForeignKey("house.id"), index=True)
    flock_id: Mapped[int | None] = mapped_column(ForeignKey("flock.id"), index=True)
    date: Mapped[dt.date] = mapped_column(Date, index=True)

    # 수수: 그날 끝 기준. 보통 전일 수수 - 폐사 - 도태로 자동 계산하고,
    # 실사 등으로 직접 고친 날은 bird_count_manual=True로 표시해 자동 재계산에서 뺀다.
    bird_count: Mapped[int | None] = mapped_column(Integer)
    bird_count_manual: Mapped[bool] = mapped_column(Boolean, default=False)
    memo: Mapped[str | None] = mapped_column(Text)

    source: Mapped[str] = mapped_column(String(20), default="manual")  # manual | upload | sensor
    entered_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    updated_at: Mapped[dt.datetime] = mapped_column(
        DateTime, server_default=func.now(), onupdate=func.now()
    )


# ---------------------------------------------------------------------------
# 폐사 신고와 부검
# ---------------------------------------------------------------------------

class NecropsyCase(Base):
    """폐사 신고 한 건 = 부검 한 건. 신고 → 일정 조정 → 일정 확정 → 부검 완료 → 결과 공유.

    status:
      reported    농장이 신고함, 반석이 일정을 제안해야 함
      scheduling  일정 조정 중 (awaiting = 지금 답할 쪽: farm | bansuk)
      scheduled   일정 확정
      done        부검을 했고 결과를 쓰는 중 (농장에는 아직 안 보임)
      shared      결과를 농장에 공유함
      cancelled   취소
    """

    __tablename__ = "necropsy_case"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    house_id: Mapped[int | None] = mapped_column(ForeignKey("house.id"))
    flock_id: Mapped[int | None] = mapped_column(ForeignKey("flock.id"))
    status: Mapped[str] = mapped_column(String(20), default="reported", index=True)
    awaiting: Mapped[str | None] = mapped_column(String(10))  # farm | bansuk

    # 신고 (농장)
    reported_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    reported_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())
    dead_count: Mapped[int | None] = mapped_column(Integer)
    onset: Mapped[str | None] = mapped_column(String(20))  # today | yesterday | days_2_3 | week
    symptoms: Mapped[list] = mapped_column(JSON, default=list)  # 코드 목록
    report_note: Mapped[str | None] = mapped_column(Text)

    # 일정
    proposals: Mapped[list] = mapped_column(JSON, default=list)  # [{"at": iso, "by": "bansuk"|"farm"}]
    scheduled_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    vet_id: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))

    # 부검 결과 (반석)
    performed_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    birds_examined: Mapped[int | None] = mapped_column(Integer)
    findings: Mapped[list] = mapped_column(JSON, default=list)  # [{"organ": code, "lesions": [code], "note": str}]
    suspected: Mapped[list] = mapped_column(JSON, default=list)  # 질병 코드 또는 직접 입력
    samples: Mapped[list] = mapped_column(JSON, default=list)  # 검체 코드
    summary: Mapped[str | None] = mapped_column(Text)  # 소견 요약 (농장에 보임)
    advice: Mapped[str | None] = mapped_column(Text)  # 농장 권고 사항 (농장에 보임)
    internal_note: Mapped[str | None] = mapped_column(Text)  # 반석 내부 메모 (농장에 안 보임)
    final_diagnosis: Mapped[str | None] = mapped_column(Text)  # 최종 진단 설명 (농장에 보임)
    final_diseases: Mapped[list] = mapped_column(JSON, default=list)  # 최종 진단 질병 코드 (통계·유행 질병에 씀)
    diagnosed_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    diagnosed_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    shared_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class CaseEvent(Base):
    """부검 건의 진행 기록과 메시지 (화면의 타임라인). 문구는 화면에서 kind+data로 만든다."""

    __tablename__ = "case_event"

    id: Mapped[int] = mapped_column(primary_key=True)
    case_id: Mapped[int] = mapped_column(ForeignKey("necropsy_case.id"), index=True)
    at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())
    author_id: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    # reported | proposed | requested | accepted | confirmed | message | done | shared | cancelled | photos
    kind: Mapped[str] = mapped_column(String(20))
    data: Mapped[dict | None] = mapped_column(JSON)


class CasePhoto(Base):
    """부검 사진. 파일은 저장소(개발: 디스크, 운영: S3)에 두고 여기에는 위치만.

    source: case (부검 건에서 올림) | archive (지난 사진 일괄 업로드, 부검 건 없음)
    사진 태깅(반석 전용): label_status todo → done (또는 skip), 사진 단위 질병은 diseases,
    장기 영역은 PhotoRegion.
    """

    __tablename__ = "case_photo"

    id: Mapped[int] = mapped_column(primary_key=True)
    case_id: Mapped[int | None] = mapped_column(ForeignKey("necropsy_case.id"), index=True)
    source: Mapped[str] = mapped_column(String(10), default="case")
    farm_id: Mapped[int | None] = mapped_column(ForeignKey("farm.id"), index=True)  # archive 사진의 농장 (선택)
    # 사진을 올린 컨설팅사 (농장 없는 지난 사진도 다른 컨설팅사에 보이지 않게)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    stage: Mapped[str] = mapped_column(String(10))  # report(농장 신고 때) | necropsy(부검 때) | archive
    key: Mapped[str] = mapped_column(String(200))  # 원본 저장 위치
    thumb_key: Mapped[str] = mapped_column(String(200))
    sha256: Mapped[str | None] = mapped_column(String(64), index=True)  # 같은 사진 두 번 올리기 방지
    width: Mapped[int | None] = mapped_column(Integer)
    height: Mapped[int | None] = mapped_column(Integer)
    taken_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    caption: Mapped[str | None] = mapped_column(String(200))
    tags: Mapped[dict] = mapped_column(JSON, default=dict)
    label_status: Mapped[str] = mapped_column(String(10), default="todo", index=True)  # todo | done | skip
    diseases: Mapped[list] = mapped_column(JSON, default=list)  # 수의사가 정한 질병 코드 (없으면 [])
    normal: Mapped[bool] = mapped_column(Boolean, default=False)  # 이상 소견 없음
    label_note: Mapped[str | None] = mapped_column(String(300))
    labeled_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    labeled_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    auto_model: Mapped[str | None] = mapped_column(String(60))  # 자동 표시한 모델 버전
    auto_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    uploaded_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    uploaded_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())
    # 학습용 설명 (사진에 보이는 것을 글로, 그리고 그 해석의 한계). 수의사가 고칠 수 있다
    ext_id: Mapped[str | None] = mapped_column(String(20))  # 가져온 주석 자료의 사진 번호 (예: C0001)
    observation: Mapped[str | None] = mapped_column(Text)
    limitations: Mapped[str | None] = mapped_column(Text)
    # 가져온 자료 정보: 자료 이름, 원본 묶음(source_group), 비슷한 장면(scene_link), 학습/검증/시험 분할,
    # 파일명 단서(미검증), 원본 파일 이름들. 모델 입력에는 쓰지 않는다 (질병명이 새어 들어가지 않게)
    dataset: Mapped[dict | None] = mapped_column(JSON)


class PhotoRegion(Base):
    """사진 속 장기 영역 하나. 좌표는 사진 크기에 대한 비율(0~1)이라 원본·축소본 어디에나 맞는다.

    source: manual (수의사가 그림) | auto (모델이 잡음) | import (가져온 주석 자료, 수의사 미검증)
    status: suggested (모델 제안·가져온 주석, 확인 전) | confirmed (수의사 확인·직접 그림)
    kind: organ (장기·구조 영역) | finding (눈에 띄는 색·형태 부위. parent 는 그 부위가 놓인 장기 영역)
    label: 자유 이름 (예: '구강점막', '적색분지선군'). organ 은 학습용 장기 분류 코드
    condition: 장기 영역이 정상인지 비정상인지 (장기별 정상/비정상 학습 자료)
    """

    __tablename__ = "photo_region"

    id: Mapped[int] = mapped_column(primary_key=True)
    photo_id: Mapped[int] = mapped_column(ForeignKey("case_photo.id"), index=True)
    organ: Mapped[str] = mapped_column(String(30))
    lesions: Mapped[list] = mapped_column(JSON, default=list)
    points: Mapped[list] = mapped_column(JSON, default=list)  # [[x, y], …] 비율
    source: Mapped[str] = mapped_column(String(10), default="manual")
    status: Mapped[str] = mapped_column(String(10), default="confirmed")
    score: Mapped[float | None] = mapped_column(Float)
    model: Mapped[str | None] = mapped_column(String(60))
    kind: Mapped[str] = mapped_column(String(10), default="organ", server_default="organ")
    label: Mapped[str | None] = mapped_column(String(60))
    parent_id: Mapped[int | None] = mapped_column(ForeignKey("photo_region.id", ondelete="SET NULL"))
    # 장기 영역의 상태: normal(정상) | abnormal(비정상) | None(판단 전). 소견이 있으면 비정상으로 본다
    condition: Mapped[str | None] = mapped_column(String(10))
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    updated_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class Notification(Base):
    """앱 안 알림. 문구는 화면에서 kind+data로 만든다 (한국어·영어)."""

    __tablename__ = "notification"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("app_user.id"), index=True)
    case_id: Mapped[int | None] = mapped_column(ForeignKey("necropsy_case.id"))
    kind: Mapped[str] = mapped_column(String(30))
    dedupe_key: Mapped[str | None] = mapped_column(String(80), index=True)  # 같은 알림 두 번 안 보내기 (접종 알림 등)
    data: Mapped[dict | None] = mapped_column(JSON)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), index=True)
    read_at: Mapped[dt.datetime | None] = mapped_column(DateTime)


# ---------------------------------------------------------------------------
# 농장 엑셀 업로드
# ---------------------------------------------------------------------------

class ImportBatch(Base):
    """엑셀 업로드 한 번. preview(미리보기) → applied(반영) → reverted(되돌림) | discarded(취소)."""

    __tablename__ = "import_batch"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    importer: Mapped[str] = mapped_column(String(40))
    filename: Mapped[str] = mapped_column(String(255))
    file_key: Mapped[str] = mapped_column(String(200))  # 원본 파일 보관 위치
    rows_key: Mapped[str | None] = mapped_column(String(200))  # 파싱한 행 (JSON) 보관 위치
    status: Mapped[str] = mapped_column(String(20), default="preview")
    overwrite_manual: Mapped[bool] = mapped_column(Boolean, default=False)
    summary: Mapped[dict] = mapped_column(JSON, default=dict)
    uploaded_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    uploaded_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())
    applied_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    reverted_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    reverted_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))


class ImportChange(Base):
    """반영 때 바꾼 일일 기록 하나 (되돌리기용). created면 지우고, updated면 이전 값으로 돌린다."""

    __tablename__ = "import_change"

    id: Mapped[int] = mapped_column(primary_key=True)
    batch_id: Mapped[int] = mapped_column(ForeignKey("import_batch.id"), index=True)
    record_id: Mapped[int] = mapped_column(Integer, index=True)
    action: Mapped[str] = mapped_column(String(10))  # created | updated
    before: Mapped[dict | None] = mapped_column(JSON)


# ---------------------------------------------------------------------------
# 백신 프로그램
# ---------------------------------------------------------------------------

class Vaccine(Base):
    """백신 마스터. 혼합백신은 components에 성분(대상 질병·균주)을 여러 개 적는다."""

    __tablename__ = "vaccine"

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    maker: Mapped[str | None] = mapped_column(String(100))
    kind: Mapped[str] = mapped_column(String(20), default="live")  # live | inactivated | vector | other
    route: Mapped[str] = mapped_column(String(20), default="spray")  # 기본 접종 경로
    components: Mapped[list] = mapped_column(JSON, default=list)  # [{"disease": "nd", "strain": "La Sota"}]
    note: Mapped[str | None] = mapped_column(Text)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    # 반석이 제품마다 적는 정보 (일반 지식보다 먼저 보여 줌)
    dose_default: Mapped[str | None] = mapped_column(String(40))  # 기본 용량 (예: 0.5 mL, 1수분)
    usage_note: Mapped[str | None] = mapped_column(Text)  # 용법 (희석·투여 방법)
    traits_note: Mapped[str | None] = mapped_column(Text)  # 특성 (균주·면역 형성·주의)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class VaccineProgram(Base):
    """백신 프로그램 (버전 관리). 계군에 적용된 프로그램은 고치지 않고 새 버전으로 만든다."""

    __tablename__ = "vaccine_program"

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    version: Mapped[int] = mapped_column(Integer, default=1)
    based_on_id: Mapped[int | None] = mapped_column(ForeignKey("vaccine_program.id"))
    description: Mapped[str | None] = mapped_column(Text)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    # 농장 전용 프로그램이면 농장 (없으면 반석 공용)
    farm_id: Mapped[int | None] = mapped_column(ForeignKey("farm.id"), index=True)
    # 이 버전을 만든 기준일 (보통 적용할 계군의 입추일)
    ref_date: Mapped[dt.date | None] = mapped_column(Date)
    # 이 버전에서 바꾼 것과 이유: [{"rule": "R7", "text": "ILT 35→26일령", "reason": "..."}]
    change_log: Mapped[list | None] = mapped_column(JSON)
    # draft(초안: 마음대로 고침, 계군 적용 불가) | published(확정) | discarded(버린 초안, 이력만 남음)
    status: Mapped[str] = mapped_column(String(10), default="published", server_default="published")
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())

    @property
    def label(self) -> str:
        return f"{self.name} v{self.version}"


class ProgramItem(Base):
    """프로그램의 접종 항목: 몇 일령에 어떤 백신을 어떤 경로로."""

    __tablename__ = "program_item"

    id: Mapped[int] = mapped_column(primary_key=True)
    program_id: Mapped[int] = mapped_column(ForeignKey("vaccine_program.id"), index=True)
    age_days: Mapped[int] = mapped_column(Integer)
    vaccine_id: Mapped[int] = mapped_column(ForeignKey("vaccine.id"))
    route: Mapped[str | None] = mapped_column(String(20))  # 없으면 백신 기본 경로
    note: Mapped[str | None] = mapped_column(String(300))
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    dose: Mapped[str | None] = mapped_column(String(40))  # 용량 (예: 0.5 mL, 1수분)
    mix_group: Mapped[str | None] = mapped_column(String(8))  # 같은 날 섞거나 같이 하는 묶음 (예: ILT+MG+FP 쌍침 = A)
    optional: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())  # 조건부 항목 (조건이 맞을 때만)
    condition: Mapped[str | None] = mapped_column(String(200))  # 조건 (예: ILT 국내 유행 시)
    window_days: Mapped[int | None] = mapped_column(Integer)  # 허용 범위 ±일 (예: 1~9일령이면 5일령 ±4)


class ProgramRevision(Base):
    """프로그램을 저장할 때마다 남기는 이력: 그때의 일정 전체, 바뀐 것, 이유, 누가·언제."""

    __tablename__ = "program_revision"

    id: Mapped[int] = mapped_column(primary_key=True)
    program_id: Mapped[int] = mapped_column(ForeignKey("vaccine_program.id"), index=True)
    family: Mapped[str] = mapped_column(String(100), index=True)  # 프로그램 이름 (저장 당시)
    # create | edit | meta | version | publish | discard | fork | advice | import
    action: Mapped[str] = mapped_column(String(12))
    status: Mapped[str] = mapped_column(String(10))  # 저장 뒤 상태
    items: Mapped[list] = mapped_column(JSON, default=list)
    meta: Mapped[dict | None] = mapped_column(JSON)  # 이름·설명·사용 여부·농장
    diff: Mapped[list | None] = mapped_column(JSON)
    meta_changes: Mapped[list | None] = mapped_column(JSON)
    source_program_id: Mapped[int | None] = mapped_column(ForeignKey("vaccine_program.id"))  # 새 버전·복제의 원본
    reason: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class CheckRule(Base):
    """백신프로그램 엔진 규칙. kind=check(점검) | suggest(추천 R1~R17) | setting(엔진 기준값).

    점검 규칙은 template + params로 정의하고 엔진(services/check_engine.py)이 해석한다.
    builtin=True는 기본 제공 규칙(초기화 가능), False는 반석이 만든 규칙.
    """

    __tablename__ = "check_rule"
    __table_args__ = (UniqueConstraint("consultancy_id", "code", name="uq_rule_consultancy_code"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    code: Mapped[str] = mapped_column(String(40))
    kind: Mapped[str] = mapped_column(String(10), default="check")
    template: Mapped[str] = mapped_column(String(30))
    source: Mapped[str] = mapped_column(String(10), default="bansuk")  # manual | general | bansuk
    level: Mapped[str] = mapped_column(String(8), default="warn")  # error | warn | info
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    title: Mapped[str] = mapped_column(String(120))
    title_en: Mapped[str | None] = mapped_column(String(160))
    reason: Mapped[str | None] = mapped_column(Text)
    reason_en: Mapped[str | None] = mapped_column(Text)
    params: Mapped[dict] = mapped_column(JSON, default=dict)
    builtin: Mapped[bool] = mapped_column(Boolean, default=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    reviewed_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    reviewed_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    review_note: Mapped[str | None] = mapped_column(String(500))
    updated_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class CheckRuleChange(Base):
    """엔진 규칙 변경 이력: 바꾸기 전·후 값, 이유, 누가·언제."""

    __tablename__ = "check_rule_change"

    id: Mapped[int] = mapped_column(primary_key=True)
    rule_id: Mapped[int] = mapped_column(ForeignKey("check_rule.id"), index=True)
    action: Mapped[str] = mapped_column(String(12))  # create | edit | review | reset
    before: Mapped[dict | None] = mapped_column(JSON)
    after: Mapped[dict | None] = mapped_column(JSON)
    reason: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class FlockProgram(Base):
    """계군에 프로그램을 적용한 기간 (변경 이력). to_date가 비어 있으면 지금 적용 중."""

    __tablename__ = "flock_program"

    id: Mapped[int] = mapped_column(primary_key=True)
    flock_id: Mapped[int] = mapped_column(ForeignKey("flock.id"), index=True)
    program_id: Mapped[int | None] = mapped_column(ForeignKey("vaccine_program.id"))  # None = 프로그램 중단
    from_date: Mapped[dt.date] = mapped_column(Date)
    to_date: Mapped[dt.date | None] = mapped_column(Date)
    reason: Mapped[str | None] = mapped_column(String(500))
    set_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    set_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class ProgramUse(Base):
    """프로그램 적용 기록 보관: 컨설팅사 × 계군 한 줄. 농장이 컨설팅 대상에서 빠지거나 지워져도 남는다.

    그래서 농장·계군·프로그램은 번호만 적고 외래키를 걸지 않으며, 이름·일정·접종을 그때 내용 그대로 복사해 둔다.
    services/program_use.py 가 관련 기록이 바뀔 때마다 맞추고, 농장이 빠지면(left_on) 그 시점 내용으로 굳힌다.
    단가·금액은 담지 않는다."""

    __tablename__ = "program_use"
    __table_args__ = (UniqueConstraint("consultancy_id", "flock_id", name="uq_program_use"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    farm_id: Mapped[int] = mapped_column(Integer, index=True)
    farm_name: Mapped[str] = mapped_column(String(100))
    region: Mapped[str | None] = mapped_column(String(100))
    flock_id: Mapped[int] = mapped_column(Integer, index=True)
    flock_code: Mapped[str | None] = mapped_column(String(60))
    houses: Mapped[list] = mapped_column(JSON, default=list)  # [{name, kind, from, to}]
    breed: Mapped[str | None] = mapped_column(String(50))
    hatchery: Mapped[str | None] = mapped_column(String(100))
    placed_on: Mapped[dt.date] = mapped_column(Date)
    hatched_on: Mapped[dt.date | None] = mapped_column(Date)  # 부화한 날. 중추를 사 왔으면 입추일보다 앞이다
    placed_count: Mapped[int] = mapped_column(Integer)
    closed_on: Mapped[dt.date | None] = mapped_column(Date)
    state: Mapped[str] = mapped_column(String(8))  # on(적용 중) | from(육성 때 적용) | off(적용 안 함) | unset(접종만 있고 프로그램 기록 없음)
    program_id: Mapped[int | None] = mapped_column(Integer, index=True)  # 마지막으로 적용한 버전
    program_label: Mapped[str | None] = mapped_column(String(120))
    periods: Mapped[list] = mapped_column(JSON, default=list)  # [{program_id, name, version, label, from, to, reason, set_by, items: [...]}]
    shots: Mapped[list] = mapped_column(JSON, default=list)  # 실제 접종 [{date, age_days, vaccine, kind, components, route, birds, lot, planned_age, by}]
    lay: Mapped[dict | None] = mapped_column(JSON)  # 산란 성적 요약 (버전 화면의 것과 같은 값)
    # 육성 때 적용한 프로그램을 물려받은 산란 계군: {how: manual|auto, flock_id, code, farm, house, program_id, label}
    origin: Mapped[dict | None] = mapped_column(JSON)
    left_on: Mapped[dt.date | None] = mapped_column(Date)  # 컨설팅 대상에서 빠진 날. 이 뒤로는 바꾸지 않는다
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class ProgramUseDay(DailyValues, Base):
    """보관한 생산일보: 프로그램을 적용했거나 물려받은 계군의 하루 한 줄. 메모와 적은 사람은 옮기지 않는다."""

    __tablename__ = "program_use_day"
    __table_args__ = (UniqueConstraint("use_id", "date", "house", name="uq_program_use_day"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    use_id: Mapped[int] = mapped_column(ForeignKey("program_use.id", ondelete="CASCADE"), index=True)
    date: Mapped[dt.date] = mapped_column(Date)
    house: Mapped[str] = mapped_column(String(50))
    stage: Mapped[str] = mapped_column(String(10))  # rearing | laying
    bird_count: Mapped[int | None] = mapped_column(Integer)


class FlockOrigin(Base):
    """산란 계군이 어느 육성 계군(또는 어느 프로그램) 출신인지 컨설팅사가 직접 정한 것.

    같은 계군으로 이동 기록이 이어지면 필요 없다. 둘 다 비어 있으면 '이어진 육성 계군 없음'(자동으로 잇지 않는다)."""

    __tablename__ = "flock_origin"

    flock_id: Mapped[int] = mapped_column(ForeignKey("flock.id", ondelete="CASCADE"), primary_key=True)
    source_flock_id: Mapped[int | None] = mapped_column(ForeignKey("flock.id", ondelete="SET NULL"), index=True)
    program_id: Mapped[int | None] = mapped_column(ForeignKey("vaccine_program.id"))  # 육성 계군이 시스템에 없을 때
    set_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    set_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class HousePlan(Base):
    """계사 일정: 앞으로의 입추·이동·출하·청소. 실제로 일어난 일은 계군 기록에서 읽고 여기에는 예정만 둔다."""

    __tablename__ = "house_plan"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id", ondelete="CASCADE"), index=True)
    house_id: Mapped[int] = mapped_column(ForeignKey("house.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(8))  # in(입추·전입) | out(출하·전출) | clean(청소·소독) | work(수리·공사)
    start: Mapped[dt.date] = mapped_column(Date)
    end: Mapped[dt.date] = mapped_column(Date)
    count: Mapped[int | None] = mapped_column(Integer)
    note: Mapped[str | None] = mapped_column(String(300))
    done: Mapped[bool] = mapped_column(Boolean, default=False)  # 청소·수리는 손으로, 입추·출하는 계군 기록으로 끝난 것을 안다
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class Vaccination(Base):
    """실제 접종 기록 (반석이 직접 접종)."""

    __tablename__ = "vaccination"

    id: Mapped[int] = mapped_column(primary_key=True)
    flock_id: Mapped[int] = mapped_column(ForeignKey("flock.id"), index=True)
    house_id: Mapped[int | None] = mapped_column(ForeignKey("house.id"))
    date: Mapped[dt.date] = mapped_column(Date, index=True)
    vaccine_id: Mapped[int] = mapped_column(ForeignKey("vaccine.id"))
    route: Mapped[str | None] = mapped_column(String(20))
    birds: Mapped[int | None] = mapped_column(Integer)
    lot: Mapped[str | None] = mapped_column(String(60))
    program_item_id: Mapped[int | None] = mapped_column(ForeignKey("program_item.id"))  # 프로그램 항목에 따른 접종
    planned_id: Mapped[int | None] = mapped_column(ForeignKey("planned_vaccination.id"))  # 개별 일정에 따른 접종
    performed_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    note: Mapped[str | None] = mapped_column(String(500))
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class PlannedVaccination(Base):
    """프로그램과 별개로 잡은 한 번짜리 접종 일정 (접종 일정판·달력에서 만든다)."""

    __tablename__ = "planned_vaccination"

    id: Mapped[int] = mapped_column(primary_key=True)
    flock_id: Mapped[int] = mapped_column(ForeignKey("flock.id"), index=True)
    vaccine_id: Mapped[int] = mapped_column(ForeignKey("vaccine.id"))
    planned_on: Mapped[dt.date] = mapped_column(Date, index=True)
    route: Mapped[str | None] = mapped_column(String(20))
    note: Mapped[str | None] = mapped_column(String(500))
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class VaccineSupplier(Base):
    """백신 판매처 (대리점·도매상·제조사 직판)."""

    __tablename__ = "vaccine_supplier"

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    contact: Mapped[str | None] = mapped_column(String(60))  # 담당자
    phone: Mapped[str | None] = mapped_column(String(40))
    region: Mapped[str | None] = mapped_column(String(60))  # 공급 지역
    note: Mapped[str | None] = mapped_column(Text)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class VaccineOffer(Base):
    """백신별 판매처와 단가."""

    __tablename__ = "vaccine_offer"
    __table_args__ = (UniqueConstraint("vaccine_id", "supplier_id", name="uq_offer_vaccine_supplier"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    vaccine_id: Mapped[int] = mapped_column(ForeignKey("vaccine.id"), index=True)
    supplier_id: Mapped[int] = mapped_column(ForeignKey("vaccine_supplier.id"), index=True)
    unit: Mapped[str | None] = mapped_column(String(40))  # 포장 단위 (예: 1,000수/병)
    price: Mapped[int | None] = mapped_column(Integer)  # 단위당 가격 (원)
    note: Mapped[str | None] = mapped_column(String(300))
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class VaccineSignal(Base):
    """백신프로그램을 바꿀 근거가 되는 상황 (수의사가 직접 등록).

    부검·검사 데이터에서 나오는 유행은 자동으로 계산하고, 여기에는 시스템 밖의 정보를 적는다
    (국내 발생 보도, 부화장 병력, 인근 농장 상황 등).
    scope: national(국내) | region(지역) | farm(농장) / kind: outbreak(유행·발생) | damage(피해 확인) | risk(위험 요인)
    """

    __tablename__ = "vaccine_signal"

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    scope: Mapped[str] = mapped_column(String(10), default="national")
    region: Mapped[str | None] = mapped_column(String(40))
    farm_id: Mapped[int | None] = mapped_column(ForeignKey("farm.id"), index=True)
    disease: Mapped[str] = mapped_column(String(40))
    kind: Mapped[str] = mapped_column(String(10), default="outbreak")
    from_date: Mapped[dt.date] = mapped_column(Date)
    to_date: Mapped[dt.date | None] = mapped_column(Date)  # 비어 있으면 계속
    note: Mapped[str | None] = mapped_column(String(500))
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class FarmVaccineProfile(Base):
    """농장 특성 중 백신프로그램에 영향을 주는 것 (평사 육성, CIAV 피해 이력, 인근 육계농장 등)."""

    __tablename__ = "farm_vaccine_profile"

    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), primary_key=True)
    flags: Mapped[list] = mapped_column(JSON, default=list)
    note: Mapped[str | None] = mapped_column(Text)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


# ---------------------------------------------------------------------------
# 질병 검사 (반석 검사 성적서)
# ---------------------------------------------------------------------------

class LabSubmission(Base):
    """검사 의뢰 한 건 = 성적서 한 장.

    kind: pcr (PCR·RT-PCR 등 정성 검사) | serology (혈청 항체가) | culture (세균 배양) | other
    status: draft (작성 중, 농장에 안 보임) | issued (발행, 농장에 보임)
    """

    __tablename__ = "lab_submission"

    id: Mapped[int] = mapped_column(primary_key=True)
    report_no: Mapped[str | None] = mapped_column(String(40), index=True)  # 접수번호 (예: BS26-PCR-0040)
    report_no_auto: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())  # 우리가 자동으로 붙인 번호 (원본 엑셀에는 없음)
    report_no_src: Mapped[str | None] = mapped_column(String(40))  # 자동 번호로 바꾸기 전 원본에 적힌 값 ('5' 같은 순번)
    kind: Mapped[str] = mapped_column(String(20), default="pcr")
    # requested 접수됨(결과 없음) → draft 입력 중 → ready 입력 완료(발행 결정 대기) → issued 발행
    status: Mapped[str] = mapped_column(String(10), default="draft")
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    # 의뢰처: 농장(관리·검사만) 또는 농장이 아닌 의뢰처(기관·회사·개인) 중 하나
    farm_id: Mapped[int | None] = mapped_column(ForeignKey("farm.id"), index=True)
    client_id: Mapped[int | None] = mapped_column(ForeignKey("lab_client.id"), index=True)
    project_id: Mapped[int | None] = mapped_column(ForeignKey("lab_project.id"), index=True)
    order_id: Mapped[int | None] = mapped_column(ForeignKey("lab_order.id"), index=True)
    due_on: Mapped[dt.date | None] = mapped_column(Date)  # 완료 예정일
    # 농장이 아닌 의뢰처의 결과를 방역 현황·발생 공유에 넣을지 (None: 아직 정하지 않음 → 넣지 않음)
    epi_share: Mapped[bool | None] = mapped_column(Boolean)
    epi_sido: Mapped[str | None] = mapped_column(String(20))
    epi_sigungu: Mapped[str | None] = mapped_column(String(30))
    epi_place: Mapped[str | None] = mapped_column(String(100))  # 읍면동까지
    epi_species: Mapped[str | None] = mapped_column(String(30))
    epi_note: Mapped[str | None] = mapped_column(String(300))
    epi_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    epi_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    house_id: Mapped[int | None] = mapped_column(ForeignKey("house.id"))
    flock_id: Mapped[int | None] = mapped_column(ForeignKey("flock.id"), index=True)
    flock_code: Mapped[str | None] = mapped_column(String(400))  # 계군 고유번호 (계사가 여럿이면 ', '로 이음)
    case_id: Mapped[int | None] = mapped_column(ForeignKey("necropsy_case.id"), index=True)  # 부검 건에서 의뢰한 검사
    requester: Mapped[str | None] = mapped_column(String(60))  # 의뢰자
    requested_on: Mapped[dt.date | None] = mapped_column(Date)  # 의뢰일
    sampled_on: Mapped[dt.date | None] = mapped_column(Date, index=True)  # 시료채취일·채혈일
    issued_on: Mapped[dt.date | None] = mapped_column(Date)  # 발행일자
    age_days: Mapped[int | None] = mapped_column(Integer)  # 채취일 일령
    method: Mapped[str | None] = mapped_column(String(60))  # 검사방법 (RT-PCR, PCR, HI, ELISA, 응집 …)
    target: Mapped[str | None] = mapped_column(String(120))  # 검사질병 (예: APV (115 bp))
    disease: Mapped[str | None] = mapped_column(String(40))  # 집계용 질병 코드 (예: apv, salmonella)
    opinion: Mapped[str | None] = mapped_column(Text)  # 검사소견
    title: Mapped[str | None] = mapped_column(String(120))  # 성적서 제목 (예: AIV qPCR, MS ELISA 검사 결과서)
    form: Mapped[str | None] = mapped_column(String(12))  # 화면 양식: elisa | gel | qpcr | sero_table | culture | other
    placed_on: Mapped[dt.date | None] = mapped_column(Date)  # 입추일 (성적서 표기, 계사가 여럿이면 모두 같을 때만)
    # 계사가 여럿인 성적서: [{"label": "4동", "house_id": 12, "placed_on": "2024-09-09", "age_days": 276}, …]
    house_rows: Mapped[list | None] = mapped_column(JSON)
    placed_text: Mapped[str | None] = mapped_column(String(300))  # 성적서에 적힌 입추일 원문 (여러 줄 그대로)
    age_text: Mapped[str | None] = mapped_column(String(200))  # 일령 원문
    head_count: Mapped[int | None] = mapped_column(Integer)  # 사육두수
    status_note: Mapped[str | None] = mapped_column(String(500))  # 현황
    farm_label: Mapped[str | None] = mapped_column(String(120))  # 성적서에 적힌 농장명 그대로
    house_label: Mapped[str | None] = mapped_column(String(120))  # 성적서에 적힌 계사명 그대로 (예: 3동-1호차(봉산부화장))
    # 발행할 때 고정한 혈청 분포 등급·줄 색 기준 (나중에 비교 기준이 바뀌어도 발행본은 그대로)
    sero_snapshot: Mapped[dict | None] = mapped_column(JSON)
    # 발행할 때 누적에 함께 실은 발행 전(입력 완료) 검사 id. 나중에 입력된 검사가 발행본에 끼어들지 않게 고정한다
    history_with: Mapped[list | None] = mapped_column(JSON)
    elisa: Mapped[dict | None] = mapped_column(JSON)  # ELISA 기준: {"cutoff_sp": 0.5, "cutoff_titer": 1076, "op": ">", "ranges": [[g, lo, hi], …]}
    file_key: Mapped[str | None] = mapped_column(String(200))  # 올린 원본 엑셀 저장 위치
    file_name: Mapped[str | None] = mapped_column(String(200))
    sheet: Mapped[str | None] = mapped_column(String(80))  # 원본의 시트 이름
    source: Mapped[str] = mapped_column(String(20), default="manual")  # manual | import
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class LabClient(Base):
    """농장이 아닌 의뢰처: 연구기관·회사·부화장·개인. 농장 의뢰는 Farm(관리 농장, 검사만 농장)을 쓴다."""

    __tablename__ = "lab_client"

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    kind: Mapped[str] = mapped_column(String(20), default="institute")  # institute 연구기관 | company 회사 | hatchery 부화장 | person 개인 | other
    aliases: Mapped[list] = mapped_column(JSON, default=list)  # 성적서에 다르게 적힌 이름들
    contact: Mapped[str | None] = mapped_column(String(60))  # 담당자
    phone: Mapped[str | None] = mapped_column(String(30))
    email: Mapped[str | None] = mapped_column(String(120))
    sido: Mapped[str | None] = mapped_column(String(20))  # 방역 반영할 때 기본 지역
    sigungu: Mapped[str | None] = mapped_column(String(30))
    address: Mapped[str | None] = mapped_column(String(200))
    note: Mapped[str | None] = mapped_column(Text)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class LabProject(Base):
    """과제: 정부과제·연구 용역 등. 접수·성적서를 묶어 본다."""

    __tablename__ = "lab_project"

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    code: Mapped[str | None] = mapped_column(String(60))  # 과제번호
    client_id: Mapped[int | None] = mapped_column(ForeignKey("lab_client.id"))  # 발주·주관 기관
    starts_on: Mapped[dt.date | None] = mapped_column(Date)
    ends_on: Mapped[dt.date | None] = mapped_column(Date)
    manager: Mapped[str | None] = mapped_column(String(60))  # 책임자
    note: Mapped[str | None] = mapped_column(Text)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class LabOrder(Base):
    """검사 접수 한 건: 한 번에 받아 온 시료와 맡긴 검사들. 검사마다 성적서(LabSubmission)가 하나씩 생긴다."""

    __tablename__ = "lab_order"

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    order_no: Mapped[str | None] = mapped_column(String(30), index=True)
    farm_id: Mapped[int | None] = mapped_column(ForeignKey("farm.id"), index=True)
    house_id: Mapped[int | None] = mapped_column(ForeignKey("house.id"))
    flock_id: Mapped[int | None] = mapped_column(ForeignKey("flock.id"))
    flock_code: Mapped[str | None] = mapped_column(String(400))  # 계군 고유번호
    client_id: Mapped[int | None] = mapped_column(ForeignKey("lab_client.id"), index=True)
    project_id: Mapped[int | None] = mapped_column(ForeignKey("lab_project.id"), index=True)
    house_label: Mapped[str | None] = mapped_column(String(120))  # 계사·시료 출처 (등록 안 된 계사, 기관 시료 등)
    species: Mapped[str | None] = mapped_column(String(30))  # 축종 (닭이 아닐 때)
    received_on: Mapped[dt.date] = mapped_column(Date)  # 접수일
    sampled_on: Mapped[dt.date | None] = mapped_column(Date)
    age_days: Mapped[int | None] = mapped_column(Integer)  # 채취일 일령
    placed_on: Mapped[dt.date | None] = mapped_column(Date)  # 입추일 (관리 농장이 아니면 직접)
    samples: Mapped[list] = mapped_column(JSON, default=list)  # [{"kind": "혈청", "count": 20}, …]
    note: Mapped[str | None] = mapped_column(Text)  # 현장 상황·요청 사항
    due_on: Mapped[dt.date | None] = mapped_column(Date)  # 완료 예정일 (검사별 예정일 중 가장 늦은 날)
    due_manual: Mapped[bool] = mapped_column(Boolean, default=False)  # 사람이 바꾼 예정일
    requested_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))  # 접수한 사람 (대표·운영팀장)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class LabTurnaround(Base):
    """검사별 기본 소요일 (컨설팅사가 정한다). target이 비면 그 분야 전체 기본값."""

    __tablename__ = "lab_turnaround"

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    kind: Mapped[str] = mapped_column(String(20))
    target: Mapped[str | None] = mapped_column(String(120))
    days: Mapped[int] = mapped_column(Integer)


class LabLetterhead(Base):
    """성적서 아래쪽 발행 기관 정보: 로고·직인 그림과 상호·주소·연락처·안내 문구 (컨설팅사마다 하나).

    예전 엑셀 성적서에서 꺼내 기본으로 넣고, 대표·운영팀장이 화면에서 바꾼다. 그림은 storage에, 여기엔 위치만.
    """

    __tablename__ = "lab_letterhead"

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int] = mapped_column(ForeignKey("consultancy.id"), unique=True)
    name: Mapped[str | None] = mapped_column(String(120))  # 상호
    name_en: Mapped[str | None] = mapped_column(String(160))  # 영문 이름
    address: Mapped[str | None] = mapped_column(String(200))
    contact: Mapped[str | None] = mapped_column(String(200))  # 전화·팩스·메일
    note: Mapped[str | None] = mapped_column(String(300))  # 안내 문구 (* 이 결과서는 …)
    logo_key: Mapped[str | None] = mapped_column(String(200))
    stamp_key: Mapped[str | None] = mapped_column(String(200))
    # 접수번호 규칙 {"prefix": "BS", "pcr": "PCR", "serology": "SERO", "culture": "Bact", "other": "ETC"} (services/labno.py)
    numbering: Mapped[dict | None] = mapped_column(JSON)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class SeroBaseline(Base):
    """혈청 분포 등급의 비교 기준: 항원 × 일령대 × 단위(검사 전체 / 표 한 줄)마다 흩어짐 분포.

    최근 WINDOW_DAYS 안의 결과로 잡고(모자라면 기간을 늘림), 데이터가 바뀌거나 날이 바뀌면 다시 계산한다.
    값이 바뀔 때만 새 줄을 넣고 예전 줄은 current=False로 남겨 기준이 어떻게 움직였는지 본다."""

    __tablename__ = "sero_baseline"

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    level: Mapped[str] = mapped_column(String(4))  # test (성적서×항원) | row (층·앞뒤 한 줄)
    antigen: Mapped[str] = mapped_column(String(30))
    band: Mapped[str] = mapped_column(String(8))  # all | w0_4 | w5_16 | w17
    values: Mapped[list] = mapped_column(JSON, default=list)  # 흩어짐 (오름차순)
    n: Mapped[int] = mapped_column(Integer, default=0)
    lo: Mapped[float] = mapped_column(Float)  # 좋음 상한 (GOOD_PCT 지점)
    hi: Mapped[float] = mapped_column(Float)  # 나쁨 하한 (BAD_PCT 지점)
    period_from: Mapped[dt.date | None] = mapped_column(Date)
    period_to: Mapped[dt.date | None] = mapped_column(Date)
    computed_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())
    current: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    data_mark: Mapped[str | None] = mapped_column(String(80))  # 계산에 쓴 데이터 표식 (바뀌면 다시 계산)


class LabOpinionCase(Base):
    """소견 사례: 지난 성적서의 소견을 항원별 문장으로 나눠 그때의 검사 특징과 함께 둔다 (자동 소견 가이드용).

    source: report (이 시스템의 성적서, 발행할 때 자동 추가) | file (예전 엑셀에서 소견만 모은 것)."""

    __tablename__ = "lab_opinion_case"

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    kind: Mapped[str] = mapped_column(String(20))  # serology | pcr | other
    source: Mapped[str] = mapped_column(String(10), default="report")
    submission_id: Mapped[int | None] = mapped_column(ForeignKey("lab_submission.id"), index=True)
    key: Mapped[str] = mapped_column(String(64), index=True)  # 같은 사례를 두 번 넣지 않게
    file_name: Mapped[str | None] = mapped_column(String(200))
    sheet: Mapped[str | None] = mapped_column(String(80))
    farm_label: Mapped[str | None] = mapped_column(String(120))
    house_label: Mapped[str | None] = mapped_column(String(120))
    sampled_on: Mapped[dt.date | None] = mapped_column(Date)
    age_days: Mapped[int | None] = mapped_column(Integer)
    target: Mapped[str | None] = mapped_column(String(120))  # PCR: 검사질병
    disease: Mapped[str | None] = mapped_column(String(40))
    positive: Mapped[bool | None] = mapped_column(Boolean)  # PCR: 시료 중 양성이 있었나
    opinion: Mapped[str] = mapped_column(Text)
    segments: Mapped[list] = mapped_column(JSON, default=list)  # [{ags: [nd_hi, …], label, text}]
    features: Mapped[dict] = mapped_column(JSON, default=dict)  # 항원별 {n, mean, sd, low, zero, split, gap, pos}
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class OpinionExclude(Base):
    """소견 엔진에서 쓰지 않을 문장 (문장 사전에서 '쓰지 않기')."""

    __tablename__ = "opinion_exclude"

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    kind: Mapped[str] = mapped_column(String(20))
    antigen: Mapped[str | None] = mapped_column(String(30))  # 혈청 항원 (없으면 그 종류 전체)
    text: Mapped[str] = mapped_column(Text)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class LabSample(Base):
    """정성 검사의 시료별 결과 (성적서의 sample / 결과 표)."""

    __tablename__ = "lab_sample"

    id: Mapped[int] = mapped_column(primary_key=True)
    submission_id: Mapped[int] = mapped_column(ForeignKey("lab_submission.id"), index=True)
    sample: Mapped[str] = mapped_column(String(120))  # 예: 기관, 맹장편도 등 / 의심균주(B/C)
    result: Mapped[str] = mapped_column(String(10))  # positive | negative | suspect | na
    value: Mapped[str | None] = mapped_column(String(40))  # Ct값 등
    control: Mapped[bool] = mapped_column(Boolean, default=False)  # 양성·음성 대조
    od: Mapped[float | None] = mapped_column(Float)  # ELISA O.D.
    sp: Mapped[float | None] = mapped_column(Float)  # ELISA S/P ratio
    titer: Mapped[int | None] = mapped_column(Integer)  # ELISA Titer
    titer_group: Mapped[int | None] = mapped_column(Integer)  # ELISA G (역가군)
    house: Mapped[str | None] = mapped_column(String(60))  # 이 시료의 계사 (여러 계사 성적서에서)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)


class LabImage(Base):
    """성적서 이미지: 겔 전기영동 사진, 실시간 PCR 증폭 곡선, 그 밖의 사진.

    엑셀 성적서에 붙여 넣은 그림을 꺼내 저장하거나, 웹에서 직접 올린다. 파일은 storage에, 여기엔 위치만.
    """

    __tablename__ = "lab_image"

    id: Mapped[int] = mapped_column(primary_key=True)
    submission_id: Mapped[int] = mapped_column(ForeignKey("lab_submission.id"), index=True)
    kind: Mapped[str] = mapped_column(String(12), default="other")  # gel | amp | chart | photo | other
    caption: Mapped[str | None] = mapped_column(String(200))
    key: Mapped[str] = mapped_column(String(200))
    thumb_key: Mapped[str] = mapped_column(String(200))
    media_type: Mapped[str] = mapped_column(String(30), default="image/png")
    width: Mapped[int | None] = mapped_column(Integer)
    height: Mapped[int | None] = mapped_column(Integer)
    source: Mapped[str] = mapped_column(String(10), default="upload")  # upload | import
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    # 겔 사진 위 표시 (사진 크기에 대한 비율 0~1): {"lanes": [{"label": "M", "x": .12}], "bands": [{"label": "115bp", "y": .7}]}
    marks: Mapped[dict | None] = mapped_column(JSON)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class SeroResult(Base):
    """혈청 항체가: 항원 하나 × 구분(층·차량 등) 하나의 역가군 분포."""

    __tablename__ = "sero_result"

    id: Mapped[int] = mapped_column(primary_key=True)
    submission_id: Mapped[int] = mapped_column(ForeignKey("lab_submission.id"), index=True)
    antigen: Mapped[str] = mapped_column(String(30))  # nd_hi, lpai_hi, ib_elisa …
    group_label: Mapped[str | None] = mapped_column(String(40))  # 1층, 2층, 1호차 … (없으면 전체)
    layer: Mapped[str | None] = mapped_column(String(40))  # 층·구획 (1층, 2층, 1호차 …)
    position: Mapped[str | None] = mapped_column(String(8))  # 계사 안 위치: front(앞) | back(뒤) | None(전체)
    counts: Mapped[list] = mapped_column(JSON, default=list)  # 역가군 0,1,2,… 마리 수
    n: Mapped[int] = mapped_column(Integer, default=0)
    mean: Mapped[float | None] = mapped_column(Float)  # 평균 역가군 (counts로 계산)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)


class FarmEconomics(Base):
    """농장 단가 설정: 계란 규격별 판(30구) 단가, 사료 kg 단가, 기타 비용. 수익성·손익분기 계산에 쓴다."""

    __tablename__ = "farm_economics"

    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), primary_key=True)
    egg_prices: Mapped[dict] = mapped_column(JSON, default=dict)  # {"xl": 5500, ...} 원/판
    # 단가는 농장이 직접 넣은 값만 쓴다 (예시 값으로 채우지 않는다). 빠진 것이 있으면 수익을 계산하지 않는다
    feed_price: Mapped[float | None] = mapped_column(Float)  # 원/kg
    other_cost: Mapped[float | None] = mapped_column(Float)  # 원/수/일 (인건비·전기·약품 등)
    feed_alert_days: Mapped[float] = mapped_column(Float, default=1)  # 사료가 이 일수보다 적게 남으면 알림
    breed: Mapped[str | None] = mapped_column(String(40))  # (예전 값, 쓰지 않음)
    # 이 농장 계군의 기본 비교 기준 (없으면 계군 품종에 맞는 품종사 기준표 → 자체 데이터 기준 순으로 고른다)
    reference_set_id: Mapped[int | None] = mapped_column(ForeignKey("reference_set.id", ondelete="SET NULL"))
    # 경보 설정: {"sensitivity": "normal", "metrics": {"lay": {"mode": "auto|fixed|off", "fixed": 3.0}, ...}}
    alert_settings: Mapped[dict | None] = mapped_column(JSON)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class ReferenceSet(Base):
    """비교 기준 곡선 묶음 (주령별 산란율·난중·수당 사료·누적 폐사 등).

    기준값은 반드시 출처가 있어야 한다. 코드에 숫자를 적어 두지 않는다.
      kind="official": 품종사 기준표 (문서명·발행월·쪽을 source_* 에 적는다). 플랫폼 공용(consultancy_id 없음) 가능.
      kind="data":     우리 계군 기록에서 계산 (method 에 계산 방법·기간, sample_flocks 에 계군 수). 컨설팅사마다.
      kind="model":    농장별 예측 모델 (services/farm_model.py). farm_id 농장 전용, model_version·model_stats 에 검증 결과.
    """

    __tablename__ = "reference_set"

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)  # 없으면 모든 컨설팅사 공용
    kind: Mapped[str] = mapped_column(String(10))  # official | data | model
    name: Mapped[str] = mapped_column(String(160))
    breed: Mapped[str | None] = mapped_column(String(80))  # 품종 이름 (없으면 품종 구분 없이)
    breed_aliases: Mapped[list | None] = mapped_column(JSON)  # 계군 품종 칸에 적는 다른 이름들
    source_title: Mapped[str | None] = mapped_column(String(300))  # 품종사: 문서명
    source_url: Mapped[str | None] = mapped_column(String(500))
    source_date: Mapped[str | None] = mapped_column(String(20))  # 발행 (예: 2024-01)
    source_note: Mapped[str | None] = mapped_column(String(300))  # 쪽·표 이름, 기준(국제·지역) 등
    retrieved_on: Mapped[dt.date | None] = mapped_column(Date)  # 품종사: 문서를 받은 날 (등록일은 created_at)
    source_file: Mapped[str | None] = mapped_column(String(200))  # 품종사: 읽은 파일 이름
    source_sha256: Mapped[str | None] = mapped_column(String(64))  # 품종사: 읽은 파일의 지문 (같은 파일인지 확인용)
    method: Mapped[str | None] = mapped_column(String(400))  # 데이터: 계산 방법·기간
    sample_flocks: Mapped[int | None] = mapped_column(Integer)
    model_version: Mapped[str | None] = mapped_column(String(80))
    farm_id: Mapped[int | None] = mapped_column(ForeignKey("farm.id"), index=True)  # 모델: 이 농장 전용
    model_stats: Mapped[dict | None] = mapped_column(JSON)  # 모델: 학습 사이클·검증 오차·고른 설정
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())
    computed_at: Mapped[dt.datetime | None] = mapped_column(DateTime)


class ReferencePoint(Base):
    """기준 곡선의 한 점: 지표 × 주령 → 값 (데이터 기준은 하위·상위 25%와 표본 수도)."""

    __tablename__ = "reference_point"
    __table_args__ = (UniqueConstraint("set_id", "metric", "week", name="uq_refpoint"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    set_id: Mapped[int] = mapped_column(ForeignKey("reference_set.id", ondelete="CASCADE"), index=True)
    metric: Mapped[str] = mapped_column(String(24))  # lay | egg_weight | feed_g | water_ml | body_weight | mort_cum | hh_eggs_cum
    week: Mapped[float] = mapped_column(Float)
    value: Mapped[float] = mapped_column(Float)
    low: Mapped[float | None] = mapped_column(Float)
    high: Mapped[float | None] = mapped_column(Float)
    n: Mapped[int | None] = mapped_column(Integer)


class FeedStockCheck(Base):
    """사일로 사료 실측 재고. 이 값부터 입고·소비로 이어서 계산한다."""

    __tablename__ = "feed_stock_check"

    id: Mapped[int] = mapped_column(primary_key=True)
    house_id: Mapped[int] = mapped_column(ForeignKey("house.id"), index=True)
    date: Mapped[dt.date] = mapped_column(Date)  # 이날 기록(입고·소비)을 반영한 뒤의 재고
    kg: Mapped[float] = mapped_column(Float)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class EggShipment(Base):
    """계란 출고: 거래처에 규격별로 몇 판을 얼마에 냈는지."""

    __tablename__ = "egg_shipment"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    date: Mapped[dt.date] = mapped_column(Date, index=True)
    buyer: Mapped[str] = mapped_column(String(100))
    grade: Mapped[str] = mapped_column(String(20))  # jumbo | xl | l | m | s | double | mudae | muzung | crack | mixed
    trays: Mapped[float] = mapped_column(Float)  # 30구 판
    price: Mapped[float | None] = mapped_column(Float)  # 원/판
    note: Mapped[str | None] = mapped_column(String(300))
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class BirdShipment(Base):
    """노계 출하 (도태 포함). 전량 출하면 계군을 종료한다."""

    __tablename__ = "bird_shipment"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    flock_id: Mapped[int | None] = mapped_column(ForeignKey("flock.id"), index=True)
    house_id: Mapped[int | None] = mapped_column(ForeignKey("house.id"))
    date: Mapped[dt.date] = mapped_column(Date, index=True)
    count: Mapped[int] = mapped_column(Integer)
    buyer: Mapped[str | None] = mapped_column(String(100))
    price: Mapped[float | None] = mapped_column(Float)  # 원/수
    avg_weight: Mapped[float | None] = mapped_column(Float)  # kg/수
    full: Mapped[bool] = mapped_column(Boolean, default=True)  # 전량 출하 (계군 종료)
    note: Mapped[str | None] = mapped_column(String(300))
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class Partner(Base):
    """농장 거래처: 계란 거래처, 노계 상인, 사료 회사, 약품·병아리 공급처."""

    __tablename__ = "partner"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    kind: Mapped[str] = mapped_column(String(20))  # egg | bird | feed | medicine | chick | other
    name: Mapped[str] = mapped_column(String(100))
    biz_no: Mapped[str | None] = mapped_column(String(20))
    contact: Mapped[str | None] = mapped_column(String(50))
    phone: Mapped[str | None] = mapped_column(String(30))
    prices: Mapped[dict] = mapped_column(JSON, default=dict)  # 계란 규격별 기본 단가(원/판) 또는 노계 원/수
    note: Mapped[str | None] = mapped_column(String(300))
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class FeedProduct(Base):
    """농장이 쓰는 사료 (회사·종류·단가)."""

    __tablename__ = "feed_product"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    partner_id: Mapped[int | None] = mapped_column(ForeignKey("partner.id"))
    name: Mapped[str] = mapped_column(String(60))  # 예: 산란중기
    stage: Mapped[str | None] = mapped_column(String(20))  # chick | grower | prelay | peak | mid | late
    price_per_kg: Mapped[float | None] = mapped_column(Float)
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class Medicine(Base):
    """농장 보유 약품·소독제·살충제. 투약 기록과 휴약기간 계산의 기준."""

    __tablename__ = "medicine"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    kind: Mapped[str] = mapped_column(String(20), default="drug")  # drug | disinfectant | insecticide | supplement
    name: Mapped[str] = mapped_column(String(100))
    ingredient: Mapped[str | None] = mapped_column(String(100))
    withdrawal_days: Mapped[int | None] = mapped_column(Integer)  # 계란 휴약일수
    unit: Mapped[str | None] = mapped_column(String(20))
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class MedicationLog(Base):
    """투약 기록: 어느 동에 어떤 약을 언제부터 언제까지. 휴약 종료일은 마지막 투약일 + 휴약일수."""

    __tablename__ = "medication_log"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    medicine_id: Mapped[int | None] = mapped_column(ForeignKey("medicine.id"))
    medicine_name: Mapped[str] = mapped_column(String(100))
    house_ids: Mapped[list] = mapped_column(JSON, default=list)
    start_date: Mapped[dt.date] = mapped_column(Date, index=True)
    end_date: Mapped[dt.date] = mapped_column(Date, index=True)
    dose: Mapped[str | None] = mapped_column(String(100))  # 예: 물 1톤당 500g
    route: Mapped[str] = mapped_column(String(20), default="water")  # water | feed | injection | spray | other
    reason: Mapped[str | None] = mapped_column(String(200))
    prescriber: Mapped[str | None] = mapped_column(String(60))  # 처방 수의사
    withdrawal_days: Mapped[int] = mapped_column(Integer, default=0)
    note: Mapped[str | None] = mapped_column(String(300))
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class BiosecurityLog(Base):
    """방역 기록부: 소독 실시, 출입자, 출입 차량."""

    __tablename__ = "biosecurity_log"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    date: Mapped[dt.date] = mapped_column(Date, index=True)
    time: Mapped[str | None] = mapped_column(String(5))  # HH:MM
    kind: Mapped[str] = mapped_column(String(20))  # disinfect | visitor | vehicle
    area: Mapped[str | None] = mapped_column(String(60))  # 소독 구역 (농장 입구, 계사 내부, 집란실…)
    house_ids: Mapped[list] = mapped_column(JSON, default=list)
    medicine_id: Mapped[int | None] = mapped_column(ForeignKey("medicine.id"))
    product: Mapped[str | None] = mapped_column(String(100))  # 소독제 이름
    dilution: Mapped[str | None] = mapped_column(String(40))  # 희석배수 예: 1:500
    person: Mapped[str | None] = mapped_column(String(60))  # 소독 실시자 또는 방문자 이름
    org: Mapped[str | None] = mapped_column(String(100))  # 소속
    phone: Mapped[str | None] = mapped_column(String(30))
    purpose: Mapped[str | None] = mapped_column(String(100))  # 방문 목적 (사료 배송, 계란 수거…)
    vehicle_no: Mapped[str | None] = mapped_column(String(20))
    disinfected: Mapped[bool] = mapped_column(Boolean, default=True)  # 출입 시 소독 여부
    note: Mapped[str | None] = mapped_column(String(300))
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class DashboardLayout(Base):
    """대시보드 배치 (항목·위치·크기). 농장(또는 그룹·전체) 기본 배치 + 사람마다 바꾼 배치.

    board: 어느 대시보드인지 (farm_ops, exec, flock_status, stats, group, bansuk_home, benchmark, biosecurity)
    scope: 'farm:36', 'group:1', 'all' — 같은 대시보드라도 농장마다 배치가 다르다
    user_id: 비어 있으면 그 범위의 기본 배치, 있으면 그 사람만의 배치
    layout: {"v": 1, "items": [{"i": "kpi-lay_rate", "type": "kpi", "metric": "lay_rate", "x": 0, "y": 0, "w": 3, "h": 4}, ...]}
    """

    __tablename__ = "dashboard_layout"
    __table_args__ = (UniqueConstraint("board", "scope", "user_id", name="uq_dashboard_layout"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    board: Mapped[str] = mapped_column(String(30))
    scope: Mapped[str] = mapped_column(String(30))
    user_id: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"), index=True)
    layout: Mapped[dict] = mapped_column(JSON)
    updated_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class MonitorEvent(Base):
    """플랫폼 관리자용 오류 묶음. 같은 오류(종류+지문)는 한 줄로 모으고 횟수·날짜별 건수를 센다.

    kind: server(서버 처리 중 오류) · request(요청 형식 오류 422) · job(백그라운드 작업 오류)
          · client(사용자 브라우저의 화면 오류) · network(브라우저가 서버에 닿지 못함).
    요청 본문·입력값·비밀번호는 저장하지 않는다."""

    __tablename__ = "monitor_event"
    __table_args__ = (UniqueConstraint("kind", "fingerprint", name="uq_monitor_event_kind_fp"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(String(20), index=True)
    fingerprint: Mapped[str] = mapped_column(String(64))
    title: Mapped[str] = mapped_column(String(300))
    where: Mapped[str | None] = mapped_column(String(200))
    detail: Mapped[str | None] = mapped_column(Text)  # 마지막 발생의 추적 정보 (코드 위치)
    context: Mapped[dict | None] = mapped_column(JSON)  # 마지막 발생: 기기·상태코드 등
    count: Mapped[int] = mapped_column(Integer, default=0)
    daily: Mapped[dict | None] = mapped_column(JSON)  # {"2026-12-08": 3} 최근 30일
    by_consultancy: Mapped[dict | None] = mapped_column(JSON)  # {"3": 5, "none": 1}
    first_at: Mapped[dt.datetime] = mapped_column(DateTime)
    last_at: Mapped[dt.datetime] = mapped_column(DateTime, index=True)
    last_user_id: Mapped[int | None] = mapped_column(Integer)
    resolved_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    resolved_by: Mapped[int | None] = mapped_column(Integer)


class FormatCheck(Base):
    """농장 엑셀을 읽을 때마다 남기는 양식 점검. 지난번 기준 양식과 견줘 달라진 점(못 읽은 항목, 새·없어진 이름표,
    새 시트 모양, 읽기 실패)을 적어 두고, 플랫폼 관리자가 콘솔에서 보고 파서를 고치거나 새 기준으로 받아들인다.

    level: new(첫 기준) · ok · info · warn · error. fingerprint 에는 이름표·항목 이름과 비율만 두고 값은 두지 않는다.
    accepted: 이 점검의 지문이 다음 비교의 기준이 됨 (ok·info·new 는 자동, warn·error 는 관리자가 받아들일 때)."""

    __tablename__ = "format_check"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id", ondelete="CASCADE"), index=True)
    importer: Mapped[str] = mapped_column(String(40))
    filename: Mapped[str] = mapped_column(String(255))
    batch_id: Mapped[int | None] = mapped_column(Integer)
    file_key: Mapped[str | None] = mapped_column(String(300))  # 다시 점검용 원본 (서버 안에서만 읽음, 내려받기 없음)
    level: Mapped[str] = mapped_column(String(10), index=True)
    findings: Mapped[list | None] = mapped_column(JSON)
    fingerprint: Mapped[dict | None] = mapped_column(JSON)
    error: Mapped[str | None] = mapped_column(Text)
    base_id: Mapped[int | None] = mapped_column(Integer)  # 비교한 기준 점검
    accepted: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, index=True)
    uploaded_by: Mapped[int | None] = mapped_column(Integer)
    resolved_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    resolved_by: Mapped[int | None] = mapped_column(Integer)
    resolution: Mapped[str | None] = mapped_column(String(20))  # accepted(새 기준) · fixed(파서 고침) · ignored


class JobStatus(Base):
    """백그라운드 작업이 마지막으로 언제 돌았고 성공했는지."""

    __tablename__ = "job_status"

    name: Mapped[str] = mapped_column(String(40), primary_key=True)
    last_started_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    last_ok_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    last_error_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    last_error: Mapped[str | None] = mapped_column(String(500))
    last_duration_ms: Mapped[int | None] = mapped_column(Integer)
    runs: Mapped[int] = mapped_column(Integer, default=0)
    failures: Mapped[int] = mapped_column(Integer, default=0)


class OfficialOutbreak(Base):
    """나라 공식 가축전염병 발생 (농림축산검역본부 가축질병발생정보, data.mafra.go.kr).

    공개 자료지만 농장명(농장주 이름)과 번지까지의 주소는 저장하지 않는다 (읍·면·동까지만)."""

    __tablename__ = "official_outbreak"

    id: Mapped[int] = mapped_column(primary_key=True)
    outbreak_no: Mapped[str] = mapped_column(String(40), unique=True)  # 전염병발생번호
    disease_name: Mapped[str] = mapped_column(String(100), index=True)
    disease: Mapped[str | None] = mapped_column(String(30), index=True)  # 우리 질병 코드 (아는 것만)
    species: Mapped[str | None] = mapped_column(String(100))
    poultry: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    sido: Mapped[str | None] = mapped_column(String(10), index=True)  # 짧은 이름: 충남
    sigungu: Mapped[str | None] = mapped_column(String(30))  # 접미사 뺀 이름: 논산
    place: Mapped[str | None] = mapped_column(String(120))  # 읍·면·동까지
    legaldong: Mapped[str | None] = mapped_column(String(12))
    occurred_on: Mapped[dt.date] = mapped_column(Date, index=True)
    heads: Mapped[int | None] = mapped_column(Integer)
    agency: Mapped[str | None] = mapped_column(String(100))
    ceased_on: Mapped[dt.date | None] = mapped_column(Date)
    fetched_at: Mapped[dt.datetime] = mapped_column(DateTime)


# 성적서의 컨설팅사: 농장 성적서는 농장의 컨설팅사를 따른다 (가져오기·예시 자료 등 어디서 만들든)
from sqlalchemy import event, select  # noqa: E402


@event.listens_for(LabSubmission, "before_insert")
def _lab_submission_cid(_mapper, conn, target: LabSubmission) -> None:
    if target.consultancy_id is None and target.farm_id is not None:
        target.consultancy_id = conn.execute(select(Farm.consultancy_id).where(Farm.id == target.farm_id)).scalar()


class ConsultationVisit(Base):
    """방문 당시 소속과 공유 이력을 보존한다. farm_id로 소유 농장을 고정한다."""
    __tablename__ = "consultation_visit"
    __table_args__ = (UniqueConstraint("farm_id", "source_key", name="uq_visit_source"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    house_id: Mapped[int | None] = mapped_column(ForeignKey("house.id"))
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"))
    author_id: Mapped[int] = mapped_column(ForeignKey("app_user.id"))
    provider: Mapped[str] = mapped_column(String(100))
    advisor: Mapped[str] = mapped_column(String(100))
    visited: Mapped[dt.date] = mapped_column(Date)
    issue: Mapped[str] = mapped_column(String(50))
    observation: Mapped[str] = mapped_column(Text)
    action: Mapped[str] = mapped_column(Text)
    private_note: Mapped[str] = mapped_column(Text)
    source_key: Mapped[str | None] = mapped_column(String(120))
    shared: Mapped[bool] = mapped_column(Boolean, default=False)
    external: Mapped[bool] = mapped_column(Boolean, default=False)
    outcome: Mapped[str | None] = mapped_column(Text)
    followed: Mapped[dt.date | None] = mapped_column(Date)


class ConsultationPhoto(Base):
    """방문 기록에 붙인 현장 사진 (계사·부검·손글씨 노트). 파일은 저장소에, 여기에는 위치만.

    internal: 컨설팅사 내부용 (공유된 기록이어도 농장에는 보이지 않음).
    """
    __tablename__ = "consultation_photo"

    id: Mapped[int] = mapped_column(primary_key=True)
    visit_id: Mapped[int] = mapped_column(ForeignKey("consultation_visit.id", ondelete="CASCADE"), index=True)
    uploaded_by: Mapped[int] = mapped_column(ForeignKey("app_user.id"))
    key: Mapped[str] = mapped_column(String(200))
    thumb_key: Mapped[str] = mapped_column(String(200))
    width: Mapped[int] = mapped_column(Integer)
    height: Mapped[int] = mapped_column(Integer)
    taken_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    sha256: Mapped[str] = mapped_column(String(64))
    internal: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, default=dt.datetime.utcnow)


# ---------- 기상 위험 엔진 ----------

class WeatherDay(Base):
    """한 지점(위경도 0.1° 격자)의 하루 날씨. 지난날은 관측·재분석, 앞날은 예보 (예보는 다음 수집 때 덮어씀)."""
    __tablename__ = "weather_day"
    __table_args__ = (UniqueConstraint("point", "date", name="uq_weather_point_date"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    point: Mapped[str] = mapped_column(String(20), index=True)  # "36.5,126.8"
    date: Mapped[dt.date] = mapped_column(Date, index=True)
    t_min: Mapped[float | None] = mapped_column(Float)
    t_max: Mapped[float | None] = mapped_column(Float)
    t_mean: Mapped[float | None] = mapped_column(Float)
    rh_mean: Mapped[float | None] = mapped_column(Float)
    rh_max: Mapped[float | None] = mapped_column(Float)
    dew_mean: Mapped[float | None] = mapped_column(Float)
    precip_mm: Mapped[float | None] = mapped_column(Float)
    precip_hours: Mapped[float | None] = mapped_column(Float)
    wind_max: Mapped[float | None] = mapped_column(Float)  # km/h
    forecast: Mapped[bool] = mapped_column(Boolean, default=False)
    source: Mapped[str] = mapped_column(String(20), default="open-meteo")
    fetched_at: Mapped[dt.datetime] = mapped_column(DateTime, default=dt.datetime.utcnow)


class WeatherRule(Base):
    """기상 위험 규칙: 이런 날씨가 며칠 이어지면 → 이런 위험 → 농장은 이렇게.

    conditions: [{"m": "rh_mean", "op": ">=", "v": 85}, ...] 모두 맞는 날이 min_days 이상 이어지면 해당.
    source: general(일반 사양 기준) | experience(현장 경험에서 만든 규칙). builtin=True는 기본 제공.
    """
    __tablename__ = "weather_rule"
    __table_args__ = (UniqueConstraint("consultancy_id", "code", name="uq_weather_rule_code"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    code: Mapped[str] = mapped_column(String(40))
    title: Mapped[str] = mapped_column(String(120))
    level: Mapped[str] = mapped_column(String(8), default="warn")  # danger | warn | info
    months: Mapped[list] = mapped_column(JSON, default=list)  # 비면 일 년 내내
    conditions: Mapped[list] = mapped_column(JSON, default=list)
    min_days: Mapped[int] = mapped_column(Integer, default=1)
    reason: Mapped[str] = mapped_column(Text, default="")
    guidance: Mapped[str] = mapped_column(Text, default="")  # 한 줄에 하나씩
    source: Mapped[str] = mapped_column(String(12), default="general")
    builtin: Mapped[bool] = mapped_column(Boolean, default=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    updated_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class AdviceRule(Base):
    """아침 조언 규칙: 생산일보·날씨·일정이 이러면 → 농장에 이렇게 말한다.

    conditions: [{"m": "water_level", "op": ">=", "v": 1}, ...] 모두 맞으면 해당. 쓸 수 있는 값은 services/advice_signals.METRICS.
    group: advice(오늘의 조언) | care(깜빡하기 쉬운 것) | entry(생산일보를 저장한 직후 바로 띄우는 확인)
    kind: 화면·집계에서 묶는 종류 (water, feed, mort …). origin: official(고시·품종사 자료) | general(일반 사양 상식) | consultant(수의사가 만든 것)
    """
    __tablename__ = "advice_rule"
    __table_args__ = (UniqueConstraint("consultancy_id", "code", name="uq_advice_rule_code"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    code: Mapped[str] = mapped_column(String(40))
    group: Mapped[str] = mapped_column("rule_group", String(8), default="advice")
    kind: Mapped[str] = mapped_column(String(20), default="other")
    level: Mapped[str] = mapped_column(String(8), default="warn")  # danger | warn | info
    title: Mapped[str] = mapped_column(String(120))  # 농장에 하는 말 한마디
    why: Mapped[str] = mapped_column(Text, default="")
    todo: Mapped[str] = mapped_column(Text, default="")  # 한 줄에 하나씩
    house_kind: Mapped[str] = mapped_column(String(10), default="all")  # all | laying | rearing
    months: Mapped[list] = mapped_column(JSON, default=list)  # 비면 일 년 내내
    conditions: Mapped[list] = mapped_column(JSON, default=list)
    min_days: Mapped[int] = mapped_column(Integer, default=1)
    quiet_days: Mapped[int] = mapped_column(Integer, default=3)  # 농장이 답한 뒤 같은 말을 쉬는 날수
    check_days: Mapped[int] = mapped_column(Integer, default=3)  # 며칠 뒤 수치가 돌아왔는지 볼지
    origin: Mapped[str] = mapped_column(String(12), default="general")
    source: Mapped[str] = mapped_column(String(200), default="")
    source_url: Mapped[str] = mapped_column(String(300), default="")
    builtin: Mapped[bool] = mapped_column(Boolean, default=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=100)
    reviewed_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))  # 수의사가 내용을 확인함
    reviewed_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    updated_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class AdviceNote(Base):
    """농장에 실제로 나간 조언 한 장 (하루·규칙마다 하나). 농장의 답과 며칠 뒤 결과까지 남긴다."""
    __tablename__ = "advice_note"
    __table_args__ = (UniqueConstraint("farm_id", "day", "code", name="uq_advice_note"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    rule_id: Mapped[int | None] = mapped_column(ForeignKey("advice_rule.id", ondelete="SET NULL"), index=True)
    code: Mapped[str] = mapped_column(String(50))
    day: Mapped[dt.date] = mapped_column(Date, index=True)
    as_of: Mapped[dt.date | None] = mapped_column(Date)  # 근거가 된 생산일보 날짜
    first_on: Mapped[dt.date] = mapped_column(Date)  # 같은 말을 쉬지 않고 해 온 첫날
    group: Mapped[str] = mapped_column("note_group", String(8))
    kind: Mapped[str] = mapped_column(String(20))
    level: Mapped[str] = mapped_column(String(8))
    rank: Mapped[int] = mapped_column(Integer, default=100)
    title: Mapped[str] = mapped_column(String(120))
    why: Mapped[str] = mapped_column(Text, default="")
    todo: Mapped[list] = mapped_column(JSON, default=list)
    houses: Mapped[list] = mapped_column(JSON, default=list)  # [{id, name, level, facts: [글], track: {m, value, base}}] id 없으면 농장 전체
    source: Mapped[str] = mapped_column(String(200), default="")
    source_url: Mapped[str] = mapped_column(String(300), default="")
    active: Mapped[bool] = mapped_column(Boolean, default=True)  # 그날 기록이 고쳐져 해당하지 않게 되면 False
    answer: Mapped[str | None] = mapped_column(String(10))  # found(문제 있었음) | ok(이상 없었음) | done(했음)
    answer_note: Mapped[str] = mapped_column(Text, default="")
    answered_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    answered_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    result: Mapped[dict | None] = mapped_column(JSON)  # {"status": recovered|same|worse, "on": 날짜, "houses": [...]}
    check_days: Mapped[int] = mapped_column(Integer, default=3)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class WeatherCase(Base):
    """쌓이는 경험: 어떤 날씨 구간에 어느 농장에서 무슨 일이 있었나.

    status: review(엔진이 찾은 후보, 사람이 확인 전) | confirmed(맞음) | dismissed(관계없음)
    엔진은 지난 날씨 구간마다 그 농장 폐사가 평소보다 늘었는지 보고 후보를 만든다. 사람이 직접 적을 수도 있다.
    """
    __tablename__ = "weather_case"
    __table_args__ = (UniqueConstraint("farm_id", "rule_id", "start", name="uq_weather_case"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    consultancy_id: Mapped[int | None] = mapped_column(ForeignKey("consultancy.id"), index=True)
    rule_id: Mapped[int | None] = mapped_column(ForeignKey("weather_rule.id", ondelete="SET NULL"), index=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    start: Mapped[dt.date] = mapped_column(Date)
    end: Mapped[dt.date] = mapped_column(Date)
    status: Mapped[str] = mapped_column(String(10), default="review")
    effect: Mapped[str] = mapped_column(String(20), default="mortality")
    summary: Mapped[dict] = mapped_column(JSON, default=dict)
    note: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))  # 없으면 엔진이 찾은 것
    decided_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    decided_at: Mapped[dt.datetime | None] = mapped_column(DateTime)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now())


class VentDesign(Base):
    """환기 시뮬레이션에서 저장한 계사 설계. 실제 계사(house_id)일 수도, 새로 지을 계사일 수도 있다."""

    __tablename__ = "vent_design"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id"), index=True)
    house_id: Mapped[int | None] = mapped_column(ForeignKey("house.id", ondelete="SET NULL"))
    name: Mapped[str] = mapped_column(String(80))
    spec: Mapped[dict] = mapped_column(JSON)
    control: Mapped[dict] = mapped_column(JSON, default=dict)  # 지금 농장이 쓰는 고정 제어값
    quote: Mapped[dict | None] = mapped_column(JSON)  # 팬 추천에 쓴 가격·전기요금·기준
    created_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class BarnLayout(Base):
    """3D 계사: 실제 계사 하나의 크기·환기(spec), 운전 방식(control), 안에 놓은 것(items), 기록을 읽는 법(options)."""

    __tablename__ = "barn_layout"

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id", ondelete="CASCADE"), index=True)
    house_id: Mapped[int] = mapped_column(ForeignKey("house.id", ondelete="CASCADE"), unique=True)
    spec: Mapped[dict] = mapped_column(JSON)
    control: Mapped[dict | None] = mapped_column(JSON)  # 없으면 자동 조절기로 본다
    items: Mapped[list] = mapped_column(JSON, default=list)
    options: Mapped[dict] = mapped_column(JSON, default=dict)
    updated_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class SensorReading(Base):
    """계사 안 센서 하나가 한 때에 잰 값. sensor 는 barn_layout.items 의 id."""

    __tablename__ = "sensor_reading"
    __table_args__ = (UniqueConstraint("house_id", "sensor", "at", name="uq_sensor_reading"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    farm_id: Mapped[int] = mapped_column(ForeignKey("farm.id", ondelete="CASCADE"), index=True)
    house_id: Mapped[int] = mapped_column(ForeignKey("house.id", ondelete="CASCADE"))
    sensor: Mapped[str] = mapped_column(String(24))
    at: Mapped[dt.datetime] = mapped_column(DateTime, index=True)  # 한국 시각
    temp: Mapped[float | None] = mapped_column(Float)
    rh: Mapped[float | None] = mapped_column(Float)
    co2: Mapped[float | None] = mapped_column(Float)
    nh3: Mapped[float | None] = mapped_column(Float)
    source: Mapped[str] = mapped_column(String(20), default="manual")  # manual | device
    entered_by: Mapped[int | None] = mapped_column(ForeignKey("app_user.id"))
