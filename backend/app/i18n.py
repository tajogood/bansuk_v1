"""응답 언어 (한국어 기본, 영어 지원).

화면이 보내는 Accept-Language가 en이면, 응답을 내보내기 직전에 문자열 값을 영어로 바꾼다.
- 코드 곳곳의 한국어 문구는 그대로 두고 여기 사전에서만 번역한다 (원문이 곧 키).
- 숫자가 들어간 문구는 PATTERNS의 정규식으로 바꾼다.
- 사전에 없는 문자열(농장·계사 이름처럼 사람이 입력한 값)은 그대로 둔다.
- 발행된 보고서도 저장된 한국어 결과를 읽을 때 번역되므로 영어로 볼 수 있다.
"""
from __future__ import annotations

import contextvars
import json
import re
from typing import Any

from fastapi import Request
from fastapi.exceptions import HTTPException
from fastapi.responses import JSONResponse

_lang: contextvars.ContextVar[str] = contextvars.ContextVar("lang", default="ko")


def current_lang() -> str:
    return _lang.get()


def pick_lang(header: str | None) -> str:
    return "en" if header and header.strip().lower().startswith("en") else "ko"


EXACT: dict[str, str] = {
    # 운영 화면 문구
    '생산·사료 기록이 멈췄습니다': 'Production and feed records have stopped',
    "출하했다면 '출하' 화면에서 노계 출하로 등록해 계군을 종료하세요": 'If the flock was shipped, record a spent-hen shipment on the Shipping screen to close the flock',
    '산란수가 수수보다 많습니다. 수수(분모)에 빠진 닭이 있거나 산란수 집계 시점이 다른지 확인하세요': 'More eggs than birds. Check whether birds are missing from the bird count, or eggs were counted at a different time',
    '고온 스트레스 주의': 'Watch for heat stress',
    '저온: 사료 섭취·급수 상태와 환기량을 확인하세요': 'Cold: check feed intake, water and ventilation',
    '손익분기 아래': 'Below break-even',
    '부검 건 답변 필요': 'Necropsy case needs a reply',
    '부검 결과 확인': 'Check the necropsy result',
    ' 외': ' and more',
    '산란율이 서서히 떨어지고 있습니다': 'Lay rate is slowly declining',
    '점등 타이머 확인': 'Check the light timer',
    '산란 계군 출신 지정': 'Flock origin set',
    '계사 일정 저장': 'House schedule saved', '계사 일정 삭제': 'House schedule deleted',
    '매우 낮음': 'very low',
    '100만 분의 1 미만': 'under 1 in a million',
    '다른 동 중앙값': 'the median of other houses',
    '품종 일치 품종사 기준표': 'Breeder table for the same breed',
    '같은 품종 자체 데이터': 'Own data for the same breed',
    '자체 데이터 (품종 구분 없음)': 'Own data (all breeds)',
    '계군에 고른 기준': 'Reference chosen for the flock',
    '농장 기본 기준': 'Farm default reference',
    '이 농장 예측 모델': "This farm's model",
    '끝난 사이클이 2개 미만이라 검증할 수 없음': 'Fewer than 2 finished cycles, so it cannot be validated',
    '엑셀 기록 (거래처 미기재)': 'Excel record (no buyer given)',
    '혼합': 'Mixed',
    '농장별': 'By farm',
    '계사별': 'By house',
    '프로그램 적용 여부': 'On a vaccine program',
    '하이라인브라운': 'Hy-Line Brown',
    '로만브라운': 'Lohmann Brown',
    '이사브라운': 'ISA Brown',
    '하이섹스브라운': 'Hisex Brown',
    # 사진 태깅
    "지난 부검 사진 올림": "Past necropsy photos uploaded", "사진 학습 데이터 내보냄": "Photo training data exported",
    "반석 계정만 쓸 수 있습니다": "Only Bansuk accounts can use this", "사진을 찾을 수 없습니다": "Photo not found",
    "저장 상태가 올바르지 않습니다": "Invalid save status", "모르는 장기입니다": "Unknown organ", "모르는 소견입니다": "Unknown lesion",
    "영역 좌표가 올바르지 않습니다": "Region coordinates are not valid", "모르는 질병입니다": "Unknown disease",
    "장기 영역을 하나 이상 그리거나, 질병 또는 '이상 없음'을 골라 주세요": "Draw at least one organ region, or choose a disease or 'No abnormal findings'",
    "확인하지 않은 자동 표시가 남아 있습니다. 확인하거나 지워 주세요": "Some automatic suggestions are not checked yet. Confirm or delete them",
    # 계군번호·접수번호
    "계군번호를 만들 수 없습니다. 입추일이나 일령을 적어 주세요 (사료·환경 시료면 '계군 없는 시료'를 고르세요)": "Cannot make a flock number. Enter the placement date or age (for feed or environment samples choose 'Sample without a flock')",
    "계군번호에 들어갈 계사를 고르거나 적어 주세요 (사료·환경 시료면 '계군 없는 시료'를 고르세요)": "Choose or enter the house for the flock number (for feed or environment samples choose 'Sample without a flock')",
    "분야마다 다른 글자를 써 주세요": "Use a different code for each field", "같은 약칭을 쓰는 농장이 있습니다": "Another farm already uses this short name",
    "아직 장기 인식 모델이 없습니다": "There is no organ recognition model yet",
    "태깅을 마친 사진이 아직 없습니다": "No photos have finished tagging yet",
    "부검 건 사진은 부검 화면에서 지워 주세요": "Delete necropsy case photos from the case screen",
    # 질병 (분석기 계열 이름)
    "고병원성 조류인플루엔자": "Highly pathogenic avian influenza", "저병원성 조류인플루엔자 (H9N2)": "Low pathogenic avian influenza (H9N2)",
    "뉴캐슬병": "Newcastle disease", "전염성 기관지염": "Infectious bronchitis", "전염성 후두기관염": "Infectious laryngotracheitis",
    "마이코플라스마 (MG·MS)": "Mycoplasma (MG/MS)", "가금티푸스": "Fowl typhoid", "살모넬라": "Salmonella",
    "대장균증": "Colibacillosis", "괴사성 장염": "Necrotic enteritis", "콕시듐증": "Coccidiosis", "마렉병": "Marek's disease",
    "림프성 백혈병": "Lymphoid leukosis", "계두": "Fowl pox", "산란저하증": "Egg drop syndrome",
    "지방간 출혈 증후군": "Fatty liver hemorrhagic syndrome", "난황성 복막염": "Egg yolk peritonitis", "닭진드기": "Red mite",
    "열 스트레스": "Heat stress", "전염성 F낭병 (감보로)": "Infectious bursal disease (Gumboro)", "조류뇌척수염": "Avian encephalomyelitis",
    "전염성 코라이자": "Infectious coryza", "조류 메타뉴모바이러스 (APV)": "Avian metapneumovirus (APV)",
    "닭 전염성 빈혈 (CIAV)": "Chicken infectious anemia (CIAV)", "레오바이러스": "Reovirus", "기타": "Other",
    # 분석기: 부검·검사 출처
    "부검 기록": "Necropsy records", "검사 결과": "Lab results",
    "부검 건수": "Necropsy cases", "신고 폐사수": "Reported deaths", "검사 건수": "Tests",
    "양성 건수": "Positive tests", "양성 비율": "Positive rate", "평균 역가군": "Mean titer group",
    "질병별": "By disease", "지역별": "By region", "항원별": "By antigen", "건": "cases",
    "대조를 뺀 시료 중 하나라도 양성이면 양성 (PCR·배양)": "Positive if any non-control sample is positive (PCR, culture)",
    "혈청 검사의 층·차량별 평균을 시료수로 가중 평균": "Weighted by sample count across groups in serology tests",
    "최종 진단(없으면 의심 질병) 기준. 질병이 여러 개면 질병마다 한 번씩 셉니다": "Based on final diagnosis (suspected diseases if none yet). A case with several diseases counts once per disease",
    "부검 결과를 먼저 저장해 주세요": "Save the necropsy result first",
    "'원인 미확정'은 다른 질병과 함께 고를 수 없습니다": "'Undetermined' cannot be chosen together with other diseases",
    "원인 미확정": "Undetermined",
    # 검사 결과
    "검사 결과를 찾을 수 없습니다": "Lab result not found",
    "이 농장의 부검 건이 아닙니다": "That necropsy case does not belong to this farm",
    "모르는 항원입니다": "Unknown antigen",
    "역가군 마리 수가 올바르지 않습니다": "Titer group counts are not valid",
    "이미 발행한 결과입니다": "This result is already issued",
    "결과를 한 줄 이상 입력해 주세요": "Enter at least one result row",
    "발행한 결과는 먼저 발행을 취소해야 지울 수 있습니다": "Withdraw an issued result before deleting it",
    "파일이 너무 큽니다": "The file is too large",
    "파일을 읽을 수 없습니다. 양식을 확인해 주세요": "Could not read the file. Check the template",
    "등록되지 않은 성적서 양식입니다": "Unknown report format",
    "'혈청' 또는 'PCR' 시트에서 읽을 줄이 없습니다": "No rows found in the '혈청' or 'PCR' sheet",
    "반석 표준 입력 양식 (엑셀)": "Bansuk standard input template (Excel)",
    # 규격
    "왕란": "Jumbo", "특란": "Extra large", "대란": "Large", "중란": "Medium", "소란": "Small",
    "쌍란": "Double yolk", "무대": "Mudae", "무중": "Mujung", "크랙": "Cracked", "파란": "Broken",
    # 역할·상태·기록
    "관리자": "Admin", "직원 (운영)": "Staff (operations)", "연구원 (검사실)": "Researcher (lab)",
    "컨설팅사 관리자": "Consultancy admin", "수의사·연구원": "Vet / researcher", "컨설팅사 직원": "Consultancy staff", "농장": "Farm",
    "시스템": "System",
    "초기 관리자 생성": "First admin created", "계정 생성": "Account created", "계정 수정": "Account updated",
    "비밀번호 초기화": "Password reset", "첫 비밀번호 설정": "First password set", "비밀번호 변경": "Password changed",
    "잠금 해제": "Unlocked", "로그인 잠김": "Login locked", "농장 생성": "Farm created", "농장 수정": "Farm updated",
    # 비밀번호 규칙
    "영문과 숫자를 섞어 8자 이상": "at least 8 characters with letters and numbers",
    "숫자 6자리": "6 digits",
    "영문과 숫자를 섞어 8자 이상으로 정해 주세요": "Use at least 8 characters with both letters and numbers",
    "휴대폰 번호 뒷자리는 넣지 마세요": "Do not include the last digits of your phone number",
    "숫자 6자리로 정해 주세요": "Use exactly 6 digits",
    "같은 숫자 반복이나 123456 같은 연속 숫자는 쓸 수 없습니다": "Repeated digits or sequences like 123456 are not allowed",
    "휴대폰 번호의 일부는 쓸 수 없습니다": "Part of your phone number cannot be used",
    "지금 비밀번호와 다른 것으로 정해 주세요": "Choose a password different from the current one",
    # 로그인·권한
    "로그인이 필요합니다": "Please log in",
    "로그인이 만료되었습니다. 다시 로그인해 주세요": "Your session has expired. Please log in again",
    "사용할 수 없는 계정입니다": "This account is disabled",
    "새 비밀번호를 정해야 합니다": "You need to set a new password",
    "컨설팅사 관리자만 쓸 수 있습니다": "Only consultancy admins can use this",
    "컨설팅사 계정만 볼 수 있습니다": "Only consultancy accounts can view this",
    "이 농장에 대한 권한이 없습니다": "You do not have access to this farm",
    "휴대폰 번호 또는 비밀번호가 맞지 않습니다": "Phone number or password is incorrect",
    "이메일 또는 비밀번호가 맞지 않습니다": "Email or password is incorrect",
    "이메일 형식이 맞지 않습니다": "The email address is not valid",
    "이메일 형식을 확인해 주세요 (예: name@example.com)": "Check the email address (e.g. name@example.com)",
    "이미 다른 계정이 쓰는 이메일입니다": "Another account already uses this email",
    "이미 이 이메일로 만든 계정이 있습니다": "An account with this email already exists",
    "로그인에 쓸 이메일을 넣어 주세요": "Enter the email to sign in with",
    "로그인에 쓸 이메일을 먼저 등록해 주세요": "Register the email you will sign in with first",
    "이메일 아이디는 넣지 마세요": "Do not include your email name",
    "아이디 또는 비밀번호가 맞지 않습니다": "ID or password is incorrect",
    "아이디를 확인해 주세요 (영문 소문자·숫자 3자 이상, 또는 이메일)": "Check the ID (3+ lowercase letters/numbers, or an email)",
    "이미 이 아이디로 만든 계정이 있습니다": "An account with this ID already exists",
    "이미 다른 계정이 쓰는 아이디입니다": "Another account already uses this ID",
    "로그인에 쓸 아이디를 넣어 주세요": "Enter the ID to sign in with",
    "로그인에 쓸 아이디를 먼저 정해 주세요": "Set the ID you will sign in with first",
    "로그인 아이디는 넣지 마세요": "Do not include your sign-in ID",
    "임시 비밀번호 기한이 지났습니다. 반석 관리자에게 다시 받아 주세요":
        "The temporary password has expired. Ask a Bansuk admin for a new one",
    "지금 비밀번호가 맞지 않습니다": "Current password is incorrect",
    # 관리
    "농장 계정은 농장을 하나 이상 골라야 합니다": "Select at least one farm for a farm account",
    "없는 농장이 들어 있습니다": "One of the selected farms does not exist",
    "휴대폰 번호를 확인해 주세요 (010으로 시작하는 10~11자리)": "Check the phone number (10–11 digits starting with 010)",
    "휴대폰 번호를 확인해 주세요": "Check the phone number",
    "이미 이 번호로 만든 계정이 있습니다": "An account with this phone number already exists",
    "계정이 없습니다": "Account not found",
    "관리자가 한 명은 남아 있어야 합니다": "At least one admin must remain",
    "자기 계정은 끌 수 없습니다": "You cannot disable your own account",
    "계사 이름이 겹칩니다": "House names must be unique",
    "이 농장의 계사가 아닙니다": "That house does not belong to this farm",
    "산란 규격을 확인해 주세요": "Check the egg grades",
    "같은 이름의 농장이 있습니다": "A farm with this name already exists",
    "농장이 없습니다": "Farm not found",
    # 생산·보고서·분석
    "농장을 찾을 수 없습니다": "Farm not found",
    "플랫폼 관리자는 컨설팅사 관리 화면만 쓸 수 있습니다": "Platform admins can only use the consultancy screen",
    "플랫폼 관리자만 쓸 수 있습니다": "Only platform admins can use this", "컨설팅사가 없습니다": "Consultancy not found",
    "같은 이름의 컨설팅사가 있습니다": "A consultancy with this name already exists", "관리자 계정이 없습니다": "Admin account not found",
    "찾을 수 없습니다": "Not found",
    "맞출 일보 기록이 부족합니다 (최근 2주 이상 기록이 있어야 합니다)": "Not enough uploaded records to match (needs at least 2 weeks)",
    "계사를 찾을 수 없습니다": "House not found",
    "미래 날짜는 입력할 수 없습니다": "You cannot enter a future date",
    "기간은 800일 이내로 조회해 주세요": "Choose a period of 800 days or less",
    "계군을 찾을 수 없습니다": "Flock not found",
    "정식 보고서는 반석에서 발행합니다": "Official reports are issued by Bansuk",
    "발행된 보고서를 찾을 수 없습니다": "Issued report not found",
    "분석기는 반석 계정에서 사용할 수 있습니다": "The analyzer is available to Bansuk accounts",
    "대시보드를 찾을 수 없습니다": "Dashboard not found",
    "공유 해제는 만든 사람만 할 수 있습니다": "Only the creator can stop sharing",
    "만든 사람만 지울 수 있습니다": "Only the creator can delete this",
    "지원하지 않는 지표·축·묶음입니다": "Unsupported metric, axis or grouping",
    "사료 회사·단계, 입추 계절, 부화장·품종, 점등 조건은 계군마다 다를 수 있으며 이 비교에서 보정하지 않았습니다.":
        "Feed supplier and phase, placement season, hatchery and breed, and lighting may differ between flocks and are not adjusted for in this comparison.",
    # 부검
    "부검 건을 찾을 수 없습니다": "Necropsy case not found",
    "반석 계정만 할 수 있습니다": "Only Bansuk accounts can do this",
    "날짜와 시간을 확인해 주세요": "Check the date and time",
    "지금은 일정을 바꿀 수 없는 상태입니다": "The schedule cannot be changed at this stage",
    "담당 수의사를 확인해 주세요": "Check the assigned veterinarian",
    "반석은 '일정 확정'을 쓰세요": "Bansuk staff should use “Confirm schedule”",
    "제안된 시간 중에서 골라 주세요": "Choose one of the proposed times",
    "반석은 '시간 제안'을 쓰세요": "Bansuk staff should use “Propose times”",
    "원하는 시간이나 메시지를 적어 주세요": "Enter a preferred time or a message",
    "메시지를 적어 주세요": "Enter a message",
    "부검을 마친 건은 취소할 수 없습니다": "A case cannot be cancelled after the necropsy",
    "취소된 건입니다": "This case has been cancelled",
    "결과를 먼저 저장해 주세요": "Save the results first",
    "소견 요약이나 장기별 소견을 적어 주세요": "Add a summary or findings by organ",
    "한 번에 30장까지 올릴 수 있습니다": "Up to 30 photos at a time",
    "사진을 찾을 수 없습니다": "Photo not found",
    "올린 사람만 지울 수 있습니다": "Only the uploader can delete this",
    "사진 링크가 만료되었습니다. 화면을 새로 고쳐 주세요": "The photo link has expired. Please refresh",
    "사진 한 장이 너무 큽니다 (25MB 이하)": "Photo is too large (max 25 MB)",
    "사진 파일을 읽을 수 없습니다": "Cannot read the photo file",
    # 계군 관리
    "그 기간에 이 계사에 다른 계군이 있습니다": "Another flock is in this house during that period",
    "입추일을 확인해 주세요": "Check the placement date",
    "입추일이 다음 계사 이동일보다 늦습니다": "The placement date is after the next house move",
    "종료된 계군입니다": "This flock has been closed",
    "지금 있는 계사와 같습니다": "That is the house it is already in",
    "이동일은 지금 계사에 들어간 날보다 뒤여야 합니다": "The move date must be after it entered the current house",
    "이미 종료된 계군입니다": "This flock is already closed",
    "종료일이 지금 계사에 들어간 날보다 앞섭니다": "The end date is before it entered the current house",
    "되돌릴 것이 없습니다": "Nothing to undo",
    "종료 뒤에 이 계사에 다른 계군이 들어와 되돌릴 수 없습니다": "Cannot undo: another flock entered this house after it closed",
    "이전 계사에 다른 계군이 들어와 되돌릴 수 없습니다": "Cannot undo: another flock is now in the previous house",
    "되돌릴 것이 없습니다. 입추를 취소하려면 계군을 지우세요": "Nothing to undo. Delete the flock to cancel the placement",
    "정식 발행된 보고서가 있는 계군은 지울 수 없습니다": "A flock with officially issued reports cannot be deleted",
    "입추 등록": "Flock placed", "계군 수정": "Flock edited", "계사 이동": "House move", "3D 계사 저장": "3D house saved", "3D 계사 지움": "3D house removed", "센서 값으로 일일기록 채움": "Daily log filled from sensors", "계군 종료": "Flock closed",
    "계군 종료 취소": "Flock reopened", "계사 이동 취소": "House move undone", "계군 삭제": "Flock deleted",
    # 엑셀 업로드
    "엑셀 파일(.xlsx)만 올릴 수 있습니다. 예전 형식(.xls)은 엑셀에서 '다른 이름으로 저장 → .xlsx'로 바꿔 주세요":
        "Only Excel .xlsx files can be uploaded. Save older .xls files as .xlsx in Excel first",
    "파일이 너무 큽니다 (40MB 이하)": "File is too large (max 40 MB)",
    "이 농장 양식으로 파일을 읽지 못했습니다. 다른 농장 파일이거나 양식이 바뀌었을 수 있습니다":
        "Could not read the file with this farm's format. It may be another farm's file, or the layout may have changed",
    "이 농장은 아직 엑셀 양식이 등록되지 않았습니다. 반석에 엑셀 파일을 보내 주시면 등록해 드립니다":
        "No Excel format is set up for this farm yet. Send your Excel file to Bansuk and it will be set up",
    "파일에서 읽을 수 있는 기록이 없습니다": "No readable records were found in the file",
    "이미 처리한 업로드입니다": "This upload has already been handled",
    "반영한 업로드만 되돌릴 수 있습니다": "Only applied uploads can be undone",
    "업로드 기록을 찾을 수 없습니다": "Upload not found",
    "등록되지 않은 엑셀 양식입니다": "Unknown Excel format",
    "엑셀 업로드 반영": "Excel upload applied", "엑셀 업로드 되돌림": "Excel upload undone",
    "사양관리현황 (월별 시트, 항목×동 행, 1~31일 열)": "Production sheet (monthly tabs, item × house rows, day 1–31 columns)",
    # 백신
    "접종 기록이 있는 계군은 지울 수 없습니다": "A flock with vaccination records cannot be deleted",
    "변경일은 지금 프로그램을 적용한 날보다 뒤여야 합니다": "The change date must be after the current program started",
    "백신을 찾을 수 없습니다": "Vaccine not found",
    "없는 백신이 들어 있습니다": "One of the vaccines does not exist",
    "프로그램을 찾을 수 없습니다": "Program not found",
    "계군에 적용된 프로그램이라 일정을 바꾸려면 새 버전으로 저장해야 합니다": "This program is applied to flocks; save schedule changes as a new version",
    "입추일보다 앞선 날짜입니다": "The date is before placement",
    "접종일을 확인해 주세요": "Check the vaccination date",
    "프로그램 항목을 찾을 수 없습니다": "Program item not found",
    "이 항목은 이미 접종 기록이 있습니다": "This item already has a vaccination record",
    "접종 기록을 찾을 수 없습니다": "Vaccination record not found",
    "엔진 규칙 저장": "Engine rule saved", "관리자·수의사 계정만 할 수 있습니다": "Only admin or vet accounts can do this", "엔진 규칙 삭제": "Engine rule deleted", "모르는 규칙 종류입니다": "Unknown rule type",
    "숫자를 확인해 주세요": "Check the numbers", "규칙에 필요한 값이 비어 있습니다": "Required values for this rule are missing",
    "허용 경로나 금지 경로를 골라 주세요": "Choose allowed or forbidden routes", "최소·최대 일령 중 하나는 적어 주세요": "Enter a minimum or maximum age",
    "규칙 종류를 골라 주세요": "Choose a rule type", "규칙 이름을 적어 주세요": "Enter a rule name", "규칙을 찾을 수 없습니다": "Rule not found",
    "기본 제공 규칙만 되돌릴 수 있습니다": "Only built-in rules can be reset", "기본값이 없습니다": "No default available",
    "기본 제공 규칙은 지울 수 없습니다 (끌 수는 있습니다)": "Built-in rules cannot be deleted (you can turn them off)",
    "판매처 저장": "Supplier saved", "상황 신호 저장": "Situation signal saved", "상황 신호 삭제": "Situation signal deleted",
    "농장 백신 특성 저장": "Farm vaccine profile saved", "반영할 제안을 고르세요": "Choose at least one suggestion to apply",
    "새 프로그램 이름을 적어 주세요": "Enter a name for the new program",
    "상황 신호를 찾을 수 없습니다": "Situation signal not found", "농장을 골라 주세요": "Choose a farm",
    "지역을 적어 주세요": "Enter a region", "끝나는 날이 시작일보다 앞입니다": "End date is before the start date",
    "모르는 농장 특성입니다": "Unknown farm characteristic", "판매처를 찾을 수 없습니다": "Supplier not found",
    "같은 판매처가 두 번 들어 있습니다": "The same supplier appears twice", "없는 판매처가 들어 있습니다": "Unknown supplier included",
    "백신 저장": "Vaccine saved", "백신 프로그램 저장": "Program saved", "백신 프로그램 새 버전": "New program version",
    "계군 프로그램 적용": "Program applied to flock", "접종 기록": "Vaccination recorded", "접종 기록 삭제": "Vaccination deleted",
    "검사 결과 입력": "Lab result entered", "검사 결과 수정": "Lab result edited", "검사 결과 발행": "Lab result issued",
    "검사 결과 발행 취소": "Lab result withdrawn", "검사 결과 삭제": "Lab result deleted", "성적서 파일 올림": "Lab report file uploaded",
    # 분석기 카탈로그
    "생산 기록": "Production records",
    "산란율": "Lay rate", "총 산란수": "Total eggs", "수수(평균)": "Birds (average)", "폐사수": "Mortality",
    "폐사율(1만 수당 하루)": "Mortality per 10,000 birds per day", "수당 사료 섭취량": "Feed intake per bird",
    "알 1개당 사료": "Feed per egg", "수당 급수량": "Water per bird", "수사비": "Water-to-feed ratio",
    "난중": "Egg weight", "최고 온도": "Max temperature", "최저 온도": "Min temperature", "습도": "Humidity",
    "산란율 50% 이상인 날만 계산 (산란 초기·육성기 제외)":
        "Only days with lay rate of 50% or more (excludes early lay and rearing)",
    "날짜": "Date", "주(날짜)": "Week", "월": "Month", "일령": "Age (days)", "주령": "Age (weeks)",
    "계군별": "By flock", "계사별": "By house", "농장별": "By farm", "프로그램 적용 여부": "Program applied or not",
    "전체 합계": "All combined", "프로그램 적용": "Program applied", "미적용": "Not applied", "전체": "All",
    "개": " eggs", "수": " birds",
}

PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"^혈청 (\d+)행: 모르는 항원 '(.*)'$"), "Serology row {0}: unknown antigen '{1}'"),
    (re.compile(r"^혈청 (\d+)행: 농장과 채혈일은 꼭 적어 주세요$"), "Serology row {0}: farm and sampling date are required"),
    (re.compile(r"^PCR (\d+)행: 농장을 적어 주세요$"), "PCR row {0}: farm is required"),
    (re.compile(r"^(.+) 비율$"), "{0} share"),
    (re.compile(r"^산란율이 ([\d.]+)%로 100%를 넘습니다\. 집란 시간이나 입력값을 확인해 주세요\.$"),
     "Lay rate is {0}%, over 100%. Check the egg collection time or the numbers entered."),
    (re.compile(r"^폐사 (\d+)수\. 평소 하루 약 (\d+)수의 (\d+)배입니다\.$"),
     "{0} birds died, about {2}× the usual {1} per day."),
    (re.compile(r"^폐사 (\d+)수\. 평소보다 많습니다\.$"), "{0} birds died, more than usual."),
    (re.compile(r"^산란율이 최근 평균\(([\d.]+)%\)보다 ([\d.]+)%p 낮습니다\.$"),
     "Lay rate is {1} points below the recent average ({0}%)."),
    (re.compile(r"^사료 섭취량이 최근 평균보다 (\d+)% 적습니다\.$"), "Feed intake is {0}% below the recent average."),
    (re.compile(r"^급수량이 최근 평균보다 (\d+)% 적습니다\.$"), "Water intake is {0}% below the recent average."),
    (re.compile(r"^비밀번호를 여러 번 틀려 잠시 잠겼습니다\. (\d+)분 뒤에 다시 해 주세요$"),
     "Locked after too many wrong passwords. Try again in {0} min"),
    (re.compile(r"^비밀번호를 (\d+)번 틀려 (\d+)분 동안 잠겼습니다$"),
     "Wrong password {0} times. Locked for {1} min"),
    (re.compile(r"^비교할 과거 계군이 (\d+)개뿐이라 순위는 참고용입니다\.$"),
     "Only {0} past flocks to compare with, so the ranking is indicative only."),
    (re.compile(r"^비교 구간 중 (\d+)%의 날에 기록이 없습니다\.$"), "{0}% of days in the comparison period have no records."),
    (re.compile(r"^산란율이 (\d+)%를 넘은 (\d+)일은 집란 시점 문제로 보고 곡선에서 뺐습니다\.$"),
     "{1} days with lay rate over {0}% were treated as egg collection timing issues and left out of the curve."),
    # ---- 운영 화면(브리핑·계군·성적 비교·계사 신호·비교 기준·가져오기) ----
    (re.compile('^사료 약 ([-+±]?[\\d,]+(?:\\.\\d+)?)일분 남음$'), 'About {0} days of feed left'),
    (re.compile('^추정 재고 ([-+±]?[\\d,]+(?:\\.\\d+)?)kg, 하루 ([-+±]?[\\d,]+(?:\\.\\d+)?)kg 소비\\. 주문을 확인하세요$'), 'Estimated stock {0} kg, using {1} kg a day. Check your feed order'),
    (re.compile('^마지막 기록 (.+)$'), 'Last record {0}'),
    (re.compile('^산란율 ([-+±]?[\\d,]+(?:\\.\\d+)?)% \\(100% 초과\\)$'), 'Lay rate {0}% (over 100%)'),
    (re.compile('^산란율이 기준 범위보다 낮음 \\(([-+±]?[\\d,]+(?:\\.\\d+)?)%\\)$'), 'Lay rate below the reference range ({0}%)'),
    (re.compile('^(\\d+)주령 (.+): 아래쪽 ([-+±]?[\\d,]+(?:\\.\\d+)?)%, 가운데 ([-+±]?[\\d,]+(?:\\.\\d+)?)% \\((.+)\\)$'), 'Week {0}, {1}: lower {2}%, middle {3}% ({4})'),
    (re.compile('^파란·오란 ([-+±]?[\\d,]+(?:\\.\\d+)?)%$'), 'Broken and dirty eggs {0}%'),
    (re.compile('^지난 7일 평균 ([-+±]?[\\d,]+(?:\\.\\d+)?)%\\. 난각 품질\\(칼슘·주령\\)과 집란 장비를 확인하세요$'), '7-day average {0}%. Check shell quality (calcium, age) and the egg collection equipment'),
    (re.compile('^계사 최고 ([-+±]?[\\d,]+(?:\\.\\d+)?)℃$'), 'House high {0}℃'),
    (re.compile('^계사 최저 ([-+±]?[\\d,]+(?:\\.\\d+)?)℃$'), 'House low {0}℃'),
    (re.compile('^약 ([-+±]?[\\d,]+(?:\\.\\d+)?)일 뒤 손익분기$'), 'Break-even in about {0} days'),
    (re.compile('^손익분기 산란율 ([-+±]?[\\d,]+(?:\\.\\d+)?)%, 지금 추세 주당 ([-+±]?[\\d,]+(?:\\.\\d+)?)%p\\. 출하 시점을 검토하세요$'), 'Break-even lay rate {0}%, current trend {1} pts a week. Review when to ship the flock'),
    (re.compile('^(\\d\\d/\\d\\d)까지 이 동의 계란은 출고하지 마세요$'), 'Do not ship eggs from this house until {0}'),
    (re.compile('^마지막 (\\d\\d/\\d\\d)$'), 'Last {0}'),
    (re.compile('^(\\d+)/(\\d+)동 입력$'), '{0}/{1} houses entered'),
    (re.compile('^수익·손익분기는 단가를 넣어야 계산합니다: (.+?)( 외)?$'), 'Profit and break-even need prices: {0}{1}'),
    (re.compile('^(.+) (투약 중|휴약 중)$'), '{0}: {1}'),
    (re.compile('^산란율 ([-+±]?[\\d,]+(?:\\.\\d+)?)% \\(기준 가운데 ([-+±]?[\\d,]+(?:\\.\\d+)?)%, 아래쪽 ([-+±]?[\\d,]+(?:\\.\\d+)?)%\\)$'), 'Lay rate {0}% (reference middle {1}%, lower {2}%)'),
    (re.compile('^누적 산란 ([-+±]?[\\d,]+(?:\\.\\d+)?)개 \\(기준 ([-+±]?[\\d,]+(?:\\.\\d+)?)개\\)$'), 'Cumulative eggs per hen {0} (reference {1})'),
    (re.compile('^누적 폐사 ([-+±]?[\\d,]+(?:\\.\\d+)?)% \\(기준 ([-+±]?[\\d,]+(?:\\.\\d+)?)%, 위쪽 ([-+±]?[\\d,]+(?:\\.\\d+)?)%\\)$'), 'Cumulative mortality {0}% (reference {1}%, upper {2}%)'),
    (re.compile('^이번 주 폐사율 ([-+±]?[\\d,]+(?:\\.\\d+)?)% \\(기준 위쪽 ([-+±]?[\\d,]+(?:\\.\\d+)?)%\\)$'), 'Mortality this week {0}% (reference upper {1}%)'),
    (re.compile('^휴약 중 ~(\\d\\d/\\d\\d)$'), 'In withdrawal until {0}'),
    (re.compile('^산란율 기준 대비 ([-+±]?[\\d,]+(?:\\.\\d+)?)%p \\(하위 25%\\)$'), 'Lay rate {0} pts vs reference (bottom 25%)'),
    (re.compile('^주간 폐사율 ([-+±]?[\\d,]+(?:\\.\\d+)?)%p 증가 \\(다른 농장보다 큼\\)$'), 'Weekly mortality up {0} pts (more than other farms)'),
    (re.compile('^기준 대비 산란 ([-+±]?[\\d,]+(?:\\.\\d+)?)%p 악화 \\(다른 농장보다 큼\\)$'), 'Lay vs reference worse by {0} pts (more than other farms)'),
    (re.compile('^주간 폐사율 ([-+±]?[\\d,]+(?:\\.\\d+)?)% \\(다른 농장보다 높음\\)$'), 'Weekly mortality {0}% (higher than other farms)'),
    (re.compile('^(\\d+)시간(?: (\\d+)분)?$'), '{0} h {1}'),
    (re.compile('^점등 시간이 (\\d+시간(?: \\d+분)?)에서 (\\d+시간(?: \\d+분)?)으로 줄었습니다$'), 'Light hours fell from {0} to {1}'),
    (re.compile('^(\\d\\d/\\d\\d)부터입니다\\. 일부러 줄인 것이 아니면 점등 타이머를 확인하세요$'), 'Since {0}. If this was not intended, check the light timer'),
    (re.compile('^(.+)\\. 그동안 점등 시간은 그대로였습니다$'), '{0}. Light hours did not change over this time'),
    (re.compile('^(.+)\\. 그 무렵 점등이 (\\d+시간(?: \\d+분)?)에서 (\\d+시간(?: \\d+분)?)으로 줄었습니다$'), '{0}. Around then light hours fell from {1} to {2}'),
    (re.compile('^(.+)\\. 그 무렵 점등이 (\\d+시간(?: \\d+분)?)에서 (\\d+시간(?: \\d+분)?)으로 늘었습니다$'), '{0}. Around then light hours rose from {1} to {2}'),
    (re.compile('^(.+)\\. 오늘은 ([-+±]?[\\d,]+(?:\\.\\d+)?)%p 낮음$'), '{0}. {1} pts lower today'),
    (re.compile('^(\\d\\d/\\d\\d)부터 2~6주 전 성적\\(주령 보정\\)보다 낮게 이어집니다$'), 'Since {0}, below the age-adjusted results of 2–6 weeks earlier'),
    (re.compile('^최근부터 2~6주 전 성적\\(주령 보정\\)보다 낮게 이어집니다$'), 'Recently below the age-adjusted results of 2–6 weeks earlier'),
    (re.compile('^산란율 ([-+±]?[\\d,]+(?:\\.\\d+)?)% · 예상보다 ([-+±]?[\\d,]+(?:\\.\\d+)?)%p 낮음$'), 'Lay rate {0}%, {1} pts below expected'),
    (re.compile('^지난 7일 평균 ([-+±]?[\\d,]+(?:\\.\\d+)?)%, 설정 기준 ([-+±]?[\\d,]+(?:\\.\\d+)?)%p$'), '7-day average {0}%, set limit {1} pts'),
    (re.compile('^예상 ([-+±]?[\\d,]+(?:\\.\\d+)?)%\\. 이 동의 평소 흔들림은 ±([-+±]?[\\d,]+(?:\\.\\d+)?)%p 입니다$'), 'Expected {0}%. This house usually varies by ±{1} pts'),
    (re.compile('^(수당 음수|수당 사료) ([-+±]?[\\d,]+(?:\\.\\d+)?)(mL|ml|g) · 예상보다 ([-+±]?[\\d,]+(?:\\.\\d+)?)% 적음$'), '{0} {1} {2}, {3}% below expected'),
    (re.compile('^지난 7일 평균 ([-+±]?[\\d,]+(?:\\.\\d+)?)(mL|ml|g)$'), '7-day average {0} {1}'),
    (re.compile('^예상 ([-+±]?[\\d,]+(?:\\.\\d+)?)(mL|ml|g), 이 동의 평소 흔들림 ±([-+±]?[\\d,]+(?:\\.\\d+)?)%$'), 'Expected {0} {1}; this house usually varies by ±{2}%'),
    (re.compile('^수수 대비 ([-+±]?[\\d,]+(?:\\.\\d+)?)%$'), '{0}% of birds'),
    (re.compile('^평소라면 하루 ([-+±]?[\\d,]+(?:\\.\\d+)?)수 안팎, 이만큼 나올 확률은 (.+)$'), 'Usually about {0} a day; chance of this many: {1}'),
    (re.compile('^평소라면 하루 ([-+±]?[\\d,]+(?:\\.\\d+)?)수 안팎$'), 'Usually about {0} a day'),
    (re.compile('^약 ([-+±]?[\\d,]+(?:\\.\\d+)?)분의 1$'), 'about 1 in {0}'),
    (re.compile('^폐사 ([-+±]?[\\d,]+(?:\\.\\d+)?)수$'), '{0} deaths'),
    (re.compile('^([-+±]?[\\d,]+(?:\\.\\d+)?)수 \\(평소 ([-+±]?[\\d,]+(?:\\.\\d+)?)\\)$'), '{0} birds (usual {1})'),
    (re.compile('^([-+±]?[\\d,]+(?:\\.\\d+)?)수$'), '{0} birds'),
    (re.compile('^산란율이 (.+)보다 ([-+±]?[\\d,]+(?:\\.\\d+)?)%p 낮음$'), 'Lay rate {1} pts below {0}'),
    (re.compile('^(수당 사료|수당 음수)가 (.+)보다 ([-+±]?[\\d,]+(?:\\.\\d+)?)% 많음$'), '{0} {2}% higher than {1}'),
    (re.compile('^(수당 사료|수당 음수)가 (.+)보다 ([-+±]?[\\d,]+(?:\\.\\d+)?)% 적음$'), '{0} {2}% lower than {1}'),
    (re.compile('^최근 28일 폐사가 (.+)의 ([-+±]?[\\d,]+(?:\\.\\d+)?)배$'), 'Deaths in the last 28 days are {1}× {0}'),
    (re.compile('^(\\d{4}-\\d\\d(?:-\\d\\d)?) 발행$'), 'published {0}'),
    (re.compile('^(\\d{4}-\\d\\d-\\d\\d) 받음$'), 'retrieved {0}'),
    (re.compile('^계군 ([-+±]?[\\d,]+(?:\\.\\d+)?)개$'), '{0} flocks'),
    (re.compile('^끝난 사이클 ([-+±]?[\\d,]+(?:\\.\\d+)?)개로 학습$'), 'trained on {0} finished cycles'),
    (re.compile('^검증 오차 산란율 ±([-+±]?[\\d,]+(?:\\.\\d+)?)%p \\(바탕 곡선 ±([-+±]?[\\d,]+(?:\\.\\d+)?)%p\\)$'), 'validation error, lay rate ±{0} pts (base curve ±{1} pts)'),
    (re.compile('^우리 계군 기록, 주령별 중앙값 \\(범위: 하위~상위 25%, 주령마다 계군 (\\d+)개 이상\\)$'), 'Our flock records, median by week of age (range: bottom to top 25%, at least {0} flocks per week)'),
    (re.compile('^검증 오차 산란율 ([-+±]?[\\d,]+(?:\\.\\d+)?)%p 가 바탕 곡선 ([-+±]?[\\d,]+(?:\\.\\d+)?)%p 보다 작지 않음$'), "Validation error for lay rate ({0} pts) is not smaller than the base curve's ({1} pts)"),
    (re.compile('^이 농장 끝난 사이클 ([-+±]?[\\d,]+(?:\\.\\d+)?)개로 학습했지만 쓰지 않음: (.+)$'), 'Trained on {0} finished cycles of this farm but not used: {1}'),
    (re.compile('^이 농장 끝난 사이클 ([-+±]?[\\d,]+(?:\\.\\d+)?)개로 학습 \\(바탕: 전체 계군 주령별 중앙값 \\+ 이 농장 차이, 사이클이 적으면 바탕 쪽으로 줄여 잡음\\)\\. 검증: 사이클 하나씩 빼고 맞히기, 산란율 평균 오차 ([-+±]?[\\d,]+(?:\\.\\d+)?)%p \\(바탕만 ([-+±]?[\\d,]+(?:\\.\\d+)?)%p\\)$'), "Trained on {0} finished cycles of this farm (base: median of all flocks by week of age plus this farm's difference, pulled toward the base when there are few cycles). Validation: leave one cycle out, mean lay rate error {1} pts (base only {2} pts)"),
    (re.compile('^엑셀 종합 출고 \\((.+)동\\) #(\\d+)$'), 'Excel combined shipments (houses {0}) #{1}'),
    (re.compile('^엑셀 종합 출고 \\((.+)동\\)$'), 'Excel combined shipments (houses {0})'),
    (re.compile('^([^:]+): 입식 암탉 수가 정수가 아님 \\(([\\d.]+)\\)\\. 원본을 확인하세요$'), '{0}: placed hen count is not a whole number ({1}). Check the source file'),
    (re.compile('^([^:]+): 생존 수수가 소수인 날 (\\d+)일 \\(반올림해 저장\\)\\. 원본 입식 수수를 확인하세요$'), '{0}: {1} days with a fractional live bird count (rounded when saved). Check the placed bird count in the source file'),
    (re.compile(r"^(\d\d\.\d\d\.\d\d) 입추 \((.+)\)( ★)?$"), "placed {0} ({1}){2}"),
    (re.compile(r"^(.+) (\d\d\.\d\d\.\d\d) 입추 \((.+)\)( ★)?$"), "{0} placed {1} ({2}){3}"),
]


