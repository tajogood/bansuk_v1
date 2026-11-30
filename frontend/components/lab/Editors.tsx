"use client";

/* 검사 결과 직접 입력: ELISA(시료별 O.D.·S/P·Titer → 역가군·판정 자동), PCR(시료별 판정, 실시간이면 Ct).
   엑셀에서 여러 줄을 복사해 표에 붙여 넣으면 한꺼번에 들어간다. */
import { ANTIGENS, DEFAULT_RANGES, RESULTS, countsOf, groupOf, judge, meanOf } from "@/lib/lab";
import { useT } from "@/lib/i18n";
import type { ElisaSpec, LabResultValue, LabSampleRow } from "@/lib/types";
import { Tip } from "@/components/help/Help";
import { GroupBars } from "./ReportSheet";

const num = (s: string): number | null => {
  const v = parseFloat(s.replace(/,/g, ""));
  return Number.isFinite(v) ? v : null;
};

function pasteRows(text: string): string[][] {
  return text.replace(/\r/g, "").split("\n").map((l) => l.split("\t")).filter((r) => r.some((c) => c.trim()));
}

function resultOf(s: string): LabResultValue | null {
  const k = s.replace(/\s/g, "").toLowerCase();
  if (/양성|pos|^\+$/.test(k)) return "positive";
  if (/음성|neg|^-$|undetermined/.test(k)) return "negative";
  if (/의심|sus/.test(k)) return "suspect";
  return null;
}

