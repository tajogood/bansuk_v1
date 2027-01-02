export type Grade = { code: string; label: string };

export type InputConfig = {
  egg_unit: "tray" | "egg";
  eggs_per_tray: number;
  grades: Grade[];
  show_feed: boolean;
  show_water: boolean;
  show_temp: boolean;
  show_humidity: boolean;
  show_light?: boolean;
  show_egg_weight: boolean;
  show_cull: boolean;
  show_out_temp?: boolean;
  show_feed_in?: boolean;
  show_male?: boolean;
  show_floor?: boolean;
};

export type Metrics = {
  total_eggs: number | null;
  lay_rate: number | null;
  feed_per_bird_g: number | null;
  mortality_per_10k: number | null;
};

export type DailyRecord = {
  date: string;
  bird_count: number | null;
  metrics: Metrics;
  [field: string]: unknown;
};

export type Warning = { level: "error" | "warning"; code: string; message: string };

export type HouseView = {
  house: { id: number; name: string; kind: string };
  flock: { id: number; name: string | null; code?: string | null; age_days: number; age_weeks: number } | null;
  record: DailyRecord | null;
  previous: DailyRecord | null;
  expected_start_count: number | null;
  lay_rate_7d_avg: number | null;
  warnings: Warning[];
  empty?: boolean; // 계군이 없는 계사 (출하 뒤 비어 있음)
  editable?: boolean; // 이 계정이 입력할 수 있는지 (동 담당은 맡은 동만, 열람은 없음)
};

export type DayView = {
  farm: { id: number; name: string };
  date: string;
  config: InputConfig;
  houses: HouseView[];
  progress: { done: number; total: number };
};

export type FlockItem = {
  id: number;
  name: string | null;
  placed_on: string;
  status: string;
  program: string | null;
  houses: string[];
  records: number;
};

export type BandPoint = { age: number; target: number | null; median?: number; p10?: number; p90?: number; n?: number };

export type MetricRow = {
  metric: string;
  target: number | null;
  n: number;
  median?: number;
  p10?: number;
  p90?: number;
  rank?: number;
  of?: number;
  higher_is_better?: boolean | null;
};

export type FlockReport = {
  farm: { id: number; name: string; region: string | null };
  flock: {
    id: number;
    name: string | null;
    code?: string | null;
    placed_on: string;
    placed_count: number;
    breed: string | null;
    program: string | null;
    houses: string[];
    status: string;
  };
  baseline: "past" | "all";
  curve: { age_at_50: number | null; peak: number | null; peak_age: number | null; days_over_90: number };
  baseline_curve: { median_age_at_50: number | null; median_peak: number | null };
  band: BandPoint[];
  comparison: {
    age_from: number;
    age_to: number;
    target: Record<string, unknown> | null;
    peer_count: number;
    metrics: MetricRow[];
    grades: { grade: string; label: string; target: number; median: number | null }[];
  } | null;
  data: {
    target_records: number;
    baseline_flocks: number;
    baseline_records: number;
    first_date: string | null;
    last_date: string | null;
    lay_over_limit_days: number;
    fingerprint: string;
  };
  cautions: string[];
  method: { age_base: number; moving_average_days: number; lay_valid_max: number; min_band_flocks: number; peer_min_coverage: number };
  meta: {
    status: "preview" | "issued";
    generated_at?: string;
    report_no?: string;
    issued_at?: string;
    issued_by?: string;
    reviewer_note?: string | null;
    data_changed_since_issue?: boolean;
    issuer?: { name: string | null; address: string | null };
  };
};

export type Dashboard = {
  farm: { id: number; name: string };
  date: string;
  houses: {
    house: { id: number; name: string; kind: string };
    flock: { id: number; name: string | null; code?: string | null; age_weeks: number; age_days?: number; program: string | null } | null;
    daily: { date: string; lay_rate: number | null; mortality: number | null; feed_per_bird_g: number | null; water_l: number | null; bird_count: number | null }[];
    position: { age_days: number; lay_7d: number; past_median: number | null; past_n: number; better_than_pct: number | null } | null;
  }[];
};

export type Farm = { id: number; name: string; region: string | null; group?: { id: number; name: string } | null; test_only?: boolean };
export type PinRule = { kind: "digits6" | "password"; rule: string };

export type SessionUser = {
  id: number;
  name: string;
  role: string;
  role_label: string;
  must_change_pin: boolean;
  pin_rule: PinRule;
  /** 로그인 이메일 */
  email?: string | null;
  /** 예전(휴대폰 번호) 계정: 이메일을 먼저 등록해야 한다 */
  needs_email?: boolean;
};

export type Session = {
  token: string;
  user: SessionUser;
  farms: Farm[];
  consultancy?: { id: number; name: string } | null;
};

// ---------- 반석 관리자 ----------
export type Role = "admin" | "bansuk_vet" | "bansuk_staff" | "lab_researcher" | "farm_owner";
export type AccountStatus = "active" | "temp" | "expired" | "locked" | "inactive";

export type AdminUser = {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  role: Role;
  role_label: string;
  farm_ids: number[];
  status: AccountStatus;
  last_login_at: string | null;
  temp_expires_at: string | null;
  created_at: string | null;
};

export type AdminHouse = { id?: number; name: string; kind: "laying" | "rearing"; active: boolean };

