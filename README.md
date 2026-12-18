# Content Delivery & Publishing Platform: API server

The backend for a multi-tenant CMS. Each organization (tenant) manages its own users, roles, content, language variants, review workflow and publishing schedule, and no tenant can see another's data. Built with NestJS 12, Mongoose 9 and MongoDB. The requirements are in [SPEC.md](SPEC.md).

- [Setup](#setup)
- [Environment variables](#environment-variables)
- [Seed data and credentials](#seed-data-and-credentials)
- [Using the API](#using-the-api)
- [Architecture](#architecture)
- [Limitations](#limitations)

## Setup

Requirements: Node.js 22 (the version it was built and tested with), and a MongoDB server. A single standalone server is enough: the app doesn't use transactions, so it doesn't need a replica set.

```bash
npm install
cp .env.example .env          # then set JWT_SECRET (see below)
npm run seed                  # tenants, roles and users to log in with
npm run start:dev             # http://localhost:4000, Swagger at /docs
```

If you have Docker, this starts MongoDB:

```bash
docker run -d --name cms-mongo -p 27017:27017 mongo:7
```

Other scripts:

| Script | What it does |
|---|---|
| `npm run build` / `npm run start:prod` | Compile to `dist/` and run the compiled app |
| `npm test` | Unit tests (Vitest). They mock the database, so MongoDB isn't needed. |
| `npm run test:e2e` | The e2e test in `test/`. It boots the whole app, so it needs MongoDB and a `.env`. |
| `npm run lint` / `npm run format` | oxlint / prettier |

The project is ESM (`"type": "module"`): relative imports end in `.js`.

## Environment variables

The app checks these at startup and refuses to start if any is missing or invalid ([src/config/env.validation.ts](src/config/env.validation.ts)).

| Variable | Required | Example | Notes |
|---|---|---|---|
| `MONGODB_URI` | yes | `mongodb://localhost:27017/cms` | The database name comes from the URI. |
| `JWT_SECRET` | yes | 64 hex characters | Must be at least 32 characters. Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. |
| `JWT_EXPIRES_IN` | yes | `1d` | Token lifetime: seconds, or a duration such as `15m`, `12h`, `1d`. |
| `PORT` | no | `4000` | Defaults to 4000. |
| `CORS_ORIGIN` | no | `http://localhost:3000` | Comma-separated list of allowed origins. If it's unset, any origin is allowed. |

## Seed data and credentials

`npm run seed` builds the app and writes:

- one Super Admin;
- two tenants, **Acme Media** (`acme`) and **Globex News** (`globex`), both with self-approval off;
- in each tenant, four roles (Admin, Editor, Reviewer, Publisher) and one user for each role.

**Every password is `Password@123`.** These are development credentials; don't seed a production database with them.

| Email | Tenant | Role |
|---|---|---|
| `superadmin@cms.test` | all tenants | Super Admin |
| `admin@acme.test` | Acme Media | Admin |
| `editor@acme.test` | Acme Media | Editor |
| `reviewer@acme.test` | Acme Media | Reviewer |
| `publisher@acme.test` | Acme Media | Publisher |
| `admin@globex.test` | Globex News | Admin |
| `editor@globex.test` | Globex News | Editor |
| `reviewer@globex.test` | Globex News | Reviewer |
| `publisher@globex.test` | Globex News | Publisher |

What each role can do ([src/roles/default-roles.ts](src/roles/default-roles.ts)):

| Role | Permissions |
|---|---|
| Admin | All of them, including `users.manage` and `audit.view` |
| Editor | `content.create`, `content.edit`, `content.delete`, `content.restore`, `review.submit` |
| Reviewer | `review.approve` (approve, reject, revoke an approval) |
| Publisher | `publish.publish`, `publish.schedule`, `publish.unpublish` |

The seed is safe to run again. It matches records on email, tenant slug and role name and updates them in place. Note what that means for an existing database:

- the seeded users' passwords go back to `Password@123`;
- the four default roles get their default permissions back, which undoes any edits made to them;
- new permissions reach the default roles. Running the seed is how an older database gets `audit.view` on its Admin role.

Tenants created through `POST /tenants` get the same four roles, but no users.

## Using the API

Swagger UI at **`/docs`** lists every route with its request and response shapes.

1. `POST /auth/login` with `{ "email", "password" }` returns `{ accessToken, user }`.
2. Send `Authorization: Bearer <accessToken>` on every other request. Every route requires a token except login and `/`.
3. **Super Admin only:** add `X-Tenant-Id: <tenant id>` to choose which tenant a tenant-scoped route acts on. Tenant users never send it, and the server ignores it if they do.

Routes:

| Area | Routes |
|---|---|
| Auth | `POST /auth/login`, `GET /auth/me` |
| Tenants (Super Admin) | `GET/POST /tenants`, `GET/PATCH/DELETE /tenants/:id` |
| Users, roles (`users.manage`) | `/users` and `/roles` CRUD, `GET /roles/permissions` |
| Content | `GET/POST /content`, `GET/PATCH/DELETE /content/:id`, `GET /content/:id/versions[/:versionId]`, `POST /content/:id/versions/:versionId/restore`, `GET/POST /content/:id/translations` |
| Review | `POST /content/:id/versions/:versionId/{submit,approve,reject,revoke-approval}`, `GET /reviews/queue` |
| Publishing | `POST /content/:id/versions/:versionId/{publish,schedule}`, `GET /content/:id/schedules`, `POST /content/:id/schedules/:scheduleId/cancel`, `POST /content/:id/unpublish`, `GET /content/:id/publications`, `GET /schedules` |
| Audit, dashboard | `GET /audit` (`audit.view`), `GET /dashboard/stats` |

Status codes the API uses throughout:

- `400`: invalid input. Unknown fields are rejected too, not silently dropped.
- `401`: missing or invalid token.
- `403`: missing permission. The body names the permission.
- `404`: not found. A record that belongs to another tenant also gets 404, never 403, so the API doesn't reveal that it exists.
- `409`: a conflict, such as a duplicate slug, a write that lost a race to another, or a state change that isn't allowed from the current state.

## Architecture

### Modules

```
src/
  config/       env validation, MongoDB connection, ModelsModule (registers every schema)
  access/       the global guards: tenant context, permissions
  auth/         login, /auth/me, JWT guard
  common/       decorators, permission list, shared pipes/DTOs, append-only schema helper
  tenants/      Super Admin tenant CRUD
  users/ roles/ tenant-scoped user and role management
  content/      content items, versions, restore, translations, soft delete
  reviews/      submit / approve / reject / revoke, review queue
  publishing/   publish, unpublish, schedules, publication history, the scheduled-publish worker
  audit/        audit log and GET /audit
  dashboard/    GET /dashboard/stats
  seed.ts
```

Every schema is registered once, in `ModelsModule`. Feature modules import it, not each other, so modules that need each other's collections (for example, content checks for active schedules) don't create circular imports.

### Request pipeline

Three global guards run in this order on every request:

1. **`JwtAuthGuard`** verifies the HS256 bearer token. Routes marked `@Public()` skip it.
2. **`TenantContextGuard`** sets the tenant for the request:
   - Tenant users always get the tenant from their token.
   - A Super Admin's `X-Tenant-Id` must be a valid id of an existing tenant, and is required on tenant-scoped routes.

   Handlers read the result with `@TenantId()`.
3. **`PermissionsGuard`** handles routes marked `@RequirePermissions(...)`:
   - It loads the user and their role from the database on every request. Changes to a role apply at once; nothing is cached in the token.
   - It checks that the role belongs to the request's tenant.
   - Super Admins bypass it. `@SuperAdminOnly()` routes refuse everyone else.

A global `ValidationPipe` (whitelist, forbid unknown fields, transform) validates every DTO.

### Tenant isolation

Every query on a tenant-owned collection includes `tenantId` from the request context, including lookups by id (`{ _id, tenantId }`). A record from another tenant is therefore not found, and the API answers 404. Ids sent in request bodies, such as a role id when creating a user, are checked the same way.

### Data model

| Collection | Purpose |
|---|---|
| `tenants` | Name, unique slug, `settings.allowSelfApproval` |
| `users` | Email (unique across the platform), bcrypt hash, `tenantId` and `roleId`; both are null for a Super Admin |
| `roles` | Per-tenant role with a list of permissions; names are unique within a tenant |
| `contents` | One item per locale. Holds the current fields, `status`, `currentVersionId`, `publishedVersionId` and `translationGroupId`. Soft-deleted with `deletedAt`. |
| `content_versions` | Immutable snapshot of an item, with its version number and review state |
| `publish_schedules` | A planned publish of a version: `pending → processing → done / skipped`, or `cancelled` |
| `publication_histories` | Append-only record of every publish and unpublish |
| `audit_logs` | Append-only record of who did what in each tenant |

**Versions are immutable.** A Mongoose plugin (`makeAppendOnly`) rejects every update, replace and delete on versions, history and audit records. The only exception is the review and publish fields that a version's workflow has to change. Content fields are never edited in place: every create, update or restore that changes something writes a new version. An update that changes nothing writes no version. Editing never touches `publishedVersionId`, so the live version stays live until someone publishes another one.

**Translations** are separate items that share a `translationGroupId`, with one item per locale. Each locale has its own versions, review state and publication, so publishing one locale never affects another.

**Soft delete.** DELETE sets `deletedAt` instead of removing the item. It is refused while the item is published or has an active schedule. Unique indexes (slug per tenant and locale, locale per translation group) apply only to items that aren't deleted, so a deleted item's slug can be reused.

### Workflow

```
draft ──submit──▶ in_review ──approve──▶ approved ──publish / schedule──▶ published
                      │                     │
                      └──reject──▶ rejected └──revoke-approval──▶ in_review
```

- Only an item's current version can be submitted or approved. Editing an item creates a new draft version.
- Reject requires a reason. Approval by the version's author or submitter is refused unless the tenant has `allowSelfApproval` on.
- Only an approved version can be published or scheduled.

### Concurrency

There are no multi-document transactions, which a standalone MongoDB doesn't support. Instead, every state change is one atomic conditional update that only matches the state it expects, and a request that loses a race gets a 409:

- **Versions.** The version number is unique per item, and the item moves to its new version with a compare-and-set on `currentVersionId`. If two edits race, one wins and the other's version is removed.
- **Review.** Each transition uses `findOneAndUpdate` filtered on the expected `reviewStatus`, so two reviewers can't both decide.
- **Publish.** Publishing first claims the version with an update conditioned on it being approved. It then switches the item with an update guarded on `publishedVersionId != versionId`, which makes repeated publishes of the same version no-ops. Revoking an approval requires the version to be unclaimed, so a publish and a revoke can't both succeed.
- **Scheduled publishing.**
  - A `@Cron` job runs every 30 seconds. It claims due schedules one at a time (`pending → processing`, atomically), so several app instances can run it safely.
  - Before publishing, it checks again that the version is still approved and the item still exists. If not, it marks the schedule `skipped` with the reason.
  - Unexpected errors are retried, up to 5 attempts. A claim left `processing` for more than 5 minutes (for example, because the instance crashed) is reclaimed.

### Audit and dashboard

The following changes are written to `audit_logs`:

- every content change, restore and delete;
- every review decision;
- every schedule, cancellation, skip, publish and unpublish;
- every role change, and every change of a user's role.

Each record has the tenant, actor, action, target and action-specific metadata, such as which fields changed or which permissions were added and removed. A skip by the scheduler is recorded with no actor. `GET /audit` lists them newest first, paginated, and can filter by action, target, actor and date range.

`GET /dashboard/stats` returns the tenant's item counts by status (`byStatus`, every status present, zeros included), `total`, `scheduled` (active schedules) and `live` (items with a published version). With `?locale=`, all counts cover that locale only.

## Limitations

- **No transactions, so secondary writes are best-effort.** Publication history and audit records are written after the change they describe. If that write fails, the error is logged and the request still succeeds, so these records can, rarely, miss an entry.
- **A crash in the middle of a publish can leave a version claimed.** If the process dies after claiming a version but before switching the item to it, the version keeps its claim. It can then be published again, but its approval can't be revoked until the claim is cleared by hand (set `publishedAt` back to null on the version).
- **Superseded versions keep their review state.** If an item is edited while a version is in review, the older version stays `in_review` in the version history. It drops out of the review queue, which lists items, and it can no longer be approved, because only the current version can.
- **Email addresses are unique across the whole platform.** Creating a user with an email that already exists in another tenant returns 409, which tells the caller that the email exists somewhere.
- **Tokens can't be revoked.** There is no logout or refresh token; a token is valid until it expires. Permission checks read the role from the database on each request, so changing a user's role takes effect immediately on permission-protected routes.
- **Login has no rate limit and no lockout.**
- **Scheduled publishes run up to about 30 seconds late,** because the worker polls every 30 seconds.
- **A tenant with any content, including soft-deleted content, can't be deleted through the API.** There's no purge, so such a tenant can never be removed this way.
- **Testing against a real database.** The unit tests mock the Mongoose models. They cover the rules, the exact query filters and the race handling, but not MongoDB itself (index builds, real concurrent writes). The only e2e test is the scaffold's `GET /` check.
