/**
 * 데모 전용: 대시보드 카드마다 "실제 농장 사양관리현황 엑셀만으로 볼 수 있는지" 표시.
 *
 * 기준 엑셀(월별 시트, 항목×동, 1~31일)에 있는 항목:
 *   현재수수·폐사, 규격별 산란수(왕·특·대·중·소·쌍·무대·무정·파란·깨진 알), 난중, 사료 소비·입고·사료 회사·종류,
 *   급수량, 계사 최저·최고 온도, 외기 온도, 주령(→ 계군·입추일 추정), 육성사 체중·균일도(가끔)
 * 엑셀에 없는 것: 습도, 점등 시간, 도태, 출하(계란·노계), 단가·비용, 수탉, 방란, 메모,
 *   폐사 신고·부검, 검사 성적서, 백신 접종, 투약·방역 기록, 농장 위치·계사 수용 규모
 */
export type Cover = { level: "ok" | "part" | "no"; note: string };

const OK = (note = "사양관리 엑셀에 있는 항목만으로 볼 수 있습니다."): Cover => ({ level: "ok", note });
const PART = (note: string): Cover => ({ level: "part", note });
const NO = (note: string): Cover => ({ level: "no", note });

const NO_METRIC: Record<string, string> = {
  humidity: "엑셀에 습도 칸이 없습니다. 앱 입력이나 센서 연동이 필요합니다.",
  light_hours: "엑셀에 점등 시간 칸이 없습니다.",
  cull: "엑셀에 도태 칸이 없습니다.",
  male_count: "엑셀에 수탉 칸이 없습니다.",
  male_mortality: "엑셀에 수탉 칸이 없습니다.",
  shipped: "출하·전출은 출하 기록을 입력해야 나옵니다.",
  egg_floor: "엑셀에 방란 칸이 없습니다.",
  memo: "엑셀에 메모 칸이 없습니다.",
  egg_pass: "이 엑셀 양식에는 합격란 구분이 없습니다.", egg_light: "이 엑셀 양식에는 경란 구분이 없습니다.",
  egg_dirty: "이 엑셀 양식에는 오란 구분이 없습니다.", egg_fertile: "이 엑셀 양식에는 유정란 구분이 없습니다.",
  egg_smallmed: "이 엑셀 양식에는 중·소란 묶음 구분이 없습니다.", egg_blood: "이 엑셀 양식에는 혈란 구분이 없습니다.",
};
const PART_METRIC: Record<string, string> = {
  body_weight: "육성사 체중은 엑셀에 가끔만 적혀 있어 띄엄띄엄 보입니다.",
  uniformity: "균일도는 엑셀에 가끔만 적혀 있어 띄엄띄엄 보입니다.",
};

