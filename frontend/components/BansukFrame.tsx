"use client";
import { go, stripBase } from "@/lib/base";

/* 반석 계정 데스크탑 틀: 왼쪽 메뉴 + 넓은 본문 + ⌘K 빠른 이동.
   농장주 계정과 로그인 전에는 아무것도 감싸지 않는다 (농장주 입력은 휴대폰 화면). */
import { HelpButton } from "./help/Help";
import { useEffect, useMemo, useRef, useState } from "react";
import LangToggle from "./LangToggle";
import NotificationBell from "./NotificationBell";
import { installMonitor } from "@/lib/monitor";
import { api, loadSession, saveSession } from "@/lib/api";
import { pickFarm, rememberFarm } from "@/lib/currentFarm";
import { farmMenu } from "@/lib/farmMenu";
import { brand, useT } from "@/lib/i18n";
import type { Session } from "@/lib/types";
import { getViewMode, setViewMode, type ViewMode } from "@/lib/viewMode";
import "../app/bansuk.css";
import "../app/theme.css";
import "../app/palettes.css";
import ThemePicker, { PALETTES, type Mode, type Palette } from "./ThemePicker";

const BANSUK = new Set(["bansuk_vet", "bansuk_staff", "admin", "lab_researcher"]);
const ROLE: Record<string, string> = { admin: "관리자", bansuk_vet: "수의사", bansuk_staff: "직원 (운영)", lab_researcher: "연구원 (검사실)", platform_admin: "플랫폼 관리자" };

type Item = { href: string; label: string; group: string; icon: string; hide?: boolean };

/* 단순한 선 아이콘 (24px 격자, stroke) */
const ICONS: Record<string, string> = {
  home: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  case: "M9 3h6M10 3v4l-5 9a3 3 0 0 0 2.6 4.5h8.8A3 3 0 0 0 19 16l-5-9V3",
  vaccine: "M18 2l4 4M17 7l-9.5 9.5L4 20M14 4l6 6M11 7l6 6M7 11l3 3",
  lab: "M6 3h12M8 3v7l-4 9a2 2 0 0 0 1.8 3h12.4a2 2 0 0 0 1.8-3l-4-9V3M7 15h10",
  map: "M12 21s-7-6.5-7-12a7 7 0 0 1 14 0c0 5.5-7 12-7 12zM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  photo: "M4 7h3l2-3h6l2 3h3v13H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  chart: "M4 20V4M4 20h16M8 16l4-5 3 3 5-7",
  report: "M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6",
  users: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M17 11a3 3 0 1 0 0-6M22 21a6 6 0 0 0-4-5.6",
  farm: "M3 21V10l6-4 6 4v11M15 21V13l3-2 3 2v8M7 21v-5h4v5M2 21h20",
  pencil: "M4 20h4L19 9l-4-4L4 16zM14 6l4 4",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  truck: "M3 6h11v10H3zM14 10h4l3 3v3h-7M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
  shield: "M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3zM9 12l2 2 4-4",
  phone: "M8 2h8a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 18h2",
  inbox: "M4 13h4l2 3h4l2-3h4M4 13l2-8h12l2 8v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z",
};

export function Icon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={ICONS[name]} />
    </svg>
  );
}

