"use client";

/* 검사 접수함: 대표·운영팀장이 접수하고, 연구원이 결과를 넣고, 대표·운영팀장이 발행을 정한다.
   급한 순(지연 → 오늘 → 가까운 예정일 → 예정일 없음)으로 보여 준다. 예정일이 없을 때만 '검사 대기'. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { ageOf } from "@/lib/format";
import OrderDialog from "@/components/desk/OrderDialog";
import { labDeskApi, loadSession } from "@/lib/api";
import { useLang, useT } from "@/lib/i18n";
import { LAB_KINDS } from "@/lib/lab";
import { ORIGIN_SHORT, STATUS, dueText, md } from "@/lib/labdesk";
import type { LabFarmInfo, LabOrderCounts, LabOrderDetail, LabOrderRow, Session } from "@/lib/types";
import "../desk.css";
import NeedLogin from "@/components/NeedLogin";

type View = "open" | "ready" | "issued" | "all";

function DuePill({ o }: { o: LabOrderRow }) {
  const d = dueText(o.due, o.due_on);
  return (
    <span className={`dk-due is-${d.tone}`}>
      <b>{d.main}</b>
      {d.sub && <small>{d.sub}</small>}
    </span>
  );
}

function who(o: LabOrderRow) {
  return o.farm ?? o.client ?? "";
}

function kindName(k: string) {
  return LAB_KINDS.find((l) => l.code === k)?.label ?? k;
}

function FarmCard({ f, t }: { f: LabFarmInfo; t: ReturnType<typeof useT> }) {
  return (
    <div className="dk-farm">
      {f.note && <p className="dk-note"><b>{t("특이사항")}</b> {f.note}</p>}
      <table className="dk-houses">
        <thead><tr><th>{t("계사")}</th><th>{t("계군번호")}</th><th>{t("현재 일령")}</th><th>{t("품종·수수")}</th><th>{t("최근 접종")}</th></tr></thead>
        <tbody>
          {f.houses.map((h) => (
            <tr key={h.id} className={h.focus ? "is-focus" : ""}>
              <td>{h.name}</td>
<td className="fk-no">{h.flock?.code ?? ""}</td>
              <td>{h.flock ? ageOf(h.flock.age_days) : <span className="muted-c">{t("비어 있음")}</span>}</td>
              <td>{h.flock ? [h.flock.breed, h.flock.placed_count ? h.flock.placed_count.toLocaleString() : ""].filter(Boolean).join(" · ") : ""}</td>
              <td>{h.flock?.last_vaccination ? `${h.flock.last_vaccination.name} (${t("{d}일령", { d: h.flock.last_vaccination.age_days })})` : ""}</td>
            </tr>
          ))}
          {f.houses.length === 0 && <tr><td colSpan={5} className="muted-c">{t("등록된 계사가 없습니다")}</td></tr>}
        </tbody>
      </table>
      {f.last_sero && (
        <p className="muted-s">
          {t("지난 혈청 ({d})", { d: f.last_sero.sampled_on ?? "" })}: {f.last_sero.means.map((m) => `${t(m.label)} ${m.mean}`).join(" · ")}{" "}
          <a href={`/lab/?id=${f.last_sero.id}`}>{t("보기")}</a>
        </p>
      )}
    </div>
  );
}

function Detail({ token, id, onChanged, onEdit }: { token: string; id: number; onChanged: () => void; onEdit: (o: LabOrderDetail) => void }) {
  const t = useT();
  const lang = useLang();
  const [o, setO] = useState<LabOrderDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [due, setDue] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const load = useCallback(() => labDeskApi.order(token, id).then(setO).catch((e) => setErr(e.message)), [token, id]);
  useEffect(() => { setO(null); setDue(null); load(); }, [load, lang]);
  if (err) return <aside className="dk-detail panel"><p className="bh-err">{err}</p></aside>;
  if (!o) return <aside className="dk-detail panel"><div className="bh-skeleton" style={{ height: 320 }} /></aside>;
  const act = async (fn: () => Promise<LabOrderDetail>) => {
    setErr(null);
    try { setO(await fn()); onChanged(); } catch (e) { setErr((e as Error).message); }
  };
  const d = dueText(o.due, o.due_on);
  return (
    <aside className="dk-detail panel" aria-label={t("접수 내용")}>
      <header className="dk-detail-head">
        <div>
          <small className="muted-c">{[o.order_no, t(ORIGIN_SHORT[o.origin])].filter(Boolean).join(" · ")}</small>
          <h2>{who(o)}{o.house ? <span> {o.house}</span> : null}</h2>
          {o.project && <p className="muted-s">{t("과제")}: {o.project}</p>}
        </div>
        {o.can_order && (
          <div className="dk-detail-tools">
            <button type="button" className="btn-ghost" onClick={() => onEdit(o)}>{t("고치기")}</button>
            {o.tests.every((x) => x.status === "requested") && (
              <button type="button" className="btn-ghost is-danger" onClick={async () => {
                if (!window.confirm(t("이 접수를 지울까요? 아직 결과를 넣지 않은 접수만 지울 수 있습니다."))) return;
                try { await labDeskApi.removeOrder(token, o.id); onChanged(); window.history.replaceState(null, "", "/desk/"); window.location.reload(); } catch (e) { setErr((e as Error).message); }
              }}>{t("지우기")}</button>
            )}
          </div>
        )}
      </header>

      <div className={`dk-duebox is-${d.tone}`}>
        <div>
          <b>{d.main}</b>
          <span>{d.sub}{o.due_manual ? ` · ${t("직접 정한 날짜")}` : o.due_on ? ` · ${t("소요일로 계산")}` : ""}</span>
        </div>
        {o.stage !== "issued" && (due === null ? (
          <button type="button" className="link-btn" onClick={() => setDue(o.due_on ?? "")}>{t("예정일 바꾸기")}</button>
        ) : (
          <div className="dk-due-edit">
            <input type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label={t("완료 예정일")} />
            <input value={reason} placeholder={t("사유 (선택, 접수한 사람에게 알림)")} onChange={(e) => setReason(e.target.value)} />
            <button type="button" className="btn-primary" onClick={() => act(() => labDeskApi.setDue(token, o.id, due || null, reason)).then(() => { setDue(null); setReason(""); })}>{t("저장")}</button>
            {o.due_manual && <button type="button" className="link-btn" onClick={() => act(() => labDeskApi.setDue(token, o.id, null)).then(() => setDue(null))}>{t("소요일로 다시 계산")}</button>}
            <button type="button" className="link-btn" onClick={() => setDue(null)}>{t("취소")}</button>
          </div>
        ))}
      </div>

      <h3 className="dk-sub">{t("검사 {done}/{n} 끝남", { done: o.done, n: o.tests.length })}</h3>
      <ul className="dk-testlist">
        {o.tests.map((x) => (
          <li key={x.id}>
            <span className={`dk-kind k-${x.kind}`}>{t(kindName(x.kind))}</span>
            <span className="dk-tmain">
              <b>{x.target}</b>
              <small>{[x.report_no, x.due_on ? t("{d} 예정", { d: md(x.due_on) }) : ""].filter(Boolean).join(" · ")}</small>
            </span>
            <span className={`dk-st s-${x.status}`}>{t(STATUS[x.status])}</span>
            {x.status === "issued" || x.status === "ready" ? (
              <a className="btn-ghost" href={`/lab/?id=${x.id}&o=${o.id}`}>{x.status === "ready" ? t("검토·발행") : t("보기")}</a>
            ) : (
              <a className="btn-primary" href={`/lab/?edit=${x.id}&o=${o.id}`}>{x.status === "requested" ? t("결과 입력") : t("이어서 입력")}</a>
            )}
            {o.can_order && x.status === "requested" && o.tests.length > 1 && (
              <button type="button" className="dk-x" aria-label={t("이 검사 빼기")} onClick={() => {
                if (window.confirm(t("이 검사를 접수에서 뺄까요?"))) act(() => labDeskApi.removeTest(token, o.id, x.id));
              }}>×</button>
            )}
          </li>
        ))}
      </ul>

      <dl className="dk-facts">
        <dt>{t("접수")}</dt><dd>{[o.received_on, o.requested_by].filter(Boolean).join(" · ")}</dd>
        {o.farm_id && <><dt>{t("계군번호")}</dt><dd className="fk-no">{o.flock_code ?? t("없음 (계군 없는 시료)")}</dd></>}
        <dt>{t("채취일")}</dt><dd>{o.sampled_on ?? "—"}{o.age_days !== null ? ` · ${ageOf(o.age_days)}` : ""}</dd>
        {o.placed_on && <><dt>{t("입추일")}</dt><dd>{o.placed_on}</dd></>}
        {o.species && <><dt>{t("축종")}</dt><dd>{o.species}</dd></>}
        <dt>{t("시료")}</dt><dd>{o.samples_text || "—"}</dd>
        {o.note && <><dt>{t("요청 사항")}</dt><dd className="dk-pre">{o.note}</dd></>}
      </dl>

      {o.farm_info && (
        <>
          <h3 className="dk-sub">{t("농장 정보")}{o.farm_info.region ? <small> · {o.farm_info.region}</small> : null}</h3>
          <FarmCard f={o.farm_info} t={t} />
        </>
      )}
      {o.client_info && (
        <>
          <h3 className="dk-sub">{t("의뢰처")}</h3>
          <dl className="dk-facts">
            {o.client_info.contact && <><dt>{t("담당자")}</dt><dd>{o.client_info.contact}</dd></>}
            {o.client_info.phone && <><dt>{t("연락처")}</dt><dd>{o.client_info.phone}</dd></>}
            {o.client_info.email && <><dt>{t("이메일")}</dt><dd>{o.client_info.email}</dd></>}
            <dt>{t("지역")}</dt><dd>{[o.client_info.sido, o.client_info.sigungu].filter(Boolean).join(" ") || "—"}</dd>
          </dl>
          <p className="muted-s">{t("기관 의뢰처는 계정이 없어 성적서를 직접 볼 수 없습니다. 발행한 뒤 성적서 화면에서 PDF·JPG로 받아 보내세요.")}</p>
        </>
      )}
      {err && <p className="bh-err">{err}</p>}
    </aside>
  );
}

export default function DeskPage() {
  const t = useT();
  const lang = useLang();
  const [session, setSession] = useState<Session | null>(null);
  const [view, setView] = useState<View>("open");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<LabOrderRow[] | null>(null);
  const [counts, setCounts] = useState<LabOrderCounts | null>(null);
  const [canOrder, setCanOrder] = useState(false);
  const [sel, setSel] = useState<number | null>(null);
  const [dialog, setDialog] = useState<null | { edit: LabOrderDetail | null }>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    setSession(loadSession());
    const p = new URLSearchParams(window.location.search);
    if (p.get("order")) setSel(Number(p.get("order")));
    if (p.get("view")) setView(p.get("view") as View);
  }, []);
  const load = useCallback(() => {
    if (!session) return;
    labDeskApi.orders(session.token, { view, q: q.trim() || undefined })
      .then((r) => { setItems(r.items); setCounts(r.counts); setCanOrder(r.can_order); setErr(null); })
      .catch((e) => setErr(e.message));
  }, [session, view, q]);
  useEffect(() => { const h = setTimeout(load, q ? 250 : 0); return () => clearTimeout(h); }, [load, lang, tick, q]);
  useEffect(() => {
    if (sel === null && items && items.length) setSel(items[0].id);
  }, [items, sel]);
  const pick = (id: number) => {
    setSel(id);
    window.history.replaceState(null, "", `/desk/?order=${id}${view !== "open" ? `&view=${view}` : ""}`);
  };

  const kpis = useMemo(() => counts ? [
    { key: "late", label: t("지연"), n: counts.late, tone: counts.late ? "late" : "", v: "open" as View },
    { key: "today", label: t("오늘 완료 예정"), n: counts.today, tone: counts.today ? "today" : "", v: "open" as View },
    { key: "week", label: t("7일 안 완료 예정"), n: counts.week, tone: "", v: "open" as View },
    { key: "none", label: t("예정일 없음"), n: counts.none, tone: "", v: "open" as View },
    { key: "ready", label: t("발행 결정 대기"), n: counts.ready, tone: counts.ready ? "ready" : "", v: "ready" as View },
    { key: "month", label: t("이번 달 발행"), n: counts.issued_month, tone: "", v: "issued" as View },
  ] : [], [counts, t]);

  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  return (
    <div className="bh dk">
      <header className="bh-head">
        <div>
          <h1>{t("검사 접수함")}</h1>
          <div className="ph-meta">
            <span>{canOrder ? t("접수 → 연구원 결과 입력 → 입력 완료 → 발행 결정") : t("맡은 검사를 급한 순으로 보여 줍니다. 결과를 넣고 '입력 완료'를 누르면 대표·운영팀장에게 알림이 갑니다.")}</span>
          </div>
        </div>
        <div className="bh-head-actions">
          <a className="btn-ghost" href="/clients/?tab=turnaround">{t("검사 소요일")}</a>
          {canOrder && <button type="button" className="btn-primary" onClick={() => setDialog({ edit: null })}>+ {t("검사 접수")}</button>}
        </div>
      </header>

      {counts && (
        <section className="dk-kpis" aria-label={t("요약")}>
          {kpis.map((k) => (
            <button key={k.key} type="button" className={`dk-kpi ${k.tone ? `is-${k.tone}` : ""}`} onClick={() => setView(k.v)}>
              <span>{k.label}</span><b>{k.n}</b>
            </button>
          ))}
        </section>
      )}

      <div className="dk-toolbar">
        <div className="seg" role="radiogroup" aria-label={t("보기")}>
          {([["open", t("결과 대기")], ["ready", t("발행 결정 대기")], ["issued", t("발행 완료")], ["all", t("전체")]] as [View, string][]).map(([v, l]) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => { setView(v); setSel(null); }}>{l}</button>
          ))}
        </div>
        <input type="search" className="dk-search" value={q} placeholder={t("농장·의뢰처·검사·접수번호 찾기")} onChange={(e) => setQ(e.target.value)} aria-label={t("찾기")} />
      </div>
      {err && <p className="bh-err">{err}</p>}

      <div className="dk-split">
        <section className="dk-list" aria-label={t("접수 목록")}>
          {items === null ? (
            <div className="bh-skeleton" style={{ height: 360 }} />
          ) : items.length === 0 ? (
            <div className="dk-empty panel">
              <p><b>{view === "open" ? t("결과를 기다리는 검사가 없습니다") : view === "ready" ? t("발행을 기다리는 성적서가 없습니다") : t("접수가 없습니다")}</b></p>
              {canOrder && view === "open" && <p className="muted-s">{t("농장에서 시료를 받아 오면 '검사 접수'로 등록하세요. 연구원에게 바로 알림이 갑니다.")}</p>}
            </div>
          ) : (
            <ul>
              {items.map((o) => (
                <li key={o.id}>
                  <button type="button" className={`dk-row${sel === o.id ? " is-sel" : ""}${o.due.state === "late" ? " is-late" : ""}`} onClick={() => pick(o.id)} aria-current={sel === o.id}>
                    <span className="dk-row-main">
                      <b>
                        {who(o)}{o.house ? ` ${o.house}` : ""}
                        <span className={`dk-origin o-${o.origin}`}>{t(ORIGIN_SHORT[o.origin])}</span>
                      </b>
                      <span className="dk-row-tests">{o.tests.map((x) => x.target || t(kindName(x.kind))).join(" · ")}</span>
                      <small>
                        {[
                          o.project ? `${t("과제")}: ${o.project}` : "",
                          o.samples_text,
                          o.flock_code ?? "",
                          o.age_days !== null ? ageOf(o.age_days) : "",
                          `${t("접수")} ${md(o.received_on)}${o.requested_by ? ` ${o.requested_by}` : ""}`,
                        ].filter(Boolean).join(" · ")}
                      </small>
                    </span>
                    <span className="dk-row-side">
                      <DuePill o={o} />
                      {o.tests.length > 1 && <small className="dk-prog">{t("{a}/{b} 끝남", { a: o.done, b: o.tests.length })}</small>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        {sel !== null ? (
          <Detail key={sel} token={session.token} id={sel} onChanged={() => setTick((x) => x + 1)} onEdit={(o) => setDialog({ edit: o })} />
        ) : (
          <aside className="dk-detail panel dk-detail-empty"><p className="muted-s">{t("왼쪽에서 접수를 고르면 검사와 농장 정보가 나옵니다.")}</p></aside>
        )}
      </div>

      {dialog && (
        <OrderDialog
          token={session.token}
          edit={dialog.edit}
          onClose={() => setDialog(null)}
          onSaved={(o) => { setDialog(null); setView("open"); setSel(o.id); setTick((x) => x + 1); window.history.replaceState(null, "", `/desk/?order=${o.id}`); }}
        />
      )}
    </div>
  );
}
