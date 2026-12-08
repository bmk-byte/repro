// Sawa Sawa data access. Runs with the user's own session: row-level
// security decides what comes back. Survivor identity goes only through the
// ssc-survivor Edge Function (readSurvivor / createSurvivor).

import { supabase } from '../../lib/supabase';
import type {
  Assessment, Attendance, CaseEvent, CaseType, Certification, Champion, Completeness, District, Entity, Meeting,
  Organisation, Partnership, Participant, Plan, PlanEvent, Provider, Referral, RegistrationRequest, Resource,
  Session, SscCase, Survey, TrainingCycle, WorkplanActivity,
} from './types';

/** Error with the database's message, for showing to the user. */
export class SscDataError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

type Result<T> = { data: T | null; error: { message: string; code?: string } | null };

function unwrap<T>({ data, error }: Result<T>): T {
  if (error) throw new SscDataError(error.message, error.code);
  return data as T;
}

const sb = () => supabase;

// --- Reference data -----------------------------------------------------------
export const listOrganisations = async () =>
  unwrap<Organisation[]>(await sb().from('core_organisations').select('id, name, short_name').eq('active', true).order('name'));
export const listDistricts = async () =>
  unwrap<District[]>(await sb().from('core_districts').select('id, name').eq('active', true).order('name'));
export const listCaseTypes = async () =>
  unwrap<CaseType[]>(await sb().from('ssc_case_types').select('id, code, label, placeholder, active').order('sort_order'));
export const listProviders = async () =>
  unwrap<Provider[]>(await sb().from('ssc_providers').select('id, name, type, district_id, phone, email, address, active').order('name'));
export const saveProvider = async (p: Partial<Provider>) =>
  unwrap(p.id
    ? await sb().from('ssc_providers').update(p).eq('id', p.id)
    : await sb().from('ssc_providers').insert(p));

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const { data, error } = await sb().from('core_settings').select('value').eq('key', `sawasawa.${key}`).maybeSingle();
  if (error || !data) return fallback;
  return (data as { value: T }).value;
}
export const setSetting = async (key: string, value: unknown) =>
  unwrap(await sb().from('core_settings').update({ value }).eq('key', `sawasawa.${key}`).select('key').single());

// --- Champions ------------------------------------------------------------------
export const listChampions = async () =>
  unwrap<Champion[]>(await sb().from('ssc_champions')
    .select('id, user_id, full_name, email, phone, sex, organisation_id, district_id, cohort_id, certification_status, active, last_activity_at')
    .order('full_name'));
export const myChampion = async (userId: string) =>
  unwrap<Champion | null>(await sb().from('ssc_champions')
    .select('id, user_id, full_name, email, phone, sex, organisation_id, district_id, cohort_id, certification_status, active, last_activity_at')
    .eq('user_id', userId).maybeSingle());
/**
 * Up to 10 champion imports per hour per user (check_rate_limit key
 * ssc-champion-import:<user id>). Fails open, like the RePropulse bulk
 * uploads: only an explicit "over the limit" blocks.
 */
export async function championImportAllowed(userId: string): Promise<boolean> {
  const { data, error } = await sb().rpc('check_rate_limit', {
    p_key: `ssc-champion-import:${userId}`, p_max_count: 10, p_window_seconds: 3600,
  });
  return !!error || data !== false;
}
export const insertChampions = async (rows: Partial<Champion>[]) =>
  unwrap(await sb().from('ssc_champions').insert(rows));
export const listCohorts = async () =>
  unwrap<{ id: string; name: string }[]>(await sb().from('ssc_cohorts').select('id, name').order('name'));
export const createCohort = async (name: string) =>
  unwrap<{ id: string }>(await sb().from('ssc_cohorts').insert({ name }).select('id').single());

// --- Registration -------------------------------------------------------------
export const myRegistrationRequests = async (userId: string) =>
  unwrap<RegistrationRequest[]>(await sb().from('ssc_registration_requests').select('*').eq('user_id', userId).order('created_at', { ascending: false }));
export const pendingRegistrations = async () =>
  unwrap<RegistrationRequest[]>(await sb().from('ssc_registration_requests').select('*').eq('status', 'pending').order('created_at'));