def _load_front_en() -> dict[str, str]:
    """화면 사전(frontend/lib/en.ts)도 함께 쓴다 — 화면과 서버가 같은 문구를 같은 영어로 보여 주도록.
    서버 사전(EXACT)이 먼저다. 파일이 없으면(백엔드만 배포) 서버 사전만 쓴다."""
    from pathlib import Path

    path = Path(__file__).resolve().parents[2] / "frontend" / "lib" / "en.ts"
    try:
        src = path.read_text(encoding="utf-8")
    except OSError:
        return {}
    pair = re.compile(r'"((?:[^"\\]|\\.)*)"\s*:\s*"((?:[^"\\]|\\.)*)"')
    out: dict[str, str] = {}
    for k, v in pair.findall(src):
        try:
            out[json.loads(f'"{k}"')] = json.loads(f'"{v}"')
        except ValueError:
            continue
    return out


FRONT_EN = _load_front_en()

# 여러 조각을 이어 붙인 문구(" · " 또는 ", ")는 조각마다 번역한다
_SPLITS = (" · ", ", ")


def _exact(text: str) -> str | None:
    if text in EXACT:
        return EXACT[text]
    v = FRONT_EN.get(text)
    return v if v is not None and "{" not in v else None


# 아침 조언의 기본 문구 (고친 문구는 번역하지 않는다)
from .advice_en import PATTERNS as _ADVICE_PATTERNS, texts as _advice_texts  # noqa: E402

