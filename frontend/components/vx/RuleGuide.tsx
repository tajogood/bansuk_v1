"use client";

/**
 * 점검 규칙 만들기 도움말: 템플릿마다 하는 일·맞는 예·걸리는 예·예시 값, 그리고 지금 입력한 값을 문장으로.
 * 예시는 매뉴얼·기본 규칙에서 가져온 실제 상황이다 (값은 수의사가 고칠 출발값).
 */
import { k, tr, useT } from "@/lib/i18n";
import { DISEASES, label } from "@/lib/cases";
import type { MatchSpec } from "@/lib/types";
type Example = { title: string; level: "error" | "warn" | "info"; reason: string; params: Record<string, unknown> };
type Guide = { what: string; ok: string[]; ng: string[]; example: Example };

const KIND: Record<string, string> = { any: k("모든 종류"), live_any: k("생독·벡터"), live: k("생독"), inactivated: k("사독"), other: k("약품"), vector: k("벡터") };
const LEVEL: Record<string, string> = { error: k("위험"), warn: k("확인 필요"), info: k("참고") };

export const GUIDES: Record<string, Guide> = {
  age_window: {
    what: k("고른 접종이 정한 일령 범위 안에만 있어야 합니다. 범위 밖에 있으면 알립니다."),
    ok: [k("84일령 AE 생독")],
    ng: [k("56일령 AE 생독 → 70일령보다 이릅니다")],
    example: { title: k("AE는 10주령 이후"), level: "error", reason: k("AE 모체이행항체는 10주령 이후 사라지므로 그 전 접종은 위험합니다."),
      params: { match: { diseases: ["ae"], kind: "any" }, min_age: 70 } },
  },
  forbidden_window: {
    what: k("고른 접종이 이 일령 구간에 들어오면 안 됩니다. 산란 직전처럼 피해야 하는 시기에 씁니다."),
    ok: [k("105일령 혼합사독")],
    ng: [k("120일령 혼합사독 → 113~126일령 금지 구간")],
    example: { title: k("산란 직전 사독 금지"), level: "warn", reason: k("마지막 오일백신은 산란 개시 2~4주 전까지 끝내야 스트레스·산란 지연이 없습니다."),
      params: { match: { kind: "inactivated" }, min_age: 113, max_age: 126 } },
  },
  required: {
    what: k("이 기간 안에 고른 접종이 정한 횟수 이상 꼭 있어야 합니다. 빠졌을 때 알립니다."),
    ok: [k("105일령 ND+IB+EDS 사독")],
    ng: [k("84~126일령 사이에 EDS가 하나도 없음")],
    example: { title: k("산란 전 EDS"), level: "warn", reason: k("EDS는 산란 전 12~18주령 혼합사독으로 접종합니다. 생략하면 유행 시 피해가 큽니다."),
      params: { match: { diseases: ["eds"], kind: "any" }, min_age: 84, max_age: 126, min_count: 1 } },
  },
  min_gap: {
    what: k("A 접종과 B 접종 사이를 정한 일수 이상 띄워야 합니다. 같은 날 함께 놓는 것은 괜찮습니다. B를 비우면 A끼리(예: IBD 생독 1차와 2차) 비교합니다."),
    ok: [k("21일령 IBD 생독 → 28일령 IBD 생독 (7일)")],
    ng: [k("21일령 IBD 생독 → 25일령 IBD 생독 (4일, 7일보다 짧음)")],
    example: { title: k("IBD 생독은 7일 이상 띄우기"), level: "warn", reason: k("간격이 너무 짧으면 앞 접종의 항체가 뒤 접종을 막아 효과가 떨어집니다."),
      params: { a: { diseases: ["ibd"], kind: "live" }, min_days: 7 } },
  },
  before_first: {
    what: k("먼저 할 접종(A)은 모두, 나중에 할 접종(B)의 첫 번째보다 앞 일령에 있어야 합니다. 순서가 뒤집히면 알립니다. 프로그램에 B가 없으면 검사하지 않습니다."),
    ok: [k("28일령 APV 생독 (A) → 50일령 첫 사독 (B)")],
    ng: [k("50일령 첫 사독 (B) → 60일령 APV 생독 (A): A가 B보다 늦음")],
    example: { title: k("APV 생독은 오일백신 전"), level: "warn", reason: k("APV 생독은 오일(사독)백신 전에 접종해야 사독이 부스팅 효과를 냅니다."),
      params: { a: { diseases: ["apv"], kind: "live" }, b: { kind: "inactivated" } } },
  },
  priming: {
    what: k("사독을 놓기 전에, 같은 질병 생독이 정한 일수 이상 먼저 있어야 합니다 (생독으로 기초면역 → 사독으로 부스팅)."),
    ok: [k("14일령 ND 생독 → 50일령 ND 사독 (36일 앞)")],
    ng: [k("첫 ND 생독이 40일령인데 50일령 ND 사독 (10일 앞, 21일보다 짧음)")],
    example: { title: k("ND 사독 전 생독 기초접종"), level: "warn", reason: k("생독으로 기초면역을 만든 뒤 사독을 놓아야 부스팅됩니다."),
      params: { diseases: ["nd"], min_days: 21, target_min_age: 10 } },
  },
  route: {
    what: k("고른 접종의 경로를 허용한 것만 쓰게 하거나, 금지한 경로를 막습니다."),
    ok: [k("32일령 IB 생독 분무")],
    ng: [k("32일령 IB 생독 음수 → 금지 경로")],
    example: { title: k("IB 생독은 음수 금지"), level: "info", reason: k("IB 생독은 분무로 놓아야 상부 호흡기 면역이 잘 생깁니다."),
      params: { match: { diseases: ["ib"], kind: "live" }, forbidden: ["drinking"] } },
  },
  drug_window: {
    what: k("백신 접종 앞뒤 정한 기간에 약품 투여가 겹치면 안 됩니다. 약품은 시작 일령부터 투약 기간만큼으로 봅니다."),
    ok: [k("35일령 MG 생균, 티아물린은 5~9일령")],
    ng: [k("35일령 MG 생균, 티아물린 40일령부터 5일 → 접종 뒤 21일 안")],
    example: { title: k("MG 생균 앞뒤 항마이코플라즈마제 금지"), level: "error", reason: k("항마이코플라즈마제는 생균을 죽입니다. 접종 7일 전부터 3주 뒤까지 피합니다."),
      params: { vaccine: { diseases: ["mg_ms"], kind: "live_any" }, drug: { kind: "other", keywords: ["티아물린", "타이로신", "tiamulin", "tylosin"] }, before_days: 7, after_days: 21, course_days: 5 } },
  },
  nth_dose: {
    what: k("고른 접종의 N번째는 정한 일령까지 해야 합니다. 늦어지면 알립니다."),
    ok: [k("가금티푸스 2차 112일령")],
    ng: [k("가금티푸스 2차 126일령 → 120일령보다 늦음")],
    example: { title: k("가금티푸스 2차는 산란 전"), level: "warn", reason: k("가금티푸스 2차는 산란 개시 전에 접종합니다."),
      params: { match: { diseases: ["fowl_typhoid"], kind: "any" }, n: 2, max_age: 120 } },
  },
  max_interval: {
    what: k("고른 접종들 사이 간격이 정한 일수를 넘으면 안 됩니다. 면역이 비는 기간을 찾습니다."),
    ok: [k("ND 35일령 → 70일령 → 105일령 (35일씩)")],
    ng: [k("ND 35일령 → 112일령 (77일, 70일 넘음)")],
    example: { title: k("ND 접종 간격 70일 이하"), level: "info", reason: k("ND 항체가 떨어지기 전에 다음 접종을 합니다."),
      params: { match: { diseases: ["nd"], kind: "any" }, max_days: 70 } },
  },
};

