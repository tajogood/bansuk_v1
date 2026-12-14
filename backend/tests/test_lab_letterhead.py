from app.lab_letterhead import classify


def test_classify_footer_lines():
    got = classify([
        "㈜가나연구소/가나진료소",
        "  GANA LAB/GANA CLINIC",
        "충청북도 가나군 가나면 가나로 12번길 3",
        "TEL : 043-000-0000 / FAX : 043-000-0001",
        "* 이 결과서는 의뢰된 시료에 대한 것으로 검사목적 이외에는 사용할 수 없음",
    ])
    assert got["name"] == "㈜가나연구소/가나진료소"
    assert got["name_en"] == "GANA LAB/GANA CLINIC"
    assert got["address"].startswith("충청북도")
    assert got["contact"].startswith("TEL")
    assert got["note"].startswith("*")
