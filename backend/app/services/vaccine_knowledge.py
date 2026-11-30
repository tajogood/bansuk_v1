"""알려진 백신·약품의 용법과 특성 (편집하면서 확인하는 참고 정보).

- 항원(질병)×종류(생독·사독…)별 특성·용법·주의, 균주별 보충, 접종 경로별 방법, 종류별 취급·보관.
- 산란계 백신에 널리 알려진 일반 정보다. 용량·휴약기간·보관 조건은 제품 설명서가 우선한다.
- 반석이 제품마다 적은 기본 용량·용법·특성 메모가 있으면 맨 위에 같이 보여 준다.
- 모든 문구는 (한국어, 영어) 쌍.
"""
from __future__ import annotations

from ..models import ProgramItem, Vaccine, VaccineProgram

T = tuple[str, str]

# (질병, 종류) → 특성 traits, 용법 usage, 주의 cautions, 보통 시기 ages(일령 범위, 설명)
ANTIGEN: dict[tuple[str, str], dict] = {
    ("nd", "live"): {
        "traits": [
            ("약독(렌토겐성) 생독: B1·LaSota·Clone 30 등. 호흡기·장관 점막 국소면역과 전신 항체를 함께 만듭니다.",
             "Lentogenic live strains (B1, LaSota, Clone 30). Build local mucosal and systemic immunity."),
            ("LaSota는 B1보다 면역원성과 반응이 강해 부스터에, Clone 30은 반응이 약한 편이라 어린 일령에 씁니다.",
             "LaSota is more immunogenic and reactive than B1 (boosters); Clone 30 is milder (young chicks)."),
            ("면역은 접종 1~2주 뒤 생기며, 모체이행항체가 높으면 일부 중화됩니다.",
             "Immunity develops 1–2 weeks after vaccination; high maternal antibody neutralises part of the dose."),
        ],
        "usage": [
            ("첫 접종은 분무·점안이 고르게 들어갑니다. 이후 부스터는 음수도 됩니다.", "Spray or eye drop for the first dose; boosters can be by drinking water."),
            ("산란기에도 음수 부스터로 점막 면역을 유지합니다.", "Drinking-water boosters maintain mucosal immunity during lay."),
        ],
        "cautions": [
            ("분무 후 호흡기 반응이 생길 수 있고, 마이코플라즈마·IB가 같이 있으면 심해집니다.", "Spray can cause respiratory reactions, worse with mycoplasma or IB present."),
        ],
        "ages": (1, 600, ("1일령부터 산란기까지 반복", "From day 1 and repeated through lay")),
    },
    ("nd", "inactivated"): {
        "traits": [
            ("오일 애주번트 사독. 생독으로 기초면역을 만든 뒤 놓으면 높고 오래가는 HI 항체를 만듭니다.",
             "Oil-adjuvanted inactivated. Given after live priming it gives high, long-lasting HI titres."),
            ("항체는 접종 2~3주 뒤 오릅니다.", "Antibody rises 2–3 weeks after vaccination."),
        ],
        "usage": [("근육 또는 목 피하 주사. 산란 개시 2~4주 전까지 마칩니다.", "IM or neck SC. Finish 2–4 weeks before onset of lay.")],
        "cautions": [("생독 기초접종 없이 놓으면 부스팅이 약합니다.", "Weak boost without live priming.")],
        "ages": (1, 126, ("유행 시 1~9일령, 보통 8~17주령", "Day 1–9 in outbreaks, usually week 8–17")),
    },
    ("ib", "live"): {
        "traits": [
            ("고전형(Mass, H120 등)과 변이형(QX 등, 국내주 K2 등) 생독이 있습니다. 균주가 다르면 방어가 다르므로 고전형+변이형 조합(protectotype)으로 넓힙니다.",
             "Classical (Mass, H120) and variant (QX, Korean K2) live strains. Combining classical and variant strains (protectotype) broadens protection."),
            ("QX형은 어린 일령 감염 시 난관을 망가뜨려 '가짜 산란계'를 만들 수 있어 육성 초기 방어가 중요합니다.",
             "QX infection in young chicks can damage the oviduct (false layers), so early protection matters."),
            ("변이가 잦아 지역 유행주와 맞추는 것이 중요합니다.", "The virus varies a lot; match the strains circulating locally."),
        ],
        "usage": [
            ("분무가 음수보다 방어가 훨씬 좋습니다 (매뉴얼 원칙).", "Spray protects much better than drinking water (manual principle)."),
            ("산란기에는 6~8주 간격 음수 부스터 (매뉴얼: 115일령 이후 1.5~2개월 간격).", "In lay, boost by drinking water every 6–8 weeks (manual: every 1.5–2 months after day 115)."),
        ],
        "cautions": [("APV·ILT 생독과 간섭하므로 간격을 둡니다.", "Interferes with APV and ILT live vaccines; keep them apart.")],
        "ages": (1, 600, ("1일령부터, 육성기 2~3회 + 산란기 정기", "From day 1, 2–3 times in rearing plus routine lay boosters")),
    },
    ("ib", "inactivated"): {
        "traits": [("혼합 오일 사독에 들어가 산란기 난관·산란 방어를 높입니다.", "Part of combined oil vaccines; strengthens oviduct and egg-production protection.")],
        "usage": [("생독 2회 이상 기초접종 후 산란 전에 1~2회.", "1–2 doses before lay after at least two live primings.")],
        "cautions": [("생독 기초접종이 없으면 효과가 크게 떨어집니다.", "Much less effective without live priming.")],
        "ages": (49, 126, ("7~18주령", "Week 7–18")),
    },
    ("ibd", "live"): {
        "traits": [
            ("강도에 따라 약독(mild)·중간독(intermediate)·중간독+(intermediate plus)·Hot. 강할수록 모체이행항체를 잘 뚫지만 F낭 손상·면역억제 위험이 커집니다.",
             "Mild, intermediate, intermediate-plus and hot strains. Stronger strains break through maternal antibody better but risk bursal damage and immunosuppression."),
            ("모체이행항체가 남아 있으면 백신이 중화되므로 접종 시기가 효과를 좌우합니다.", "Residual maternal antibody neutralises the vaccine, so timing decides the result."),
        ],
        "usage": [
            ("입추 때 ELISA 모체항체를 재서 접종 일령을 정합니다 (Deventer 공식: 반감기 산란계 약 5.5일).",
             "Set the vaccination age from placement ELISA maternal titres (Deventer formula; layer half-life about 5.5 days)."),
            ("음수가 기본. 1~2시간 절수 후 2시간 안에 다 먹게 합니다. 보통 2~3회.", "Usually by drinking water after 1–2 h water withdrawal, consumed within 2 h. Usually 2–3 doses."),
        ],
        "cautions": [("유행기에는 모체항체와 관계없이 강한 주를 씁니다 (매뉴얼).", "In outbreaks use a stronger strain regardless of maternal antibody (manual).")],
        "ages": (10, 40, ("14~28일령", "day 14–28")),
    },
    ("ibd", "inactivated"): {
        "traits": [("조기 오일백신(GN·GNI 등): 생독만으로 막기 어려운 유행기에 1~9일령에 놓아 3주령 이후 항체로 40일령 전후 호발기를 막습니다.",
                    "Early oil vaccine (GN, GNI): given day 1–9 during outbreaks so antibody from week 3 covers the peak around day 40.")],
        "usage": [("목 피하 주사 (매뉴얼: 경부피하).", "Neck SC (manual).")],
        "cautions": [("비유행기에는 쓰지 않습니다 (매뉴얼).", "Not used when IBD is not circulating (manual).")],
        "ages": (1, 9, ("1~9일령", "Day 1–9")),
    },
    ("ilt", "live"): {
        "traits": [
            ("계태아 순화(CEO)주는 면역이 강하지만 계군 안에서 돌며 병원성을 되찾을 수 있습니다. 조직배양(TCO)주는 반응이 약합니다.",
             "Chick-embryo-origin (CEO) strains immunise strongly but can spread and regain virulence; tissue-culture-origin (TCO) strains are milder."),
            ("면역은 접종 2~3주 뒤 생깁니다.", "Immunity develops 2–3 weeks after vaccination."),
        ],
        "usage": [
            ("점안이 원칙. 한 마리씩 한 방울 넣고 흡수를 확인합니다.", "Eye drop is the rule: one drop per bird, check it is absorbed."),
            ("접종 3~7일 뒤 가벼운 결막 반응이 정상입니다 (접종 확인).", "A mild conjunctival reaction 3–7 days later is normal (vaccine take)."),
            ("유행하면 26~28일령으로 앞당깁니다 (매뉴얼).", "Bring forward to day 26–28 during outbreaks (manual)."),
        ],
        "cautions": [
            ("음수·분무는 방어가 고르지 않고 역병원성 위험이 있습니다.", "Drinking water or spray gives uneven protection and reversion risk."),
            ("접종 계군과 미접종 계군을 같이 두면 백신주가 퍼집니다.", "The vaccine strain spreads to unvaccinated flocks nearby."),
        ],
        "ages": (21, 112, ("4~16주령, 2회", "week 4–16, two doses")),
    },
    ("fowl_pox", "live"): {
        "traits": [("계두 생독. 피부 증식형과 점막(디프테리아)형을 함께 막습니다.", "Fowl pox live vaccine; protects against cutaneous and diphtheritic forms.")],
        "usage": [
            ("쌍침으로 날개막(익막)을 찌릅니다.", "Wing-web stab with a double needle."),
            ("7~10일 뒤 접종 부위 발두(딱지)를 확인하고, 발두율이 낮으면 재접종합니다 (매뉴얼: 5~10일).", "Check takes at the site 7–10 days later and revaccinate if the take rate is low (manual: 5–10 days)."),
        ],
        "cautions": [("바늘을 자주 바꾸고, 백신이 깃털에 묻지 않게 합니다.", "Change needles often; keep vaccine off the feathers.")],
        "ages": (21, 112, ("4~16주령, 2회 (유행 시 3회)", "week 4–16, two doses (three in outbreaks)")),
    },
    ("ae", "live"): {
        "traits": [("조류뇌척수염 생독. 산란기 감염 시 산란 저하, 종계에서는 병아리 신경증상을 막습니다.", "Avian encephalomyelitis live vaccine; prevents egg drop in lay (and chick nervous signs in breeders).")],
        "usage": [("음수 또는 계두와 섞어 익막천자(AEP).", "Drinking water, or wing web mixed with fowl pox (AEP).")],
        "cautions": [
            ("10주령(70일령) 전에는 모체이행항체 때문에 접종하지 않습니다 (매뉴얼).", "Not before week 10 (day 70) because of maternal antibody (manual)."),
            ("산란 4주 전까지 마칩니다. 산란 중 접종·전파는 산란 저하를 부릅니다.", "Finish 4 weeks before lay; vaccination or spread during lay causes egg drop."),
            ("같은 계사의 다른 일령 계군으로 퍼질 수 있습니다.", "Can spread to other age groups in the same house."),
        ],
        "ages": (70, 112, ("10~16주령", "Week 10–16")),
    },
    ("marek", "vector"): {
        "traits": [("HVT(혈청형 3)·SB-1(2)·CVI988/Rispens(1). 세포결합형은 액체질소 보관.", "HVT (serotype 3), SB-1 (2), CVI988/Rispens (1). Cell-associated vaccines are stored in liquid nitrogen.")],
        "usage": [("부화장 1일령 피하 또는 18일 난내 접종.", "Hatchery: day-old SC or in ovo at day 18.")],
        "cautions": [("면역까지 1~2주 걸리므로 초기 위생·격리가 중요합니다. 해동 후 1~2시간 안에 씁니다.", "Immunity takes 1–2 weeks, so early hygiene and isolation matter. Use within 1–2 h after thawing.")],
        "ages": (0, 1, ("부화장 (1일령)", "Hatchery (day 1)")),
    },
    ("coccidiosis", "live"): {
        "traits": [("약독 또는 비약독 아이메리아 생충란. 깔짚에서 오시스트가 다시 돌며(재순환) 면역이 완성됩니다.", "Attenuated or non-attenuated Eimeria oocysts. Immunity builds as oocysts recycle in the litter.")],
        "usage": [("1~10일령 분무·음수·사료 살포. 평사 육성에 필요합니다 (매뉴얼: 7일령, 반응 약한 백신).", "Day 1–10 by spray, water or feed. Needed for floor rearing (manual: day 7, mild product).")],
        "cautions": [
            ("사료 항콕시듐제(이오노포어 등)를 같이 쓰면 안 됩니다.", "Do not use anticoccidials (e.g. ionophores) in feed at the same time."),
            ("깔짚 습도가 너무 낮거나 높으면 재순환이 안 되거나 반응이 심해집니다. 2~3주 뒤 가벼운 반응은 정상입니다.", "Litter that is too dry or too wet stops recycling or worsens reactions. A mild reaction at 2–3 weeks is normal."),
        ],
        "ages": (1, 14, ("1~10일령", "Day 1–10")),
    },
    ("mg_ms", "live"): {
        "traits": [("MG 생균: TS-11(점안)·6/85(분무)·F주(병원성 높음). 야외주 감염을 막고 대체합니다.", "MG live: TS-11 (eye drop), 6/85 (spray), F strain (more virulent). Prevents and displaces field infection.")],
        "usage": [("매뉴얼: 야외감염 확인 시 ILT 희석액에 섞어 점안.", "Manual: when field infection is confirmed, mix into ILT diluent and give by eye drop.")],
        "cautions": [
            ("항마이코플라즈마제(마크로라이드·테트라사이클린·퀴놀론·티아물린)를 접종 7일 전~3주 뒤에는 쓰지 않습니다. 생균이 죽습니다.",
             "No anti-mycoplasma drugs (macrolides, tetracyclines, quinolones, tiamulin) from 7 days before to 3 weeks after; they kill the vaccine."),
            ("접종 계군은 MG 혈청 양성이 되므로 검사 해석에 주의합니다.", "Vaccinated flocks become MG seropositive; interpret tests accordingly."),
        ],
        "ages": (21, 112, ("육성기 (매뉴얼 28~35일령)", "Rearing (manual: day 28–35)")),
    },
    ("mg_ms", "other"): {
        "traits": [("항생제 예방 투약 (예: 티아물린, 플루레뮤틸린계). 마이코플라즈마에 효과.", "Preventive antibiotic (e.g. tiamulin, a pleuromutilin); active against mycoplasma.")],
        "usage": [("매뉴얼: 입추 MG/MS 모체항체 확인 시 21일령 안에 2회, 각 5일간 음수.", "Manual: if MG/MS maternal antibody is found at placement, two 5-day drinking-water courses before day 21.")],
        "cautions": [
            ("티아물린은 이오노포어 항콕시듐제(모넨신·살리노마이신·나라신)와 함께 쓰면 중독(운동실조·폐사)을 일으킵니다.",
             "Tiamulin with ionophore anticoccidials (monensin, salinomycin, narasin) causes toxicity (ataxia, deaths)."),
            ("MG 생균 접종 앞뒤에는 투약하지 않습니다. 산란계 휴약기간은 제품 라벨을 따릅니다.", "Not around MG live vaccination. Follow the label for egg withdrawal."),
        ],
        "ages": (1, 21, ("21일령 안 (매뉴얼)", "Before day 21 (manual)")),
    },
    ("fowl_typhoid", "live"): {
        "traits": [("가금티푸스 생균 (SG 9R: 거친형 약독주 등). 방어 기간이 수개월이라 산란 전 2회 접종합니다.", "Fowl typhoid live (e.g. SG 9R rough strain). Protection lasts months, so two doses before lay.")],
        "usage": [("근육 또는 피하 주사. 매뉴얼: 1차 40~42일령(CAV 혼합), 2차 115일령(산란 개시 전).", "IM or SC. Manual: 1st at day 40–42 (mixed with CAV), 2nd at day 115 (before lay).")],
        "cautions": [
            ("이미 감염된 계군은 접종 7일 뒤 폐사가 늘 수 있습니다 → 폐사체 SG 검사 (매뉴얼).", "Infected flocks may show more deaths ~7 days later → test carcasses for SG (manual)."),
            ("생균이라 접종 앞뒤 항생제를 피합니다. 접종 후 한동안 평판응집반응 양성이 나와 검사 해석에 주의합니다.", "Live bacteria: avoid antibiotics around vaccination. Plate agglutination stays positive for a while after vaccination."),
        ],
        "ages": (42, 120, ("6주령~산란 전", "Week 6 to before lay")),
    },
    ("ciav", "live"): {
        "traits": [("닭전염성빈혈 생독. 면역억제(빈혈·흉선 위축)를 막습니다.", "Chicken infectious anaemia live vaccine; prevents immunosuppression (anaemia, thymic atrophy).")],
        "usage": [("매뉴얼: CIAV 피해 농장 계군은 가금티푸스 생균과 섞어 주사.", "Manual: for farms with CIAV losses, mixed with fowl typhoid live and injected.")],
        "cautions": [("너무 어린 일령(6주령 전)에는 쓰지 않고, 산란 4주 전까지 마칩니다 (백신주 수직전파 위험).", "Not before week 6; finish 4 weeks before lay (vertical spread of vaccine virus).")],
        "ages": (42, 98, ("6~14주령", "Week 6–14")),
    },
    ("apv", "live"): {
        "traits": [("조류메타뉴모바이러스(A·B형) 생독. 대장균 2차감염(종창·호흡기)과 산란 저하를 줄입니다.", "Avian metapneumovirus (subtype A/B) live; reduces secondary E. coli (swollen head, respiratory) and egg drop.")],
        "usage": [
            ("분무·점안·음수. 매뉴얼: 분무로 바꿔 방어 강화, 28일령(혼합사독 7일 이상 전).", "Spray, eye drop or water. Manual: switch to spray for stronger protection, day 28 (≥7 days before the combined inactivated dose)."),
            ("생독으로 기초면역 후 APV가 든 사독으로 부스팅하면 산란기 방어가 좋습니다.", "Live priming followed by an APV-containing inactivated boost gives the best laying-period protection."),
        ],
        "cautions": [("IB 생독과 간섭하므로 7일 이상 띄우거나 같은 날 놓습니다.", "Interferes with IB live; keep ≥7 days apart or give on the same day.")],
        "ages": (1, 70, ("오일백신 전 (매뉴얼 28일령)", "Before oil vaccines (manual: day 28)")),
    },
    ("apv", "inactivated"): {
        "traits": [("APV가 든 혼합 오일 사독 (예: PABEN-Q·BBENPA-Q). 생독 기초면역을 부스팅합니다.", "Combined oil vaccine containing APV (e.g. PABEN-Q, BBENPA-Q). Boosts live priming.")],
        "usage": [("매뉴얼: APV 위험 시 50~55일령과 105일령에 접종해 부스팅을 극대화.", "Manual: with APV risk give at day 50–55 and 105 to maximise boosting.")],
        "cautions": [],
        "ages": (45, 126, ("7~18주령", "Week 7–18")),
    },
    ("lpai", "inactivated"): {
        "traits": [
            ("저병원성 조류인플루엔자(H9N2) 오일 사독. 국내 유행 계통이 Y439 → Y280 계열로 바뀌어 백신주를 맞추는 것이 중요합니다 (매뉴얼).",
             "Low-pathogenic avian influenza (H9N2) oil vaccine. The Korean lineage shifted from Y439 to Y280, so matching the vaccine strain matters (manual)."),
            ("HI 항체로 방어 수준을 확인합니다.", "Check protection with HI titres."),
        ],
        "usage": [("근육 주사 (가슴근육 가능). Y280 피해 농장은 3회 (매뉴얼: 28·55·105일령).", "IM (breast muscle allowed). Three doses where Y280 losses occurred (manual: day 28, 55, 105).")],
        "cautions": [("Y280은 Y439보다 병원성이 높아 2회로는 방어가 부족할 수 있습니다 (매뉴얼).", "Y280 is more pathogenic than Y439; two doses may not be enough (manual).")],
        "ages": (21, 126, ("3~18주령, 2~3회", "Week 3–18, 2–3 doses")),
    },
    ("eds", "inactivated"): {
        "traits": [("산란저하증(EDS'76, 오리 아데노바이러스) 사독. 연각란·무각란·산란 저하를 막습니다.", "Egg drop syndrome ('76, duck adenovirus) inactivated; prevents soft-shelled, shell-less eggs and egg drop.")],
        "usage": [("산란 전 14~18주령 혼합사독으로 1회 (매뉴얼: 105일령).", "Once at week 14–18 in a combined oil vaccine (manual: day 105).")],
        "cautions": [("산란 개시 뒤 접종은 효과가 떨어집니다. 생략하면 유행 시 피해가 큽니다 (매뉴얼).", "Less effective after lay begins. Skipping it risks heavy losses (manual).")],
        "ages": (84, 126, ("12~18주령", "Week 12–18")),
    },
    ("colibacillosis", "live"): {
        "traits": [("대장균 생균 (유전자 결손 약독주 등). 여러 혈청형에 교차 방어.", "Live E. coli vaccine (e.g. gene-deleted strain); cross-protects several serotypes.")],
        "usage": [("분무 또는 음수. 매뉴얼: 60일령 분무.", "Spray or water. Manual: day 60 by spray.")],
        "cautions": [("생균이라 접종 앞뒤 항생제를 피합니다.", "Live bacteria: avoid antibiotics around vaccination.")],
        "ages": (1, 120, ("1일령~육성기", "Day 1 through rearing")),
    },
}
# 마렉은 생독으로 등록하는 경우도 많다
ANTIGEN[("marek", "live")] = ANTIGEN[("marek", "vector")]

