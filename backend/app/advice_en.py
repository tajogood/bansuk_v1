"""기본 조언 규칙의 영어 (화면 언어가 영어일 때). 규칙 code 로 묶고, 컨설팅사가 문구를 고친 규칙은 고친 글 그대로 나간다."""
from __future__ import annotations

import re

from .advice_rules import DEFAULT_RULES

# code: (제목, 이유, 할 일)
EN: dict[str, tuple[str, str, list[str]]] = {
    "sick_combo": ("Disease is suspected. Contact your vet now", "Water and feed are both down and deaths are up. Equipment faults alone rarely look like this.",
                   ["Stop people and tools moving in and out of the house", "Look for drowsy or hunched birds, blue combs and green droppings", "Leave dead birds in place and discuss a necropsy with your vet", "If in doubt, call animal health on 1588-4060"]),
    "ai_mort": ("Deaths are more than double. Report it and contact your vet", "Deaths above twice a house's 7-day average must be reported at once as suspected avian influenza. This count is also outside the house's usual variation.",
                ["Report to animal health on 1588-4060 or 1588-9060", "Close the house and stop people, vehicles and tools", "Check for blue combs or legs, drowsy birds and green droppings", "Contact your vet"]),
    "ai_lay": ("Lay rate dropped suddenly. Check the birds and report if in doubt", "A drop of more than 3% from a house's 7-day average is a reporting criterion for suspected avian influenza. It is also outside the house's usual variation.",
               ["If birds are drowsy, combs are blue or droppings are green, call 1588-4060", "Check whether lights, water or feeders stopped", "Check for a missed collection or a wrong egg count", "If the cause is unclear, contact your vet"]),
    "mort_watch": ("Deaths are twice the 7-day average. Check again for signs", "The number is small and within the house's usual variation, but it meets the reporting criterion of twice the 7-day average.",
                   ["If birds are drowsy, combs are blue or droppings are green, call 1588-4060", "If it rises again tomorrow, contact your vet"]),
    "mort_up": ("More deaths than usual. Find the cause", "Deaths are outside this house's usual range.", ["See whether they cluster in one row or tier", "Consider a necropsy"]),
    "frozen_water": ("Check whether the water line has frozen", "Only water intake fell, on a very cold day. The line or nipples may have frozen overnight.",
                     ["Press the last nipples to see if water comes out", "Check heat tape and insulation", "Check for leaks after it thaws"]),
    "water_only": ("Check the water line first", "Only water is down; feed and deaths are as usual. The water system is more likely than the birds. Feed and eggs soon follow when water falls.",
                   ["Check filters and water pressure", "Measure flow at the last nipple (at least 60 mL a minute for adult hens)", "Check that the meter is working"]),
    "eat_less": ("Birds are eating and drinking less. Check the birds first", "When both fall together it is often disease, stress from vaccination or heat, a change in feed taste or texture, or an equipment fault.",
                 ["Check movement, breathing sounds and droppings", "Check whether the feed was changed recently", "Check whether feeders or drinkers stopped", "If it lasts two days, contact your vet"]),
    "heat_feed": ("Heat is cutting feed intake. Move feeding times", "Above 30℃ hens eat less and drink more. Egg weight and shells suffer first.",
                  ["Feed in the cool of early morning and evening", "Do not run feeders at midday", "Flush water lines in the afternoon to keep water cool"]),
    "feed_only": ("Check the feeders and the feed", "Only feed is down; water is as usual. Look first at feeder faults, a blocked bin or changed feed.",
                  ["See that feeders run to the end", "Check for feed bridging or blockage in the bin", "For a new delivery, check texture, smell and mold"]),
    "water_down": ("Birds drank less than usual. Check the water line and the birds", "A drop in water intake is often the first sign of a serious problem.", ["Check lines, nipples and the meter", "Watch movement and droppings"]),
    "feed_down": ("Birds ate less than usual", "The drop is outside this house's usual range.", ["Check feeders and feed", "Watch movement and droppings"]),
    "water_leak": ("Water use jumped. Look for leaks", "Water rose more than 20% without hot weather. It may be a leak, or birds drinking more because of salt in the feed or gut trouble.",
                   ["Check nipples and joints for leaks and wet floors", "See whether droppings are looser", "Check that the meter reading was entered correctly"]),
    "lay_light": ("Check the light timer first", "Lay rate fell and light hours fell too. Shorter days during lay reduce egg production.", ["Check the timer and any power cuts", "Replace dead bulbs", "Restore the light hours"]),
    "lay_down": ("Lay rate is lower than usual", "The drop is outside this house's usual variation.", ["Check whether lights, water or feeders stopped", "Check ventilation and house temperature", "Check the egg count entry"]),
    "lay_drift": ("Lay rate keeps slipping little by little", "Each day's change is small, but results stay below those of 2 to 6 weeks ago. Look at feed, light, body weight and chronic disease.",
                  ["List what changed recently (feed, light, people)", "Weigh birds", "Discuss antibody tests with your vet"]),
    "lay_under": ("Lay rate is below the reference for this age", "It has stayed below the lower end of the reference for a week. It is not sudden, so look for longer-term causes.",
                  ["Compare with earlier flocks on the Flock comparison screen", "Check feed intake and body weight against the reference"]),
    "light_cut": ("Light hours dropped. Check the timer", "If it was not intended, correct it before lay rate falls.", ["Check the timer and any power cuts", "Check that the recorded light hours are right"]),
    "heat_shell": ("Heat has weakened shells. Collect gently and often", "Panting hens run short of what they need to build shells. Extra calcium helps little; cooling comes first.",
                   ["Raise ventilation and air speed", "Collect eggs more often", "Flush water lines in the afternoon"]),
    "crack_high": ("Too many broken eggs. Check the collection line and shells", "Cracked and broken eggs are usually 1 to 5% and rise with age. This is above that range.",
                   ["Find the row, tier or joint where breaks cluster", "Check belt speed and drops", "If shells are thin, discuss calcium and coarse limestone with your feed company"]),
    "crack_up": ("Broken eggs rose suddenly", "An overnight rise usually points to equipment rather than shells.", ["Find where eggs break on belts, elevators or the grader", "Check whether birds were startled"]),
    "dirty_up": ("More dirty eggs", "Often caused by loose droppings or dirty belts or litter.", ["Clean egg belts and cage floors", "Check droppings"]),
    "house_heat_max": ("House heat is at emergency level. Maximum air and water now", "The combined heat index is in the emergency zone for layers (82 or above). Deaths begin at this level.",
                       ["Run all fans and check that air reaches the birds", "Keep cool water flowing and flush lines", "Keep checking for panting or collapsed birds", "In high humidity stop fogging and increase air speed"]),
    "house_heat": ("The house is hot and humid. Increase air speed", "The combined heat index is in the danger zone for layers (76 to 81).",
                   ["Run all fans and check that air reaches the birds", "Keep cool water available", "In high humidity cut fogging and increase air speed", "Avoid handling birds at midday"]),
    "house_hot": ("The house is hot. See to ventilation and water first", "Hens suffer heat stress when days above 30℃ continue.", ["Check fans and cooling pads", "Feed in early morning and evening", "Refresh water often to keep it cool"]),
    "house_freeze": ("The house fell below freezing. Check heating and water first", "Below 0℃ production falls and water can freeze.", ["Check that water lines are not frozen", "Seal drafts but keep vents open", "Check the heaters"]),
    "house_cold": ("The house is cold. Watch drafts and feed use", "Cold birds eat more to keep warm. Layers do best at 16 to 24℃.", ["Seal drafts but keep ventilating", "Check that feed stock is not falling fast"]),
    "chick_cold_first": ("Chicks are too cold. Raise the temperature now", "They need 33 to 36℃ for the first three days.", ["Check heaters and brooders", "See whether chicks are huddling", "Measure floor temperature too"]),
    "chick_cold": ("Too cold for young birds", "Until six weeks they need about 21℃ even at the lowest.", ["Check the night temperature setting", "See whether they crowd to one side"]),
    "house_damp": ("The house is damp. Ventilate a little more", "In closed winter houses moisture and ammonia build up together. Keep humidity around 70%.", ["Check for condensation and wet manure or litter", "Lengthen minimum ventilation a little", "Check water lines for leaks"]),
    "wx_heat_max": ("Very dangerous heat is days away. Test fans and generator today", "Outdoor air alone will put the layer heat index in the emergency zone (82 or above). A power cut or fan failure can kill many birds within hours.",
                    ["Run the backup generator for real", "Check fan belts, cooling pads and alarms", "Postpone midday vaccination and moves", "Move feeding to early morning and evening"]),
    "wx_heat": ("Heat is coming. Check fans and water ahead", "Outdoor air will put the layer heat index in the danger zone (76 or above).", ["Test fans and cooling pads", "Flush water lines in the afternoon", "Do not feed at midday"]),
    "wx_coldsnap": ("A sharp cold snap is coming. Prepare today", "The morning low is forecast to fall more than 10℃ from the day before to below 3℃ (the criterion used for cold wave advisories).",
                    ["Check heat tape and insulation on water lines", "Seal drafts but keep vents open", "See that birds do not crowd under inlets", "Birds will eat more, so check stock"]),
    "wx_wind": ("Strong wind is forecast. Prepare for a power cut", "Wind at advisory level (50.4 km/h). In a windowless house ventilation stops the moment power fails.", ["Test the backup generator and check fuel", "Secure roof, vent covers and feed bins", "Check the power alarm contacts"]),
    "wx_rain": ("Heavy rain is coming. Check drains and feed bins", "More than 110 mm in a day is forecast (the advisory level is 110 mm in 12 hours).", ["Clear drains and sumps", "Check bin lids and leaks", "Spread lime again after the rain"]),
    "hpai_near": ("Avian influenza was found nearby. Close the farm and disinfect", "Confirmed on a poultry farm in the same city or county within three weeks.",
                  ["Admit only essential people and vehicles and keep a record", "Change boots and disinfect hands at each house", "Spread lime at the entrance again", "Check deaths and eggs twice a day"]),
    "hpai_region": ("Avian influenza was found in your province. Tighten access", "Confirmed on a poultry farm in the same province within three weeks.", ["Check vehicle disinfection and entry records", "Close gaps to wild birds and clear spilled feed"]),
    "withdrawal": ("Eggs from this house must not be shipped yet", "Treatment or the withdrawal period is not over.", ["Keep these eggs apart from other houses", "Tell workers when withdrawal ends"]),
    "cull": ("Break-even is near. Decide when to ship", "At the trend of the last 8 weeks, egg sales will soon not cover feed and other costs.", ["Ask about spent-hen shipment dates", "Match the next placement"]),
    "rec_gap": ("Yesterday's record is empty", "Without it there can be no advice for that house today.", ["Fill in yesterday's figures"]),
    "rec_items": ("A usual field is missing", "When water or feed is missing for a day, problems are harder to spot the next day.", ["Fill in the missing field"]),
    "rec_over100": ("Lay rate is above 100%", "There are more eggs than birds. Some birds may be missing from the count, or eggs left from the day before were included.", ["Check that day's bird and egg counts", "Check whether collection time was different"]),
    "rec_count": ("The bird count does not match the day before", "A wrong count distorts lay rate, feed per bird and mortality.", ["Check for missing deaths, culls or shipments", "If it was a real count, enter it as a manual count"]),
    "rec_same": ("The same number for days. Was it copied?", "It is rare for egg counts to match exactly three days in a row.", ["Correct to the actual count"]),
    "rec_stopped": ("Egg and feed records have stopped", "If the flock was shipped, close it so results and schedules stay right.", ["If shipped, record a spent-hen shipment on the Shipping screen"]),
    "vaccine_late": ("A vaccination date has passed", "If it was done, only the record is missing.", ["If done, record it", "If not, set a new date with your vet"]),
    "vaccine_soon": ("A vaccination is coming up", "Water vaccines need some preparation.", ["Check vaccine quantity and cold storage", "For water vaccines, stop water sanitizer in advance", "Assign the workers"]),
    "weigh_due": ("Time to weigh birds", "Until 30 weeks, weigh more than 100 birds every week on the same day and time.", ["Weigh at least 100 birds one by one", "Record both the average and uniformity"]),
    "weigh_due_old": ("Time to weigh birds", "After 30 weeks, weigh at least once every five weeks.", ["Weigh at least 100 birds one by one"]),
    "light_ready": ("Improve uniformity before adding light", "Add light once birds reach target weight and uniformity passes 85%. Below 80% it is better to wait.", ["Sort small birds and feed them separately", "Reset the date to start adding light"]),
    "weight_low": ("Birds are lighter than the reference", "Birds that start laying light peak lower and do not last.", ["Keep the current richer feed until they reach target", "Check feeding times and feeder space"]),
    "feed_order": ("Order feed", "Stock is below the number of days you set.", ["Confirm the order and delivery date"]),
    "feed_in_missed": ("A feed delivery seems to be missing", "More feed was used than was in stock.", ["Enter the delivery date and amount", "Measure the bin again"]),
    "egg_short": ("More eggs shipped than produced", "Production is missing or a shipment was entered twice.", ["Look for duplicate shipments", "Look for missing production days"]),
    "disinfect": ("No recent disinfection record", "Guidance is to disinfect inside the farm daily and renew lime at the entrance weekly.", ["If done, add it to the biosecurity record", "Spread lime again after rain or snow"]),
    "case_wait": ("A necropsy case is waiting for you", "It cannot move on until you answer.", ["Check the result or question"]),
    "prices": ("Enter prices to see profit", "Only the prices you enter are used; nothing is estimated.", ["Enter the missing prices"]),
    "lay_over_100": ("Lay rate is above 100%. Check collection time or the entry", "", []),
    "mortality_spike": ("Deaths are more than double the usual", "", []), "lay_drop": ("Lay rate is lower than usual", "", []),
    "feed_per_bird_g_drop": ("Feed intake is lower than usual", "", []), "water_l_drop": ("Water use is lower than usual", "", []),
}
SOURCES = {
    "농림축산식품부 고병원성 AI 신고 안내": "MAFRA avian influenza reporting guide", "Hy-Line 기술자료 Understanding Heat Stress in Layers": "Hy-Line technical update: Understanding Heat Stress in Layers",
    "Hy-Line Brown 대안 사육 관리 지침서": "Hy-Line Brown alternative systems management guide", "Hendrix Genetics Layer Vision 25호 (음수·사료 관찰)": "Hendrix Genetics Layer Vision 25",
    "농촌진흥청 축사형태별 핵심관리 포인트 (고온기 가금)": "RDA key management points for poultry in hot weather", "농촌진흥청 겨울철 한파·폭설 대비 사양관리 안내 (8℃ 경계는 현장 상식)": "RDA winter management guide (the 8℃ limit is common practice)",
    "겨울철 가축 사양관리 (닭 적온 16~24℃, 생산성 저하 0℃부터)": "Winter livestock management (hens 16-24℃, production falls below 0℃)", "기상청 특보 발표기준": "KMA weather advisory criteria",
    "H&N 계란 품질 자료 (큰 금이 간 알 1~5%, 주령에 따라 늘어남)": "H&N egg quality guide (large cracks 1-5%, rising with age)", "일반 사양 상식": "Common husbandry practice", "이 농장의 평소 범위": "This farm's usual range",
    "생산일보 점검": "Production record check", "농장이 적은 투약 기록의 휴약 일수": "Withdrawal days in your medication record", "농장이 넣은 단가와 최근 8주 산란율 추세": "Your prices and the last 8 weeks' lay trend",
    "이 계군의 접종 일정": "This flock's vaccination schedule", "농장이 정한 사료 알림 일수": "The feed alert days you set", "농림축산식품부 농장 4단계 소독 요령 (3일은 알림 간격)": "MAFRA 4-step farm disinfection guide (3 days is the reminder interval)",
}

