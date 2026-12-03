import type { Metadata, Viewport } from "next";
import "./pretendard.css";
import "./globals.css";
import "./help.css";
import BansukFrame from "@/components/BansukFrame";
import { HelpCenter, HelpFab } from "@/components/help/Help";

export const metadata: Metadata = {
  title: "반석 생산 기록",
  description: "농장 일일 생산 기록 입력",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icon.svg", apple: "/icon-192.png" },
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
