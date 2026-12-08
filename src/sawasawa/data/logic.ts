// Pure rules the screens share. Each mirrors a database rule so the UI can
// explain it before the database refuses; the database stays the authority.

import { CASE_STATUSES, type CaseStatus, type SscCase } from './types';

export const RR_WINDOW_HOURS = 48;
export const DEFAULT_STOP_TYPES = ['legal_advice', 'referral', 'intervention'];

export interface RapidResponseClock {
  /** A counted first response was recorded. */
  stopped: boolean;
  breached: boolean;
  /** Hours left until 48h (negative once past); null when stopped. */
  hoursLeft: number | null;
  stage: 'ok' | '24h' | '36h' | 'breached' | 'done';
}

/** Mirrors ssc_rr_stopped / ssc_rapid_response_scan. */
export function rapidResponseClock(
  c: Pick<SscCase, 'identified_at' | 'first_response_at' | 'first_response_type' | 'rr_breached_at' | 'status'>,
  now: Date,
  stopTypes: string[] = DEFAULT_STOP_TYPES
): RapidResponseClock {
  const stopped = c.first_response_at !== null && c.first_response_type !== null && stopTypes.includes(c.first_response_type);
  if (stopped || c.status === 'closed' || c.status === 'filed') {
    return { stopped: true, breached: c.rr_breached_at !== null, hoursLeft: null, stage: c.rr_breached_at ? 'breached' : 'done' };
  }
  const elapsed = (now.getTime() - new Date(c.identified_at).getTime()) / 3_600_000;
  const hoursLeft = Math.round((RR_WINDOW_HOURS - elapsed) * 10) / 10;
  const breached = c.rr_breached_at !== null || elapsed >= RR_WINDOW_HOURS;
  const stage = breached ? 'breached' : elapsed >= 36 ? '36h' : elapsed >= 24 ? '24h' : 'ok';
  return { stopped: false, breached, hoursLeft, stage };
}

const rank = (s: CaseStatus) => CASE_STATUSES.indexOf(s);

/** Statuses a case may move to next (mirrors ssc_cases_before_write). */
export function nextStatuses(c: Pick<SscCase, 'status' | 'first_response_at'>): CaseStatus[] {
  if (c.status === 'closed' || c.status === 'filed') return [];
  return CASE_STATUSES.filter((s) => {
    if (rank(s) <= rank(c.status)) return false;
    if (c.status === 'identified' && (s === 'referred' || s === 'follow_up')) return false;
    // responded, referred and follow-up need the first response recorded
    // (the form asks for it when moving to 'responded').
    if ((s === 'referred' || s === 'follow_up') && !c.first_response_at) return false;
    return true;
  });
}

/** Mirrors the backdating rule: more than the grace period back needs a reason. */
export function needsBackdateReason(identifiedAt: Date, now: Date, graceHours = 24): boolean {
  return now.getTime() - identifiedAt.getTime() > graceHours * 3_600_000;
}

export function isFuture(identifiedAt: Date, now: Date): boolean {
  return identifiedAt.getTime() > now.getTime() + 5 * 60_000;
}

/** Monthly date range (YYYY-MM-DD, inclusive) containing `d`. */
export function monthRange(d: Date): { from: string; to: string } {
  const y = d.getFullYear();
  const m = d.getMonth();
  const pad = (n: number) => String(n).padStart(2, '0');
  const last = new Date(y, m + 1, 0).getDate();
  return { from: `${y}-${pad(m + 1)}-01`, to: `${y}-${pad(m + 1)}-${pad(last)}` };
}

/** Quarter (calendar) containing `d`. */
export function quarterRange(d: Date): { from: string; to: string } {
  const y = d.getFullYear();
  const q = Math.floor(d.getMonth() / 3);
  const pad = (n: number) => String(n).padStart(2, '0');
  const endMonth = q * 3 + 3;
  const last = new Date(y, endMonth, 0).getDate();
  return { from: `${y}-${pad(q * 3 + 1)}-01`, to: `${y}-${pad(endMonth)}-${pad(last)}` };
}

/** Programme year: August to July (the 2026–27 workplan). */
export function programmeYearRange(d: Date): { from: string; to: string } {
  const startYear = d.getMonth() >= 7 ? d.getFullYear() : d.getFullYear() - 1;
  return { from: `${startYear}-08-01`, to: `${startYear + 1}-07-31` };
}

export interface ChampionImportRow {
  full_name: string;
  email: string | null;
  phone: string | null;
  sex: string;
  organisation: string;
  district: string | null;
  cohort: string | null;
}

export interface ImportIssue { row: number; message: string }

const SEX_ALIASES: Record<string, string> = {
  f: 'female', female: 'female', m: 'male', male: 'male', intersex: 'intersex', '': 'not_stated', not_stated: 'not_stated',
};

/**
 * Checks rows of the pilot-champion CSV (full_name, email, phone, sex,
 * organisation, district, cohort). Organisation and district names are
 * matched by the caller; this only checks shape.
 */
export function validateChampionRows(rows: Record<string, string>[]): { valid: ChampionImportRow[]; issues: ImportIssue[] } {
  const valid: ChampionImportRow[] = [];
  const issues: ImportIssue[] = [];
  const seenEmails = new Set<string>();
  rows.forEach((raw, i) => {
    const row = i + 2; // header is row 1
    const get = (k: string) => (raw[k] ?? '').trim();
    const name = get('full_name');
    const email = get('email').toLowerCase();
    const sex = SEX_ALIASES[get('sex').toLowerCase()];
    if (name.length < 2 || name.length > 200) return issues.push({ row, message: 'full_name' });
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return issues.push({ row, message: 'email' });
    if (email && seenEmails.has(email)) return issues.push({ row, message: 'duplicate_email' });
    if (!sex) return issues.push({ row, message: 'sex' });
    if (!get('organisation')) return issues.push({ row, message: 'organisation' });
    if (email) seenEmails.add(email);
    valid.push({
      full_name: name, email: email || null, phone: get('phone') || null, sex,
      organisation: get('organisation'), district: get('district') || null, cohort: get('cohort') || null,
    });
  });
  return { valid, issues };
}

/** Days of a training cycle, inclusive. */
export function cycleDays(start: string, end: string): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (d <= last && out.length < 61) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** Mirrors ssc_certification_rule. */
export function meetsCertificationRule(daysPresent: number, totalDays: number, score: number | null, passMark: number): boolean {
  return daysPresent >= totalDays && score !== null && score >= passMark;
}
