# 검사 성적서 엑셀 견본

반석 검사 성적서(엑셀) 화면을 보고 같은 모양으로 만든 시험용 파일입니다. `질병 검사 결과 › 성적서 엑셀 올리기`에 그대로 올려 인식을 확인할 수 있습니다.

| 파일 | 종류 | 들어 있는 것 |
|---|---|---|
| APV_PCR_BS26-PCR-0040.xlsx | PCR (겔 사진) | 겔 사진, 대조 2 + 시료 1 (음성) |
| Sal_PCR_BS26-PCR-0035.xlsx | PCR (겔 사진) | 의심균주 양성 |
| MD_PCR_BS26-PCR-0036.xlsx | PCR (겔 사진) | 모근 양성 |
| AIV_qPCR_BS26-PCR-0044.xlsx | 실시간 PCR | 증폭 곡선, 시료 음성 |
| AIV_qPCR_BS26-PCR-0039.xlsx | 실시간 PCR | 증폭 곡선, 시료 Ct 22.419 양성 |
| MS_ELISA_BS26-MS-E0017.xlsx | ELISA | 역가 범위표, 판정 기준 S/P > 0.5, 분포, 시료 8 |
| FAdV_ELISA_BS26-FAdV-E0010.xlsx | ELISA | 다른 범위표, 판정 기준 S/P ≥ 0.500, 시료 8 |

다시 만들기: `app/lab_importers/sample_forms.py` (테스트도 이 모양을 씁니다). 실제 성적서 원본과 칸 위치가 다르면 원본 파일로 인식기를 맞춥니다.
