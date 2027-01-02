# Poultry production management (v1)

FastAPI 백엔드와 Next.js 정적 프론트엔드로 된 웹 애플리케이션입니다.

## 기술 구성

| 영역 | 사용 기술 |
| --- | --- |
| 백엔드 | Python 3.11+, FastAPI, SQLAlchemy 2, Alembic, Pydantic 2 |
| 데이터베이스 | PostgreSQL 16 (운영·개발), SQLite (테스트·간이 실행) |
| 프론트엔드 | Next.js (정적 내보내기, PWA), React, TypeScript |
| 지도 | Leaflet + OpenStreetMap 타일 |
| 테스트 | pytest, FastAPI TestClient |

화면과 API는 서버 하나(기본 포트 8000)에서 같이 내보냅니다. 인터넷에 공개할 때는 앞에 HTTPS 리버스 프록시(Nginx, Caddy 등)를 둡니다.

## 실행

```bash
git clone <저장소 주소>
cd <저장소>
./start.sh
```

`./start.sh`는 다음을 차례로 합니다.

1. 최신 코드를 받습니다 (`git pull`, `NO_PULL=1`이면 건너뜀).
2. 처음 실행이면 `backend/.env`를 만들고 암호화 키를 생성합니다.
3. 백엔드 패키지를 설치합니다 (requirements가 바뀐 경우만).
4. `DATABASE_URL`이 PostgreSQL이면 `alembic upgrade head`로 스키마를 맞춥니다.
5. 프론트엔드를 빌드합니다 (프론트엔드 코드가 바뀐 경우만).
6. 서버를 재시작하고 헬스 체크를 합니다.

| 명령 | 하는 일 |
| --- | --- |
| `./start.sh` | 업데이트 후 (재)시작 |
| `./start.sh stop` | 멈춤 |
| `./start.sh status` | 상태 확인 |
| `./start.sh logs` | 서버 로그 |
| `./start.sh key` | 암호화 키 다시 보기 |

필요한 것: Python 3.11 이상, Node.js 20 이상, git. macOS에서는 `DATABASE_URL`이 없으면 Homebrew로 PostgreSQL 16을 설치하고 DB를 만듭니다.

서버를 옮길 때는 `backend/.env`(암호화 키 포함)와 DB를 함께 옮깁니다. 키를 잃으면 암호화된 개인정보를 복구할 수 없습니다.

## 개발

```bash
# 백엔드
cd backend
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
python -m app.seed                 # 가상 데모 데이터
uvicorn app.main:app --reload --port 8000

# 프론트엔드
cd frontend
cp .env.example .env.local         # NEXT_PUBLIC_API_URL
npm install
npm run dev                        # http://localhost:3000
```

- 테스트: `cd backend && python -m pytest`
- 프론트엔드 빌드는 번역 누락을 검사합니다 (`node scripts/check-i18n.mjs`). 화면 문구를 추가하면 `frontend/lib/en.ts`에 영어 문구도 넣어야 빌드가 됩니다.
- 모델을 바꾸면 마이그레이션을 만듭니다: `cd backend && DATABASE_URL=... .venv/bin/alembic revision --autogenerate -m "설명"`

## 구조

```
backend/
  app/main.py            FastAPI 앱, 라우터 등록, 정적 파일 서빙
  app/models.py          SQLAlchemy 모델
  app/schemas.py         요청 스키마
  app/security.py        비밀번호·토큰·역할 권한
  app/crypto.py          개인정보 필드 암호화
  app/routers/           API 라우터
  app/services/          도메인 계산 (수수, 지표, 경고, 계군, 브리핑)
  app/importers/         엑셀 이관 어댑터
  migrations/            Alembic 마이그레이션
  tests/                 pytest
frontend/
  app/                   페이지 (App Router, 정적 내보내기)
  components/            화면 컴포넌트
  lib/                   API 클라이언트, 타입, i18n, 계산 유틸
tools/                   실행 보조 스크립트
```

## 컨설팅사 (멀티 테넌트)