export type FarmConfigIn = {
  egg_unit: "tray" | "egg";
  eggs_per_tray: number;
  grades: string[];
  show_feed: boolean;
  show_water: boolean;
  show_temp: boolean;
  show_humidity: boolean;
  show_light?: boolean;
  show_egg_weight: boolean;
  show_cull: boolean;
  show_out_temp?: boolean;
  show_feed_in?: boolean;
  show_male?: boolean;
  show_floor?: boolean;
};

export type AdminFarm = {
  /** 약칭: 계군번호 앞에 붙는다 */
  code?: string | null;
  id: number;
  name: string;
  region: string | null;
  contract_type: "program" | "test_only";
  active: boolean;
  importer: string | null;
  group?: string | null;
  lat: number | null;
  lng: number | null;
  houses: AdminHouse[];
  accounts: { id: number; name: string }[];
  config: FarmConfigIn | null;
};

export type AuditItem = { at: string | null; actor: string | null; action: string; target: string };

// ---------- 반석 데이터 분석기 ----------
export type AnalysisSource = "production" | "necropsy" | "lab" | "vaccination";
export type AnalysisQuery = {
  source: AnalysisSource;
  disease?: string | null;
  antigen?: string | null;
  metric: string;
  x: string;
  group: string;
  farm_ids: number[];
  flock_ids?: number[];
  house_ids?: number[];
  date_from?: string | null;
  date_to?: string | null;
  age_from?: number | null;
  age_to?: number | null;
  program: "any" | "applied" | "not";
  house_kind: "laying" | "rearing" | "all";
  smooth: boolean;
};

export type Catalog = {
  sources: Record<string, string>;
  metrics: Record<string, { label: string; unit: string }>;
  x_axes: Record<string, string>;
  groups: Record<string, string>;
  events?: Record<string, { label: string; metrics: Record<string, { label: string; unit: string }>; groups: Record<string, string>; x_axes: Record<string, string> }>;
};

export type Series = { key: string; label: string; points: [string | number, number][] };

export type QueryResult = {
  metric: { code: string; label: string; unit: string; note?: string | null };
  x: { code: string; label: string };
  group: { code: string; label: string };
  series: Series[];
  truncated: boolean;
  record_count: number;
};

export type ChartKind = "line" | "bar" | "table";

export type Widget = {
  id: string;
  title: string;
  chart: ChartKind;
  width: 1 | 2;
  query: AnalysisQuery;
  note?: string | null;
};

export type AnalysisDashboard = {
  id: number;
  name: string;
  shared: boolean;
  widgets: Widget[];
  owner: string | null;
  mine: boolean;
  updated_at: string | null;
};

// ---------- 폐사 신고·부검 ----------
export type CaseStatus = "reported" | "scheduling" | "scheduled" | "done" | "shared" | "cancelled";
export type Finding = { organ: string; lesions: string[]; note?: string | null };
export type CaseResult = {
  performed_at: string | null;
  birds_examined: number | null;
  findings: Finding[];
  suspected: string[];
  samples: string[];
  summary: string | null;
  advice: string | null;
  final_diagnosis: string | null;
  final_diseases?: string[];
  diagnosed_at?: string | null;
  internal_note?: string | null;
};
export type CasePhotoItem = {
  id: number;
  stage: "report" | "necropsy";
  thumb: string;
  full: string;
  width: number | null;
  height: number | null;
  taken_at: string | null;
  caption: string | null;
  can_delete: boolean;
};
export type CaseEventItem = {
  id: number;
  at: string | null;
  kind: string;
  data: Record<string, unknown>;
  author: string;
  side: "bansuk" | "farm" | "system";
  mine: boolean;
};
export type NecropsyCase = {
  id: number;
  status: CaseStatus;
  awaiting: "farm" | "bansuk" | null;
  needs_diagnosis?: boolean;
  farm: { id: number; name: string; region: string | null } | null;
  house: { id: number; name: string } | null;
  flock: { id: number; code?: string | null; placed_on: string; age_days: number } | null;
  reported_at: string | null;
  dead_count: number | null;
  onset: string | null;
  symptoms: string[];
  report_note: string | null;
  proposals: { at: string; by: "bansuk" | "farm" }[];
  scheduled_at: string | null;
  vet: { id: number; name: string } | null;
  shared_at: string | null;
  updated_at: string | null;
  result?: CaseResult;
  events?: CaseEventItem[];
  photos?: CasePhotoItem[];
  production?: { date: string; mortality: number | null; lay_rate: number | null }[];
  vets?: { id: number; name: string }[];
  upload?: { saved: number; failed: { name: string; error: string }[] };
};
export type NotificationItem = {
  id: number;
  case_id: number | null;
  kind: string;
  data: Record<string, unknown>;
  at: string | null;
  read: boolean;
};

// ---------- 계군 관리 ----------
export type FlockLoc = { id: number; house_id: number; house: string; kind: string; from: string; to: string | null; start_count: number | null; code?: string | null };
export type ManagedFlock = {
  id: number;
  /** 계군 고유번호 (농장-입추일-동+B/L) */
  code?: string | null;
  name: string | null;
  placed_on: string;
  placed_count: number;
  breed: string | null;
  hatchery: string | null;
  status: "rearing" | "laying" | "closed";
  closed_on: string | null;
  close_reason: "shipped" | "culled" | "other" | null;
  close_note: string | null;
  program: string | null;
  age_days: number;
  current_house: { id: number; name: string; kind: string } | null;
  locations: FlockLoc[];
  bird_count: number | null;
  bird_count_date: string | null;
  records: number;
};
export type FlockBoard = {
  today: string;
  houses: { id: number; name: string; kind: string; flock: ManagedFlock | null }[];
  active: ManagedFlock[];
  closed: ManagedFlock[];
  unlinked_records: number;
};

