/* 사용법(도움말) 내용: 화면별 설명·순서·요령·자주 묻는 질문, 용어집.
   한국어·영어를 같이 적는다 (번역 사전 en.ts를 거치지 않는다). 대시보드 화면은 따로 설명하지 않는다.
   roles: farm = 농장주 계정, staff = 수의사·연구원·관리자 계정. 비우면 둘 다. */

export type L = { ko: string; en: string };
export type Role = "farm" | "staff";
export type HelpSection = { title: L; body?: L; steps?: L[]; roles?: Role[] };
export type HelpTopic = {
  id: string;
  group: L;
  title: L;
  roles?: Role[];
  /** 이 화면에서 도움말을 열면 이 주제를 먼저 보여 준다 */
  match?: (path: string, q: URLSearchParams) => boolean;
  summary: L;
  sections: HelpSection[];
  tips?: L[];
  faq?: { q: L; a: L }[];
  terms?: string[];
  related?: string[];
};

const l = (ko: string, en: string): L => ({ ko, en });

const G = {
  start: l("시작하기", "Getting started"),
  farm: l("농장 기록", "Farm records"),
  health: l("질병·부검", "Health & necropsy"),
  vaccine: l("백신 프로그램", "Vaccine programs"),
  analysis: l("분석·보고서", "Analysis & reports"),
  admin: l("설정", "Settings"),
};

const path = (p: string) => (x: string) => x === p || x === p + "/" || x.startsWith(p + "/");
const vtab = (tab: string) => (x: string, q: URLSearchParams) => path("/vaccines")(x) && (q.get("tab") || "due") === tab;

