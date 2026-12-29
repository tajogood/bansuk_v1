"use client";

/* 검사 접수 (대표·운영팀장): 의뢰처 → 계사·시료 → 맡길 검사. 관리 농장은 일령이 자동으로 채워진다. */
import { useEffect, useMemo, useState } from "react";
import { ageOf } from "@/lib/format";
import { labDeskApi } from "@/lib/api";
import { DISEASES } from "@/lib/cases";
import { useT } from "@/lib/i18n";
import { LAB_KINDS } from "@/lib/lab";
import { CLIENT_KINDS, SAMPLE_KINDS, SIDO, addDays, md, todayLocal } from "@/lib/labdesk";
import type {
  LabClientRow, LabFarmInfo, LabKind, LabOrderDetail, LabOrderIn, LabProjectRow, LabTarget, LabTurnaroundRow,
} from "@/lib/types";

type Test = { kind: LabKind; target: string; disease: string | null };

function taDays(rows: LabTurnaroundRow[], kind: LabKind, target: string): number | null {
  const t = target.toLowerCase();
  let best: [number, number] | null = null;
  for (const r of rows) {
    if (r.kind !== kind || !r.target) continue;
    const key = r.target.toLowerCase().trim();
    if (key && t.includes(key) && (!best || key.length > best[0])) best = [key.length, r.days];
  }
  if (best) return best[1];
  const base = rows.find((r) => r.kind === kind && !r.target);
  return base ? base.days : null;
}

