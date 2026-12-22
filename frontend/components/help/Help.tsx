"use client";
import { stripBase } from "@/lib/base";

/* 사용법: 화면 옆에서 열리는 도움말 창, 여는 버튼(PC 메뉴·휴대폰 떠 있는 버튼·? 키), 용어 툴팁(Tip).
   어느 화면에서든 openHelp()나 openHelp("주제 id")로 연다. */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { loadSession } from "@/lib/api";
import { GLOSSARY, HELP, findTopic, textOf, topicsFor, type HelpTopic, type L, type Role } from "@/lib/help";
import { useLang, useT } from "@/lib/i18n";

const STAFF = new Set(["bansuk_vet", "bansuk_staff", "admin"]);
const SEEN = "help_seen_v1";

export function openHelp(topic?: string) {
  window.dispatchEvent(new CustomEvent("bansuk-help", { detail: { topic } }));
}

function useL() {
  const en = useLang() === "en";
  return { en, p: (x?: L) => (x ? (en ? x.en : x.ko) : "") };
}

function roleNow(): Role {
  const s = loadSession();
  return s && STAFF.has(s.user.role) ? "staff" : "farm";
}

function seen(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(SEEN) || "[]"));
  } catch {
    return new Set();
  }
}
function markSeen(id: string) {
  try {
    const s = seen();
    s.add(id);
    localStorage.setItem(SEEN, JSON.stringify([...s]));
    window.dispatchEvent(new Event("bansuk-help-seen"));
  } catch {
    /* 무시 */
  }
}

/** 지금 화면의 주제 (없으면 undefined). 주소가 바뀌면 다시 계산 */
export function useCurrentTopic(): HelpTopic | undefined {
  const [loc, setLoc] = useState("");
  useEffect(() => {
    const upd = () => setLoc(stripBase(window.location.pathname) + window.location.search);
    upd();
    const id = window.setInterval(upd, 800); // 탭 전환은 history.replaceState라 이벤트가 없다
    window.addEventListener("popstate", upd);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("popstate", upd);
    };
  }, []);
  return useMemo(() => {
    if (!loc) return undefined;
    const u = new URL(loc, "http://x");
    return findTopic(u.pathname, u.search);
  }, [loc]);
}

/** 이 화면 사용법을 아직 안 열어 봤으면 true (버튼에 점 표시) */
function useUnseen(topic?: HelpTopic) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const f = () => setN((x) => x + 1);
    window.addEventListener("bansuk-help-seen", f);
    return () => window.removeEventListener("bansuk-help-seen", f);
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => !!topic && !seen().has(topic.id), [topic, n]);
}

const QIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
    <circle cx="12" cy="12" r="9.5" />
    <path d="M9.4 9.2a2.7 2.7 0 0 1 5.2 1c0 1.8-2.6 2.3-2.6 4" />
    <circle cx="12" cy="17.3" r="0.6" fill="currentColor" />
  </svg>
);

/** PC 왼쪽 메뉴의 '사용법' 버튼 */
export function HelpButton() {
  const t = useT();
  const topic = useCurrentTopic();
  const dot = useUnseen(topic);
  return (
    <button type="button" className="bs-find hp-side" onClick={() => openHelp()} title={t("이 화면 사용법 (? 키)")}>
      <QIcon />
      {t("사용법")}
      {dot && <span className="hp-dot" aria-label={t("새 사용법")} />}
      <kbd>?</kbd>
    </button>
  );
}

/** 휴대폰 화면(왼쪽 메뉴가 없는 화면)에 떠 있는 ? 버튼 */
export function HelpFab() {
  const t = useT();
  const topic = useCurrentTopic();
  const dot = useUnseen(topic);
  const [show, setShow] = useState(false);
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    // 농장 첫 화면(머리말에 ? 버튼이 있음)과 숫자 입력 화면(키패드 '다음'을 가림)에서는 띄우지 않는다
    const f = () => setShow(!!loadSession() && !document.body.classList.contains("bs-on") && !document.querySelector(".home, .entry"));
    f();
    const id = window.setInterval(f, 1000);
    window.addEventListener("bansuk-session", f);
    // 글자를 넣는 동안(휴대폰 키보드가 올라온 동안)은 입력 칸을 가리지 않게 숨긴다
    const focus = () => setTyping(!!document.activeElement?.matches("input, textarea, select"));
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", focus);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("bansuk-session", f);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", focus);
    };
  }, []);
  if (!show || typing) return null;
  return (
    <button type="button" className="hp-fab" onClick={() => openHelp()} aria-label={t("이 화면 사용법")}>
      <QIcon />
      {dot && <span className="hp-dot" />}
    </button>
  );
}

