import type { Metadata, Viewport } from "next";
import "./pretendard.css";
import "./globals.css";
import "./help.css";
import BansukFrame from "@/components/BansukFrame";
import DemoBar from "@/components/DemoBar";
import { HelpCenter, HelpFab } from "@/components/help/Help";

const BASE = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/$/, "");
// 데모 빌드에서만: 비밀번호를 넣기 전에는 화면을 가린다 (비밀번호는 빌드 때 해시로만 받는다)

const PREPAINT = `try{var s=JSON.parse(localStorage.getItem("bansuk.session")||"null"),u=s&&s.user;
if(u&&!u.must_change_pin&&!u.needs_email&&["bansuk_vet","bansuk_staff","admin","lab_researcher","platform_admin"].indexOf(u.role)>=0){
var d=document.documentElement,m=localStorage.getItem("bansuk_theme")||"auto";d.classList.add("bs-pre");
if(m==="dark"||(m==="auto"&&window.matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches))d.dataset.theme="dark";}}catch(e){}`;

export const metadata: Metadata = {
  title: process.env.NEXT_PUBLIC_APP_TITLE ?? "가금 농장 관리",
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
        {/* 페이지를 옮길 때 첫 화면이 하얗게 번쩍이지 않도록, 그리기 전에 저장된 테마와 반석 화면 바탕을 먼저 적용 (BansukFrame과 같은 판정) */}
        <script dangerouslySetInnerHTML={{ __html: PREPAINT }} />
      </head>
      <body>
        <BansukFrame>{children}</BansukFrame>
        <HelpFab />
        <HelpCenter />
        <DemoBar />
      </body>
    </html>
  );
}
