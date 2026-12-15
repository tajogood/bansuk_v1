"""소견 엔진: 지난 소견을 모으고(수집기·사례 저장), 지금 성적서에 맞는 문장을 제안하고(가이드),
얼마나 잘 맞히는지 잰다(성능 검사). 화면: /opinion-engine/ (문장 사전·사례 현황), 성적서의 '소견 가이드'.

모듈
- text: 소견을 항원별 문장으로 나누기, 항원 이름, 조사, 초안 묶기
- features: 결과 → 특징 (혈청 평균·흩어짐·낮은 개체·두 무리·앞뒤 차이 / PCR 양성 여부)
- harvest: 엑셀 시트에서 소견 칸 찾기 (결과 표를 못 읽어도)
- store: 사례 저장 (성적서는 발행할 때 자동, 엑셀은 명령으로)
- guide: 통계 문장 + 비슷한 지난 소견 + 초안
- evaluate: 한 건씩 빼고 맞혀 보기 (적중률)
- library: 문장 사전 (비슷한 문장 묶음, 쓴 횟수, 수치 범위), 쓰지 않을 문장
명령: python -m app.opinion_engine build --consultancy 반석 <폴더…> / eval --consultancy 반석
"""
from .guide import guide  # noqa: F401
from .store import add_report  # noqa: F401
