# Working in this repo

PaperTrail — field-first contracting software. Read `README.md` for what it is and
`prompts/README.md` for the build roadmap and what has shipped.

## How work is structured

One spec, one commit. Each `prompts/C##_*.md` is a complete, self-contained
specification ending in a commit message that must be used **verbatim**. Do not
combine two specs into one commit (C03 and C04 were, and it is the one blemish in
the history).

After each commit, append to `BUILDLOG.md`: what was built, what you actually
verified, and what still needs a human. Never claim a result you did not observe.
Every judgment call gets one line in `docs/DECISIONS.md`.

## Gates — all four must pass before a commit is done

```bash
npm run build && npm run test && npm run lint && npm run typecheck
```

`npm run test:isolation` runs the cross-tenant RLS suite against the live project.
It is the M1 tenancy gate and it is not optional: it went silently dead for four
days once, and everything built on top of it was unverified. If a test file stops
collecting, the suite still reports "N passed" — check the **file** count, not just
the test count.

## Database workflow

Migrations are timestamped SQL, never edited after being applied. Apply and then
**always regenerate types in the same breath**:

```bash
npx supabase db push
npx supabase gen types typescript --linked > types/supabase.ts
```

Skipping the regeneration makes every new table resolve to `never`, producing a wall
of type errors that look like broken code but are not.

The CLI is linked in a local checkout, but **not in a fresh cloud container**: there is no
`.env`, `db push` fails with `LegacyProjectNotLinkedError`, and the container's egress proxy
carries HTTPS only, so Postgres on 5432 is unreachable even once the host is allowed. From a
cloud session apply DDL with the Supabase MCP server instead, then record the history row under
the version its repo file carries — that is the same gap `migration repair` exists to close.

If a migration was applied by hand in the SQL editor, its history row is missing and
`db push` will try to re-apply it — repair first:

```bash
npx supabase migration repair --status applied <version>
```

## Non-negotiables

- **Tenancy lives in the database.** Every table has `company_id` and an RLS policy.
  No query relies on an application-layer filter for isolation. A missing policy is a
  security defect, not a TODO.
- **Roles come from `app_metadata`**, never `user_metadata` (user-writable, so trusting
  it is privilege escalation). Re-check authorization in every API route.
- **Money is integer cents.** All arithmetic and formatting goes through `lib/money.ts`.
  Totals are recomputed server-side and never trusted from the client.
- **Issued documents are immutable.** Corrections happen by new version or credit note.
- **The service-role key never reaches the browser.** `lib/supabase-server.ts` throws if
  evaluated client-side; ESLint blocks the import from `pages/` and `components/`.
- **Implement only what the spec asks.** Unrelated findings become a DECISIONS.md line.

## Do not touch

- `types/supabase.ts` — generated; regenerate, never hand-edit. Import the `Tables` /
  `Insert` / `Update` / `Enums` helpers from `types/db.ts` instead of reaching into it.
- `prompts/` and `.agents/` — verbatim source material, excluded from Prettier.
- Applied migrations — add a new one instead.

## Testing against the live project

Tests that touch the database must seed **both** tenants. With rows on only one side,
every "cannot read the other company" assertion passes against an empty table and
proves nothing. Tear down in foreign-key order — `company_id` references are
`on delete restrict` and `created_by` references `auth.users`, so domain rows must go
before users and companies or cleanup fails silently and leaks fixtures.

## Storage buckets

Buckets are declared in SQL, in `supabase/migrations/20260917000000_storage_buckets.sql`.
`storage.buckets` is an ordinary table and `db push` connects as `postgres`, which holds
INSERT on it — so a bucket is an `insert ... on conflict (id) do nothing`, not a dashboard
chore. C03 claimed otherwise and left a hand-off note that six commits carried forward;
don't reintroduce it. Add a new bucket to a new migration alongside its policies.

The policies on `storage.objects` still belong to the commit that owns the bucket's
feature — C03 for `company-assets`, C09 for `documents`, C11 for `signatures` (drawn signature
PNGs; private, `image/png` only, 1 MB, its own migration `20261128000001`).

Storage serves an object's **previous** bytes for a while after it is overwritten. Any read whose
answer matters (a hash check) must pass a `cacheNonce` — `loadVerifiedDocumentBytes()` does.

## Outstanding

All twenty-four migrations are applied to the `Trailing_papers` project (ref `ocghrrsotgprgrbvgyel`),
and all four storage buckets exist: `documents` private, 25 MB, `application/pdf` only;
`signatures` private, 1 MB, `image/png` only; `change-order-photos` private, 10 MB, JPEG/PNG/WebP; `project-photos` private, 5 MB, JPEG/WebP (C16). The Supabase CLI now asks for confirmation before
`db push --remote` to this project; from an agent that means asking the user, then `--yes`.

**The M1 tenancy gate is green.** With `SUPABASE_SERVICE_ROLE_KEY` set on the cloud environment,
the live suites collect and pass: `test:isolation` 110, `test:estimates` 20, `test:documents` 12,
`test:signatures` 19, `test:change-orders` 15, `test:invoices` 12, `test:payments` 16, `test:phases` 25, `test:photos` 18, `test:offline` 21, and a full run is `29 passed (29)`
files / 622 tests. A container without
that key reports the live suites as failed _files_ — that is the credentials guard, not a
regression, and the file count is the tell.

