// How each queueable entry is sent to the database. The forms call these
// directly when online, and the queue calls the same functions later when
// they were saved offline, so there is one code path. Every write runs with
// the user's own session: row-level security applies exactly as for any
// other write.
//
// Idempotent: the entry's id is made on the phone, so a resend after a lost
// answer hits the primary key (Postgres 23505), which counts as "already
// sent".

import { supabase } from '../../lib/supabase';
import { SscDataError } from '../data/api';
import type { Conflict, QueueItem, QueueKind, Sender } from './queue';
import { upsertConflict } from './queue';

type PgError = { message: string; code?: string } | null;

/** A refusal keeps the database's message, so the form can show it. */
const SendError = SscDataError;

const ok = (error: PgError, allowDuplicate = false) => {
  if (!error) return;
  if (allowDuplicate && error.code === '23505') return;
  throw new SendError(error.message, error.code);
};

/** Device time, only when the entry actually waited in the queue. */
const deviceTime = (item: QueueItem, queued: boolean) => (queued ? item.queuedAt : null);

export interface SessionPayload {
  session: {
    id: string; organisation_id: string; session_date: string; district_id: string | null; location: string | null;
    dialogue_guide_id: string | null; notes: string | null; entity_id: string | null; independent_activity: boolean;
  };
  headcounts: { sex: string; age_band: string; count: number }[];
  facilitatorIds: string[];
}

export interface MeetingPayload {
  meeting: {
    id: string; organisation_id: string; meeting_date: string; district_id: string | null; title: string | null;
    actor_types: string[]; action_points: string | null; entity_id: string | null; independent_activity: boolean;
  };
}

export interface SurveyPayload {
  survey: {
    id: string; organisation_id: string; survey_date: string; district_id: string | null;
    respondent_sex: string; respondent_age_band: string; services: unknown[]; can_explain_access: boolean;
  };
}

export interface AttendancePayload {
  participantId: string; day: string; present: boolean;
  /** The value on screen when the box was ticked (null: no record yet). */
  seen: boolean | null;
  organisationId: string | null;
}

export interface ScorePayload {
  participantId: string; score: number; seen: number | null; organisationId: string | null;
}

/** Another entry of the same organisation, date and district: possibly the same event recorded twice. */
async function duplicateOf(table: 'ssc_sessions' | 'ssc_meetings', dateColumn: string, row: { id: string; organisation_id: string; district_id: string | null }, date: string) {
  let q = supabase.from(table).select('id').eq('organisation_id', row.organisation_id).eq(dateColumn, date).neq('id', row.id).limit(1);
  q = row.district_id ? q.eq('district_id', row.district_id) : q.is('district_id', null);
  const { data } = await q;
  return (data as { id: string }[] | null)?.[0]?.id ?? null;
}

function makeSenders(queued: boolean): Record<QueueKind, Sender> {
  return {
    async session(item) {
      const p = item.payload as unknown as SessionPayload;
      ok((await supabase.from('ssc_sessions').insert({
        ...p.session, attendance_mode: 'headcount', device_recorded_at: deviceTime(item, queued),
      })).error, true);
      if (p.headcounts.length) {
        ok((await supabase.from('ssc_session_headcounts').insert(p.headcounts.map((h) => ({ ...h, session_id: p.session.id })))).error, true);
      }
      if (p.facilitatorIds.length) {
        ok((await supabase.from('ssc_session_facilitators').insert(p.facilitatorIds.map((champion_id) => ({ session_id: p.session.id, champion_id })))).error, true);
      }
      if (!queued) return [];
      const other = await duplicateOf('ssc_sessions', 'session_date', p.session, p.session.session_date);
      return other ? [{ kind: 'possible_duplicate', entityType: 'ssc_sessions', entityId: p.session.id, organisationId: p.session.organisation_id, details: { other_id: other } }] : [];
    },

    async meeting(item) {
      const p = item.payload as unknown as MeetingPayload;
      ok((await supabase.from('ssc_meetings').insert({ ...p.meeting, device_recorded_at: deviceTime(item, queued) })).error, true);
      if (!queued) return [];
      const other = await duplicateOf('ssc_meetings', 'meeting_date', p.meeting, p.meeting.meeting_date);
      return other ? [{ kind: 'possible_duplicate', entityType: 'ssc_meetings', entityId: p.meeting.id, organisationId: p.meeting.organisation_id, details: { other_id: other } }] : [];
    },

    async survey(item) {
      const p = item.payload as unknown as SurveyPayload;
      ok((await supabase.from('ssc_surveys').insert({ ...p.survey, device_recorded_at: deviceTime(item, queued) })).error, true);
      return [];
    },

    async attendance(item) {
      const p = item.payload as unknown as AttendancePayload;
      const conflicts: Conflict[] = [];
      if (queued) {
        const { data, error } = await supabase.from('ssc_training_attendance').select('present')
          .eq('participant_id', p.participantId).eq('day', p.day).maybeSingle();
        ok(error);
        if (upsertConflict(p.seen, (data as { present: boolean } | null)?.present, p.present)) {
          conflicts.push({ kind: 'overwritten', entityType: 'ssc_training_attendance', entityId: `${p.participantId}|${p.day}`, organisationId: p.organisationId, details: { fields: ['present'] } });
        }
      }
      ok((await supabase.from('ssc_training_attendance').upsert(
        { participant_id: p.participantId, day: p.day, present: p.present }, { onConflict: 'participant_id,day' })).error);
      return conflicts;
    },

    async score(item) {
      const p = item.payload as unknown as ScorePayload;
      const conflicts: Conflict[] = [];
      if (queued) {
        const { data, error } = await supabase.from('ssc_assessments').select('score').eq('participant_id', p.participantId).maybeSingle();
        ok(error);
        const current = (data as { score: number | string } | null)?.score;
        if (upsertConflict(p.seen, current === undefined ? undefined : Number(current), p.score)) {
          conflicts.push({ kind: 'overwritten', entityType: 'ssc_assessments', entityId: p.participantId, organisationId: p.organisationId, details: { fields: ['score'] } });
        }
      }
      ok((await supabase.from('ssc_assessments').upsert({ participant_id: p.participantId, score: p.score }, { onConflict: 'participant_id' })).error);
      return conflicts;
    },
  };
}

/** Used by the queue: entries that waited on the phone. */
export const queuedSenders = makeSenders(true);
/** Used by the forms when sending straight away. */
export const directSenders = makeSenders(false);

export async function flagConflict(c: Conflict, item: QueueItem): Promise<void> {
  const { error } = await supabase.rpc('core_flag_sync_conflict', {
    p_module: 'sawasawa', p_organisation_id: c.organisationId, p_entity_type: c.entityType, p_entity_id: c.entityId,
    p_kind: c.kind, p_details: c.details ?? {}, p_device_recorded_at: item.queuedAt,
  });
  if (error) throw new SendError(error.message, error.code);
}
