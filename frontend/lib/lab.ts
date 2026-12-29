/** 질병 검사 결과: 항원·검사 종류·결과 이름 (백엔드 app/lab_catalog.py와 같게 유지) */
import { k, tr } from "./i18n";
import type { Opt } from "./cases";
import type { ElisaSpec, LabForm, LabKind, LabResultValue, LabSampleRow } from "./types";

export const MAX_GROUP = 18;

export const ANTIGENS: Opt[] = [
  { code: "nd_hi", label: k("ND (HI)") },
  { code: "lpai_hi", label: k("LPAI H9 (HI)") },
  { code: "eds_hi", label: k("EDS (HI)") },
  { code: "sg_agg", label: k("SG 가금티푸스 (응집)") },
  { code: "ib_elisa", label: k("IB (ELISA)") },
  { code: "mg_elisa", label: k("MG (ELISA)") },
  { code: "ms_elisa", label: k("MS (ELISA)") },
  { code: "apv_elisa", label: k("APV (ELISA)") },
  { code: "ciav_elisa", label: k("CIAV (ELISA)") },
  { code: "ibd_elisa", label: k("IBD (ELISA)") },
  { code: "ae_elisa", label: k("AE (ELISA)") },
  { code: "reo_elisa", label: k("Reo (ELISA)") },
  { code: "fadv_elisa", label: k("FAdV (ELISA)") },
  { code: "nd_elisa", label: k("ND (ELISA)") },
  { code: "ai_elisa", label: k("AI (ELISA)") },
  { code: "ilt_elisa", label: k("ILT (ELISA)") },
  { code: "alv_elisa", label: k("ALV (ELISA)") },
  { code: "rev_elisa", label: k("REV (ELISA)") },
  { code: "se_elisa", label: k("SE (ELISA)") },
];

export const LAB_KINDS: { code: LabKind; label: string }[] = [
  { code: "pcr", label: k("PCR") },
  { code: "serology", label: k("혈청 항체가") },
  { code: "culture", label: k("세균 검사") },
  { code: "other", label: k("기타 검사") },
];

export const RESULTS: { code: LabResultValue; label: string }[] = [
  { code: "negative", label: k("음성") },
  { code: "positive", label: k("양성") },
  { code: "suspect", label: k("의심") },
  { code: "na", label: k("판정 없음") },
];

export function antigenName(code: string): string {
  const a = ANTIGENS.find((x) => x.code === code);
  return a ? tr(a.label) : code;
}

export function kindName(code: string): string {
  const a = LAB_KINDS.find((x) => x.code === code);
  return a ? tr(a.label) : code;
}

export function resultName(code: string): string {
  const a = RESULTS.find((x) => x.code === code);
  return a ? tr(a.label) : code;
}

/** 역가군 분포의 평균 (백엔드와 같은 계산, 소수 1자리) */
export function meanOf(counts: number[]): number | null {
  const n = counts.reduce((a, b) => a + (b || 0), 0);
  if (!n) return null;
  return Math.round((counts.reduce((a, c, i) => a + i * (c || 0), 0) / n) * 10) / 10;
}

/** 줄마다 다른 색 (차트용, 색만으로 구분하지 않도록 범례에 이름을 같이 쓴다) */
export const LINE_COLORS = ["#2f6b4f", "#b5651d", "#3b5ba5", "#8a3b8f", "#a33a3a", "#5b7a1e", "#00798c", "#6b5b3e"];

// ---------- 성적서 양식 (ELISA · 겔 PCR · 실시간 PCR) ----------

export const FORMS: { code: LabForm; label: string; hint: string }[] = [
  { code: "gel", label: k("PCR (겔 사진)"), hint: k("시료별 양성·음성, 전기영동 사진") },
  { code: "qpcr", label: k("실시간 PCR (Ct)"), hint: k("시료별 Ct값, 증폭 곡선") },
  { code: "elisa", label: k("ELISA 항체가"), hint: k("시료별 O.D.·S/P·Titer → 역가군·판정") },
  { code: "sero_table", label: k("혈청 분포표 (HI 등)"), hint: k("항원별 역가군 마리 수") },
  { code: "culture", label: k("세균 검사"), hint: k("배양·동정, 시료별 분리 여부") },
  { code: "other", label: k("기타 검사"), hint: k("그 밖의 시료별 결과") },
];

export const IMAGE_KINDS: { code: string; label: string }[] = [
  { code: "gel", label: k("겔 사진") },
  { code: "amp", label: k("증폭 곡선") },
  { code: "chart", label: k("그래프") },
  { code: "photo", label: k("사진") },
  { code: "other", label: k("기타") },
];

export function formName(f: LabForm | null | undefined): string {
  return tr(FORMS.find((x) => x.code === f)?.label ?? k("기타 검사"));
}

