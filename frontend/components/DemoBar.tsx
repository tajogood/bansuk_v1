"use client";
/* '농장 데모 둘러보기'로 들어왔을 때 화면 구석의 표시: 가상 자료라는 것과 나가기. */
import { useEffect, useState } from "react";
import { api, isDemoSession, loadSession, saveSession } from "@/lib/api";
import { go } from "@/lib/base";
import { useT } from "@/lib/i18n";

export default function DemoBar() {
  const t = useT();
  const [on, setOn] = useState(false);
  useEffect(() => {
    const sync = () => setOn(isDemoSession(loadSession()));
    sync();
    window.addEventListener("bansuk-session", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("bansuk-session", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  useEffect(() => {
    document.body.classList.toggle("demo-on", on);
  }, [on]);
  if (!on) return null;
  const leave = () => {
    const s = loadSession();
    if (s) api.logout(s.token).catch(() => {});
    saveSession(null);
    go("/");
  };
  return (
    <div className="demo-bar" role="status">
      <b>{t("데모")}</b>
      <span>{t("가상 자료 · 저장되지 않음")}</span>
      <button type="button" onClick={leave}>{t("나가기")}</button>
    </div>
  );
}
