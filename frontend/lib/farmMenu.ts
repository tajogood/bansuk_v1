/** 농장 계정 메뉴 (PC 왼쪽 메뉴와 휴대폰 '전체 메뉴'가 같은 목록을 쓴다) */
export type MenuItem = { href: string; label: string; group: string; icon: string };

type T = (ko: string, vars?: Record<string, string | number>) => string;

export function farmMenu(t: T, role: string, fid: number | null | undefined, group: { id: number } | null, isBansuk: boolean): MenuItem[] {
  const manage = role === "farm_owner" || role === "farm_manager";
  return [
    ...(group && !isBansuk ? [{ href: `/group/?id=${group.id}`, label: t("그룹 현황"), group: t("대시보드"), icon: "map" }] : []),
    { href: `/?farm=${fid}`, label: t("운영 대시보드"), group: t("대시보드"), icon: "home" },
    { href: `/?farm=${fid}&view=barn`, label: t("3D 계사"), group: t("대시보드"), icon: "farm" },
    ...(role === "farm_owner" ? [{ href: `/exec/?farm=${fid}`, label: t("경영 대시보드"), group: t("대시보드"), icon: "chart" }] : []),
    { href: `/flock-status/?farm=${fid}`, label: t("계군 현황"), group: t("대시보드"), icon: "farm" },
    { href: `/flock-compare/?farm=${fid}`, label: t("계군 비교"), group: t("대시보드"), icon: "chart" },
    { href: `/house-plan/?farm=${fid}`, label: t("계사 일정표"), group: t("대시보드"), icon: "farm" },
    { href: `/stats/?farm=${fid}`, label: t("생산 통계"), group: t("대시보드"), icon: "chart" },
    ...(role !== "farm_worker" ? [{ href: `/outlook/?farm=${fid}`, label: t("생산 전망"), group: t("대시보드"), icon: "chart" }] : []),
    ...(role !== "farm_viewer" ? [{ href: `/?farm=${fid}&mode=input`, label: t("일일 기록 입력"), group: t("우리 농장"), icon: "pencil" }] : []),
    { href: "/cases/", label: t("폐사·부검"), group: t("우리 농장"), icon: "case" },
    { href: `/clinic/?farm=${fid}`, label: t("수의사 진료 자료"), group: t("우리 농장"), icon: "report" },
    ...(role !== "farm_worker" ? [{ href: `/shipping/?farm=${fid}`, label: t("출하"), group: t("우리 농장"), icon: "truck" }] : []),
    ...(manage ? [{ href: `/ventilation/?farm=${fid}`, label: t("환기 시뮬레이션"), group: t("우리 농장"), icon: "farm" }] : []),
    ...(manage ? [{ href: "/upload/", label: t("엑셀 올리기"), group: t("기록"), icon: "upload" }] : []),
    { href: `/records/?farm=${fid}`, label: t("방역·투약 기록"), group: t("기록"), icon: "shield" },
    ...(manage ? [{ href: `/documents/?farm=${fid}`, label: t("점검 서류"), group: t("기록"), icon: "report" }] : []),
    { href: `/flocks/?farm=${fid}`, label: t("계군 관리"), group: t("기록"), icon: "farm" },
    { href: "/lab/", label: t("질병 검사 결과"), group: t("기록"), icon: "lab" },
    { href: `/settings/?farm=${fid}`, label: t("농장 설정"), group: t("설정"), icon: "gear" },
  ];
}