/** board: 대시보드 이름, sec: 화면 구성 요소 키 */
const SECTIONS: Record<string, Cover> = {
  // 농장 운영 대시보드
  "farm_ops:briefing": PART("산란율·폐사·온도·사료 경보는 엑셀로 나옵니다. 휴약·부검·밀린 접종 알림은 앱에서 해당 기록을 넣어야 나옵니다."),
  "farm_ops:signals": OK(),
  "farm_ops:chart": OK("산란율·폐사·수당 사료·사료요구율·난중·산란 중량·수사비·급수·계사 온도 모두 엑셀에 있습니다."),
  "farm_ops:vaccines": NO("백신 프로그램과 접종 기록은 컨설팅사가 앱에서 넣어야 나옵니다."),
  "farm_ops:cases": NO("폐사 신고·부검은 앱에서 신고해야 나옵니다."),
  "farm_ops:money": PART("생산량은 엑셀로 나오고, 계란·사료 단가는 농장 설정에서 한 번 넣어야 수익이 계산됩니다."),
  "farm_ops:table": OK("수수·산란율·폐사·사료·난중·수사비와 기준 비교 모두 엑셀로 계산됩니다."),
  "farm_ops:feedstock": PART("입고·소비는 엑셀로 계산하고, 정확한 재고는 사일로 실측값을 가끔 넣어야 맞습니다."),
  "farm_ops:feed": OK("엑셀의 사료입고·사료소비 칸으로 계산합니다."),
  "farm_ops:detail": OK("엑셀에 있는 칸만 표로 보입니다 (습도·점등 시간 칸은 나오지 않음)."),
  "farm_ops:compare": OK("엑셀에 예전 계군 기록이 이어져 있어 같은 일령끼리 비교됩니다."),
  // 경영 대시보드
  "exec:kpi": PART("생산량·산란율은 엑셀로, 매출·비용·마진은 단가를 넣어야 나옵니다."),
  "exec:trend": PART("생산액·비용·마진은 계란·사료 단가를 넣어야 계산됩니다."),
  "exec:monthly": OK(),
  "exec:buyers": NO("거래처별 매출은 계란 출하 기록을 입력해야 나옵니다."),
  "exec:capacity": PART("사육 수수는 엑셀로, 계사 수용 규모는 농장 설정에 한 번 넣어야 합니다."),
  "exec:flocks": PART("계군별 생산은 엑셀로, 수익은 단가를 넣어야 나옵니다."),
  // 생산 통계 · 계군 현황
  "stats:summary": OK("엑셀의 과거 계군 기록으로 예측 모델을 학습합니다."),
  "stats:ranges": OK(),
  "stats:house": OK(),
  "stats:forecast": OK("엑셀의 과거 계군 기록으로 예측 모델을 학습합니다."),
  "stats:siblings": OK(),
  "flock_status:summary": OK("계군과 입추일은 엑셀의 주령으로 추정합니다."),
  "flock_status:cards": OK("계군과 입추일은 엑셀의 주령으로 추정합니다."),
  // 컨설팅사 화면 (여러 농장 모아 보기)
  "bansuk_home:summary": PART("생산 숫자는 엑셀로, 부검 대기·밀린 접종은 앱 기록이 있어야 나옵니다."),
  "bansuk_home:chart": OK(),
  "bansuk_home:map": NO("농장 위치는 농장 설정에서 넣어야 나옵니다."),
  "bansuk_home:compare": OK(),
  "bansuk_home:alerts": PART("산란·폐사 경보는 엑셀로, 부검·접종 알림은 앱 기록이 있어야 나옵니다."),
  "bansuk_home:treemap": OK(),
  "bansuk_home:farms": OK(),
  "group:summary": OK(), "group:treemap": OK(), "group:farms": OK(), "group:trend": OK(),
  "biosecurity:summary": NO("부검·검사·접종 기록으로 만드는 화면입니다."),
  "biosecurity:around": NO("주변 발생은 나라 공식 발생 자료와 농장 위치로 만듭니다."),
  "biosecurity:monthly": NO("부검·검사 결과로 만드는 화면입니다."),
  "biosecurity:diseases": NO("부검·검사 결과로 만드는 화면입니다."),
  "biosecurity:lab": NO("부검·검사 처리 기록으로 만드는 화면입니다."),
  "biosecurity:vaccines": NO("백신 프로그램과 접종 기록이 있어야 나옵니다."),
  "biosecurity:spikes": OK("엑셀의 폐사 칸으로 계산합니다."),
  "benchmark:summary": OK(), "benchmark:attention": PART("산란·폐사로 고르고, 부검·접종 사유는 앱 기록이 있어야 나옵니다."),
  "benchmark:issues": PART("엑셀을 늦게 올리면 '입력 밀림'으로 보입니다."), "benchmark:ranking": OK(),
};

export function coverOf(board: string, it: { type: string; section?: string; metric?: string }): Cover | null {
  if (it.type === "section") return SECTIONS[`${board}:${it.section}`] ?? null;
  if (it.type === "kpi" || it.type === "trend") {
    const k = it.metric ?? "";
    if (NO_METRIC[k]) return NO(NO_METRIC[k]);
    if (PART_METRIC[k]) return PART(PART_METRIC[k]);
    return OK();
  }
  if (it.type === "weekly" || it.type === "houses" || it.type === "treemap") return OK();
  if (it.type === "grades") return OK("왕·특·대·중·소·쌍·무대·파란 규격이 엑셀에 있습니다.");
  if (it.type === "texts") return NO("엑셀에 메모 칸이 없습니다.");
  if (it.type === "flow") return PART("계사→규격 흐름은 엑셀로 나오고, 출하 흐름은 출하 기록을 입력해야 나옵니다.");
  return null;
}

export const COVER_LABEL: Record<Cover["level"], string> = { ok: "엑셀로 가능", part: "일부 가능", no: "추가 입력 필요" };