# 균주·제품 이름에 들어 있으면 덧붙이는 정보
STRAIN: list[tuple[str, str, T]] = [
    ("ib", "qx", ("QX(GI-19) 변이형: 국내외 유행 변이주 대응. 어린 일령 난관 손상을 막는 데 중요합니다.", "QX (GI-19) variant: against circulating variant strains; key to preventing early oviduct damage.")),
    ("ib", "k2", ("K2: 국내 분리주 기반 약독 백신으로 국내 유행형 대응에 씁니다.", "K2: attenuated vaccine based on a Korean isolate, used against local strains.")),
    ("ib", "h120", ("H120(Mass형): 고전형, 순한 편이라 어린 일령 기초접종에 씁니다.", "H120 (Mass): classical and mild; used for early priming.")),
    ("nd", "clone", ("Clone 30: LaSota 유래 클론, 반응이 약해 어린 일령에 적합합니다.", "Clone 30: LaSota-derived clone, mild, suits young chicks.")),
    ("nd", "lasota", ("LaSota: 면역원성이 높아 부스터에 주로 씁니다.", "LaSota: highly immunogenic, mainly for boosters.")),
    ("mg_ms", "ts-11", ("TS-11: 점안 접종, 정착과 혈청 반응이 느린 편입니다.", "TS-11: eye drop; colonises and seroconverts slowly.")),
    ("mg_ms", "6/85", ("6/85: 분무 접종, 혈청 반응이 거의 없습니다.", "6/85: spray; produces little serological response.")),
    ("fowl_typhoid", "9r", ("9R: 거친(rough)형 약독 가금티푸스균. 접종 후 평판응집 양성이 한동안 나옵니다.", "9R: rough attenuated S. Gallinarum; plate agglutination positive for a while after vaccination.")),
    ("lpai", "y280", ("Y280: 2020년 이후 국내 유행 계통에 맞춘 백신주 (매뉴얼).", "Y280: vaccine strain matched to the Korean lineage circulating since 2020 (manual).")),
    ("ibd", "gm97", ("GM97: 매뉴얼 프로그램에 쓰인 IBD 생독 (14·24일령 음수).", "GM97: IBD live strain used in the manual program (day 14 and 24, drinking water).")),
]