EXACT.update({k: v for k, v in _advice_texts().items() if k not in EXACT})
PATTERNS[:0] = _ADVICE_PATTERNS


def translate(text: str, free: bool = False) -> str:
    """free=True: 사람이 적은 글일 수 있는 값. 사전 낱말 바꾸기는 하지 않고, 시스템이 만든 문장 틀(PATTERNS)만 번역한다."""
    if not text or not any("가" <= ch <= "힣" for ch in text):
        return text
    if not free:
        e = _exact(text)
        if e is not None:
            return e
    for pat, tmpl in PATTERNS:
        if free and pat.pattern.startswith("^(.+)"):
            continue
        m = pat.match(text)
        if m:
            return tmpl.format(*[translate(g) if g else "" for g in m.groups()])
    for sep in _SPLITS:
        if sep in text:
            parts = text.split(sep)
            done = [translate(x, free) for x in parts]
            if done != parts:
                return sep.join(done)
    return text


# 사람이 직접 적은 글은 번역하지 않는다 ("확인"이라고 적은 메시지가 "OK"로 바뀌지 않게)
FREE_TEXT_KEYS = {
    "name", "text", "note", "message", "reason", "summary", "advice", "internal_note", "report_note",
    "final_diagnosis", "caption", "reviewer_note", "region", "farm", "house", "by", "author", "actor", "target",
    "suspected", "program", "breed", "hatchery", "issued_by", "owner",
    "sample", "method", "opinion", "group_label", "report_no", "requester",
}


