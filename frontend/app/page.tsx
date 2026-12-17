"use client";
import dynamic from "next/dynamic";
import { go, withBase } from "@/lib/base";

import { pickFarm } from "@/lib/currentFarm";
import BansukFarm from "@/components/BansukFarm";
import { useCallback, useEffect, useState } from "react";
import Home, { type HomeTab } from "@/components/Home";
import HouseEntry from "@/components/HouseEntry";
import Login from "@/components/Login";
import SetEmail from "@/components/SetEmail";
import SetPin from "@/components/SetPin";
import { useLang, useT } from "@/lib/i18n";
import { api, ApiError, loadSession, saveSession } from "@/lib/api";
import { todayISO } from "@/lib/format";
import { getViewMode, type ViewMode } from "@/lib/viewMode";
import { enqueue, flush, isNetworkError, pending } from "@/lib/queue";
import type { DayView, HouseView, Session, Warning } from "@/lib/types";

// 농장주 전용 데모 빌드에서는 컨설팅사·플랫폼 화면 코드를 넣지 않는다 (빌드 때 조건이 정해져 불러오기 자체가 빠진다)
const Nothing = () => null;
const PlatformConsole = process.env.NEXT_PUBLIC_DEMO === "1" ? Nothing : dynamic(() => import("@/components/PlatformConsole"));
const BansukHome = process.env.NEXT_PUBLIC_DEMO === "1" ? Nothing : dynamic(() => import("@/components/BansukHome"));

type Sheet = { houseName: string; houseId: number; dead: number | null; warnings: Warning[]; nextId: number | null };

