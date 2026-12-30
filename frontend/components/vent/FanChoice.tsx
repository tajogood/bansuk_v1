"use client";

/* 환기팬 추천: 필요한 환기량을 내는 가장 적은 대수를 모델마다 구하고, 팬값 + 시공비 + 전기료가 가장 적은 것을 고른다.
   가격을 모르는 팬은 순위에 넣지 않고 '이 값보다 싸면 이득'인 가격을 보여 준다. */
import { useEffect, useRef, useState } from "react";
import Tip from "./Tip";
import { ventApi, type VentChoice, type VentFan, type VentMyFan, type VentOptions, type VentQuote, type VentSpec } from "@/lib/api";
import { useT } from "@/lib/i18n";

const n0 = (v: number) => Math.round(v).toLocaleString();
type Props = { token: string; farmId: number; o: VentOptions; spec: VentSpec; quote: VentQuote; onQuote: (q: VentQuote) => void; onPick: (p: Partial<VentSpec>, name: string) => void };

export default function FanChoice({ token, farmId, o, spec, quote, onQuote, onPick }: Props) {
  const t = useT();
  const [r, setR] = useState<VentChoice | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [wait, setWait] = useState(false);
  const [add, setAdd] = useState<{ name: string; q0: string; q25: string; q50: string; watts: string; price: string; vfd: boolean } | null>(null);
  const seq = useRef(0);
  // 지금 고른 팬과 대수는 추천을 바꾸지 않으므로 빼고 견준다
  const key = JSON.stringify([{ ...spec, fan_id: "", fans: 0, fan_curve: 0, fan_watts: 0 }, quote]);

  useEffect(() => {
    const me = ++seq.current;
    setWait(true);
    const id = setTimeout(() => {
      ventApi.chooseFan(token, farmId, spec, quote).then((x) => { if (me === seq.current) { setR(x); setErr(null); setWait(false); } }, (e) => { if (me === seq.current) { setErr((e as Error).message); setR(null); setWait(false); } });
    }, 500);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, token, farmId]);

  const fans: (VentFan | VentMyFan)[] = [...o.fans, ...quote.mine];
  const fanOf = (id: string) => fans.find((f) => f.id === id)!;
  const nameOf = (id: string) => { const f = fanOf(id); return "maker" in f ? `${f.maker} ${f.name}` : f.name; };
  const man = (v: number) => t("{v}만원", { v: n0(v / 10000), w: n0(v) });
  const upd = (p: Partial<VentQuote>) => onQuote({ ...quote, ...p });
  const price = (id: string, v: number | null) => { const p = { ...quote.prices }; if (v) p[id] = v; else delete p[id]; upd({ prices: p }); };
  const rows = (r?.rows ?? []).filter((x) => fans.some((f) => f.id === x.id));
  const priced = rows.filter((x) => x.total != null);
  const best = rows.find((x) => x.id === r?.best);
  const thrift = rows.filter((x) => x.fans).sort((a, b) => a.power! - b.power!)[0];
  const floors = r?.floors ?? 1;
  const count = (n: number) => (floors > 1 ? t("층마다 {n}대, 모두 {m}대", { n, m: n * floors }) : t("{n}대", { n }));
  const pick = (id: string, n: number) => {
    const f = fanOf(id);
    onPick("maker" in f ? { fan_id: id, fans: n } : { fan_id: "custom", fan_curve: f.curve, fan_watts: f.watts, fans: n }, nameOf(id));
  };
  const nums = add && [add.q0, add.q25, add.q50, add.watts].map(Number);
  const okAdd = !!add && !!nums && !!add.name.trim() && nums.every((x) => x > 0) && nums[0] >= nums[1] && nums[1] >= nums[2];
  const put = () => {
    if (!add || !nums || !okAdd) return;
    const id = `my-${Date.now().toString(36)}`;
    upd({ mine: [...quote.mine, { id, name: add.name.trim(), curve: [[0, nums[0]], [25, nums[1]], [50, nums[2]]], watts: nums[3], vfd: add.vfd, size_mm: 1380 }], prices: Number(add.price) > 0 ? { ...quote.prices, [id]: Number(add.price) * 10000 } : quote.prices });
    setAdd(null);
  };

  return (
    <section className="sh-card fr-gap" aria-busy={wait}>
      <h2>{t("어떤 팬을 몇 대 달까요?")}<Tip k="choose" /> <small>{t("필요한 환기를 내면서 팬값과 전기료를 더해 가장 싼 조합을 찾습니다")}</small></h2>
      <div className="vc-in">
        <N l={t("더운 날 수당 환기량")} tip="perbird" u="㎥/h" step={0.5} min={2} max={16} v={quote.per_bird} on={(v) => upd({ per_bird: v })} />
        <N l={t("쓰는 햇수")} u={t("년")} min={1} max={25} v={quote.years} on={(v) => upd({ years: Math.round(v) })} />
        <N l={t("전기 단가")} tip="kwhwon" u={t("원/kWh")} step={0.1} min={0} max={1000} v={quote.kwh_won} on={(v) => upd({ kwh_won: v })} />
        <N l={t("기본요금")} u={t("원/kW·월")} step={10} min={0} max={20000} v={quote.base_won} on={(v) => upd({ base_won: v })} />
        <N l={t("대당 시공비")} u={t("만원")} min={0} max={1000} v={quote.install / 10000} on={(v) => upd({ install: v * 10000 })} />
        <label className="vc-spare"><input type="checkbox" checked={quote.spare} onChange={(e) => upd({ spare: e.target.checked })} /><span>{t("한 대가 고장 나도 버티게")}<Tip k="spare" /></span></label>
      </div>
      {err && <p className="warn">{err}</p>}
      {!r ? !err && <div className="bh-skeleton" style={{ height: 180 }} /> : (
        <div className={wait ? "vc-wait" : undefined}>
          <div className="vc-top">
            {best && priced.length > 1 ? (
              <>
                <p className="vc-best">{nameOf(best.id)} <b>{count(best.fans!)}</b></p>
                <p>{t("가격을 넣은 {n}가지 가운데 {y}년 총비용이 {v}으로 가장 적습니다. 팬값과 시공 {a}, 전기료 {b}입니다.", { n: priced.length, y: quote.years, v: man(best.total!), a: man(best.buy!), b: man(best.power! * quote.years) })}{" "}
                  {t("다음으로 싼 것은 {n}, 차이는 {v}입니다.", { n: nameOf(priced[1].id), v: man(priced[1].total! - best.total!) })}</p>
                <button type="button" className="btn-primary" onClick={() => pick(best.id, best.fans!)}>{t("이 팬으로 적용")}</button>
              </>
            ) : thrift ? (
              <>
                <p className="vc-best">{t("가격을 두 가지 이상 넣으면 추천합니다")}</p>
                <p>{t("전기료만 보면 {n} {c}가 가장 적게 듭니다 (1년 {v}).", { n: nameOf(thrift.id), c: count(thrift.fans!), v: man(thrift.power!) })} {best && t("아래 '이 값 아래면 이득'은 {n}보다 총비용이 적어지는 대당 가격입니다. 견적이 그보다 싸면 그 팬이 낫습니다.", { n: nameOf(best.id) })}</p>
              </>
            ) : <p className="vc-best">{t("이 조건에 맞는 팬이 없습니다")}</p>}
          </div>
          <div className="sh-scroll">
            <table className="sh-table ol-table vc-table">
              <thead><tr><th>{t("팬")}</th><th>{floors > 1 ? t("한 층 대수") : t("필요 대수")}</th><th>{t("대당 가격")}<Tip k="fanprice" /></th><th>{t("팬값과 시공")}</th><th>{t("1년 전기료")}</th><th>{t("{y}년 총비용", { y: quote.years })}</th><th>{t("이 값 아래면 이득")}<Tip k="breakeven" /></th><th /></tr></thead>
              <tbody>
                {rows.map((x) => {
                  const f = fanOf(x.id), ref = o.ref_price[x.id], now = quote.prices[x.id];
                  return (
                    <tr key={x.id} className={x.id === r.best && priced.length > 1 ? "is-now" : undefined}>
                      <th scope="row">{nameOf(x.id)}{f.vfd && <small>{t("속도 조절됨")}</small>}{!("maker" in f) && <button type="button" className="sh-del" aria-label={t("'{n}' 빼기", { n: f.name })} onClick={() => { const p = { ...quote.prices }; delete p[x.id]; upd({ mine: quote.mine.filter((m) => m.id !== x.id), prices: p }); }}>×</button>}</th>
                      <td>{x.fans ? <><b>{t("{n}대", { n: x.fans })}</b>{floors > 1 && <small>{t("모두 {m}대", { m: x.fans * floors })}</small>}</> : t("풍량 모자람")}</td>
                      <td><Price v={now ?? null} label={t("{n} 대당 가격", { n: nameOf(x.id) })} on={(v) => price(x.id, v)} u={t("만원")} />{ref && now === ref.won && <small>{t("유럽 판매가 환산, 견적 아님")}</small>}</td>
                      <td>{x.buy != null ? man(x.buy) : "–"}</td>
                      <td>{x.power != null ? <>{man(x.power)}<small>{n0(x.kwh!)}kWh</small></> : "–"}</td>
                      <td>{x.total != null ? <b>{man(x.total)}</b> : x.fans ? <small>{t("가격을 넣으세요")}</small> : "–"}</td>
                      <td>{x.id !== r.best && x.break_even != null ? (x.break_even > 0 ? man(x.break_even) : t("없음")) : "–"}</td>
                      <td>{x.fans && <button type="button" className="btn-ghost" onClick={() => pick(x.id, x.fans!)}>{t("이걸로")}</button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {add ? (
            <div className="vc-add">
              <label>{t("팬 이름")}<input value={add.name} maxLength={60} onChange={(e) => setAdd({ ...add, name: e.target.value })} /></label>
              {([["q0", t("풍량 0Pa"), "㎥/h"], ["q25", t("풍량 25Pa"), "㎥/h"], ["q50", t("풍량 50Pa"), "㎥/h"], ["watts", t("소비 전력"), "W"], ["price", t("대당 가격"), t("만원")]] as const).map(([k, l, u]) => <label key={k}>{l} ({u})<input type="number" inputMode="decimal" value={add[k]} onChange={(e) => setAdd({ ...add, [k]: e.target.value })} /></label>)}
              <label className="vc-spare"><input type="checkbox" checked={add.vfd} onChange={(e) => setAdd({ ...add, vfd: e.target.checked })} /><span>{t("속도 조절됨")}</span></label>
              <div><button type="button" className="btn-primary" disabled={!okAdd} onClick={put}>{t("목록에 넣기")}</button> <button type="button" className="btn-ghost" onClick={() => setAdd(null)}>{t("그만두기")}</button></div>
              <p>{t("풍량은 판매처의 정압별 성능표에서 옮겨 적으세요. 0Pa 풍량만 있는 제품은 실제 계사에서 얼마나 나오는지 알 수 없어 견주지 못합니다.")}</p>
            </div>
          ) : <button type="button" className="btn-ghost" disabled={quote.mine.length >= 20} onClick={() => setAdd({ name: "", q0: "", q25: "", q50: "", watts: "", price: "", vfd: false })}>{t("견적 받은 팬 더하기")}</button>}
          <ul className="vt-find">
            <li>{r.by === "bird" ? t("한 층에 시간당 {q}㎥가 필요합니다. 수당 환기량이 정한 값입니다.", { q: n0(r.need_q) }) : t("한 층에 시간당 {q}㎥(수당 {b}㎥)가 필요합니다. 수당 환기량만으로는 앞뒤 온도 차가 2.8℃를 넘어서 더 늘렸습니다.", { q: n0(r.need_q), b: r.need_bird })} {t("그때 정압은 {p}Pa, 통로 풍속은 {v}m/s입니다.", { p: r.dp, v: r.speed })}</li>
            {r.inlet_have < r.inlet_want && <li>{t("입기구가 좁습니다. 지금 {a}㎡인데 {b}㎡쯤 되면 정압이 내려가 팬이 덜 듭니다.", { a: r.inlet_have, b: r.inlet_want })}</li>}
            {best && best.fans! > r.wall_fit && <li>{t("끝 벽 한 면에는 {n}대쯤 들어갑니다. 나머지는 끝 쪽 옆벽에 달아야 합니다.", { n: r.wall_fit })}</li>}
            <li>{t("부가세, 운임, 관세, 수리비는 들어 있지 않습니다. 같은 모델만 여러 대 다는 경우를 견주며, 큰 팬과 작은 팬을 섞는 조합은 셈하지 않습니다.")}</li>
          </ul>
        </div>
      )}
    </section>
  );
}

function N({ l, tip, u, v, min, max, step = 1, on }: { l: string; tip?: string; u: string; v: number; min: number; max: number; step?: number; on: (v: number) => void }) {
  const [txt, setTxt] = useState<string | null>(null);
  return <label><i>{l}{tip && <Tip k={tip} />}</i><span><input type="number" inputMode="decimal" min={min} max={max} step={step} value={txt ?? v} onChange={(e) => { setTxt(e.target.value); const x = Number(e.target.value); if (e.target.value && x >= min && x <= max) on(x); }} onBlur={() => setTxt(null)} /><em>{u}</em></span></label>;
}

function Price({ v, label, u, on }: { v: number | null; label: string; u: string; on: (v: number | null) => void }) {
  const [txt, setTxt] = useState<string | null>(null);
  return <span className="vc-price"><input type="number" inputMode="decimal" min={1} max={9999} aria-label={label} placeholder="–" value={txt ?? (v ? v / 10000 : "")} onChange={(e) => { setTxt(e.target.value); const x = Number(e.target.value); if (!e.target.value) on(null); else if (x > 0 && x < 10000) on(Math.round(x * 10000)); }} onBlur={() => setTxt(null)} /><em>{u}</em></span>;
}