export default function OrderDialog({ token, edit, onClose, onSaved }: {
  token: string;
  edit?: LabOrderDetail | null;
  onClose: () => void;
  onSaved: (o: LabOrderDetail) => void;
}) {
  const t = useT();
  const [farms, setFarms] = useState<LabFarmInfo[]>([]);
  const [clients, setClients] = useState<LabClientRow[]>([]);
  const [projects, setProjects] = useState<LabProjectRow[]>([]);
  const [targets, setTargets] = useState<LabTarget[]>([]);
  const [ta, setTa] = useState<LabTurnaroundRow[]>([]);
  const [who, setWho] = useState<"farm" | "client">(edit?.client_id ? "client" : "farm");
  const [farmQ, setFarmQ] = useState("");
  const [b, setB] = useState<LabOrderIn>(() => ({
    farm_id: edit?.farm_id ?? null, client_id: edit?.client_id ?? null, house_id: edit?.house_id ?? null,
    house_label: edit && !edit.house_id ? edit.house : null, project_id: edit?.project_id ?? null, species: edit?.species ?? null,
    received_on: edit?.received_on ?? todayLocal(), sampled_on: edit?.sampled_on ?? todayLocal(), age_days: edit?.age_days ?? null,
    placed_on: edit?.placed_on ?? null, samples: edit?.samples?.length ? edit.samples : [{ kind: "", count: null }],
    note: edit?.note ?? null, due_on: edit?.due_manual ? edit.due_on : null, tests: [],
  }));
  const [tests, setTests] = useState<Test[]>([]);
  const [draft, setDraft] = useState<Test>({ kind: "pcr", target: "", disease: null });
  const [autoAge, setAutoAge] = useState<string | null>(null);
  const [ageTouched, setAgeTouched] = useState(!!edit);
  const [newFarm, setNewFarm] = useState<{ name: string; region: string; houses: string } | null>(null);
  const [newClient, setNewClient] = useState<{ name: string; kind: LabClientRow["kind"]; sido: string; sigungu: string } | null>(null);
  const [newProject, setNewProject] = useState<string | null>(null);
  const [noFlock, setNoFlock] = useState(!!edit && !!edit.farm_id && !edit.flock_code);
  const [code, setCode] = useState<string | null>(edit?.flock_code ?? null);
  const [next, setNext] = useState<Record<LabKind, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    labDeskApi.farms(token).then((r) => setFarms(r.items)).catch((e) => setErr(e.message));
    labDeskApi.clients(token).then((r) => setClients(r.items.filter((c) => c.active !== false))).catch(() => {});
    labDeskApi.projects(token).then((r) => setProjects(r.items.filter((p) => p.active))).catch(() => {});
    labDeskApi.targets(token).then((r) => setTargets(r.items)).catch(() => {});
    labDeskApi.turnaround(token).then((r) => setTa(r.items)).catch(() => {});
  }, [token]);

  const set = (p: Partial<LabOrderIn>) => setB((x) => ({ ...x, ...p }));
  const farm = farms.find((f) => f.id === b.farm_id) ?? null;
  const managed = farm?.contract_type !== "test_only";

  // 계사 + 채취일 → 그날 일령 (직접 고친 뒤에는 덮어쓰지 않는다)
  useEffect(() => {
    setAutoAge(null);
    const day = b.sampled_on || b.received_on;
    if (!b.house_id || !day) return;
    labDeskApi.age(token, b.house_id, day).then((r) => {
      if (r.age_days === null) return;
      setAutoAge(r.flock ? `${r.flock}` : "");
      if (!ageTouched) setB((x) => ({ ...x, age_days: r.age_days, placed_on: r.placed_on }));
    }).catch(() => {});
  }, [token, b.house_id, b.sampled_on, b.received_on, ageTouched]);

  // 계군번호·접수번호 미리 보기 (저장할 때 서버가 다시 정한다)
  useEffect(() => { labDeskApi.numbering(token).then((r) => setNext(r.next)).catch(() => {}); }, [token]);
  useEffect(() => {
    if (who !== "farm" || !b.farm_id || newFarm) return setCode(null);
    const h = setTimeout(() => {
      labDeskApi.flockCode(token, { farm_id: b.farm_id!, house_id: b.house_id, label: b.house_label, day: b.sampled_on ?? b.received_on, placed_on: b.placed_on, age: b.age_days })
        .then((r) => setCode(r.flock_code)).catch(() => setCode(null));
    }, 250);
    return () => clearTimeout(h);
  }, [token, who, newFarm, b.farm_id, b.house_id, b.house_label, b.sampled_on, b.received_on, b.placed_on, b.age_days]);

  const shownFarms = useMemo(() => {
    const q = farmQ.trim().toLowerCase();
    return farms.filter((f) => !q || f.name.toLowerCase().includes(q) || (f.region ?? "").toLowerCase().includes(q));
  }, [farms, farmQ]);
  const kindTargets = targets.filter((x) => x.kind === draft.kind);

  const addTest = () => {
    const target = draft.target.trim();
    if (!target) return;
    if (tests.some((x) => x.kind === draft.kind && x.target === target)) return;
    const known = targets.find((x) => x.kind === draft.kind && x.target === target);
    setTests([...tests, { kind: draft.kind, target, disease: draft.disease ?? known?.disease ?? null }]);
    setDraft({ ...draft, target: "", disease: null });
  };

  const allTests = [...tests, ...(draft.target.trim() ? [{ ...draft, target: draft.target.trim() }] : [])];
  const recv = b.received_on || todayLocal();
  const dueOf = (x: Test) => { const d = taDays(ta, x.kind, x.target); return d === null ? null : addDays(recv, d); };
  const existing = edit?.tests ?? [];
  const dues = [...existing.map((x) => x.due_on), ...allTests.map(dueOf)].filter(Boolean) as string[];
  const autoDue = dues.length ? dues.sort().at(-1)! : null;

  const save = async () => {
    setErr(null);
    if (who === "farm" && !b.farm_id && !newFarm) return setErr(t("농장을 골라 주세요"));
    if (who === "client" && !b.client_id && !newClient) return setErr(t("의뢰처를 골라 주세요"));
    if (!edit && allTests.length === 0) return setErr(t("맡길 검사를 하나 이상 넣어 주세요"));
    setBusy(true);
    try {
      let farmId = who === "farm" ? b.farm_id : null;
      let clientId = who === "client" ? b.client_id : null;
      let projectId = b.project_id;
      let houseId = who === "farm" ? b.house_id : null;
      if (who === "farm" && newFarm) {
        if (!newFarm.name.trim()) throw new Error(t("새 농장 이름을 적어 주세요"));
        const f = await labDeskApi.createTestFarm(token, {
          name: newFarm.name.trim(), region: newFarm.region.trim() || null,
          houses: newFarm.houses.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
        });
        farmId = f.id;
        houseId = f.houses[0]?.id ?? null;
      }
      if (who === "client" && newClient) {
        if (!newClient.name.trim()) throw new Error(t("새 의뢰처 이름을 적어 주세요"));
        const c = await labDeskApi.saveClient(token, null, { name: newClient.name.trim(), kind: newClient.kind, sido: newClient.sido || null, sigungu: newClient.sigungu.trim() || null });
        clientId = c.id;
      }
      if (newProject && newProject.trim()) {
        const p = await labDeskApi.saveProject(token, null, { name: newProject.trim(), client_id: clientId, active: true });
        projectId = p.id;
      }
      const body: LabOrderIn = {
        ...b, farm_id: farmId, client_id: clientId, project_id: projectId, house_id: houseId,
        samples: b.samples.filter((s) => s.kind.trim()).map((s) => ({ kind: s.kind.trim(), count: s.count })),
        tests: allTests.map((x) => ({ kind: x.kind, target: x.target, disease: x.disease })),
        no_flock: who === "farm" && noFlock,
      };
      const o = edit ? await labDeskApi.updateOrder(token, edit.id, body) : await labDeskApi.createOrder(token, body);
      onSaved(o);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="dk-modal" role="dialog" aria-modal="true" aria-labelledby="dk-order-title" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dk-sheet">
        <header className="dk-sheet-head">
          <h2 id="dk-order-title">{edit ? t("접수 고치기") : t("검사 접수")}</h2>
          <button type="button" className="dk-x" aria-label={t("닫기")} onClick={onClose}>×</button>
        </header>
        <div className="dk-sheet-body">
          {/* 1. 의뢰처 */}
          <section className="dk-step">
            <h3>{t("의뢰처")}</h3>
            <div className="seg" role="radiogroup" aria-label={t("의뢰처")}>
              <button type="button" aria-pressed={who === "farm"} onClick={() => setWho("farm")}>{t("농장")}</button>
              <button type="button" aria-pressed={who === "client"} onClick={() => setWho("client")}>{t("기관·회사·개인")}</button>
            </div>
            {who === "farm" ? (
              newFarm ? (
                <div className="dk-new">
                  <p className="muted-s">{t("처음 의뢰한 농장은 '검사만 농장'으로 등록됩니다. 백신 프로그램 관리 농장은 계정·농장 관리에서 등록하세요.")}</p>
                  <div className="dk-grid">
                    <label>{t("농장 이름")}<input autoFocus value={newFarm.name} onChange={(e) => setNewFarm({ ...newFarm, name: e.target.value })} /></label>
                    <label>{t("지역 (시도 시군구)")}<input value={newFarm.region} placeholder={t("충북 음성군")} onChange={(e) => setNewFarm({ ...newFarm, region: e.target.value })} /></label>
                    <label className="dk-span2">{t("계사 (쉼표로 구분, 선택)")}<input value={newFarm.houses} placeholder={t("1동, 2동")} onChange={(e) => setNewFarm({ ...newFarm, houses: e.target.value })} /></label>
                  </div>
                  <button type="button" className="link-btn" onClick={() => setNewFarm(null)}>{t("등록된 농장에서 고르기")}</button>
                </div>
              ) : (
                <>
                  <div className="dk-pick">
                    <input type="search" value={farmQ} placeholder={t("농장 이름·지역 찾기")} onChange={(e) => setFarmQ(e.target.value)} aria-label={t("농장 찾기")} />
                    <button type="button" className="btn-ghost" onClick={() => setNewFarm({ name: farmQ, region: "", houses: "" })}>+ {t("새 농장")}</button>
                  </div>
                  <ul className="dk-choices" role="listbox" aria-label={t("농장")}>
                    {shownFarms.slice(0, 40).map((f) => (
                      <li key={f.id}>
                        <button type="button" role="option" aria-selected={b.farm_id === f.id}
                          onClick={() => { set({ farm_id: f.id, house_id: f.houses.length === 1 ? f.houses[0].id : null, house_label: null }); setAgeTouched(false); }}>
                          <b>{f.name}</b>
                          <small>{[f.region, f.contract_type === "test_only" ? t("검사만") : t("관리")].filter(Boolean).join(" · ")}</small>
                        </button>
                      </li>
                    ))}
                    {shownFarms.length === 0 && <li className="muted-s">{t("맞는 농장이 없습니다. '새 농장'으로 등록하세요.")}</li>}
                  </ul>
                </>
              )
            ) : newClient ? (
              <div className="dk-new">
                <div className="dk-grid">
                  <label>{t("의뢰처 이름")}<input autoFocus value={newClient.name} onChange={(e) => setNewClient({ ...newClient, name: e.target.value })} /></label>
                  <label>{t("구분")}
                    <select value={newClient.kind} onChange={(e) => setNewClient({ ...newClient, kind: e.target.value as LabClientRow["kind"] })}>
                      {CLIENT_KINDS.map((c) => <option key={c.code} value={c.code}>{t(c.label)}</option>)}
                    </select>
                  </label>
                  <label>{t("시도")}
                    <select value={newClient.sido} onChange={(e) => setNewClient({ ...newClient, sido: e.target.value })}>
                      <option value="">{t("모름")}</option>
                      {SIDO.map((s) => <option key={s} value={s}>{t(s)}</option>)}
                    </select>
                  </label>
                  <label>{t("시군구")}<input value={newClient.sigungu} onChange={(e) => setNewClient({ ...newClient, sigungu: e.target.value })} /></label>
                </div>
                <button type="button" className="link-btn" onClick={() => setNewClient(null)}>{t("등록된 의뢰처에서 고르기")}</button>
              </div>
            ) : (
              <div className="dk-pick">
                <select value={b.client_id ?? ""} onChange={(e) => set({ client_id: Number(e.target.value) || null })} aria-label={t("의뢰처")}>
                  <option value="">{t("의뢰처 고르기")}</option>
                  {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <button type="button" className="btn-ghost" onClick={() => setNewClient({ name: "", kind: "institute", sido: "", sigungu: "" })}>+ {t("새 의뢰처")}</button>
              </div>
            )}
            <div className="dk-grid">
              <label>{t("과제 (선택)")}
                {newProject === null ? (
                  <span className="dk-inline">
                    <select value={b.project_id ?? ""} onChange={(e) => set({ project_id: Number(e.target.value) || null })}>
                      <option value="">{t("없음")}</option>
                      {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                    <button type="button" className="link-btn" onClick={() => setNewProject("")}>+ {t("새 과제")}</button>
                  </span>
                ) : (
                  <span className="dk-inline">
                    <input autoFocus value={newProject} placeholder={t("과제 이름")} onChange={(e) => setNewProject(e.target.value)} />
                    <button type="button" className="link-btn" onClick={() => setNewProject(null)}>{t("취소")}</button>
                  </span>
                )}
              </label>
            </div>
          </section>

          {/* 2. 시료 */}
          <section className="dk-step">
            <h3>{t("시료")}</h3>
            <div className="dk-grid dk-grid-3">
              {who === "farm" && farm && farm.houses.length > 0 ? (
                <label>{t("계사")}
                  <select value={b.house_id ?? ""} onChange={(e) => { set({ house_id: Number(e.target.value) || null }); setAgeTouched(false); }}>
                    <option value="">{t("고르지 않음")}</option>
                    {farm.houses.map((h) => (
                      <option key={h.id} value={h.id}>{h.name}{h.flock ? ` · ${ageOf(h.flock.age_days)}` : ""}</option>
                    ))}
                  </select>
                </label>
              ) : (
                <label>{who === "client" ? t("시료 출처 (계통·사육장 등)") : t("계사")}
                  <input value={b.house_label ?? ""} onChange={(e) => set({ house_label: e.target.value || null })} />
                </label>
              )}
              {who === "client" && (
                <label>{t("축종")}<input value={b.species ?? ""} placeholder={t("닭")} onChange={(e) => set({ species: e.target.value || null })} /></label>
              )}
              <label>{t("접수일")}<input type="date" value={b.received_on ?? ""} onChange={(e) => set({ received_on: e.target.value || null })} /></label>
              <label>{t("채취일")}<input type="date" value={b.sampled_on ?? ""} onChange={(e) => set({ sampled_on: e.target.value || null })} /></label>
              <label>
                {t("채취일 일령")}
                <input inputMode="numeric" value={b.age_days ?? ""} onChange={(e) => { setAgeTouched(true); set({ age_days: e.target.value === "" ? null : Number(e.target.value.replace(/\D/g, "")) }); }} />
                {autoAge !== null && !ageTouched && <small className="dk-hint">{t("계군 입추일로 자동 계산")}</small>}
              </label>
              {(who === "client" || !managed || autoAge === null) && (
                <label>{who === "farm" ? t("입추일 (모르면 일령)") : t("입추일 (알면)")}<input type="date" value={b.placed_on ?? ""} onChange={(e) => set({ placed_on: e.target.value || null })} /></label>
              )}
            </div>
            {who === "farm" && (
              <div className="dk-flock">
                <span>{t("계군번호")}</span>
                {noFlock ? <em>{t("계군 없는 시료로 접수합니다. 누적 추이에는 들어가지 않습니다.")}</em>
                  : code ? <b className="fk-no">{code}</b>
                  : <em>{newFarm ? t("접수하면 계사와 입추일(또는 일령)로 붙습니다") : t("계사와 입추일(또는 일령)을 넣으면 자동으로 붙습니다")}</em>}
                <label className="dk-inline"><input type="checkbox" checked={noFlock} onChange={(e) => setNoFlock(e.target.checked)} />{t("계군 없는 시료 (사료·물·환경)")}</label>
              </div>
            )}
            <datalist id="dk-sample-kinds">{SAMPLE_KINDS.map((s) => <option key={s} value={t(s)} />)}</datalist>
            <div className="dk-samples">
              {b.samples.map((s, i) => (
                <span key={i} className="dk-sample">
                  <input list="dk-sample-kinds" value={s.kind} placeholder={t("시료 종류")} aria-label={t("시료 종류")}
                    onChange={(e) => set({ samples: b.samples.map((x, j) => (j === i ? { ...x, kind: e.target.value } : x)) })} />
                  <input inputMode="numeric" className="dk-num" value={s.count ?? ""} placeholder={t("수")} aria-label={t("시료 수")}
                    onChange={(e) => set({ samples: b.samples.map((x, j) => (j === i ? { ...x, count: e.target.value === "" ? null : Number(e.target.value.replace(/\D/g, "")) } : x)) })} />
                  {b.samples.length > 1 && (
                    <button type="button" className="dk-x" aria-label={t("빼기")} onClick={() => set({ samples: b.samples.filter((_, j) => j !== i) })}>×</button>
                  )}
                </span>
              ))}
              <button type="button" className="link-btn" onClick={() => set({ samples: [...b.samples, { kind: "", count: null }] })}>+ {t("시료 추가")}</button>
            </div>
          </section>

          {/* 3. 검사 */}
          <section className="dk-step">
            <h3>{t("맡길 검사")}</h3>
            {existing.length > 0 && (
              <ul className="dk-tests is-existing">
                {existing.map((x) => (
                  <li key={x.id}><span className={`dk-kind k-${x.kind}`}>{t(LAB_KINDS.find((l) => l.code === x.kind)?.label ?? x.kind)}</span>{x.target}<small>{x.due_on ? t("{d} 예정", { d: md(x.due_on) }) : ""}</small></li>
                ))}
              </ul>
            )}
            {tests.length > 0 && (
              <ul className="dk-tests">
                {tests.map((x, i) => {
                  const d = dueOf(x);
                  return (
                    <li key={i}>
                      <span className={`dk-kind k-${x.kind}`}>{t(LAB_KINDS.find((l) => l.code === x.kind)?.label ?? x.kind)}</span>
                      {x.target}
                      {next && <small className="fk-no">{next[x.kind]}</small>}
                      <small>{d ? t("{d} 예정", { d: md(d) }) : t("소요일 없음")}</small>
                      <button type="button" className="dk-x" aria-label={t("빼기")} onClick={() => setTests(tests.filter((_, j) => j !== i))}>×</button>
                    </li>
                  );
                })}
              </ul>
            )}
            <datalist id="dk-targets">{kindTargets.map((x) => <option key={x.target} value={x.target} />)}</datalist>
            <div className="dk-addtest">
              <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as LabKind })} aria-label={t("분야")}>
                {LAB_KINDS.map((l) => <option key={l.code} value={l.code}>{t(l.label)}</option>)}
              </select>
              <input list="dk-targets" value={draft.target} placeholder={t("검사 항목 (예: IBV, MG ELISA, 살모넬라 SE)")} aria-label={t("검사 항목")}
                onChange={(e) => setDraft({ ...draft, target: e.target.value })}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTest(); } }} />
              <select value={draft.disease ?? ""} onChange={(e) => setDraft({ ...draft, disease: e.target.value || null })} aria-label={t("집계할 질병")}>
                <option value="">{t("집계 질병 (선택)")}</option>
                {DISEASES.map((x) => <option key={x.code} value={x.code}>{t(x.label)}</option>)}
              </select>
              <button type="button" className="btn-ghost" onClick={addTest}>+ {t("추가")}</button>
            </div>
            {kindTargets.length > 0 && (
              <div className="dk-quick" aria-label={t("자주 한 검사")}>
                {kindTargets.slice(0, 10).map((x) => (
                  <button key={x.target} type="button" onClick={() => {
                    if (!tests.some((y) => y.kind === x.kind && y.target === x.target)) setTests([...tests, { kind: x.kind, target: x.target, disease: x.disease }]);
                  }}>{x.target}</button>
                ))}
              </div>
            )}
          </section>

          {/* 4. 예정일·메모 */}
          <section className="dk-step">
            <h3>{t("완료 예정일")}</h3>
            <p className="dk-due-preview">
              {autoDue ? t("검사 소요일로 계산하면 {d}", { d: md(autoDue) }) : t("소요일이 정해진 검사가 없어 예정일이 비어 있습니다 (접수함에 '검사 대기'로 보입니다)")}
              {ta.length === 0 && <> · <a href="/clients/?tab=turnaround">{t("소요일 설정")}</a></>}
            </p>
            <label className="dk-inline">
              {t("직접 정하기")}
              <input type="date" value={b.due_on ?? ""} onChange={(e) => set({ due_on: e.target.value || null })} />
              {b.due_on && <button type="button" className="link-btn" onClick={() => set({ due_on: null })}>{t("자동으로")}</button>}
            </label>
            <label className="dk-block">{t("현장 상황·요청 사항 (연구원에게 보임)")}
              <textarea rows={2} value={b.note ?? ""} onChange={(e) => set({ note: e.target.value || null })} />
            </label>
          </section>
        </div>
        <footer className="dk-sheet-foot">
          {err && <p className="bh-err" role="alert">{err}</p>}
          <span className="cs-spacer" />
          <button type="button" className="btn-ghost" onClick={onClose}>{t("취소")}</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={save}>
            {busy ? t("저장 중") : edit ? t("저장") : t("접수하고 연구원에게 알리기")}
          </button>
        </footer>
      </div>
    </div>
  );
}
