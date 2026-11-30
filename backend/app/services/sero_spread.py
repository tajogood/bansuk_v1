"""혈청 앞·뒤 비교와 전파 흐름.

계사 앞쪽(입구 쪽)과 뒤쪽 시료를 따로 보면, 질병이 앞에서 들어와 뒤로 퍼지는지 알 수 있다.
- 채혈일마다 항원별로 앞(front)·뒤(back) 평균 역가군 (층별 줄을 합쳐 계산) 과 층별 앞·뒤
- 흐름 신호 (참고):
  · 앞 먼저 상승: 앞이 직전보다 RISE 이상 오르고 뒤보다 GAP 이상 높음
  · 뒤 따라 상승: 직전에 앞이 GAP 이상 높았는데 이번에 뒤가 RISE 이상 올라 차이가 줄어듦 → 앞에서 뒤로 퍼진 흔적
  · 앞·뒤 차이 큼: 처음 채혈부터 차이가 BIG 이상
접종(특히 오일백신)은 앞·뒤가 같이 오르므로, 차이가 벌어지는 것이 '고르지 않은 감염·접종'의 신호다.
"""
from __future__ import annotations

from ..lab_catalog import mean_of

GAP = 1.0  # 앞·뒤 차이 (역가군)
RISE = 1.0  # 채혈 사이 상승폭
BIG = 1.5


def _pool(rows: list[dict]) -> tuple[float | None, int]:
    total: list[int] = []
    for r in rows:
        for i, c in enumerate(r.get("counts") or []):
            while len(total) <= i:
                total.append(0)
            total[i] += c or 0
    return mean_of(total), sum(total)


def _f(v: float | None) -> str:
    return "—" if v is None else f"{v:.1f}"


def spread(series: list[dict], en: bool = False) -> list[dict]:
    """series: titers()의 [{antigen, points:[{sampled_on, age_days, layer, position, counts, …}]}]"""
    out = []
    for s in series:
        by_date: dict[str, list[dict]] = {}
        for p in s["points"]:
            by_date.setdefault(p["sampled_on"] or "", []).append(p)
        dates = []
        for d in sorted(by_date):
            pts = by_date[d]
            allm, _ = _pool(pts)  # 앞·뒤를 나누지 않은 채혈(합계 한 줄)도 흐름에 '전체'로 넣는다
            front, nf = _pool([p for p in pts if p.get("position") == "front"])
            back, nb = _pool([p for p in pts if p.get("position") == "back"])
            layers = []
            for lay in sorted({p.get("layer") for p in pts if p.get("layer")}):
                lp = [p for p in pts if p.get("layer") == lay]
                lf, _ = _pool([p for p in lp if p.get("position") == "front"])
                lb, _ = _pool([p for p in lp if p.get("position") == "back"])
                la, _ = _pool(lp)
                layers.append({"layer": lay, "front": lf, "back": lb, "all": la})
            dates.append({"sampled_on": d, "age_days": pts[0].get("age_days"), "all": allm, "front": front, "back": back, "n_front": nf, "n_back": nb,
                          "gap": round(back - front, 1) if front is not None and back is not None else None, "layers": layers})
        if not any(x["front"] is not None or x["back"] is not None or len(x["layers"]) >= 2 for x in dates):
            continue  # 앞·뒤도 층 구분도 없는 항원은 흐름을 그리지 않는다
        notes = []
        fb = [x for x in dates if x["gap"] is not None]
        for i, x in enumerate(fb):
            d = x["sampled_on"][5:].replace("-", "/")
            if i == 0:
                if abs(x["gap"]) >= BIG:
                    if x["gap"] < 0:
                        notes.append({"level": "info", "sampled_on": x["sampled_on"], "kind": "gap_front",
                                      "text": (f"{d}: front {_f(x['front'])} vs back {_f(x['back'])} — the front is clearly higher"
                                               if en else f"{d}: 앞 {_f(x['front'])} · 뒤 {_f(x['back'])} — 앞쪽이 뚜렷하게 높습니다")})
                    else:
                        notes.append({"level": "info", "sampled_on": x["sampled_on"], "kind": "gap_back",
                                      "text": (f"{d}: back {_f(x['back'])} vs front {_f(x['front'])} — the back is higher (started at the back, or uneven vaccination?)"
                                               if en else f"{d}: 뒤 {_f(x['back'])} · 앞 {_f(x['front'])} — 뒤쪽이 더 높습니다 (뒤에서 시작했거나 접종이 고르지 않았을 수 있음)")})
                continue
            p = fb[i - 1]
            df, db = x["front"] - p["front"], x["back"] - p["back"]
            if df >= RISE and x["gap"] <= -GAP:
                notes.append({"level": "warn", "sampled_on": x["sampled_on"], "kind": "front_first",
                              "text": (f"{d}: the front rose first (front {_f(p['front'])}→{_f(x['front'])}, back {_f(p['back'])}→{_f(x['back'])}). "
                                       "It may have come in at the front — check the back at the next sampling."
                                       if en else f"{d}: 앞쪽이 먼저 올랐습니다 (앞 {_f(p['front'])}→{_f(x['front'])}, 뒤 {_f(p['back'])}→{_f(x['back'])}). "
                                       "앞에서 들어온 감염일 수 있으니 다음 채혈 때 뒤쪽을 확인하세요.")})
            elif p["gap"] <= -GAP and db >= RISE and x["gap"] >= p["gap"] + 0.8:
                notes.append({"level": "warn", "sampled_on": x["sampled_on"], "kind": "back_follows",
                              "text": (f"{d}: the back caught up (back {_f(p['back'])}→{_f(x['back'])}, gap {p['gap']:+.1f}→{x['gap']:+.1f}). "
                                       "Looks like spread from front to back."
                                       if en else f"{d}: 뒤쪽이 따라 올랐습니다 (뒤 {_f(p['back'])}→{_f(x['back'])}, 차이 {p['gap']:+.1f}→{x['gap']:+.1f}). "
                                       "앞에서 뒤로 퍼진 흔적으로 볼 수 있습니다.")})
            elif x["gap"] >= GAP and db >= RISE and df < RISE:
                notes.append({"level": "warn", "sampled_on": x["sampled_on"], "kind": "back_first",
                              "text": (f"{d}: the back rose first (back {_f(p['back'])}→{_f(x['back'])}, front {_f(p['front'])}→{_f(x['front'])})."
                                       if en else f"{d}: 뒤쪽이 먼저 올랐습니다 (뒤 {_f(p['back'])}→{_f(x['back'])}, 앞 {_f(p['front'])}→{_f(x['front'])}).")})
        out.append({"antigen": s["antigen"], "dates": dates, "notes": notes})
    return out