function Palette({ items, farms, onClose }: { items: Item[]; farms: { id: number; name: string }[]; onClose: () => void }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const results = useMemo(() => {
    const all = [
      ...farms.map((f) => ({ href: `/?farm=${f.id}`, label: f.name, kind: t("농장"), icon: "farm" })),
      ...items.map((i) => ({ href: i.href, label: i.label, kind: t("메뉴"), icon: i.icon })),
    ];
    const s = q.trim().toLowerCase();
    return (s ? all.filter((r) => r.label.toLowerCase().includes(s)) : all).slice(0, 12);
  }, [q, farms, items, t]);
  const go = (href: string) => {
    go(href);
  };
  return (
    <div className="pal-backdrop" onMouseDown={onClose}>
      <div className="pal" role="dialog" aria-modal="true" aria-label={t("빠른 이동")} onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={input}
          value={q}
          placeholder={t("농장 이름이나 메뉴를 입력하세요")}
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((s) => Math.min(results.length - 1, s + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === "Enter" && results[sel]) go(results[sel].href);
            else if (e.key === "Escape") onClose();
          }}
        />
        <ul>
          {results.length === 0 && <li className="pal-empty">{t("찾는 항목이 없습니다")}</li>}
          {results.map((r, i) => (
            <li key={r.href + r.label}>
              <button type="button" className={i === sel ? "is-sel" : ""} onMouseEnter={() => setSel(i)} onClick={() => go(r.href)}>
                <Icon name={r.icon} />
                <span>{r.label}</span>
                <small>{r.kind}</small>
              </button>
            </li>
          ))}
        </ul>
        <footer>
          <span><kbd>↑</kbd><kbd>↓</kbd> {t("이동")}</span>
          <span><kbd>Enter</kbd> {t("열기")}</span>
          <span><kbd>Esc</kbd> {t("닫기")}</span>
        </footer>
      </div>
    </div>
  );
}