- 농장·직원 계정·백신 목록·백신 프로그램·엔진 규칙·판매처·상황 신호·부검 사진은 모두 한 컨설팅사(`consultancy`)에 속한다. 한 농장은 한 컨설팅사에만 속한다.
- 접근 범위는 로그인할 때 정해진다 (`security.session_user` → 요청 단위 컨텍스트 `_cid`). 공유 자료 조회는 `cid_eq(Model.consultancy_id)`, 단건은 `owned(db, Model, id)`, 농장은 `accessible_farm_ids`/`require_farm`.
- 플랫폼 관리자(`platform_admin`)는 컨설팅사 등록과 각 컨설팅사 첫 관리자 계정만 만든다 (`/api/platform/*`). 농장 자료는 보지 않는다.
- 플랫폼 관리자 만들기: `cd backend && .venv/bin/python -m app.platform_admin 010-0000-0000 "이름"` (임시 비밀번호를 한 번 출력).
- 새 컨설팅사에는 기본 백신 제품과 엔진 기본 규칙만 들어간다. 매뉴얼 프로그램은 처음부터 있던 기본 컨설팅사에만.
- 화면·응답의 기본 회사 이름은 로그인한 컨설팅사 이름으로 바뀌어 보인다 (`services/aliases.brand_pairs`, `lib/i18n.brand`).
- 격리 검사: `tests/test_consultancy_isolation.py` 가 다른 컨설팅사 계정으로 모든 GET 경로를 돌려 자료가 보이지 않는지 확인한다.

## 계군 고유번호와 검사 접수번호

- 계군번호 `농장약칭-입추일(yymmdd)-동번호+종류` (예: `다라-260608-1L`, 육성사 B · 산란동 L). `services/flockcode.py`
  - 계사 이력(`FlockLocation.code`)마다 하나. 육성 → 산란으로 옮기면 새 번호가 생기고, 누적 추이는 같은 계군의 모든 번호를 잇는다.
  - 약칭(`Farm.code`)은 농장 이름에서 만들고 관리 화면에서 바꾼다. 입추일·계사 이름·약칭이 바뀌면 세션 이벤트가 커밋 직전에 관련 계군·성적서·접수의 번호를 다시 맞춘다.
  - 등록된 계군이 없는 검사만 농장은 성적서의 계사·입추일(또는 채취일 - 일령)로 같은 규칙의 번호를 만든다.
- 접수번호 `기관약자+연도-분야-4자리` (예: `AB27-PCR-0001`). `services/labno.py`
- 원본에 접수번호가 없던 혈청 성적서는 서버를 켤 때 `fill_serology`가 채취일 순으로 번호를 붙인다. 같은 농장·같은 채취일은 한 번호를 쓰고, 이미 있던 정식 번호는 그대로 둔다. 채취일이 없거나 입추일보다 앞서면 비워 둔다. 자동으로 붙인 것은 `report_no_auto`, 원본 칸의 값은 `report_no_src`에 남는다
- 성적서 목록의 `cum`은 그 채취일까지 같은 계군의 같은 검사를 한 횟수(발행했거나 입력을 마친 검사). 발행 전 검사를 실어 발행하면 `history_with`에 고정해 발행본이 나중에 바뀌지 않는다. `GET /api/lab?cum=3&latest=1`로 거른다
  - 분야(PCR·실시간 PCR / ELISA·혈청 분포 / 세균 / 기타)마다 해마다 따로 센다. 한 접수의 같은 분야 검사는 번호를 같이 쓴다. 다음 번호는 그 해에 쓴 가장 큰 번호 + 1.
- 누적 추이 `GET /api/lab/history`: 항원별 역가군 분포와 계사 단면(층 × 앞·뒤), 1층 앞 → 맨 위층 뒤 대각선 차이 (`services/lab_history.py`, `services/sero_spread.py`).

## 비교 기준 (기준 곡선)