export default function Page() {
  const t = useT();
  const lang = useLang();
  const [ready, setReady] = useState(false);
  const [knownPin, setKnownPin] = useState<string | null>(null); // 방금 쓴 비밀번호 (이메일 등록 때 다시 묻지 않으려고, 메모리에만)
  const [session, setSession] = useState<Session | null>(null);
  const [farmId, setFarmId] = useState<number | null>(null);
  const [date, setDate] = useState(todayISO());
  const [day, setDay] = useState<DayView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [houseId, setHouseId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [queued, setQueued] = useState<Set<number>>(new Set());
  const [pendingCount, setPendingCount] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  // 데모는 대시보드부터 보여 준다 (실제 휴대폰 화면은 입력부터)
  const [tab, setTab] = useState<HomeTab>(process.env.NEXT_PUBLIC_DEMO === "1" ? "status" : "input");
  const [tempPin, setTempPin] = useState<string | null>(null);
  const [view, setView] = useState<ViewMode>(() => (typeof window === "undefined" ? "mobile" : getViewMode()));
  useEffect(() => {
    const sync = () => setView(getViewMode());
    sync();
    window.addEventListener("farm-view", sync);
    return () => window.removeEventListener("farm-view", sync);
  }, []);

  const signOut = useCallback((s: Session | null) => {
    if (s) api.logout(s.token).catch(() => {});
    saveSession(null);
    setSession(null);
    setDay(null);
    setTempPin(null);
    setKnownPin(null);
  }, []);

  // 시작: 저장된 로그인 불러오기
  useEffect(() => {
    const s = loadSession();
    setSession(s);
    const qFarm = Number(new URLSearchParams(window.location.search).get("farm"));
    if (qFarm) {
      setFarmId(pickFarm(s, qFarm));
      const q = new URLSearchParams(window.location.search);
      setTab(q.get("mode") === "input" ? "input" : q.get("tab") === "menu" ? "menu" : "status");
    } else if (s?.farms.length) setFarmId(pickFarm(s));
    setPendingCount(pending().length);
    setReady(true);
    // 저장된 로그인의 계정 상태(이메일 등록 필요 등)를 서버 기준으로 맞춘다
    if (s) {
      api.me(s.token).then((m) => {
        const next = { ...s, user: m.user, farms: m.farms.length || m.user.needs_email || m.user.must_change_pin ? m.farms : s.farms };
        saveSession(next);
        setSession(next);
      }, () => undefined);
    }
    if ("serviceWorker" in navigator && process.env.NEXT_PUBLIC_DEMO !== "1") navigator.serviceWorker.register(withBase("/sw.js")).catch(() => {});
  }, []);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2200);
  };

  const refreshQueued = useCallback(() => {
    const items = pending();
    setPendingCount(items.length);
    setQueued(new Set(items.filter((q) => q.date === date && q.farmId === farmId).map((q) => q.houseId)));
  }, [date, farmId]);

  const load = useCallback(async () => {
    if (!session || farmId === null) return;
    setLoading(true);
    setError(null);
    try {
      setDay(await api.day(session.token, farmId, date));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        saveSession(null);
        setSession(null);
        return;
      }
      if (e instanceof ApiError && e.code === "pin_change_required" && session) {
        setSession({ ...session, user: { ...session.user, must_change_pin: true } });
        return;
      }
      if (e instanceof ApiError && e.code === "email_required" && session) {
        setSession({ ...session, user: { ...session.user, needs_email: true } });
        return;
      }
      setError(isNetworkError(e) ? t("연결이 안 됩니다. 전파가 닿는 곳에서 다시 불러와 주세요.") : (e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [session, farmId, date, lang]);

  useEffect(() => {
    load();
    refreshQueued();
  }, [load, refreshQueued]);

  // 연결되면 대기열 전송
  useEffect(() => {
    if (!session) return;
    const run = async () => {
      if (pending().length === 0) return;
      const { left, rejected } = await flush(session.token);
      if (rejected.length) showToast(t("{house} 저장이 거부됐습니다: {msg}", { house: rejected[0].item.houseName, msg: rejected[0].message }));
      refreshQueued();
      if (left === 0) load();
    };
    run();
    window.addEventListener("online", run);
    return () => window.removeEventListener("online", run);
  }, [session, load, refreshQueued]);

  // 휴대폰 뒤로가기 → 동 목록
  useEffect(() => {
    const onPop = () => setHouseId(null);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const open = (id: number) => {
    if (houseId === null) window.history.pushState({ house: id }, "");
    setHouseId(id);
    window.scrollTo(0, 0);
  };
  const close = () => {
    if (window.history.state?.house) window.history.back();
    else setHouseId(null);
  };

  // ?house=<id>: 대시보드의 '지금 입력'에서 왔으면 그 동 입력을 바로 연다 (한 번만)
  const [houseFromUrl, setHouseFromUrl] = useState<number | null>(null);
  useEffect(() => {
    const h = Number(new URLSearchParams(window.location.search).get("house"));
    if (h) setHouseFromUrl(h);
  }, []);
  useEffect(() => {
    if (houseFromUrl && day?.houses.some((h) => h.house.id === houseFromUrl)) {
      setHouseId(houseFromUrl);
      setHouseFromUrl(null);
    }
  }, [day, houseFromUrl]);

  const nextTodo = (afterId: number, d: DayView, q: Set<number>): number | null => {
    const hs = d.houses;
    const i = hs.findIndex((h) => h.house.id === afterId);
    for (let k = 1; k <= hs.length; k++) {
      const h = hs[(i + k) % hs.length];
      if (!h.empty && h.editable !== false && !h.record && !q.has(h.house.id) && h.house.id !== afterId) return h.house.id;
    }
    return null;
  };

  const proceed = (nextId: number | null) => {
    setSheet(null);
    if (nextId !== null) open(nextId);
    else close();
  };

  const save = async (body: Record<string, number | string | null>) => {
    if (!session || !day || houseId === null) return;
    const hv = day.houses.find((h) => h.house.id === houseId)!;
    setSaving(true);
    try {
      const updated: HouseView = await api.saveDaily(session.token, day.farm.id, houseId, day.date, body);
      const nd: DayView = {
        ...day,
        houses: day.houses.map((h) => (h.house.id === houseId ? updated : h)),
      };
      setDay(nd);
      const nextId = nextTodo(houseId, nd, queued);
      if (updated.warnings.length) {
        setSheet({ houseName: hv.house.name, houseId: hv.house.id, dead: typeof updated.record?.mortality === "number" ? updated.record.mortality : null, warnings: updated.warnings, nextId });
      } else {
        showToast(t("{house} 저장했습니다", { house: hv.house.name }));
        proceed(nextId);
      }
    } catch (e) {
      if (isNetworkError(e) || (e instanceof ApiError && e.status >= 500)) {
        enqueue({ farmId: day.farm.id, houseId, houseName: hv.house.name, date: day.date, body, queuedAt: Date.now() });
        const q = new Set(queued).add(houseId);
        setQueued(q);
        setPendingCount(pending().length);
        showToast(t("{house} 입력을 휴대폰에 보관했습니다. 연결되면 보냅니다.", { house: hv.house.name }));
        proceed(nextTodo(houseId, day, q));
      } else {
        showToast((e as Error).message);
      }
    } finally {
      setSaving(false);
    }
  };

  if (!ready) return null;
  if (!session)
    return (
      <Login
        onLogin={(s, pin) => {
          saveSession(s);
          setSession(s);
          setTempPin(s.user.must_change_pin ? pin : null);
          setKnownPin(pin);
          setFarmId(pickFarm(s) || null);
        }}
      />
    );
  if (session.user.must_change_pin)
    return (
      <SetPin
        session={session}
        tempPin={tempPin}
        onDone={(s, pin) => {
          saveSession(s);
          setSession(s);
          setTempPin(null);
          setKnownPin(pin);
          setFarmId(pickFarm(s) || null);
          showToast(t("비밀번호를 정했습니다"));
        }}
        onCancel={() => signOut(session)}
      />
    );
  if (session.user.needs_email)
    return (
      <SetEmail
        session={session}
        knownPin={knownPin}
        onDone={(s) => {
          saveSession(s);
          setSession(s);
          setKnownPin(null);
          setFarmId(pickFarm(s) || null);
          showToast(t("아이디를 정했습니다. 다음부터 이 아이디로 로그인합니다"));
        }}
        onCancel={() => signOut(session)}
      />
    );

  if (session.user.role === "platform_admin")
    return (
      <main>
        <PlatformConsole token={session.token} />
      </main>
    );
  if (session.user.role === "lab_researcher") {
    // 연구원: 첫 화면은 검사 접수함
    go("/desk/", true);
    return null;
  }
  const isBansukUser = ["bansuk_vet", "bansuk_staff", "admin"].includes(session.user.role);
  const qs = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
  if (isBansukUser && !qs.get("farm"))
    return (
      <main>
        <BansukHome token={session.token} />
      </main>
    );
  if (isBansukUser && qs.get("mode") !== "input")
    return (
      <main>
        <BansukFarm token={session.token} farmId={Number(qs.get("farm"))} farms={session.farms} />
      </main>
    );

  // 농장주 PC 화면: 운영 대시보드 (입력은 /?mode=input 에서 휴대폰 화면 그대로)
  const farmPc = !isBansukUser && view === "pc";
  if (farmPc && qs.get("mode") !== "input" && farmId)
    return (
      <main>
        <BansukFarm token={session.token} farmId={farmId} farms={session.farms} who="farm" />
      </main>
    );

  const houseIdx = day?.houses.findIndex((h) => h.house.id === houseId) ?? -1;
  const current = houseIdx >= 0 && day ? day.houses[houseIdx] : null;

  return (
    <main className={`${!current && tab !== "input" ? "is-wide" : ""}${farmPc ? " fx-narrow" : ""}`}>
      {current && day ? (
        <HouseEntry
          key={`${current.house.id}-${day.date}`}
          view={current}
          config={day.config}
          position={{
            index: Math.max(0, day.houses.filter((h) => !h.empty && h.editable !== false).findIndex((h) => h.house.id === houseId)),
            total: day.houses.filter((h) => !h.empty && h.editable !== false).length,
          }}
          saving={saving}
          onBack={close}
          onSave={save}
          farmWide={farmWideToday(day.houses, current.house.id)}
        />
      ) : (
        <Home
          tab={tab}
          onTab={setTab}
          token={session.token}
          isBansuk={["bansuk_vet", "bansuk_staff", "admin"].includes(session.user.role)}
          day={day}
          date={date}
          farms={session.farms}
          farmId={farmId ?? 0}
          queued={queued}
          pendingCount={pendingCount}
          loading={loading}
          error={error}
          onDate={setDate}
          onFarm={setFarmId}
          onOpen={open}
          onRetry={load}
          isAdmin={session.user.role === "admin"}
          onLogout={() => signOut(session)}
        />
      )}

      {sheet && (
        <div className="sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
          <div className="sheet">
            <h2 id="sheet-title">{t("{house} 저장했습니다. 확인할 것이 있습니다.", { house: sheet.houseName })}</h2>
            <ul>
              {sheet.warnings.map((w) => (
                <li key={w.code} className={`warn warn-${w.level}`}>
                  {w.message}
                </li>
              ))}
            </ul>
            {sheet.warnings.some((w) => w.code === "mortality_spike") && (
              <a
                className="btn-report"
                href={`/cases/?new=1&farm=${farmId}&house=${sheet.houseId}${sheet.dead !== null ? `&dead=${sheet.dead}` : ""}`}
              >
                {t("반석에 폐사 신고")}
                <small>{t("부검이 필요한지 반석이 확인하고 일정을 잡아 드립니다.")}</small>
              </a>
            )}
            <div className="sheet-actions">
              <button type="button" className="btn-ghost" onClick={() => setSheet(null)}>
                {t("다시 고치기")}
              </button>
              <button type="button" className="btn-primary" onClick={() => proceed(sheet.nextId)}>
                {sheet.nextId !== null ? t("확인, 다음 동") : t("확인")}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </main>
  );
}

/** 농장 전체에 하나인 값(바깥 온도): 그날 다른 동에 적은 값이 있으면 다음 동에 미리 채운다. */
const FARM_WIDE = ["out_temp_min", "out_temp_max"];
function farmWideToday(houses: { house: { id: number }; record: Record<string, unknown> | null }[], except: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const h of houses) {
    if (h.house.id === except || !h.record) continue;
    for (const k of FARM_WIDE) if (out[k] === undefined && typeof h.record[k] === "number") out[k] = h.record[k] as number;
  }
  return out;
}
