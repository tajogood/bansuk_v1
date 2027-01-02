"use client";

import AdviceBoard from "./AdviceBoard";
import BansukFarm from "./BansukFarm";
import { setViewMode } from "@/lib/viewMode";
import UpcomingVaccinations from "./UpcomingVaccinations";
import HomeCases from "./HomeCases";
import LangToggle from "./LangToggle";
import { openHelp } from "./help/Help";
import NotificationBell from "./NotificationBell";
import { useT } from "@/lib/i18n";
import { loadSession } from "@/lib/api";
import { farmMenu } from "@/lib/farmMenu";
import { Icon } from "./BansukFrame";
import { dateLabel, num, relDay, shiftISO, todayISO, ageText } from "@/lib/format";
import type { DayView, Farm } from "@/lib/types";

export type HomeTab = "input" | "status" | "cases" | "menu";

/** 휴대폰 '전체 메뉴': PC 왼쪽 메뉴와 같은 목록. 입력·대시보드는 이 화면의 탭으로 바로 바꾼다 */
function FarmMenu({ farmId, farms, onTab }: { farmId: number; farms: Farm[]; onTab: (t: HomeTab) => void }) {
  const t = useT();
  const s = loadSession();
  const role = s?.user.role ?? "farm_owner";
  const group = farms.find((f) => f.id === farmId)?.group ?? null;
  const items = farmMenu(t, role, farmId, group ?? null, false);
  const groups = [...new Set(items.map((i) => i.group))];
  const asTab = (href: string): HomeTab | null => (href === `/?farm=${farmId}` ? "status" : href === `/?farm=${farmId}&mode=input` ? "input" : href === "/cases/" ? "cases" : null);
  return (
    <nav className="fm-menu" aria-label={t("전체 메뉴")}>
      {groups.map((g) => (
        <section key={g}>
          <h2>{g}</h2>
          <ul>
            {items.filter((i) => i.group === g).map((i) => {
              const tab = asTab(i.href);
              return (
                <li key={i.href}>
                  {tab ? (
                    <button type="button" onClick={() => onTab(tab)}><Icon name={i.icon} /><span>{i.label}</span><i aria-hidden>›</i></button>
                  ) : (
                    <a href={i.href}><Icon name={i.icon} /><span>{i.label}</span><i aria-hidden>›</i></a>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <section>
        <ul>
          <li><button type="button" onClick={() => setViewMode("pc")}><Icon name="chart" /><span>{t("PC 화면으로 보기")}</span><i aria-hidden>›</i></button></li>
        </ul>
      </section>
    </nav>
  );
}

type Props = {
  tab: HomeTab;
  onTab: (t: HomeTab) => void;
  token: string;
  isBansuk: boolean;
  isAdmin?: boolean;
  day: DayView | null;
  date: string;
  farms: Farm[];
  farmId: number;
  queued: Set<number>; // 전송 대기 중인 house_id
  pendingCount: number;
  loading: boolean;
  error: string | null;
  onDate: (iso: string) => void;
  onFarm: (id: number) => void;
  onOpen: (houseId: number) => void;
  onRetry: () => void;
  onLogout: () => void;
};

export default function Home(p: Props) {
  const t = useT();
  const rel = relDay(p.date);
  const canNext = p.date < todayISO();

  return (
    <div className="home">
      <header className="home-head">
        {p.farms.length > 1 ? (
          <select
            className="farm-select"
            value={p.farmId}
            onChange={(e) => p.onFarm(Number(e.target.value))}
            aria-label={t("농장 선택")}
          >
            {p.farms.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        ) : (
          <h1 className="farm-name">{p.day?.farm.name ?? p.farms[0]?.name}</h1>
        )}
        <span className="head-tools">
          {!p.isBansuk && (
            <button type="button" className="view-switch" onClick={() => setViewMode("pc")} aria-label={t("PC 화면으로 보기")}>
              {t("PC 화면")}
            </button>
          )}
          <button type="button" className="link help-link" onClick={() => openHelp()} aria-label={t("이 화면 사용법")}>
            ?
          </button>
          <LangToggle className="link" />
          <button type="button" className="link" onClick={p.onLogout}>
            {t("로그아웃")}
          </button>
          <NotificationBell token={p.token} />
        </span>
      </header>

      <nav className="date-step" aria-label={t("날짜")}>
        <button type="button" onClick={() => p.onDate(shiftISO(p.date, -1))} aria-label={t("전날")}>
          ‹
        </button>
        <div className="date-now">
          <strong>{dateLabel(p.date)}</strong>
          {rel && <span>{rel}</span>}
        </div>
        <button type="button" onClick={() => p.onDate(shiftISO(p.date, 1))} disabled={!canNext} aria-label={t("다음 날")}>
          ›
        </button>
      </nav>

      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={p.tab === "input"} onClick={() => p.onTab("input")}>
          {t("입력")}
        </button>
        <button type="button" role="tab" aria-selected={p.tab === "status"} onClick={() => p.onTab("status")}>
          {t("대시보드")}
        </button>
        <button type="button" role="tab" aria-selected={p.tab === "cases"} onClick={() => p.onTab("cases")}>
          {t("폐사·부검")}
        </button>
        {!p.isBansuk && (
          <a role="tab" aria-selected={false} className="tab-link" href={`/shipping/?farm=${p.farmId}`}>
            {t("출하")}
          </a>
        )}
        {!p.isBansuk && (
          <button type="button" role="tab" aria-selected={p.tab === "menu"} onClick={() => p.onTab("menu")}>
            {t("메뉴")}
          </button>
        )}
      </div>

      {p.tab === "menu" ? (
        <FarmMenu farmId={p.farmId} farms={p.farms} onTab={p.onTab} />
      ) : p.tab === "cases" ? (
        <HomeCases token={p.token} farmId={p.farmId} isBansuk={p.isBansuk} />
      ) : p.tab === "status" ? (
        <>
          {/* PC 운영 대시보드와 같은 구성(편집한 배치 포함)을 휴대폰 너비에 맞춰 세로로 */}
          <BansukFarm token={p.token} farmId={p.farmId} farms={p.farms} who={p.isBansuk ? "bansuk" : "farm"} embedded />
          <UpcomingVaccinations token={p.token} farmId={p.farmId} />
          <a className="report-link" href={`/flocks/?farm=${p.farmId}`}>
            {t("계군 관리 (입추·이동·출하)")}
          </a>
          <a className="report-link" href="/lab/">
            {t("질병 검사 결과·항체가")}
          </a>
          <a className="report-link" href="/epidemic/">
            {t("최근 유행 질병")}
          </a>
          {p.isBansuk && (
            <a className="report-link" href="/photos/">
              {t("부검 사진 태깅")}
            </a>
          )}
          {p.isBansuk && (
            <>
              <a className="report-link" href={`/report/?farm=${p.farmId}`}>
                {t("계군 성적 보고서 만들기")}
              </a>
              <a className="report-link" href="/analysis/">
                {t("데이터 분석기 열기")}
              </a>
              <a className="report-link" href="/vaccines/">
                {t("백신 프로그램·접종 일정")}
              </a>
              {p.isAdmin && (
                <a className="report-link" href="/admin/">
                  {t("계정·농장 관리")}
                </a>
              )}
            </>
          )}
        </>
      ) : (
        <>
          <AdviceBoard key={p.farmId} token={p.token} farmId={p.farmId} onMore={() => p.onTab("status")} />
          <InputList {...p} />
        </>
      )}
    </div>
  );
}

function InputList(p: Props) {
  const t = useT();
  const all = p.day?.houses ?? [];
  // 입력 대상: 계군이 있고 이 계정이 입력할 수 있는 동 (비어 있는 동, 담당이 아닌 동은 목록에만 흐리게)
  const houses = all.filter((h) => !h.empty && h.editable !== false);
  const firstTodo = houses.find((h) => !h.record && !p.queued.has(h.house.id));
  const done = houses.filter((h) => h.record || p.queued.has(h.house.id)).length;
  const others = all.filter((h) => !houses.includes(h));
  return (
    <>
      {p.error && (
        <div className="banner banner-error">
          <span>{p.error}</span>
          <button type="button" onClick={p.onRetry}>
            {t("다시 불러오기")}
          </button>
        </div>
      )}
      {p.pendingCount > 0 && (
        <div className="banner banner-queue">
          {t("전송 대기 {n}건. 연결되면 자동으로 보냅니다.", { n: p.pendingCount })}
        </div>
      )}

      {houses.length > 0 && (
        <div className="progress" aria-label={t("{total}개 동 중 {done}개 입력", { total: houses.length, done })}>
          <div className="progress-text">
            <strong>
              {done}/{houses.length}
            </strong>
            <span>{t("동 입력")}</span>
          </div>
          <div className="progress-bar">
            <i style={{ width: `${(done / houses.length) * 100}%` }} />
          </div>
        </div>
      )}

      <ul className="houses">
        {houses.map((h) => {
          const q = p.queued.has(h.house.id);
          const rate = h.record?.metrics.lay_rate;
          const hasWarn = h.warnings.length > 0;
          return (
            <li key={h.house.id}>
              <button
                type="button"
                className={`house ${h.record ? "is-done" : ""} ${q ? "is-queued" : ""}`}
                onClick={() => p.onOpen(h.house.id)}
              >
                <span className="house-name">{h.house.name}</span>
                <span className="house-meta">
                  {h.flock ? ageText(h.flock.age_weeks, h.flock.age_days) : t("계군 없음")}
                  {h.expected_start_count !== null && <span className="sep">{t("{n}수", { n: num(h.expected_start_count) })}</span>}
                </span>
                <span className="house-status">
                  {q ? (
                    t("전송 대기")
                  ) : h.record ? (
                    <>
                      {hasWarn && <span className="house-flag">{t("확인 필요")}</span>}
                      <b>{rate !== null && rate !== undefined ? `${rate.toFixed(1)}%` : t("입력됨")}</b>
                      <i aria-label={t("입력 완료")}>✓</i>
                    </>
                  ) : (
                    t("입력하기")
                  )}
                </span>
              </button>
            </li>
          );
        })}
        {others.map((h) => (
          <li key={h.house.id}>
            <div className="house is-off">
              <span className="house-name">{h.house.name}</span>
              <span className="house-meta">
                {h.empty ? t("비어 있음") : h.flock ? ageText(h.flock.age_weeks, h.flock.age_days) : ""}
              </span>
              <span className="house-status">
                {h.empty ? "" : h.record ? (
                  <b>{h.record.metrics.lay_rate != null ? `${(h.record.metrics.lay_rate as number).toFixed(1)}%` : t("입력됨")}</b>
                ) : t("담당 아님")}
              </span>
            </div>
          </li>
        ))}
      </ul>
      {!p.isBansuk && (
        <a className="report-link rc-link" href={`/records/?farm=${p.farmId}`}>
          {t("방역·투약 기록")}
          <small>{t("소독·출입·투약을 남겨 두세요")}</small>
        </a>
      )}
      {houses.length === 0 && all.length > 0 && !p.loading && (
        <p className="muted center">{t("이 계정으로 입력할 동이 없습니다. 농장주에게 담당 동을 요청하세요.")}</p>
      )}

      {p.loading && <p className="muted center">{t("불러오는 중")}</p>}

      {houses.length > 0 && (
        <div className="home-cta">
          {firstTodo ? (
            <button type="button" className="btn-primary" onClick={() => p.onOpen(firstTodo.house.id)}>
              {t("{house}부터 입력", { house: firstTodo.house.name })}
            </button>
          ) : (
            <p className="all-done">{t("이 날짜 입력을 모두 마쳤습니다.")}</p>
          )}
        </div>
      )}
      <a className="upload-link" href={`/upload/?farm=${p.farmId}`}>
        {t("엑셀 파일로 한꺼번에 올리기")}
      </a>
      {houses.some((h) => !h.flock) && (
        <a className="flock-hint" href={`/flocks/?farm=${p.farmId}`}>
          {t("계군이 등록되지 않은 동이 있습니다. 입추를 등록하면 일령과 산란 비교가 나옵니다.")}
          <strong>{t("입추 등록하기")}</strong>
        </a>
      )}
    </>
  );
}