export const requestToJoin = async (r: { organisation_id: string; full_name: string; phone?: string; district_id?: string | null }) =>
  unwrap(await sb().from('ssc_registration_requests').insert(r));
export const reviewRegistration = async (id: string, approve: boolean, note?: string) =>
  unwrap(await sb().rpc('ssc_review_registration', { p_request: id, p_approve: approve, p_note: note ?? null }));

// --- Cases --------------------------------------------------------------------
const CASE_COLUMNS = 'id, case_number, survivor_pseudonym_id, organisation_id, handling_champion_id, district_id, location, case_type_id, survivor_sex, survivor_age_band, identified_at, backdate_reason, documented_at, first_response_at, first_response_type, first_service_at, closed_at, status, rr_breached_at, created_at';
export const listCases = async () =>
  unwrap<SscCase[]>(await sb().from('ssc_cases').select(CASE_COLUMNS).order('identified_at', { ascending: false }).limit(500));
export const getCase = async (id: string) =>
  unwrap<SscCase | null>(await sb().from('ssc_cases').select(CASE_COLUMNS).eq('id', id).maybeSingle());
export const createCase = async (c: Partial<SscCase>) =>
  unwrap<{ id: string }>(await sb().from('ssc_cases').insert(c).select('id').single());
export const updateCase = async (id: string, patch: Partial<SscCase>) =>
  unwrap(await sb().from('ssc_cases').update(patch).eq('id', id));
export const caseEvents = async (id: string) =>
  unwrap<CaseEvent[]>(await sb().from('ssc_case_events').select('id, case_id, event_type, from_status, to_status, note, occurred_at').eq('case_id', id).order('occurred_at'));
export const addCaseEvent = async (caseId: string, eventType: 'follow_up' | 'note', note: string, occurredAt?: string) =>
  unwrap(await sb().from('ssc_case_events').insert({ case_id: caseId, event_type: eventType, note: note || null, occurred_at: occurredAt }));
export const caseReferrals = async (id: string) =>
  unwrap<Referral[]>(await sb().from('ssc_referrals').select('id, case_id, service_type, provider_id, referral_date, feedback_status, service_received_on').eq('case_id', id).order('referral_date'));
export const addReferral = async (r: Partial<Referral>) => unwrap(await sb().from('ssc_referrals').insert(r));
export const updateReferral = async (id: string, patch: Partial<Referral>) => unwrap(await sb().from('ssc_referrals').update(patch).eq('id', id));
export const caseCompleteness = async (id: string) =>
  unwrap<Completeness | null>(await sb().from('ssc_case_completeness').select('*').eq('case_id', id).maybeSingle());

// --- Survivor identity (ssc-survivor Edge Function) ---------------------------
export async function createSurvivor(organisationId: string, name: string, contact: string | null): Promise<string> {
  const { data, error } = await sb().functions.invoke('ssc-survivor', { body: { action: 'create', organisationId, name, contact } });
  if (error) throw new SscDataError('survivor_create_failed');
  return (data as { pseudonym: string }).pseudonym;
}
export async function readSurvivor(caseId: string): Promise<{ pseudonym: string; name: string; contact: string | null }> {
  const { data, error } = await sb().functions.invoke('ssc-survivor', { body: { action: 'read', caseId } });
  if (error) throw new SscDataError('survivor_read_failed');
  return data as { pseudonym: string; name: string; contact: string | null };
}

/** One batch of survivor re-encryption after a key rotation. Platform admins only; counts only. */
export interface RekeyResult { version: string; rekeyed: number; failed: number; changed: number; remaining: number }
export async function rekeySurvivors(): Promise<RekeyResult> {
  const { data, error } = await sb().functions.invoke('ssc-survivor', { body: { action: 'rekey' } });
  if (error) throw new SscDataError('survivor_rekey_failed');
  return data as RekeyResult;
}

// --- Engagement ---------------------------------------------------------------
export const listSessions = async () =>
  unwrap<Session[]>(await sb().from('ssc_sessions').select('*').order('session_date', { ascending: false }).limit(300));
export const createSession = async (s: Partial<Session>) =>
  unwrap<{ id: string }>(await sb().from('ssc_sessions').insert(s).select('id').single());
