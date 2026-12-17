"use client";

/* 편집할 수 있는 대시보드 틀.

   - 오른쪽 위 작은 '편집' 버튼 → 카드를 끌어 옮기고, 오른쪽 아래 모서리로 크기를 바꾸고, ×로 뺀다.
   - '항목 추가'에는 이 농장 생산일보에 실제로 값이 있는 항목만 나온다 (공통 항목 / 이 농장 일보에만 있는 항목).
     일보에 없는 항목은 회색으로 따로 보여 주고 넣을 수 없다 — 빈 카드가 생기지 않도록.
   - 화면 구성 요소(오늘 확인할 것, 계사별 상태 같은 기존 덩어리)도 같은 방식으로 옮기고 빼고 다시 넣는다.
   - 저장: 농장(또는 그룹·전체) 기본 배치, 또는 내 화면에만. 내 배치가 있으면 그것이 먼저 보인다.
   - 좁은 화면(휴대폰)에서는 같은 순서로 위에서 아래로 한 줄씩. 편집은 PC에서.
*/
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactGridLayout, { useContainerWidth } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import { boardApi, type MetricCatalog, type CatalogMetric, type DashItem, type DashLayout, type DashLayouts, type SeriesData } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { GradesWidget, HousesWidget, KpiWidget, TextsWidget, TrendWidget, WeeklyWidget } from "./widgets";
import FlowWidget from "./FlowWidget";
import HouseTreemap from "./HouseTreemap";
import { DEMO } from "@/lib/demo";
import { COVER_LABEL, coverOf } from "@/lib/demoCoverage";
import "./board.css";

/** 데모 전용: 이 카드를 실제 농장 사양관리 엑셀만으로 볼 수 있는지 */
function DemoCover({ board, it }: { board: string; it: DashItem }) {
  const c = coverOf(board, it);
  if (!c) return null;
  return (
    <span className={`dw-cover is-${c.level}`} title={c.note} tabIndex={0} aria-label={`${COVER_LABEL[c.level]}: ${c.note}`}>
      {COVER_LABEL[c.level]}
      <span className="dw-cover-tip" role="tooltip">{c.note}</span>
    </span>
  );
}

export type Section = { title: string; render: () => ReactNode; w?: number; h?: number; minW?: number };
export type BuiltIn = (cat: MetricCatalog | null) => DashItem[];

const COLS = 12;
const AUTO_TYPES = new Set(["section", "houses", "grades", "texts", "weekly"]);
/** 7일 평균 비교에 넣는 항목: 공통 항목 중 숫자(마지막 값으로 보는 수수는 뺌) */
const weeklyMetrics = (c: MetricCatalog | null) => (c?.metrics ?? []).filter((m) => m.core && m.available && m.kind === "num" && m.kpi !== "last" && m.kpi !== "none");
const ROW = 24;
const GAP = 14;
const toPx = (h: number) => h * ROW + (h - 1) * GAP;
const toRows = (px: number) => Math.max(2, Math.ceil((px + GAP) / (ROW + GAP)));
export const HOUSE_TABLE_DEFAULT = ["birds", "lay_rate", "mortality", "feed_per_bird_g", "fcr", "egg_weight", "water_feed_ratio"];

/** 공통 항목(core)을 숫자 카드로 한 줄에 4개씩 놓는 기본 배치 조각 */
export function coreKpis(cat: MetricCatalog | null, y0: number): DashItem[] {
  if (!cat) return [];
  return cat.metrics.filter((m) => m.core && m.available && m.kind === "num")
    .map((m, k) => ({ i: `kpi-${m.key}`, type: "kpi" as const, metric: m.key, x: (k % 4) * 3, y: y0 + Math.floor(k / 4) * 4, w: 3, h: 4 }));
}