/** 화면 곳곳의 ⓘ: 용어(term) 또는 직접 쓴 설명(text). 마우스를 올리거나 눌러서 봅니다. */
export function Tip({ term, text, label }: { term?: string; text?: string; label?: string }) {
  const t = useT();
  const { p } = useL();
  const id = useId();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const g = term ? GLOSSARY[term] : undefined;
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  // 툴팁은 화면 맨 위층(body)에 띄운다: 카드·표의 overflow에 잘리지 않게, 화면 가장자리에서는 안쪽으로 밀어 넣는다
  const popRef = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) { setPos(null); return; }
    const place = () => {
      const b = ref.current?.getBoundingClientRect();
      const el = popRef.current;
      if (!b || !el) return;
      const w = el.offsetWidth, h = el.offsetHeight, m = 8;
      let left = b.left + b.width / 2 - w / 2;
      left = Math.max(m, Math.min(left, window.innerWidth - w - m));
      let top = b.bottom + 6;
      if (top + h > window.innerHeight - m && b.top - 6 - h >= m) top = b.top - 6 - h; // 아래 자리가 없으면 위로
      setPos({ left, top });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => { window.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); };
  }, [open]);
  const body = text ?? p(g?.def);
  if (!body) return null;
  return (
    <span ref={ref} className="hp-tip" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        className="hp-tip-btn"
        aria-label={label ?? (g ? t("{w} 설명", { w: p(g.term) }) : t("설명"))}
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen(true); // 마우스를 올리면 이미 열리므로 누르면 열린 채로 둔다 (닫기: 바깥 누르기·Esc)
        }}
      >
        i
      </button>
      {open && typeof document !== "undefined" && createPortal(
        <span ref={popRef} role="tooltip" id={id} className="hp-tip-pop hp-tip-float"
          style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0, visibility: "hidden" }}
          onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
          {g && <b>{p(g.term)}</b>}
          {body}
        </span>,
        document.body,
      )}
    </span>
  );
}

/* ---------- 도움말 내용 ---------- */

function RoleBadge({ roles }: { roles?: Role[] }) {
  const t = useT();
  if (!roles || roles.length !== 1) return null;
  return <span className={`hp-role r-${roles[0]}`}>{roles[0] === "farm" ? t("농장주") : t("수의사·관리자")}</span>;
}

export function TopicView({ topic, role, onTopic, compact }: { topic: HelpTopic; role?: Role; onTopic?: (id: string) => void; compact?: boolean }) {
  const t = useT();
  const { p } = useL();
  const sections = topic.sections.filter((s) => !role || !s.roles || s.roles.includes(role));
  return (
    <article className="hp-topic" id={compact ? undefined : `h-${topic.id}`}>
      <p className="hp-group">{p(topic.group)}</p>
      <h2>
        {p(topic.title)} <RoleBadge roles={topic.roles} />
      </h2>
      <p className="hp-summary">{p(topic.summary)}</p>
      {sections.map((s, i) => (
        <section key={i} className="hp-sec">
          <h3>
            {p(s.title)} <RoleBadge roles={s.roles} />
          </h3>
          {s.body && <p>{p(s.body)}</p>}
          {s.steps && (
            <ol>
              {s.steps.map((x, j) => (
                <li key={j}>{p(x)}</li>
              ))}
            </ol>
          )}
        </section>
      ))}
      {topic.tips && topic.tips.length > 0 && (
        <section className="hp-sec hp-tips">
          <h3>{t("요령")}</h3>
          <ul>
            {topic.tips.map((x, j) => (
              <li key={j}>{p(x)}</li>
            ))}
          </ul>
        </section>
      )}
      {topic.faq && topic.faq.length > 0 && (
        <section className="hp-sec">
          <h3>{t("자주 묻는 질문")}</h3>
          {topic.faq.map((f, j) => (
            <details key={j} className="hp-faq">
              <summary>{p(f.q)}</summary>
              <p>{p(f.a)}</p>
            </details>
          ))}
        </section>
      )}
      {topic.terms && topic.terms.length > 0 && (
        <section className="hp-sec">
          <h3>{t("이 화면의 용어")}</h3>
          <dl className="hp-terms">
            {topic.terms
              .filter((k) => GLOSSARY[k])
              .map((k) => (
                <div key={k}>
                  <dt>{p(GLOSSARY[k].term)}</dt>
                  <dd>{p(GLOSSARY[k].def)}</dd>
                </div>
              ))}
          </dl>
        </section>
      )}
      {topic.related && topic.related.length > 0 && (
        <section className="hp-sec">
          <h3>{t("함께 보기")}</h3>
          <div className="hp-related">
            {topic.related
              .map((id) => HELP.find((x) => x.id === id))
              .filter((x): x is HelpTopic => !!x && (!role || !x.roles || x.roles.includes(role)))
              .map((x) =>
                onTopic ? (
                  <button key={x.id} type="button" onClick={() => onTopic(x.id)}>
                    {p(x.title)} →
                  </button>
                ) : (
                  <a key={x.id} href={`#h-${x.id}`}>
                    {p(x.title)} →
                  </a>
                ),
              )}
          </div>
        </section>
      )}
    </article>
  );
}