KIND: dict[str, list[T]] = {
    "live": [
        ("2~8°C 냉장·차광, 얼리지 않습니다.", "Store at 2–8°C away from light; do not freeze."),
        ("녹이거나 희석한 뒤 1~2시간 안에 다 쓰고, 남은 백신은 소독해 버립니다.", "Use within 1–2 h after reconstitution; disinfect and discard leftovers."),
        ("염소·소독제가 든 물이나 기구를 쓰지 않습니다.", "No chlorinated water or disinfectant residue in water or equipment."),
    ],
    "vector": [("세포결합형은 액체질소에 보관하고 해동 후 1~2시간 안에 씁니다.", "Cell-associated vaccines: liquid nitrogen; use within 1–2 h after thawing.")],
    "inactivated": [
        ("2~8°C 보관, 얼면 쓰지 않습니다.", "Store at 2–8°C; do not use if frozen."),
        ("접종 전 실온(15~25°C)으로 데우고 잘 흔듭니다. 차가운 오일은 주사 부위 반응을 키웁니다.", "Warm to room temperature (15–25°C) and shake well; cold oil worsens site reactions."),
        ("사람이 오일 백신에 찔리면 작은 상처라도 바로 병원 치료를 받아야 합니다.", "Accidental self-injection with oil vaccine needs prompt medical attention, however small."),
    ],
    "other": [("약품: 제품 라벨의 용량·투약 기간·휴약기간·병용 금기를 따릅니다.", "Medicines: follow the label for dose, duration, withdrawal and contraindications.")],
}