FIELDS = {"최고온도": "High temperature", "최저온도": "Low temperature", "음수": "Water", "사료": "Feed", "산란율": "Lay rate", "폐사": "Deaths", "난중": "Egg weight"}


def texts() -> dict[str, str]:
    out = dict(SOURCES)
    out.update(FIELDS)
    for r in DEFAULT_RULES:
        t, why, todo = EN[r["code"]]
        out[r["title"]] = t
        if why:
            out[r["why"]] = why
        out.update(zip(r["todo"].split("\n"), todo))
    return out


N = r"(-?[\d,]+(?:\.\d+)?)"
# 근거 한 줄의 틀
PATTERNS = [(re.compile(f"^{a}$"), b) for a, b in [
    (rf"(수당 음수|수당 사료) {N}(mL|g) · 예상보다 {N}% 적음\. 예상 {N}(?:mL|g), 이 동의 평소 흔들림 ±{N}%", "{0} {1} {2}, {3}% below the expected {4} {2} (usual variation ±{5}%)"),
    (r"(.+) 외(?: (\d+)개)?", "{0} and more"),
    (r"(.+)에 대비하세요", "Prepare for: {0}"),
    (rf"산란율 {N}%, 지난 7일 평균 {N}%", "Lay rate {0}%, 7-day average {1}%"), (rf"산란율 {N}%", "Lay rate {0}%"),
    (rf"(수당 음수|수당 사료) {N}(mL|g), 지난 7일 평균 {N}(?:mL|g)", "{0} {1} {2}, 7-day average {3} {2}"),
    (rf"폐사 {N}수, 지난 7일 평균 {N}수의 {N}배", "{0} deaths, {2} times the 7-day average of {1}"),
    (rf"(파란·깨진 알|오란) {N}%, 지난 7일 평균 {N}%", "{0} {1}%, 7-day average {2}%"), (rf"(파란·깨진 알|오란) {N}%", "{0} {1}%"),
    (rf"계사 최고 {N}℃", "House high {0}℃"), (rf"계사 최저 {N}℃", "House low {0}℃"), (rf"계사 습도 {N}%", "House humidity {0}%"),
    (rf"계사 {N}℃, 습도 {N}% \(열 스트레스 지수 {N}\)", "House {0}℃, humidity {1}% (heat index {2})"), (rf"그날 바깥 최고 {N}℃", "Outdoor high {0}℃ that day"), (rf"그날 바깥 최저 {N}℃", "Outdoor low {0}℃ that day"),
    (rf"(\d+/\d+) 아침 {N}℃, 전날보다 {N}℃ 낮음", "{1}℃ on the morning of {0}, {2}℃ lower than the day before"), (rf"(오늘|\d+/\d+) 바깥 열 스트레스 지수 {N} 예상", "{0}: outdoor heat index {1} expected"),
    (rf"(오늘|\d+/\d+) 최대 풍속 {N}km/h 예보", "{0}: wind up to {1} km/h forecast"), (rf"(오늘|\d+/\d+) 비 {N}mm 예보", "{0}: {1} mm of rain forecast"),
    (r"(산란율|음수|사료|폐사)(?:는|은) 평소와 같음", "{0} as usual"), (r"(산란율|음수|사료|폐사)·(산란율|음수|사료|폐사)(?:는|은) 평소와 같음", "{0} and {1} as usual"),
    (r"(\d+/\d+) 일보에 빠진 칸: (.+)", "Missing on {0}: {1}"), (rf"{N}일 내리 산란수가 {N}개로 똑같습니다", "The same egg count of {1} for {0} days"),
    (rf"(\d+/\d+) 수수 {N}수, 앞날 수수에서 폐사·도태를 빼면 {N}수", "{1} birds on {0}; {2} expected from the day before"), (r"마지막 기록 (\d+/\d+)", "Last record {0}"), ("기록이 아직 없습니다", "No records yet"),
    (r"마지막 체중 측정 (\d+/\d+)", "Last weighed {0}"), (rf"균일도 {N}%", "Uniformity {0}%"), (r"마지막 소독 기록 (\d+/\d+)", "Last disinfection record {0}"), ("소독 기록이 아직 없습니다", "No disinfection records yet"),
    (rf"부검 {N}건이 농장 확인을 기다립니다", "{0} necropsy cases are waiting for you"), (r"빠진 단가: (.+)", "Missing prices: {0}"), (r"(.+) 휴약 중, (\d+/\d+)까지", "{0} withdrawal until {1}"), (r"(.+) 투약 중, (\d+/\d+)까지", "{0} treatment, withdrawal until {1}"),
    (rf"사료 약 {N}일분 남음 \(재고 {N}kg, 하루 {N}kg\)", "About {0} days of feed left ({1} kg in stock, {2} kg a day)"), (rf"손익분기 산란율 {N}%, 지금 추세 주당 ([+-][\d.]+)%p", "Break-even lay rate {0}%, trend {1} pts a week"),
]]
