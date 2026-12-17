"use client";

/* 비교 기준 관리 (컨설팅사 직원은 보기·자체 데이터 다시 계산, 관리자는 품종사 기준표 등록, 플랫폼 관리자는 공용 기준). */
import { useEffect, useState } from "react";
import RefManager from "@/components/RefManager";
import { loadSession } from "@/lib/api";
import { useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import NeedLogin from "@/components/NeedLogin";

export default function ReferencesPage() {
  const t = useT();
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => setSession(loadSession()), []);
  if (!session) return <div className="bh"><p><NeedLogin /></p></div>;
  const role = session.user.role;
  if (role.startsWith("farm_")) return <div className="bh"><p>{t("컨설팅사 직원만 볼 수 있습니다.")}</p></div>;
  const platform = role === "platform_admin";
  return <RefManager token={session.token} mode={platform ? "platform" : "consultancy"} isAdmin={platform || role === "admin"} />;
}
