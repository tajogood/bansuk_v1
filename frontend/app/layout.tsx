import type { Metadata, Viewport } from "next";
import "./pretendard.css";
import "./globals.css";
import "./help.css";
import BansukFrame from "@/components/BansukFrame";
import { HelpCenter, HelpFab } from "@/components/help/Help";

const BASE = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/$/, "");
// 데모 빌드에서만: 비밀번호를 넣기 전에는 화면을 가린다 (비밀번호는 빌드 때 해시로만 받는다)
const DEMO_PASS = process.env.NEXT_PUBLIC_DEMO === "1" ? process.env.NEXT_PUBLIC_DEMO_PASS_SHA ?? "" : "";
const COPYRIGHT = process.env.NEXT_PUBLIC_COPYRIGHT ?? "";

const PREPAINT = `try{var s=JSON.parse(localStorage.getItem("bansuk.session")||"null"),u=s&&s.user;
if(u&&!u.must_change_pin&&!u.needs_email&&["bansuk_vet","bansuk_staff","admin","lab_researcher","platform_admin"].indexOf(u.role)>=0){
var d=document.documentElement,m=localStorage.getItem("bansuk_theme")||"auto";d.classList.add("bs-pre");
if(m==="dark"||(m==="auto"&&window.matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches))d.dataset.theme="dark";}}catch(e){}`;

export const metadata: Metadata = {
  title: process.env.NEXT_PUBLIC_APP_TITLE ?? "반석 생산 기록",
  description: "농장 일일 생산 기록 입력",
  manifest: `${BASE}/manifest.webmanifest`,
  icons: { icon: `${BASE}/icon.svg`, apple: `${BASE}/icon-192.png` },
  appleWebApp: { capable: true, title: "생산 기록", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#1F5F45",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <head>
        <link
          rel="stylesheet"
          href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css"
        />
        {COPYRIGHT && <meta name="copyright" content={COPYRIGHT} />}
        {/* 페이지를 옮길 때 첫 화면이 하얗게 번쩍이지 않도록, 그리기 전에 저장된 테마와 반석 화면 바탕을 먼저 적용 (BansukFrame과 같은 판정) */}
        <script dangerouslySetInnerHTML={{ __html: PREPAINT }} />
        {DEMO_PASS && (
          <>
            <script dangerouslySetInnerHTML={{ __html: `try{if(sessionStorage.getItem("demo.ok")===${JSON.stringify(DEMO_PASS)})document.documentElement.classList.add("demo-ok")}catch(e){}` }} />
            <style>{`html:not(.demo-ok) body>*:not(#demo-gate){visibility:hidden!important}html.demo-ok #demo-gate{display:none}
#demo-gate{position:fixed;inset:0;z-index:2147483600;display:grid;place-items:center;padding:24px;background:#0f1d16;color:#e8f1ec;font-family:Pretendard,system-ui,sans-serif}
#demo-gate form{width:min(380px,100%);display:grid;gap:14px}
#demo-gate h1{margin:0;font-size:22px;font-weight:800;letter-spacing:-.01em}
#demo-gate p{margin:0;color:#a9bfb2;font-size:14px;line-height:1.6}
#demo-gate input{height:48px;padding:0 14px;border-radius:10px;border:1px solid #3a5446;background:#16291f;color:#fff;font:inherit;font-size:16px}
#demo-gate input:focus{outline:2px solid #f4c542;outline-offset:1px}
#demo-gate button{height:48px;border:0;border-radius:10px;background:#f4c542;color:#2b2200;font:inherit;font-weight:800;font-size:15px;cursor:pointer}
#demo-gate .g-err{color:#ffb4a8;font-size:13px;min-height:18px}
#demo-gate small{display:block;margin-top:18px;color:#7f978a;font-size:12px;line-height:1.6}`}</style>
          </>
        )}
      </head>
      <body>
        {DEMO_PASS && (
          <div id="demo-gate">
            <form id="demo-gate-form" autoComplete="off">
              <h1>가금 농장 관리 플랫폼 · 데모</h1>
              <p>공유받은 비밀번호를 넣으면 화면을 볼 수 있습니다.</p>
              <input id="demo-gate-pass" type="password" aria-label="비밀번호" placeholder="비밀번호" autoFocus />
              <span className="g-err" id="demo-gate-err" role="alert" />
              <button type="submit">들어가기</button>
              {COPYRIGHT && <small>{COPYRIGHT}</small>}
            </form>
          </div>
        )}
        <BansukFrame>{children}</BansukFrame>
        <HelpFab />
        <HelpCenter />
      </body>
    </html>
  );
}
