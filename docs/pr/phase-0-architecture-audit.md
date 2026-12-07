# Phase 0: architecture audit (documentation only)

Base: `hotfix/roles-email-hardening`. This PR is stacked on the hotfix PR; review that first. Once the hotfix merges, this PR's diff against `master` shows only documentation.

## What changed
- **`docs/architecture-audit.md`** describes how the system works today:
  - Structure, routing and how the scorecard is mounted.
  - The database setup (no Prisma, all in `public`), auth and roles, and how organisation scope is enforced.
  - RLS coverage, email, jobs and Edge Functions, charts, and export and import.
  - Twelve ranked risks.
  - A reuse, extend or build recommendation for each Phase 1 item.
- **`README.md`** is new; the repo had none. It covers setup, scripts and an index of the docs.

## Conflicts between the brief and the code
The brief describes Prisma, Next.js route handlers and server-side guards. **None of these exist.** The app is a Vite single-page app on Supabase, and access control is Postgres row-level security. As agreed, later phases build the equivalent with SQL migrations, RLS, `SECURITY DEFINER` functions and Edge Functions. Audit section 9 has the mapping.

Other differences:

| The brief assumed | The code shows |
|---|---|
| Scorecard in its own schema | `scorecard_*` tables in `public` |
| Self-registration with admin approval | No approval step |
| No audit log | `audit_logs` exists, but moderators can edit it |
| No file uploads | Per-feature storage buckets exist, without a files table |
| No notifications | A `notifications` table exists, but nothing shows it |
| No scheduler | pg_cron is installed and runs two jobs |
| Excel export | CSV only |

## Migrations
None.

## Risk to existing data
None. Documentation only.

## How to test
Read `docs/architecture-audit.md`. Spot-check a few file and line references.

## Open questions
1. Several tables, policies and functions exist only in production. Should we add read-only SQL checks, then migrations, so the repository fully describes the database? Audit section 10 has the steps.
2. Should organisation identity move from free text to an `organisations` table? Phase 1 proposes this, additively.
3. Should the editable `audit_logs` be locked now, by dropping the moderator update and delete policies, or only once the new log is in use?
