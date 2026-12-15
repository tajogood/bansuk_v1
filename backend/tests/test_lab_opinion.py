"""자동 소견 가이드: 소견을 항원별 문장으로 나누기, 조사, 통계 문장."""
from app.opinion_engine import features as F, text as T
from app.opinion_engine.guide import stat_sentence


class L:  # 예전 이름으로 묶어 쓰기
    segments = staticmethod(T.segments)
    josa = staticmethod(T.josa)
    _short_target = staticmethod(T._short_target)
    _compose = staticmethod(T._compose)
    features = staticmethod(F.features)
    stat_sentence = staticmethod(stat_sentence)


def test_segments_split_by_antigen_and_join_continuation():
    op = ("* ND, LPAI : 대체로 항체 형성은 균일하나 낮은 개체 확인\n"
          "          (접종 중 빠졌을 가능성이 있음)\n"
          "* SG/SP : 전수 음성 → 정상\n"
          "IBD-XR : 항체역가가 높으나 큰 의미가 없음\n"
          "* 전반적인 결과는 2-1동과 같은 양상")
    segs = L.segments(op)
    assert segs[0]["ags"] == ["nd_hi", "lpai_hi"] and segs[0]["text"].endswith("(접종 중 빠졌을 가능성이 있음)")
    assert segs[1]["ags"] == ["sg_agg"] and segs[1]["text"] == "전수 음성 → 정상"
    assert segs[2]["ags"] == ["ibd_elisa"]
    assert segs[3]["ags"] == [] and "2-1동" in segs[3]["text"]


def test_not_antigen_label_is_general():
    assert L.segments("결과 : 이상 없음")[0]["ags"] == []


def test_josa_and_short_target():
    assert L.josa("RA") == "가" and L.josa("뉴캐슬병") == "이" and L.josa("H9N") == "이"
    assert L._short_target("RA(338 bp)") == "RA" and L._short_target("AIV qPCR") == "AIV"


def test_stat_sentence_house_style():
    f = L.features([{"antigen": "ib_elisa", "counts": [0, 0, 0, 0, 0, 1, 2, 3, 2], "position": None}], 200)["ib_elisa"]
    s = L.stat_sentence("ib_elisa", f, {"grade": "good"}, {"q1": 5.0, "med": 5.5, "q3": 6.0}, {"date": "2026-03-01", "mean": 5.0})
    assert "같은 일령대보다 높게" in s and "균일도 양호" in s and "상승" in s
    neg = L.features([{"antigen": "sg_agg", "counts": [10], "position": None}], 200)["sg_agg"]
    assert L.stat_sentence("sg_agg", neg, None, None, None) == "전수 음성 → 정상"


def test_compose_groups_same_sentence():
    assert L._compose([("ND", "양호"), ("LPAI", "양호"), ("IB", "낮음")]) == "* ND, LPAI : 양호\n* IB : 낮음"


def test_harvest_finds_labelled_opinion_and_skips_footer():
    from app.opinion_engine.harvest import sheet_opinions
    g = {(0, 0): "혈 청 검 사 결 과 서", (20, 1): "소견", (20, 3): "* ND : 항체역가가 균일하게 형성되어 있음.",
         (21, 3): "* IB : 균일도가 낮음, 추후 검사 필요", (23, 1): "* 본 통보서는 의뢰된 가검물에 한정된 검사결과로 …",
         (40, 1): "소견", (40, 3): "SG : 15수 중 1수 항체역가 확인"}
    ops = sheet_opinions(g)
    assert len(ops) == 2 and "ND" in ops[0][1] and "IB" in ops[0][1] and "통보서" not in ops[0][1]
    assert ops[1][1].startswith("SG")


def test_harvest_fallback_by_sentence_shape():
    from app.opinion_engine.harvest import sheet_opinions
    g = {(5, 2): "의뢰하신 가검물에서 APV가 음성으로 확인되었습니다.", (6, 2): "M 양성대조 음성대조"}
    assert sheet_opinions(g) == [(0, "의뢰하신 가검물에서 APV가 음성으로 확인되었습니다.")]


# ── 구절 조합 ──
from types import SimpleNamespace

from app.opinion_engine import phrases as P


def test_clauses_split_and_close():
    cs = P.clauses("항체역가가 양호하게 형성되어 있으나, 균일도가 낮아 접종 누락 가능성 확인 요망.")
    assert cs[0].endswith("있음")
    assert any("확인 요망" in c for c in cs)
    assert P._close("양호하나") == "양호함"
    assert P._close("계군이며") == "계군임"


def test_shape_ignores_numbers_and_softeners():
    assert P.shape("1수의 항체역가가 매우 낮음") == P.shape("3수의 항체역가가 낮음")


def _case(i, mean, sd, low, text):
    f = {"n": 20, "mean": mean, "sd": sd, "low_k": low, "low_share": low / 20, "split": False, "gap": 0, "band": "w17"}
    return SimpleNamespace(id=i, farm_label=f"f{i % 3}", sampled_on=None, features={"nd_hi": f},
                           segments=[{"ags": ["nd_hi"], "text": text}])


def test_compose_picks_clause_by_condition():
    cases = []
    for i in range(12):  # 균일도 나쁠 때만 '접종균일도 체크 필요'
        bad = i % 2 == 0
        cases.append(_case(i, 7.0, 2.4 if bad else 0.6, 3 if bad else 0,
                           "항체역가가 양호하게 형성되어 있음, 접종균일도 체크 필요" if bad else "항체역가가 양호하게 형성되어 있음"))
    m = P.Model(cases)
    bad = m.compose("nd_hi", cases[0].features["nd_hi"])
    good = m.compose("nd_hi", cases[1].features["nd_hi"])
    assert "균일도" in bad["text"] and "균일도" not in good["text"]
    assert all(c["why"] is not None for c in bad["clauses"])
    lib = P.library(m, "nd_hi")
    assert lib and lib[0]["count"] >= 6