// ---------- 엑셀 업로드 ----------
export type ImportTotals = { new: number; overwrite: number; unchanged: number; skip_manual: number; skip_house: number; skip_future: number };
export type ImportBatchItem = {
  id: number;
  status: "preview" | "applied" | "reverted" | "discarded";
  filename: string;
  importer: string;
  overwrite_manual: boolean;
  summary: {
    rows?: number;
    period?: [string, string] | null;
    totals?: ImportTotals;
    houses?: { house: string; rows: number; new: number; overwrite: number; unchanged: number; skip_manual: number; first: string | null; last: string | null }[];
    unknown_houses?: { house: string; rows: number }[];
    no_flock?: number;
    months?: string[];
    warnings?: ({ code: string } & Record<string, string | number>)[];
    /** 지난번과 양식이 달라 보일 때 (플랫폼 관리자에게도 알림) */
    format?: { level: "warn" | "error"; items: string[] };
    applied?: { new: number; overwrite: number };
    reverted?: { restored: number; kept: number };
  };
  uploaded_by: string | null;
  uploaded_at: string | null;
  applied_at: string | null;
  reverted_at: string | null;
  reverted_by: string | null;
};

// ---------- 백신 프로그램 ----------
export type VaccineComponent = { disease: string; strain?: string | null };
export type VaccineOffer = { supplier_id: number; supplier?: string; phone?: string | null; active?: boolean; unit: string | null; price: number | null; note: string | null };
export type VaccineItem = {
  id: number; name: string; maker: string | null; kind: string; route: string; components: VaccineComponent[]; note: string | null; active: boolean; offers?: VaccineOffer[];
  dose_default?: string | null; usage_note?: string | null; traits_note?: string | null;
};
export type VaccineInfoSection = { disease: string; label: string; strain: string | null; traits: string[]; usage: string[]; cautions: string[]; typical?: { from: number; to: number; text: string } };
export type VaccineInfo = {
  id: number; name: string; kind: string; route: string; maker: string | null; components: VaccineComponent[];
  memo: { dose: string | null; usage: string | null; traits: string | null; note: string | null };
  sections: VaccineInfoSection[]; handling: string[]; route_guide: { route: string | null; steps: string[] };
  timing: { age: number; ok: boolean; notes: string[] } | null; programs: { label: string; ages: number[] }[];
  known: boolean; disclaimer: string; offers: VaccineOffer[];
};
export type Supplier = { id: number; name: string; contact: string | null; phone: string | null; region: string | null; note: string | null; active: boolean; offers: number };
export type ChangeLog = { rule: string; id?: string; text: string; reason?: string | null; evidence?: string[] };
export type AdviceItem = {
  age_days: number; vaccine_id: number; vaccine: string; kind: string | null; diseases: string[]; route: string | null; default_route: string | null; note: string | null;
  dose?: string | null; mix_group?: string | null; optional?: boolean; condition?: string | null; window_days?: number | null;
};
export type AdviceSignal = { code: string; disease: string | null; level: string; title: string; detail: string; source: "epidemic" | "manual" | "lab" | "profile"; refs: Record<string, unknown>[] };
export type AdviceAction = { type: "add" | "move" | "route" | "replace" | "note" | "remove"; index?: number; age_days?: number; to_age?: number; route?: string; note?: string; vaccine_id?: number; vaccine?: string };
export type AdviceSuggestion = { id: string; rule: string; title: string; reason: string; severity: "high" | "medium" | "info"; action: AdviceAction; evidence: string[]; applicable: boolean; missing_vaccine: string | null };
export type Validation = { code: string; level: "error" | "warn" | "info"; text: string; ages: number[]; rule_id?: number | null; rule?: string | null; source?: string | null };
export type VaccineFit = { vaccine_id: number; status: "good" | "ok" | "off"; reasons: string[]; level: "error" | "warn" | null; dose: string | null; dose_note: string | null };
export type MatchSpec = { diseases?: string[]; kind?: string; keywords?: string[]; min_age?: number; max_age?: number };
export type EngineRule = {
  id: number; code: string; kind: "check" | "suggest" | "setting"; template: string; template_label: string; source: "manual" | "general" | "bansuk"; level: "error" | "warn" | "info";
  enabled: boolean; title: string; title_en: string | null; reason: string | null; reason_en: string | null; params: Record<string, unknown>; sort_order: number;
  builtin: boolean; reviewed_by: string | null; reviewed_at: string | null; review_note: string | null; updated_by: string | null; updated_at: string | null; changes: number; customized: boolean;
};
export type RuleTemplate = { key: string; label: string; help: string; fields: { key: string; type: "match" | "int" | "routes" | "diseases" | "bool"; label: string }[] };
export type EngineRules = {
  checks: EngineRule[]; suggests: EngineRule[]; settings: EngineRule | null; templates: RuleTemplate[];
  setting_fields: { key: string; default: number; label: string }[]; routes: string[]; kinds: string[];
};
export type RuleChange = { id: number; action: "create" | "edit" | "review" | "reset"; fields: string[]; before: Record<string, unknown>; after: Record<string, unknown>; reason: string | null; created_by: string | null; created_at: string | null };
export type RulePreview = { programs: { program_id: number; label: string; status: string; hits: Validation[] }[]; total: number };
export type DiffRow = {
  type: "added" | "removed" | "moved" | "replaced" | "route" | "changed"; age_days: number; vaccine: string; from_age?: number; from?: string | null; to?: string | null;
  fields?: string[]; before?: Record<string, unknown>; after?: Record<string, unknown>;
};
export type AdviceFlock = { id: number; name: string | null; code?: string | null; placed_on: string; placed_count: number; status: string; hatchery: string | null; age_days: number; house: string | null; house_kind: string | null };
export type Advice = {
  context: { as_of: string; today: string; current_age: number | null; farm: { id: number; name: string; region: string | null } | null; flock: AdviceFlock | null; program: { id: number; name: string; version: number; label: string; farm_id: number | null } | null };
  items: AdviceItem[];
  signals: AdviceSignal[];
  suggestions: AdviceSuggestion[];
  validation: Validation[];
};
export type LayStats = { days: number; avg_lay: number; peak7_lay: number | null; first: string; last: string; last_age: number };
export type LineageVersion = {
  id: number; version: number; label: string; active: boolean; status?: string; farm: string | null; created_at: string | null; created_by: string | null;
  ref_date: string | null; description: string | null; change_log: ChangeLog[]; diff: DiffRow[]; items: AdviceItem[]; validation: Validation[]; coverage?: Coverage[];
  flocks: (AdviceFlock & { farm: string | null; from: string; lay: LayStats | null; lay_weeks: Record<string, number>; left_on?: string; use_id?: number; origin?: string })[];
};
export type SignalRow = { id: number; scope: "national" | "region" | "farm"; region: string | null; farm_id: number | null; farm: string | null; disease: string; kind: "outbreak" | "damage" | "risk"; from_date: string; to_date: string | null; note: string | null; created_by: string | null; active: boolean };
export type AutoSignal = { disease: string; count: number; confirmed: number; regions: [string, number][]; farms: number; last: string; trending: boolean };
export type SignalsData = { manual: SignalRow[]; auto: AutoSignal[]; lookback_days: number; farms: { id: number; name: string; region: string | null; flags: string[]; note: string | null }[]; flags: { code: string; label: string }[] };
export type ProgramItemRow = {
  id?: number; age_days: number; vaccine_id: number; vaccine?: string; kind?: string | null; diseases?: string[]; route: string | null; default_route?: string | null; note: string | null;
  dose?: string | null; mix_group?: string | null; optional?: boolean; condition?: string | null; window_days?: number | null;
};
export type Coverage = { disease: string; label: string; live: number; inactivated: number; other: number; ages: number[]; pre_lay: number; in_lay: number; optional: number; required: boolean; missing: boolean };
export type HistoryRow = {
  id: number | null; program_id: number; version: number; label: string; action: string; action_label: string; status: string;
  created_at: string | null; created_by: string | null; reason: string | null; diff: DiffRow[]; meta_changes: { field: string; from: unknown; to: unknown }[];
  source: string | null; item_count: number | null;
};
export type ProgramHistory = { name: string; revisions: HistoryRow[]; forks: { id: number; label: string }[]; versions: { id: number; version: number; label: string; status: string; active: boolean }[] };
export type CompareSide = { label: string; created_at: string | null; items: AdviceItem[]; validation: Validation[]; coverage: Coverage[] };
export type ProgramSummary = {
  id: number; name: string; version: number; label: string; based_on_id: number | null; description: string | null; active: boolean; flocks: number; item_count: number;
  items?: ProgramItemRow[]; farm_id?: number | null; ref_date?: string | null; change_log?: ChangeLog[]; created_at?: string | null;
  status?: "draft" | "published" | "discarded"; revisions?: number; validation?: Validation[]; coverage?: Coverage[];
};
export type ScheduleRow = {
  item_id: number; // 음수면 개별 일정 (planned_id)
  planned_id?: number;
  program: string;
  age_days: number;
  planned: string;
  vaccine: { id: number; name: string; kind: string; components: VaccineComponent[] } | null;
  route: string | null;
  note: string | null;
  dose?: string | null;
  mix_group?: string | null;
  optional?: boolean;
  condition?: string | null;
  status: "done" | "overdue" | "due" | "upcoming" | "optional";
  done: { id: number; date: string; lot: string | null } | null;
};
export type VaccinationRow = { id: number; date: string; vaccine: { id: number; name: string; kind: string } | null; route: string | null; birds: number | null; lot: string | null; program_item_id: number | null; performed_by: string | null; house: string | null; note: string | null };
/** 산란 계군이 물려받은 프로그램: 어느 육성 계군 출신인지 */
export type ProgramOrigin = { how: "manual" | "auto"; flock_id: number | null; code: string | null; farm: string | null; house: string | null; program_id: number; label: string };
export type FlockVaccination = {
  flock: { id: number; name: string | null; code?: string | null; placed_on: string; placed_count: number; status: string; age_days: number; farm: { id: number; name: string } | null; closed_on: string | null };
  current: { program_id: number | null; label: string | null; from: string } | null;
  history: { id: number; program_id: number | null; label: string | null; from: string; to: string | null; reason: string | null; set_by: string | null }[];
  origin: ProgramOrigin | null;
  schedule: ScheduleRow[];
  vaccinations: VaccinationRow[];
  can_edit: boolean;
};
export type DueRow = ScheduleRow & { flock_id: number; farm: { id: number; name: string }; house: string | null; placed_on: string };
export type PlanTarget = {
  farm: { id: number; name: string };
  flocks: { id: number; name: string | null; code?: string | null; house: string | null; house_kind?: string | null; status?: string; placed_on: string; age_days: number; program: string | null }[];
};

