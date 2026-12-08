import { createTestDb, seedUser, SSC_MIGRATIONS, type TestDb } from '../harness';

/**
 * Shared Sawa Sawa test world: two partner organisations (A and B), one user
 * for every role in brief §2.1, champions linked to the SSC users, and
 * helpers that create cases the way the app does (survivor first, then case).
 */

export const uid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

export const USERS = {
  sscA: { id: uid(101), email: 'ssc.a@example.org' },
  sscA2: { id: uid(102), email: 'ssc.a2@example.org' },
  sscB: { id: uid(103), email: 'ssc.b@example.org' },
  supervisorA: { id: uid(104), email: 'sup.a@example.org' },
  supervisorB: { id: uid(105), email: 'sup.b@example.org' },
  coordinator: { id: uid(106), email: 'coord@afyanahaki.org' },
  meOfficer: { id: uid(107), email: 'me@afyanahaki.org' },
  programmeOfficer: { id: uid(108), email: 'po@afyanahaki.org' },
  viewer: { id: uid(109), email: 'viewer@example.org' },
  outsider: { id: uid(110), email: 'member@example.org' },
  admin: { id: uid(111), email: 'admin@afyanahaki.org', isAdmin: true },
} as const;

export interface SscWorld {
  t: TestDb;
  orgA: string;
  orgB: string;
  champions: { sscA: string; sscA2: string; sscB: string };
  caseTypeId: string;
}

export const daysAgo = (days: number, from = Date.now()) => new Date(from - days * 86_400_000);
export const hoursAgo = (hours: number, from = Date.now()) => new Date(from - hours * 3_600_000);
export const isoDate = (d: Date) => d.toISOString().slice(0, 10);

export async function grant(t: TestDb, userId: string, role: string, organisationId: string | null = null) {
  await t.asOwner(
    `INSERT INTO core_user_module_roles (user_id, module, role, organisation_id) VALUES ($1, 'sawasawa', $2, $3)`,
    [userId, role, organisationId]
  );
}

export async function createSscWorld(migrations: string[] = SSC_MIGRATIONS): Promise<SscWorld> {
  const t = await createTestDb(migrations);
  for (const u of Object.values(USERS)) await seedUser(t, u);

  const [{ a }] = await t.asOwner<{ a: string }>(`SELECT core_find_organisation('Afya na Haki') AS a`);
  const [{ b }] = await t.asOwner<{ b: string }>(`SELECT core_find_organisation('CEHURD') AS b`);
  if (!a || !b) throw new Error('fixture organisations missing');

  await grant(t, USERS.sscA.id, 'ssc', a);
  await grant(t, USERS.sscA2.id, 'ssc', a);
  await grant(t, USERS.sscB.id, 'ssc', b);
  await grant(t, USERS.supervisorA.id, 'partner_supervisor', a);
  await grant(t, USERS.supervisorB.id, 'partner_supervisor', b);
  await grant(t, USERS.coordinator.id, 'coordinator');
  await grant(t, USERS.meOfficer.id, 'me_officer');
  await grant(t, USERS.programmeOfficer.id, 'programme_officer');
  await grant(t, USERS.viewer.id, 'viewer');

  const champion = async (userId: string, name: string, org: string, sex = 'female') => {
    const [{ id }] = await t.asOwner<{ id: string }>(
      `INSERT INTO ssc_champions (user_id, full_name, organisation_id, sex) VALUES ($1, $2, $3, $4) RETURNING id`,
      [userId, name, org, sex]
    );
    return id;
  };
  const champions = {
    sscA: await champion(USERS.sscA.id, 'Champion A', a),
    sscA2: await champion(USERS.sscA2.id, 'Champion A2', a, 'male'),
    sscB: await champion(USERS.sscB.id, 'Champion B', b),
  };
  const [{ id: caseTypeId }] = await t.asOwner<{ id: string }>(
    `SELECT id FROM ssc_case_types WHERE code = 'sexual_violence'`
  );
  return { t, orgA: a, orgB: b, champions, caseTypeId };
}

let pseudonymCounter = 0;
/** A survivor row as the ssc-survivor Edge Function would store it (ciphertext only). */
export async function seedSurvivor(t: TestDb, organisationId: string): Promise<string> {
  pseudonymCounter += 1;
  const pseudonym = `SV-T${String(pseudonymCounter).padStart(7, '0')}`;
  await t.asOwner(
    `INSERT INTO ssc_private.survivors (pseudonym_id, organisation_id, name_enc) VALUES ($1, $2, 'v1:aXY=:Y3Q=')`,
    [pseudonym, organisationId]
  );
  return pseudonym;
}

export interface CaseInput {
  organisationId: string;
  championId: string;
  identifiedAt?: Date;
  caseTypeId?: string;
  survivorPseudonym?: string;
  sex?: string;
  ageBand?: string;
  /** Insert as this user (RLS applies); default the database owner. */
  asUserId?: string;
}

export async function createCase(w: SscWorld, input: CaseInput): Promise<{ id: string; pseudonym: string }> {
  const pseudonym = input.survivorPseudonym ?? (await seedSurvivor(w.t, input.organisationId));
  const identifiedAt = input.identifiedAt ?? new Date();
  const backdated = Date.now() - identifiedAt.getTime() > 23 * 3_600_000;
  const sql = `INSERT INTO ssc_cases (survivor_pseudonym_id, organisation_id, handling_champion_id, case_type_id,
                 survivor_sex, survivor_age_band, identified_at, backdate_reason)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`;
  const params = [
    pseudonym, input.organisationId, input.championId, input.caseTypeId ?? w.caseTypeId,
    input.sex ?? 'female', input.ageBand ?? '20_24', identifiedAt.toISOString(),
    backdated ? 'Entered after a field visit without network' : null,
  ];
  const rows = input.asUserId
    ? await w.t.asUser<{ id: string }>(input.asUserId, sql, params)
    : await w.t.asOwner<{ id: string }>(sql, params);
  return { id: rows[0].id, pseudonym };
}
