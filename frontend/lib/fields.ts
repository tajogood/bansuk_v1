/**
 * 입력 항목 정의. 농장 설정(InputConfig)에 따라 화면에 나올 항목과 순서를 만든다.
 * 필수 항목(폐사, 규격별 산란, 사료)이 먼저, 선택 항목이 뒤에 온다.
 * 어떤 칸을 물을지는 농장 설정이 정하고, 설정은 그 농장이 올린 일보 칸에 맞춰 둔다 (input_fit).
 */
import { tr } from "./i18n";
import type { DailyRecord, InputConfig } from "./types";

export type Field = {
  key: string; // API 필드명
  label: string;
  unit: string;
  decimal: boolean;
  scale: number; // 화면 값 × scale = 저장 값 (판 → 개)
  optional: boolean;
  isEgg: boolean;
  signed?: boolean; // 영하가 있는 칸 (온도): 입력 칸에 ± 버튼
};

export function buildFields(cfg: InputConfig, houseKind: string = "laying"): Field[] {
  const tray = cfg.egg_unit === "tray";
  const rearing = houseKind === "rearing";
  const opt = (key: string, label: string, unit: string, decimal = true, extra: Partial<Field> = {}): Field =>
    ({ key, label, unit, decimal, scale: 1, optional: true, isEgg: false, ...extra });
  // 1) 필수: 폐사 → 규격별 산란 → 사료 (일보 첫 줄 순서)
  const f: Field[] = [
    { key: "mortality", label: tr("폐사"), unit: tr("수"), decimal: false, scale: 1, optional: false, isEgg: false },
  ];
  // 육성사는 산란 전이라 규격 칸이 없다
  for (const g of rearing ? [] : cfg.grades) {
    f.push({
      key: `egg_${g.code}`,
      label: g.label,
      unit: tray ? tr("판") : tr("개"),
      decimal: false,
      scale: tray ? cfg.eggs_per_tray : 1,
      optional: false,
      isEgg: true,
    });
  }
  if (cfg.show_feed)
    f.push({ key: "feed_kg", label: tr("사료 소비"), unit: "kg", decimal: true, scale: 1, optional: false, isEgg: false });

  // 2) 선택: 수수(도태·수탉) → 계란(방란·난중) → 사료 입고·급수·점등 → 계사 환경 → 바깥 온도
  if (cfg.show_cull) f.push(opt("cull", tr("도태"), tr("수"), false));
  if (cfg.show_male) {
    f.push(opt("male_mortality", tr("수탉 폐사"), tr("수"), false));
    f.push(opt("male_count", tr("수탉 수"), tr("수"), false));
  }
  if (cfg.show_floor && !rearing) f.push(opt("egg_floor", tr("방란(바닥란)"), tray ? tr("판") : tr("개"), false, { scale: tray ? cfg.eggs_per_tray : 1 }));
  if (cfg.show_egg_weight && !rearing) f.push(opt("egg_weight", tr("난중"), "g"));
  if (rearing) {
    f.push(opt("body_weight", tr("체중"), "g"));
    f.push(opt("uniformity", tr("균일도"), "%"));
  }
  if (cfg.show_feed_in) f.push(opt("feed_in_kg", tr("사료 입고"), "kg"));
  if (cfg.show_water) f.push(opt("water_l", tr("급수"), "L"));
  if (cfg.show_light !== false) f.push(opt("light_hours", tr("점등 시간"), tr("시간")));
  if (cfg.show_temp) {
    f.push(opt("temp_min", tr("최저 온도"), "℃", true, { signed: true }));
    f.push(opt("temp_max", tr("최고 온도"), "℃", true, { signed: true }));
  }
  if (cfg.show_humidity) f.push(opt("humidity", tr("습도"), "%"));
  if (cfg.show_out_temp) {
    f.push(opt("out_temp_min", tr("바깥 최저 온도"), "℃", true, { signed: true }));
    f.push(opt("out_temp_max", tr("바깥 최고 온도"), "℃", true, { signed: true }));
  }
  return f;
}

/** 저장된 기록 값을 화면 문자열로 (판 단위면 나눔). */
export function display(field: Field, rec: DailyRecord | null): string {
  if (!rec) return "";
  const v = rec[field.key];
  if (v === null || v === undefined || v === "") return "";
  const n = Number(v) / field.scale;
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
}

/** 화면 문자열을 저장 값으로. 빈칸은 null. */
export function toApi(field: Field, s: string): number | null {
  if (s === "" || s === ".") return null;
  const n = Number(s);
  if (Number.isNaN(n)) return null;
  const v = n * field.scale;
  return field.decimal ? Math.round(v * 10) / 10 : Math.round(v);
}