// ---------- 질병 검사 결과 ----------
export type LabKind = "pcr" | "serology" | "culture" | "other";
export type LabResultValue = "positive" | "negative" | "suspect" | "na";
export type LabSampleRow = {
  id?: number; sample: string; result: LabResultValue; value?: string | null; control: boolean;
  od?: number | null; sp?: number | null; titer?: number | null; titer_group?: number | null;
  house?: string | null;
};
export type LabHouseRow = { label: string; house_id?: number | null; placed_on: string | null; age_days: number | null };
export type LabForm = "elisa" | "gel" | "qpcr" | "sero_table" | "other" | "culture";
export type ElisaSpec = { cutoff_sp: number | null; cutoff_titer: number | null; op: ">" | ">="; ranges: (number | null)[][] };
/** 겔 사진 위 레인 이름·밴드 크기 표시 (사진 크기에 대한 비율 0~1) */
export type LabImageMarks = { lanes: { label: string; x: number }[]; bands: { label: string; y: number }[] };
export type LabImageItem = { id: number; kind: "gel" | "amp" | "chart" | "photo" | "other"; caption: string | null; width: number | null; height: number | null; source: string; marks?: LabImageMarks | null; url: string; thumb: string };
/** 혈청 분포 등급 (backend sero_grade): 얼마나 모여 있나를 같은 항원 검사들과 견준 순위로 */
export type SeroGrade = {
  antigen: string; n: number; grade: "good" | "normal" | "bad" | null;
  why: "split" | "spread" | "positive" | "few_samples" | "few_ref" | null;
  sd: number | null; pct: number | null; ref_n: number;
  core: { lo: number; hi: number; k: number; n: number; share: number } | null;
  split: { lo: [number, number]; hi: [number, number] } | null;
  expect_neg: boolean; positive?: number;
  cut: [number, number]; // [좋음 상한 %, 나쁨 하한 %]
  basis?: SeroBasis | null;
};
/** 비교 기준: 일령대(all 전체 · w0_4 · w5_16 · w17), 건수, 기간, 계산 시각 */
/** 자동 소견 가이드 */
export type OpinionPast = { text: string; sim: number; support?: number; count?: number; farm: string | null; house?: string | null; date: string | null; file: string | null; mean?: number | null; sd?: number | null; case_id: number };
export type OpinionAntigen = {
  antigen: string; label: string; grade: "good" | "normal" | "bad" | null; expect_neg: boolean; stat: string; past: OpinionPast[];
  features: { n: number; mean: number; sd: number; low_k: number; pos: number; gap: number | null; split: { lo: [number, number]; hi: [number, number] } | null; band: string | null };
  typical: { q1: number; med: number; q3: number; n: number; band: string | null } | null;
  prev: { date: string | null; mean: number; id: number } | null;
  /** 지난 소견 구절을 조건으로 골라 만든 문장 */
  compose?: { text: string; p: number; tags: string[]; clauses: { text: string; topic: string; p: number; uses: number; why: { tag: string; label: string; share: number }[] }[] } | null;
  draft_from?: "past" | "compose" | "stat";
};
export type OpinionGuide = {
  kind: string; draft: string; bank: number; past_ok?: number;
  antigens?: OpinionAntigen[];
  target?: string; positive?: boolean | null; k?: number; n?: number; stat?: string; past?: OpinionPast[];
};
export type SeroBasis = { band: string; n: number; from: string | null; to: string | null; computed_at: string | null };
export type SeroCut = { lo: number; hi: number; rows: number; basis?: SeroBasis | null };
export type SeroEval = { grades: SeroGrade[]; cuts: Record<string, SeroCut>; frozen: boolean; frozen_on?: string };
export type SeroBaselineRow = { level: "test" | "row"; band: string; n: number; lo: number; hi: number; current: boolean; from: string | null; to: string | null; computed_at: string | null };
export type SeroRow = { id?: number; antigen: string; group_label: string | null; layer?: string | null; position?: "front" | "back" | null; counts: number[]; n?: number; mean?: number | null };
export type LabStatus = "requested" | "draft" | "ready" | "issued";
export type LabOrigin = "managed" | "test_only" | "client";
export type LabBrief = {
  id: number;
  report_no: string | null;
  kind: LabKind;
  status: LabStatus;
  farm_id: number | null;
  farm: string;
  client_id?: number | null;
  client?: string;
  project_id?: number | null;
  project?: string;
  origin?: LabOrigin;
  order_id?: number | null;
  due_on?: string | null;
  epi_share?: boolean | null;
  house_id: number | null;
  house: string;
  flock_id: number | null;
  /** 계군 고유번호 (계사가 여럿이면 ', '로 이음) */
  flock_code?: string | null;
  /** 이 채취일까지 같은 계군의 같은 검사를 몇 번 했는지 (2부터 누적이 성적서에 실린다) */
  cum?: number;
  case_id: number | null;
  sampled_on: string | null;
  requested_on?: string | null;
  issued_on: string | null;
  age_days: number | null;
  method: string | null;
  target: string | null;
  disease: string | null;
  antigens: string[];
  positive: boolean | null;
  title: string | null;
  form: LabForm | null;
  farm_label: string | null;
  house_label: string | null;
  /** 검색어가 내용에서 찾아진 곳 (목록에 한 줄) */
  hit?: { where: string; text: string; word: string } | null;
};
export type LabEpi = { share: boolean | null; sido: string | null; sigungu: string | null; place: string | null; species: string | null; note: string | null; at: string | null; by: string | null };
export type LabDetail = LabBrief & {
  letterhead?: LabLetterhead | null;
  requester: string | null;
  requested_on: string | null;
  opinion: string | null;
  source: string;
  can_edit: boolean;
  can_issue?: boolean;
  /** 소견 쓰기·발행본 바로 고치기 (대표·운영팀장·수의사) */
  can_opinion?: boolean;
  is_staff?: boolean;
  client_info?: LabClientRow | null;
  order?: { id: number; order_no: string | null; received_on: string | null; species: string | null; samples: { kind: string; count: number | null }[]; note: string | null } | null;
  epi?: LabEpi | null;
  placed_on: string | null;
  house_rows?: LabHouseRow[];
  placed_text?: string | null;
  age_text?: string | null;
  head_count: number | null;
  status_note: string | null;
  elisa: ElisaSpec | null;
  file_name: string | null;
  has_file: boolean;
  sheet: string | null;
  images: LabImageItem[];
  samples: LabSampleRow[];
  sero: SeroRow[];
  /** 혈청 분포 등급·줄 색 기준. 발행본은 발행 때 고정 (frozen) */
  sero_eval?: SeroEval | null;
  case: { id: number; status: string; final_diagnosis: string | null; suspected: string[]; final_diseases?: string[] } | null;
};
export type LabIn = {
  kind: LabKind;
  farm_id: number | null;
  client_id?: number | null;
  project_id?: number | null;
  house_id: number | null;
  case_id: number | null;
  report_no: string | null;
  requester: string | null;
  requested_on: string | null;
  sampled_on: string | null;
  age_days: number | null;
  method: string | null;
  target: string | null;
  disease: string | null;
  opinion: string | null;
  title?: string | null;
  form?: LabForm | null;
  issued_on?: string | null;
  placed_on?: string | null;
  head_count?: number | null;
  status_note?: string | null;
  farm_label?: string | null;
  house_label?: string | null;
  elisa?: ElisaSpec | null;
  samples: LabSampleRow[];
  sero: SeroRow[];
  house_rows?: LabHouseRow[];
  placed_text?: string | null;
  age_text?: string | null;
};
export type LabPreviewItem = {
  index: number; file: string; sheet: string | null; title: string | null; form: LabForm | null; kind: LabKind; report_no: string | null;
  farm_label: string | null; house_label: string | null; farm_id: number | null; house_id: number | null; farm_candidates: { id: number; name: string }[];
  sampled_on: string | null; issued_on: string | null; age_days: number | null; method: string | null; target: string | null; disease: string | null;
  samples: number; positives: string[]; sero: number; opinion: string | null; warnings: string[];
  antigens?: string[]; layers?: string[]; has_position?: boolean;
  images: { kind: string; thumb: string | null }[]; duplicate: { id: number; status: "draft" | "issued" } | null;
};
export type LabPreview = { token: string; items: LabPreviewItem[]; errors: { file: string; error: string }[]; farms: { id: number; name: string; houses: { id: number; name: string }[] }[] };
export type TiterPoint = { submission_id: number; sampled_on: string | null; age_days: number | null; group_label: string | null; layer?: string | null; position?: "front" | "back" | null; mean: number | null; n: number; counts: number[] };
/** 계사 단면의 칸: 층(null 층 구분 없음) × 앞·뒤 */
export type SpreadCell = { level: number | null; position: "front" | "back" | null; mean: number; n: number };
export type SpreadDate = { sampled_on: string; age_days: number | null; all: number | null; front: number | null; back: number | null; n_front: number; n_back: number; gap: number | null;
  cells: SpreadCell[]; diag: { from_level: number; to_level: number; near: number; far: number; gap: number } | null; counts: number[]; n: number; submission_id: number | null;
  layers: { layer: string; front: number | null; back: number | null; all: number | null }[] };