export const HELP: HelpTopic[] = [
  {
    id: "start",
    group: G.start,
    title: l("처음 쓰는 분께", "First steps"),
    summary: l(
      "로그인하고 메뉴를 찾아가는 방법, 알림과 화면 설정을 설명합니다. PC 화면은 왼쪽 메뉴의 '사용법', 휴대폰은 오른쪽 아래 ? 버튼을 누르면 지금 화면의 사용법이 열립니다.",
      "How to sign in, find your way around, and use notifications and display settings. Press Help in the left menu (PC) or the ? button at the bottom right (phone) to open help for the current screen.",
    ),
    sections: [
      {
        title: l("로그인", "Signing in"),
        steps: [
          l("아이디와 비밀번호를 넣습니다. 아이디를 아직 정하지 않은 예전 계정은 휴대폰 번호로 로그인한 뒤 아이디를 정합니다.", "Enter your ID and password. Older accounts without an ID sign in with their phone number once and then set an ID."),
          l("처음 로그인할 때는 관리자에게 받은 임시 비밀번호(6자리)를 넣고, 새 비밀번호를 정합니다.", "On first sign-in, enter the 6-digit temporary password from your administrator and set a new one."),
          l("한 번 로그인하면 그 기기에서는 다시 묻지 않습니다. 비밀번호를 잊었거나 계정이 잠기면 관리자에게 초기화·잠금 풀기를 부탁하세요.", "Once signed in, the device remembers you. If you forget the password or the account is locked, ask an administrator to reset or unlock it."),
        ],
      },
      {
        title: l("메뉴와 찾기", "Menus and search"),
        steps: [
          l("PC 화면은 왼쪽 메뉴에서 화면을 고릅니다. 계정 종류에 따라 보이는 메뉴가 다릅니다.", "On a PC, choose screens from the left menu. The menu depends on your account type."),
          l("'찾기'(⌘K 또는 Ctrl+K)를 누르면 농장 이름이나 메뉴 이름으로 바로 이동할 수 있습니다.", "Press Find (⌘K or Ctrl+K) to jump straight to a farm or a menu by name."),
          l("? 키를 누르면 지금 화면의 사용법이 열립니다 (글을 입력하는 중이 아닐 때).", "Press the ? key to open help for the current screen (when you are not typing)."),
        ],
      },
      {
        title: l("알림", "Notifications"),
        body: l(
          "종 모양 아이콘에 새 소식이 쌓입니다. 부검 일정 제안·확정, 부검 결과, 검사 결과 발행, 접종 일정 같은 소식을 누르면 해당 화면으로 갑니다.",
          "New items collect under the bell icon: proposed or confirmed necropsy times, necropsy results, published lab results, vaccinations due. Click one to go to that screen.",
        ),
      },
      {
        title: l("화면 설정", "Display settings"),
        steps: [
          l("한국어/English 버튼으로 화면 언어를 바꿉니다.", "Switch the display language with the 한국어/English button."),
          l("PC 화면 왼쪽 아래 '테마'에서 밝기(밝게·어둡게·자동)와 색 테마(숲·바다·황토·먹색·고대비)를 고를 수 있습니다.", "On the PC layout, use Theme at the bottom left to pick brightness (light, dark, auto) and a color theme."),
          l("농장주 계정은 휴대폰 화면이 기본이고, PC에서는 'PC 화면으로 보기'로 넓게 볼 수 있습니다.", "Farm accounts default to the phone layout; on a PC choose PC view for a wider layout."),
        ],
      },
    ],
    related: ["daily-input", "cases"],
  },

  {
    id: "daily-input",
    group: G.farm,
    title: l("일일 기록 입력", "Daily records"),
    roles: ["farm", "staff"],
    match: (x, q) => (x === "/" || x === "") && q.get("mode") === "input",
    summary: l(
      "계사(동)마다 하루 기록을 넣는 화면입니다. 폐사, 산란, 사료, 급수 같은 숫자를 넣으면 산란율과 수당 사료가 자동으로 계산됩니다.",
      "Enter each house's daily figures here. Mortality, eggs, feed and water are entered as numbers; lay rate and feed per bird are calculated for you.",
    ),
    sections: [
      {
        title: l("하루 기록 넣기", "Entering a day"),
        steps: [
          l("날짜를 확인하고 동을 고릅니다. 동 목록에서 입력이 끝난 동은 표시가 바뀝니다.", "Check the date and choose a house. Finished houses are marked in the list."),
          l("필수 칸(폐사, 산란 등)을 채웁니다. 칸 아래 '어제 값'을 참고하세요.", "Fill in the required fields (mortality, eggs and so on). Yesterday's value is shown under each field."),
          l("선택 항목(온습도, 급수 등)은 비워 두어도 됩니다.", "Optional fields (temperature, humidity, water…) can be left blank."),
          l("특이사항이 있으면 메모를 남기고 저장합니다.", "Add a note for anything unusual, then save."),
        ],
      },
      {
        title: l("저장할 때 확인", "Checks when saving"),
        steps: [
          l("필수 칸이 비어 있으면 어느 칸인지 알려 줍니다. '채우러 가기'나 '비운 채로 저장'을 고르세요.", "If required fields are empty you are told which ones. Choose Fill in or Save anyway."),
          l("산란율이 100%를 넘으면 판 수·알 수를 다시 확인하라는 경고가 나옵니다.", "If lay rate goes over 100% you are asked to check the trays or egg count."),
          l("인터넷이 끊겨도 입력은 기기에 저장되었다가 연결되면 보내집니다.", "If the connection drops, entries are kept on the device and sent when you are back online."),
        ],
      },
    ],
    tips: [
      l("엑셀로 기록을 관리하는 농장은 '엑셀 올리기'로 한꺼번에 넣을 수 있습니다.", "Farms that keep records in Excel can load them all at once with Excel upload."),
      l("계사·입력 항목·산란 단위는 농장마다 다르게 정해져 있습니다. 바꿔야 하면 관리자에게 요청하세요.", "Houses, fields and egg units are set per farm. Ask an administrator to change them."),
    ],
    terms: ["house", "flock", "age", "lay_rate"],
    related: ["upload", "flocks"],
  },

  {
    id: "upload",
    group: G.farm,
    title: l("엑셀 올리기", "Excel upload"),
    match: (x) => path("/upload")(x),
    summary: l(
      "평소 쓰는 농장 엑셀 파일을 그대로 올려 생산 기록을 한꺼번에 넣습니다. 반영하기 전에 어떤 날이 새로 들어가고 어떤 날이 고쳐지는지 미리 보여 줍니다.",
      "Upload the farm's usual Excel file to load production records in bulk. Before anything is saved you see which days will be added and which will change.",
    ),
    sections: [
      {
        title: l("올리는 순서", "How to upload"),
        steps: [
          l("농장을 고르고(수의사·관리자 계정) '엑셀 파일 고르기'를 누릅니다.", "Choose the farm (vet/admin accounts) and press Choose Excel file."),
          l("파일을 읽으면 '새로 들어갈 날', '엑셀 값으로 고칠 날', '그대로 둘 날'이 나옵니다.", "After reading you see days to add, days to update from Excel, and days left as they are."),
          l("내용을 확인하고 'N일 반영하기'를 누릅니다.", "Check the preview and press Apply N days."),
        ],
      },
      {
        title: l("규칙", "Rules"),
        steps: [
          l("앱에서 직접 입력한 날은 기본으로 그대로 둡니다. 덮어쓰려면 '직접 입력한 날도 덮어쓰기'를 켜세요.", "Days entered in the app are kept by default. Turn on Overwrite app-entered days to replace them."),
          l("엑셀 칸이 비어 있으면 기존 값을 지우지 않습니다.", "Empty Excel cells never erase existing values."),
          l("농장에 없는 계사 이름은 건너뜁니다. 계사와 계군은 엑셀로 만들지 않습니다.", "House names the farm doesn't have are skipped. Houses and flocks are never created from Excel."),
        ],
      },
      {
        title: l("되돌리기", "Undoing an upload"),
        body: l(
          "업로드 기록에서 '되돌리기'를 누르면 그 파일로 들어온 기록을 되돌립니다. 반영 뒤에 직접 고친 날은 되돌리지 않습니다. 원본 파일은 보관되어 '원본 받기'로 다시 받을 수 있습니다.",
          "Press Undo in the upload history to remove what that file added. Days you edited by hand afterwards are kept. The original file is stored and can be downloaded again.",
        ),
      },
    ],
    faq: [
      {
        q: l("'아직 이 농장의 엑셀 양식이 등록되지 않았습니다'라고 나옵니다.", "It says no Excel format is registered for this farm."),
        a: l("농장마다 엑셀 모양이 달라 양식을 먼저 등록해야 합니다. 관리자에게 파일 예시를 보내 주세요.", "Each farm's spreadsheet is different, so a format must be registered first. Send an example file to an administrator."),
      },
    ],
    terms: ["house", "flock"],
    related: ["daily-input", "flocks"],
  },

  {
    id: "flocks",
    group: G.farm,
    title: l("계군 관리", "Flocks"),
    match: (x) => path("/flocks")(x),
    summary: l(
      "계사마다 지금 키우는 계군(같은 날 들어온 닭 무리)을 등록하고, 이동·종료를 기록합니다. 일령, 백신 일정, 성적 비교가 모두 계군을 기준으로 돌아갑니다.",
      "Register the flock in each house (birds placed on the same day) and record moves and depletion. Ages, vaccination schedules and performance comparisons all depend on flocks.",
    ),
    sections: [
      {
        title: l("입추 등록", "Registering a placement"),
        steps: [
          l("비어 있는 계사에서 '입추 등록'을 누릅니다.", "Press Register placement on an empty house."),
          l("입추일, 입추 수수, 품종을 넣습니다. 부화장·계군 이름은 선택입니다.", "Enter placement date, number of birds and breed. Hatchery and flock name are optional."),
          l("그 계사에 계군 없이 들어온 기존 기록이 있으면 자동으로 이 계군에 연결됩니다.", "Existing records for that house without a flock are linked to the new flock automatically."),
        ],
      },
      {
        title: l("계사 이동 (육성동 → 산란동)", "Moving houses (rearing → laying)"),
        steps: [
          l("'계사 이동'에서 옮길 계사와 옮긴 날을 고릅니다.", "In Move house, choose the new house and the move date."),
          l("계군은 그대로 이어지므로 육성기 백신 프로그램과 산란 성적이 한 계군으로 연결됩니다.", "The flock continues, so the rearing vaccine program and laying performance stay linked."),
          l("잘못 옮겼으면 '이동 되돌리기'로 마지막 이동을 취소합니다.", "Use Undo move to cancel the last move."),
        ],
      },
      {
        title: l("출하·종료", "Depletion"),
        body: l(
          "마지막 날과 이유를 적고 종료하면 계사가 비어 다음 입추를 받을 수 있습니다. 잘못 눌렀으면 지난 계군에서 '종료 취소'를 누르세요.",
          "Enter the last day and reason to close the flock; the house becomes free for the next placement. If it was a mistake, press Undo depletion under past flocks.",
        ),
      },
    ],
    tips: [
      l("잘못 만든 계군은 '잘못 등록한 계군 지우기'로 지웁니다. 일일 기록은 지워지지 않고 연결만 끊깁니다.", "Delete a flock created by mistake with Delete flock. Daily records stay; only the link is removed."),
      l("계군 카드의 '백신 접종'을 누르면 그 계군의 접종 일정 화면으로 갑니다.", "Press Vaccination on a flock card to open its vaccination schedule."),
    ],
    terms: ["flock", "placement", "rearing_laying", "age"],
    related: ["vaccination", "report"],
  },

  {
    id: "cases",
    group: G.health,
    title: l("폐사·부검", "Mortality & necropsy"),
    match: (x) => path("/cases")(x),
    summary: l(
      "폐사가 늘면 농장이 신고하고, 수의사가 부검 일정을 잡아 결과와 진단을 농장에 알리는 흐름입니다.",
      "When mortality rises the farm reports it, a vet schedules a necropsy, and the results and diagnosis go back to the farm.",
    ),
    sections: [
      {
        title: l("폐사 신고 (농장)", "Reporting mortality (farm)"),
        roles: ["farm"],
        steps: [
          l("'폐사 신고하기'를 누르고 동, 죽은 닭 수, 언제부터인지를 고릅니다.", "Press Report mortality and choose the house, number of dead birds and since when."),
          l("보이는 증상을 모두 고르고, 하실 말씀과 사진을 더합니다 (선택).", "Select all symptoms you see, and add comments and photos (optional)."),
          l("신고하면 수의사가 확인하고 부검 시간을 제안합니다. 알림이 오면 가능한 시간을 눌러 고르세요.", "A vet reviews the report and proposes necropsy times. When notified, tap the time that suits you."),
        ],
      },
      {
        title: l("일정 잡기 (수의사)", "Scheduling (vet)"),
        roles: ["staff"],
        steps: [
          l("'확인해 주세요'의 새 신고를 열어 이 계사의 최근 폐사·산란 그래프를 봅니다.", "Open a new report under Needs attention and look at the house's recent mortality and lay chart."),
          l("가능한 시간을 1~3개 보내면 농장이 하나를 고릅니다. 전화로 정했으면 '첫 시간으로 바로 확정'을 씁니다.", "Send 1–3 possible times for the farm to choose from, or confirm the first time right away if agreed by phone."),
          l("전화로 받은 신고는 '전화로 받은 신고 대신 등록'으로 넣습니다.", "Register phone reports with Register on the farm's behalf."),
        ],
      },
      {
        title: l("부검 결과와 진단 (수의사)", "Results and diagnosis (vet)"),
        roles: ["staff"],
        steps: [
          l("부검 수수, 장기별 소견(장기를 누르고 소견 고르기), 의심 질병, 의뢰한 검사를 적습니다.", "Record birds examined, findings by organ (click an organ, pick findings), suspected diseases and tests requested."),
          l("'소견 요약'과 '권고'는 농장에 보이고, '내부 메모'는 보이지 않습니다.", "Summary and Recommendations are visible to the farm; Internal note is not."),
          l("결과를 저장하면 농장에 알림이 갑니다. 검사 결과까지 보고 '최종 진단'을 정합니다.", "Saving the result notifies the farm. Set the Final diagnosis once lab results are in."),
        ],
      },
    ],
    tips: [
      l("고병원성 조류인플루엔자가 의심되면 즉시 가축방역기관(1588-9060)에 신고해야 합니다.", "If highly pathogenic avian influenza is suspected, report to the animal disease authority (1588-9060) immediately."),
      l("최종 진단은 유행 질병 통계와 부검 사진 학습에 쓰입니다.", "Final diagnoses feed the outbreak statistics and photo training."),
    ],
    terms: ["final_dx", "case_stage"],
    related: ["lab", "photos", "epidemic"],
  },

  {
    id: "sero",
    group: G.analysis,
    title: l("혈청 패턴", "Serology patterns"),
    roles: ["staff"],
    match: (x) => path("/sero")(x),
    summary: l(
      "농장과 상관없이 항원마다 항체가가 일령에 따라 어떻게 움직이는지, 얼마나 고르게 모여 있는지 봅니다. 점이나 목록을 누르면 그 성적서가 열립니다.",
      "Across all farms, see how each antigen's titres move with age and how evenly they cluster. Click a dot or a list row to open that report.",
    ),
    sections: [
      {
        title: l("화면 읽는 법", "Reading the screen"),
        steps: [
          l("위에서 항원을 고릅니다. 숫자는 그 항원의 검사 건수입니다.", "Pick an antigen at the top; the number is how many tests it has."),
          l("'모든 농장'을 눌러 농장을 고르면 그 농장만 진하게 보이고 같은 계군은 선으로 이어집니다. 띠와 중앙값은 모든 농장 기준이라 높고 낮음을 바로 견줄 수 있습니다.", "Use All farms to pick one farm: its tests stand out and tests of the same flock are joined. The band and median still cover all farms, so you can compare."),
          l("'일령별 평균 역가군': 점 하나가 검사 하나입니다. 선은 4주 구간의 중앙값, 띠는 가운데 50%로 보통 이 범위에 듭니다.", "Mean titre group by age: one dot per test. The line is the 4-week median and the band the middle 50%."),
          l("'분포가 어떻게 바뀌나': 4주 구간마다 역가군별 닭 비율입니다. 진할수록 그 군에 닭이 많습니다.", "How the distribution changes: share of birds per titre group in each 4-week band; darker means more birds."),
          l("'분포 등급': 구간마다 좋음·보통·나쁨 비율입니다. 나쁨이 많은 일령대는 접종이 고르지 않은 시기입니다.", "Distribution grade: Good/Fair/Poor share per age band. Age bands with many Poor tests are where vaccination is uneven."),
          l("'눈여겨볼 검사': 같은 일령대보다 많이 높거나 낮은 것, 두 무리로 갈리거나 넓게 퍼진 것, 앞·뒤 차이가 큰 것을 모았습니다.", "Tests to look at: much higher or lower than the same age band, split or widely spread, or a big front/back gap."),
        ],
      },
    ],
    terms: ["titre_group", "mean_titre", "spread", "sero_grade", "front_back"],
    related: ["lab"],
  },
  {
    id: "lab",
    group: G.health,
    title: l("질병 검사 결과", "Lab results"),
    match: (x) => path("/lab")(x),
    summary: l(
      "검사 성적서(ELISA 항체가, PCR 겔 사진, 실시간 PCR Ct)를 엑셀 그대로 올리거나 웹에서 직접 입력하고, 확인한 뒤 농장에 발행합니다. 농장은 발행된 성적서와 항체가 추이를 봅니다.",
      "Upload lab report spreadsheets (ELISA titres, gel PCR, real-time PCR Ct) as they are, or enter results on the web, then publish them to the farm. Farms see published reports and antibody trends.",
    ),
    sections: [
      {
        title: l("성적서 엑셀 올리기 (수의사·연구원)", "Uploading report spreadsheets (staff)"),
        roles: ["staff"],
        steps: [
          l("'성적서 엑셀 올리기'를 누르고 성적서 파일을 끌어다 놓습니다. 여러 파일을 한꺼번에 올릴 수 있습니다.", "Press Upload report spreadsheets and drop the files. Several files can go at once."),
          l("ELISA 결과서, PCR(겔 사진), 실시간 PCR(Ct)을 알아서 구분하고, 접수번호·농장명·계사명·일령·시료 표·소견과 붙여 넣은 겔 사진·증폭 곡선을 읽습니다.", "ELISA, gel PCR and real-time PCR reports are detected automatically, with report number, farm, house, age, sample table, findings and any pasted gel photos or amplification plots."),
          l("미리보기에서 농장·계사·집계 질병을 확인합니다. 이름이 등록된 농장과 다르면 직접 고릅니다.", "In the preview, check farm, house and the disease for statistics. Pick the farm yourself if the name differs from the registered one."),
          l("같은 접수번호·검사가 이미 있으면 알려 줍니다. 작성 중인 결과는 '바꾸기', 아니면 '건너뛰기'를 고릅니다.", "Existing results with the same report number and test are flagged; replace a draft or skip."),
          l("'N장 넣기'를 누르면 '작성 중'으로 들어갑니다. 올린 원본 엑셀은 보관되어 결과 화면에서 다시 받을 수 있습니다.", "Add N saves them as drafts. The original spreadsheet is kept and can be downloaded from the result."),
        ],
      },
      {
        title: l("웹에서 직접 입력 (수의사·연구원)", "Entering on the web (staff)"),
        roles: ["staff"],
        steps: [
          l("'결과 입력'에서 성적서 종류를 고릅니다: PCR(겔 사진), 실시간 PCR(Ct), ELISA 항체가, 혈청 분포표(HI 등), 세균 검사, 기타.", "In Enter result, choose the report type: gel PCR, real-time PCR (Ct), ELISA titres, serology table (HI etc.), bacteria or other."),
          l("성적서 정보(농장·계사·입추일·일령·채취일·검사방법·검사질병)를 적습니다. 접수번호는 비워 두면 분야별 다음 번호가, 계군번호는 계사와 입추일로 자동으로 붙습니다.", "Fill in report details (farm, house, placement date, age, sampling date, method, target). Leave the report number blank to get the next one for that field; the flock number comes from the house and placement date."),
          l("검사 이미지는 끌어다 놓거나, 장비 화면을 캡처해 ⌘V(Ctrl+V)로 붙여 넣습니다.", "Drop test images, or capture the instrument screen and paste with ⌘V (Ctrl+V)."),
          l("ELISA는 시료마다 O.D.·S/P·Titer를 넣으면 역가 범위표로 G가, 양성 기준으로 판정이 자동으로 정해지고 분포 그래프가 그려집니다.", "For ELISA, entering O.D., S/P and titre per sample sets G from the range table and the result from the cut-off, and draws the distribution."),
          l("실시간 PCR은 Ct값을 넣으면 양성, 비우면 음성입니다. 엑셀에서 표를 복사해 첫 칸에 붙여 넣으면 여러 줄이 한꺼번에 들어갑니다.", "For real-time PCR a Ct value means positive, blank means negative. Paste a table copied from Excel into the first cell to fill several rows."),
          l("'결과로 문구 만들기'로 소견 문구를 만든 뒤 저장하면 '작성 중'으로 남습니다.", "Use Write from results for the findings text, then save as a draft."),
        ],
      },
      {
        title: l("발행", "Publishing"),
        roles: ["staff"],
        body: l(
          "결과 화면에서 성적서를 확인하고 '발행하고 농장에 알리기'를 누르면 농장에 보이고 알림이 갑니다. 연구원도 바로 발행할 수 있습니다. 발행한 결과를 고치면 농장에 '수정됨' 알림이 갑니다. PDF·JPG·인쇄에는 지난 데이터와 비교한 분포와 등급이 들어가지 않습니다.",
          "Check the report and press Publish and notify farm to make it visible and notify the farm. Researchers can publish too. Editing a published result sends an Updated notification. PDF, JPG and print leave out the comparison with past data.",
        ),
      },
      {
        title: l("성적서 보기", "Reading a report"),
        body: l(
          "성적서 화면에는 머리 정보, 겔 사진·증폭 곡선(눌러서 크게), 결과가 나옵니다. ELISA는 평균 역가군·평균 Titer·CV·양성 수와 역가군 분포 그래프, 시료별 값이 함께 나옵니다.",
          "A report shows the header details, gel photos or amplification plots (click to enlarge) and the results. ELISA reports add mean titre group, mean titre, CV, positives, the group distribution and per-sample values.",
        ),
      },
      {
        title: l("계군별 누적 추이", "Test history by flock"),
        body: l(
          "농장과 계군번호를 고르면 같은 검사를 날짜 순으로 이어 봅니다. 왼쪽은 성적서와 같은 모양의 역가군표를 채혈일마다 쌓은 것이고, 오른쪽은 역가군 분포와 평균 흐름입니다. 그 아래 집 그림은 계사 옆모습(왼쪽이 앞, 아래가 1층)입니다. 화살표는 1층 앞에서 맨 위층 뒤까지, 숫자는 두 자리의 역가군 차이입니다. 성적서에는 결과표 바로 다음에 그 채취일까지의 누적이 들어가고, 발행본과 PDF·JPG에도 함께 나갑니다. 이전 검사는 '입력 완료'만 되어도 누적에 들어가고, 입력 중인 것은 빠집니다. 발행할 때 누적에 실린 검사가 고정됩니다. 성적서 목록에는 '누적 n회' 표시가 붙고, '누적 검사만'을 누르면 여러 번 이어서 검사한 것만 볼 수 있습니다.",
          "Choose a farm and flock number to see the same tests in date order. The left side stacks the same titre group table as the report, one block per sampling; the right side shows the distribution and mean over time. The house drawing below it is a side view (left is the front, bottom is tier 1). The arrow runs from tier 1 front to the top tier at the back, and the number is the difference between them. In a report, the history up to its sampling date sits right after the results and goes out with the issued report, PDF and JPG. Earlier tests count once entry is complete; tests still being entered are left out. The history is fixed when the report is issued.",
        ),
      },
    ],
    tips: [
      l("옛 엑셀(.xls)은 글자만 읽고 붙여 넣은 이미지는 못 가져옵니다. .xlsx로 저장해 올리거나 이미지를 따로 올려 주세요.", "Old .xls files are read without pasted images. Save as .xlsx or upload the images separately."),
      l("'집계 질병'을 고르면 최근 유행 질병 화면과 백신 추천에 반영됩니다.", "The disease for statistics feeds the outbreak screen and vaccine recommendations."),
      l("CV(변이계수)가 낮을수록 계군 항체가가 고릅니다 (보통 35% 이하면 고름).", "A lower CV means more uniform flock titres (35% or less is usually good)."),
      l("누적 혈청검사 결과서(채혈일 여러 번, 1층·2층, 분홍=뒤쪽)도 그대로 올리면 채혈일마다 결과가 만들어지고, 같은 채혈일은 다시 들어가지 않습니다. 결과 화면의 '앞·뒤 흐름'에서 앞에서 뒤로 퍼지는지 봅니다.", "Cumulative serology sheets (several samplings, floors, pink = back) can be uploaded as they are: one result per sampling date, already-imported dates are flagged. Use the front/back trend on the result to see spread from front to back."),
    ],
    terms: ["titre_group", "mean_titre", "spread", "sero_grade", "range_plot", "front_back", "maternal", "field_infection"],
    related: ["cases", "epidemic", "vaccines-advice"],
  },

  {
    id: "epidemic",
    group: G.health,
    title: l("최근 유행 질병", "Recent outbreaks"),
    match: (x) => path("/epidemic")(x),
    summary: l(
      "부검 최종 진단과 검사 결과를 모아 최근 어떤 질병이 어디서 늘고 있는지 보여 줍니다. 농장 이름은 보이지 않습니다.",
      "Combines final necropsy diagnoses and lab results to show which diseases are rising and where. Farm names are not shown.",
    ),
    sections: [
      {
        title: l("보는 법", "Reading the screen"),
        steps: [
          l("위에서 기간(최근 N일)과 지역을 고릅니다.", "Choose the period (last N days) and region at the top."),
          l("질병 카드는 발생 건수, 직전 기간 대비 변화, 주별 발생을 보여 줍니다.", "Disease cards show case counts, change against the previous period, and weekly cases."),
          l("지도의 원을 누르면 그 지역만 봅니다. 지도를 한 번 누르면 휠로 확대할 수 있습니다.", "Click a circle on the map to filter to that region. Click the map once to zoom with the wheel."),
        ],
      },
    ],
    tips: [l("여기서 잡힌 유행은 백신 프로그램 추천의 근거(상황 신호)로 자동으로 쓰입니다.", "Outbreaks found here are used automatically as evidence (situation signals) for vaccine program recommendations.")],
    terms: ["final_dx", "signal"],
    related: ["vaccines-signals", "cases"],
  },

  {
    id: "photos",
    group: G.health,
    title: l("부검 사진 태깅", "Necropsy photo tagging"),
    roles: ["staff"],
    match: (x) => path("/photos")(x),
    summary: l(
      "부검 사진에서 장기 영역을 그리고 소견을 달아, 장기·병변 자동 인식 모델을 학습시킬 데이터를 만듭니다.",
      "Outline organs on necropsy photos and add findings to build training data for automatic organ and lesion recognition.",
    ),
    sections: [
      {
        title: l("태깅 순서", "Tagging"),
        steps: [
          l("'첫 사진부터 태깅 시작'을 누르거나 목록에서 사진을 고릅니다.", "Press Start tagging or pick a photo from the list."),
          l("'윤곽 그리기'로 장기 둘레를 한 번에 그리거나 점을 찍고 첫 점을 다시 눌러 닫습니다.", "Use Draw outline to trace an organ in one stroke, or click points and click the first point to close."),
          l("어떤 장기인지 고르고 그 장기의 소견을 고릅니다.", "Choose which organ it is and its findings."),
          l("사진의 질병(수의사 판단)을 고르고 '완료하고 다음 사진'을 누릅니다.", "Set the photo's disease (vet's judgement) and press Done and next."),
        ],
      },
      {
        title: l("설명 고치기", "Editing the text"),
        body: l(
          "사진 오른쪽 '학습용 설명'에서 관찰과 해석 한계를 바로 고치고 '설명만 저장'을 누릅니다. 완료한 사진도 완료 상태 그대로 글만 바뀝니다. 묶음·비슷한 장면·학습 구분·파일명 단서는 '자료 정보 고치기'에서 바꿉니다.",
          "Edit the observation and limitations beside the photo and press Save text only. Finished photos stay finished. Group, similar scene, split and file name hints are under Edit dataset details.",
        ),
      },
      {
        title: l("자동 표시", "Automatic outlines"),
        body: l(
          "장기마다 확인된 영역이 충분히 모이면 자동 인식을 켤 수 있습니다. 자동 표시는 '맞음'으로 확인하거나 '틀림'으로 지워야 완료됩니다.",
          "Once enough confirmed outlines exist per organ, automatic recognition can be turned on. Automatic outlines must be confirmed or deleted before a photo is done.",
        ),
      },
    ],
    tips: [
      l("단축키: D 그리기, Enter 윤곽 닫기, Esc 취소, Delete 영역 지우기.", "Shortcuts: D draw, Enter close outline, Esc cancel, Delete remove area."),
      l("흐리거나 장기가 안 보이는 사진은 '건너뛰기'로 학습에서 뺍니다.", "Skip blurry photos or ones with no visible organs; they are left out of training."),
    ],
    related: ["cases"],
  },

  {
    id: "vaccination",
    group: G.vaccine,
    title: l("계군 백신 접종", "Flock vaccination"),
    match: (x) => path("/vaccination")(x),
    summary: l(
      "계군 하나의 접종 일정과 기록을 봅니다. 적용한 백신 프로그램에서 접종일이 자동으로 계산되고, 접종하면 기록을 남깁니다.",
      "See one flock's vaccination schedule and records. Dates are calculated from the applied program; record each vaccination when it is done.",
    ),
    sections: [
      {
        title: l("프로그램 적용", "Applying a program"),
        roles: ["staff"],
        steps: [
          l("'프로그램 적용'에서 확정된 프로그램 버전을 고르고 적용 시작일과 이유를 적습니다.", "In Apply program, choose a published program version, the start date and a reason."),
          l("입추일 + 일령으로 접종 예정일이 만들어집니다.", "Due dates are placement date + age in days."),
          l("바꾸면 '프로그램 변경 이력'에 남습니다.", "Changes are kept in the program change history."),
        ],
      },
      {
        title: l("접종 기록", "Recording vaccinations"),
        steps: [
          l("일정에서 백신을 누르고 접종일, 경로, 수수, 로트 번호를 적어 저장합니다.", "Click a vaccine in the schedule and record date, route, birds and lot number."),
          l("프로그램에 없는 접종은 '프로그램 밖 접종 추가'로 넣습니다.", "Add vaccinations not in the program with Add off-program vaccination."),
          l("조건부 항목은 조건(예: 유행 시)에 맞을 때만 접종합니다. 밀림·알림에서 빠집니다.", "Conditional items are only given when their condition applies (e.g. during an outbreak). They are not counted as overdue."),
        ],
      },
    ],
    tips: [l("'백신프로그램 변경 제안'이 보이면 '추천 보기'를 눌러 근거와 제안을 확인하세요.", "If Program change suggestions appear, press View suggestions to see the evidence.")],
    terms: ["program_version", "conditional", "mix_group", "age"],
    related: ["vaccines-due", "vaccines-advice", "flocks"],
  },

  {
    id: "vaccines-due",
    group: G.vaccine,
    title: l("접종 일정 (전체)", "Vaccination schedule"),
    roles: ["staff"],
    match: vtab("due"),
    summary: l(
      "모든 농장의 밀린 접종, 이번 주 접종, 앞으로 N일 접종을 한눈에 봅니다.",
      "See overdue, this week's and upcoming vaccinations across all farms.",
    ),
    sections: [
      {
        title: l("쓰는 법", "Using it"),
        steps: [
          l("'밀린 접종'부터 확인합니다. 예정일이 지나도 기록이 없는 접종입니다.", "Check Overdue first: vaccinations past their due date with no record."),
          l("달력이나 목록으로 볼 수 있습니다. 항목의 버튼을 누르면 그 계군의 접종 화면으로 가서 기록을 남깁니다.", "View as a calendar or a list. Use an item's button to open that flock's vaccination screen and record it."),
          l("'접종 일정 추가'로 프로그램과 별개인 일정을 잡을 수 있습니다.", "Use Add schedule for one-off vaccinations outside a program."),
        ],
      },
    ],
    related: ["vaccination", "vaccines-programs"],
  },

  {
    id: "vaccines-use",
    group: G.vaccine,
    title: l("적용 기록", "Program use"),
    roles: ["staff"],
    match: vtab("use"),
    summary: l("계군마다 프로그램을 적용하고 있는지 적고, 지금까지 적용한 내용을 따로 보관해 둔 것을 봅니다.", "Record whether each flock is on a program, and see the kept history of every program you applied."),
    sections: [
      {
        title: l("적용 여부 적기", "Recording"),
        steps: [
          l("'기록 없음'은 아직 아무도 적지 않은 계군입니다. '기록하기'를 눌러 적용 중이면 프로그램과 시작일을, 아니면 '적용 안 함'을 고릅니다.", "No record means nobody has recorded it yet. Choose On program with the program and start date, or No program."),
          l("여러 계군이 같으면 왼쪽 칸을 골라 한 번에 적습니다.", "Tick several flocks to record them together."),
          l("육성사에서 프로그램을 적용하고 산란동으로 옮긴 계군은 '육성 때 적용'입니다. 부화일이 같은 육성 계군이 하나면 저절로 이어지고, 아니면 '기록하기'에서 어느 육성 계군 출신인지 고릅니다. 나뉘어 들어간 동은 함께 골라 한 번에 정합니다.", "Flocks moved from a rearing house where the program was applied show as During rearing. They link by themselves when exactly one rearing flock has the same hatch date; otherwise pick the rearing flock in Record. Select split houses together."),
        ],
      },
      {
        title: l("보관 기록", "Kept records"),
        steps: [
          l("프로그램 일정, 실제 접종, 육성부터의 생산일보를 계군마다 저절로 복사해 둡니다. 농장이 일보를 고치면 같이 바뀝니다. 따로 저장할 것은 없습니다.", "The schedule, actual vaccinations and daily records from rearing onward are copied for each flock automatically and follow the farm's corrections."),
          l("'내역 보기'의 생산일보에서 주령별 그래프와 표를 보고, 날짜별 전체를 내려받습니다.", "Open Details, Daily records for weekly charts and tables, and download every day."),
          l("농장을 '사용 안 함'으로 하거나 계약을 '검사만 의뢰'로 바꾸면 그날 내용으로 굳고, 그 뒤 농장 기록은 들어오지 않습니다.", "When a farm is deactivated or switched to test-only, the record freezes on that day and later farm data is not added."),
          l("단가·금액과 일보의 메모는 보관하지 않습니다.", "Prices, amounts and daily record notes are not kept."),
        ],
      },
    ],
    terms: ["program_version"],
    related: ["vaccines-programs"],
  },
  {
    id: "vaccines-advice",
    group: G.vaccine,
    title: l("추천·점검", "Recommendations & checks"),
    roles: ["staff"],
    match: vtab("advice"),
    summary: l(
      "계군(또는 다음 입추 계획)을 고르면 유행 질병, 혈청 결과, 농장 특성을 근거로 프로그램 변경을 제안하고, 반영한 일정을 미리 점검해 새 버전으로 만듭니다.",
      "Choose a flock (or a planned placement). The engine proposes program changes based on outbreaks, serology and farm traits, checks the result, and saves it as a new version.",
    ),
    sections: [
      {
        title: l("순서", "Steps"),
        steps: [
          l("추천 대상: '진행 중 계군' 또는 '다음 입추 계획'(입추 예정일과 기준 프로그램)을 고릅니다.", "Target: choose a current flock or a planned placement (expected date and base program)."),
          l("왼쪽에 근거(상황 신호)와 제안이 나옵니다. 제안마다 근거 규칙과 중요도가 붙습니다.", "Evidence (situation signals) and suggestions appear on the left, each with its rule and priority."),
          l("반영할 제안을 고르면 오른쪽 미리보기에 바뀐 일정이 테두리로 표시되고 점검 결과가 바로 나옵니다.", "Selecting suggestions previews the new schedule on the right with changes outlined, and checks it immediately."),
          l("이유를 적고 '새 버전 만들기'를 누릅니다. '이 계군에 바로 적용'을 켜면 오늘부터 적용됩니다.", "Add a reason and press Create new version. Turn on Apply to this flock now to apply it from today."),
        ],
      },
      {
        title: l("이미 지난 일령", "Ages already passed"),
        body: l(
          "진행 중 계군에서 이미 지난 일령의 제안은 적용할 수 없습니다. 다음 입추 계군의 프로그램에 반영하세요.",
          "Suggestions for ages a current flock has passed can't be applied. Use them for the next placement's program.",
        ),
      },
    ],
    tips: [l("제안의 기준값(일령, 끄기·켜기)은 '엔진 규칙' 탭에서 바꿀 수 있습니다.", "Suggestion settings (ages, on/off) can be changed in the Engine rules tab.")],
    terms: ["signal", "maternal", "field_infection", "program_version"],
    related: ["vaccines-signals", "vaccines-engine", "vaccines-editor"],
  },

  {
    id: "vaccines-programs",
    group: G.vaccine,
    title: l("프로그램과 버전", "Programs and versions"),
    roles: ["staff"],
    match: vtab("programs"),
    summary: l(
      "백신 프로그램 목록과 각 프로그램의 버전(계보)을 봅니다. 버전마다 바뀐 곳, 이유, 적용 계군의 산란 성적을 비교할 수 있습니다.",
      "Browse vaccine programs and each program's versions. Compare what changed, why, and how flocks on each version performed.",
    ),
    sections: [
      {
        title: l("한눈에 표와 내려받기", "One-page table and downloads"),
        body: l(
          "프로그램을 열고 '한눈에 표'를 누르면 하루 접종이 한 줄로 합쳐져 나옵니다. 같은 접종을 되풀이하는 구간도 한 줄입니다. 'PDF 받기'·'JPG 받기'를 누르면 보이는 표 그대로 받습니다. 접종 하나하나의 종류와 메모는 '일정표'에서 봅니다.",
          "Open a program and choose One-page table to see each day on a single line. Repeated vaccinations are folded into one line too. Download PDF or JPG saves the table exactly as shown. Use Schedule for each vaccine's type and notes.",
        ),
      },
      {
        title: l("버전 보기", "Viewing versions"),
        steps: [
          l("왼쪽 목록에서 프로그램을 고르면 버전이 v1, v2…로 나옵니다.", "Choose a program on the left to see its versions v1, v2…"),
          l("버전을 누르면 타임라인, 이전 버전과 달라진 곳, 변경 사유, 점검 결과, 적용 계군과 산란 성적이 나옵니다.", "Click a version for its timeline, changes from the previous version, reason, checks, and the flocks using it with their lay performance."),
          l("'저장 이력'에는 저장할 때마다의 일정이 남아 그때 일정을 열거나 최신과 비교할 수 있습니다.", "Save history keeps the schedule at every save; open it or compare it with the latest."),
          l("두 버전을 골라 비교하면 바뀐 곳과 질병별 접종 횟수를 나란히 봅니다.", "Pick two versions to compare changes and doses per disease side by side."),
        ],
      },
      {
        title: l("새로 만들기·고치기", "Creating and editing"),
        steps: [
          l("'새 프로그램'으로 빈 프로그램을, '복제해 새 프로그램'으로 다른 농장용 복사본을 만듭니다.", "New program starts empty; Fork creates a copy for another farm."),
          l("'편집'을 누르면 편집기가 열립니다. 확정된 버전은 새 버전 초안으로 고칩니다.", "Edit opens the editor. Published versions are changed through a new draft version."),
        ],
      },
    ],
    terms: ["program_version", "draft", "lineage"],
    related: ["vaccines-editor", "vaccines-advice"],
  },

  {
    id: "vaccines-editor",
    group: G.vaccine,
    title: l("프로그램 편집기", "Program editor"),
    roles: ["staff"],
    summary: l(
      "접종 항목(일령·백신·경로·용량·같이 접종·조건)을 표와 타임라인으로 고칩니다. 고칠 때마다 점검이 다시 돌아 문제를 바로 보여 줍니다.",
      "Edit vaccination items (age, vaccine, route, dose, given with, condition) in a table and timeline. Checks re-run on every change.",
    ),
    sections: [
      {
        title: l("항목 고치기", "Editing items"),
        steps: [
          l("'+ 항목'으로 줄을 넣고 일령을 적습니다. 일령 아래에 주령이 같이 보입니다. 같은 백신을 간격을 두고 여러 번 넣을 때는 '반복 접종 넣기'를 씁니다.", "Add a row with + Item and enter the age in days; the week is shown underneath. Use Add repeated doses to add the same vaccine several times at an interval."),
          l("백신 칸을 누르면 고르기 창이 열립니다. 초록은 추천, 회색은 가능, 빨강은 그 일령에 맞지 않는 백신이며 이유가 같이 나옵니다.", "Click the vaccine cell to open the picker: green is recommended, grey is possible, red is unsuitable at that age, with reasons."),
          l("백신을 고르면 추천 용량이 자동으로 들어갑니다. 빈 칸에는 '추천 …'이 흐리게 보입니다.", "Choosing a vaccine fills in the suggested dose; empty dose cells show the suggestion faintly."),
          l("같은 날 섞거나 쌍침으로 같이 놓는 항목은 '같이 접종'에 같은 글자(A, B…)를 줍니다.", "Give the same letter (A, B…) under Given with to items mixed or given together on the same day."),
          l("상황에 따라서만 하는 접종은 '조건부'를 켜고 조건을 적습니다.", "Turn on Conditional for items given only in certain situations, and write the condition."),
        ],
      },
      {
        title: l("타임라인", "Timeline"),
        steps: [
          l("타임라인의 점을 끌면 일령이 바뀝니다. 같은 묶음은 같이 움직입니다.", "Drag a dot on the timeline to change its age. Grouped items move together."),
          l("여러 줄을 골라 한꺼번에 옮기거나 복제·묶을 수 있습니다. 되돌리기·다시하기도 됩니다.", "Select several rows to move, duplicate or group them at once. Undo and redo are available."),
        ],
      },
      {
        title: l("오른쪽 탭", "Side tabs"),
        steps: [
          l("점검: 규칙에 걸린 곳. 항목을 누르면 해당 줄로 갑니다. 출처(매뉴얼·일반 지식·직접 만든 규칙)가 붙습니다.", "Checks: rule findings. Click one to jump to the row. Each shows its source (manual, general knowledge, custom)."),
          l("질병별: 질병마다 생독·사독 횟수와 일령, 빠진 기본 질병.", "By disease: live and inactivated doses per disease, and missing core diseases."),
          l("바뀐 곳: 이전 버전과 비교한 추가·삭제·이동.", "Changes: additions, removals and moves versus the previous version."),
          l("백신 정보: 고른 백신의 메모, 알려진 용법·특성·주의, 보통 접종 시기, 판매처.", "Vaccine info: notes, known usage, traits, cautions, typical timing and suppliers for the selected vaccine."),
        ],
      },
      {
        title: l("저장과 확정", "Saving and publishing"),
        steps: [
          l("바꾸는 이유를 적고 '새 버전 초안'으로 저장합니다. 초안은 계군에 적용할 수 없습니다.", "Write the reason and save as a new draft. Drafts can't be applied to flocks."),
          l("'새 버전 확정'을 누르면 계군에 적용할 수 있는 버전이 됩니다. '이전 버전 사용 중지'를 켜면 예전 버전은 새로 고를 수 없습니다.", "Publish makes the version usable for flocks. Turn on Retire previous version so the old one can't be chosen anymore."),
          l("일정을 바꾸지 않고 이름·설명만 고칠 때는 '정보 저장'을 씁니다. '고쳐야 함'이 남아 있으면 확정할 수 없습니다.", "Use Save info to change only name and description. A version with Must fix findings can't be published."),
        ],
      },
    ],
    terms: ["mix_group", "conditional", "window", "live_inactivated", "priming", "draft"],
    related: ["vaccines-engine", "vaccines-library"],
  },

  {
    id: "vaccines-signals",
    group: G.vaccine,
    title: l("상황 신호", "Situation signals"),
    roles: ["staff"],
    match: vtab("signals"),
    summary: l(
      "추천의 근거가 되는 상황을 관리합니다. 진단 데이터에서 자동으로 잡힌 발생, 수의사가 등록한 국내·지역·농장 상황, 농장 특성이 있습니다.",
      "Manage the situations recommendations are based on: outbreaks detected from diagnostic data, national/regional/farm situations entered by vets, and farm traits.",
    ),
    sections: [
      {
        title: l("신호 등록", "Adding a signal"),
        steps: [
          l("'상황 등록'에서 범위(국내·지역·농장), 질병, 종류, 시작일·끝나는 날, 메모(출처)를 적습니다.", "In Add situation choose scope (national, region, farm), disease, type, start and end dates, and a note on the source."),
          l("기간이 끝난 신호는 추천에 쓰이지 않습니다.", "Expired signals are not used for recommendations."),
        ],
      },
      {
        title: l("농장 특성", "Farm traits"),
        body: l(
          "평사 육성, CIAV 피해, 인근 육계농장, APV·LPAI 피해 같은 특성을 농장마다 켜 둡니다. 해당 추천 규칙이 이 특성을 봅니다.",
          "Turn on traits per farm such as floor rearing, CIAV losses, nearby broiler farms, APV or LPAI losses. The matching recommendation rules use them.",
        ),
      },
    ],
    terms: ["signal", "maternal", "field_infection"],
    related: ["vaccines-advice", "epidemic"],
  },

  {
    id: "vaccines-library",
    group: G.vaccine,
    title: l("백신·판매처", "Vaccines & suppliers"),
    roles: ["staff"],
    match: vtab("vaccines"),
    summary: l(
      "백신 목록(종류, 성분, 기본 경로·용량, 메모)과 판매처·단가를 관리합니다.",
      "Manage the vaccine list (type, components, default route and dose, notes) and suppliers with prices.",
    ),
    sections: [
      {
        title: l("백신 등록", "Adding a vaccine"),
        steps: [
          l("이름, 종류(생독·사독·벡터·약품), 기본 접종 경로를 고릅니다.", "Enter name, type (live, inactivated, vector, medicine) and default route."),
          l("성분을 줄마다 넣습니다. 혼합백신은 여러 줄입니다. 대상 질병이 점검·추천의 기준이 됩니다.", "Add one component per line; combined vaccines have several. Target diseases drive checks and recommendations."),
          l("메모에 기본 용량, 용법(희석·투여), 특성을 적으면 편집기 '백신 정보'에 가장 먼저 보이고 용량이 자동 입력됩니다.", "Notes (default dose, usage, traits) appear first in the editor's vaccine info, and the dose is filled in automatically."),
        ],
      },
      {
        title: l("판매처와 단가", "Suppliers and prices"),
        body: l(
          "오른쪽 '판매처'에서 판매처를 먼저 등록한 뒤, 백신마다 판매처·단위·단가를 넣습니다. 최저가가 표시됩니다.",
          "Register suppliers first under Suppliers, then add supplier, unit and price for each vaccine. The lowest price is highlighted.",
        ),
      },
    ],
    tips: [l("'알려진 용법·특성' 미리보기는 일반 정보입니다. 실제 사용은 제품 설명서를 따르세요.", "The known usage preview is general information; follow the product insert.")],
    terms: ["live_inactivated"],
    related: ["vaccines-editor"],
  },

  {
    id: "vaccines-engine",
    group: G.vaccine,
    title: l("엔진 규칙", "Engine rules"),
    roles: ["staff"],
    match: vtab("engine"),
    summary: l(
      "점검과 추천은 이 규칙들을 엔진이 해석해서 만듭니다. 규칙을 켜고 끄고, 기준값과 문구를 고치고, 새 규칙을 만들 수 있으며 모든 변경이 이력에 남습니다.",
      "Checks and recommendations come from the engine interpreting these rules. Turn rules on or off, change thresholds and wording, add new rules; every change is recorded.",
    ),
    sections: [
      {
        title: l("점검 규칙", "Check rules"),
        steps: [
          l("스위치로 켜고 끕니다. 끈 규칙은 점검에 나오지 않습니다.", "Use the switch to turn a rule on or off. Off rules don't appear in checks."),
          l("'고치기'에서 수준(위험·확인 필요·참고), 기준값(대상·일령·간격), 이유를 바꿉니다.", "Edit changes level (danger, check, info), thresholds (target, ages, intervals) and reason."),
          l("저장하기 전에 '미리보기'를 누르면 지금 프로그램들 중 어디에 걸리는지 보여 줍니다.", "Press Preview before saving to see where current programs would be flagged."),
          l("기본 규칙은 '기본값으로' 되돌릴 수 있고, 직접 만든 규칙은 지울 수 있습니다.", "Built-in rules can be reset to default; custom rules can be deleted."),
        ],
      },
      {
        title: l("새 규칙 만들기", "Creating a rule"),
        steps: [
          l("'+ 새 규칙'에서 규칙 종류를 고릅니다: 일령 범위, 금지 구간, 기간 안 필수 접종, 최소 간격, 앞뒤 순서, 생독 기초접종, 경로 제한, 약품 금지 기간, N차 기한, 최대 간격.", "Under + New rule choose a type: age range, forbidden window, required in window, minimum gap, order, live priming, route restriction, drug window, Nth dose deadline, maximum interval."),
          l("대상은 질병, 종류(생독·사독·약품), 이름에 들어간 말, 일령으로 정합니다.", "Targets are set by disease, type (live, inactivated, medicine), words in the name, and age."),
          l("이유는 점검 결과 뒤에 붙어 왜 문제인지 알려 줍니다.", "The reason is appended to each finding to explain why it matters."),
        ],
      },
      {
        title: l("추천 규칙과 기준값", "Recommendation rules and thresholds"),
        body: l(
          "추천 규칙(R1~R17)은 켜기·끄기와 제안 일령을 바꿀 수 있습니다. 엔진 기준값은 유행 판단 기간·건수, 모체항체 높음·낮음 기준 같은 숫자입니다.",
          "Recommendation rules (R1–R17) can be turned off and their suggested ages changed. Engine thresholds are numbers such as outbreak lookback and case count, and maternal antibody cut-offs.",
        ),
      },
      {
        title: l("수의사 검토", "Vet review"),
        body: l(
          "규칙을 확인했으면 '이 규칙을 검토했습니다'를 표시합니다. 규칙을 고치면 검토 표시가 풀려 다시 확인하게 됩니다.",
          "Mark I have reviewed this rule once checked. Editing the rule clears the mark so it gets reviewed again.",
        ),
      },
    ],
    terms: ["rule_level", "rule_source", "priming", "maternal"],
    related: ["vaccines-editor", "vaccines-advice"],
  },

  {
    id: "analysis",
    group: G.analysis,
    title: l("데이터 분석기", "Data analyzer"),
    roles: ["staff"],
    match: (x) => path("/analysis")(x),
    summary: l(
      "생산 기록, 검사 결과, 부검, 백신 접종을 조건대로 골라 차트를 만들고, 차트를 모아 나만의 분석 화면으로 저장합니다.",
      "Build charts from production, lab, necropsy and vaccination data with your own filters, and save them together as an analysis board.",
    ),
    sections: [
      {
        title: l("차트 만들기", "Building a chart"),
        steps: [
          l("데이터(생산 기록·검사 결과·부검 기록·백신 접종)와 지표를 고릅니다.", "Choose the data (production, lab, necropsy, vaccination) and the measure."),
          l("농장, 계사, 백신 프로그램(적용·미적용 계군), 항원, 기간, 일령 범위로 좁힙니다.", "Filter by farm, house, vaccine program (flocks on or off it), antigen, period and age range."),
          l("가로축(날짜·일령)과 차트 형태를 고르고 필요하면 7일 이동평균을 켭니다.", "Choose the x-axis (date or age) and chart type, and turn on 7-day moving average if needed."),
        ],
      },
      {
        title: l("분석 화면에 모으기", "Collecting charts"),
        steps: [
          l("'대시보드에 추가'를 누르면 오른쪽 분석 화면에 쌓입니다. '저장'을 눌러야 반영됩니다.", "Press Add to board to stack it on the right. Press Save to keep it."),
          l("차트마다 절반 폭·전체 폭, 조건 고치기, 지우기가 됩니다.", "Each chart can be half or full width, edited or removed."),
          l("팀 공유를 켜면 다른 수의사·연구원도 봅니다.", "Turn on team sharing so other vets and researchers can see it."),
        ],
      },
    ],
    tips: [l("계열이 너무 많으면 기록이 많은 60개만 그립니다. 농장이나 기간을 좁혀 보세요.", "With too many series only the 60 largest are drawn. Narrow the farm or period.")],
    terms: ["moving_avg", "age"],
    related: ["report"],
  },

  {
    id: "clinic",
    group: G.health,
    title: l("수의사 진료 자료", "Clinical brief for the vet"),
    match: (x) => path("/clinic")(x),
    summary: l("누른 시점까지의 기록에서 진료에 필요한 것만 모아 PDF로 만듭니다. 수의사가 오기 전이나 전화 상담 전에 보내세요.", "Gathers what a vet needs from the records up to now into a PDF. Send it before a visit or a phone call."),
    sections: [
      {
        title: l("만들기", "Making it"),
        steps: [
          l("동을 고릅니다. 고르지 않으면 계군이 있는 모든 동이 들어가고 맨 앞에 동별 요약표가 붙습니다.", "Choose houses. With none chosen, every house with a flock is included, with a summary table first."),
          l("걱정되는 점을 고르거나 적으면 자료 맨 앞에 들어갑니다. 이 내용은 저장되지 않습니다.", "Pick or type your concerns; they go at the top and are not saved."),
          l("'지금 기록으로 만들기'를 누르고 PDF나 JPG로 받습니다. JPG는 동마다 한 장씩 받습니다.", "Press Make with current records, then download PDF or JPG (one JPG per house)."),
        ],
      },
      {
        title: l("들어가는 것", "What it contains"),
        body: l("이상 신호, 최근 7일과 그 전 7일의 차이, 추이 그래프, 백신 접종과 밀린 접종, 발행된 검사 결과, 공유된 부검 결과, 투약과 휴약, 사료 변경, 최근 14일 일일 기록입니다. 단가와 수익은 들어가지 않습니다.", "Warning signs, the last 7 days against the 7 before, trend charts, vaccinations and overdue ones, issued lab results, shared necropsy results, medication and withdrawal, feed changes and 14 days of daily records. Prices and profit are never included."),
      },
    ],
    related: ["report"],
  },

  {
    id: "documents",
    group: G.farm,
    title: l("점검 서류", "Inspection documents"),
    match: (x) => path("/documents")(x),
    summary: l("소독·출입·투약·백신·폐사·사료·검사·출하 기록을 기간으로 묶어 PDF 하나로 만듭니다.", "Bundles disinfection, visitor, medication, vaccination, mortality, feed, test and shipment records for a period into one PDF."),
    sections: [
      {
        title: l("만들기", "Making it"),
        steps: [
          l("기간과 넣을 서류를 고르고 '서류 만들기'를 누릅니다. 한 번에 1년까지 됩니다.", "Choose the period and documents and press Make documents. Up to one year at a time."),
          l("'내기 전에 확인하세요'에서 빠진 기록을 보고 채운 뒤 다시 만듭니다. 이 목록은 인쇄되지 않습니다.", "Check the missing records, fill them in and make it again. That list is not printed."),
          l("PDF로 받아 표지에 서명합니다.", "Download the PDF and sign the cover."),
        ],
      },
      {
        title: l("알아 두기", "Good to know"),
        body: l("가축전염병 예방법 시행규칙은 주 1회 이상 소독하고 소독실시기록부를 마지막으로 적은 날부터 1년 보관하게 합니다. 여기서 만드는 표는 공식 별지 서식과 모양이 다릅니다.", "Korean rules require disinfection at least weekly and keeping the disinfection log for one year from the last entry. The tables here do not follow the official form layout."),
      },
    ],
    related: ["report"],
  },

  {
    id: "outlook",
    group: G.analysis,
    title: l("생산 전망", "Production outlook"),
    match: (x) => path("/outlook")(x),
    summary: l("앞으로 4주·8주 동안 규격별로 몇 판이 나올지 보고 출고 약속을 잡습니다.", "See how many trays of each grade to expect over 4 or 8 weeks before promising shipments."),
    sections: [
      {
        title: l("보는 법", "Reading it"),
        steps: [
          l("약속할 양은 '적게 잡으면'을 봅니다. 지난 시점으로 돌아가 맞혀 본 평균 오차만큼 뺀 양입니다.", "Use the Cautious column when promising. It subtracts the average error from predicting past periods."),
          l("노계로 내보낼 동은 '출하 예정'에서 빠지는 주를 고릅니다. 표와 그래프가 바로 다시 계산됩니다. 고른 것은 저장되지 않습니다.", "For a flock that will leave, choose the week under Planned depletion. The table and chart update at once; the choice is not saved."),
          l("'맞히기 어려움'으로 나온 규격은 양이 적거나 비율이 자주 바뀌어 약속에 쓰지 않는 것이 좋습니다.", "Avoid promising grades marked Hard to predict: their volume is small or their share shifts often."),
        ],
      },
    ],
    terms: ["age", "lay_rate"],
    related: ["report"],
  },

  {
    id: "advice",
    group: G.farm,
    title: l("오늘의 조언 (메모)", "Today's advice (notes)"),
    summary: l("농장 대시보드 맨 위에 붙는 메모입니다. 전날 생산일보, 오늘과 앞으로 3일의 날씨, 접종·휴약 같은 일정을 규칙에 대어 고릅니다.", "Notes at the top of the farm dashboard, chosen by checking yesterday's production record, the weather for the next three days and schedules against rules."),
    sections: [
      {
        title: l("메모 읽기", "Reading notes"),
        steps: [
          l("분홍은 급한 일, 노랑은 조언, 하늘색은 날씨 대비, 연두는 깜빡하기 쉬운 것입니다.", "Pink is urgent, yellow is advice, blue is weather and green is easily forgotten tasks."),
          l("'왜 이런 말을 하나요?'를 누르면 이유와 근거 자료가 나옵니다.", "Open Why this advice? for the reason and the source."),
          l("확인한 뒤 '문제 있었어요'나 '이상 없었어요'를 누르면 메모가 떨어지고, 같은 말은 며칠 쉽니다. 더 나빠지거나 다른 동에서도 나오면 다시 붙습니다.", "Answer after checking and the note comes off. The same advice rests for a few days and returns if it gets worse or shows up in another house."),
        ],
      },
      {
        title: l("알아 둘 점", "Good to know"),
        steps: [
          l("일보를 고치면 메모도 바로 다시 계산합니다. 어제 기록이 없는 동은 판단하지 않습니다.", "Notes are recalculated when records change. Houses without yesterday's record are not judged."),
          l("병명을 정하거나 약을 권하지 않습니다. 의심되면 수의사나 방역기관에 연락하세요.", "Notes never name a disease or recommend a drug. If in doubt, contact your vet or the authorities."),
        ],
      },
    ],
    related: ["advice-rules"],
  },
  {
    id: "advice-rules",
    group: G.farm,
    title: l("조언 규칙", "Advice rules"),
    match: (x) => path("/advice-rules")(x),
    summary: l("농장에 어떤 말을 언제 할지 정하는 규칙입니다. 수의사가 고치고, 끄고, 새로 만들 수 있습니다.", "Rules that decide what farms are told and when. Vets can edit, turn off and create them."),
    sections: [
      {
        title: l("규칙 만들기", "Making rules"),
        steps: [
          l("조건은 모두 맞아야 합니다. 생산일보와 날씨를 섞을 수 있습니다. 예: 음수가 줄고 그날 최저기온이 영하 5℃ 아래.", "All conditions must match, and records and weather can be combined, such as less water on a day below -5℃."),
          l("저장하기 전에 '지난 60일에 시험'으로 얼마나 자주 나갈지 보세요. 너무 잦으면 농장이 읽지 않습니다.", "Use Test on the last 60 days before saving. Farms stop reading notes that come too often."),
          l("여러 신호를 함께 보는 규칙이 맞으면, 그 가운데 하나만 보는 규칙은 나가지 않습니다.", "When a rule combining several signals matches, rules for just one of those signals are not sent."),
        ],
      },
      {
        title: l("규칙이 맞는지 보기", "Checking whether rules work"),
        steps: [
          l("규칙마다 최근 90일에 나간 횟수, 농장의 답, 며칠 뒤 수치가 돌아왔는지가 쌓입니다.", "Each rule keeps how often it was sent in 90 days, how farms answered and whether values recovered."),
          l("며칠씩 이어지는 날씨 위험은 기상 위험 엔진의 규칙을 그대로 씁니다.", "Multi-day weather risks use the rules in the weather risk engine."),
        ],
      },
    ],
    related: ["advice"],
  },
  {
    id: "flock-compare",
    group: G.farm,
    title: l("계군 비교", "Flock comparison"),
    match: (x) => path("/flock-compare")(x),
    summary: l("입추한 때가 다른 계군들을 같은 주령에 맞춰 겹쳐 봅니다. 가로는 늘 주령이고, 세로는 산란율·폐사율·사료 같은 지표 가운데 고릅니다.", "Line up flocks placed at different times by week of age. The horizontal axis is always age; choose the measure for the vertical axis."),
    sections: [
      {
        title: l("비교하기", "Comparing"),
        steps: [
          l("'계군 고르기'에서 8개까지 고릅니다. 지난 계군과 지금 계군, 다른 동끼리도 됩니다.", "Choose up to eight flocks: past and current, or from different houses."),
          l("'기준과의 차이'를 누르면 품종이 달라도 저마다의 기준보다 얼마나 높고 낮은지로 봅니다.", "Difference from reference shows each flock against its own reference, so different breeds can be compared."),
          l("그래프 아래 점은 접종·부검·투약한 때입니다. 누르면 날짜와 내용이 나옵니다.", "The marks under the chart are vaccinations, necropsies and treatments. Click one for its date and details."),
          l("아래 표는 모두 같은 주령일 때의 값입니다. 막대를 옮겨 주령을 바꿉니다.", "The table shows every flock at the same age. Move the slider to change the week."),
        ],
      },
      {
        title: l("누적을 읽을 때", "Reading cumulative values"),
        steps: [
          l("누적 산란수와 누적 폐사율은 18주령 수수로 나눕니다. 20주령이 지나 기록을 시작한 계군은 앞이 빠져 누적을 내지 않습니다.", "Cumulative eggs and mortality divide by birds at week 18. They are not shown for flocks whose records start after week 20."),
          l("육성동에서 산란동으로 옮겨 온 계군은 육성 때 기록이 앞에 이어집니다.", "For flocks moved from a rearing house, the rearing records are joined in front."),
        ],
      },
    ],
    terms: ["age", "lay_rate"],
    related: ["house-plan"],
  },
  {
    id: "house-plan",
    group: G.farm,
    title: l("계사 일정표", "House schedule"),
    match: (x) => path("/house-plan")(x),
    summary: l("동마다 계군이 들어오고 나간 때, 비운 기간, 앞으로의 입추·출하·청소 예정을 한 화면에서 봅니다.", "See when flocks came and went, how long houses stood empty, and planned placement, depletion and cleaning."),
    sections: [
      {
        title: l("예정 만들기", "Planning"),
        steps: [
          l("계사 줄의 아래쪽 빈 곳을 누르거나 끌면 그 날짜로 예정이 생깁니다.", "Click or drag in the lower part of a house row to create a plan for those dates."),
          l("막대를 끌면 날짜가 옮겨지고, 양 끝을 끌면 길이가 바뀝니다. 누르면 고치거나 지울 수 있습니다.", "Drag a bar to move it, its ends to resize it, or click it to edit or delete."),
          l("실제 입추·출하를 계군 관리에 적으면 그 예정은 저절로 끝난 것으로 바뀝니다.", "Once the real placement or depletion is recorded, the plan is marked done."),
        ],
      },
      {
        title: l("어긋남과 '보통'", "Conflicts and usual values"),
        steps: [
          l("닭이 있는 동에 입추를 잡거나, 비우는 기간이 지난 어느 때보다 짧거나, 청소 예정이 없으면 위에 알려 줍니다.", "You are told when a placement overlaps birds, the empty period is shorter than ever before, or no cleaning is planned."),
          l("'보통'과 점선은 이 농장의 지난 기록 가운데 값입니다. 정해 둔 기준이 아니라 기록이 쌓일수록 바뀝니다.", "Usual values and the dotted line are medians of this farm's own records and change as records build up."),
        ],
      },
    ],
    terms: ["age"],
    related: ["barn3d"],
  },
  {
    id: "barn3d",
    group: G.farm,
    title: l("3D 계사 대시보드", "3D house dashboard"),
    match: (x, q) => (x === "/" || x === "") && q.get("view") === "barn",
    summary: l("계사를 실제 모양으로 만들어 두면 지금 날씨로 안쪽 온도·습도·바람을 계산해 보여 주고, 앞으로 이틀의 위험한 때를 알려 줍니다.", "Build each house as it really is to see temperature, humidity and wind inside with today's weather, and warnings for the next two days."),
    sections: [
      {
        title: l("계사 만들기", "Building a house"),
        steps: [
          l("대시보드에서 '3D 계사'를 누르고 계사를 고른 뒤 '계사 만들기'를 누릅니다.", "On the dashboard choose 3D house, pick a house and press Build this house."),
          l("크기와 구조, 환기, 배치, 센서와 기록 순서로 넣습니다. 배치에서는 놓을 것을 누른 뒤 그림에서 자리를 누르고, 놓은 것은 끌어 옮깁니다. 높이는 앞에서 본 그림에서 끌어 맞춥니다.", "Go through Size and structure, Ventilation, Layout, and Sensors and log. In Layout, pick an item and click where it goes, then drag to move it. Set the height by dragging in the front view."),
          l("'센서와 기록'에서 일일기록과 엑셀의 온도가 센서 평균인지, 조절기 설정값인지 고릅니다. 설정값이면 비교하지 않고 계산의 목표 온도로 씁니다.", "Under Sensors and log, say whether logged temperatures are a sensor average or the controller set point. A set point is used as the calculation target instead of being compared."),
        ],
      },
      {
        title: l("보는 법", "Reading it"),
        steps: [
          l("팬, 케이지, 센서에 마우스를 올리면 그 자리의 값이 나옵니다. 아래 시간 줄을 끌면 어제부터 앞으로 이틀까지 볼 수 있습니다.", "Point at a fan, cage or sensor for its values. Drag the timeline to see from yesterday to two days ahead."),
          l("'센서 값 넣기'로 잰 값을 넣으면 센서 자리에 맞춰 계사 전체를 다시 계산합니다. 센서가 앞, 가운데, 뒤로 나뉘어 있을수록 나머지 자리도 잘 맞습니다.", "Use Enter sensor values and the whole house is recalculated to match them. Sensors spread over the front, middle and rear give better estimates elsewhere."),
        ],
      },
      {
        title: l("알아 두기", "Good to know"),
        body: l("계산은 넣은 치수와 예보로 어림한 값이며 실제 설비를 움직이지 않습니다. 센서 값과 크게 다르면 치수, 팬 상태, 입기창 넓이를 먼저 확인하세요.", "The calculation is an estimate from the sizes you entered and the forecast, and it does not control equipment. If it differs a lot from sensors, check sizes, fan condition and inlet area first."),
      },
    ],
    related: ["ventilation"],
  },

  {
    id: "ventilation",
    group: G.farm,
    title: l("계사 환기 시뮬레이션", "House ventilation simulator"),
    match: (x) => path("/ventilation")(x),
    summary: l("팬 대수와 입기창을 바꿔 가며, 바깥 날씨에 따라 계사 안 온도·습도·CO₂가 어떻게 되는지 미리 봅니다. 새 계사의 팬 대수와 쿨링패드도 정해 볼 수 있습니다.", "Change fans and inlets and see how temperature, humidity and CO₂ in the house respond to the weather. Also helps size fans and cooling pads for a new house."),
    sections: [
      {
        title: l("지금 계사 점검하기", "Checking a current house"),
        steps: [
          l("계사를 고르고 '계사와 설비'에 치수, 팬 모델과 대수, 입기창 넓이를 실제 값으로 넣은 뒤 저장합니다.", "Choose the house, enter its real size, fan model and count and inlet area under House and equipment, then save."),
          l("바깥 날씨를 고르고 '내 설정'을 지금 농장에서 쓰는 값으로 맞춥니다.", "Pick the weather and set My settings to what the farm uses now."),
          l("'자동 조절'과 견줘 보고 '시간대별 권장 팬 대수'를 참고합니다.", "Compare with Automatic and use Suggested fans by time as a guide."),
        ],
      },
      {
        title: l("새 계사 설계하기", "Designing a new house"),
        steps: [
          l("'새로 지을 계사'를 고르고 크기와 수수를 넣습니다.", "Choose New house and enter the size and bird count."),
          l("'설계 점검'을 누르면 이 지역에서 가장 덥던 날과 춥던 날에 팬 대수별로 어떻게 되는지 나옵니다.", "Press Check design to see results by number of fans on the hottest and coldest days here."),
          l("케이지가 몇 층으로 쌓였는지는 '케이지 층수'에 넣습니다.", "Enter how many levels the cages are stacked in under Cage tiers."),
          l("'어떤 팬을 몇 대 달까요?'에 견적 받은 대당 가격을 넣으면 팬값과 전기료를 더해 가장 싼 모델과 대수를 추천합니다.", "Under Which fan, and how many?, enter quoted prices to get the model and count with the lowest total of fans and electricity."),
          l("여러 설계를 이름을 달리해 저장하면 나란히 견줄 수 있습니다.", "Save several designs under different names to compare them side by side."),
        ],
      },
      {
        title: l("알아 두기", "Good to know"),
        body: l("계산값이며 실제 팬을 움직이지 않습니다. 실제 계사 온도와 견줘 '닭 발열 보정'과 '팬 상태'를 맞춘 뒤 참고하세요. 설정을 바꿀 때는 계사 안을 직접 확인하면서 조금씩 바꾸세요.", "These are calculations and do not control fans. Calibrate Bird heat adjustment and Fan condition against real house temperatures first, and change settings gradually while checking the house."),
      },
    ],
    related: ["report"],
  },

  {
    id: "report",
    group: G.analysis,
    title: l("계군 성적 보고서", "Flock performance report"),
    match: (x) => path("/report")(x),
    summary: l(
      "계군 하나의 산란 성적을 같은 일령의 과거 계군과 비교한 보고서를 만들고, 인쇄·PDF로 내보내거나 번호를 매겨 정식 발행합니다.",
      "Create a report comparing one flock's laying performance with past flocks at the same ages, print or save it as PDF, or publish it with a report number.",
    ),
    sections: [
      {
        title: l("보고서 만들기", "Creating a report"),
        steps: [
          l("농장과 계군을 고르고 비교할 일령 구간을 정합니다.", "Choose the farm and flock and set the age range to compare."),
          l("비교 기준을 고릅니다: 먼저 입추한 계군 또는 농장 전체 계군.", "Choose the comparison: earlier flocks or all of the farm's flocks."),
          l("'다시 계산'을 누르면 산란율 곡선, 구간 지표, 규격별 비율, 산란곡선 지표가 나옵니다.", "Press Recalculate for the lay curve, period indicators, egg grade mix and curve indicators."),
        ],
      },
      {
        title: l("내보내기와 발행", "Export and publish"),
        steps: [
          l("'인쇄 · PDF 저장'으로 종이나 PDF로 냅니다. '원자료 CSV'로 계산에 쓴 기록을 받습니다.", "Use Print · Save PDF for paper or PDF, and Raw data CSV for the records used."),
          l("'정식 발행'을 하면 번호가 매겨지고 그때 결과가 그대로 저장됩니다. 원자료가 나중에 바뀌어도 발행본은 바뀌지 않습니다.", "Publishing assigns a number and freezes the result. Later data changes don't alter the published report."),
          l("검토 의견을 적으면 보고서에 함께 인쇄됩니다.", "Review comments are printed with the report."),
        ],
      },
    ],
    terms: ["age", "lay_rate", "median_band"],
    related: ["analysis", "vaccines-programs"],
  },

  {
    id: "admin",
    group: G.admin,
    title: l("계정·농장 관리", "Accounts & farms"),
    roles: ["staff"],
    match: (x) => path("/admin")(x),
    summary: l(
      "관리자가 계정과 농장을 만들고 고칩니다. 농장마다 계사, 입력 항목, 엑셀 양식을 정하면 농장주 입력 화면이 그대로 따라갑니다.",
      "Administrators create and edit accounts and farms. Houses, input fields and Excel format set per farm drive the farm's input screen.",
    ),
    sections: [
      {
        title: l("계정", "Accounts"),
        steps: [
          l("'계정 만들기'에서 이름, 로그인 아이디(영문 또는 이메일), 휴대폰 번호(연락처, 선택), 역할(농장·연구원·수의사·직원·관리자)을 정합니다. 농장 계정이면 볼 수 있는 농장을 찾아서 고릅니다.", "In Create account set name, login ID (letters or an email), phone number (contact, optional), role (farm, researcher, vet, staff, admin). For farm accounts, search and pick the farms they can see."),
          l("저장하면 임시 비밀번호(6자리)가 한 번 나옵니다. '안내 문구 복사'로 전달하세요.", "Saving shows a 6-digit temporary password once. Use Copy instructions to send it."),
          l("잠긴 계정은 '잠금 풀기', 비밀번호를 잊으면 '비밀번호 초기화'를 씁니다. '사용'을 끄면 바로 로그아웃됩니다.", "Use Unlock for locked accounts and Reset password for forgotten ones. Turning off Active signs the user out immediately."),
        ],
      },
      {
        title: l("농장", "Farms"),
        steps: [
          l("'농장 만들기'에서 이름, 위치(지도 표시용), 운영 방식(백신프로그램 운영·검사만 의뢰)을 정합니다.", "In Create farm set name, location (for the map) and service type (vaccine program or lab only)."),
          l("계사를 농장주 입력 화면 순서대로 추가합니다. 기록이 있는 계사는 지우지 않고 끕니다.", "Add houses in the order the farm enters them. Houses with records are turned off rather than deleted."),
          l("입력 항목, 산란 수 단위(한 판에 알 수), 규격(실제로 나누는 것만)을 고릅니다.", "Choose input fields, egg unit (eggs per tray) and grades (only those the farm actually sorts)."),
        ],
      },
      {
        title: l("변경 기록", "Change log"),
        body: l(
          "계정과 농장을 누가 언제 바꿨는지 남습니다. 비밀번호 값은 어디에도 남지 않습니다.",
          "Shows who changed accounts and farms and when. Password values are never stored in it.",
        ),
      },
    ],
    related: ["start", "upload"],
  },
];

