// Row shapes of the ssc_* tables the screens use. Survivor identity is never
// part of these: it is only ever fetched through the ssc-survivor function.

export const SEXES = ['female', 'male', 'intersex', 'not_stated'] as const;
export const AGE_BANDS = ['under_15', '15_19', '20_24', '25_49', '50_plus', 'not_stated'] as const;
export const CASE_STATUSES = ['identified', 'documented', 'responded', 'referred', 'follow_up', 'closed', 'filed'] as const;
export const RESPONSE_TYPES = ['legal_advice', 'referral', 'intervention'] as const;
export const SERVICE_TYPES = ['health', 'legal', 'psychosocial', 'protection'] as const;
export const FEEDBACK_STATUSES = ['pending', 'received_service', 'declined', 'unreachable'] as const;
export const ACTOR_TYPES = ['local_government', 'health_workers', 'justice_actors', 'community_representatives'] as const;
export const ENTITY_STATUSES = ['informal', 'registered', 'under_mou'] as const;
export const COUNTERPART_TYPES = ['local_government', 'health_facility', 'justice_sector', 'cso_ngo', 'community_leaders', 'private_sector', 'other'] as const;
export const CYCLE_TYPES = ['initial', 'refresher', 'advanced_leadership'] as const;
export const CYCLE_STATUSES = ['planning', 'applications_open', 'shortlisting', 'delivered', 'reported'] as const;
export const WORKPLAN_STATUSES = ['not_started', 'in_progress', 'done', 'delayed', 'cancelled'] as const;

export type Sex = (typeof SEXES)[number];
export type AgeBand = (typeof AGE_BANDS)[number];
export type CaseStatus = (typeof CASE_STATUSES)[number];

export interface Organisation { id: string; name: string; short_name: string | null }
export interface District { id: string; name: string }
export interface CaseType { id: string; code: string; label: string; placeholder: boolean; active: boolean }
export interface Provider {
  id: string; name: string; type: string; district_id: string | null;
  phone: string | null; email: string | null; address: string | null; active: boolean;
}

export interface Champion {
  id: string; user_id: string | null; full_name: string; email: string | null; phone: string | null; sex: Sex;
  organisation_id: string; district_id: string | null; cohort_id: string | null;
  certification_status: 'enrolled' | 'certified' | 'not_certified'; active: boolean; last_activity_at: string | null;
}

export interface SscCase {
  id: string; case_number: string; survivor_pseudonym_id: string; organisation_id: string;
  handling_champion_id: string; district_id: string | null; location: string | null; case_type_id: string;
  survivor_sex: Sex; survivor_age_band: AgeBand; identified_at: string; backdate_reason: string | null;
  documented_at: string | null; first_response_at: string | null; first_response_type: string | null;
  first_service_at: string | null; closed_at: string | null; status: CaseStatus; rr_breached_at: string | null;
  created_at: string;
}

export interface CaseEvent {
  id: string; case_id: string; event_type: string; from_status: string | null; to_status: string | null;
  note: string | null; occurred_at: string;
}

export interface Referral {
  id: string; case_id: string; service_type: string; provider_id: string | null; referral_date: string;
  feedback_status: string; service_received_on: string | null;
}

export interface Completeness {
  case_id: string; documented: boolean; has_referral: boolean; has_follow_up: boolean; closed_or_filed: boolean; complete: boolean;
}

export interface TrainingCycle {
  id: string; title: string; type: string; country_id: string | null; cohort_id: string | null; venue: string | null;
  start_date: string; end_date: string; facilitators: string[]; pass_mark: number; status: string;
}

export interface Participant { id: string; cycle_id: string; champion_id: string }
export interface Attendance { id: string; participant_id: string; day: string; present: boolean }
export interface Assessment { id: string; participant_id: string; score: number }
export interface Certification {
  id: string; participant_id: string; cycle_id: string; champion_id: string; rule_result: boolean;
  status: 'certified' | 'not_certified'; overridden: boolean; override_reason: string | null;
  verification_code: string; certified_at: string | null;
}

export interface Session {
  id: string; organisation_id: string; session_date: string; district_id: string | null; location: string | null;
  dialogue_guide_id: string | null; notes: string | null; attendance_mode: 'headcount' | 'named';
  entity_id: string | null; independent_activity: boolean; created_by_champion_id: string | null;
}

export interface Meeting {
  id: string; organisation_id: string; meeting_date: string; district_id: string | null; title: string | null;
  actor_types: string[]; action_points: string | null; entity_id: string | null; independent_activity: boolean;
}

export interface Survey {
  id: string; organisation_id: string; survey_date: string; district_id: string | null;
  respondent_sex: Sex; respondent_age_band: AgeBand; passed: boolean;
}

export interface Entity { id: string; name: string; organisation_id: string; district_id: string | null; status: string; status_since: string }
export interface Partnership {
  id: string; organisation_id: string; entity_id: string | null; champion_id: string | null; counterpart: string;
  counterpart_type: string; partnership_type: string; start_date: string;
}
export interface Resource {
  id: string; organisation_id: string; entity_id: string; received_on: string; type: string; amount: number;
  currency: string; amount_ugx: number | null; source: string; outside_core_funding: boolean;
}

export interface Plan {
  id: string; organisation_id: string; title: string; period_start: string; period_end: string;
  status: 'draft' | 'submitted' | 'approved' | 'returned'; review_comment: string | null; submitted_at: string | null;
  reviewed_at: string | null;
}
export interface PlanEvent { id: string; plan_id: string; from_status: string | null; to_status: string; comment: string | null; at: string }

export interface WorkplanActivity {
  id: string; code: string; title: string; phase: string; owner: string | null; due_date: string; status: string; notes: string | null;
}

export interface RegistrationRequest {
  id: string; user_id: string; organisation_id: string; full_name: string; phone: string | null;
  district_id: string | null; status: string; review_note: string | null; created_at: string;
}