export type SpreadAntigen = { antigen: string; dates: SpreadDate[]; notes: { level: "warn" | "info"; sampled_on: string; kind: string; text: string }[];
  reach?: { diag: boolean; near_on: string; near_age: number | null; far_on: string | null; far_age: number | null; days: number | null } | null };
export type LabTestLine = { key: string; kind: LabKind; target: string; points: { submission_id: number; report_no: string | null; sampled_on: string | null; age_days: number | null; n: number; positive: number; suspect: number; ct: number | null }[] };
/** 한 계군의 누적 검사 */
export type FlockHistoryData = { codes: string[]; placed_on: string | null; n: number; wrong_date: number; held: number; waiting: number; series: TiterSeries[]; spread: SpreadAntigen[]; tests: LabTestLine[] };
export type TiterSeries = { antigen: string; points: TiterPoint[] };
/** 혈청 패턴의 검사 하나 (성적서 × 항원, 층·앞뒤 줄을 합친 분포) */
export type SeroTest = {
  /** 농장(또는 기관) 열쇠와 대표 이름. farm은 성적서에 적힌 표기 */
  who: string; who_name: string; flock: string | null;
  sid: number; antigen: string; farm: string; house: string | null; origin: "managed" | "test_only" | "client";
  sampled_on: string | null; age_days: number | null; status: string;
  counts: number[]; n: number; mean: number | null; sd: number | null; cv: number | null; neg: number | null;
  grade: SeroGrade;
  front: { mean: number | null; n: number } | null; back: { mean: number | null; n: number } | null;
  layers: { layer: string; mean: number | null; n: number }[];
};

