"""자동 소견 가이드: 소견을 항원별 문장으로 나누기, 조사, 통계 문장."""
from app import lab_opinion as L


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