export function SearchResults({ q, role, onTopic }: { q: string; role: Role; onTopic: (id: string) => void }) {
  const t = useT();
  const { en, p } = useL();
  const s = q.trim().toLowerCase();
  const topics = topicsFor(role).filter((x) => textOf(x, en).includes(s));
  const terms = Object.entries(GLOSSARY).filter(([, g]) => `${p(g.term)} ${p(g.def)}`.toLowerCase().includes(s));
  if (!topics.length && !terms.length) return <p className="hp-empty">{t("찾는 내용이 없습니다. 다른 말로 찾아보세요.")}</p>;
  return (
    <div className="hp-results">
      {topics.length > 0 && (
        <>
          <h3>{t("사용법 {n}", { n: topics.length })}</h3>
          <ul>
            {topics.map((x) => (
              <li key={x.id}>
                <button type="button" onClick={() => onTopic(x.id)}>
                  <b>{p(x.title)}</b>
                  <small>{p(x.summary)}</small>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {terms.length > 0 && (
        <>
          <h3>{t("용어 {n}", { n: terms.length })}</h3>
          <dl className="hp-terms">
            {terms.map(([k, g]) => (
              <div key={k}>
                <dt>{p(g.term)}</dt>
                <dd>{p(g.def)}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </div>
  );
}

/** 전역 도움말 창 (layout에 한 번) */
export function HelpCenter() {
  const t = useT();
  const { p } = useL();
  const current = useCurrentTopic();
  const [open, setOpen] = useState(false);
  const [id, setId] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [role, setRole] = useState<Role>("farm");
  const panel = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const want = (e as CustomEvent<{ topic?: string }>).detail?.topic;
      back.current = document.activeElement as HTMLElement | null;
      setRole(roleNow());
      setId(want ?? null);
      setQ("");
      setOpen(true);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, [contenteditable='true']")) return;
      if (!loadSession()) return;
      e.preventDefault();
      onOpen(new CustomEvent("x"));
    };
    window.addEventListener("bansuk-help", onOpen);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("bansuk-help", onOpen);
      window.removeEventListener("keydown", key);
    };
  }, []);

  const topic = useMemo(() => {
    const want = id ? HELP.find((x) => x.id === id) : current;
    if (want && (!want.roles || want.roles.includes(role))) return want;
    return undefined;
  }, [id, current, role]);

  useEffect(() => {
    if (open && topic) markSeen(topic.id);
  }, [open, topic]);

  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        back.current?.focus?.();
      }
    };
    document.addEventListener("keydown", esc);
    // 휴대폰에서는 찾기 칸에 바로 들어가면 자판이 올라와 내용을 가리므로 PC에서만
    if (window.matchMedia?.("(pointer: fine)").matches) panel.current?.querySelector<HTMLInputElement>("input")?.focus();
    else panel.current?.querySelector<HTMLButtonElement>(".hp-close")?.focus();
    return () => document.removeEventListener("keydown", esc);
  }, [open]);

  useEffect(() => {
    panel.current?.querySelector(".hp-body")?.scrollTo({ top: 0 });
  }, [id, q]);

  if (!open) return null;
  const list = topicsFor(role);
  const groups = [...new Map(list.map((x) => [p(x.group), x.group])).values()];
  const go = (x: string) => {
    setId(x);
    setQ("");
  };

  return (
    <div className="hp-bg" onMouseDown={() => setOpen(false)}>
      <div ref={panel} className="hp-panel" role="dialog" aria-modal="true" aria-label={t("사용법")} onMouseDown={(e) => e.stopPropagation()}>
        <header className="hp-head">
          <div className="hp-title">
            <QIcon />
            <strong>{t("사용법")}</strong>
            {id && current && id !== current.id && (
              <button type="button" className="hp-link" onClick={() => setId(null)}>
                {t("← 이 화면")}
              </button>
            )}
          </div>
          <button type="button" className="hp-close" onClick={() => setOpen(false)} aria-label={t("닫기")}>
            ×
          </button>
          <input type="search" placeholder={t("사용법·용어 찾기")} value={q} onChange={(e) => setQ(e.target.value)} />
        </header>
        <div className="hp-body">
          {q.trim() ? (
            <SearchResults q={q} role={role} onTopic={go} />
          ) : topic ? (
            <TopicView topic={topic} role={role} onTopic={go} compact />
          ) : (
            <div className="hp-intro">
              <p>{t("이 화면에는 따로 정리한 사용법이 없습니다. 아래에서 궁금한 기능을 고르세요.")}</p>
            </div>
          )}
          {!q.trim() && (
            <nav className="hp-index" aria-label={t("다른 화면 사용법")}>
              <h3>{t("다른 화면 사용법")}</h3>
              {groups.map((g) => (
                <div key={g.ko}>
                  <p>{p(g)}</p>
                  <ul>
                    {list
                      .filter((x) => x.group.ko === g.ko)
                      .map((x) => (
                        <li key={x.id}>
                          <button type="button" aria-current={x.id === topic?.id ? "true" : undefined} onClick={() => go(x.id)}>
                            {p(x.title)}
                          </button>
                        </li>
                      ))}
                  </ul>
                </div>
              ))}
            </nav>
          )}
        </div>
        <footer className="hp-foot">
          <a href={`/help/${topic ? `#h-${topic.id}` : ""}`}>{t("전체 사용법 보기 (인쇄용)")}</a>
          <span className="cs-muted">{t("? 키로 언제든 열 수 있습니다")}</span>
        </footer>
      </div>
    </div>
  );
}