// ---------- 최근 유행 질병 ----------
export type EpidemicDisease = {
  disease: string;
  count: number;
  own?: number;
  confirmed: number;
  farms: number;
  recent: number;
  previous: number;
  regions: { region: string; count: number }[];
  weekly: number[];
  last: string | null;
};
export type Epidemic = {
  from: string;
  to: string;
  days: number;
  region: string | null;
  weeks: string[];
  total: number;
  own_total?: number;
  farms: number;
  confirmed: number;
  diseases: EpidemicDisease[];
  regions: { region: string; count: number; top: { disease: string; count: number }[] }[];
  recent: { date: string; disease: string; region: string; source: "necropsy" | "lab" | "both"; confirmed: boolean; other?: boolean; farm?: string; farm_id?: number; case_id?: number | null; lab_id?: number | null }[];
  all_regions: string[];
  map: {
    farm_id?: number | null;
    farm?: string;
    other?: boolean;
    client?: string;
    region: string;
    lat: number;
    lng: number;
    approx: boolean;
    count: number;
    confirmed?: number;
    last?: string | null;
    top: { disease: string; count: number }[];
  }[];
  show_farms: boolean;
};

// ---------- 주변 발생 (나라 공식 + 다른 컨설팅사) ----------
export type Near = "sigungu" | "sido" | null;
export type OfficialOutbreakRow = { id: number; date: string; disease: string | null; disease_name: string; species: string | null;
  place: string | null; sido: string | null; sigungu: string | null; heads: number | null; agency: string | null; ceased_on: string | null;
  near: Near; notifiable: boolean; farms?: string[] };