export const addHeadcounts = async (rows: { session_id: string; sex: string; age_band: string; count: number }[]) =>
  unwrap(await sb().from('ssc_session_headcounts').insert(rows));
export const addAttendees = async (rows: { session_id: string; full_name: string; sex: string; age_band: string }[]) =>
  unwrap(await sb().from('ssc_session_attendees').insert(rows));
export const addFacilitators = async (rows: { session_id: string; champion_id: string }[]) =>
  unwrap(await sb().from('ssc_session_facilitators').insert(rows));
export const listGuides = async () =>
  unwrap<{ id: string; title: string }[]>(await sb().from('ssc_dialogue_guides').select('id, title').eq('active', true).order('title'));
export const listMeetings = async () =>
  unwrap<Meeting[]>(await sb().from('ssc_meetings').select('*').order('meeting_date', { ascending: false }).limit(300));
export const createMeeting = async (m: Partial<Meeting>) =>
  unwrap<{ id: string }>(await sb().from('ssc_meetings').insert(m).select('id').single());
export const listSurveys = async () =>
  unwrap<Survey[]>(await sb().from('ssc_surveys').select('id, organisation_id, survey_date, district_id, respondent_sex, respondent_age_band, passed').order('survey_date', { ascending: false }).limit(500));
export const createSurvey = async (s: Record<string, unknown>) => unwrap(await sb().from('ssc_surveys').insert(s));

// --- Training -----------------------------------------------------------------
export const listCycles = async () =>
  unwrap<TrainingCycle[]>(await sb().from('ssc_training_cycles').select('*').order('start_date', { ascending: false }));
export const getCycle = async (id: string) =>
  unwrap<TrainingCycle | null>(await sb().from('ssc_training_cycles').select('*').eq('id', id).maybeSingle());
export const saveCycle = async (c: Partial<TrainingCycle>) =>
  unwrap<{ id: string }>(c.id
    ? await sb().from('ssc_training_cycles').update(c).eq('id', c.id).select('id').single()
    : await sb().from('ssc_training_cycles').insert(c).select('id').single());
export const cycleParticipants = async (cycleId: string) =>
  unwrap<Participant[]>(await sb().from('ssc_training_participants').select('id, cycle_id, champion_id').eq('cycle_id', cycleId));
export const enrol = async (cycleId: string, championId: string) =>
  unwrap(await sb().from('ssc_training_participants').insert({ cycle_id: cycleId, champion_id: championId }));
export const cycleAttendance = async (participantIds: string[]) =>
  participantIds.length === 0 ? [] :
  unwrap<Attendance[]>(await sb().from('ssc_training_attendance').select('id, participant_id, day, present').in('participant_id', participantIds));
export const setAttendance = async (participantId: string, day: string, present: boolean) =>
  unwrap(await sb().from('ssc_training_attendance').upsert({ participant_id: participantId, day, present }, { onConflict: 'participant_id,day' }));
export const cycleAssessments = async (participantIds: string[]) =>
  participantIds.length === 0 ? [] :
  unwrap<Assessment[]>(await sb().from('ssc_assessments').select('id, participant_id, score').in('participant_id', participantIds));
export const setScore = async (participantId: string, score: number) =>
  unwrap(await sb().from('ssc_assessments').upsert({ participant_id: participantId, score }, { onConflict: 'participant_id' }));
export const cycleCertifications = async (cycleId: string) =>
  unwrap<Certification[]>(await sb().from('ssc_certifications').select('*').eq('cycle_id', cycleId));
export const myCertifications = async (championId: string) =>
  unwrap<Certification[]>(await sb().from('ssc_certifications').select('*').eq('champion_id', championId));
export const evaluateCertification = async (cycleId: string) =>
  unwrap<number>(await sb().rpc('ssc_evaluate_certification', { p_cycle: cycleId }));
export const overrideCertification = async (id: string, status: string, reason: string) =>
  unwrap(await sb().rpc('ssc_override_certification', { p_certification: id, p_status: status, p_reason: reason }));
export async function verifyCertificate(code: string) {
  const rows = unwrap<{ full_name: string; cycle_title: string; cycle_type: string; status: string; certified_at: string | null }[]>(
    await sb().rpc('ssc_verify_certificate', { p_code: code }));
  return rows[0] ?? null;
}