/** 용어집: 화면의 ⓘ 툴팁과 도움말에서 같이 쓴다 */
export const GLOSSARY: Record<string, { term: L; def: L }> = {
  house: { term: l("계사(동)", "House"), def: l("닭을 키우는 건물 한 동. 기록과 계군은 계사 단위로 관리합니다.", "One poultry building. Records and flocks are kept per house.") },
  flock: { term: l("계군", "Flock"), def: l("같은 날 입추한 닭 무리. 계사를 옮겨도 같은 계군으로 이어집니다.", "Birds placed on the same day. It stays the same flock when moved to another house.") },
  placement: { term: l("입추", "Placement"), def: l("병아리를 계사에 넣는 것. 입추일이 0일령입니다.", "Putting chicks into a house. Placement day is day 0.") },
  age: { term: l("일령·주령", "Age (days/weeks)"), def: l("입추일부터 센 날수(일령)와 주수(주령). 접종 일정과 성적 비교는 일령 기준입니다.", "Days (or weeks) since placement. Schedules and comparisons use age, not calendar dates.") },
  rearing_laying: { term: l("육성동·산란동", "Rearing / laying house"), def: l("육성동에서 병아리를 키워 산란 준비가 되면(보통 16~17주령) 산란동으로 옮깁니다. 백신 프로그램은 주로 육성기에 합니다.", "Chicks are reared in a rearing house and moved to a laying house when ready (usually week 16–17). Most vaccination happens during rearing.") },
  lay_rate: { term: l("산란율", "Lay rate"), def: l("그날 낳은 알 수 ÷ 현재 수수 × 100.", "Eggs laid that day ÷ birds present × 100.") },
  titre_group: { term: l("역가군 (군)", "Titre group"), def: l("항체가(항체 양)를 0군부터 단계로 나눈 값입니다. 숫자가 클수록 항체가 많습니다. HI 검사는 n군 = 항체가 2의 n제곱배(예: 5군 = 1:32, 6군 = 1:64)로 한 군 오르면 항체가 두 배입니다. ELISA는 키트가 정한 Titer 범위를 차례로 나눈 단계입니다(예: APV 키트 4군 = Titer 3,840~5,519). 0군은 항체가 없거나 기준 아래입니다. 표의 0~18 칸 숫자는 그 군에 든 닭 마리 수이고, '수'는 마리를 뜻합니다.", "Antibody level in steps from group 0; higher means more antibody. For HI, group n = titre 2^n (e.g. 5 = 1:32, 6 = 1:64), so each group doubles. For ELISA, groups are the kit's titre ranges in order (e.g. APV kit group 4 = titre 3,840–5,519). Group 0 means none or below cut-off. Numbers in the 0–18 columns are bird counts.") },
  mean_titre: { term: l("평균 (평균 역가군)", "Mean (mean titre group)"), def: l("시료들의 역가군을 평균한 값입니다. 예를 들어 4군 2마리, 6군 2마리면 평균 5.0군. 계군의 항체 수준을 한 숫자로 봅니다. 다만 평균이 같아도 모여 있는지 흩어져 있는지는 다를 수 있어 '흩어짐'을 같이 봅니다.", "Average titre group of the samples, e.g. two birds at 4 and two at 6 give 5.0. It shows the flock's antibody level, but the same mean can hide a tight or a scattered flock, so read it with Spread.") },
  spread: { term: l("흩어짐 (표준편차)", "Spread (SD)"), def: l("시료들이 평균에서 평균적으로 몇 군 떨어져 있는지(표준편차)입니다. 작을수록 한 덩어리로 모여 고르게 접종·방어된 것이고, 크면 일부만 항체가 오르거나 낮은 닭과 높은 닭으로 갈린 것입니다. 예: 5,5,6,6군이면 0.5, 1,3,9,11군이면 4.1. 성적서 표에서는 우리 데이터의 같은 항원 줄들과 견주어 고른 쪽 40%는 초록, 넓게 퍼진 쪽 20%는 빨강으로 칠합니다. 기준은 항원마다 다르며(ELISA는 원래 더 퍼짐), 칸에 마우스를 올리면 그 항원의 기준값이 보입니다.", "How many groups samples typically sit from the mean (standard deviation). Small means one tight cluster and even protection; large means only some birds responded or the flock split into low and high. E.g. 5,5,6,6 → 0.5; 1,3,9,11 → 4.1. On reports, rows in the tightest 40% for the same antigen in our data are green and the widest 20% red; cut-offs differ by antigen (hover a cell to see them).") },
  sero_grade: { term: l("분포 등급 (좋음·보통·나쁨)", "Distribution grade"), def: l("항원마다 흩어짐을 같은 항원의 다른 검사들과 견준 순위입니다. 흩어짐이 작은 쪽 40%는 좋음, 큰 쪽 20%는 나쁨, 그 사이는 보통. 낮은 무리와 높은 무리로 갈리면 순위와 상관없이 나쁨입니다. SG 응집·ALV·REV·SE처럼 음성이어야 정상인 검사는 양성이 한 마리라도 있으면 나쁨입니다. 비교 기준은 최근 2년 결과로 일령대(0~4주·5~16주·17주 이상)마다 따로 잡고, 결과가 늘거나 날이 바뀌면 다시 계산합니다. 발행한 성적서는 발행 때 기준으로 고정됩니다.", "Ranks each antigen's spread against other tests of the same antigen: tightest 40% Good, widest 20% Poor, the rest Fair. A split into low and high groups is always Poor. For tests that should be negative (SG agglutination, ALV, REV, SE), any positive bird is Poor. Baselines use the last 2 years, separately per age band (0–4, 5–16, 17+ weeks), and are recomputed when results change or the day changes; issued reports keep the baseline from their issue date.") },
  range_plot: { term: l("분포 그림", "Distribution plot"), def: l("표의 모든 줄을 같은 역가군 눈금에 그린 것입니다. 가는 선은 가장 낮은 닭~가장 높은 닭, 굵은 막대는 가운데 50% 닭이 있는 구간, 점은 평균입니다. 막대가 짧고 줄들이 한 자리에 모일수록 계군이 고릅니다. 초록은 앞, 분홍은 뒤 시료입니다.", "Every row on one titre-group scale: thin line = lowest to highest bird, thick bar = where the middle 50% sit, dot = mean. Short bars lined up together mean an even flock. Green is front, pink is back.") },
  sero_antigen: { term: l("항원 (검사법)", "Antigen (method)"), def: l("항체를 잰 질병과 검사 방법입니다. HI는 혈구응집억제, ELISA는 효소면역, 응집은 평판응집(양성/음성) 검사입니다.", "The disease whose antibody was measured and the method: HI = haemagglutination inhibition, ELISA = enzyme immunoassay, agglutination = plate test (positive/negative).") },
  sample_n: { term: l("시료수", "Samples"), def: l("피를 뽑아 검사한 닭 마리 수입니다. 보통 계사 앞쪽·뒤쪽에서 4~5마리씩 뽑습니다.", "Number of birds bled and tested, usually 4–5 each from the front and back of the house.") },
  front_back: { term: l("앞·뒤 시료 (분홍 줄)", "Front/back samples (pink rows)"), def: l("혈청검사 결과서에서 분홍 줄은 계사 뒤쪽, 흰 줄은 앞쪽 시료입니다. 앞이 먼저 오르고 뒤가 따라 오르면 질병이 앞에서 들어와 뒤로 퍼진 흔적입니다. 접종은 앞·뒤가 같이 오릅니다.", "On serology sheets, pink rows are samples from the back of the house and white rows from the front. If the front rises first and the back follows, disease came in at the front and spread back. Vaccination raises both together.") },
  maternal: { term: l("모체이행항체", "Maternal antibody"), def: l("어미닭에게서 물려받은 항체. 높으면 생독 백신을 중화할 수 있어 접종 시기를 늦춥니다.", "Antibody passed on from the hen. High levels can neutralise live vaccines, so vaccination may be delayed.") },
  field_infection: { term: l("야외감염", "Field infection"), def: l("백신이 아닌 실제 병원체에 감염된 것. 혈청 항체가가 백신으로 설명되지 않게 높으면 의심합니다.", "Infection with a wild pathogen rather than the vaccine; suspected when titres are higher than vaccination explains.") },
  live_inactivated: { term: l("생독·사독", "Live / inactivated"), def: l("생독은 약하게 만든 살아 있는 백신(분무·음수·점안), 사독은 죽인 항원에 오일을 섞은 백신(주사).", "Live vaccines are attenuated living organisms (spray, water, eye drop); inactivated vaccines are killed antigen in oil (injection).") },
  priming: { term: l("기초접종", "Priming"), def: l("사독 전에 같은 질병 생독으로 먼저 면역을 만들어 두는 것. 그래야 사독이 부스팅됩니다.", "Giving a live vaccine of the same disease before the inactivated one so the oil vaccine boosts immunity.") },
  mix_group: { term: l("같이 접종 (묶음)", "Given with (group)"), def: l("같은 날 섞어서 한 번에 하거나 쌍침으로 동시에 놓는 항목끼리 같은 글자(A, B…)를 붙입니다. 함께 움직이고 주사는 한 번으로 셉니다.", "Items mixed together or given at once by double needle on the same day share a letter (A, B…). They move together and count as one injection.") },
  conditional: { term: l("조건부 항목", "Conditional item"), def: l("유행 시처럼 조건이 맞을 때만 하는 접종. 밀린 접종과 알림에서 빠집니다.", "A vaccination given only when its condition applies, e.g. during an outbreak. Not counted as overdue.") },
  window: { term: l("허용 ±일", "Allowed ± days"), def: l("예정일 앞뒤로 이만큼은 밀려도 괜찮다는 범위.", "How many days before or after the due date are still acceptable.") },
  program_version: { term: l("프로그램 버전", "Program version"), def: l("같은 이름 프로그램의 v1, v2…. 계군은 확정된 버전 하나를 적용받고, 일정을 바꾸려면 새 버전을 만듭니다.", "Versions v1, v2… of a program. A flock uses one published version; schedule changes make a new version.") },
  draft: { term: l("초안·확정", "Draft / published"), def: l("초안은 자유롭게 고칠 수 있지만 계군에 적용할 수 없습니다. 확정하면 적용할 수 있고, 그 뒤 일정은 새 버전으로만 바꿉니다.", "Drafts can be edited freely but not applied. Published versions can be applied; later changes need a new version.") },
  lineage: { term: l("계보", "Lineage"), def: l("한 프로그램의 모든 버전과 저장 이력, 복제된 프로그램까지 이어진 기록.", "All versions and save history of a program, including programs forked from it.") },
  signal: { term: l("상황 신호", "Situation signal"), def: l("추천의 근거: 진단 데이터에서 자동으로 잡힌 유행, 수의사가 등록한 상황, 혈청 결과, 농장 특성.", "Evidence for recommendations: outbreaks detected from data, situations entered by vets, serology, and farm traits.") },
  rule_level: { term: l("수준 (위험·확인 필요·참고)", "Level (danger / check / info)"), def: l("위험(고쳐야 함)은 고칠 것, 확인 필요는 의도한 것인지 볼 것, 참고는 알아 두면 좋은 것.", "Danger must be fixed, Check should be confirmed as intended, Info is good to know.") },
  rule_source: { term: l("규칙 출처", "Rule source"), def: l("매뉴얼(접종 매뉴얼 근거), 일반 지식(산란계 백신 일반 원칙), 직접 만듦(사용자가 추가한 규칙).", "Manual (from the vaccination manual), General knowledge (general layer vaccination principles), Custom (added by users).") },
  final_dx: { term: l("최종 진단", "Final diagnosis"), def: l("부검 소견과 검사 결과를 보고 수의사가 정한 질병. 유행 질병 통계에 쓰입니다.", "The disease a vet settles on after necropsy findings and lab results. Used for outbreak statistics.") },
  case_stage: { term: l("부검 진행 단계", "Case stages"), def: l("신고 → 일정 조정 → 부검 예정 → 결과 정리 → 결과 공유 → 최종 진단.", "Report → scheduling → necropsy booked → writing results → results shared → final diagnosis.") },
  moving_avg: { term: l("7일 이동평균", "7-day moving average"), def: l("그날을 포함한 최근 7일 값의 평균. 하루하루의 흔들림을 줄여 흐름을 봅니다.", "The average of the last 7 days including that day; smooths daily noise.") },
  median_band: { term: l("과거 중앙값·범위", "Past median / range"), def: l("같은 일령의 과거 계군 값 가운데 값과 10~90% 범위. 이 계군이 평소보다 좋은지 나쁜지 봅니다.", "The middle value and 10–90% range of past flocks at the same age, to judge whether this flock is better or worse than usual.") },
};

export function findTopic(pathname: string, search: string): HelpTopic | undefined {
  const q = new URLSearchParams(search);
  return HELP.find((t) => t.match?.(pathname, q));
}

export function topicsFor(role: Role): HelpTopic[] {
  return HELP.filter((t) => !t.roles || t.roles.includes(role));
}

export function textOf(t: HelpTopic, en: boolean): string {
  const p = (x?: L) => (x ? (en ? x.en : x.ko) : "");
  return [p(t.title), p(t.summary), ...t.sections.flatMap((s) => [p(s.title), p(s.body), ...(s.steps ?? []).map(p)]), ...(t.tips ?? []).map(p), ...(t.faq ?? []).flatMap((f) => [p(f.q), p(f.a)])]
    .join(" ")
    .toLowerCase();
}