export type SharedOutbreakRow = { date: string; disease: string; disease_name: string; sido: string | null; sigungu: string | null;
  confirmed: boolean; source: string; near: Near; notifiable: boolean; farms?: string[] };
export type OutbreaksAround = {
  days: number; from: string; to: string;
  official_configured: boolean; official_synced_at: string | null; official_error: string | null;
  official: OfficialOutbreakRow[]; shared: SharedOutbreakRow[];
  summary: { official: number; official_near: number; official_sigungu: number; official_diseases: { name: string; count: number }[];
    shared: number; shared_near: number; shared_sigungu: number };
};

// ---------- 부검 사진 태깅 ----------
export type Pt = [number, number];
export type PhotoRegionItem = {
  id?: number;
  key?: string; // 화면에서만 쓰는 임시 키
  organ: string;
  lesions: string[];
  points: Pt[];
  source?: "manual" | "auto" | "import";
  status: "suggested" | "confirmed";
  score?: number | null;
  kind?: "organ" | "finding"; // finding: 장기 위에서 눈에 띄는 색·형태 부위
  label?: string | null; // 자유 이름 (예: 구강점막, 적색분지선군)
  parent_key?: string | null; // finding 이 놓인 장기 영역의 key
  condition?: "normal" | "abnormal" | null; // 장기 영역의 정상·비정상 (판단 전이면 null)
};
export type PhotoDataset = {
  name?: string; source_group?: string | null; scene_link?: string | null; split?: string | null; coverage?: string | null;
  filename_hints?: string[]; files?: string[]; vet_verified?: boolean;
};
export type LabelPhotoBrief = {
  id: number;
  thumb: string;
  case_id: number | null;
  source: "case" | "archive";
  farm: string;
  date: string | null;
  status: "todo" | "done" | "skip";
  regions: number;
  suggested: number;
  diseases: string[];
  normal: boolean;
  ext_id?: string | null;
};
export type LabelPhoto = {
  id: number;
  url: string;
  width: number | null;
  height: number | null;
  source: string;
  date: string | null;
  status: "todo" | "done" | "skip";
  diseases: string[];
  normal: boolean;
  note: string | null;
  farm: string;
  house: string;
  case: { id: number; suspected: string[]; final_diagnosis: string | null; final_diseases?: string[]; summary: string | null; findings: { organ: string; lesions: string[] }[] } | null;
  regions: PhotoRegionItem[];
  ext_id?: string | null;
  observation?: string | null;
  limitations?: string | null;
  dataset?: PhotoDataset | null;
  label_suggestions?: { organ: string[]; finding: string[] };
  auto_model: string | null;
  prev_id: number | null;
  next_id: number | null;
};
export type LabelSummary = {
  total: number;
  todo: number;
  done: number;
  skip: number;
  suggested: number;
  organs: { organ: string; count: number; normal?: number; abnormal?: number; unknown?: number }[];
  target_per_organ: number;
  diseases: { disease: string; count: number }[];
  normal: number;
  model: { enabled: boolean; version: string | null; classes: string[] };
};

