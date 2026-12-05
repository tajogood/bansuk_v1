/* 7일 평균: 그날을 포함한 앞 7일의 평균 (기록 없는 날은 빼고, 4일 이상 있을 때만).
   현장에서 가장 많이 보는 기준이라 추이 그래프의 기본 선으로 쓴다. 하루하루의 흔들림이 걷혀 흐름이 보인다. */
export function rolling7(values: (number | null)[], need = 4): (number | null)[] {
  return values.map((_, i) => {
    let s = 0;
    let n = 0;
    for (let j = Math.max(0, i - 6); j <= i; j++) {
      const v = values[j];
      if (v != null && Number.isFinite(v)) { s += v; n++; }
    }
    return n >= need ? s / n : null;
  });
}

/** 앞쪽에 여유 날짜(pad)를 두고 평균을 낸 뒤 그 부분을 잘라 낸다 (그래프 첫 주도 온전한 7일 평균이 되게) */
export function rolling7Padded(values: (number | null)[], pad: number): (number | null)[] {
  return rolling7(values).slice(pad);
}