ROUTE: dict[str, list[T]] = {
    "spray": [
        ("증류수나 염소 없는 물로 희석합니다.", "Dilute in distilled or chlorine-free water."),
        ("1일령은 굵은 입자, 2주령 이후 고운 입자는 깊은 호흡기 반응을 부를 수 있습니다.", "Coarse droplets for day-olds; fine droplets after week 2 can cause deeper respiratory reactions."),
        ("분무하는 동안 환기를 줄이고 조도를 낮추며, 20~30분 뒤 환기를 되돌립니다.", "Reduce ventilation and dim lights while spraying; restore after 20–30 minutes."),
    ],
    "drinking": [
        ("2시간 안에 다 먹을 양으로 물을 잡고, 기온에 따라 1~2시간 절수합니다.", "Prepare water to be consumed within 2 h; withdraw water 1–2 h beforehand depending on temperature."),
        ("탈지분유(2~4 g/L)나 백신 안정제로 염소를 중화합니다.", "Neutralise chlorine with skim milk powder (2–4 g/L) or a vaccine stabiliser."),
        ("니플 라인 끝까지 백신 물이 닿았는지 (색소 안정제) 확인합니다.", "Check that vaccine water reaches the end of every nipple line (dye stabiliser)."),
    ],
    "eye_drop": [("한 마리씩 한 방울, 깜빡여 흡수되는 것을 보고 놓습니다.", "One drop per bird; release after it blinks the drop in.")],
    "nasal": [("한쪽 콧구멍을 막고 다른 쪽에 한 방울.", "Close one nostril and drop into the other.")],
    "wing_web": [("쌍침을 백신에 담가 날개막 혈관·뼈를 피해 찌릅니다. 바늘을 자주 바꾸고 7~10일 뒤 발두를 확인합니다.",
                  "Dip the double needle and stab the wing web avoiding vessels and bone; change needles often and check takes after 7–10 days.")],
    "injection_im": [("가슴근육(용골 옆) 또는 다리 바깥쪽. 혈관·뼈를 피하고 바늘은 500~1,000수마다 바꾸며 자동 주사기 용량을 수시로 점검합니다.",
                      "Breast muscle (beside the keel) or outer thigh; avoid vessels and bone, change needles every 500–1,000 birds and check the automatic syringe dose often.")],
    "injection_sc": [("목 뒤 아래쪽 1/3 피하. 머리 쪽에 너무 가까우면 부종·기형이 생깁니다.", "Lower third of the back of the neck, SC; too close to the head causes swelling and deformity.")],
    "in_ovo": [("부화 18~19일에 난내 접종 (부화장).", "In ovo at day 18–19 of incubation (hatchery).")],
    "other": [("부화장 접종 등: 접종 기록을 받아 둡니다.", "Hatchery vaccination etc.: keep the hatchery's records.")],
}