- 화면의 '기준 대비'는 모두 DB의 `reference_set`/`reference_point` 에서만 나온다 (`services/references.py`). 코드에 기준 숫자를 두지 않는다 (`tests/test_references.py` 가 앱 코드의 숫자 표를 막는다).
- 종류: `official` 품종사 기준표 (문서명·발행월 필수, 엑셀 양식으로 등록), `data` 자체 계군 기록의 주령별 중앙값·사분위 (`services/reference_data.py`, 시작할 때·매일 계산, 주령마다 계군 3개 이상), `model` 예측 모델 결과 (모델 버전).
- 계군 기준 고르는 순서: 계군 지정 → 농장 기본 → 이 농장 예측 모델 → 품종 일치 품종사 기준표 → 같은 품종 자체 데이터 → 전체 자체 데이터. 품종 기준이 계군의 지금 주령을 덮지 못하면 다음 순서로 넘어간다. 맞는 기준이 없으면 비교하지 않는다.
- 농장별 예측 모델 (`services/farm_model.py`): 출하 끝난 사이클로 '바탕 곡선(전체 계군 중앙값) + 이 농장 차이(사이클이 적으면 줄여 잡음)'을 학습. 묶는 폭·줄이는 정도는 사이클 하나씩 빼고 맞히는 검증으로 고르고, 검증 오차가 바탕 곡선보다 작을 때만 쓴다. 못 미치면 이유를 꺼진 기록으로 남긴다. 하루 한 번, 끝난 사이클이 바뀌었을 때만 새 버전. 농장 비교·그룹 화면은 같은 잣대를 위해 모델을 쓰지 않는다.
- 판정·색칠은 기준의 범위(품종사: 기준표 범위, 자체 데이터: 하위·상위 25%)로만 한다 (`references.judge`). 응답마다 쓴 기준과 출처가 `references` 로 같이 나간다.
- 공용 품종사 기준표은 플랫폼 관리자가 `/api/platform/references` 로, 컨설팅사 전용은 그 회사 관리자가 `/api/references` 로 등록한다.
- 계란·사료 단가, 기타 비용은 농장이 넣은 값만 쓴다. 빠진 단가가 있으면 수익·손익분기를 계산하지 않는다 (`farmops.price_gaps`).
- 진료 자료 (`services/clinic.py`, `POST /api/farms/{id}/clinic`): 누른 시점의 기록을 동별로 모은다. 발행된 검사와 공유된 부검만 넣고 단가·내부 메모는 넣지 않는다. 동 담당은 맡은 동만. PDF는 화면의 `[data-sheet]`를 장마다 따로 떠서 만든다 (`components/lab/download.ts`).
- 생산 전망 (`services/outlook.py`, `GET /api/farms/{id}/outlook`): `stats.forecast` 총량을 규격별로 나눈다. 규격 비율은 최근 28일 그대로(`now`)와 지난 계군들의 주령별 변화를 더한 것(`drift`)을 과거 여섯 시점에서 맞혀 보고 덜 틀린 쪽을 쓴다. 기준표가 끝난 뒤 주령은 표 끝 8주의 기울기를 잇는다 (`stats.lay_beyond`).
- 계사 일정표 (`services/housecal.py`, `/api/farms/{id}/house-schedule`): 지난 일은 `flock_location`에서 읽고 예정만 `house_plan`에 둔다. 비우는 날수와 나가는 일령의 '보통'은 그 농장 기록의 중앙값이며 기록 수를 함께 준다.
- 점등 (`stats.light_shift`): 산란동의 최근 사흘 점등이 그 앞 3주 중앙값보다 평소 흔들림을 넘게 줄면 알린다. 산란율이 서서히 떨어진다는 경보에는 그 무렵 점등 변화를 붙인다.
- 프로그램 적용 기록 (`services/program_use.py`, `program_use`·`program_use_day`): 컨설팅사 × 계군 한 줄로 일정·접종을, 하루 한 줄로 생산일보를 복사해 둔다. 산란동으로 나뉘어 새 계군이 된 경우는 출신(`flock_origin`, 없으면 같은 농장에서 부화일이 같은 육성 계군이 하나일 때 자동)으로 육성 기록과 잇는다. 농장·계군에 외래키를 걸지 않아 농장이 지워져도 남고, 농장이 컨설팅 대상에서 빠지면 그날 내용으로 굳는다. 저장 이벤트와 하루 한 번 전체 맞춤으로 채운다.
- 점검 서류 (`services/farmdocs.py`, `GET /api/farms/{id}/documents`): 기록을 기간으로 묶은 표와 빠진 기록 목록(`gaps`, 화면에만). 법정 별지 서식의 모양을 따른 것은 아니다. 출하 기록은 농장주·관리인만 받는다.
- 3D 계사 대시보드 (`routers/barns.py`, `components/barn/`): 실제 계사마다 크기·환기·배치(`barn_layout`)와 센서 값(`sensor_reading`)을 두고, 어제부터 앞 3일 날씨로 환기 엔진을 돌려 경고를 낸다. 배치한 물건(`items`)은 `cageRows`를 거쳐 CFD와 그림에 들어간다. 일일기록 온도의 뜻(`options.means`: 센서 평균·설정값·센서 하나·모름)에 따라 비교하거나 목표 온도로 쓴다.
- 실측 반영 (`services/assimilate.py`, 화면 `components/vent/nudge.ts`): 어제 0시부터 잰 센서 값(`sensor_reading`)과 자리가 있으면 ① 설정 온도·최소 환기·팬 성능·닭 발열·틈새를 앙상블로 찾아 다시 풀고 ② 남는 차이를 최적 내삽으로 나눈다(6시간에 걸쳐 옅어짐). 센서가 없고 어제 일일기록 온도가 잰 값이면 ①만 한다. 잰 값은 모두 쓴다. 셋 이상 가운데 혼자 8℃ 넘게 다른 자리는 ①에서만 가볍게 보고 ②에서는 그대로 반영한다. 응답의 `fit`.
- 계사 배치 편집: 평면도와 단면도(`components/barn/Plan.tsx`), 3D(`Barn3D`의 `edit`)에서 마우스로 놓고 옮기고 늘린다. 자리 계산은 `components/barn/move.ts` 하나를 함께 쓴다. 끄는 동안 3D는 테두리만 움직이고 놓을 때 다시 만든다.
- 층이라는 말: 화면의 "케이지 층"은 `tiers`(쌓은 단), 건물은 항상 단층으로 쓰며 `floors`(엔진의 여러 층 계산)는 화면에서 고르지 않는다. 예전에 저장한 값은 `one_storey`가 읽을 때 단층으로 바꾼다. 케이지 층별 표와 색칠은 `tierStats`(`components/vent/barn.ts`)와 `components/vent/Tiers.tsx`.
- 환기 시뮬레이션 (`services/ventilation.py`, `/api/farms/{id}/ventilation`): 계사를 72칸(길이 12 × 높이 3 × 벽/가운데)으로 나눠 15분마다 열·수분·CO₂·NH₃의 평형을 풀고 바닥·설비의 축열만 시간에 따라 잇는다. 길이 칸을 앞에서 뒤로 6×6 연립으로 풀며, 여러 경우를 numpy로 한꺼번에 푼다(`march`). 식과 출처는 파일 머리말, 출처가 없는 가정은 `ASSUME`. 결과의 범위는 11가지 값을 흔든 13번 계산의 10~90%(`SHAKE`). 현장 자료 대조는 `test_against_field_data`. `/calibrate`는 잰 온도에 발열 보정을 맞춘다. 설계는 `vent_design`에 저장. 화면은 three.js이고 WebGL이 없으면 띠 그림만 쓴다. 설비를 제어하지 않는다. 계사 안 구조물(`cage_form` 직립식·계단식, `rows`, `nests`, `perch`)의 자리와 치수는 `components/vent/barn.ts` 의 `cageRows` 한 곳에서 나와 CFD(저항, 막힌 분뇨벨트)와 3D 그림(`parts.ts`), 단면이 함께 쓴다. 여러 층(`building`, `floors`)은 `floor_kind`로 나뉜다. `walk`(복도에만 바닥)와 `side`(가운데 뚫림)는 건물을 한 공간으로 풀고 CFD에 층 바닥 판을 넣는다. `sealed`는 층마다 풀고 층 사이 구멍(`shaft_area`)의 굴뚝효과와 바닥 전열로 잇는다. `floor_birds`로 층마다 수수를 달리하며 0은 빈 층(팬 정지, 입기 닫힘)이다. 고른 시각의 공기 흐름은 브라우저의 CFD(`frontend/components/vent/cfd.ts`, 층마다 웹 워커 하나)가 서버의 경계조건(`steps[].bc`)으로 푼다. 핵심 루프는 `frontend/wasm/cfd.c`이며 고치면 `node scripts/build-wasm.mjs`, 난류 모델(0방정식, k-ε, RNG k-ε, k-ω SST, LES)과 해상도를 고른다. 검증은 `node --experimental-strip-types scripts/check-cfd.mjs`. `/choose-fan`(`services/fan_choice.py`)은 필요 풍량을 내는 최소 대수를 모델마다 구해 팬값·시공·전기료 합으로 줄 세우고, 가격이 없는 모델은 순위 대신 1등과 비용이 같아지는 가격(`break_even`)을 준다. 참고가와 전기 단가의 출처는 그 파일에 있다.