// --- Sustainability -----------------------------------------------------------
export const listEntities = async () => unwrap<Entity[]>(await sb().from('ssc_entities').select('*').order('name'));
export const saveEntity = async (e: Partial<Entity>) =>
  unwrap(e.id ? await sb().from('ssc_entities').update(e).eq('id', e.id) : await sb().from('ssc_entities').insert(e));
export const listPartnerships = async () => unwrap<Partnership[]>(await sb().from('ssc_partnerships').select('*').order('start_date', { ascending: false }));
export const createPartnership = async (p: Partial<Partnership>) => unwrap(await sb().from('ssc_partnerships').insert(p));
export const listResources = async () => unwrap<Resource[]>(await sb().from('ssc_resource_mobilisations').select('*').order('received_on', { ascending: false }));
export const createResource = async (r: Partial<Resource>) => unwrap(await sb().from('ssc_resource_mobilisations').insert(r));

// --- Plans and workplan -------------------------------------------------------
export const listPlans = async () => unwrap<Plan[]>(await sb().from('ssc_implementation_plans').select('*').order('period_start', { ascending: false }));
export const createPlan = async (p: Partial<Plan>) => unwrap<{ id: string }>(await sb().from('ssc_implementation_plans').insert(p).select('id').single());
export const updatePlan = async (id: string, patch: Partial<Plan>) => unwrap(await sb().from('ssc_implementation_plans').update(patch).eq('id', id));
export const planEvents = async (id: string) => unwrap<PlanEvent[]>(await sb().from('ssc_plan_events').select('*').eq('plan_id', id).order('at'));
export const reviewPlan = async (id: string, approve: boolean, comment: string) =>
  unwrap(await sb().rpc('ssc_review_plan', { p_plan: id, p_approve: approve, p_comment: comment || null }));
export const listWorkplan = async () => unwrap<WorkplanActivity[]>(await sb().from('ssc_workplan_activities').select('*').order('due_date'));
export const updateWorkplan = async (id: string, patch: Partial<WorkplanActivity>) =>
  unwrap(await sb().from('ssc_workplan_activities').update(patch).eq('id', id));

// --- Activity log and exports ---------------------------------------------------
export const activityLog = async (from: string, to: string) =>
  unwrap<{ at: string; actor_user_id: string | null; organisation_id: string | null; entity_type: string; action: string }[]>(
    await sb().rpc('ssc_activity_log', { p_from: from, p_to: to, p_limit: 500 }));
export const logExport = async (entityType: string, organisationId: string | null, details: Record<string, unknown>) =>
  unwrap(await sb().rpc('core_log_export', { p_module: 'sawasawa', p_organisation_id: organisationId, p_entity_type: entityType, p_details: details }));

// --- Training applications ------------------------------------------------------
export interface Application { id: string; cycle_id: string; champion_id: string; status: string; note: string | null }
export const cycleApplications = async (cycleId: string) =>
  unwrap<Application[]>(await sb().from('ssc_training_applications').select('id, cycle_id, champion_id, status, note').eq('cycle_id', cycleId));
export const applyToCycle = async (cycleId: string, championId: string, note?: string) =>
  unwrap(await sb().from('ssc_training_applications').insert({ cycle_id: cycleId, champion_id: championId, note: note || null }));
export const setApplicationStatus = async (id: string, status: string) =>
  unwrap(await sb().from('ssc_training_applications').update({ status }).eq('id', id));

// --- Offline sync conflicts (core_sync_conflicts) --------------------------------
export interface SyncConflict {
  id: string; organisation_id: string | null; entity_type: string; entity_id: string; kind: 'overwritten' | 'possible_duplicate';
  details: Record<string, unknown>; device_recorded_at: string | null; user_id: string; created_at: string;
}
export const openSyncConflicts = async () =>
  unwrap<SyncConflict[]>(await sb().from('core_sync_conflicts')
    .select('id, organisation_id, entity_type, entity_id, kind, details, device_recorded_at, user_id, created_at')
    .eq('module', 'sawasawa').is('resolved_at', null).order('created_at', { ascending: false }).limit(200));
export const resolveSyncConflict = async (id: string) =>
  unwrap(await sb().rpc('core_resolve_sync_conflict', { p_id: id }));
