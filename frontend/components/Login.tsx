"use client";

import { useEffect, useState } from "react";
import LangToggle from "@/components/LangToggle";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";

export function formatPhone(v: string) {
  const d = v.replace(/\D/g, "").slice(0, 11);
  if (d.length < 4) return d;
  if (d.length < 8) return `${d.slice(0, 3)}-${d.slice(3)}`;
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
}

export default function Login({ onLogin }: { onLogin: (s: Session, pin: string) => void }) {
  const t = useT();
  const [id, setId] = useState("");
  const [pin, setPin] = useState("");
  const [demo, setDemo] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  useEffect(() => {
    api.demoAvailable().then((r) => setDemo(r.available), () => setDemo(false));
  }, []);
  const tryDemo = async () => {
    setDemoBusy(true);
    setError(null);
    try {
      onLogin(await api.demoStart(), "");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("데모를 열지 못했습니다"));
    } finally {
      setDemoBusy(false);
    }
  };
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onLogin(await api.login(id.trim(), pin), pin);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("로그인하지 못했습니다"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <aside className="auth-art" aria-hidden>
        <div className="auth-brand">
          <svg viewBox="0 0 32 32" width="36" height="36">
            <ellipse cx="16" cy="17" rx="10" ry="12.5" fill="#f6f2e4" />
            <circle cx="16" cy="19" r="5.2" fill="#e8a900" />
          </svg>
        </div>
        <div className="auth-copy">
          <p className="auth-lead">{t("농장의 매일 기록과 수의 진단을 한곳에서 봅니다.")}</p>
          <p>{t("산란율, 폐사, 접종, 부검 결과까지 계군 하나의 이력으로 이어집니다.")}</p>
        </div>
        <svg className="auth-curve" viewBox="0 0 600 260" preserveAspectRatio="none">
          <defs>
            <linearGradient id="ac" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="#e8a900" stopOpacity="0.35" />
              <stop offset="1" stopColor="#e8a900" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[60, 110, 160, 210].map((y) => (
            <line key={y} x1="0" x2="600" y1={y} y2={y} stroke="#2b5a48" strokeWidth="1" />
          ))}
          <path className="auth-curve-area" d="M0,250 C60,250 90,248 120,240 C150,230 165,120 200,70 C230,40 260,34 300,36 C380,40 460,58 600,92 L600,260 L0,260 Z" fill="url(#ac)" />
          <path className="auth-curve-line" d="M0,250 C60,250 90,248 120,240 C150,230 165,120 200,70 C230,40 260,34 300,36 C380,40 460,58 600,92" fill="none" stroke="#e8a900" strokeWidth="3" />
          <path d="M0,250 C70,250 100,249 130,244 C165,236 185,150 220,104 C250,72 280,64 320,66 C400,72 470,92 600,128" fill="none" stroke="#7fa08e" strokeWidth="1.6" strokeDasharray="5 5" />
        </svg>
        <p className="auth-legend">
          <span><i className="lg-y" />{t("이번 계군")}</span>
          <span><i className="lg-g" />{t("같은 일령 과거 계군")}</span>
        </p>
      </aside>
    <form className="login" onSubmit={submit}>
      <div className="brand">
        <span className="brand-mark" aria-hidden><svg viewBox="0 0 32 32" width="24" height="24"><ellipse cx="16" cy="17" rx="10" ry="12.5" fill="#f6f2e4" /><circle cx="16" cy="19" r="5.2" fill="#e8a900" /></svg></span>
        <span className="an-spacer" />
        <LangToggle />
      </div>
      <h1>{t("로그인")}</h1>
      <p className="muted">{t("한 번 로그인하면 이 기기에서는 다시 묻지 않습니다.")}</p>
      <label>
        {t("아이디")}
        <input
          type="text"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder={t("아이디 또는 이메일")}
          value={id}
          onChange={(e) => setId(e.target.value)}
          required
        />
      </label>
      <label>
        {t("비밀번호")}
        <input
          type="password"
          autoComplete="current-password"
          maxLength={64}
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          required
        />
      </label>
      {error && <p className="warn warn-error">{error}</p>}
      <button className="btn-primary" type="submit" disabled={busy || id.trim().length < 3 || !pin}>
        {busy ? t("확인 중") : t("로그인")}
      </button>
      {demo && (
        <button className="btn-ghost login-demo" type="button" onClick={tryDemo} disabled={demoBusy}>
          {demoBusy ? t("여는 중") : t("농장 데모 둘러보기")}
        </button>
      )}
      {demo && <p className="login-help">{t("가상 농장의 농장주 화면을 봅니다. 자료는 모두 가짜이고 저장되지 않습니다.")}</p>}
    </form>
    </div>
  );
}
