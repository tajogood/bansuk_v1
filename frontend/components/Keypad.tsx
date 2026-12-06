"use client";

import { useT } from "@/lib/i18n";

type Props = {
  allowDecimal: boolean;
  hasPrevious: boolean;
  isLast: boolean;
  saving: boolean;
  onDigit: (d: string) => void;
  onBackspace: () => void;
  onClear: () => void;
  onPrevious: () => void; // 어제 값 넣기
  onBack: () => void; // 이전 칸
  onNext: () => void; // 다음 칸 또는 저장
  onSign?: () => void; // 영하 입력 (온도 칸에서만)
};

/**
 * 계사 안에서 장갑 낀 손으로도 누를 수 있게 키를 크게 만든 숫자 키패드.
 * OS 키보드를 쓰지 않아 화면이 흔들리지 않고, 다음 칸 이동이 한 번에 된다.
 */
export default function Keypad(p: Props) {
  const t = useT();
  const tap = (fn: () => void) => (e: React.PointerEvent) => {
    e.preventDefault();
    if (navigator.vibrate) navigator.vibrate(8);
    fn();
  };
  const digit = (d: string) => (
    <button key={d} type="button" className="key" onPointerDown={tap(() => p.onDigit(d))}>
      {d}
    </button>
  );

  return (
    <div className="keypad" role="group" aria-label={t("숫자 키패드")}>
      {digit("1")}
      {digit("2")}
      {digit("3")}
      <button
        type="button"
        className="key key-fn"
        aria-label={t("지우기")}
        onPointerDown={tap(p.onBackspace)}
        onContextMenu={(e) => {
          e.preventDefault();
          p.onClear();
        }}
      >
        ⌫
      </button>
      {digit("4")}
      {digit("5")}
      {digit("6")}
      <button
        type="button"
        className="key key-fn key-yesterday"
        disabled={!p.hasPrevious}
        onPointerDown={tap(p.onPrevious)}
      >
        {t("어제와")}
        <br />
        {t("같음")}
      </button>
      {digit("7")}
      {digit("8")}
      {digit("9")}
      <button
        type="button"
        className={`key key-next ${p.isLast ? "is-save" : ""}`}
        disabled={p.saving}
        onPointerDown={tap(p.onNext)}
      >
        {p.saving ? t("저장 중") : p.isLast ? t("저장") : t("다음")}
      </button>
      {p.onSign ? (
        // 온도 칸: 소수점 자리를 반으로 나눠 영하(−) 키를 둔다
        <span className="key-split">
          <button type="button" className="key key-fn" aria-label={t("영하로 바꾸기")} onPointerDown={tap(p.onSign)}>
            ±
          </button>
          <button type="button" className="key key-fn" aria-label={t("소수점")} onPointerDown={tap(() => p.onDigit("."))}>
            .
          </button>
        </span>
      ) : (
        <button
          type="button"
          className="key key-fn"
          disabled={!p.allowDecimal}
          aria-label={t("소수점")}
          onPointerDown={tap(() => p.onDigit("."))}
        >
          .
        </button>
      )}
      {digit("0")}
      <button type="button" className="key key-fn key-small" onPointerDown={tap(p.onBack)}>
        {t("이전 칸")}
      </button>
    </div>
  );
}
