import type { Metadata, Viewport } from "next";
import "./pretendard.css";
import "./globals.css";
import "./help.css";
import BansukFrame from "@/components/BansukFrame";
import { HelpCenter, HelpFab } from "@/components/help/Help";

const BASE = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/$/, "");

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
      </head>
      <body>
        <BansukFrame>{children}</BansukFrame>
        <HelpFab />
        <HelpCenter />
      </body>
    </html>
  );
}