export function matchSentence(m: MatchSpec | undefined): string {
  if (!m) return tr("모든 접종");
  const p: string[] = [];
  if (m.diseases?.length) p.push(m.diseases.map((d) => label(DISEASES, d)).join("·"));
  if (m.kind && m.kind !== "any") p.push(tr(KIND[m.kind] ?? m.kind));
  if (m.keywords?.length) p.push(tr("이름에 '{w}' 포함", { w: m.keywords.join("/") }));
  let s = p.join(" ") || tr("모든 접종");
  if (m.min_age != null || m.max_age != null) s += " " + tr("({a}~{b}일령만)", { a: m.min_age ?? "", b: m.max_age ?? "" });
  return s;
}

/** 지금 입력한 값을 한 문장으로 */
export function ruleSentence(template: string, params: Record<string, unknown>, level: string): string {
  const p = params as Record<string, never>;
  const q = (m: unknown) => `‘${matchSentence(m as MatchSpec | undefined)}’`;
  const n = (x: unknown, dflt: string) => (x == null || x === "" ? dflt : String(x));
  const lv = tr(LEVEL[level] ?? level);
  let body = "";
  switch (template) {
    case "age_window":
      body = p.min_age != null && p.max_age != null
        ? tr("{m} 접종은 {a}~{b}일령 사이에만 있어야 합니다.", { m: q(p.match), a: p.min_age, b: p.max_age })
        : p.min_age != null
          ? tr("{m} 접종은 {a}일령 이후에만 있어야 합니다.", { m: q(p.match), a: p.min_age })
          : tr("{m} 접종은 {b}일령까지만 있어야 합니다.", { m: q(p.match), b: n(p.max_age, "?") });
      break;
    case "forbidden_window":
      body = tr("{m} 접종이 {a}~{b}일령에 있으면 안 됩니다.", { m: q(p.match), a: n(p.min_age, "?"), b: n(p.max_age, "?") });
      break;
    case "required":
      body = tr("{a}~{b}일령 사이에 {m} 접종이 {c}번 이상 있어야 합니다.", { m: q(p.match), a: n(p.min_age, tr("처음")), b: n(p.max_age, tr("끝")), c: n(p.min_count, "1") })
        + (p.only_if_present ? " " + tr("(프로그램에 이 접종이 하나라도 있을 때만 검사)") : "");
      break;
    case "min_gap":
      body = p.b
        ? tr("{a} 접종과 {b} 접종은 {d}일 이상 띄워야 합니다 (같은 날은 괜찮음).", { a: q(p.a), b: q(p.b), d: n(p.min_days, "?") })
        : tr("{a} 접종끼리는 {d}일 이상 띄워야 합니다 (같은 날은 괜찮음).", { a: q(p.a), d: n(p.min_days, "?") });
      break;
    case "before_first":
      body = tr("{a} 접종은 모두 첫 {b} 접종보다 먼저 해야 합니다.", { a: q(p.a), b: q(p.b) });
      break;
    case "priming":
      body = tr("{d} 사독({t}일령 이후)을 놓기 {n}일 전까지 같은 질병 생독이 먼저 있어야 합니다.", {
        d: ((p.diseases as string[]) ?? []).map((x) => label(DISEASES, x)).join("·") || "?", n: n(p.min_days, "?"), t: n(p.target_min_age, "0") });
      break;
    case "route": {
      const a = (p.allowed as string[]) ?? [], f = (p.forbidden as string[]) ?? [];
      body = [a.length ? tr("{m} 접종은 {r} 경로로만 놓습니다.", { m: q(p.match), r: a.map((x) => tr(ROUTE[x] ?? x)).join("·") }) : "",
        f.length ? tr("{m} 접종을 {r} 경로로 놓으면 안 됩니다.", { m: q(p.match), r: f.map((x) => tr(ROUTE[x] ?? x)).join("·") }) : ""].filter(Boolean).join(" ")
        || tr("허용 경로나 금지 경로를 골라 주세요.");
      break;
    }
    case "drug_window":
      body = tr("{v} 접종 {b}일 전부터 {a}일 뒤까지 {d} 투여({c}일간)가 겹치면 안 됩니다.", {
        v: q(p.vaccine), d: q(p.drug), b: n(p.before_days, "?"), a: n(p.after_days, "?"), c: n(p.course_days, "1") });
      break;
    case "nth_dose":
      body = tr("{m} 접종의 {n}차는 {d}일령까지 해야 합니다.", { m: q(p.match), n: n(p.n, "?"), d: n(p.max_age, "?") });
      break;
    case "max_interval":
      body = tr("{m} 접종 사이 간격은 {d}일을 넘으면 안 됩니다.", { m: q(p.match), d: n(p.max_days, "?") });
      break;
    default:
      return "";
  }
  return body + " " + tr("어기면 ‘{l}’로 알립니다.", { l: lv });
}