export function ElisaEditor({
  rows, spec, antigen, onRows, onSpec, onAntigen,
}: {
  rows: LabSampleRow[];
  spec: ElisaSpec;
  antigen: string;
  onRows: (r: LabSampleRow[]) => void;
  onSpec: (s: ElisaSpec) => void;
  onAntigen: (a: string) => void;
}) {
  const t = useT();
  const fix = (r: LabSampleRow, s = spec): LabSampleRow => ({
    ...r,
    titer_group: r.titer != null ? groupOf(r.titer, s.ranges) ?? r.titer_group ?? null : r.titer_group ?? null,
    result: r.sp != null ? (judge(r.sp, s) as LabResultValue) : r.result,
  });
  const set = (i: number, p: Partial<LabSampleRow>) => onRows(rows.map((r, j) => (j === i ? fix({ ...r, ...p }) : r)));
  const setSpec = (p: Partial<ElisaSpec>) => {
    const s = { ...spec, ...p };
    onSpec(s);
    onRows(rows.map((r) => fix(r, s)));
  };
  const onPaste = (e: React.ClipboardEvent, start: number) => {
    const data = pasteRows(e.clipboardData.getData("text"));
    if (data.length < 2 && data[0]?.length < 2) return; // 한 칸짜리는 보통 붙여넣기
    e.preventDefault();
    const next = [...rows];
    data.forEach((cells, k) => {
      // [Sample] O.D. S/P Titer [G] [Result] — 첫 칸이 숫자 4개 이상이면 Sample 없이 붙여 넣은 것으로 본다
      const c = cells.map((x) => x.trim());
      const hasName = c.length >= 4 && num(c[1]) !== null && (num(c[0]) === null || c.length >= 5);
      const [name, od, sp, ti, g] = hasName ? c : [String(start + k + 1), ...c];
      const row: LabSampleRow = fix({
        sample: name || String(start + k + 1), control: false, result: "na",
        od: num(od ?? ""), sp: num(sp ?? ""), titer: num(ti ?? "") != null ? Math.round(num(ti ?? "")!) : null,
        titer_group: num(g ?? "") != null ? Math.round(num(g ?? "")!) : null,
      });
      next[start + k] = row;
    });
    onRows(next);
  };
  const counts = countsOf(rows);
  const pos = rows.filter((r) => r.result === "positive").length;
  return (
    <div className="lr-edit-elisa">
      <div className="lb-grid">
        <label>
          {t("항원")}
          <select value={antigen} onChange={(e) => onAntigen(e.target.value)}>
            {ANTIGENS.filter((a) => a.code.endsWith("_elisa")).map((a) => <option key={a.code} value={a.code}>{t(a.label)}</option>)}
          </select>
        </label>
        <label>
          {t("양성 기준 (S/P)")}
          <span className="lr-inline">
            <select value={spec.op} onChange={(e) => setSpec({ op: e.target.value as ElisaSpec["op"] })} aria-label={t("비교")}>
              <option value=">">&gt;</option>
              <option value=">=">≥</option>
            </select>
            <input inputMode="decimal" value={spec.cutoff_sp ?? ""} onChange={(e) => setSpec({ cutoff_sp: num(e.target.value) })} aria-label="S/P" />
          </span>
        </label>
        <label>
          {t("기준 Titer (표기용)")}
          <input inputMode="numeric" value={spec.cutoff_titer ?? ""} onChange={(e) => setSpec({ cutoff_titer: num(e.target.value) })} />
        </label>
      </div>
      <details className="lr-ranges-edit">
        <summary>{t("역가 범위표 (Titer → G)")} <Tip text={t("키트 설명서의 역가군 범위입니다. Titer를 넣으면 이 표로 G가 자동으로 정해집니다.")} /></summary>
        <div className="lr-ranges-grid">
          {spec.ranges.map((r, i) => (
            <label key={i}>
              <span>G{r[0]}</span>
              <input inputMode="numeric" value={r[1] ?? ""} aria-label={t("G{g} 시작", { g: r[0] ?? i })} onChange={(e) => {
                const v = num(e.target.value);
                const ranges = spec.ranges.map((x) => [...x]);
                ranges[i][1] = v;
                if (i > 0 && v != null) ranges[i - 1][2] = v - 1; // 앞 칸 끝 = 이 칸 시작 - 1
                setSpec({ ranges });
              }} />
              <small>~ {r[2] ?? ""}</small>
            </label>
          ))}
        </div>
        <button type="button" className="link-btn" onClick={() => setSpec({ ranges: DEFAULT_RANGES.map((r) => [...r]) })}>{t("기본 범위표로")}</button>
      </details>
      <p className="cs-muted lr-paste-hint">{t("엑셀 성적서의 시료 표(Sample · O.D. · S/P · Titer …)를 복사해 첫 칸에 붙여 넣으면 한꺼번에 들어갑니다.")}</p>
      <div className="lb-scroll">
        <table className="lr-table lr-edit-table">
          <thead>
            <tr><th>Sample</th><th>O.D.</th><th>S/P ratio</th><th>Titer</th><th>G</th><th>{t("판정")}</th><th /></tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td><input value={r.sample} onPaste={(e) => onPaste(e, i)} onChange={(e) => set(i, { sample: e.target.value })} aria-label="Sample" /></td>
                <td><input inputMode="decimal" value={r.od ?? ""} onPaste={(e) => onPaste(e, i)} onChange={(e) => set(i, { od: num(e.target.value) })} aria-label="O.D." /></td>
                <td><input inputMode="decimal" value={r.sp ?? ""} onChange={(e) => set(i, { sp: num(e.target.value) })} aria-label="S/P" /></td>
                <td><input inputMode="numeric" value={r.titer ?? ""} onChange={(e) => set(i, { titer: num(e.target.value) != null ? Math.round(num(e.target.value)!) : null })} aria-label="Titer" /></td>
                <td><input inputMode="numeric" className="lr-g" value={r.titer_group ?? ""} onChange={(e) => onRows(rows.map((x, j) => (j === i ? { ...x, titer_group: num(e.target.value) } : x)))} aria-label="G" /></td>
                <td>
                  <select value={r.result} className={`is-${r.result}`} onChange={(e) => onRows(rows.map((x, j) => (j === i ? { ...x, result: e.target.value as LabResultValue } : x)))} aria-label={t("판정")}>
                    {RESULTS.map((x) => <option key={x.code} value={x.code}>{t(x.label)}</option>)}
                  </select>
                </td>
                <td><button type="button" className="link-btn" onClick={() => onRows(rows.filter((_, j) => j !== i))} aria-label={t("빼기")}>×</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="lr-edit-actions">
        <button type="button" onClick={() => onRows([...rows, { sample: String(rows.length + 1), result: "na", control: false }])}>+ {t("시료")}</button>
        {rows.length < 8 && (
          <button type="button" onClick={() => onRows([...rows, ...Array.from({ length: 8 - rows.length }, (_, k) => ({ sample: String(rows.length + k + 1), result: "na" as LabResultValue, control: false }))])}>
            {t("8줄 만들기")}
          </button>
        )}
        <span className="cs-muted">{t("시료 {n}수 · 평균 역가군 {m} · 양성 {p}", { n: rows.length, m: meanOf(counts) ?? "—", p: pos })}</span>
      </div>
      {rows.some((r) => r.titer_group != null) && <GroupBars counts={counts} />}
    </div>
  );
}