def _free(v: Any) -> Any:
    if isinstance(v, str):
        return translate(v, free=True)
    if isinstance(v, list):
        return [_free(x) for x in v]
    return v


def translate_obj(obj: Any) -> Any:
    if isinstance(obj, str):
        return translate(obj)
    if isinstance(obj, list):
        return [translate_obj(v) for v in obj]
    if isinstance(obj, dict):
        return {k: (_free(v) if k in FREE_TEXT_KEYS else translate_obj(v)) for k, v in obj.items()}
    return obj


class I18nJSONResponse(JSONResponse):
    """기본 응답 클래스. 영어 요청이면 문자열 값을 번역한다."""

    def render(self, content: Any) -> bytes:
        if current_lang() == "en":
            content = translate_obj(content)
        return json.dumps(content, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


async def lang_middleware(request: Request, call_next):
    token = _lang.set(pick_lang(request.headers.get("accept-language")))
    try:
        return await call_next(request)
    finally:
        _lang.reset(token)


async def http_exception_handler(request: Request, exc: HTTPException):
    lang = pick_lang(request.headers.get("accept-language"))
    detail = exc.detail
    if lang == "en":  # 오류 내용은 모두 시스템 문구이므로 키와 상관없이 번역
        detail = translate(detail) if isinstance(detail, str) else (
            {k: translate(v) if isinstance(v, str) else v for k, v in detail.items()} if isinstance(detail, dict) else detail
        )
    return JSONResponse({"detail": detail}, status_code=exc.status_code, headers=getattr(exc, "headers", None))