/** 반석 MS ELISA 성적서의 역가 범위표 (새 ELISA 입력의 기본값) */
export const DEFAULT_RANGES: [number, number, number | null][] = [
  [0, 1, 1076], [1, 1077, 1499], [2, 1500, 1999], [3, 2000, 2999], [4, 3000, 3999], [5, 4000, 4999], [6, 5000, 5999],
  [7, 6000, 7999], [8, 8000, 9999], [9, 10000, 11999], [10, 12000, 13999], [11, 14000, 15999], [12, 16000, 17999],
  [13, 18000, 19999], [14, 20000, 21999], [15, 22000, 23999], [16, 24000, 27999], [17, 28000, 31999], [18, 32000, null],
];
export const DEFAULT_ELISA: ElisaSpec = { cutoff_sp: 0.5, cutoff_titer: 1076, op: ">", ranges: DEFAULT_RANGES.map((r) => [...r]) };

/** Titer → 역가군 G (범위표 기준) */
export function groupOf(titer: number | null | undefined, ranges: (number | null)[][]): number | null {
  if (titer == null || !ranges?.length) return null;
  for (const [g, lo, hi] of ranges) {
    if (g == null || lo == null) continue;
    if (titer >= lo && (hi == null || titer <= hi)) return g;
  }
  return null;
}

/** S/P → 판정 (기준 S/P > 0.5 또는 ≥ 0.5) */
export function judge(sp: number | null | undefined, e: ElisaSpec | null | undefined): "positive" | "negative" | "na" {
  if (sp == null || !e || e.cutoff_sp == null) return "na";
  return (e.op === ">=" ? sp >= e.cutoff_sp : sp > e.cutoff_sp) ? "positive" : "negative";
}

/** ELISA 시료값 → 역가군 분포 (0~18 마리 수) */
export function countsOf(rows: LabSampleRow[]): number[] {
  const c = Array(MAX_GROUP + 1).fill(0);
  rows.forEach((r) => {
    if (r.titer_group != null && r.titer_group >= 0 && r.titer_group <= MAX_GROUP) c[r.titer_group] += 1;
  });
  return c;
}

/** ELISA 요약: 평균 역가군, 평균 Titer, 변이계수(CV%), 양성 수 */
export function elisaStats(rows: LabSampleRow[]) {
  const ts = rows.map((r) => r.titer).filter((x): x is number => x != null);
  const mean = ts.length ? ts.reduce((a, b) => a + b, 0) / ts.length : null;
  const sd = ts.length > 1 && mean ? Math.sqrt(ts.reduce((a, b) => a + (b - mean) ** 2, 0) / (ts.length - 1)) : null;
  const pos = rows.filter((r) => r.result === "positive").length;
  return { n: rows.length, meanTiter: mean, cv: sd && mean ? (sd / mean) * 100 : null, positive: pos, meanG: meanOf(countsOf(rows)) };
}

/** 소견 자동 문구: '의뢰하신 가검물에서 APV가 음성으로 확인되었습니다.' */
export function opinionFor(target: string | null | undefined, rows: LabSampleRow[]): string {
  const name = (target || tr("병원체")).replace(/\s*\(.*?\)\s*$/, "").trim();
  const real = rows.filter((r) => !r.control && r.sample.trim());
  const pos = real.some((r) => r.result === "positive");
  const last = name.charCodeAt(name.length - 1);
  const josa = last >= 0xac00 && last <= 0xd7a3 ? ((last - 0xac00) % 28 ? "이" : "가") : "이(가)";
  return tr("의뢰하신 가검물에서 {t}{j} {r}으로 확인되었습니다.", { t: name, j: josa, r: pos ? tr("양성") : tr("음성") });
}

// ---------- 성적서 제목: 비워 두면 자동 ----------
/** 이름만 있는 제목 (가져오기가 붙이던 '혈청검사' 등) — 자동 제목으로 바꿔 보여 준다 */
const GENERIC_TITLES = new Set(["혈청검사", "혈청 검사", "검사", "검사결과", "검사 결과"]);
export function isGenericTitle(t: string | null | undefined): boolean {
  return !t || !t.trim() || GENERIC_TITLES.has(t.replace(/\s+/g, " ").trim());
}

/** 자동 제목: '에스원농장 2동 180일령 혈청검사', 'OO농장 1동 APV PCR' */
export function autoTitle(x: { farm?: string | null; house?: string | null; age_days?: number | null; kind: string; target?: string | null; what?: string | null }): string {
  const what = x.what || (x.kind === "serology" ? tr(k("혈청검사")) : x.target || kindName(x.kind));
  const age = x.age_days != null ? tr(k("{d}일령"), { d: x.age_days }) : "";
  return [x.farm, x.house, age, what].map((v) => (v ?? "").toString().trim()).filter(Boolean).join(" ");
}
