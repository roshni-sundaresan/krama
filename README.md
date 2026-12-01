# Krama — Idealake AI Engineering Framework (Phase 1)

*Engineering, The Intelligent Way.*

Krama brings Idealake's delivery lifecycle into one governed flow: specialised AI agents do the drafting
and checking, and people approve every gate. Phase 1 covers two paths:

```
BA path         Intake pack (form, SOW, MOMs, iDhi) ─► masking ─► BRD drafted by AI (20 sections, cited)
                ─► BA confirms ─► Deep Audit at submission ─► BA Lead approves ─► client sign-off recorded
Build path      Tech Architect confirms domain, selects stack (ADR) ─► guardrails pack generated ─► approved
                ─► Developer confirms software checklist ─► downloads AGENTS.md, pack, blueprints
                ─► works in their own repo and AI tool ─► optional project check in Krama (ZIP or repo link)
```

FSD, UI/UX, API specification and the Testing screens are shown as **Next release**. Defects are not
tracked in Krama, there are no client logins in Phase 1, and nothing is installed on developer machines.

## What is in the repo

```
apps/web            Next.js 16 web app (Auth.js: Microsoft Entra ID; sample-user login for local only)
apps/api            NestJS + Prisma API (OpenAPI at /api/docs)
packages/shared     roles and permissions, domains, stacks, guardrail catalogue, masking, BRD checks
packages/workflows  Temporal workflows (BRD drafting, Deep Audit) and the TypeScript worker
packages/guardrails rule engine used by the project check and by CI (server side only)
workers/ai          Python AI worker: model gateway with a stub provider (Bedrock later)
infra/              docker-compose.yml for a single machine
docs/               architecture.md
```

## Checks on every pull request

`.github/workflows/ci.yml` runs on every pull request and on `main`:

- Node: lint, typecheck, unit tests, build, dependency audit (high and critical)
- AI worker: ruff and pytest
- Secret scan: gitleaks

In GitHub, protect `main`: require a pull request with one approving review, and require the three CI
jobs to pass before merging.

## Run it on a Mac (Docker Desktop)

You need Docker Desktop 4.x and about 6 GB of free memory for Docker.

```bash
cp .env.example .env
docker compose -f infra/docker-compose.yml up -d --build
docker compose -f infra/docker-compose.yml run --rm api pnpm db:seed
```

Open http://localhost:3000. Other consoles: API docs http://localhost:4000/api/docs · Temporal UI
http://localhost:8080.

To stop: `docker compose -f infra/docker-compose.yml down` (add `-v` to delete the data as well).

## Run it without Docker (for development)

Prerequisites: Node 22.12 or later, pnpm 10, Python 3.11 or later, PostgreSQL 16 with pgvector, and the
Temporal CLI (`brew install temporal`).

```bash
cp .env.example .env
pnpm install && pnpm build
# Postgres: create role and database krama/krama, then in that database:  CREATE EXTENSION vector;
pnpm --filter @krama/api prisma:deploy      # migrations, including the audit-log immutability trigger
pnpm db:seed                                # 11 sample users (one per role) and 3 sample projects
temporal server start-dev                   # terminal 1 — localhost:7233
pnpm --filter @krama/api start              # terminal 2 — API on :4000
pnpm dev:worker                             # terminal 3 — TypeScript worker
cd workers/ai && python3 -m venv .venv && .venv/bin/pip install -e '.[dev]' \
  && set -a && . ../../.env && set +a && .venv/bin/krama-ai-worker      # terminal 4 — AI worker
pnpm --filter @krama/web dev                # terminal 5 — web on :3000
```

## First sign-in and giving access

Krama has no sample people. The seed creates one Super Admin from `.env`; the Super Admin adds
everyone else by email.

1. In `.env`, set `KRAMA_SUPER_ADMIN_EMAIL=firstname.lastname@idealake.com` (and optionally `KRAMA_SUPER_ADMIN_NAME`).
2. Run the seed (`pnpm db:seed`, or `docker compose -f infra/docker-compose.yml run --rm api pnpm db:seed`).
3. Sign in with that email. With Microsoft sign-in set up, use **Sign in with Microsoft**; on a local machine
   without it, type the email under **Local development only**.
