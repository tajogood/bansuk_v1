"use client";

/**
 * 플랫폼 관리자 첫 화면: 컨설팅사 등록, 각 컨설팅사의 관리자 계정 만들기·비밀번호 초기화.
 * 농장·기록·백신 프로그램은 보이지 않는다 (그건 각 컨설팅사 관리자가 직접 한다).
 */
import { useCallback, useEffect, useState } from "react";
import { formatPhone } from "@/components/Login";
import { ApiError, platformApi, type PlatformAdminRow, type PlatformConsultancy } from "@/lib/api";
import { locale, useT } from "@/lib/i18n";
import "../app/analysis.css";
import "../app/admin.css";

type Draft = { id?: number; name: string; note: string; active: boolean };
type AdminDraft = { cid: number; cname: string; name: string; email: string; phone: string };
type Issued = { name: string; login: string; pin: string; reset: boolean };

const fmtTime = (s: string | null) =>
  s ? new Date(s + (s.endsWith("Z") ? "" : "Z")).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" }) : "";

export default function PlatformAdmin({ token, embedded = false }: { token: string; embedded?: boolean }) {
  const t = useT();
  const [rows, setRows] = useState<PlatformConsultancy[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [adminDraft, setAdminDraft] = useState<AdminDraft | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    platformApi.list(token).then((r) => setRows(r.consultancies)).catch((e) => setError(e instanceof ApiError ? e.message : String(e)));
  }, [token]);
  useEffect(reload, [reload]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setBusy(true);
    setFormError(null);
    try {
      const body = { name: draft.name.trim(), note: draft.note.trim() || null, active: draft.active };
      if (draft.id) await platformApi.update(token, draft.id, body);
      else await platformApi.create(token, body);
      setDraft(null);
      reload();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const saveAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminDraft) return;
    setBusy(true);
    setFormError(null);
    try {
      const r = await platformApi.createAdmin(token, adminDraft.cid, { name: adminDraft.name.trim(), email: adminDraft.email.trim(), phone: adminDraft.phone.trim() || null });
      setAdminDraft(null);
      setIssued({ name: r.admin.name, login: r.admin.email || formatPhone(r.admin.phone ?? ""), pin: r.temp_pin, reset: false });
      reload();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const resetPin = async (a: PlatformAdminRow) => {
    if (!window.confirm(t("{name}님의 비밀번호를 초기화할까요? 지금 쓰는 비밀번호로는 더 로그인할 수 없습니다.", { name: a.name }))) return;
    try {
      const r = await platformApi.resetPin(token, a.id);
      setIssued({ name: r.admin.name, login: r.admin.email || formatPhone(r.admin.phone ?? ""), pin: r.temp_pin, reset: true });
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  };

  const copyIssued = () => {
    if (!issued) return;
    const msg = t("아이디: {login}\n임시 비밀번호: {pin}\n처음 로그인할 때 새 비밀번호를 정해 주세요.", { login: issued.login, pin: issued.pin });
    navigator.clipboard?.writeText(msg).catch(() => undefined);
  };

  return (
    <div className={embedded ? "" : "an-wrap"}>
      {!embedded && (
        <header className="an-head">
          <h1>{t("컨설팅사 관리")}</h1>
          <span className="an-spacer" />
        </header>
      )}
      <p className="an-muted an-pad">
        {t("컨설팅사마다 농장·직원·백신 목록·프로그램·규칙이 따로 있고, 다른 컨설팅사의 것은 보이지 않습니다. 여기서는 컨설팅사를 만들고 그 회사의 첫 관리자 계정만 만들어 주세요. 농장과 직원은 그 관리자가 직접 등록합니다.")}
      </p>
      {error && <p className="an-error an-pad">{error}</p>}
      <div className="ad-body">
        <section className="an-card">
          <div className="ad-toolbar">
            <span className="an-muted">{t("컨설팅사 {n}곳", { n: rows.length })}</span>
            <span className="an-spacer" />
            <button type="button" className="ad-btn an-primary" onClick={() => { setFormError(null); setDraft({ name: "", note: "", active: true }); }}>
              {t("컨설팅사 만들기")}
            </button>
          </div>
          <table className="ad-table">
            <thead>
              <tr>
                <th>{t("컨설팅사")}</th>
                <th className="num">{t("농장")}</th>
                <th className="num">{t("직원")}</th>
                <th>{t("관리자 계정")}</th>
                <th>{t("상태")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} className={c.active ? "" : "is-off"}>
                  <td>
                    <span className="strong">{c.name}</span>
                    {c.note && <small className="an-muted" style={{ display: "block" }}>{c.note}</small>}
                  </td>
                  <td className="num">{c.farms}</td>
                  <td className="num">{c.staff}</td>
                  <td>
                    {c.admins.length ? (
                      <ul className="pf-admins">
                        {c.admins.map((a) => (
                          <li key={a.id}>
                            <span>{a.name}</span>
                            <span className="an-muted">{a.email ?? (a.phone ? formatPhone(a.phone) : "")}</span>
                            {!a.email && <span className="ad-badge s-temp">{t("아이디 미등록")}</span>}
                            {a.status === "temp" && <span className="ad-badge s-temp">{t("첫 로그인 전")}</span>}
                            {a.status === "inactive" && <span className="ad-badge s-inactive">{t("꺼짐")}</span>}
                            {a.last_login_at && <span className="an-muted">{t("마지막 로그인 {at}", { at: fmtTime(a.last_login_at) })}</span>}
                            {a.status !== "inactive" && (
                              <button type="button" className="an-mini" onClick={() => resetPin(a)}>{t("비밀번호 초기화")}</button>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="an-muted">{t("아직 없음")}</span>
                    )}
                  </td>
                  <td>
                    <span className={`ad-badge ${c.active ? "s-active" : "s-inactive"}`}>{c.active ? t("사용 중") : t("꺼짐")}</span>
                  </td>
                  <td className="ad-actions">
                    {c.active && (
                      <button type="button" className="an-mini" onClick={() => { setFormError(null); setAdminDraft({ cid: c.id, cname: c.name, name: "", email: "", phone: "" }); }}>
                        {t("관리자 추가")}
                      </button>
                    )}
                    <button type="button" className="an-mini" onClick={() => { setFormError(null); setDraft({ id: c.id, name: c.name, note: c.note ?? "", active: c.active }); }}>
                      {t("고치기")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && !error && <p className="an-empty">{t("아직 컨설팅사가 없습니다. 먼저 하나 만들어 주세요.")}</p>}
        </section>
      </div>

      {draft && (
        <div className="ad-drawer-bg" onClick={() => setDraft(null)}>
          <form className="ad-drawer" onClick={(e) => e.stopPropagation()} onSubmit={save}>
            <h2>{draft.id ? t("컨설팅사 고치기") : t("컨설팅사 만들기")}</h2>
            <label>
              {t("이름")}
              <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required maxLength={100} autoFocus />
            </label>
            <label>
              {t("메모")}
              <input value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} maxLength={300} placeholder={t("담당자, 계약 기간 등")} />
            </label>
            {draft.id && (
              <label className="an-check">
                <input type="checkbox" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />
                {t("사용 중 (끄면 이 컨설팅사 직원은 로그인할 수 없습니다)")}
              </label>
            )}
            {!draft.id && <p className="an-muted">{t("만들면 기본 백신 제품 목록과 엔진 기본 규칙이 들어갑니다. 백신 프로그램은 비어 있습니다.")}</p>}
            {formError && <p className="an-error">{formError}</p>}
            <div className="an-actions">
              <button type="button" onClick={() => setDraft(null)}>{t("취소")}</button>
              <button type="submit" className="an-primary" disabled={busy}>{t("저장")}</button>
            </div>
          </form>
        </div>
      )}

      {adminDraft && (
        <div className="ad-drawer-bg" onClick={() => setAdminDraft(null)}>
          <form className="ad-drawer" onClick={(e) => e.stopPropagation()} onSubmit={saveAdmin}>
            <h2>{t("{name} 관리자 추가", { name: adminDraft.cname })}</h2>
            <label>
              {t("이름")}
              <input value={adminDraft.name} onChange={(e) => setAdminDraft({ ...adminDraft, name: e.target.value })} required autoFocus />
            </label>
            <label>
              {t("로그인 아이디 (영문 또는 이메일)")}
              <input type="text" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={adminDraft.email}
                onChange={(e) => setAdminDraft({ ...adminDraft, email: e.target.value })} placeholder={t("예: bansuk 또는 name@example.com")} required />
            </label>
            <label>
              {t("휴대폰 번호 (연락처, 선택)")}
              <input type="tel" value={adminDraft.phone} onChange={(e) => setAdminDraft({ ...adminDraft, phone: formatPhone(e.target.value) })} placeholder="010-0000-0000" />
            </label>
            <p className="an-muted">{t("저장하면 임시 비밀번호(숫자 6자리)가 한 번만 보입니다.")}</p>
            {formError && <p className="an-error">{formError}</p>}
            <div className="an-actions">
              <button type="button" onClick={() => setAdminDraft(null)}>{t("취소")}</button>
              <button type="submit" className="an-primary" disabled={busy}>{t("저장")}</button>
            </div>
          </form>
        </div>
      )}

      {issued && (
        <div className="ad-drawer-bg ad-center">
          <div className="ad-issued" role="dialog" aria-modal="true" aria-labelledby="pf-issued-title">
            <h2 id="pf-issued-title">
              {t(issued.reset ? "{name}님 비밀번호를 초기화했습니다" : "{name}님 계정을 만들었습니다", { name: issued.name })}
            </h2>
            <dl>
              <dt>{t("아이디")}</dt>
              <dd className="num">{issued.login}</dd>
              <dt>{t("임시 비밀번호")}</dt>
              <dd className="ad-pin num">{issued.pin}</dd>
            </dl>
            <p>{t("이 번호는 지금 한 번만 보입니다. 본인에게 알려 주세요. 7일 안에 로그인해 새 비밀번호를 정해야 하고, 지나면 다시 초기화해야 합니다.")}</p>
            <div className="an-actions">
              <button type="button" onClick={copyIssued}>{t("안내 문구 복사")}</button>
              <button type="button" className="an-primary" onClick={() => setIssued(null)}>{t("확인했습니다")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