const ROUTE: Record<string, string> = { spray: k("분무"), drinking: k("음수"), eye_drop: k("점안"), nasal: k("점비"), injection_im: k("근육 주사"),
  injection_sc: k("피하 주사"), wing_web: k("익막 천자"), in_ovo: k("난내 접종"), other: k("기타") };

export function TemplateGuide({ template, onExample }: { template: string; onExample?: (e: Example) => void }) {
  const t = useT();
  const g = GUIDES[template];
  if (!g) return null;
  return (
    <div className="er-guide">
      <p className="er-guide-what">{t(g.what)}</p>
      <div className="er-guide-ex">
        <div className="is-ok"><b>{t("맞음")}</b>{g.ok.map((x) => <span key={x}>{t(x)}</span>)}</div>
        <div className="is-ng"><b>{t("걸림")}</b>{g.ng.map((x) => <span key={x}>{t(x)}</span>)}</div>
      </div>
      {onExample && (
        <button type="button" className="er-ghost er-small" onClick={() => onExample({ ...g.example, title: t(g.example.title), reason: t(g.example.reason) })}>
          {t("예시로 채우기: {title}", { title: t(g.example.title) })}
        </button>
      )}
    </div>
  );
}

export function RuleSentence({ template, params, level }: { template: string; params: Record<string, unknown>; level: string }) {
  const t = useT();
  const s = ruleSentence(template, params, level);
  if (!s) return null;
  return (
    <p className="er-sentence" aria-live="polite">
      <b>{t("읽는 법")}</b> {s}
    </p>
  );
}
