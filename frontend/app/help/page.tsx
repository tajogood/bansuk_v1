"use client";

/* 전체 사용법 (매뉴얼): 화면별 사용법과 용어집을 한 페이지에. 인쇄하면 종이 매뉴얼이 됩니다. */
import { useEffect, useState } from "react";
import { SearchResults, TopicView } from "@/components/help/Help";
import { loadSession } from "@/lib/api";
import { GLOSSARY, topicsFor, type Role } from "@/lib/help";
import { useLang, useT } from "@/lib/i18n";

const STAFF = new Set(["bansuk_vet", "bansuk_staff", "admin"]);

export default function HelpPage() {
  const t = useT();
  const en = useLang() === "en";
  const p = (x: { ko: string; en: string }) => (en ? x.en : x.ko);
  const [role, setRole] = useState<Role>("farm");
  const [all, setAll] = useState(false);
  const [q, setQ] = useState("");
  useEffect(() => {
    const s = loadSession();
    const r: Role = s && STAFF.has(s.user.role) ? "staff" : "farm";
    setRole(r);
    setAll(r === "staff");
    if (window.location.hash) setTimeout(() => document.querySelector(window.location.hash)?.scrollIntoView(), 50);
  }, []);
  const list = topicsFor(all ? "staff" : role);
  const groups = [...new Map(list.map((x) => [x.group.ko, x.group])).values()];
  const go = (id: string) => {
    setQ("");
    setTimeout(() => document.getElementById(`h-${id}`)?.scrollIntoView({ behavior: "smooth" }), 30);
  };

  return (
    <div className="hp-page">
      <header className="hp-page-head">
        <div>
          <h1>{t("사용법")}</h1>
          <p className="cs-muted">{t("화면마다 무엇을 하는지, 어떤 순서로 쓰는지 정리했습니다. 화면에서 ? 키나 ? 버튼을 누르면 그 화면 부분만 바로 열립니다.")}</p>
        </div>
        <div className="hp-page-tools">
          <input type="search" placeholder={t("사용법·용어 찾기")} value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="button" className="hp-print" onClick={() => window.print()}>
            {t("인쇄 · PDF")}
          </button>
        </div>
      </header>
      <div className="hp-page-grid">
        <nav className="hp-toc" aria-label={t("목차")}>
          {groups.map((g) => (
            <div key={g.ko}>
              <p>{p(g)}</p>
              <ul>
                {list
                  .filter((x) => x.group.ko === g.ko)
                  .map((x) => (
                    <li key={x.id}>
                      <a href={`#h-${x.id}`}>{p(x.title)}</a>
                    </li>
                  ))}
              </ul>
            </div>
          ))}
          <div>
            <p>{t("용어")}</p>
            <ul>
              <li>
                <a href="#h-glossary">{t("용어집")}</a>
              </li>
            </ul>
          </div>
        </nav>
        <main className="hp-content">
          {q.trim() ? (
            <SearchResults q={q} role={all ? "staff" : role} onTopic={go} />
          ) : (
            <>
              {list.map((x) => (
                <TopicView key={x.id} topic={x} role={all ? undefined : role} />
              ))}
              <article className="hp-topic" id="h-glossary">
                <h2>{t("용어집")}</h2>
                <dl className="hp-terms">
                  {Object.entries(GLOSSARY)
                    .sort((a, b) => p(a[1].term).localeCompare(p(b[1].term), en ? "en" : "ko"))
                    .map(([k, g]) => (
                      <div key={k}>
                        <dt>{p(g.term)}</dt>
                        <dd>{p(g.def)}</dd>
                      </div>
                    ))}
                </dl>
              </article>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