DISCLAIMER: T = ("산란계 백신의 일반 정보입니다. 용량·휴약기간·보관은 제품 설명서가 우선합니다.",
                 "General layer vaccine information. The product leaflet takes precedence for dose, withdrawal and storage.")


def _pick(t: T, en: bool) -> str:
    return t[1] if en else t[0]


def info(db, v: Vaccine, en: bool = False, route: str | None = None, age: int | None = None) -> dict:
    """백신 하나의 용법·특성. route·age를 주면 그 항목에 맞춘 경로 안내와 보통 시기 비교를 덧붙인다."""
    from .vaccine_rules import dname

    comps = v.components or []
    text = (v.name + " " + " ".join((c.get("strain") or "") for c in comps)).lower()
    sections = []
    ranges = []
    for c in comps:
        d = c.get("disease")
        k = ANTIGEN.get((d, v.kind)) or ANTIGEN.get((d, "live" if v.kind == "vector" else v.kind))
        strain_notes = [_pick(t, en) for dd, key, t in STRAIN if dd == d and key in text]
        if not k and not strain_notes:
            continue
        sec = {
            "disease": d, "label": dname(d), "strain": c.get("strain"),
            "traits": [_pick(t, en) for t in (k or {}).get("traits", [])] + strain_notes,
            "usage": [_pick(t, en) for t in (k or {}).get("usage", [])],
            "cautions": [_pick(t, en) for t in (k or {}).get("cautions", [])],
        }
        if k and k.get("ages"):
            lo, hi, desc = k["ages"]
            sec["typical"] = {"from": lo, "to": hi, "text": _pick(desc, en)}
            ranges.append((d, lo, hi, _pick(desc, en)))
        sections.append(sec)
    r = route or v.route
    timing = None
    if age is not None and ranges:
        out = [x for x in ranges if not (x[1] <= age <= x[2])]
        timing = {"age": age, "ok": not out,
                  "notes": [(f"{dname(d)}: 보통 {desc}" if not en else f"{dname(d)}: usually {desc}") for d, lo, hi, desc in out]}
    # 이 백신을 쓰는 프로그램 (확정·초안)
    used = []
    for it, p in (db.query(ProgramItem, VaccineProgram).join(VaccineProgram, VaccineProgram.id == ProgramItem.program_id)
                  .filter(ProgramItem.vaccine_id == v.id, VaccineProgram.status != "discarded").order_by(VaccineProgram.name, VaccineProgram.version)):
        used.append((p.label, it.age_days))
    by_prog: dict[str, list[int]] = {}
    for lab, a in used:
        by_prog.setdefault(lab, []).append(a)
    return {
        "id": v.id, "name": v.name, "kind": v.kind, "route": v.route, "maker": v.maker,
        "components": comps,
        "bansuk": {"dose": v.dose_default, "usage": v.usage_note, "traits": v.traits_note, "note": v.note},
        "sections": sections,
        "handling": [_pick(t, en) for t in KIND.get(v.kind, [])],
        "route_guide": {"route": r, "steps": [_pick(t, en) for t in ROUTE.get(r or "", [])]},
        "timing": timing,
        "programs": [{"label": k, "ages": sorted(a)} for k, a in list(by_prog.items())[-8:]],
        "known": bool(sections),
        "disclaimer": _pick(DISCLAIMER, en),
    }