The suites also no longer leak. `lib/document-db.test.ts` used to strand a fixture tenant on
every run, because a document row cannot be deleted and `company_id` is `on delete restrict`.
`purge_document(uuid)` (migration `20261122000001`) is the only path the freeze trigger allows —
it sets `papertrail.purging` and deletes in one transaction, which a PostgREST caller cannot do
with two separate calls. Teardown uses it, and **throws** if anything is left behind. Verified by
two consecutive runs that left the project bit-for-bit identical. Both storage buckets are empty.

If you add a suite that writes `document` rows, tear them down through `purge_document` —
a plain delete is refused, and the row will pin its company forever. The same holds for C11's
evidence tables: `purge_signatures(document_id)` and `purge_company_audit(company_id)` must run
before share links and documents can go, and C12's `purge_change_order(id)` must run before
any of those (a change order references its document, its signature and its estimate). C13's
`purge_invoice(id)` runs first of all — credit notes before the invoices they credit — and also
clears that invoice's payments and refunds. Delete `company_payment_account` before the company. C15's `purge_project_phases(project_id)` clears
a project's phases and time entries (they pin the project, and time entries pin their user); delete
`phase_template` rows (items cascade) before the company. C16's `purge_project_photos(project_id)`
runs before `purge_project_phases` (sessions pin phases) and clears sets and their share links;
remove the `project-photos` objects first, and delete `photo_checklist_item` before the company.
C17's `purge_sync_receipts(company_id)` clears offline-sync receipts (append-only otherwise); run
it before `purge_company_audit`. C19's `purge_evidence_packets(project_id)` runs first of all: it clears a
project's packets and their PKT documents (remove the packet PDFs from `documents` and anything in
`packet-exports` yourself). Never sign the demo tenant's real estimates to test —
a signature cannot be deleted outside those purge paths; seed a throwaway tenant instead.

**C09 has been driven in a browser** and Storage is exercised in both directions: a logo
uploaded through `/settings/company` into `company-assets`, PDFs written into `documents` by
generation, and bytes read back through the session-authorized download route. That pass found
four defects in the rendered document that every other layer had passed, all since fixed.

If you change `lib/pdf.ts`, remember the renderer's bytes are the evidence: a deliberate change
makes every existing document report `matches=false` from `rehashEstimateDocument()`, which
compares a fresh render. That is expected and not tamper evidence — the authoritative check is
the download route's, which hashes the _stored_ bytes against the stored hash.

What remains:

- **C11 email has never been sent.** `EMAIL_API_KEY` / `EMAIL_FROM_ADDRESS` (Resend) are empty
  locally, so every signature records `email.not_configured`. The M3 gate needs a real key, a
  verified sender domain, and a real phone signing a real estimate.
- **Payments (C14) are verified in Stripe test mode** (card, ACH success, ACH delayed failure,
  duplicate redelivery) through `stripe listen --forward-connect-to localhost:3000/api/stripe/webhook`
  on the PaperTrail sandbox. If webhooks fail signature checks after a CLI re-login, the CLI's
  secret changed: compare `stripe listen --print-secret` with `STRIPE_WEBHOOK_SECRET`. Real Stripe
  refunds are still untested. `invoice.amount_paid_cents` is written ONLY by
  `recompute_invoice_payments()` — the trigger refuses anything else.
- **Invoicing (C13) is in contract dollars**: the final invoice is contract − billed, and
  `issue_invoice()` refuses anything past the contract. Never compute a contract invoice's amount in
  the browser. Automated reminders are deliberately not built (manual only).
- **C12's 30-second fast capture was timed by automation, not a person.** Time it on a real phone.
  C15 does this for timer starts, manual time and phase status changes via `passWorkGate()`;
  C16 does it when a photo session starts (`field_capture`).
- **C15's timers have only been driven in a headless phone-sized browser**, not on a real phone in
  the field. Phases opens as the project's default tab.
- **C16's capture has only been driven in a headless phone-sized browser** (files set on the inputs,
  uploads failed on purpose). Press a real shutter on a real phone with weak signal, and check a
  real camera's portrait EXIF.
- **C17's offline mode has only been driven in headless Chromium with emulated offline.** Run its
  acceptance on a real Android in airplane mode, and install it from Chrome once it is deployed
  over HTTPS. If you change `public/sw.js`, bump `VERSION` and re-run an airplane-mode pass: unit
  tests cannot see a cache miss.
- **C11's certificate page has not been looked at**, only its decoded text checked — open a signed
  copy and inspect the last page.

- The **licence/insurance letterhead branch** has still never rendered: those fields are NULL on
  the demo tenant, and inventing data to light up a code path proves nothing.
- The **Generate PDF** button on an issued estimate renders but has never been clicked. That
  state cannot be reached on demand — a document referenced by an issued estimate cannot be
  purged (`on delete restrict`) and its pointer cannot be cleared (the freeze trigger refuses
  it) — so it only arises from a real generation failure.
- `prompts/README.md` still lists C08 as `next` and C09 as `planned`; both have shipped. It is
  verbatim source material, so it is recorded here rather than edited.