## 상태 감시 (플랫폼 관리자 콘솔)

서버 자원·DB 서버 지표는 클라우드 감시 도구에서 보고, 앱은 그 도구가 모르는 것만 모은다.

- 서버: `services/monitor.py`의 ASGI 미들웨어가 처리하지 못한 예외와 5xx를, 422 핸들러가 요청 형식 오류를,
  로그 핸들러가 `bansuk`/`app` 로거의 ERROR를 `monitor_event`에 기록한다. 종류+지문(예외 형식·경로 템플릿·앱 코드 위치)으로
  묶어 횟수, 날짜별 건수(30일), 컨설팅사별 건수, 겪은 계정을 센다. 요청 본문·입력값·DB 파라미터는 저장하지 않는다.
- 브라우저: `lib/monitor.ts`가 처리되지 않은 JS 오류와 서버에 닿지 못한 요청(오프라인·502~504)을 기기에 모았다가
  `POST /api/monitor/report`로 보낸다 (로그인 전에도 받음, IP당 분당 60건).
- 작업: `monitor.track(name)`이 접종 알림 반복·비교 기준 계산·시작 준비의 마지막 성공/실패를 `job_status`에 남긴다.
  주기의 두 배가 지나도록 돌지 않으면 '멈춘 듯함'으로 본다.
