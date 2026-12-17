"use client";
/* '로그인이 필요합니다' 안내. 페이지는 처음 그릴 때 아직 저장된 로그인을 읽기 전이라
   잠깐 '로그인 없음'으로 보인다 — 그 순간에 안내가 번쩍 보이지 않도록, 화면에 붙은 뒤
   정말 로그인이 없을 때만 보여준다. */
import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";

export default function NeedLogin() {
  const t = useT();
  const [show, setShow] = useState(false);
  useEffect(() => {
    let has = false;
    try {
      has = !!localStorage.getItem("bansuk.session");
    } catch {
      /* 무시 */
    }
    if (!has) {
      setShow(true);
      return;
    }
    // 로그인이 있으면 페이지가 곧 다시 그려진다. 그래도 안 바뀌면(만료 등) 잠시 뒤 안내
    const id = window.setTimeout(() => setShow(true), 1500);
    return () => window.clearTimeout(id);
  }, []);
  if (!show) return null;
  return (
    <>
      {t("로그인이 필요합니다.")} <a href="/">{t("로그인하기")}</a>
    </>
  );
}
