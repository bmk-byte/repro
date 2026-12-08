import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

/**
 * In-memory Postgres for database tests: real Postgres (PGlite, compiled to
 * WebAssembly), so row-level security, triggers, SECURITY DEFINER and role
 * switching behave exactly as on Supabase. No Docker needed, so these run in
 * the normal `npm test` and in CI.
 *
 * Each test database starts from supabase/tests/stubs/legacy_stubs.sql (the
 * parts of the live schema the tests touch) and then applies the real
 * migration files under test, unchanged.
 *
 * Test files using this must run in Node, not jsdom:
 *   // @vitest-environment node
 */

const root = resolve(__dirname, '../../..');
const read = (relativePath: string) => readFileSync(resolve(root, relativePath), 'utf8');

export interface TestDb {
  db: PGlite;
  /** Run SQL as a signed-in user (role `authenticated`, auth.uid() = userId). */
  asUser<T = Record<string, unknown>>(userId: string, sql: string, params?: unknown[]): Promise<T[]>;
  /** Run SQL as an anonymous visitor (role `anon`). */
  asAnon<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Run SQL with the service role, as Edge Functions do. */
  asService<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Run SQL as the database owner (postgres), e.g. to seed data. */
  asOwner<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

/** Hotfix migrations, then the Phase 1 core platform, in apply order. */
export const CORE_MIGRATIONS = [
  '20261207090000_enforce_privileged_profile_column_lock.sql',
  '20261207090100_restrict_email_recipients.sql',
  '20261207100000_core_organisations_and_districts.sql',
  '20261207100100_core_audit_log.sql',
  '20261207100200_core_module_roles.sql',
  '20261207100300_core_files.sql',
  '20261207100400_core_notifications_and_scheduler.sql',
  '20261207100500_core_indicators.sql',
];

/** Phase 2: Sawa Sawa Champions, applied after CORE_MIGRATIONS. */
export const SSC_MIGRATIONS = [
  ...CORE_MIGRATIONS,
  '20261208090000_ssc_roles_and_settings.sql',
  '20261208090100_ssc_registry_and_training.sql',
  '20261208090200_ssc_cases.sql',
  '20261208090300_ssc_engagement_sustainability_workplan.sql',
  '20261208090400_ssc_indicators.sql',
];

/** Phase 3: hardening, applied after SSC_MIGRATIONS. */
export const HARDENING_MIGRATIONS = [
  ...SSC_MIGRATIONS,
  '20261209090000_core_sync_conflicts.sql',
  '20261209090100_reporting_views.sql',
  '20261209090200_ssc_rate_limit_keys.sql',
  '20261209090300_ssc_survivor_rekey.sql',
];

export async function createTestDb(
  migrations: string[] = [],
  options: { beforeMigrations?: (t: TestDb) => Promise<void> } = {}
): Promise<TestDb> {
  const db = new PGlite();
  await db.exec(read('supabase/tests/stubs/legacy_stubs.sql'));

  // Each call runs in its own transaction with SET LOCAL, so the role and
  // JWT claims never leak into the next call.
  const run = async <T>(setup: string, sql: string, params: unknown[] = []) =>
    db.transaction(async (tx) => {
      if (setup) await tx.exec(setup);
      const result = await tx.query<T>(sql, params);
      return result.rows;
    });

  const claims = (sub: string | null, role: string) =>
    JSON.stringify({ sub, role }).replace(/'/g, "''");

  const t: TestDb = {
    db,
    asUser: (userId, sql, params) =>
      run(`SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claims = '${claims(userId, 'authenticated')}';`, sql, params),
    asAnon: (sql, params) =>
      run(`SET LOCAL ROLE anon; SET LOCAL request.jwt.claims = '${claims(null, 'anon')}';`, sql, params),
    asService: (sql, params) =>
      run(`SET LOCAL ROLE service_role; SET LOCAL request.jwt.claims = '${claims(null, 'service_role')}';`, sql, params),
    asOwner: (sql, params) => run('', sql, params),
  };

  if (options.beforeMigrations) await options.beforeMigrations(t);
  for (const migration of migrations) {
    await db.exec(read(`supabase/migrations/${migration}`));
  }
  return t;
}

/** Inserts an auth user and profile, as sign-up does. Returns the id. */
export async function seedUser(
  t: TestDb,
  user: { id: string; email: string; isModerator?: boolean; isAdmin?: boolean; isScorecardEditor?: boolean; organization?: string }
): Promise<string> {
  await t.asOwner(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [user.id, user.email]);
  await t.asOwner(
    `INSERT INTO profiles (id, email, is_moderator, is_admin, is_scorecard_editor, organization)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [user.id, user.email, user.isModerator ?? false, user.isAdmin ?? false, user.isScorecardEditor ?? false, user.organization ?? null]
  );
  return user.id;
}