- 90일 동안 다시 나지 않은 묶음은 알림 반복이 지운다. 조회: `GET /api/platform/monitor` (플랫폼 관리자만).

## 주변 발생 (나라 공식 + 컨설팅사 공유)

- 공식: `services/official_outbreaks.py`가 3시간마다(알림 반복 안에서) 가축질병발생정보 API를 하루 단위(`OCCRRNC_DE`)로
  받아 `official_outbreak`에 넣는다. 처음엔 180일, 그 뒤엔 마지막 발생일 14일 전부터. 농장주 이름·번지는 저장하지 않는다.
  지금 받기: `python -m app.official_sync [--days N]`.
- 공유: `epidemic.collect(scope="all")`은 모든 컨설팅사 발생을 모으고, 다른 컨설팅사 발생은 지역·질병·날짜·확인 여부만 내보낸다.
  유행 지도, 백신 신호(지역 유행), `GET /api/outbreaks/around`(관리 농장과 같은 시·군/도 표시)가 쓴다.

## 기상 위험 엔진 (지역 날씨 → 농장 주의사항, 경험 축적)

- 날씨: Open-Meteo(열쇠 불필요). 농장 위치(0.1° 격자, 없으면 시·도 중심)마다 지난 2년(재분석)과 앞 7일(예보)을
  시간별로 받아 하루 값(기온·습도·이슬점·강수·풍속)으로 줄여 `weather_day`에 둔다. 알림 반복에서 3시간마다.
  지금 받기: `python -m app.services.weather`.
- 규칙(`weather_rule`, 컨설팅사별): 조건 여러 개(모두 맞는 날, 이슬점 차·일교차 같은 파생값 포함) + 이어진 날 수 + 달.
  기본 규칙은 없는 것만 넣고, 화면에서 고치거나 '경험 규칙'을 새로 만든다. 지난 2년 날씨·폐사로 미리 시험할 수 있다.