export default function BansukFrame({ children }: { children: React.ReactNode }) {
  const t = useT();
  const [s, setS] = useState<Session | null>(null);
  const [path, setPath] = useState("");
  const [pal, setPal] = useState(false);
  const [mode, setModeState] = useState<Mode>("auto");
  const [palette, setPaletteState] = useState<Palette>("default");
  const [sysDark, setSysDark] = useState(false);
  // 저장된 로그인·테마를 다 읽기 전에는 테마를 건드리지 않는다 (layout의 첫 그림 스크립트가 먼저 맞춰 둠)
  const [ready, setReady] = useState(false);
  const [picker, setPicker] = useState(false);
  const theme: "light" | "dark" = mode === "auto" ? (sysDark ? "dark" : "light") : mode;
  const [mini, setMini] = useState(false);
  const [view, setView] = useState<ViewMode>("mobile");
  useEffect(() => installMonitor(), []);
  useEffect(() => {
    const sync = () => setView(getViewMode());
    sync();
    window.addEventListener("farm-view", sync);
    return () => window.removeEventListener("farm-view", sync);
  }, []);
  useEffect(() => {
    try {
      const saved = localStorage.getItem("bansuk_theme");
      if (saved === "light" || saved === "dark" || saved === "auto") setModeState(saved);
      const pal = localStorage.getItem("bansuk_palette");
      if (pal && PALETTES.some((p) => p.id === pal)) setPaletteState(pal as Palette);
      setMini(localStorage.getItem("bansuk_side") === "mini");
    } catch {
      /* 무시 */
    }
  }, []);
  useEffect(() => {
    const sync = () => setS(loadSession());
    sync();
    setPath(stripBase(window.location.pathname) + window.location.search);
    const open = () => setPal(true);
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPal((p) => !p);
      }
    };
    window.addEventListener("bansuk-session", sync);
    window.addEventListener("storage", sync);
    window.addEventListener("bansuk-palette", open);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("bansuk-session", sync);
      window.removeEventListener("storage", sync);
      window.removeEventListener("bansuk-palette", open);
      window.removeEventListener("keydown", key);
    };
  }, []);

  const isPlatform = !!s && s.user.role === "platform_admin";
  const isBansuk = !!s && (BANSUK.has(s.user.role) || isPlatform);
  // 농장주는 PC 화면을 고른 경우에만 데스크탑 틀을 쓴다 (입력 화면 /?mode=input 은 휴대폰 화면 그대로 가운데에)
  const farmPc = !!s && !isBansuk && view === "pc";
  const on = !!s && !s.user.must_change_pin && !s.user.needs_email && (isBansuk || farmPc);
  useEffect(() => {
    if (!ready) return;
    document.documentElement.classList.remove("bs-pre");
    document.body.classList.toggle("bs-on", on);
    // 역할별 테마: 반석은 네이비·틸, 농장은 포레스트 그린 (상태 색의 뜻은 같다)
    document.body.classList.toggle("bs-role-bansuk", on && isBansuk);
    document.body.classList.toggle("bs-role-farm", on && !isBansuk);
    // 어두운 테마는 반석 화면에서만 (농장주·로그인 화면은 항상 밝게)
    if (on && theme === "dark") document.documentElement.dataset.theme = "dark";
    else delete document.documentElement.dataset.theme;
    // 색 테마: '기본'이면 역할별 색 그대로
    if (on && palette !== "default") document.documentElement.dataset.palette = palette;
    else delete document.documentElement.dataset.palette;
    window.dispatchEvent(new Event("bansuk-theme"));
  }, [ready, on, theme, isBansuk, palette]);
  // '자동'은 기기의 밝기 설정을 따른다 (바뀌면 바로)
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    setReady(true);
    if (!mq) return;
    const sync = () => setSysDark(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);
  const save = (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* 무시 */
    }
  };
  const setMode = (m: Mode) => { setModeState(m); save("bansuk_theme", m); };
  const setPalette = (p: Palette) => { setPaletteState(p); save("bansuk_palette", p); };
  // 휴대폰 농장 화면: 첫 화면이 아닌 곳(경영 대시보드·생산 통계 등)에서는 위에 '처음 화면' 줄을 둔다
  const farmMobileSub = !!s && !isBansuk && view === "mobile" && !s.user.must_change_pin && !s.user.needs_email
    && path.split("?")[0] !== "/" && path.split("?")[0] !== "";
  if (farmMobileSub) {
    const fidM = pickFarm(s, Number(new URLSearchParams(path.split("?")[1] ?? "").get("farm")) || null);
    return (
      <>
        <nav className="fm-top" aria-label={t("화면 이동")}>
          <a href={`/?farm=${fidM}`}>‹ {t("처음 화면")}</a>
          <a href={`/?farm=${fidM}&tab=menu`}>{t("메뉴")}</a>
        </nav>
        {children}
      </>
    );
  }
  if (!on || !s) return <>{children}</>;

  const urlFarm = Number(new URLSearchParams(path.split("?")[1] ?? "").get("farm")) || null;
  const fid = pickFarm(s, urlFarm);
  const myFarm = s.farms.find((f) => f.id === fid) ?? s.farms[0];
  const myGroup = myFarm?.group ?? null;
  const switchFarm = (id: number) => {
    rememberFarm(id);
    const u = new URL(window.location.href);
    // 농장마다 다른 기록을 보는 화면(계군 성적표 등)은 그 농장 첫 화면으로
    if (u.pathname.startsWith("/flock-card")) u.pathname = "/";
    u.searchParams.set("farm", String(id));
    u.searchParams.delete("flock");
    u.searchParams.delete("keys");
    go(stripBase(u.pathname) + u.search);
  };
  const role = s.user.role;
  const farmItems: Item[] = farmMenu(t, role, fid, myGroup, isBansuk);

  const researcherItems: Item[] = [
    { href: "/desk/", label: t("검사 접수함"), group: t("검사 업무"), icon: "inbox" },
    { href: "/lab/", label: t("검사 성적서"), group: t("검사 업무"), icon: "lab" },
    { href: "/clients/", label: t("의뢰처·과제"), group: t("검사 업무"), icon: "users" },
    { href: "/sero/", label: t("혈청 패턴"), group: t("검사 업무"), icon: "chart" },
    { href: "/lab-farms/", label: t("농장 목록"), group: t("농장"), icon: "farm" },
  ];
  const items: Item[] = isPlatform ? [
    { href: "/", label: t("플랫폼 관리"), group: t("설정"), icon: "users" },
    { href: "/references/", label: t("공용 비교 기준"), group: t("설정"), icon: "chart" },
  ] : role === "lab_researcher" ? researcherItems : !isBansuk ? farmItems : [
    { href: "/", label: t("전체 농장 현황"), group: t("대시보드"), icon: "home" },
    { href: "/benchmark/", label: t("농장 성적 비교"), group: t("대시보드"), icon: "chart" },
    { href: "/flock-compare/", label: t("계군 비교"), group: t("대시보드"), icon: "chart" },
    { href: "/group/", label: t("그룹 현황"), group: t("대시보드"), icon: "farm" },
    { href: "/biosec/", label: t("방역 현황"), group: t("대시보드"), icon: "shield" },
    { href: "/cases/", label: t("폐사·부검"), group: t("현황"), icon: "case" },
    { href: "/epidemic/", label: t("최근 유행 질병"), group: t("현황"), icon: "map" },
    { href: "/consultations/", label: t("컨설팅 관리"), group: t("관리"), icon: "report", hide: s.token.startsWith("demo_") },
    { href: "/advice-rules/", label: t("조언 규칙"), group: t("관리"), icon: "pencil" },
    { href: "/vaccines/", label: t("백신 프로그램·접종"), group: t("관리"), icon: "vaccine" },
    { href: "/desk/", label: t("검사 접수함"), group: t("관리"), icon: "inbox" },
    { href: "/lab/", label: t("검사 성적서"), group: t("관리"), icon: "lab" },
    { href: "/clients/", label: t("의뢰처·과제"), group: t("관리"), icon: "users" },
    { href: "/photos/", label: t("부검 사진 태깅"), group: t("관리"), icon: "photo" },
    { href: "/opinion-engine/", label: t("소견 엔진"), group: t("관리"), icon: "pencil" },
    { href: "/sero/", label: t("혈청 패턴"), group: t("분석"), icon: "chart" },
    { href: "/stats/", label: t("생산 통계"), group: t("분석"), icon: "chart" },
    { href: "/analysis/", label: t("데이터 분석기"), group: t("분석"), icon: "chart" },
    { href: "/report/", label: t("계군 성적 보고서"), group: t("분석"), icon: "report" },
    { href: "/references/", label: t("비교 기준"), group: t("분석"), icon: "chart" },
    { href: "/weather/", label: t("기상 위험 엔진"), group: t("분석"), icon: "map" },
    { href: "/ventilation/", label: t("환기 시뮬레이션"), group: t("분석"), icon: "farm" },
    { href: "/admin/", label: t("계정·농장 관리"), group: t("설정"), icon: "users", hide: s.user.role !== "admin" },
    { href: "/help/", label: t("사용법 전체 보기"), group: t("도움말"), icon: "report" },
  ].filter((i) => !i.hide);
  const active = (href: string) =>
    href === "/" || (href.startsWith("/?farm=") && !href.includes("mode=") && !href.includes("view=")) ? path === "/" || (path.startsWith("/?") && !path.includes("mode=input") && !path.includes("view=barn")) : href.startsWith("/?") ? path === href : path.startsWith(href.split("?")[0]);
  const groups = [...new Set(items.map((i) => i.group))];
  const toggleMini = () => {
    const next = !mini;
    setMini(next);
    try {
      localStorage.setItem("bansuk_side", next ? "mini" : "full");
    } catch {
      /* 무시 */
    }
  };

  return (
    <div className={`bs-app${mini ? " is-mini" : ""}`}>
      <aside className="bs-side">
        <button type="button" className="bs-collapse" onClick={toggleMini} aria-expanded={!mini}
          aria-label={mini ? t("메뉴 펼치기") : t("메뉴 접기")} title={mini ? t("메뉴 펼치기") : t("메뉴 접기")}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M15 6l-6 6 6 6" />
          </svg>
        </button>
        <a className="bs-brand" href="/">
          <span className="bs-mark" aria-hidden>
            <svg viewBox="0 0 32 32" width="32" height="32">
              <ellipse cx="16" cy="17" rx="10" ry="12.5" fill="#f6f2e4" />
              <circle cx="16" cy="19" r="5.2" fill="#e8a900" />
            </svg>
          </span>
          <span>
            <strong>{isPlatform ? t("플랫폼 관리") : brand("반석LTC")}</strong>
            <small>{isPlatform ? t("플랫폼 운영") : role === "lab_researcher" ? t("검사 업무") : isBansuk ? t("농장 관리") : myGroup?.name ?? myFarm?.name}</small>
          </span>
        </a>
        {!isBansuk && s.farms.length > 1 && (
          <label className="bs-farmpick">
            <span>{t("농장")}</span>
            <select value={fid} onChange={(e) => switchFarm(Number(e.target.value))} aria-label={t("농장 바꾸기")}>
              {s.farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </label>
        )}
        <button type="button" className="bs-find" onClick={() => setPal(true)}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-4-4" />
          </svg>
          {t("찾기")}
          <kbd>⌘K</kbd>
        </button>
        <HelpButton />
        <nav className="bs-nav">
          {groups.map((g) => (
            <div key={g} className="bs-group">
              <p>{g}</p>
              {items
                .filter((i) => i.group === g)
                .map((i) => (
                  <a key={i.href} href={i.href} className={active(i.href) ? "is-on" : ""} aria-current={active(i.href) ? "page" : undefined}
                    title={mini ? i.label : undefined} aria-label={mini ? i.label : undefined}>
                    <Icon name={i.icon} />
                    <span className="bs-label">{i.label}</span>
                  </a>
                ))}
            </div>
          ))}
        </nav>
        {farmPc && (
          <button type="button" className="bs-viewbtn" onClick={() => setViewMode("mobile")}>
            <Icon name="phone" />
            <span>{t("모바일 화면으로 보기")}</span>
          </button>
        )}
        <div className="bs-user">
          <span className="bs-avatar" aria-hidden>{s.user.name.slice(0, 1)}</span>
          <div className="bs-user-id">
            <strong>{s.user.name}</strong>
            <small>{t(ROLE[s.user.role] ?? ({ farm_owner: "농장주", farm_manager: "관리인", farm_worker: "동 담당", farm_viewer: "열람" } as Record<string, string>)[s.user.role] ?? "농장주")}</small>
          </div>
          {!isPlatform && <NotificationBell token={s.token} />}
        </div>
        <div className="bs-user-tools">
          <LangToggle className="link" />
          <button type="button" className="bs-theme" onClick={() => setPicker((v) => !v)} aria-expanded={picker} aria-haspopup="dialog" aria-label={t("테마 고르기")}>
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.8-.9 1.8-1.9 0-.5-.2-.9-.5-1.3-.3-.3-.5-.8-.5-1.3 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4c0-4.3-4-7.7-9-7.7z" />
              <circle cx="7.5" cy="11" r="1" fill="currentColor" /><circle cx="10.5" cy="7.5" r="1" fill="currentColor" /><circle cx="15" cy="7.5" r="1" fill="currentColor" />
            </svg>
            {t("테마")}
          </button>
          {picker && <ThemePicker mode={mode} palette={palette} setMode={setMode} setPalette={setPalette} onClose={() => setPicker(false)} />}
          <button
            type="button"
            className="link"
            onClick={() => {
              api.logout(s.token).catch(() => {});
              saveSession(null);
              go("/");
            }}
          >
            {t("로그아웃")}
          </button>
        </div>
      </aside>
      <div className="bs-main">
        {children}
      </div>
      {pal && <Palette items={items} farms={s.farms} onClose={() => setPal(false)} />}
    </div>
  );
}
