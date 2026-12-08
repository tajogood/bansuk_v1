"use client";

import { useState } from "react";
import LangToggle from "@/components/LangToggle";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";

/** 예전(휴대폰 번호로 만든) 계정의 첫 단계: 앞으로 로그인에 쓸 아이디(영문 아이디 또는 이메일)를 정한다. 정하면 번호로는 로그인하지 않는다. */
export default function SetEmail({
  session,
  knownPin,
  onDone,
  onCancel,
}: {
  session: Session;
  /** 방금 로그인·비밀번호 설정에 쓴 비밀번호 (있으면 다시 묻지 않는다) */
  knownPin: string | null;
  onDone: (s: Session) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const [email, setEmail] = useState("");
  const [pin, setPin] = useState(knownPin ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const v = email.trim().toLowerCase();
  const ok = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(v) || (/^[a-z0-9][a-z0-9._-]{2,49}$/.test(v) && /[a-z]/.test(v));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.setEmail(session.token, email.trim(), pin);
      onDone({ ...session, user: r.user, farms: r.farms });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("등록하지 못했습니다"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="login" onSubmit={submit}>
      <div className="brand">
        <span className="brand-mark" aria-hidden><svg viewBox="0 0 32 32" width="24" height="24"><ellipse cx="16" cy="17" rx="10" ry="12.5" fill="#f6f2e4" /><circle cx="16" cy="19" r="5.2" fill="#e8a900" /></svg></span>
        <span>{t("{name}님", { name: session.user.name })}</span>
        <span className="an-spacer" />
        <LangToggle />
      </div>
      <h1>{t("로그인 아이디 정하기")}</h1>
      <p className="muted">{t("이제 휴대폰 번호 대신 아이디로 로그인합니다. 앞으로 쓸 아이디(영문 소문자·숫자 3자 이상, 또는 이메일)를 정해 주세요. 비밀번호는 그대로입니다.")}</p>
      <label>
        {t("아이디")}
        <input type="text" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          placeholder={t("아이디 또는 이메일")} value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required />
      </label>
      {!knownPin && (
        <label>
          {t("지금 비밀번호")}
          <input type="password" autoComplete="current-password" value={pin} onChange={(e) => setPin(e.target.value)} required />
        </label>
      )}
      {error && <p className="warn warn-error">{error}</p>}
      <button className="btn-primary" type="submit" disabled={busy || !ok || !pin}>
        {busy ? t("저장 중") : t("아이디 저장")}
      </button>
      <button type="button" className="link-btn center" onClick={onCancel}>
        {t("다른 계정으로 로그인")}
      </button>
    </form>
  );
}
