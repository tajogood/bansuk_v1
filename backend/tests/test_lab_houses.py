"""성적서 머리의 계사·입추일·일령 나누기 (여러 줄이어도 빠뜨리지 않기), 숫자 표시 형식."""
from app.lab_importers.houses import sample_house, split_houses
from app.lab_importers.report import shown_number


def rows(*a):
    r, ok = split_houses(*a)
    return [(x["label"], x["placed_on"], x["age_days"]) for x in r], ok


def test_multi_line_placed_and_age():
    assert rows("4,6,7동", "4,6동 : 2024.09.09\n7동 : 2024.05.13", "276일령, 395일령") == (
        [("4동", "2024-09-09", 276), ("6동", "2024-09-09", 276), ("7동", "2024-05-13", 395)], True)
    r, ok = rows("4,10,11,12동", "      4동 : 2023.06.22\n10,11동 : 2022.11.02\n    12동 : 2023.01.13",
                 "    4동 : 87일령\n10,11동 : 319일령\n    12동 : 247일령")
    assert ok and r[1] == ("10동", "2022-11-02", 319) and r[3] == ("12동", "2023-01-13", 247)
    assert rows("육성A,B동", "2023.03.03\n2023.02.07", "67일령, 91일령")[0] == [("육성A동", "2023-03-03", 67), ("육성B동", "2023-02-07", 91)]
    assert rows(None, "1농장 : 2022.07.13\n2농장 : 2022.06.29", None)[0] == [("1농장", "2022-07-13", None), ("2농장", "2022-06-29", None)]
    r, ok = rows("1~6동", None, "1, 2동 : 232일령\n3동 : 197일령\n4, 5동 : 148일령\n6동 : 121일령")
    assert ok and [x[2] for x in r] == [232, 232, 197, 148, 148, 121]
    assert rows("2,3동", None, "2동 : 33주령          3동 : 22주령")[0] == [("2동", None, 231), ("3동", None, 154)]
    assert rows("4동", "2024-09-02", "27일령") == ([("4동", "2024-09-02", 27)], True)


def test_unmatched_is_flagged_not_guessed():
    assert rows("1,2,3동", "2024.01.02\n2024.02.03", "100일령")[1] is False
    assert rows("3동", "2022-06-02", "42일령\n44일령")[1] is False


def test_sample_house():
    r, _ = split_houses("7,9,10,12동", None, None)
    assert sample_house(" 10동-기관, 맹장편도 등", r) == "10동"
    assert sample_house("ALV 양성 대조 (+)", r) is None


def test_shown_number():
    assert shown_number(49, '\\ "BS26 - PCR - "0000') == "BS26 - PCR - 0049"
    assert shown_number(12, "0") == 12
