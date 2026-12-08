# ReproPulse

A platform run by Afya na Haki's LIRA Programme for tracking, analysing and collaborating on reproductive justice litigation across Africa. It contains:

- **RePropulse**: cases, judgments, laws, resources, moderation, rapid response and analytics.
- **Maputo Protocol Scorecard**: country assessments and public analysis (`/scorecard`, `/scorecard/analysis`).
- **Sawa Sawa Champions**: a community paralegal programme module (`/sawasawa`). See `docs/sawasawa.md`.

Live site: https://www.repropulse.com

## Stack

A Vite + React 18 single-page app on Supabase (Postgres, Auth, Storage, Edge Functions), hosted on Vercel. The browser talks to Supabase directly. **Access control lives in the database**, as row-level security policies and `SECURITY DEFINER` functions. There is no separate API server.

## Run it locally

Requires Node 20.

```bash
npm ci
npm run dev
```

Create a `.env` file in the project root:

```
VITE_SUPABASE_URL=https://<project>.supabase.co
VITE_SUPABASE_ANON_KEY=<public anon key>
VITE_SENTRY_DSN=            # optional; error reporting is off when empty
```

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm test` | All tests, including database security tests on an in-memory Postgres |
| `npm run typecheck:ci` | Type check; fails only if errors exceed the recorded baseline |
| `npm run lint` | ESLint (CI blocks only on new errors in changed lines) |
| `npm run build` | Production build |

## Database changes

Every change is a SQL migration in `supabase/migrations/`. Never edit production directly. See `docs/DATABASE_GOVERNANCE.md`.

## Docs

| Document | Covers |
|---|---|
| `docs/architecture-audit.md` | How the system is built today, risks, and the plan for shared platform capabilities |
| `docs/schema-layout.md` | How the three modules' data is laid out and kept apart |
| `docs/core-platform.md` | Shared capabilities: module roles, audit log, files, notifications, indicators, cross-module reporting |
| `docs/scheduler.md` | Scheduled jobs and their one-time setup |
| `docs/sawasawa.md` | Sawa Sawa Champions: roles, survivor data, 48-hour clock, indicators, offline entry, languages, setup |
| `docs/security/sawasawa-review.md` | Security review of Sawa Sawa: access tests, key rotation, file links, rate limits, Uganda Data Protection and Privacy Act mapping |
| `docs/SYSTEM_EVOLUTION.md` | History of architecture and security decisions |
| `docs/DATABASE_GOVERNANCE.md` | How migrations are written, reviewed and applied |
| `docs/TESTING_STRATEGY.md` | Test layers: Vitest, database tests on PGlite, Deno, pgTAP |
| `docs/MONITORING.md` | Sentry, CI checks and type-check baseline |
| `docs/DATA_ACCESS_LAYER.md`, `docs/CACHING_ASSESSMENT.md` | Data access patterns |
| `docs/CHART_DESIGN_SYSTEM.md` | Chart conventions |
| `docs/pr/` | Descriptions for open pull requests |
| `SECURITY.md`, `supabase/SECURITY_NOTES.md` | Security model and known gaps |