4. Open **Admin → Access administration**, then add each person's @idealake.com email, name and roles.
   They can sign in straight away; a role change applies on their next click.

The seed also switches off the sample users created by earlier versions (`@idealake.local`).


### Test accounts (development and testing only)

While `AUTH_DEV_LOGIN=true` (API) and `NEXT_PUBLIC_DEV_LOGIN=true` (web), the seed creates one mock account per role
and the sign-in page lists them under **Test accounts**. They need no SSO:

| Role | Email |
|---|---|
| Super Admin | superadmin@krama.test |
| Tech Architect | techarchitect@krama.test |
| BA Lead | balead@krama.test |
| BA | ba@krama.test |
| UI/UX Lead | uiuxlead@krama.test |
| Designer | designer@krama.test |
| Developer | developer@krama.test |
| Lead Tester | leadtester@krama.test |
| Tester | tester@krama.test |
| Infrastructure Lead | infralead@krama.test |

`.test` is a reserved domain, so these can never be real mailboxes, and no email is sent to them. Sign in as the
mock Super Admin, create a project and add the other mock accounts on the project's **Project team** page to test
visibility and each role's workflow.

**Before go-live:** set `AUTH_DEV_LOGIN=false` and `NEXT_PUBLIC_DEV_LOGIN=false`, rebuild, and run the seed. The
mock accounts are switched off (kept in the audit trail) and any mock session stops working at once; sign-in is
then Microsoft SSO only.

### Email when admin rights change

When someone is given or loses **Super Admin** or **Tech Architect** rights (including adding, disabling or re-enabling an
admin), Krama emails that person and every other active Super Admin, and records it in the access log. Choose how mail is
sent with `MAIL_DRIVER` in `.env`:

- `log` (default): the email is written to the API log only.
- `graph`: Microsoft 365 via Graph `sendMail`, using the same Entra app as sign-in. Set `MAIL_FROM` to a mailbox such as
  `krama-noreply@idealake.com`. IT must add the **Mail.Send** application permission to the app, grant admin consent, and
  should restrict it to that mailbox with an Exchange application access policy.
- `smtp`: any SMTP relay (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`).

Change which roles trigger it with `NOTIFY_ADMIN_ROLES`. A failed send never blocks the change; it is logged as
`access.admin_change_email_failed`.

## Tests

```bash
pnpm lint && pnpm typecheck && pnpm test
cd workers/ai && .venv/bin/pytest -q && .venv/bin/ruff check .
```

The workflow test downloads Temporal's test server on first run; set `KRAMA_SKIP_TEMPORAL_TESTS=1`
to skip it offline.

## Settings

Every variable is described in [.env.example](.env.example). The ones that matter first:

| Variable | Purpose |
|---|---|
| `AUTH_DEV_LOGIN`, `NEXT_PUBLIC_DEV_LOGIN`, `DEV_EXTRA_EMAIL_DOMAINS` | Sample-user login. **Set false / empty anywhere shared.** |
| `AUTH_MICROSOFT_ENTRA_ID_*`, `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID` | Microsoft sign-in |
| `API_JWT_SECRET`, `INTERNAL_API_TOKEN`, `AUTH_SECRET` | Secrets. Change them for any shared environment. |
| `MODEL_PROVIDER` (`stub` / `bedrock`), `BEDROCK_*` | AI provider. Stub is the default and needs no credentials. |
| `STORAGE_DRIVER` (`local` / `s3`), `S3_*` | Where uploaded files are kept |
| `CLAMAV_HOST` | Malware scanning; without it Krama uses its built-in check |
| `IDHI_MODE` | `mock` returns sample meetings |

## Not done yet

- **Bedrock**: the stub provider produces repeatable, cited output. The Bedrock provider is written but
  has not run against AWS; model IDs must be confirmed.
- **iDhi**: mock meetings only, until the iDhi API is available.
- **Microsoft sign-in**: wired, but untested without an Entra tenant.
- **Next release**: FSD, UI/UX, API specification, test case generator and testing tracker.
- **Deployment**: to be decided after the local build is accepted.
