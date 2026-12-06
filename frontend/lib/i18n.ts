/**
 * 화면 언어 (한국어 기본, 영어 지원).
 * 한국어 문구를 그대로 키로 쓴다: t("저장했습니다") → 영어면 EN 사전의 값.
 * {name} 자리는 vars로 채운다: t("{n}동 저장", { n: 3 }).
 * 빠진 번역은 npm run check-i18n 이 잡는다 (빌드 전에 자동 실행).
 */
"use client";

import { useEffect, useSyncExternalStore } from "react";
import { EN } from "./en";

export type Lang = "ko" | "en";
const KEY = "bansuk.lang";
let lang: Lang = "ko";
let loaded = false;
// 정적 HTML은 한국어로 미리 만들어져 있어, 첫 렌더(하이드레이션)는 한국어로 맞추고 직후에 바꾼다.
let hydrated = false;
const subs = new Set<() => void>();

function load() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  try {
    const v = localStorage.getItem(KEY);
    if (v === "ko" || v === "en") lang = v;
  } catch {
    /* 저장소 없음 */
  }
  document.documentElement.lang = lang;
}

/** 화면에 쓸 언어 (하이드레이션 전에는 ko). */
export function getLang(): Lang {
  load();
  return hydrated ? lang : "ko";
}

/** 저장된 언어 그대로 (API 요청 헤더용). */
export function storedLang(): Lang {
  load();
  return lang;
}

export function setLang(l: Lang) {
  lang = l;
  loaded = true;
  hydrated = true;
  try {
    localStorage.setItem(KEY, l);
  } catch {
    /* 저장소 없음 */
  }
  document.documentElement.lang = l;
  subs.forEach((f) => f());
}

export function locale(): string {
  return getLang() === "en" ? "en-US" : "ko-KR";
}

export function tr(ko: string, vars?: Record<string, string | number>): string {
  const s = brand(getLang() === "en" ? (EN[ko] ?? ko) : ko);
  return vars ? s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? "")) : s;
}

// ---------- 컨설팅사 이름 ----------
// 화면 문구는 처음 쓴 회사 이름(반석)으로 적혀 있다. 다른 컨설팅사 계정이면 그 이름으로 바꿔 보여 준다.
const BRAND = "반석";
let org: string | null = null;
let orgLoaded = false;
let pairs: [string, string][] = [];

function batchim(w: string): boolean {
  const c = w.charCodeAt(w.length - 1) - 0xac00;
  return c >= 0 && c < 11172 && c % 28 !== 0;
}

function makePairs(name: string): [string, string][] {
  const b = batchim(name);
  const out: [string, string][] = [
    [`${BRAND}엘티씨 · ${BRAND}가금진료`, name], [`${BRAND}엘티씨 / ${BRAND}가금진료`, name], [`${BRAND}엘티씨`, name],
    [`${BRAND}가금진료`, name], [`${BRAND}LTC`, name], ["Bansuk LTC", name], ["Bansuk", name],
  ];
  for (const [jb, jn] of [["이", "가"], ["은", "는"], ["을", "를"], ["과", "와"]]) out.push([`${BRAND}${jb} `, `${name}${b ? jb : jn} `]);
  out.push([`${BRAND}으로`, `${name}${b ? "으로" : "로"}`], [BRAND, name]);
  return out;
}

function loadOrg() {
  if (orgLoaded || typeof window === "undefined") return;
  orgLoaded = true;
  try {
    const raw = localStorage.getItem("bansuk.session");
    const s = raw ? JSON.parse(raw) : null;
    setOrgInner(s?.consultancy?.name ?? null);
  } catch {
    /* 저장소 없음 */
  }
}

function setOrgInner(name: string | null) {
  org = name && name !== BRAND ? name : null;
  pairs = org ? makePairs(org) : [];
}

/** 로그인한 사람의 컨설팅사 이름 (세션을 저장할 때 부른다). */
export function setOrg(name: string | null) {
  orgLoaded = true;
  const before = org;
  setOrgInner(name);
  if (before !== org) subs.forEach((f) => f());
}

/** 지금 컨설팅사 이름 (없으면 기본 이름). */
export function orgName(): string {
  loadOrg();
  return hydrated && org ? org : BRAND;
}

/** 문구 속 회사 이름을 지금 컨설팅사 이름으로 (번역을 거치지 않는 서버 글자에도 쓴다). */
export function brand(s: string): string {
  loadOrg();
  if (!hydrated || !pairs.length || !s.includes(BRAND) && !s.includes("Bansuk")) return s;
  for (const [a, b] of pairs) if (s.includes(a)) s = s.split(a).join(b);
  return s;
}

function subscribe(f: () => void) {
  subs.add(f);
  return () => subs.delete(f);
}

export function useLang(): Lang {
  useEffect(() => {
    if (!hydrated) {
      hydrated = true;
      load();
      if (lang !== "ko") subs.forEach((f) => f());
    }
  }, []);
  return useSyncExternalStore(subscribe, getLang, () => "ko");
}

/** 번역 키 표시만 한다 (나중에 t(label)로 번역할 상수에 붙인다. 검사 스크립트가 찾는다). */
export const k = (ko: string) => ko;

/** 컴포넌트에서: const t = useT(); 언어가 바뀌면 다시 그린다. */
export function useT() {
  useLang();
  useSyncExternalStore(subscribe, () => org ?? "", () => ""); // 컨설팅사 이름이 바뀌어도 다시 그린다
  return tr;
}