/** 세로 배치용: 이어진 숫자 카드끼리 묶는다. */
function chunks(items: DashItem[]): DashItem[][] {
  const out: DashItem[][] = [];
  for (const it of items) {
    const last = out[out.length - 1];
    if (it.type === "kpi" && last && last[0].type === "kpi") last.push(it);
    else out.push([it]);
  }
  return out;
}

export default function Board({ board, scope, token, farmId, sections, builtin, scopeLabel, catalog }: {
  board: string;
  scope: string;
  token: string;
  farmId?: number;
  sections: Record<string, Section>;
  builtin: BuiltIn;
  scopeLabel?: string;
  /** 바깥에서 이미 받아 둔 항목 목록 (없으면 직접 받는다) */
  catalog?: MetricCatalog | null;
}) {
  const t = useT();
  const { width, containerRef, mounted } = useContainerWidth();
  const [server, setServer] = useState<DashLayouts | null>(null);
  const [cat, setCat] = useState<MetricCatalog | null>(farmId ? null : { as_of: null, metrics: [], groups: [] });
  const [items, setItems] = useState<DashItem[] | null>(null);
  const [saved, setSaved] = useState<string>("");
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState(false);
  const [series, setSeries] = useState<SeriesData | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const bodies = useRef<Record<string, HTMLDivElement | null>>({});

  // 배치와 항목 목록 불러오기
  useEffect(() => {
    setServer(null);
    setItems(null);
    boardApi.layout(token, board, scope).then(setServer, () => setServer({ default: null, mine: null, can_edit_default: false }));
  }, [token, board, scope]);
  useEffect(() => {
    if (catalog !== undefined) { if (catalog) setCat(catalog); return; }
    if (farmId) boardApi.catalog(token, farmId).then(setCat, () => setCat({ as_of: null, metrics: [], groups: [] }));
  }, [token, farmId, catalog]);

  const metricOf = useMemo(() => {
    const m = new Map<string, CatalogMetric>();
    cat?.metrics.forEach((x) => m.set(x.key, x));
    return m;
  }, [cat]);

  // 이 농장에서 그릴 수 있는 항목만 남긴다 (값이 없는 항목, 이 화면에 없는 구성 요소는 뺀다)
  const usable = useCallback((list: DashItem[]) => list.filter((it) => {
    if (it.type === "section") return !!(it.section && sections[it.section]);
    if (it.type === "kpi" || it.type === "trend") return !!(it.metric && metricOf.get(it.metric)?.available);
    return true;
  }), [sections, metricOf]);

  const source = server?.mine ? "mine" : server?.default ? "default" : "builtin";
  useEffect(() => {
    if (!server || !cat || items) return;
    const base: DashItem[] = server.mine?.items ?? server.default?.items ?? builtin(cat).map((it) => ({ ...it, opts: { ...it.opts, auto: AUTO_TYPES.has(it.type) } }));
    const list = usable(base);
    setItems(list);
    setSaved(JSON.stringify(strip(list)));
  }, [server, cat, items, builtin, usable]);

  // 항목 값: 위젯이 쓰는 항목을 한 번에
  const keys = useMemo(() => {
    if (!items || !cat) return [];
    const s = new Set<string>();
    for (const it of items) {
      if (it.metric) s.add(it.metric);
      if (it.type === "grades") cat.metrics.filter((m) => m.group === "계란 등급" && m.available).forEach((m) => s.add(m.key));
      if (it.type === "houses") ((it.opts?.metrics as string[]) ?? HOUSE_TABLE_DEFAULT).forEach((k) => s.add(k));
      if (it.type === "texts") cat.metrics.filter((m) => m.kind === "text" && m.available).forEach((m) => s.add(m.key));
      if (it.type === "weekly") weeklyMetrics(cat).forEach((m) => s.add(m.key));
    }
    return [...s].sort();
  }, [items, cat]);
  const keysStr = keys.join(",");
  useEffect(() => {
    if (!farmId || !keysStr) return;
    boardApi.series(token, farmId, keysStr.split(","), 90).then(setSeries, () => {});
  }, [token, farmId, keysStr]);

  // 처음 구성(저장 전)의 화면 구성 요소는 내용 높이에 맞춘다. 사용자가 크기를 바꾸거나 저장하면 그 크기로 고정
  const autoIds = (items ?? []).filter((it) => it.opts?.auto).map((it) => it.i).join(",");
  useEffect(() => {
    if (!autoIds) return;
    const ids = autoIds.split(",");
    const fit = () => setItems((cur) => {
      if (!cur) return cur;
      let changed = false;
      const next = cur.map((it) => {
        if (!it.opts?.auto) return it;
        const el = bodies.current[it.i]?.firstElementChild as HTMLElement | null;
        if (!el) return it;
        // 내용이 없는 구성 요소(예: 기록이 없어 아무것도 안 그리는 패널)는 한 줄로 접는다
        const h = el.offsetHeight ? toRows(el.offsetHeight) : 1;
        if (h === it.h) return it;
        changed = true;
        return { ...it, h };
      });
      return changed ? next : cur;
    });
    const ro = new ResizeObserver(() => fit());
    ids.forEach((id) => { const el = bodies.current[id]?.firstElementChild; if (el) ro.observe(el); });
    fit();
    return () => ro.disconnect();
  }, [autoIds, mounted, width]);

  const narrow = mounted && width < 760;
  const dirty = items ? JSON.stringify(strip(items)) !== saved : false;

  const remove = (i: string) => setItems((cur) => cur && cur.filter((it) => it.i !== i));
  const add = (it: Omit<DashItem, "x" | "y">) => {
    setItems((cur) => {
      if (!cur || cur.some((c) => c.i === it.i)) return cur;
      const bottom = cur.reduce((a, c) => Math.max(a, c.y + c.h), 0);
      return [...cur, { ...it, x: 0, y: bottom }];
    });
    setMsg(t("맨 아래에 넣었습니다. 끌어서 옮기세요"));
    window.setTimeout(() => setMsg(null), 2500);
  };
  const cancel = () => {
    setItems(usable(server?.mine?.items ?? server?.default?.items ?? builtin(cat)));
    setEditing(false);
    setAdding(false);
  };
  const save = async (target: "default" | "mine") => {
    if (!items) return;
    try {
      const r = await boardApi.save(token, board, scope, target, { v: 1, items: strip(items) });
      setServer(r);
      setSaved(JSON.stringify(strip(items)));
      setEditing(false);
      setAdding(false);
      setAsking(false);
      setMsg(target === "default" ? t("기본 배치로 저장했습니다") : t("내 화면에 저장했습니다"));
      window.setTimeout(() => setMsg(null), 2500);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const resetMine = async () => {
    const r = await boardApi.reset(token, board, scope, "mine");
    setServer(r);
    const list = usable(r.default?.items ?? builtin(cat).map((it) => ({ ...it, opts: { ...it.opts, auto: AUTO_TYPES.has(it.type) } })));
    setItems(list);
    setSaved(JSON.stringify(strip(list)));
    setEditing(false);
  };

  if (!items) return <div className="dboard" ref={containerRef as React.RefObject<HTMLDivElement>}><div className="bh-skeleton" style={{ height: 420 }} /></div>;

  const render = (it: DashItem, hPx: number) => {
    if (it.type === "section") return sections[it.section!]?.render() ?? null;
    // 흐름·트리맵은 자기 데이터를 따로 받는다 (항목 값 묶음과 무관)
    if (it.type === "flow" && farmId) return <FlowWidget token={token} farmId={farmId} height={hPx} />;
    if (it.type === "treemap") return <HouseTreemap token={token} scope={farmId ? `farm:${farmId}` : scope} height={hPx} />;
    if (!series) return <div className="bh-skeleton" style={{ height: Math.max(60, hPx - 20) }} />;
    const m = it.metric ? metricOf.get(it.metric) : undefined;
    if (it.type === "kpi" && m) return <KpiWidget m={m} data={series} />;
    if (it.type === "trend" && m) return <TrendWidget m={m} data={series} height={hPx} />;
    if (it.type === "houses") {
      const ks = (it.opts?.metrics as string[]) ?? HOUSE_TABLE_DEFAULT;
      return <HousesWidget metrics={ks.map((k) => metricOf.get(k)).filter((x): x is CatalogMetric => !!x && x.available)} data={series} />;
    }
    if (it.type === "grades") return <GradesWidget grades={(cat?.metrics ?? []).filter((x) => x.group === "계란 등급" && x.available)} data={series} />;
    if (it.type === "texts") return <TextsWidget metrics={(cat?.metrics ?? []).filter((x) => x.kind === "text" && x.available)} data={series} />;
    if (it.type === "weekly") return <WeeklyWidget metrics={weeklyMetrics(cat)} data={series} />;
    return null;
  };
  const titleOf = (it: DashItem) => {
    if (it.type === "section") return sections[it.section!]?.title ?? "";
    const m = it.metric ? metricOf.get(it.metric) : undefined;
    if (it.type === "kpi") return t(m?.label ?? "");
    if (it.type === "trend") return t("{m} 추이", { m: t(m?.label ?? "") });
    return { houses: t("동별 현황"), grades: t("계란 규격·등급"), texts: t("사료 회사·종류"), weekly: t("7일 평균 비교"), flow: t("흐름 보기"), treemap: t("계사 한눈에") }[it.type] ?? "";
  };
  const ordered = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const scopeName = scopeLabel ?? (scope.startsWith("farm") ? t("이 농장") : scope.startsWith("group") ? t("이 그룹") : t("반석 전체"));

  return (
    <div className={`dboard${editing ? " is-editing" : ""}`} ref={containerRef as React.RefObject<HTMLDivElement>}>
      <div className="dboard-bar">
        {msg && <span className="dboard-msg" role="status">{msg}</span>}
        {!editing && source !== "builtin" && (
          <span className="dboard-src">{source === "mine" ? t("내 배치") : t("{s} 기본 배치", { s: scopeName })}</span>
        )}
        {!narrow && !editing && (
          <button type="button" className="dboard-edit" onClick={() => setEditing(true)} title={t("대시보드 편집")} aria-label={t("대시보드 편집")}>
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
            {t("편집")}
          </button>
        )}
        {editing && (
          <div className="dboard-tools">
            <button type="button" className="btn-ghost" onClick={() => setAdding(true)}>+ {t("항목 추가")}</button>
            <button type="button" className="btn-ghost" onClick={() => setItems(usable(builtin(cat).map((it) => ({ ...it, opts: { ...it.opts, auto: AUTO_TYPES.has(it.type) } }))))}>{t("처음 구성으로")}</button>
            {server?.mine && <button type="button" className="btn-ghost" onClick={resetMine}>{t("내 배치 지우기")}</button>}
            <button type="button" className="btn-ghost" onClick={cancel}>{t("취소")}</button>
            <button type="button" className="btn-primary" disabled={!dirty && source !== "builtin"}
              onClick={() => (server?.can_edit_default ? setAsking(true) : save("mine"))}>{t("저장")}</button>
          </div>
        )}
      </div>
      {editing && <p className="dboard-hint">{t("카드를 끌어서 옮기고, 오른쪽 아래 모서리를 당겨 크기를 바꿉니다. ×를 누르면 뺍니다.")}</p>}

      <div>
        {mounted && (narrow ? (
          <div className="dboard-stack">
            {chunks(ordered).map((g) =>
              g.length > 1 || g[0].type === "kpi" ? (
                // 이어진 숫자 카드는 휴대폰에서 두 칸씩
                <div key={g[0].i} className="dboard-kpis">
                  {g.map((it) => (
                    <div key={it.i} className={`dw dwt-${it.type} is-auto`}>
                      {DEMO && <DemoCover board={board} it={it} />}
                      <div className="dw-body is-free">{render(it, toPx(it.h))}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div key={g[0].i} className={`dw dwt-${g[0].type} is-auto`}>
                  {DEMO && <DemoCover board={board} it={g[0]} />}
                  <div className="dw-body is-free">{render(g[0], toPx(g[0].h))}</div>
                </div>
              ),
            )}
          </div>
        ) : (
          <ReactGridLayout
            width={width}
            layout={items.map((it) => ({ i: it.i, x: it.x, y: it.y, w: it.w, h: it.h, minW: it.type === "kpi" ? 2 : 3, minH: it.opts?.auto ? 1 : 2 }))}
            gridConfig={{ cols: COLS, rowHeight: ROW, margin: [GAP, GAP], containerPadding: [0, 0] }}
            dragConfig={{ enabled: editing, handle: ".dw-grab", enableUserSelectHack: false }}
            resizeConfig={{ enabled: editing, handles: ["se"] }}
            onLayoutChange={(l) => {
              setItems((cur) => {
                if (!cur) return cur;
                let changed = false;
                const next = cur.map((it) => {
                  const p = l.find((x) => x.i === it.i);
                  if (!p) return it;
                  // 내용 높이에 맞추는 칸은 높이를 격자 쪽 값으로 덮어쓰지 않는다 (창 크기 변화 때 예전 높이가 돌아오는 것 방지)
                  const h = it.opts?.auto ? it.h : p.h;
                  if (p.x === it.x && p.y === it.y && p.w === it.w && h === it.h) return it;
                  changed = true;
                  return { ...it, x: p.x, y: p.y, w: p.w, h };
                });
                return changed ? next : cur;
              });
            }}
            onResizeStop={(_l, _old, item) => {
              if (!item) return;
              // 손으로 크기를 바꾼 칸은 내용 높이 맞추기를 멈춘다
              setItems((cur) => cur && cur.map((it) => {
                if (it.i !== item.i || !it.opts?.auto) return it;
                const { auto: _a, ...rest } = it.opts;
                return { ...it, w: item.w, h: item.h, opts: Object.keys(rest).length ? rest : undefined };
              }));
            }}
          >
            {items.map((it) => (
              <div key={it.i} className={`dw dwt-${it.type}${it.opts?.auto ? " is-auto" : " is-fixed"}`}>
                {editing && (
                  <div className="dw-grab" title={t("끌어서 옮기기")}>
                    <span>{titleOf(it)}</span>
                    <button type="button" className="dw-x" onMouseDown={(e) => e.stopPropagation()} onClick={() => remove(it.i)} aria-label={t("{x} 빼기", { x: titleOf(it) })}>×</button>
                  </div>
                )}
                {DEMO && !editing && <DemoCover board={board} it={it} />}
                <div className="dw-body" ref={(el) => { bodies.current[it.i] = el; }}>
                  <div className="dw-inner">{render(it, toPx(it.h))}</div>
                </div>
              </div>
            ))}
          </ReactGridLayout>
        ))}
      </div>

      {adding && cat && (
        <AddPanel cat={cat} items={items} sections={sections} hasFarm={!!farmId} onAdd={add} onClose={() => setAdding(false)} />
      )}
      {asking && (
        <div className="dboard-modal" role="dialog" aria-modal="true" aria-label={t("저장 위치")}>
          <div className="dboard-dialog">
            <h3>{t("어디에 저장할까요?")}</h3>
            <button type="button" className="dboard-choice" onClick={() => save("default")}>
              <b>{t("{s} 기본 배치", { s: scopeName })}</b>
              <small>{t("이 대시보드를 보는 모든 사람에게 이 배치가 보입니다 (각자 바꾼 배치가 있는 사람은 그것이 먼저 보임)")}</small>
            </button>
            <button type="button" className="dboard-choice" onClick={() => save("mine")}>
              <b>{t("내 화면에만")}</b>
              <small>{t("다른 사람에게는 기본 배치가 그대로 보입니다")}</small>
            </button>
            <button type="button" className="btn-ghost" onClick={() => setAsking(false)}>{t("취소")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

function strip(list: DashItem[]): DashItem[] {
  return list.map((it) => {
    const out: DashItem = { i: it.i, type: it.type, x: it.x, y: it.y, w: it.w, h: it.h };
    if (it.metric) out.metric = it.metric;
    if (it.section) out.section = it.section;
    const o = { ...(it.opts ?? {}) };
    delete o.auto;
    if (Object.keys(o).length) out.opts = o;
    return out;
  });
}

function AddPanel({ cat, items, sections, hasFarm, onAdd, onClose }: {
  cat: MetricCatalog; items: DashItem[]; sections: Record<string, Section>; hasFarm: boolean;
  onAdd: (it: Omit<DashItem, "x" | "y">) => void; onClose: () => void;
}) {
  const t = useT();
  const on = new Set(items.map((i) => i.i));
  const avail = cat.metrics.filter((m) => m.available);
  const core = avail.filter((m) => m.core && m.kind === "num");
  const own = avail.filter((m) => !m.core);
  const missing = cat.metrics.filter((m) => !m.available);
  const grades = avail.filter((m) => m.group === "계란 등급");
  const texts = avail.filter((m) => m.kind === "text");
  const secKeys = Object.keys(sections).filter((k) => !on.has(`sec-${k}`));

  const row = (m: CatalogMetric) => (
    <li key={m.key}>
      <span className="ap-name">{t(m.label)}{m.unit && <small> {t(m.unit)}</small>}{m.help && <small className="ap-help"> · {t(m.help)}</small>}</span>
      {m.kind === "num" ? (
        <span className="ap-btns">
          <button type="button" disabled={on.has(`kpi-${m.key}`)} onClick={() => onAdd({ i: `kpi-${m.key}`, type: "kpi", metric: m.key, w: 3, h: 4 })}>
            {on.has(`kpi-${m.key}`) ? t("숫자 ✓") : t("숫자 카드")}
          </button>
          <button type="button" disabled={on.has(`trend-${m.key}`)} onClick={() => onAdd({ i: `trend-${m.key}`, type: "trend", metric: m.key, w: 6, h: 9 })}>
            {on.has(`trend-${m.key}`) ? t("추이 ✓") : t("추이 그래프")}
          </button>
        </span>
      ) : <span className="ap-btns muted-c">{t("‘사료 회사·종류’ 묶음으로")}</span>}
    </li>
  );
  const byGroup = (list: CatalogMetric[]) => cat.groups.map((g) => ({ g, ms: list.filter((m) => m.group === g) })).filter((x) => x.ms.length);

  return (
    <aside className="dboard-add" aria-label={t("항목 추가")}>
      <div className="ap-head">
        <h3>{t("항목 추가")}</h3>
        <button type="button" className="dw-x" onClick={onClose} aria-label={t("닫기")}>×</button>
      </div>
      {hasFarm && (
        <>
          <p className="ap-note">{t("이 농장 생산일보에 실제로 값이 있는 항목만 넣을 수 있습니다. 기준: 최근 180일 중 7일 넘게 기록이 있음")}{cat.as_of ? ` (${t("마지막 기록 {d}", { d: cat.as_of })})` : ""}</p>
          <section>
            <h4>{t("공통 항목")}</h4>
            <ul className="ap-list">{core.map(row)}</ul>
          </section>
          <section>
            <h4>{t("묶어 보기")}</h4>
            <ul className="ap-list">
              <li>
                <span className="ap-name">{t("흐름 보기 (생키)")}<small className="ap-help"> · {t("계란 동→규격, 수수 생존·폐사, 이상 원인→조치")}</small></span>
                <span className="ap-btns"><button type="button" disabled={on.has("flow")} onClick={() => onAdd({ i: "flow", type: "flow", w: 7, h: 14 })}>{on.has("flow") ? t("넣음 ✓") : t("넣기")}</button></span>
              </li>
              <li>
                <span className="ap-name">{t("계사 한눈에 (트리맵)")}<small className="ap-help"> · {t("칸 크기 = 수수, 색 = 상태·산란율·폐사율")}</small></span>
                <span className="ap-btns"><button type="button" disabled={on.has("treemap")} onClick={() => onAdd({ i: "treemap", type: "treemap", w: 5, h: 14 })}>{on.has("treemap") ? t("넣음 ✓") : t("넣기")}</button></span>
              </li>
              <li>
                <span className="ap-name">{t("7일 평균 비교")}<small className="ap-help"> · {t("이번 주·지난주·4주 전, 동별")}</small></span>
                <span className="ap-btns"><button type="button" disabled={on.has("weekly")} onClick={() => onAdd({ i: "weekly", type: "weekly", w: 12, h: 12, opts: { auto: true } })}>{on.has("weekly") ? t("넣음 ✓") : t("넣기")}</button></span>
              </li>
              <li>
                <span className="ap-name">{t("동별 현황 표")}</span>
                <span className="ap-btns"><button type="button" disabled={on.has("houses")} onClick={() => onAdd({ i: "houses", type: "houses", w: 12, h: 9, opts: { auto: true } })}>{on.has("houses") ? t("넣음 ✓") : t("넣기")}</button></span>
              </li>
              {grades.length > 0 && (
                <li>
                  <span className="ap-name">{t("계란 규격·등급 분포")}<small className="ap-help"> · {grades.map((g) => t(g.label)).join(", ")}</small></span>
                  <span className="ap-btns"><button type="button" disabled={on.has("grades")} onClick={() => onAdd({ i: "grades", type: "grades", w: 4, h: 10, opts: { auto: true } })}>{on.has("grades") ? t("넣음 ✓") : t("넣기")}</button></span>
                </li>
              )}
              {texts.length > 0 && (
                <li>
                  <span className="ap-name">{texts.map((m) => t(m.label)).join(" · ")}<small className="ap-help"> · {t("동별 지금 값")}</small></span>
                  <span className="ap-btns"><button type="button" disabled={on.has("texts")} onClick={() => onAdd({ i: "texts", type: "texts", w: 6, h: 8, opts: { auto: true } })}>{on.has("texts") ? t("넣음 ✓") : t("넣기")}</button></span>
                </li>
              )}
            </ul>
          </section>
          <section>
            <h4>{t("이 농장 일보 항목")} <small className="muted-c">{t("{n}개", { n: own.length })}</small></h4>
            {byGroup(own.filter((m) => m.kind === "num")).map(({ g, ms }) => (
              <div key={g} className="ap-group">
                <h5>{t(g)}</h5>
                <ul className="ap-list">{ms.map(row)}</ul>
              </div>
            ))}
          </section>
        </>
      )}
      {secKeys.length > 0 && (
        <section>
          <h4>{t("화면 구성 요소")}</h4>
          <ul className="ap-list">
            {secKeys.map((k) => (
              <li key={k}>
                <span className="ap-name">{sections[k].title}</span>
                <span className="ap-btns"><button type="button" onClick={() => onAdd({ i: `sec-${k}`, type: "section", section: k, w: sections[k].w ?? 12, h: sections[k].h ?? 10, opts: { auto: true } })}>{t("넣기")}</button></span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {hasFarm && missing.length > 0 && (
        <details className="ap-missing">
          <summary>{t("이 농장 일보에 없는 항목 {n}개", { n: missing.length })}</summary>
          <p className="ap-note">{t("다른 농장 일보에는 있지만 이 농장 기록에는 값이 없어 넣을 수 없습니다.")}</p>
          <p className="ap-miss">{missing.map((m) => t(m.label)).join(" · ")}</p>
        </details>
      )}
    </aside>
  );
}