def typical_range(diseases: list[str], kind: str | None) -> list[tuple[str, int, int]]:
    out = []
    for d in diseases:
        k = ANTIGEN.get((d, kind or ""))
        if k and k.get("ages"):
            out.append((d, k["ages"][0], k["ages"][1]))
    return out


def typical_dose(kind: str | None, route: str | None, diseases: list[str] | None = None, en: bool = False) -> tuple[str, str] | None:
    """보통 쓰는 1수당 용량 (값, 설명). 제품 설명서가 우선. 약품은 제품마다 달라 비워 둔다."""
    r = route or ""

    def P(v: str, ko: str, eng: str) -> tuple[str, str]:
        return (v.replace("1수분", "1 dose") if en else v, eng if en else ko)

    if kind == "inactivated":
        return P("0.5 mL", "오일 사독 보통 0.5 mL/수 (제품에 따라 0.3~0.5 mL)", "Oil vaccines usually 0.5 mL/bird (0.3–0.5 mL by product)")
    if kind in ("live", "vector"):
        if "marek" in (diseases or []) and r.startswith("injection"):
            return P("0.2 mL", "마렉 피하 주사 보통 0.2 mL/수 (1수분)", "Marek's SC usually 0.2 mL/bird (1 dose)")
        if r == "wing_web":
            return P("1수분", "익막 천자 쌍침 1회 (1수분)", "One double-needle stab (1 dose)")
        if r == "eye_drop":
            return P("1수분", "점안 1방울 (1수분, 약 0.03 mL)", "One drop (1 dose, about 0.03 mL)")
        if r in ("spray", "drinking", "nasal"):
            return P("1수분", "1수당 1수분 (계군 수수만큼 희석)", "1 dose per bird (dilute for the flock size)")
        return P("1수분", "1수당 1수분", "1 dose per bird")
    return None