export function PcrEditor({ rows, ct, onChange }: { rows: LabSampleRow[]; ct: boolean; onChange: (r: LabSampleRow[]) => void }) {
  const t = useT();
  const set = (i: number, p: Partial<LabSampleRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const onPaste = (e: React.ClipboardEvent, start: number) => {
    const data = pasteRows(e.clipboardData.getData("text"));
    if (data.length < 2 && (data[0]?.length ?? 0) < 2) return;
    e.preventDefault();
    const next = [...rows];
    data.forEach((c, k) => {
      const [name, v] = c.map((x) => x.trim());
      const r = resultOf(v ?? "");
      const isNum = num(v ?? "") != null;
      next[start + k] = {
        sample: name, control: /대조|control|\([+-]\)/i.test(name),
        result: r ?? (isNum ? "positive" : "na"), value: isNum ? v : null,
      };
    });
    onChange(next);
  };
  return (
    <div className="lr-edit-pcr">
      <p className="cs-muted lr-paste-hint">{ct ? t("Ct값을 넣으면 양성, 비우면 음성으로 정해집니다 (바꿀 수 있음). 엑셀의 sample · CT 두 칸을 복사해 붙여 넣어도 됩니다.") : t("엑셀의 sample · 결과 두 칸을 복사해 붙여 넣어도 됩니다.")}</p>
      <table className="lr-table lr-edit-table">
        <thead>
          <tr><th>{t("시료")}</th>{ct && <th>Ct</th>}<th>{t("결과")}</th><th>{t("대조")}</th><th /></tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className={r.control ? "is-control" : ""}>
              <td><input value={r.sample} placeholder={t("예: 기관, 맹장편도 등")} onPaste={(e) => onPaste(e, i)} onChange={(e) => set(i, { sample: e.target.value })} aria-label={t("시료")} /></td>
              {ct && (
                <td>
                  <input inputMode="decimal" className="lr-ct" value={r.value ?? ""} placeholder="—" aria-label="Ct"
                    onChange={(e) => {
                      const v = e.target.value.trim();
                      set(i, { value: v || null, result: v ? (num(v) != null ? "positive" : resultOf(v) ?? r.result) : r.control ? r.result : "negative" });
                    }} />
                </td>
              )}
              <td>
                <div className="lb-seg lr-seg" role="radiogroup" aria-label={t("결과")}>
                  {RESULTS.filter((x) => x.code !== "na").map((x) => (
                    <button key={x.code} type="button" aria-pressed={r.result === x.code} className={`is-${x.code}`} onClick={() => set(i, { result: x.code })}>{t(x.label)}</button>
                  ))}
                </div>
              </td>
              <td><input type="checkbox" checked={r.control} onChange={(e) => set(i, { control: e.target.checked })} aria-label={t("대조 시료")} /></td>
              <td><button type="button" className="link-btn" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label={t("빼기")}>×</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="lr-edit-actions">
        <button type="button" onClick={() => onChange([...rows, { sample: "", result: "negative", control: false }])}>+ {t("시료 추가")}</button>
      </div>
    </div>
  );
}