// ---------- 검사 접수함 ----------
export type DueState = "late" | "today" | "upcoming" | "none" | "ready" | "done";
export type LabOrderTest = { id: number; kind: LabKind; target: string | null; report_no: string | null; status: LabStatus; due_on: string | null; has_rows: boolean };
export type LabFarmHouse = {
  id: number; name: string; kind: string; focus: boolean;
  flock: { id: number; name: string | null; code?: string | null; placed_on: string; age_days: number; breed: string | null; placed_count: number; status: string;
    last_vaccination: { name: string; date: string; age_days: number } | null } | null;
};
export type LabFarmInfo = {
  id: number; name: string; region: string | null; address: string | null; owner_name: string | null; phone: string | null;
  contract_type: string; note: string | null; houses: LabFarmHouse[];
  last_sero: { id: number; sampled_on: string | null; age_days: number | null; means: { antigen: string; label: string; mean: number }[] } | null;
  last_tested?: string | null; open_tests?: number;
};
export type LabOrderRow = {
  id: number; order_no: string | null; origin: LabOrigin; farm_id: number | null; farm: string | null; house_id: number | null; house: string | null; flock_code?: string | null;
  client_id: number | null; client: string | null; project_id: number | null; project: string | null; species: string | null;
  received_on: string; sampled_on: string | null; age_days: number | null; samples: { kind: string; count: number | null }[]; samples_text: string;
  note: string | null; requested_by: string | null; due_on: string | null; due_manual: boolean;
  stage: "requested" | "entering" | "ready" | "issued"; due: { state: DueState; days: number | null };
  tests: LabOrderTest[]; done: number;
};
export type LabOrderDetail = LabOrderRow & { placed_on: string | null; can_order: boolean; farm_info: LabFarmInfo | null; client_info: LabClientRow | null };
export type LabOrderCounts = { late: number; today: number; week: number; none: number; open: number; ready: number; issued_month: number };
export type LabClientKind = "institute" | "company" | "hatchery" | "person" | "other";
export type LabClientRow = {
  id: number; name: string; kind: LabClientKind; aliases?: string[]; contact: string | null; phone: string | null; email: string | null;
  sido: string | null; sigungu: string | null; address: string | null; note?: string | null; active?: boolean; reports?: number;
};
export type LabProjectRow = {
  id: number; name: string; code: string | null; client_id: number | null; client: string | null; starts_on: string | null; ends_on: string | null;
  manager: string | null; note: string | null; active: boolean; reports: number;
};
export type LabTurnaroundRow = { id?: number; kind: LabKind; target: string | null; days: number };
/** 성적서 아래쪽 발행 기관 정보 (로고·직인은 서명된 그림 주소) */
export type LabLetterhead = {
  name: string | null; name_en: string | null; address: string | null; contact: string | null; note: string | null;
  logo: string | null; stamp: string | null;
};
export type LabTarget = { kind: LabKind; target: string; method: string | null; disease: string | null; n: number };
export type LabOrderIn = {
  farm_id: number | null; client_id: number | null; house_id: number | null; house_label: string | null; project_id: number | null;
  species: string | null; received_on: string | null; sampled_on: string | null; age_days: number | null; placed_on: string | null;
  samples: { kind: string; count: number | null }[]; note: string | null; due_on: string | null;
  tests: { kind: LabKind; target: string; method?: string | null; disease?: string | null }[];
  no_flock?: boolean;
};
export type LabNumbering = { prefix: string; pcr: string; serology: string; culture: string; other: string };

// ---------- 소견 엔진 ----------
export type OeKind = { cases: number; report: number; file: number; with_features: number; years: Record<string, number>; antigens: Record<string, number> };
export type OeEval = {
  serology: { units: number; hit3?: number | null; baseline3?: number | null; top1_similarity?: number | null; by_antigen?: Record<string, { hit3: number; n: number }> };
  pcr: { units: number; hit1?: number | null; hit3?: number | null };
  culture: { units: number; hit1?: number | null; hit3?: number | null };
  rule: { hit: number };
  compose?: { units: number; f1: number | null; baseline_f1: number | null; families: number; clauses: number };
};
export type OePhraseFam = {
  id: number; text: string; topic: string; topic_name: string; count: number; forms: string[]; antigens: string[]; excluded: boolean;
  conditions: { tag: string; label: string; share: number; lift: number }[];
};
export type OeSummary = { kinds: Record<string, OeKind>; total: number; excluded: number; eval: OeEval };
export type OePhrase = {
  antigen: string | null; text: string; count: number; last: string | null; sources: string[]; mean: [number, number] | null; sd: [number, number] | null;
  excluded: boolean; examples: { case_id: number; farm: string | null; house: string | null; date: string | null; file: string | null; sheet: string | null; text: string }[];
};
export type OeCase = { id: number; kind: string; source: string; submission_id: number | null; farm: string | null; house: string | null; date: string | null; file: string | null; sheet: string | null; target: string | null; positive: boolean | null; opinion: string; has_features: boolean; antigens: string[] };