- 농장 보기: 지난 3주 + 앞 7일에서 규칙 구간을 찾아 지금/예보/끝난 뒤로 대시보드 '외부 환경'과 '오늘 확인할 것'에 낸다.
- 경험(`weather_case`): 끝난 구간마다 농장 폐사(만 수당)가 앞 3주보다 뚜렷이 늘었으면 확인 후보를 만들고,
  사람이 확인한 사례가 규칙 근거로 주의사항에 붙는다. 사람이 직접 적을 수도 있다.

## 아침 조언 (규칙 → 농장 메모)

- `services/advice_signals.py`: 전날 생산일보(앞 7일 평균, 계사별 평소 범위, 비교 기준), 그날 바깥 날씨와 예보, 접종·체중·소독·재고 기록을 이름 붙은 수치로 만든다. 더위는 산란계 열 스트레스 지수(THI)로 본다.
- `advice_rules.py`: 기본 규칙 62개와 출처. 컨설팅사마다 DB(`advice_rule`)로 한 벌씩 깔리고, 수의사가 `/advice-rules` 에서 확인·수정·끄기·추가한다. 저장하기 전에 지난 60일 기록으로 몇 번 떴을지 본다.
- `services/advice.py`: 조건이 모두 맞는 규칙만 뜨고, 여러 신호를 함께 보는 규칙이 그 신호 하나만 보는 규칙을 덮는다. 농장·날짜·규칙마다 `advice_note` 한 장. 답하면 정해진 날만큼 쉬고, 며칠 뒤 값이 돌아왔는지 잰다.
- 매일 5시(KST) 날씨를 받은 뒤 만들고, 화면을 열 때 다시 맞춘다. 진단이나 약 이름은 말하지 않는다.
- 단가·손익 규칙은 농장주에게만 보낸다.

## 설정 (환경변수)

| 이름 | 기본값 | 설명 |
| --- | --- | --- |
| `DATABASE_URL` | `sqlite:///./bansuk.db` | 운영은 `postgresql+psycopg://user:pass@host:5432/db` |
| `BANSUK_DATA_KEY` | 개발: 자동 생성 | 개인정보 암호화 키 (32바이트 base64). 운영 필수 |
| `BANSUK_ENV` | | `production`이면 키가 없을 때 서버가 뜨지 않음 |
| `BANSUK_ADMIN_EMAIL` | | 처음 만드는 관리자 계정의 로그인 이메일 |
| `BANSUK_ADMIN_PHONE` | | (예전 설치) 이메일 없이 번호로 만든 관리자. 첫 로그인 때 이메일을 등록한다 |
| `BANSUK_ADMIN_NAME` | | 처음 만드는 관리자 계정 이름 |
| `BANSUK_ADMIN_INITIAL_PIN` | 자동 생성 | 첫 관리자 임시 비밀번호 |
| `AGE_DAY_BASE` | `1` | 입추일을 몇 일령으로 볼지 |
| `CORS_ORIGINS` | `http://localhost:3000` | 프론트엔드 주소 (쉼표로 여러 개) |
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000` | 프론트엔드가 호출할 API 주소 |
| `STORAGE_DIR` | `backend/data/uploads` | 업로드 파일 저장 위치 |
| `LOCAL_TZ` | `Asia/Seoul` | 일정 계산에 쓰는 시간대 |
| `MAFRA_API_KEY` | | 나라 공식 가축전염병 발생(농림축산검역본부 가축질병발생정보)을 받을 키. data.mafra.go.kr 에서 신청. 없으면 받지 않음 |
| `MAFRA_API_BASE` | `http://211.237.50.150:7080/openapi` | 위 API 주소 (바뀌었을 때만) |
| `BANSUK_WEATHER` | `1` | `0`이면 날씨를 받지 않음 (인터넷이 막힌 곳) |

## 보안 메모

- 로그인 아이디는 이메일입니다. 이메일·휴대폰 번호 같은 개인정보는 암호화해 저장하고, 조회용 해시를 따로 둡니다.
- 비밀번호는 해시로만 저장하며, 여러 번 틀리면 계정이 잠시 잠깁니다.
- 실제 데이터 파일(엑셀, DB, 업로드)은 커밋하지 않습니다. `.gitignore`에 `*.xlsx`, `*.db`, `data/`가 들어 있습니다.
