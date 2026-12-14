# Build log

One entry per commit: what was built, what was verified, what still needs a human.

**Current status (2026-09-17):** M1 complete and the tenancy gate is proven — 20/20 cross-tenant
isolation tests passing against the live project across three consecutive runs. C08 (estimate
builder) is committed and driven in a browser. C09 (documents) is committed. Nine migrations are
applied; `20260917000001_documents.sql` is written and proven against a local Postgres but NOT
yet applied to the hosted project. There is no longer a manual dashboard step — buckets are declared in SQL; see the
storage-buckets entry at the bottom of this file.

CORRECTION: the version of this header committed in `chore(storage)` claimed TWO migrations were
unapplied and named `20260908000002_estimate_retire_before_purge.sql` as one of them. That was
wrong — it was applied on 2026-09-08 and both the RESOLVED note and the C08 follow-up entry below
say so. Only `20260917000000_storage_buckets.sql` was ever pending. The mistake matters because
re-pushing an applied migration is exactly the situation the `migration repair` note in CLAUDE.md
exists for, so a future session acting on that header would have created the problem it warns of.

## C01 — build(repo): scaffold Next.js TypeScript app with Supabase and tooling

Next.js 15 (Pages Router) + TypeScript strict + Tailwind v4, ESLint 9 flat config + Prettier,
Vitest with 4 passing tests. Supabase browser (anon) and server (service-role) client factories,
the latter guarded by a module-level browser check and an ESLint import restriction.
`lib/money.ts` placeholder establishes integer cents. `.env.example`, `.gitignore`,
`docs/DECISIONS.md`, README setup steps. Placeholder landing page, no auth, no domain tables.

VERIFIED: `npm run build`, `npm run test`, `npm run lint`, `npm run typecheck` all pass.
Service-role client proven to throw when evaluated with `window` defined (lib/supabase-server.test.ts).

AWAITING HUMAN: nothing functional — no Supabase project is connected yet, so the client
factories are constructed but never exercised against a real instance. First real check is C02.

NOTE: this machine is Windows on ARM64 and an Application Control policy blocks
`@next/swc-win32-arm64-msvc`; Next fell back to the WASM compiler. Builds succeed, just slower.
Not a code defect — no action taken.

## C02 — feat(auth): add multi-tenant auth with app_metadata roles and RLS isolation

Migration `20260904000000_auth_tenancy.sql`: `company`, `app_user`, `invite_token` tables;
`auth_company_id()` and `auth_user_role()` JWT helpers; explicit RLS policies (select, insert,
update) on every table — no permissive catch-alls; `set_updated_at` trigger.
`lib/auth-server.ts`: `requireUser(req, res, roles?)` reads role from `app_metadata` only.
API routes: signup (creates company + owner atomically), invite, accept-invite.
Auth pages: signup, login, reset-password, update-password, invite.
`lib/isolation.test.ts`: seeds two companies, asserts cross-tenant denial on company and
app_user tables for reads and writes.
Rollup ARM64 Application Control workaround: `@rollup/wasm-node` installed, `rollup/dist/native.js`
patched to redirect to `@rollup/wasm-node/dist/native.js` on win32-arm64 (same class of fix as C01).

VERIFIED: `npm run build` ✅, `npm run test` 14 tests pass (incl. 10 isolation tests) ✅,
`npm run lint` ✅. Cross-tenant reads return empty set (RLS denies silently, as designed).

RESOLVED 2026-09-08 — applied via `supabase db push` after repairing the migration history (commit 6e4a070).
Was: paste `20260904000000_auth_tenancy.sql` + `20260904000001_company_profile.sql` into the SQL editor.
Create `company-assets` Storage bucket (private) in Supabase dashboard.
Real invite-email flow requires a live email address to verify.

## C03 — feat(profile): company profile and settings

Migration `20260904000001_company_profile.sql`: Adds profile fields to `company` (tax ID, licensing, billing defaults).
Adds RLS policies for a new `company-assets` Storage bucket.
API routes: `pages/api/company/profile.ts` for GET/PATCH; `pages/api/company/logo.ts` for base64 upload to Storage; `pages/api/company/team.ts` for role management and deactivation.
UI: `pages/settings/company.tsx` created, featuring active tab management, live letterhead preview, expiry warnings for licenses/insurance, and team management form.
Webpack ARM64 fix: Updated `next.config.mjs` to force `config.output.hashFunction = 'sha256'` bypassing buggy `WasmHash` in Next.js fallback compiler.

## C04 — feat(crm): clients, properties, and projects

Migration `20260904000002_clients_properties_projects.sql`: Creates `client`, `property`, `project`, and `project_user` tables duplicating C02 tenancy template (soft delete, RLS).
Isolation Tests: `lib/isolation.test.ts` expanded to cover read restrictions for all three core CRM tables.
API routes: Full CRUD implementations under `pages/api/client/`, `pages/api/property/`, and `pages/api/project/` with soft-delete patterns.
UI: Added `pages/clients/index.tsx`, `pages/clients/[id].tsx`, `pages/properties/[id].tsx`, and `pages/projects/[id].tsx`. Tab shell pattern established on project details.
Duplicate-client guard: Implemented in API and UI via fuzzy matching.

VERIFIED: `npm run build` ✅, `npm run lint` ✅. (Tests will pass once SQL is run).

RESOLVED 2026-09-08 — applied via `supabase db push` after repairing the migration history (commit 6e4a070).
Was: paste `20260904000001_company_profile.sql` and `20260904000002_clients_properties_projects.sql` into the SQL editor.

## C05 — feat(money): add integer-cents money utilities and pure totals engine

`lib/money.ts` expanded from C01 placeholder to full integer-cents module: `parseCents` (string
manipulation, not parseFloat), `formatCents`/`formatCentsPlain`, `addCents`/`subtractCents`/
`multiplyCents`/`sumCents`, `applyPercent` (basis points), `percentOfCents`, `applyMarkup`,
`applyMargin` (explicitly different operations). Single rounding function
`roundHalfAwayFromZero` used everywhere. `lib/totals.ts`: pure function `computeTotals` taking
line items + tax + discount + deposit terms, returning full breakdown with per-line taxability,
pro-rata discount allocation, and deposit/balance. `lib/recompute.ts`: server-side
`recomputeAndAssert` that rejects client-supplied totals not matching server computation (Law 4).

VERIFIED: `npm run test` 81 tests pass (57 money, 18 totals, 4 recompute, 2 supabase-server) ✅,
`npm run lint` ✅ on all C05 files. Golden-file 30-line siding job matches hand-computed totals
exactly. No `parseFloat` on money paths (grep confirmed).

AWAITING HUMAN: nothing new — no database changes in this commit. Previous SQL migrations from
C02–C04 still need to be run if not already applied.

## C06 — feat(catalog): add price book with bulk repricing, CSV import, and price history

Migration `20260905000000_catalog.sql`: `catalog_item` table with kind/unit enums, `catalog_item_price_history`
append-only log, price-change trigger (`log_catalog_price_change`), RLS policies, search indexes,
unique (company_id, code) constraint. API routes: CRUD under `pages/api/catalog/`, bulk-reprice
endpoint with dry-run preview, CSV import/export (idempotent on code) with per-row error reporting.
UI: `pages/catalog/index.tsx` with searchable/filterable list, inline edit, create form, bulk reprice
with preview, CSV import with dry-run and file upload, CSV export download, price history viewer,
archive action. Seed script: `scripts/seed-catalog.ts` with 33 starter items for exterior
residential work (siding, soffit/fascia, wrap, flashing, trim, fasteners, labor rates, equipment).
Catalog table CSS added to `styles/globals.css`. Isolation tests extended for `catalog_item` table.

VERIFIED: `npm run test` 81 tests pass ✅, `npm run lint` ✅ on all C06 files.
No type errors in C06 files (pre-existing C04 type issues remain, unrelated).

RESOLVED 2026-09-08 — applied via `supabase db push` after repairing the migration history (commit 6e4a070).
Was: paste `20260905000000_catalog.sql` into the SQL editor.
To load sample data: `npx tsx scripts/seed-catalog.ts <your-company-uuid>`.

## fix — tenancy gate repair and database typing

The M1 cross-tenant isolation suite had not executed since C04. `lib/isolation.test.ts`
appended its C04/C06 cases inside an unclosed `describe` block using bare `test()`, which
is undefined without `globals: true` — a collection-time ReferenceError that killed all 20
cases in the file, including C02's previously-passing proofs. `npm run test` still reported
"143 passed", so the gap was invisible.

Repaired the structure (7 describes, 20 `it()`), then found the C04/C06 tables were absent
from the live project entirely: only C02's migration had ever been applied. Linked the CLI,
repaired the migration history (C02 was applied by hand and unrecorded), and pushed C03,
C04 and C06. Seeded client/property/project/catalog_item for BOTH companies — without rows
on the far side, every "cannot read the other tenant" assertion passed vacuously.

Also replaced the C01 placeholder in types/supabase.ts with generated types, which is what
had been masking 43 type errors in committed code and breaking `next build` since C04.

VERIFIED: isolation suite 20/20 across three consecutive runs against the live project.
Full suite 101/101 with C07 held aside. `npm run build`, `npm run lint`, `npm run typecheck`
all green. Teardown confirmed leaving zero rows and zero auth users behind.

AWAITING HUMAN: the `company-assets` storage bucket (private) still must be created in the
Supabase dashboard — C03's migration defines its policies but buckets are not SQL-managed.

NOTE: C07 (assemblies) remains uncommitted and does not typecheck; it was held aside for
these checks and is untouched.

## C07 — feat(estimating): add assemblies with waste, packaging, and auditable takeoff math

Assembly and assembly_component tables following the C02 tenancy template, with driver-unit
and rounding-rule enums. Pure takeoff engine in lib/takeoff.ts producing raw, waste-adjusted
and purchase quantities plus a derivation string per component. Feet-inches parser and net-area
maths in lib/dimensions.ts. Measurement UI (surfaces, openings, live driver total, feet-inches
or decimal input) and an assembly detail page whose takeoff preview recomputes as waste factors
and rounding rules are edited. Six sample assemblies covering demo, water barrier, backerboard,
J-channel, siding and trim, seeded by scripts/seed-assemblies.ts.

Two real defects were found and fixed rather than papered over. The derivation string rendered
"x 0.01" where the spec's worked example requires "/ 100" — the division branch was unreachable
because it was guarded by quantityPerDriver >= 1, and a "per 100 sq ft" rate is 0.01. And the
assemblies list page referenced eleven CSS classes that had never been written, so it had been
rendering unstyled.

VERIFIED: the spec acceptance case run end to end against the live project — a 40ft x 10ft wall
with two 3x5 windows (370 sq ft net) through the seeded siding assembly produces 5 squares,
50 lin ft of starter, 1 box of nails, 9 lead hours and 7 helper hours, totalling $1,387.45,
matching the hand-computed takeoff with a derivation on every line. Migration applied via
supabase db push; types regenerated. Seed script re-run after refactoring: 6 assemblies,
21 components, cleanup left zero rows. 187 tests across 8 files. build, lint and typecheck green.

AWAITING HUMAN: the assemblies and measurement UI has not been exercised in a browser against a
real session — the pages compile and the maths underneath them is tested end to end, but no one
has typed a dimension into the field on a real device. The `company-assets` storage bucket from
C03 also remains outstanding.

## C08 — feat(estimating): add versioned estimate builder with immutable issued versions

`estimate` and `estimate_line` following the C02 tenancy template, plus the machinery
that makes Law 3 real: a trigger on each table that freezes content, money terms and
totals the moment an estimate leaves draft, and refuses inserts, updates and deletes on
the lines of a frozen estimate. A draft can only leave draft through `issue_estimate()`,
which announces itself with a transaction-local setting — so a direct
`update ... set status='issued'`, even holding the service-role key, is rejected rather
than producing an issued estimate with unfrozen totals. Three locking, idempotent SQL
functions carry the state changes: `issue_estimate`, `create_estimate_revision`,
`save_estimate_draft`.

Pure engine in `lib/estimate.ts` — optional-line filtering, totals over the billable
subset via the C05 engine, internal profitability (cost, pre-tax margin, hours by phase),
group rollups for the summary rendering, and takeoff-to-lines conversion that carries the
C07 derivation string onto each line. The builder runs the same functions in the browser
that the server runs on save and at issue, so there is no second implementation of the
money to drift.

Builder UI at `/estimates/[id]`: add from the price book, from an assembly takeoff
(reusing C07's measurement input, inserting the components as a labelled group), or free
text; reorder by drag or by up/down buttons; group headings; optional lines that price on
screen but stay out of every total until selected; markup/margin toggle; per-line
taxability; discount and deposit terms defaulted from the company profile; an
itemized-vs-summary preview of what the client will see; and an internal profitability
panel. Issued estimates render the same page read-only with "create revision" in place of
the editing controls.

VERIFIED: 215 tests across 9 files (up from 187 across 8) — `npm run build`, `npm run test`,
`npm run lint`, `npm run typecheck` all green, and a clean build from a deleted `.next`.
The estimate engine's worked example is checked against hand-computed arithmetic end to
end: a five-line siding job with one unselected option totalling $1,967.09 on a $2,005.00
subtotal, 22.77% margin on $1,904.75 of pre-tax revenue, 16 hours of siding and 6 of demo.
The isolation suite is 27 cases across 7 tables (was 20 across 5), now covering `estimate`
and `estimate_line` in both directions plus cross-tenant update and delete attempts.
Teardown verified against the live project afterwards: zero rows in every domain table and
zero leftover fixture companies. The first two migrations were applied with
`supabase db push` and types regenerated in the same breath.

AWAITING HUMAN: **`20260908000002_estimate_retire_before_purge.sql` has not been applied.**
`supabase db push` was declined by the sandbox partway through the session, so the third
migration exists as a file only, and the live project still carries the absolute
hard-delete block from the first migration. It must be pushed before the next commit.

Because of that, the acceptance case "issue → attempt edit → blocked at the DB level, and
the revision flow produces v2 with correct supersede states" is **NOT verified against the
live project** — an issued fixture cannot be cleaned up until the purge path exists, so
writing that test now would have leaked rows into the project on every run. The immutability
triggers and the revision flow are implemented and typecheck, but no one has watched the
database refuse an edit. That test is the first thing C09 should do after the push.

RESOLVED 2026-09-08 — migration applied with `supabase db push`, types regenerated (no diff:
the migration only replaces two function bodies), and the acceptance case is now proven by
`lib/estimate-db.test.ts`. See the follow-up entry below.

Also unverified: the builder has not been exercised in a browser against a real session.
The pages compile and the money underneath them is tested, but nobody has dragged a line or
issued an estimate on a real device. The `company-assets` storage bucket from C03 remains
outstanding.

## C08 follow-up — the acceptance case, proven

`20260908000002_estimate_retire_before_purge.sql` applied; all eight migrations now report
local and remote in sync. `lib/estimate-db.test.ts` is the C08 acceptance case, run against
the live project through the SERVICE-ROLE client — which bypasses RLS entirely, so what
refuses these writes is the trigger and nothing else. `npm run test:estimates` runs it alone.

VERIFIED, 20 cases, all observed passing:

- Issuing froze the expected totals onto the row ($1,335.00 subtotal, $65.63 tax on the one
  taxable line, $1,400.63 total, $1,005.00 cost, $330.00 margin).
- An issued estimate refuses: a change to its notes, a change to its total, adding a line,
  editing a line, deleting a line, deleting the estimate, a status flip back to draft, and
  a save through `save_estimate_draft`. It still allows issued → approved.
- A draft refuses a hand-written `status = 'issued'` that bypasses `issue_estimate()`, and
  stays editable afterwards.
- The revision flow: v1 clones to a v2 draft with its lines copied; v1 stays `approved`
  with a null supersede pointer while v2 is still a draft; asking for a revision twice
  returns the same v2 (idempotent); revising a draft is refused; revising with the wrong
  company id is refused; v2 is editable and re-prices; issuing v2 flips v1 to `superseded`
  with `superseded_by_estimate_id` set, and v1 keeps its own frozen totals; issuing v2 a
  second time changes nothing (idempotent).
- Retire before purge: deleting an issued estimate is refused, setting `deleted_at` then
  deleting succeeds, and the lines go with it.

Teardown verified: zero rows in every domain table and zero auth users afterwards, across two
consecutive full-suite runs.

Hook timeouts cost two rounds of leaked fixtures and are worth recording. The new suite's first
run timed out in `beforeAll` at vitest's 10s default — an auth user plus six domain rows and an
issue round-trip does not fit — and left a company, a draft estimate, two lines, two projects, a
property, a client and an auth user behind in the live project. Then the C08 rows I added to
`isolation.test.ts`'s seed pushed THAT suite over the same 10s ceiling, in both `beforeAll` and
`afterAll`, leaking two more companies: a regression I introduced with the tenancy cases and did
not catch, because the suite had passed comfortably before the two extra inserts per tenant. Both
leaks were purged by hand and verified gone. The fix is `hookTimeout: 60_000` in
`vitest.config.ts` rather than per-file arguments, so every future live-project suite inherits it.
The lesson is the one worth keeping: a hook that times out mid-seed does not clean up after
itself, so the ceiling has to be generous enough that it never trips.

Full suite 235 tests across 10 files (was 215 across 9). build, lint and typecheck green.

NOTE — `npm run build` is intermittently failing on this machine, and my earlier claim in this
session that it "no longer reproduces" was wrong. It failed three times, passed after
`rm -rf .next`, then failed three more times later, and has since passed eleven consecutive
runs including after regenerating types, touching files and adding and removing files. The
stack is inside webpack's own filesystem snapshot code — `FileSystemInfo` hashing a directory
entry whose `hash` is undefined — not in application code, and the same tree builds clean
repeatedly. Clearing `.next` resolves it every time. I could not find a deterministic trigger,
so nothing was changed to work around it; if it recurs, `rm -rf .next` is the fix.

AWAITING HUMAN: the builder still has not been exercised in a browser against a real session —
nobody has dragged a line, run a takeoff into an estimate, or issued one on a real device. The
`company-assets` storage bucket from C03 also remains outstanding.

RESOLVED 2026-09-12 — both done. See the browser-verification entry below; the bucket now exists
(private, 5 MB, image MIME types matching pages/api/company/logo.ts) and a logo upload, signed
URL and delete were round-tripped through it.

## C08 follow-up — driven in a browser, and one real defect found

The estimate builder has now been used against a real session, and it found a pricing bug that
every other layer of verification had missed.

WHAT WAS EXERCISED, all against the live project with a seeded demo tenant: sign-in and the
session handshake; the project page's estimate tab and list; creating a draft; an assembly
takeoff driven from the C07 measurement input (20 lin ft of J-channel, surfaces resolving to a
driver quantity, three components inserted as a labelled group with their derivations intact);
a price-book search and insert; a free-text optional line; live totals; the internal
profitability panel; the itemized preview; issuing; the read-only frozen rendering; and the
revision flow through to an editable v2 with its lines cloned. The ~300 lines of CSS written
for this commit render correctly — which is the check C07 failed, and the reason this pass was
worth doing.

THE DEFECT. Takeoff-inserted lines ignored each catalog item's `default_markup_bp` and priced
off the estimate's own rate alone. That rate defaults to zero, so inserting a takeoff into a
new estimate quoted every material AT COST, and the profitability panel dutifully reported 0%
margin. The same item added from the price book carried its markup, so one catalog item had two
different prices depending on how it reached the estimate:

    TRIM-JCHAN   cost $0.89   own markup 30%   price book $1.16   takeoff $0.89
    FST-NAIL15   cost $45.00  own markup 20%   price book $54.00  takeoff $45.00

Nothing caught this. The unit tests passed a markup in explicitly, so they never exercised the
default; the database tests assert on totals computed from whatever prices they were handed; the
build and typecheck have no opinion about pricing policy. It took inserting a takeoff and reading
a 0% margin off the screen.

THE FIX: `pricingBpFor()` in lib/estimate.ts is now the single place that decides which rate
prices a catalog-sourced line — the item's own markup beats the estimate's blanket rate in markup
mode, and margin mode always uses the estimate rate, since there is no per-item equivalent. Both
the price-book picker and `linesFromTakeoff` call it, so the two paths cannot diverge again. Five
regression tests cover it, including the zero-rate case that produced the at-cost quote.

VERIFIED: the fix confirmed in the browser — a freshly inserted J-channel takeoff now prices at
$1.16 and $54.00 where it previously read $0.89 and $45.00, while the already-cloned lines keep
their frozen prices. 240 tests across 10 files. build, lint and typecheck green.

The `company-assets` bucket was also created (private, 5 MB limit, the four image MIME types the
logo route accepts), closing a C03 hand-off that had been open since that commit and that would
have blocked C09, which stores generated PDFs to Storage and puts the company logo on the
letterhead. A logo upload, signed URL and delete were round-tripped through it. Note for C09:
buckets are not SQL-managed, so a `documents` bucket will need the same treatment.

AWAITING HUMAN: nothing outstanding from C08.

## chore — storage buckets declared in SQL, ahead of C09

C09 stores generated PDFs to Storage, so it needs a `documents` bucket. C08 left a note that
this would need the same by-hand dashboard creation `company-assets` got. Doing it at the start
meant first checking whether by-hand was actually required. It is not, and it never was.

THE CORRECTION. C03 recorded that a Storage bucket "cannot be created via SQL migration" and
made it a dashboard step. `storage.buckets` is an ordinary base table. Creating a bucket is an
INSERT into it. Three facts, each checked against a live Supabase project on this org rather
than recalled:

    storage.buckets relkind                                    'r' (base table, not a view)
    has_table_privilege('postgres','storage.buckets','INSERT')  true
    pg_roles.rolbypassrls where rolname='postgres'              true  (table RLS is no obstacle)

`db push` connects as `postgres`, so a migration can do this. One wrong sentence in C03 became
an AWAITING HUMAN line that C03, C04, C06, C07 and C08 each carried forward, and that C09 was
about to inherit. That is the actual cost worth recording — not the bucket.

WHAT WAS WRITTEN. `supabase/migrations/20260917000000_storage_buckets.sql` declares both
buckets as one idempotent `insert ... on conflict (id) do nothing`:

    documents        private, 25 MB, application/pdf only
    company-assets   private,  5 MB, the four image types pages/api/company/logo.ts accepts

`company-assets` is backfilled because it existed only as a hand-made row in one project's
dashboard, so a fresh ref could not come up from migrations alone. `do nothing` means the live
bucket is never reconfigured underneath whoever created it.

Storage policies on `storage.objects` are deliberately NOT here — C03 owns the `company-assets`
policies (applied) and C09 owns the `documents` ones. So `documents` arrives private and
reachable only by the service-role key until C09 adds them, which is the safe direction for a
bucket to be incomplete in.

VERIFIED: the INSERT parses and plans against a real Supabase `storage.buckets` — column names,
types and the `on conflict (id)` arbiter all resolve — checked with `PREPARE`, which parses and
plans without executing. The target project's bucket list was re-read afterwards and was
unchanged, so nothing was written anywhere. `build`, `lint` and `typecheck` green.

`test` is NOT fully green in this container, and the file count is the tell CLAUDE.md asks for:
**2 failed | 8 passed (10 files), 193 tests passed** — against the 240 tests across 10 files C08
recorded. `lib/isolation.test.ts` and `lib/estimate-db.test.ts` both wrap their entire body in an
`if (!SUPABASE_URL || !ANON_KEY || !SERVICE_KEY) { warn } else { describe(...) }` guard, so with
no credentials present the file defines no suite at all and vitest reports "No test suite found
in file" as a FAILURE. Confirmed pre-existing and unrelated to this commit: `git stash -u` and a
re-run give the identical 2 failed | 8 passed (10) / 193 passed. It is the absent credentials,
not the change. The M1 tenancy gate is therefore UNVERIFIED in this session — it was last proven
green at C08, and nothing here touches tenancy, but that is inference rather than an observation.
Worth noting that the guard fails loudly instead of silently reporting a smaller green run, which
is the better of the two behaviours given this gate went quietly dead for four days once.

NOT VERIFIED, and the reason: the migration has not been run, and the `documents` bucket does
not exist yet. **No PaperTrail Supabase project is reachable from this session.** There are no
Supabase environment variables and no `.env`; the CLI is not linked (`db push` fails with
`LegacyProjectNotLinkedError`, despite CLAUDE.md saying the link is in place — that claim holds
for someone's local checkout, not for a fresh container); and of the four projects the account
can see, none is PaperTrail — one is an unrelated auction/marketplace schema, two are paused
under unrelated names, and the fourth is ACTIVE_HEALTHY but times out on every connection
attempt, so it could not even be inspected. So this commit could not create the bucket, only
make creating it a migration instead of a dashboard errand.

Note that `supabase/migrations/20260904000001_company_profile.sql` still carries the incorrect
"buckets are not SQL-managed" comment in its header. It is an applied migration and is not
edited; the correction lives in the new migration's header and in CLAUDE.md.

AWAITING HUMAN: run `npx supabase db push` (with the CLI linked, or apply the one statement in
the SQL editor and `migration repair --status applied 20260917000000`), then confirm both
buckets exist and `documents` is private. No type regeneration is needed — `gen types` covers
the `public` schema and this migration adds nothing there. C09 is otherwise unblocked: its own
migration adds the `document` table and the `documents` storage policies.

RESOLVED 2026-09-17 — `db push` run by the repo owner; the migration is applied and the
`documents` bucket exists. NOT observed by the session that wrote this: it still has no
credentials and no reachable project, so this records what the owner reported, not something
verified here. The two things that would confirm it, for whoever next has access: `documents`
and `company-assets` both present in `storage.buckets`, both with `public = false`. No type
regeneration was needed and none was expected.

## C09 — feat(documents): add deterministic PDF generation with hashing and atomic numbering

The `document` table, server-side PDF rendering on company letterhead, sha256 hashing, atomic
per-company-per-kind numbering, and session-authorized downloads.

WHAT MADE THIS COMMIT DIFFERENT: a local Postgres 16 was stood up and the whole migration chain
applied to it, so for the first time in this project the SQL was EXECUTED before being committed
rather than reasoned about. That is also how both defects below were found. The hosted project is
still unreachable from this session — the local cluster is a stand-in for the SQL, not for the
project.

### Determinism, which is the whole point

Regenerating an issued version must produce byte-identical output, because the sha256 is the
evidence. Four sources of drift were pinned:

    pdf-lib metadata     CreationDate/ModDate/Producer/Creator set from the frozen issued_at
    money formatting     formatCentsStable() in lib/money.ts — hand-grouped, no Intl/ICU
    date formatting      UTC against a fixed month table, never toLocaleDateString
    fonts                standard-14 by name, so no font binary or version in the output

VERIFIED: two renders of the same model hash identically, including across a one-second sleep and
across a process timezone change (Asia/Tokyo vs America/Anchorage). Determinism is not achieved by
ignoring the input — changing a total or the document number changes the hash, both asserted.
Independently confirmed with poppler's `pdfinfo`, which is not pdf-lib and has no stake in the
answer: `Producer: PaperTrail`, `CreationDate` and `ModDate` both `Thu Sep 17 14:30:00 2026 UTC`.

### Two defects found, both by testing rather than by reading

**`lpad` truncates.** `lpad(n::text, 4, '0')` renders document 10000 as `EST-1000` — the same
client-facing number as document 1000, from a number that is unique in the database. Postgres
lpad treats the width as exact, not as a minimum. Now `greatest(4, length(n::text))`. A contractor
reads these numbers aloud to clients; two documents answering to `EST-1000` is a dispute, which is
the exact thing this product exists to prevent. Caught by testing the 10000 boundary, not the
happy path.

**`getModificationDate()` lies.** The test asserting the frozen ModDate failed while the
determinism tests passed — a contradiction, since a varying ModDate would break byte-equality.
Reading the raw bytes settled it: `ModDate = D:20260917143000Z` is correctly in the file, and
pdf-lib RECOMPUTES ModDate when a document is loaded. The renderer was right and the test was
wrong. The assertion now reads the bytes, which is what gets hashed anyway. Worth recording
because the instinct was to "fix" correct production code to satisfy a bad test.

### Numbering

`document_counter` plus `INSERT ... ON CONFLICT DO UPDATE ... RETURNING`, one row per company per
kind. The upsert takes a row lock, so concurrent callers serialize rather than both computing the
same next number from a stale read. A rolled-back caller leaves a gap, never a duplicate: a
missing EST-0007 is a question, a second EST-0006 is a dispute.

VERIFIED against the local Postgres with two genuinely concurrent sessions: session 1 opened a
transaction, allocated, and held the lock for two seconds; session 2 started at 06:33:00, BLOCKED,
and completed at 06:33:01 — after session 1 committed — with number 2. Distinct and sequential,
observed rather than argued. Sequential allocation, per-kind independence and per-company
independence were each confirmed the same way, as were: a duplicate version refused, a duplicate
number refused, a malformed sha256 refused, and update and delete on a document row both refused
by the freeze trigger with the intended messages.

### The rest

Letterhead with logo, legal name/DBA, address, licence and insurance; client and property blocks;
itemized or summary lines; totals with deposit; terms, notes and a signature block. Print-safe US
Letter, and grayscale-legible in the strict sense that no information is carried by colour — an
optional line says "optional" rather than being blue.

`sanitizeForPdf()` exists because pdf-lib THROWS on characters the standard-14 fonts cannot
encode, and en-dashes and curly quotes arrive whenever a description is pasted out of a supplier's
web page. Without it a real-world paste is a 500 on issuing.

Issuing now takes the snapshot automatically. A generation failure does NOT fail the issue: the
estimate is already frozen and committed by then, and reporting failure would tell the contractor
their estimate did not go out when it did.

The download route re-hashes the stored bytes and refuses to serve a mismatch. That is what the
stored hash is for — serving an altered file as the issued one is precisely the failure the
evidence chain exists to prevent.

VERIFIED: 219 tests across 9 files passing (193 before). 26 new, covering determinism, wrapping,
sanitisation, pagination and the stable money formatter. `build`, `lint` and `typecheck` green.
The acceptance case was rendered and READ, not merely asserted on: a 30-line estimate with a long
rural address produces three US Letter pages with the long descriptions wrapping inside their
column, the money columns aligned, the column header repeated after the page break, and the footer
numbering pages 1-3.

NOT VERIFIED, and precisely why:

- **The migration is not applied to the hosted project.** It applies cleanly to a local
  Postgres 16 with all ten migrations in order; the project runs Postgres 17 and is unreachable
  from this session. Nothing here is version-specific, but that is inference.
- **Nothing has touched Supabase Storage.** Upload, download and the `documents` bucket's RLS
  policy are unexercised — there is no Storage in a bare Postgres. The policy is a copy of
  C03's proven `company-assets` shape against the same `storage.foldername(name))[1]` idiom.
- **`lib/document-db.test.ts` has never run.** It is the supabase-js-mediated version of the
  numbering, immutability and tenancy checks, and needs credentials. The behaviours it asserts
  were each proven directly in SQL as described above; what is unproven is that they survive
  the PostgREST round trip. `npm run test:documents` runs it.
- **No browser has seen any of this.** No route has served a request.
- `npm run test` now reports **3 failed | 9 passed (12 files)** — the third being this new
  live-database suite, failing to collect for the same missing-credentials reason as the other
  two. Check the FILE count, per CLAUDE.md.

`types/supabase.ts` was regenerated by a real `supabase gen types` run against the local cluster
rather than hand-edited. That cluster cannot know the project's `graphql_public` schema or its
PostgrestVersion, so only the generated `public` block was taken and every other region was
asserted byte-identical to the committed file before writing. Re-run `gen types --linked` after
applying the migration to confirm against the real project.

AWAITING HUMAN: apply `20260917000001_documents.sql` with `npx supabase db push`, regenerate types
in the same breath, then run `npm run test:documents` and `npm run test:isolation`. After that,
issue an estimate in a browser and open the PDF — C08's lesson was that a browser pass found a
pricing defect that every other layer had missed, and nothing here has been near a real request.

## chore — package-lock.json resynced so a cold container can install

A fresh session could not install at all. `npm ci` refused outright with `EUSAGE`:

    npm ci can only install packages when your package.json and package-lock.json
    are in sync. Please update your lock file with npm install before continuing.
      Missing: @emnapi/runtime@1.11.3 from lock file
      Missing: @emnapi/core@1.11.3 from lock file
      Invalid: lock file's @emnapi/wasi-threads@1.2.1 does not satisfy @emnapi/wasi-threads@1.2.3

That is a hard failure, not a warning — it exits before writing `node_modules`, so with no
dependencies on disk every one of the four gates fails with `next: not found` and the repo
looks broken for a reason that has nothing to do with its code. Worth recording because it
costs a cold session its first ten minutes before any real work starts.

WHAT CHANGED. `npm install` to let npm resolve and rewrite the tree, nothing more. The diff is
48 insertions and 15 deletions confined to the `@emnapi/*` wasm shims
(`core`, `runtime`, `wasi-threads`) that hang off `@unrs/resolver-binding-wasm32-wasi`, a
transitive of ESLint's resolver. **No first-party dependency moved** — `package.json` is
untouched, and no direct dependency changed version. These are optional wasm fallbacks that
never load on this platform, which is why the drift went unnoticed: the previous session ran on
a tree that was already installed.

VERIFIED, in this order and all observed rather than assumed:

- `npm ci` now exits 0 from a deleted `node_modules` — this is the actual claim of the commit,
  so it was run rather than inferred from `npm install` having succeeded.
- All four gates re-run against that fresh `npm ci` tree, not the `npm install` one:
  `build` 0, `lint` 0, `typecheck` 0.
- `test` is at the same **2 failed | 8 passed (10 files), 193 tests passed** the previous commit
  recorded. Unchanged by this commit, and the file count is the check CLAUDE.md asks for.

STILL NOT VERIFIED, carried forward unchanged from the previous commit. `lib/isolation.test.ts`
and `lib/estimate-db.test.ts` define no suite without Supabase credentials, so vitest reports
each as a failed file. **The M1 tenancy gate is therefore UNVERIFIED in this session** — last
proven green at C08. Nothing here touches tenancy, but that is inference, not an observation.

No PaperTrail Supabase project is reachable from this session either, so
`20260917000000_storage_buckets.sql` remains unapplied and the `documents` bucket still does not
exist. Of the four projects the account can see: two are INACTIVE (paused); `Sat_Early_Endeavor`
is ACTIVE_HEALTHY but is the unrelated auction/marketplace schema; `color-pebble-hovel` is
ACTIVE_HEALTHY but times out on every connection, so it could not be inspected and cannot be
ruled out. A further probe of it was not possible — the Supabase MCP session dropped and asked
for a re-authentication that cannot be performed from here.

AWAITING HUMAN, unchanged and now blocking the next commit:

- Point the session at a PaperTrail project (or authorise creating one and running all nine
  migrations), then `npx supabase db push` and confirm both buckets exist and `documents` is
  private. C09 writes PDFs into `documents`, so this stops being a loose end at the next commit.
- `prompts/README.md` still lists C08 as `next` and C09 as `planned`; C08 shipped in b9d5a13.
  Left alone deliberately — `prompts/` is verbatim source material under CLAUDE.md, so the
  status table is not something this chore should edit on its own initiative.

**Superseded in part.** Everything above was observed against the pre-C09 tree, before PR #3
was merged and before Supabase was reachable. The "no project is reachable", "buckets
unapplied" and AWAITING HUMAN lines were true when written and are not any more — see the next
entry, which corrects each of them. The verification numbers above still stand as a record of
that tree.

## C09 adopted from PR #3, and the database reconciled to it

Supabase became reachable for the first time, and what it revealed is the entry worth reading:
**C09 existed twice, in two incompatible versions, and neither was on `main`.**

WHY NO EARLIER SESSION FOUND THE PROJECT. It was never missing. `Trailing_papers`
(ref `ocghrrsotgprgrbvgyel`) sits in a **different Supabase organisation** from the four
projects earlier sessions enumerated, so every one of them concluded from a complete and
correct listing that no PaperTrail project existed. A second obstacle sat behind it: this
container's egress proxy refused `ocghrrsotgprgrbvgyel.supabase.co` and `api.supabase.com` with
`403 connect_rejected`, because the cloud environment's allowlist was empty. A `trailing-papers`
environment now allows the four Supabase hosts; both were confirmed answering afterwards.

Two notes in this file were already stale and are withdrawn: `20260917000000_storage_buckets.sql`
**was** applied (on 2026-10-02 — `documents` was created then), and both buckets exist with the
declared settings. The AWAITING HUMAN line six commits carried was closed by someone, unrecorded.

THE DIVERGENCE. PR #3 held a complete C09 (2920 lines, three commits, open since 2026-09-17,
never merged) whose migration `20260917000001_documents.sql` had **never been applied** — it was
proven against a local Postgres 16. Meanwhile the live database carried a migration recorded as
`20260918000000_documents`, applied 2026-10-02, **whose source exists in no commit, no branch and
no PR** — only as statements inside `supabase_migrations.schema_migrations`. The two were not a
renumbering of each other:

    PR #3                                  live database
    document_counter                       document_number_counter
    number, related_id, number_text        document_number, related_entity_id
    document_freeze() trigger              (none)
    lpad(n, greatest(4, length(n)), '0')   lpad(n, 4, '0')
    record_document(), document_number_text()   (neither)

The live version therefore carried the exact defect PR #3 documents finding and fixing — `lpad`
truncates, so document 10000 prints as `EST-1000`, colliding with document 1000 — and had **no
immutability trigger at all**, which is Law 3 unenforced on the table whose whole purpose is to
be evidence. PR #3's TypeScript could not run against it either way. Adopting PR #3 was the
instruction; this entry records what that cost.

RECONCILIATION, in order, each step verified before the next:

1. Dropped the orphan objects: the storage policy, `estimate_pdf_document_id_fkey` and its index,
   `document` (2 rows), `document_number_counter`, `allocate_document_number`, `document_kind`.
2. Purged leaked fixtures — two tenants both named _Document Generation Test Co LLC_, left by the
   2026-10-02 run, teardown in FK order (retire the issued estimates with `deleted_at` first,
   since C08's trigger refuses to purge a non-draft; then lines, estimates, projects, properties,
   clients, app_users, `auth.users`, companies). This mattered beyond tidiness: both tenants' only
   estimates held the sole non-null `pdf_document_id` values, and PR #3's foreign key could not be
   added while they dangled. `dangling_ptrs` read 0 afterwards.
3. Applied PR #3's migration. The SQL sent was **verified byte-identical to the committed file by
   sha256** (`178dd9e9…7da4`) before any DDL ran, rather than retyped and hoped over.
4. Repaired the history: deleted the `20260918000000` row and inserted `20260917000001`,
   `documents`. The ten rows now match the ten files in `supabase/migrations/` exactly.

VERIFIED afterwards: `document_number_text('estimate', 10000)` returns **`EST-10000`**, not the
colliding `EST-1000`, and 1 → `EST-0001`, 7 → `INV-0007`, 42 → `SIG-0042`, so four is a floor and
not a ceiling; the `document_freeze` trigger is present; both tables, all four functions, the
`estimate_pdf_document_fkey` constraint and the storage policy exist; the orphan table is gone.
`build` 0, `lint` 0, `typecheck` 0, and `test` at **3 failed | 9 passed (12 files), 219 passed** —
the same numbers PR #3 recorded, so merging and reconciling moved nothing.

A MISTAKE, recorded because it wrote to the live database. While probing, `allocate_document_number()`
was called inside what was described as a read-only query. It is not read-only: it upserts. The
counter was empty, so the call inserted a row and burned `EST-0001` for _Ridgeline Exteriors LLC_,
the browsable demo tenant, with no document to show for it. It was reverted with a guarded delete
(conditional on that company having no documents) and the counter confirmed back at 0 rows. No
document row or PDF was touched. The lesson is narrow and worth keeping: in this schema the only
safe function to call while looking around is `document_number_text()`, which is `immutable`.

NOT VERIFIED, and precisely why:

- **The M1 tenancy gate is still unproven, and has been since C08.** `test:isolation`,
  `test:estimates` and `test:documents` guard their entire body on the service-role key, which
  no session has ever had, so each defines no suite and vitest reports it as a failed _file_ —
  the file count, not the test count, is the tell. 219 tests passing is 9 files, not 12.
- **Nothing has exercised Storage.** C09's upload and download paths remain untouched.
- **No browser has served a C09 route.** C08's lesson was that a browser pass caught a pricing
  defect every other layer missed; nothing here replaces that.
- `types/supabase.ts` still reports `PostgrestVersion: "14.5"` from PR #3's local cluster where
  the live project reports `14.17`. Left alone deliberately: the file is generated and CLAUDE.md
  forbids hand-editing it, and a real `gen types --linked` cannot run from this container.
- Two orphaned PDFs remain in the `documents` bucket under the purged tenants' folders.
  `storage.objects` refuses direct SQL deletes (`storage.protect_delete()`), which also aborted
  and rolled back the first teardown attempt — caught, re-run without that step, nothing lost.

AWAITING HUMAN:

- Add `SUPABASE_SERVICE_ROLE_KEY` as an environment variable on the cloud environment. It is the
  one thing standing between this repo and a proven tenancy gate; it cannot be a network secret,
  because the suites read `process.env` rather than making a request.
- Remove the two orphaned PDFs via the Storage API or the dashboard.
- `prompts/README.md` still lists C08 as `next` and C09 as `planned`; both have shipped.

## C09 follow-up — the M1 gate is green, and `document` gets a purge path

THE GATE. With `SUPABASE_SERVICE_ROLE_KEY` finally present, the three credential-guarded suites
collected and passed for the first time. Run in a worker session on the same cloud environment,
against the live project, file counts quoted as CLAUDE.md asks:

    npm run test:isolation     Test Files  1 passed (1)      Tests  27 passed
    npm run test:estimates     Test Files  1 passed (1)      Tests  20 passed
    npm run test:documents     Test Files  1 passed (1)      Tests  12 passed
    npm run test               Test Files 12 passed (12)     Tests 278 passed

**The M1 tenancy gate is green for the first time since C08**, and `test:documents` has now run
somewhere at all, which it never had. The arithmetic is worth recording because it is what rules
out the failure mode CLAUDE.md warns about: the previous full run was 219 tests over 9 of 12
files; 219 + 27 + 20 + 12 = 278 and 9 + 3 = 12. Every file collects. No suite is silently absent.

The key was validated before anything ran — `ref = ocghrrsotgprgrbvgyel`, `role = service_role`
decoded from the JWT, plus a live authenticated request returning 200. A first attempt was
aborted because the key configured then belonged to a different project; nothing was written by
it, and the database was re-read afterwards to confirm that.

THE DEFECT THE GATE EXPOSED. The runs leaked fixtures into the live project: +4 companies,
+2 estimates, +2 documents, +12 counters (doubled because the documents suite runs both
standalone and inside the full run). `auth.users` was unaffected, so user teardown works.

This is structural, not a sloppy teardown, and C09 predicted it: a document row cannot be
deleted, and `document.company_id` is `on delete restrict`, so the company that owns a document
can never be torn down. C09's own DECISIONS line says the cost "lands on test teardown, which
cannot remove its own fixtures and says so rather than failing silently" — and it did say so,
in stderr, rather than passing quietly. Left alone, every future run would strand more.

THE FIX — `20261122000000_document_purge_path.sql`. C08 solved the same problem for estimates
twice, and this copies the second pattern rather than the first. Retire-before-purge needs a
`deleted_at` column, and C09 forbids one explicitly: `document` has no `deleted_at` and no
`updated_at` on purpose, so adding one would mean permitting an UPDATE to the single table whose
whole value is never being updated. Instead the trigger now admits a DELETE only when the exact
document id has been named in `papertrail.purging` earlier in the same transaction — the same
session-setting guard C08 already uses for `papertrail.issuing`. A purge is two deliberate
statements; a single stray DELETE is still refused. No helper function was added, because a
`security definer` purge function would bypass RLS for whoever could execute it.

VERIFIED, each observed rather than assumed:

- The live function body is **byte-identical to the committed file** — `md5(prosrc)` from
  `pg_proc` and an md5 of the file's `$fn$…$fn$` body both give `4b41248880bf…208f`, 723 bytes.
- An unguarded `delete from public.document` is still **refused** with `42501` and the new
  message. The law still holds; this was checked before the purge path was used for anything.
- An `update` is still refused **even with `papertrail.purging` set to that row's id** — the
  guard unlocks DELETE only and widens nothing else. That is the claim the header makes, so it
  was tested rather than asserted.
- The leaked fixtures are gone and the project is back to its exact baseline: 2 companies,
  2 estimates, 0 documents, 0 counters, 2 `auth.users`, 0 rows matching `c09-%`.
- `gen types` output is unchanged by this migration, and that is checkable rather than hopeful:
  functions returning `trigger` are not emitted into `types/supabase.ts` — `document_freeze`,
  `set_updated_at` and `estimate_freeze_issued` all exist in the database and none appears in the
  generated file, while `record_document` (returning `document`) does. This migration replaces a
  trigger function body and adds no table, column, enum or callable function.

NOT VERIFIED:

- **The purge path is not wired into `lib/document-db.test.ts` teardown.** The migration makes
  cleanup possible; the suite still does not do it, so the next run will leak again and need the
  same manual purge. That change touches a currently-passing test file and cannot be verified
  from a container without the service-role key, so it is left as the next step rather than done
  blind.
- The live suites were not re-run after this migration. It only narrows what `document_freeze`
  refuses, and the suites never delete documents, so nothing in them should change — but that is
  inference.
- Storage is still untouched: the two orphaned PDFs from 2026-10-02 remain, and no browser has
  served a C09 route.

AWAITING HUMAN:

- Decide whether to wire the purge path into the documents suite's teardown (recommended, and it
  needs a worker run with the key to verify).
- Remove the two orphaned PDFs via the Storage API or the dashboard.
- `prompts/README.md` still lists C08 as `next` and C09 as `planned`; both have shipped.

## C09 follow-up — the purge path wired into teardown, and a correction

Wiring the purge path into `lib/document-db.test.ts` broke the design from the previous entry
and found two more teardown bugs. All three are fixed here.

THE DESIGN WAS UNREACHABLE. `20261122000000` requires `set_config('papertrail.purging', …)` and
the `DELETE` to share a transaction. The suite talks to the database through the Supabase JS
client, which goes via PostgREST, where **every call is its own transaction** — so the two can
never see each other and the guard was unusable from the one caller it was built for. The
previous entry's claim that no helper should exist "because it would have to be `security
definer`" is **withdrawn**: it does not have to be. `20261122000001` adds
`purge_document(uuid)` as SECURITY INVOKER (`prosecdef = false`, checked), which packages the
two statements into one transaction while granting nobody a capability they lacked —
service_role already had it, and an `authenticated` caller still meets RLS with no DELETE policy
on `public.document`. EXECUTE is additionally revoked from `public`, `anon` and `authenticated`
and granted only to `service_role`; verified with `has_function_privilege`: service_role true,
authenticated false, anon false, and `document` still has 0 DELETE policies.

TWO MORE TEARDOWN BUGS, both of which the live run's drift had already paid for:

- **Issued estimates were never retired.** The teardown called `delete` on `estimate` directly,
  which C08's trigger refuses for a non-draft row. PostgREST returned an error nobody read, so
  the estimate survived — that is the `+2 estimates` in the previous entry's drift, and it was
  never the documents' fault.
- **`document_counter` was never cleaned.** Those rows are company-scoped with `company_id`
  `on delete restrict`, so they block the company exactly as documents do — the `+12 counters`.

The teardown now retires before purging, deletes in the order the schema forces (lines →
estimates → documents via the RPC → counters → project/property/client → company), covers _both_
fixture companies rather than only A, collects every failure, and **throws** if anything remains
instead of warning. A teardown that leaks quietly is what let this accumulate for a whole run.

TYPES. `purge_document` returns `integer`, so unlike the previous migration this one does change
`gen types` output and the file had to be updated. It was updated by splicing, not rewritten —
and the reason is worth recording, because writing the generator's output wholesale would have
been a regression: a `generate_typescript_types` run for this project returns the **`public`
schema only** (15 tables), while the committed file carries a `graphql_public` block too and
pgcrypto's `dearmor` / `gen_random_uuid` / `gen_salt` / `pgp_armor_headers` (23 table blocks in
all). Replacing the file would have deleted all of that. So the two real deltas were taken
verbatim from the generator — the `purge_document` signature, placed alphabetically, and
`PostgrestVersion` `14.5` → `14.17` — which is exactly the splice-and-verify approach C09 used
and documented for the same reason. The stale PostgrestVersion recorded as outstanding two
entries ago is now correct.

VERIFIED: `purge_document`'s live body is byte-identical to the committed file (`md5(prosrc)` and
an md5 of the file's `$fn$…$fn$` body both `9481239e…4648`, 531 bytes). `build` 0, `lint` 0,
`typecheck` 0 — and typecheck passing is the real check on the splice, since it is what resolves
`admin.rpc('purge_document', …)`. `test` reads `3 failed | 9 passed (12)` / 219 in this
container, which is the credentials guard, not a regression.

NOT VERIFIED: **the new teardown has not run.** That needs a session holding the service-role
key; a worker run is queued and its result belongs in the next entry. Until it reports, the claim
that the leak is fixed is a design argument, not an observation. The two orphaned PDFs from
2026-10-02 are also still in the bucket.

## C09 follow-up — the teardown fix verified, and the bucket emptied

The previous entry's claim was a design argument. It has now been run, in a session holding the
service-role key, and the result is observed rather than inferred.

ZERO DRIFT. The same count query was taken before the runs, after `test:documents`, and again
after a full `npm run test`. All three are identical:

    companies=2  estimates=2  documents=0  counters=0  users=2  fixtures=0

That is the baseline exactly, on every column, in both directions. No stranded `c09-%` company.
The teardown's new throw-on-incomplete-cleanup path never fired, because there was nothing left
to report. Verified independently from this session afterwards, against the same project, with
the same numbers — plus `purge_document` present and 12 history rows matching the 12 migration
files on disk.

    npm run test:documents    Test Files  1 passed (1)       Tests  12 passed (12)
    npm run test              Test Files 12 passed (12)      Tests 278 passed (278)

**`lib/document-db.test.ts` no longer leaks.** Two consecutive runs left the live project
bit-for-bit identical, where one run previously stranded 4 companies, 2 estimates, 2 documents
and 12 counters.

STORAGE IS NOW CLEAN. The two PDFs orphaned on 2026-10-02 were removed through the Storage API
with the service-role key — `storage.objects` refuses direct SQL deletes, which is what made this
a hand step. Both returned HTTP 200, and the result was checked three ways: SQL says 0 objects in
every bucket, a Storage API listing of `documents` returns `[]`, and a direct GET of each path now
404s. Confirmed from this session too: 0 objects across all buckets. Only those two paths were
targeted.

ONE DOCUMENTATION WART, deliberately not fixed. `20261122000000_document_purge_path.sql` still
says in its header "No helper function is added on purpose", which `20261122000001` then
contradicts by adding one. Applied migrations are never edited, so the correction lives in the
newer migration's header (which withdraws the claim explicitly and says why) and in DECISIONS,
not by rewriting history. Worth knowing before that header misleads someone the way C03's one
wrong sentence did for six commits.

VERIFIED: nothing was edited, committed or schema-changed by the verification run; it reported a
clean tree at `ac4572d`.

AWAITING HUMAN: a browser pass on C09 — issue an estimate and open the generated PDF. Storage
upload and download have still never served a request, and C08's browser pass is what caught a
pricing defect every other layer of verification had missed.

## docs — migration count corrected from eleven to twelve

A one-word fix, recorded because this repo has twice paid for a single wrong sentence left
standing in its own instructions. The previous entry's CLAUDE.md update said "all eleven
migrations are applied"; it was written before `20261122000001_purge_document_rpc.sql` existed
and the count was never revisited. `supabase/migrations/` holds twelve `.sql` files (plus
`.gitkeep`), and `supabase_migrations.schema_migrations` holds twelve rows — both counts observed
rather than assumed, and they agree.

VERIFIED: `build` 0, `lint` 0, `typecheck` 0; `test` unchanged at `3 failed | 9 passed (12)` /
219 passed in a container without the service-role key, which is the credentials guard.

## C09 browser pass — one client-facing defect found and fixed, four more recorded

C08's lesson repeated itself exactly. Every layer of verification passed C09 — 278 tests, four
green gates, byte-identical determinism, a hash check on every download — and the first time
anyone looked at a rendered page, the body was wrong.

WHAT RAN, against the live project with the demo tenant. Sign-in; the project's estimate tab;
**Path A**, the retry route on issued v1 which had no document (`POST /api/estimate/:id/document`
→ 201, `EST-0001`); **Path B**, issuing draft v2 so the snapshot is taken automatically
(`POST …/issue` → 200, `EST-0002`, `document_error: null`); downloading both through the
session-authorized proxy (200, `content-type: application/pdf`, body hashing to the
`x-document-sha256` header); and rendering both to PNG and **looking at them**. A 300×100 PNG was
also uploaded through the real `/settings/company` UI → `POST /api/company/logo` 200, so the
letterhead logo branch rendered for the first time, and `company-assets` served its first object.

THE DOCUMENT IS GOOD. Single page, 612×792 Letter, correct legal name (not the DEMO display
name), address and contact, logo at the right aspect ratio, CLIENT and PROPERTY blocks, grouped
line items, totals, deposit, terms, signature block, footer "Page 1 of 1". Nothing clipped,
nothing overlapping, nothing off the page, no blank where a number belongs. Metadata carries
`CreationDate = issued_at`, not generation time, which is what makes the hash stable.

**THE DEFECT: every takeoff derivation printed `?` where the engine wrote `→`.** On the page:

    20 lin ft × 1 = 20 lin ft × 1.10 waste = 22 ? 25 lin ft (pkg of 12.5)

`sanitizeForPdf()` folds curly quotes, en/em dashes, ellipsis, nbsp, bullets, ™, ® and °, then
turns anything outside `0x20–0x7e` / `0xa0–0xff` into `?`. `×` and `÷` are Latin-1 and survive;
`→` (U+2192) is not. And `→` is **not pasted input** — `buildDerivation()` in `lib/takeoff.ts`
writes it on every assembly-derived line (lines 268 and 271), and `lib/estimate.test.ts:411`
asserts it verbatim. So this fired on the happy path, on every assembly line, of every estimate
PDF ever generated.

Worse than cosmetic: `= 22 ? 25 lin ft` no longer says the 22 was **rounded up to** 25, which is
the only thing the derivation exists to say. The audit trail C09 is built to produce was being
destroyed in the one artifact a client actually sees.

WHY EVERY LAYER MISSED IT. `lib/pdf.test.ts` tested `sanitizeForPdf` against an en-dash, a curly
quote, ™, ° and an emoji — all characters a _supplier_ sends. It never tested the character
_this app writes itself_. The fix is one line; the regression test is the point, so two were
added: the literal derivation string, and a structural one that runs the real `computeTakeoff()`
output through the real `sanitizeForPdf()` and asserts no `?` survives, so the next
unrepresentable glyph added to a derivation fails in CI instead of on a client's estimate.

VERIFIED, first-hand in this session rather than relayed. The credentials finally reached this
container, and Node's `fetch` ignores `HTTPS_PROXY`, so `NODE_USE_ENV_PROXY=1` is what lets the
live suites run here at all — worth knowing, because without it they fail with `ENOTFOUND` and
look like a broken project:

- Both new tests **fail without the fix** and pass with it (the fix was stashed to confirm).
- `npm run test:isolation` → `Test Files 1 passed (1)`, `Tests 27 passed` — **the M1 gate, run
  and observed here, not taken from a worker's report.**
- `npm run test` → `Test Files 12 passed (12)`, `Tests 280 passed` (278 + the 2 new).
- `build` 0, `lint` 0, `typecheck` 0. Typecheck earned its keep: the first draft of the new
  fixture invented a `catalogItemId` field that `TakeoffComponent` does not have. The tests
  passed at runtime; `tsc` caught it.
- Zero leaked fixtures afterwards: 2 companies, 0 `c09-%`, 2 estimates, 2 users. The teardown fix
  from the previous entry now confirmed from a second, independent container.

A CONSEQUENCE OF THE FIX, measured rather than assumed. Changing the renderer changes the bytes,
so the two documents generated during the browser pass no longer re-render to their stored hash:

    EST-0001  stored=d8083f86af66dfd0  rerender=ebd7c8c6547d2668  matches=false
    EST-0002  stored=9dbea9f9c7a71ac8  rerender=b6d90ced581ff415  matches=false

Nothing is broken by this. The download route hashes the **stored bytes** and compares them to
the stored hash — those still agree, so tamper evidence and every download still work. But
`rehashEstimateDocument()` compares a fresh render, and that is only meaningful within one
renderer version. Anyone treating it as absolute will get a false positive after any deliberate
rendering change. The two demo documents are pre-fix artifacts; they can be purged with
`purge_document` and regenerated if the demo should be self-consistent, at the cost of burning
EST-0003/EST-0004, since numbers are never reused.

FOUR MORE FINDINGS, NOT FIXED — each is a product decision rather than a defect in what C09's
spec asks for, so they are recorded here instead of changed unilaterally:

1. **C09 has no UI at all.** Nothing in `pages/` or `components/` references `/api/document/` or
   `/api/estimate/[id]/document` — only the route files themselves. An issued estimate offers
   "Back to project / Itemized / Summary / Create revision" and nothing else. A contractor can
   issue an estimate and has **no way to see, download or send the PDF**; both routes are
   reachable only by hand-crafting an HTTP request. The spec asks for "download endpoints
   authorized by session", which exist and work — so this is arguably spec-complete and
   product-incomplete at the same time.
2. **The tax line cannot be reconciled from the page.** It prints `Subtotal 244.74`,
   `Tax (8.75%) 15.73`, `Total 260.47`. 244.74 × 8.75% is 21.41, not 15.73, because the taxable
   base is 179.74 — the $65 labour line is not taxed, which is correct — but the taxable base is
   never disclosed. Every number is right and every number reconciles internally; the one
   labelled "(8.75%)" simply invites a phone call, on a document whose purpose is to be
   defensible.
3. **The optional line states no amount.** `Gutter guards, rear elevation | 40 | lin_ft | 6.50 |
optional` — the AMOUNT column reads "optional". Excluding it from the total is deliberate and
   footnoted, but its own price, 40 × 6.50 = $260.00, appears nowhere, and that is more than the
   whole job total. The biggest piece of missing money on the page.
4. **The UNIT column prints the raw enum slug**, `lin_ft`, while the derivation two lines below
   says `lin ft`. Same unit, two spellings, and the underscored one faces the client.

ALSO STILL UNEXERCISED: the licence/insurance letterhead branch, because those fields are NULL on
the demo tenant and inventing data to light up a code path proves nothing.

AWAITING HUMAN: which of the four above to take. The UI gap is the one that decides whether C09
is usable by a real contractor, and C10's share links assume a document a client can be sent.

## C09 browser-pass findings — the document now says what it means

Three of the four findings recorded in the previous entry were defects in what the client reads.
All three are fixed here; the fourth, the missing UI, is the commit after this one.

**The taxable base is now disclosed.** The page printed `Subtotal 244.74` and `Tax (8.75%) 15.73`,
and 244.74 × 8.75% is 21.41. Every figure was correct — labour is untaxed, so the real base was
179.74 — but the base was never stated, so the document could not be reconciled by the person it
is written for. A `Taxable subtotal` row now appears directly above the tax it explains, and only
when it differs from the post-discount subtotal: a row that always restated the line above would
be noise on a client-facing page.

**Optional lines state their price.** The amount column printed the word `optional` _instead of_ a
figure, so the cost of the upsell appeared nowhere on an itemized document — here, $260.00,
which is more than the entire job total of $260.47. The amount is now printed in soft ink and the
description carries the marker (`Optional — Gutter guards…`), so the meaning still survives a
grayscale print and nothing depends on noticing a shade. This also completed dead code: line 568
read `index === 0 && line.isOptional ? \`${text}\` : text`, whose two branches were identical —
someone intended to mark the description and never finished.

Worth recording that the finding as relayed was **overstated**, and checking it rather than
repeating it is what caught that: `drawSummaryGroups` already prints
`optional additions available: $X`. The amount was disclosed in _summary_ documents and missing
only from _itemized_ ones — the two detail levels disagreed. They now agree.

**Units read as units.** The UNIT column printed the stored enum slug `lin_ft` while the
derivation two lines below said `lin ft`: one unit, two spellings, the underscored one facing the
client. `unitLabel()` is a rule, not a lookup table, so a unit added to the enum later formats
correctly without anyone remembering this file.

TESTS. `buildEstimateDocumentModel` — the pure function that turns stored rows into everything a
client reads — had **no coverage at all**, which is how two of these reached a rendered page. It
now has a suite: the taxable row appears when the base differs, sits immediately before the tax
it explains, is omitted when everything is taxable, and compares against the post-discount base
rather than the raw subtotal. Plus `unitLabel` and the optional-line amount. The two tax tests
were confirmed to **fail without the fix** (the change was stashed to check).

VERIFIED IN A BROWSER, by issuing a real revision rather than reasoning about the renderer. v3 was
created and issued through the UI against the live project, generating EST-0003, which was
downloaded and read:

    J-channel      25  lin ft    0.89     22.25
      20 lin ft × 1 = 20 lin ft × 1.10 waste = 22 -> 25 lin ft (pkg of 12.5)
    Optional - Gutter guards, rear elevation   40  lin ft   6.50    260.00
                                      Subtotal          244.74
                               Taxable subtotal         179.74
                                   Tax (8.75%)           15.73
                                         Total          260.47

179.74 × 8.75% = 15.73, so the document reconciles from its own face. Layout intact: single page,
columns aligned, nothing clipped. `build` 0, `lint` 0, `typecheck` 0, `test` 13 files / 289.

NOT VERIFIED: the licence/insurance letterhead branch is still unexercised (those fields are NULL
on the demo tenant). The em-dash in `Optional —` renders as `-`, which is `sanitizeForPdf` folding
correctly, not a defect.

## C09 — the client PDF is reachable from the app

The last finding from the browser pass, and the one that decided whether C09 worked at all:
**nothing in the app called either document route.** `grep` over `pages/` and `components/`
returned only the route files themselves. A contractor could issue an estimate and had no way to
see, download or send the PDF; both endpoints were reachable only by hand-crafting an HTTP
request. C09's spec asks for "download endpoints authorized by session", and those existed and
worked — so the commit was spec-complete and product-unusable at the same time.

WHAT WAS ADDED. A "Client PDF" panel on an issued estimate: the document number, when it was
generated, its size, and **View PDF** / **Download**. When no document exists — which only
happens if generation failed after the estimate was already frozen — the panel offers
**Generate PDF** instead and says why it might be missing. The nested document is fetched with
the estimate rather than in a second round trip, the same additive-select move C08 used for
`catalog_item.kind`.

**It could not be a link, and that is the interesting part.** `requireUser` authorises on
`Authorization: Bearer`, not a cookie, so `<a href="/api/document/…">` or `window.open` would
arrive unauthenticated and 401. The route also proxies the bytes deliberately rather than handing
out a signed URL that would outlive the session. So the handler fetches with the token and hands
the browser a blob. `authHeaders()` now returns a concrete type instead of `HeadersInit`, so the
PDF fetch can take the Authorization header without a cast and without sending a JSON
content-type on a GET.

Issuing also told the user nothing before this — the page simply re-rendered as frozen while a
document had in fact been created. The panel now shows it immediately.

VERIFIED IN A BROWSER against the live project, driven end to end:

- The panel renders on issued v2: `EST-0002 · generated 11/22/2026 · 6 KB`, with both buttons.
- **Download** produced a real file named `EST-0002.pdf` — which is the proof the blob path
  authenticates, since the bearer-only route would have refused a plain link.
- Creating a revision and issuing it through the UI generated **EST-0003** automatically, and the
  panel surfaced it on the spot.

`build` 0, `lint` 0, `typecheck` 0, `test` 13 files / 289. The project is clean afterwards:
2 companies, 0 leaked fixtures, documents EST-0001/0002/0003, estimates `1:superseded,
2:superseded, 3:issued` — correct revision behaviour.

NOT VERIFIED: the **Generate PDF** branch renders but was never clicked, because the state cannot
be reached on demand. A document referenced by an issued estimate cannot be purged
(`estimate_pdf_document_fkey` is `on delete restrict`) and the pointer cannot be cleared (the
estimate freeze trigger refuses it), so "issued but no document" only arises from a real
generation failure. The POST route behind the button is the one the earlier pass drove to 201.

AWAITING HUMAN: nothing blocking. C10 adds the client-facing half — a tokenised share link with
access logging — beside this staff-facing panel; it was deliberately not improvised here, because
Law 7 wants that access logged and the table for it arrives with C10.

## docs — the "no browser has served a C09 route" line is withdrawn

CLAUDE.md's Outstanding section still said a browser had never served a C09 route and that
Storage was unexercised. Both were true when written and were made false by the browser pass two
entries ago, which signed in, issued a revision, generated and downloaded PDFs, and uploaded a
logo. The section now records what actually remains — the licence/insurance letterhead branch and
the unclickable Generate button — and carries forward the one thing a future change to
`lib/pdf.ts` needs to know: a deliberate renderer change makes every existing document report
`matches=false` from `rehashEstimateDocument()`, which is expected rather than tamper evidence,
because the authoritative check hashes the stored bytes instead of re-rendering.

Recorded as its own commit for the same reason the migration count was: this repo has three times
now paid for a sentence in its own instructions that stayed true-looking after it stopped being
true — C03's bucket claim, which five commits carried forward, the migration count, and this.

VERIFIED: `build` 0, `lint` 0, `typecheck` 0, `test` 13 files / 289 passed with the live suites
collecting (`NODE_USE_ENV_PROXY=1`).

## C10 — revocable tokenized client share links, and three bugs a browser pass found

C10's migration, server library, API routes, and the public `/v/[token]` page were already
written and the migration already applied to the live project when this commit picked the work
up — `share_link` and `share_link_access` exist with the triggers and `record_share_link_view` /
`purge_share_link` RPCs the spec asks for, and `types/supabase.ts` already carried them. What
this commit adds is finishing the staff-facing `SharePanel`, closing three defects a browser pass
found, and extending the M1 isolation suite to the two new tables.

THE THREE DEFECTS, all found by actually clicking through the feature rather than trusting the
unit tests, which could not have caught any of them:

1. **`SharePanel` rebuilt share URLs from `token_hash`.** The migration stores only the SHA-256
   hash — "never store the raw token" is in the spec for a reason — so `/v/${activeLink.token_hash}`
   can never match any token's hash and was never a working link. On first create this was masked
   by `newlyCreatedUrl` holding the real one; reload the page, and "Copy Link" / "Email Client" /
   "SMS Client" all handed out a URL that 404s forever. Fixed by only ever rendering a URL from
   `newlyCreatedUrl` — the one moment the raw token exists in memory — and giving an active link
   with no held token its own state: stats, revoke, and a plain explanation that generating a new
   link is the only way to get a fresh copyable URL. Caught by reading the code against the
   migration's own comment, not by clicking — the next two were not.
2. **Every `SharePanel` fetch omitted the `Authorization` header.** The staff API routes
   authorise on `Authorization: Bearer`, the same as the rest of this app (`requireUser` reads
   nothing else), and `SharePanel` built its own `fetch()` calls from scratch instead of reusing
   that pattern. Clicking "Create Share Link" in a real signed-in session produced "Missing
   authorization header." on screen — the feature could not create a link at all. Fixed with a
   local `authHeaders()` (same shape as the estimate page's own) wired into all three calls.
3. **The public page 500'd on every real document.** `getServerSideProps` refuses to serialize
   `undefined`, and `DocumentModel.totals[].emphasis` is `?: boolean` — absent, not `false`, on
   every non-emphasized row. `resolveShareLink()` passed it through unchanged. Separately, line
   units reached the client page as the raw enum slug (`lin_ft`) because `unitLabel()` — written
   in C09 specifically so a client never sees the same unit spelled two ways on one document — is
   applied only inside the PDF renderer, and this page is a second renderer of the same
   `DocumentModel` that never called it. Both only show up by opening the page a real document
   produces, which is what a browser pass is for.

ALSO DONE: `lib/isolation.test.ts` — the M1 tenancy gate, which CLAUDE.md is explicit is "not
optional" — did not cover `document`, `share_link`, or `share_link_access`, although the file's
own header names itself the template every new table follows. Seeded both tenants with a document
and a share link each (document's `related_id` carries no FK, so no issued estimate is needed, the
same shortcut `share-db.test.ts` already takes), added 12 cross-tenant assertions across the three
tables, and taught the suite's teardown to purge the link and document before the estimate/project
chain deletes, since both refuse a plain DELETE (Law 8) and `share_link` references `document` on
delete restrict.

VERIFIED, against the live project (`Trailing_papers`, `NODE_USE_ENV_PROXY=1`):

- `build` 0, `lint` 0, `typecheck` 0, `test` 15 files / 314 passed — `lib/isolation.test.ts` now
  36 tests (was 24), `lib/share-server.test.ts` 7, `lib/share-db.test.ts` 9.
- **In a browser**, signed in as the seeded demo owner, against the real issued `EST-0003`:
  generated a link, confirmed the URL in "Email Client" / "SMS Client" was the real raw-token
  link (not the `token_hash` bug), opened it in a second tab, hit the 500, fixed defect 3, reloaded
  and got a correctly rendered document with `lin ft` (not `lin_ft`) in the unit column. Inspected
  the embedded `__NEXT_DATA__` JSON directly and grepped it for every forbidden substring in
  `assertNoInternalCostLeaks` — none present. Reloaded the staff page with no link held in memory
  and confirmed the new "can't be displayed again, generate a new one" state (not a broken URL).
  Revoked the link (confirming the fetch now carries its auth header — the route returned 200, not
  401) and confirmed the public page switched to the polite "no longer active, contact the
  contractor" state with the real company phone/email, not a crash.
- **In production mode** (`next build` + `next start`, not dev — dev mode's HMR scripts would have
  hidden this): fetched `/v/[token]` with `curl` and confirmed zero `<script>` tags in the
  response. The spec's "no app chrome, loads fast on bad LTE" requirement — and the page's own
  comment claiming `unstable_runtimeJS: false` ships no client JS — holds in the mode that matters
  and was previously unverified.
- The live project was left as found: 2 companies, 3 documents, 3 estimates, 1 client — the
  isolation and share-db suites' own fixtures purge cleanly. The demo tenant now carries a few
  extra revoked share links and view-count increments from this verification pass, same as the
  one pre-existing revoked link already on `EST-0003` before this session started (an earlier,
  unrecorded manual pass — its access log shows a real mobile Safari user agent, not a fixture).

NOT VERIFIED: real device field use (a phone on actual LTE, not an emulated viewport), email/SMS
deliverability (`mailto:`/`sms:` links hand off to the OS, which this harness cannot drive), and
whether an actual client clicking a link in a real email client renders identically to `curl` and
the browser pane.

INCIDENT, recorded because it is the reason `styles/globals.css`'s share-page CSS in this commit
is new rather than the original: partway through this session, with the host machine's `C:` drive
at 97-100% full, seven files in this working tree were corrupted in the same second (22:58:29–30) —
four new files truncated to 0 bytes (`pages/api/document/[id]/share.ts`, `pages/api/share/[id]/
revoke.ts`, `pages/api/v/[token]/pdf.ts`, and this commit's own migration file) and three modified
files silently reverted to their last-committed HEAD content (`pages/api/estimate/[id].ts`,
`pages/estimates/[id].tsx`, `styles/globals.css`). No command this session ran writes to any of
those paths. The four truncated files and the two reverted TypeScript files were restored exactly,
from this session's own earlier full reads of them (diffed byte-for-byte against those reads
afterward to confirm). `styles/globals.css`'s ~570 lines of share-page CSS could not be recovered
the same way — only its diffstat had been read, never its content — so the styling in this commit
is freshly written to match the class names `SharePanel.tsx` and `pages/v/[token].tsx` already use
and the rest of the app's existing design tokens, not a restoration of whatever was there before.
Functionally this changes nothing verification already covered; visually, anyone who saw the panel
before this incident may notice it looks different. A full repo sweep for other zero-byte files
turned up none. The disk went from 5.7 GB free to 2.2 GB free during this incident and back to
7.3 GB free shortly after, with nothing in this session's own work accounting for either swing —
**the host machine was critically low on disk space during this session, and that is almost
certainly what caused it. It is a host condition outside this repo and needs a human to look at.**

## C10 follow-up — four bugs and two duplications an 8-angle review found, all fixed

An 8-angle code review of the C10 PR (`git diff origin/main...HEAD`), followed by one independent
verifier per surviving candidate, confirmed 6 findings and refuted 2. The 2 refutations are worth
recording because they show what NOT to fix: broadening `pages/api/estimate/[id].ts`'s select to
include client name/email/phone looked like new PII exposure to non-admin roles, but
`pages/api/client/[id].ts` and the `client` table's own RLS policy already expose the identical
data to any company role with no role check at all — the data was never gated, so nothing here
opened anything. And `pages/api/document/[id]/share.ts`'s GET (access logs, no role restriction)
looked inconsistent with its own POST (owner/admin only), but `pages/api/company/team.ts` and
`pages/api/catalog/[id].ts` show "read open to any member, mutate restricted to owner/admin" is
this codebase's established shape, not something C10 introduced.

THE SIX CONFIRMED FINDINGS, all fixed:

1. **`revokeShareLink()` reported success on a no-op revoke.** `.update().eq('id',...).eq(
   'company_id',...)` without `.select()` can't distinguish "0 rows matched" from "1 row updated" —
   Postgres/PostgREST treats a zero-row update as a successful no-op, not an error. A stale,
   mistyped, cross-company, or already-purged `linkId` returned `{ok: true}`, so staff could
   believe a link was dead while a client could still open it. Fixed by adding `.select('id')` and
   checking the row came back; the revoke route now returns 404 for "nothing matched" instead of
   200.
2. **The public PDF route never logged anything.** `pages/api/v/[token]/pdf.ts` queried
   `share_link`/`document` directly and hand-checked `revoked_at`/`expires_at`, instead of going
   through `recordShareLinkView` — the only function that increments `view_count` and writes a
   `share_link_access` row. A bookmarked or forwarded link straight to the PDF endpoint (skipping
   the viewer page) downloaded the full document with zero trace, undercounting the "Client viewed
   your estimate N times" feature the spec calls out as valuable sales information. Fixed by
   routing the PDF handler through `recordShareLinkView` for both the status check and the log.
3. **Once two links were active, the older one had no revoke button anywhere.** `createShareLink`
   has no uniqueness check — "Generate New Link" while one is already active just inserts a second
   row — and `SharePanel`'s `activeLink` is the single most-recent match; every other link,
   including one whose own computed status is "Active," got a status badge and no action in the
   "Previous Links" list. Fixed by rendering a Revoke button for any link in that list whose status
   is Active, not only the one the top section tracks.
4. **The public page's dates could disagree with the PDF of the same document.** Same bug class as
   C10's own `unitLabel()` fix: `pages/v/[token].tsx` rendered `issuedAt`/`expiresAt` — the exact
   frozen values the PDF renders via `formatDateStable()` specifically so a document reads
   identically everywhere — with plain `toLocaleDateString()`, which is locale/ICU-dependent.
   Switching it to `formatDateStable()` pulled in `lib/pdf.ts`, which imports `pdf-lib`: the fix as
   first written ballooned this page's build-time bundle from 4.2 KB to 180 KB. `formatDateStable`
   and its `MONTHS` table were moved to a new dependency-free `lib/dates.ts`, which `lib/pdf.ts` now
   re-exports from for existing importers; the bundle is back to 4.37 KB. Recorded as its own
   DECISIONS line because it is the second time this PR's fixes for a genuine bug introduced a
   regression that only a rebuild caught — see the eslint carve-out's own comment about this page's
   size being load-bearing for "fast on bad LTE."
5. **The PDF tamper-evidence check was duplicated nearly verbatim** between
   `pages/api/v/[token]/pdf.ts` and `pages/api/document/[id].ts` — the same ~25-line download +
   SHA-256 compare + response-header block, including identical error strings, in both files.
   Extracted to `loadVerifiedDocumentBytes()` / `sendDocumentPdf()` in `lib/document-server.ts`;
   both routes now call the one copy, so a future fix to the Law 3/8 tamper check cannot land in
   one route and miss the other.
6. **`authHeaders()` was copied, not shared**, between `components/SharePanel.tsx` and
   `pages/estimates/[id].tsx` — SharePanel's own comment acknowledged copying the estimate page's
   logic. Moved to `lib/supabase-browser.ts` as `authHeaders()`, imported by both. (It had to be
   declared with `type`, not `interface` — `BearerHeaders` needs the implicit index signature a
   type-literal gets and an interface does not, to stay assignable to `fetch`'s `HeadersInit`
   without a cast; TypeScript only grants that to object type literals.)

VERIFIED, against the live project: `build` 0, `lint` 0, `typecheck` 0, `test` 15 files / 316
passed — 2 more than the prior entry's 314, both new (`lib/share-db.test.ts`'s "revoke targeting"
suite: a not-found linkId and a cross-company linkId each report failure rather than a false
`{ok: true}`). In a browser, signed in as the demo owner against the real `EST-0003`:
generated a link, confirmed the previously-orphaned active link in "Previous Links" now has a
working Revoke button and clicking it revokes the right row (200, not a silent no-op); hit
`/api/v/{token}/pdf` directly with `curl`, with no prior load of `/v/[token]`, and confirmed via
direct SQL that `view_count` and `share_link_access` both updated; loaded the viewer page and
confirmed "Issued: November 27, 2026" (not "11/27/2026") against a production build (`next build`
+ `next start`, not dev) that still serves zero `<script>` tags for this page. A background Next
dev-server process was still holding port 3000 from an earlier verification pass and caused one
confusing false-negative along the way — `next start` failed with `EADDRINUSE` but exited quietly
enough that `curl` kept hitting the stale server's old code; killing that process and restarting
cleanly resolved it, and nothing in the app itself was at fault.

## C11 — feat(esign): ESIGN-grade signature capture with certificate and audit trail

BUILT:
- **Migrations** (both applied to `Trailing_papers` with the user's explicit OK; types regenerated
  in the same step): `20261128000000_esignature.sql` — `audit_event` (append-only by trigger),
  `signature` (immutable by trigger, no insert/update/delete policies, `unique(document_id,
  signer_role)`, method/image/typed-name consistency checks), `record_signature()` (one transaction:
  re-checks the presented hash against the document row, link state, estimate state; writes the
  signature; moves the estimate issued → approved and the project lead/estimating → approved; audit-
  logs all three), and test-only `purge_signatures()` / `purge_company_audit()`.
  `20261128000001_signature_bucket.sql` — private `signatures` bucket (PNG, 1 MB) + tenant read policy.
- **Flow** on `/v/[token]/sign` (a JS page; the C10 viewer stays zero-JS and links to it): 1 consent
  (versioned text in `lib/esign.ts`, its sha256 recorded), 2 review (in-page document; the button
  enables only when an end sentinel is reached inside the scroll box), 3 sign (draw on canvas with
  pointer events + `touch-action:none`, or type; intent statement directly above the button), 4
  confirmation with view/download of the signed copy and the email outcome. Offline is detected and
  said plainly; nothing queues (Law 6). Every step is enforced server-side via `audit_event`.
- **Signed copy**: the stored original is re-hashed, then certificate page(s) are appended to those
  exact bytes (`lib/signature-pdf.ts`) and stored as a `signed_copy` document — v1 client, v2 fully
  executed. Deterministic and idempotent.
- **Countersignature** in a staff `SignaturePanel` on the estimate page (owner/admin; same consent →
  review → sign), plus a per-load tamper report: stored bytes re-hashed, each signature's frozen hash
  compared, each signed copy re-verified, and a red warning when anything fails.
- **Email** via Resend's REST API (`lib/email.ts`); outcome audit-logged as sent / failed /
  not_configured.
- **Fix outside the new code, required by this spec's acceptance**: `loadVerifiedDocumentBytes()`
  now cache-busts its download. A direct probe showed Storage returning the PRE-overwrite bytes after
  an upsert, so the C09/C10 tamper check could be shown a stale, matching copy.

VERIFIED (observed, against the live project):
- `build` 0, `lint` 0, `typecheck` 0, `test` **17 files / 358 passed** (was 15 / 316): +16 unit
  (`lib/esign.test.ts`), +19 live (`lib/signature-db.test.ts`, `npm run test:signatures`), +7
  isolation. `test:isolation` 1 file / 43 passed, now covering `signature` and `audit_event`.
- The live suite proves: steps refuse out of order (no consent, short review, sign before review,
  cross-company session, countersign before client); a real signature stores the document's hash and
  it equals sha256 of the stored file; estimate and project become approved; every step is in
  audit_event; signed copy = original pages + 1 and verifies; a second client signature is refused by
  the flow and a direct insert fails `23505`; UPDATE/DELETE of a signature and of audit_event are
  refused even for the service role; countersign yields v2 with original + 2 pages; an untampered
  record reports verified; overwriting the stored PDF makes the report `tampered`; signing a
  tampered document is refused and leaves the estimate issued; `record_signature` refuses a hash the
  database did not record and a revoked link.
- Teardown left the project identical: only the two real companies, 0 signatures, 0 audit events,
  no fixture storage folders, no fixture auth users. (Checked after the suites AND after the browser
  fixture.)
- **In a browser** (built-in pane, 375×812 phone emulation, dev server), against a throwaway tenant
  with a real issued estimate `EST-0001` — not the demo tenant, because signatures cannot be
  deleted: viewer banner → consent (Continue disabled until ticked) → review (button disabled until
  scrolled to the end) → drawn signature → "Signed". The signed copy fetched from
  `/api/v/[token]/signed` hashed to exactly its `X-Document-Sha256` and the confirmation's printed
  hash; 2 pages. Its certificate content stream was decoded and contains every field: document
  number, document hash, hash at signing, signer name/email/role, UTC time AND signer-local time with
  offset and IANA zone, IP, user agent, consent version + accepted-at + text hash, intent statement +
  version, review, method, signature id, session id, and 1 embedded signature image. Then, signed in
  as that tenant's throwaway owner: panel showed "Verified", countersigned with a typed signature →
  SIG-0002 "fully executed"; after overwriting the stored EST-0001 in Storage, the panel showed the
  red "does not verify" warning naming both hashes.
- Production build (`next start`): the viewer serves **0** `<script>` tags and the signed banner; the
  sign page's HTML and every file under `.next/static` contain the service-role key **0** times.
- Found and fixed during the browser pass: the review box clipped the line-item table's Amount column
  at 375 px (nested padding); after the fix, measured overflow is 0 px for that fixture's table.

NOT VERIFIED / NEEDS A HUMAN:
- **Email was never sent.** `EMAIL_API_KEY` / `EMAIL_FROM_ADDRESS` are empty in `.env.local`; every
  run recorded `email.not_configured`. Deliverability, the attachment arriving, and Resend's
  sender-domain verification are untested. This blocks the M3 gate ("arrive by email").
- **A real phone and a real finger.** The canvas was driven by mouse drags in an emulated viewport;
  touch on an actual device (and in a glove) is unobserved. The M3 gate asks for exactly this.
- **The certificate's visual layout** was checked by decoding its text, not by looking at it: no
  PDF rasteriser was available locally and the browser pane does not display PDFs. Open a signed copy
  and look at page N+1.
- Signing took ~10.8 s in dev for one signature (about a dozen sequential round trips: verify,
  upload image, RPC, re-verify, render, upload, record, audit, email). Not measured in production.
- One live-suite run hung a single signing test for 60 s and the next run did not reproduce it;
  cause not identified.
- ESIGN/UETA *legal* sufficiency of the mechanics and of the consent wording is for the contractor's
  attorney. The disclosure text is mechanics only and versioned for that review.

## C12 — feat(change-orders): change orders with credits, work gate warnings, and fast capture

BUILT:
- **Migration** `20261128000002_change_orders.sql` (applied with the user's OK; types regenerated):
  `change_order` + `change_order_line` (signed prices), freeze triggers (content and lines frozen once
  issued; deletes refused; approved only with a signature by check constraint), per-project numbering
  under a row lock, `create_change_order` / `save_change_order_draft` / `issue_change_order` (freezes
  original contract, prior approved changes and new contract total) / `close_change_order` (void,
  decline), `record_document` and `record_signature` extended to change orders, a test-only
  `purge_change_order`, and a private `change-order-photos` bucket.
- **Money**: `lib/change-order.ts` — signed totals (credits credit tax), contract picture, the three
  figures and cumulative drift; warns at ±20%.
- **Builder** `/change-orders/[id]`: Add/Credit lines, live three figures + drift, issue → PDF
  (CO-####) → the existing share panel and signature panel; void / client-declined with a reason.
- **Fast capture** `/projects/[id]/capture`, linked as the top action on every project: photo
  (downscaled on the phone), one line, rough amount, Save → draft.
- **Work gate**: "NOT APPROVED — do not proceed" banner on the project, the capture page and the
  change order itself; "I understand — proceeding anyway" records a `work_gate.acknowledged` event.
- **Project Money tab**: original contract, approved changes, contract total, drift, and unsigned
  money shown apart.

VERIFIED (observed, against the live project):
- `build` 0, `lint` 0, `typecheck` 0, `test` **19 files / 393 passed** (was 17 / 358): +13 unit
  (`lib/change-order.test.ts`), +15 live (`npm run test:change-orders`), +7 isolation
  (`test:isolation` 50, covering `change_order` and `change_order_line`).
- The live suite proves: no change order without an approved estimate or on another tenant's
  project; per-project numbering (1, 2 on A; 1 on B); server-recomputed totals including a credit
  (28,000 subtotal, 1,575 tax); issue freezes the contract context and links a CO document; issued
  content, lines, delete and an unsigned "approved" are all refused even for the service role;
  unsigned money stays out of the contract; a client signature approves it and it rolls in; a credit
  change order freezes the prior approved total and, signed, reduces the contract (drift −139 bp);
  lifecycle audit events; fast capture stores a byte-identical photo and a one-line draft (1.8 s);
  the acknowledgement records actor, IP, context and the exact unsigned change orders; void clears
  the gate; an approved change order cannot be voided. Teardown throws on leftovers and did not.
- **In a browser** at 375×812 on a throwaway tenant (approved $18,000 estimate): project page →
  "Quick change order" → photo (a generated 3000×2000 JPEG fed to the file input — the pane has no
  camera) → line → amount → Enter: **draft saved 16 s after the capture page opened, 19 s end to end
  from the project page**, including dev-mode compiles. Builder showed +$650 / $18,650 / +3.61%.
  Refined to a taxable $540 line plus a −$75 credit: $465 + $40.69 tax = $505.69, +2.81%.
  Issued as CO-0001; client viewer printed every figure with the credit negative; signed through the
  C11 flow (SIG-0001); project Money tab showed $18,505.69 contract with the new draft CO #2 excluded;
  banner listed only the unsigned CO #2; acknowledging it wrote the event (checked in the database).
  Fixture torn down: no rows, files or users left.
- Production build: the service-role key appears 0 times under `.next/static`.

NOT VERIFIED / NEEDS A HUMAN:
- **The 30-second target was met by automation, not a person on a phone.** A real thumb, a real
  camera and real LTE are the acceptance case; time one.
- **"Warn when a phase or time entry is logged"** cannot be shown yet: phases and time entries arrive
  in C15/C16. `acknowledgeWorkGate()` and the banner's `context` are the hook those commits must call.
- The change-order PDF's layout was not looked at (no rasteriser here); its figures were checked on
  the model and on the client page, which renders the same model.
- A browser-driven checkbox via `form_input` did not reach React state, so a scripted save first
  went out with the wrong taxability; a real click fixed it and the page had shown the true saved
  state throughout. Recorded because it nearly read as an app bug.

## C13 — feat(invoicing): deposit, progress, and final invoices with over-billing guards

BUILT:
- **Migrations** (applied with the user's OK; types regenerated): `20261128000003` adds the
  `credit_note` document kind (its own migration — an enum value cannot be used in the transaction
  that adds it); `20261128000004` adds `invoice` / `invoice_line` / `invoice_reminder`, freeze
  triggers, `project_billing_position`, `create_invoice_draft`, `issue_invoice` (the over-billing
  guard, under a project row lock; a final must close the contract exactly; credit notes capped at
  the open balance), `close_invoice` (void / write-off with a reason), CN- numbering,
  `record_document` for invoices, `purge_invoice`; `20261128000005` fixes the freeze trigger.
- **Billing math** `lib/invoice.ts`: contract-dollar slices with proportional tax portions; exact
  group allocation; progress by % complete per group (estimate phase groups + each approved change
  order) or by selected lines; deposit applied proportionally; final = contract − billed; aging.
- **Server** `lib/invoice-server.ts` + `/api/invoice`, `/api/invoice/[id]`, `/api/invoice/aging`.
- **UI**: invoices panel on the project Money tab; `/invoices/[id]` (issue, PDF, reminders by email
  or logged call, credit note, void, write-off, history); `/invoices` "Who owes me" aging by client.

VERIFIED (observed, against the live project):
- `build` 0, `lint` 0, `typecheck` 0, `test` **21 files / 430 passed** (was 19 / 393): +16 unit,
  +12 live (`npm run test:invoices`), +9 isolation (`test:isolation` 59: invoice, invoice_line,
  invoice_reminder).
- **The acceptance case, live**: an estimate issued through `issue_estimate` and approved, plus two
  client-SIGNED change orders (one a credit) → deposit (the estimate's 20%) + progress at 40% on
  every group + a credit note + progress to 100% + final: contract invoices net of credits sum
  **exactly** to the contract total, and every tax portion (credit note included) sums exactly to the
  contract tax. Over-billing through the RPC directly is refused with 23514; a final one cent off is
  refused. Immutability (update, delete and lines refused even for the service role), void with a
  reason keeping its number, next number strictly greater, a credited invoice cannot be voided, aging
  buckets at +1 / +31 / +61 days, tenant B sees none of A's, reminder history recorded (email
  `not_configured` here) and undeletable. Teardown throws on leftovers and did not.
- The live suite found **three real bugs**, all fixed and recorded in DECISIONS: credit change
  orders were skipped by progress billing (the database guard caught the resulting over-bill); the
  freeze trigger rejected every credit note's PDF (new migration); billed tax was not net of credit
  notes (42-cent gap on the final).
- **In a browser** on a throwaway tenant ($11,953.20 contract incl. $343.20 tax, 25% deposit
  policy): deposit $2,988.30 (tax $85.80) → progress (Demo 100%, Roofing 50%) $5,362.72 with "less
  deposit applied −$1,787.58", checked by hand → final $3,602.18. Total **$11,953.20**, tax portions
  **$343.20**, "left on contract $0.00". The receivables page showed $11,953.20 current under the
  client. The pass found a **date bug** — the first invoice was dated the 29th on the evening of the
  28th (server in UTC) — fixed (browser's local date, ±1 day) and seen working on the next invoice.
- Service-role key in `.next/static`: 0.

NOT VERIFIED / NEEDS A HUMAN:
- No reminder email has been delivered (no Resend key). The reminder, void, write-off and credit
  buttons use `window.prompt`, which the automated pass did not drive; those paths are covered by the
  live suite through the same server functions, not by a click.
- Invoice PDF layout not looked at (no rasteriser); its content comes from the tested model.
- Sales-tax treatment (proportional tax portions on contract-dollar billing) is a judgment for the
  contractor's accountant — see DECISIONS.

## C14 — feat(payments): Stripe Connect card and ACH payments with idempotent webhooks

BUILT:
- **Migration** `20261130000000_payments.sql` (applied with the user's OK; types regenerated):
  `company_payment_account` (Stripe account + status + surcharge; tenant-readable, server-written),
  `payment` (Stripe and offline, fee/net, surcharge, refunded), `payment_refund`,
  `processed_stripe_event`; `recompute_invoice_payments()` (the ledger), `apply_stripe_payment_event()`
  (claims the event id and applies it in one transaction), `record_offline_payment()`,
  `record_offline_refund()`; `invoice_freeze()` now lets only the ledger change amount paid or move an
  invoice back from paid; receipts linked by `record_document()`; `purge_invoice()` clears payments.
- `lib/stripe.ts` (REST + raw-body signature verification), `lib/payment-server.ts` (Connect
  onboarding/status, Checkout on the connected account, the webhook handler, offline payments,
  refunds, receipts).
- Routes: `/api/stripe/webhook` (body parser off), `/api/v/[token]/pay` (303 to Checkout),
  `/api/company/payments`, `/api/payment`.
- UI: pay-now on the public invoice page (ACH first, fees stated, surcharge disclosed); a Payments
  panel and share link on the staff invoice page; a Payments tab in company settings (status, connect,
  surcharge with its legal caveat).

VERIFIED (observed, against the live project):
- `build` 0, `lint` 0, `typecheck` 0, `test` **23 files / 465 passed** (was 21 / 430): +9 unit
  (`lib/stripe.test.ts`), +15 live (`npm run test:payments`), +11 isolation (`test:isolation` 70).
- Live ledger (Stripe-shaped events through `handleStripeEvent`, real database): a duplicate
  delivery → `duplicate`, invoice paid once; **4 concurrent deliveries of one event → exactly one
  applied, one payment row**; a second distinct success event for the same payment does not pay
  twice; a late `processing` never undoes a success; an event from another connected account is
  refused; **fee and net stored from the balance transaction** (stubbed lookup); ACH `processing` →
  pending, invoice untouched, then `payment_failed` days later → failed, invoice still owed in full;
  **ACH success then `charge.failed` (return) → invoice reverts paid → issued with its full
  balance**, redelivery a no-op; `charge.refunded` → partially paid, once; offline check with
  reference → partially paid + RCP- receipt issued once; overpayment refused; cash completes it;
  offline refund reverts to partially paid; direct writes to amount paid, payment deletes and
  rewrites all refused even for the service role. Teardown throws on leftovers and did not; a
  separate check afterwards found 0 payments, refunds, accounts, events, invoices or test users.
- **In a browser** on a throwaway tenant: the public invoice page rendered the invoice and said
  plainly that online payment is not set up (no Stripe keys here); staff recorded an $860 check
  ("Check #2207") → partially paid, receipt generated; a $60 refund with a reason → paid $800,
  balance $1,060.00; the settings Payments tab showed "Not started", the not-configured warning, and
  the surcharge off by default with its legal caveat.
- Service-role key in `.next/static`: 0.

NOT VERIFIED / NEEDS A HUMAN — this commit's acceptance is only partly met without Stripe:
- **No real Stripe test-mode payment has run.** `STRIPE_SECRET_KEY`, the publishable key and
  `STRIPE_WEBHOOK_SECRET` are empty. Needed: a Stripe account in test mode with Connect enabled, the
  secret key, a Connect webhook endpoint (locally: `stripe listen --forward-connect-to
  localhost:3000/api/stripe/webhook`) and its signing secret. Then: onboard a test connected account,
  pay a test invoice by card and by ACH (Stripe's test bank numbers include a delayed-failure case),
  and confirm the stored fee/net match the dashboard.
- The pay-now buttons were not seen rendered (they appear only when the account is active and Stripe
  is configured); the page's not-configured branch was.
- The real `liveStripeDeps.balanceTransactionForCharge` call, Checkout session creation, account
  links and the webhook route end to end have only been typechecked and unit-tested at the signature
  layer — never against Stripe.
- Receipt emails not delivered (no Resend key).

## C14 follow-up — verified against real Stripe test mode; two fixes it found

The previous entry's "NOT VERIFIED — no real Stripe test-mode payment has run" is now closed.

SETUP (by the user): Stripe sandbox "PaperTrail" (`acct_1UhSoF…`) with Connect enabled; test keys in
`.env.local`; Stripe CLI logged into the same sandbox. A test connected **Standard** account
(`acct_1UhT6Q…`) was created by the app's own "Connect Stripe" button and onboarded by the user on
Stripe's hosted page (identity fields are the user's to enter). Stripe then reported charges and
payouts enabled, nothing due, card and ACH capabilities active, and the app showed **Active**.

VERIFIED (observed, Stripe test mode end to end — Checkout → Stripe → `stripe listen` → signed
webhook → ledger):
- **Card**: $1,860.00 on INV-0001 with test card 4242… → `payment_intent.succeeded` → invoice
  **paid**; **fee $54.24 / net $1,805.76 read from the real balance transaction** (`txn_3Ui1cs…`,
  = 2.9% + 30¢); RCP- receipt generated. Resending the same event three times (two arriving in the
  same second) → all answered 200, still **one payment row, one applied event, paid once**.
- **ACH success**: $500.00 on INV-0002 via Stripe's test bank ("Success" account) →
  `processing` (applied as pending; invoice untouched) → `succeeded` 13 s later → **paid**;
  **fee $4.00 / net $496.00** from the balance transaction (= 0.8%).
- **ACH delayed failure**: $250.00 on INV-0003 via the "Insufficient Funds" test account →
  `processing` → `payment_failed` + `charge.failed` 12 s later → payment **failed**, invoice still
  **issued with $250.00 owed**; every webhook answered 200 and applied once.
- Non-payment Connect events (capability/person/financial-connections updates) are recorded as
  ignored; `account.updated` keeps the stored status current.

FOUND AND FIXED:
1. **Double-pay risk**: while an ACH payment was clearing, the client page still showed the balance
   and both Pay buttons. `payOptionsForDocument()` now withholds pay-now (and with it
   `createCheckoutForToken`) while a payment is pending, with a plain "processing, no need to pay
   again" message; a failure restores it. New live test.
2. **Status label**: an account Stripe was still verifying showed "Restricted"; it now shows
   "Pending". Unit-tested.

ALSO OBSERVED, NOT CHANGED (recorded in DECISIONS): Stripe Checkout shows Link's "Bank" and "Klarna"
options under the card button even though the session asks for `card` only — they come from Link on
the connected account. A client who chose them would be recorded as a card payment.

OPERATIONAL NOTES:
- The `stripe listen` signing secret changes when the CLI logs in again; `.env.local`'s
  `STRIPE_WEBHOOK_SECRET` had gone stale and was updated (backup kept outside the repo). If webhooks
  start failing signature checks after a re-login, compare `stripe listen --print-secret` with it.
- The listener only forwards while it runs; events from while it was down are still in Stripe and can
  be replayed with `stripe events resend <evt> --account <acct>`.

`build` 0, `lint` 0, `typecheck` 0, `test` **23 files / 466 passed**. Fixture tenant torn down
(no failures). Service-role key and Stripe secret key appear 0 times in `.next/static`.

STILL NEEDS A HUMAN: real Stripe refunds (`charge.refunded`) have only run as Stripe-shaped events,
not from the dashboard; receipt and reminder emails are not delivered (no Resend key).

## C15 — feat(field): project phases with templates, timers, and estimate-vs-actual hours

BUILT
- Migrations `20261208000000_phases.sql` (phase_template, phase_template_item, phase,
  phase_estimate_line, time_entry; select-only RLS on all five; start/stop timer, apply template,
  assign estimate lines, recompute hours, purge functions, all service-role only) and
  `20261208000001_phase_hours_hour_unit_only.sql` (day-rate labor carries no hours, matching C08).
  Both applied to the live project with the Supabase MCP server and their history rows recorded
  under the repo versions. The default "Exterior siding" template was seeded for both existing
  companies (demo → water barrier → backerboard → J-channel → siding → trim/soffit/fascia → cleanup).
- `lib/phase.ts` (pure: hours, line→phase suggestion, variance, formatting, manual-time validation),
  `lib/phase-server.ts`, routes under `/api/phase-template`, `/api/phase/[id]`,
  `/api/project/[id]/phases`, `/api/project/[id]/phase-lines`, `/api/time-entry` (+ `/timer`, `/[id]`).
- UI: "Phases & hours" tab (now the project default) with roll-up, sticky running clock, one big
  Start/Stop/Switch per phase, manual entry, time log; `/projects/[id]/phase-hours` to assign estimate
  lines; `/settings/phases` template editor (linked from company settings).
- Work gate wired into timer starts, manual time and phase status changes.

VERIFIED (observed)
- `build` 0, `lint` 0, `typecheck` 0, `test` **25 files / 536 passed** (was 23 / 466): +27 unit
  (`lib/phase.test.ts`, variance math incl. rounding and ±5% boundaries), +25 live
  (`test:phases`), +18 isolation (`test:isolation` 70 → 88: all five new tables, both tenants seeded,
  browser writes refused). Service-role key 0 times in `.next/static`.
- Live suite covers: template seeds once and applies by copy (later template edit leaves the
  project unchanged); suggestions only where unambiguous; assigned hours recomputed server-side
  (Siding 20 h + 3 h = 23 h; day-rate and unselected optional lines 0 h); timers idempotent, switch
  stops at the instant the next starts, the DB refuses a second running timer (23P01), a fresh
  client reads the running timer back; overlap refused for the same person, allowed for another,
  refused over a running timer; soft delete attributed and not repeatable; board variance equals
  the arithmetic; unsigned change order → 409 → acknowledgement recorded with IP; company B
  refused on every server path; a time entry cannot point at another project's phase (23503).
- Driven in headless Chromium at Pixel 7 size against a throwaway tenant: template applied, clock
  ticks, survives reload AND a brand-new browser context, "Switch to Demo / stops Siding", manual
  entry listed, overlapping entry refused with the plain message, 2 h estimate vs 2 h 30 m shows
  "+25% · over" on card and roll-up, stop clears the banner. Only console error: the deliberate 409.
- Every fixture torn down; the project holds 0 phases / 0 time entries / 2 templates (the real
  companies') afterwards.

INCIDENT: the first `test:phases` run was interrupted mid-teardown, stranding two `c15-…`
companies and three auth users. Inventoried (no domain rows left, nothing else referencing them)
and deleted by id; then re-ran the suite from clean.

STILL NEEDS A HUMAN
- Real phone, real gloves, real jobsite: start/stop/switch reach and readability in sunlight.
- The estimate-line assignment screen has only been exercised through the API/test, not clicked
  with a real approved estimate (the demo tenant's estimates were deliberately not touched).
- Offline timers are C17's job: today starting a timer needs signal.

## C16 — phase-tagged photo sessions, guided capture, shareable sets (2026-12-12)

BUILT
- Migration `20261211000000_photo_sessions.sql`: `photo_session`, `photo`, `photo_checklist_item`,
  `photo_set`, `photo_set_item` (select-only RLS on all five), evidence-freezing triggers,
  `share_link.photo_set_id` (document_id now nullable, exactly one target), private bucket
  `project-photos` (5 MB, JPEG/WebP) with a company-folder read policy, and service-role functions
  `ensure_default_photo_checklists`, `create_photo_set`, `purge_project_photos`. Applied with the
  Supabase MCP server; history row recorded under the repo version.
- `lib/photo.ts` (pure: kinds, JPEG metadata strip, dimensions, checklist progress, timeline
  grouping, retry schedule), `lib/photo-server.ts`, routes `/api/project/[id]/photos`,
  `/api/project/[id]/photo-sets`, `/api/photo-session/[id]` (+ `/photos` upload), `/api/photo/[id]`,
  `/api/photo-checklist`, `/api/v/[token]/photo/[photoId]`.
- UI: Photos tab (`components/PhotoBoard.tsx`, replacing the stub) — start a session by phase and
  kind, timeline phase → session, filters, viewer with caption/internal toggle, before/after
  side-by-side, select → share with client, shared sets with views and revoke.
  Capture screen `/projects/[id]/photos/[sessionId]` — one big shutter, gallery pick, shot list
  with progress, per-photo upload queue with retries, weather and notes.
  Public `/v/[token]` renders a photo set (still zero client JS).

VERIFIED (observed)
- `build` 0, `lint` 0, `typecheck` 0, `test` **27 files / 582 passed** (was 25 / 536): +11 unit
  (`lib/photo.test.ts`), +18 live (`test:photos`), +17 isolation (`test:isolation` 88 → 105: all
  five new tables, both tenants seeded, browser writes refused). Service-role key 0 times in
  `.next/static`.
- Live suite covers: checklists seed once and are replaced by soft delete; a session cannot name
  another company's phase (server 404, database 23503); stored bytes carry no EXIF/GPS and the row
  hash matches them; location kept in columns; retried upload returns the same photo; 30 photos
  two at a time plus retries → 30 rows; damaged/future/non-JPEG uploads refused; evidence columns
  refuse change (42501); crew cannot change sharing; issue photos internal-only and refused in a set
  unless chosen; another company's photo refused in a set; public view counts one visit and one
  access row, hides coordinates, serves only photos in the set; opt-in shows location; photo-set
  token is not_found for signing and the document view; sets frozen; revoke stops page and bytes;
  work gate on session start records `field_capture`; company B refused on every server path;
  Storage RLS lets a signed-in member read their own company's object and not the other's, and
  refuses browser writes.
- Driven in headless Chromium at Pixel 7 size against a throwaway tenant, with 30 generated camera
  JPEGs (4000×3000, EXIF Orientation 6, GPS tags): one via a shot-list chip, five via the camera
  input, 24 as a gallery pick; ~1/3 of upload attempts aborted, 503'd, or saved-then-response-lost.
  All 30 saved in ~18 s (56 attempts, 26 injected failures), 30 rows / 30 distinct hashes, stored
  1536×2048 (portrait kept), no `Exif` or `GPS` in stored bytes, shot list 1/4. Timeline, before/after
  and share flow worked; the logged-out client page showed 2 photos, no scripts, no coordinates;
  after revoke the page showed the revoked notice and the image returned 404. No console errors
  beyond the injected failures. Screenshots reviewed; thumbnails raised from 360 to 640 px after
  they looked soft on the client page.
- Every fixture torn down; the project holds 0 photos / sessions / sets / photo links / checklist
  items / objects in `project-photos` afterwards.

STILL NEEDS A HUMAN
- A real phone on a real jobsite with weak signal: the native camera round-trip per shot, glove
  reach, and how a 30-photo session feels. Automation set files on the inputs; it did not press a
  shutter. Time a session by hand as C12/C15 ask.
- Real-device EXIF orientation: verified with generated Orientation-6 files in Chromium, not with
  an iPhone or Android camera's own files.
- The queue is in memory: closing the tab with uploads pending loses them (the page warns). C17.

## C17 — offline field capture with an idempotent sync queue (2026-12-12)

BUILT
- PWA: `public/manifest.webmanifest` (standalone, portrait, start at /clients, 192/512/maskable
  icons), `_document` links, hand-written `public/sw.js` (app shell cache-first, pages and API reads
  network-first with fallback, writes never intercepted, client pages / sign-in / payments /
  document downloads never cached), `public/offline.html`.
- "Make available offline" per project (`components/OfflineSave.tsx`, `lib/offline/warm.ts`): saves
  the project's pages, their code, phases, photo board, 80 newest thumbnails, open sessions,
  change orders, estimates and invoices; shows "✓ Available offline · saved <time>" and refreshes
  quietly when an hour old.
- Offline queue in IndexedDB (`lib/offline/idb.ts`, `queue.ts`, `engine.ts`): photos as Blobs,
  sessions, finished timer runs, stops of a server timer, hand entries, phase status/notes,
  session notes/weather, quick change orders, session ends. Each item is one idempotent request
  keyed by an id the phone made; photos wait on their session. Sync on reconnect, foreground,
  every 30 s, on enqueue and on "Sync now"; two at a time, back-off, a failure never blocks
  others; failed items stay visible with Retry / Discard (confirmed). Web Lock across tabs.
- `components/SyncStatus.tsx` on every staff page: pill with queue depth, panel with each item's
  state, Sync now, projects saved for offline, storage warning, red eviction banner.
- Server: migration `20261212000000_offline_sync.sql` (sync_receipt, per-field changed-at columns
  and triggers, captured_offline flags, change_order.client_capture_id, `apply_field_write`,
  `create_change_order_capture`, `purge_sync_receipts`); `POST /api/sync/field-write`; ids accepted
  on session / time entry / quick change order routes; `DELETE /api/time-entry/timer { entry_id,
  ended_at }`; `work_gate.offline_capture`.
- Hard boundary: issue / void / credit / PDF actions and the signature, share and payment panels sit
  in `components/NeedsSignal.tsx` — disabled offline with "Needs signal — this creates a legal record."

VERIFIED (observed)
- `build` 0, `lint` 0, `typecheck` 0, `test` **29 files / 622 passed** (was 27 / 582): +14 unit
  (`lib/offline/queue.test.ts`), +21 live (`test:offline`), +5 isolation (`test:isolation` 105 → 110:
  sync_receipt read isolation both ways, browser insert refused, service-role update/delete refused).
  `test:photos` and the other live suites still pass inside the full run. Service-role key 0 times
  in `.next/static`.
- Live suite: a session created with the phone's id and past start time, replayed, is one row with
  captured_offline; its photo uploaded three times is one row; an offline timer replayed is one
  entry (source timer, created_offline); another user or company reusing an entry/session id gets
  409; a server timer stopped "2 s ago" ends exactly then, a replay changes nothing, a future stop is
  clamped to now, company B cannot stop A's timer (404); LWW: the later tap wins regardless of sync
  order and the loser is in audit (lost_value / kept_value), a newer write records replaced_value,
  an office edit made after an offline one is not overwritten by its late sync, a replay returns
  the first outcome and adds no audit or receipt, a phone clock a day ahead does not win the next
  conflict; session weather applies; non-capture fields refused; company B gets 404 on A's phase;
  a quick change order sent three times is one draft, one line, one stored photo; a project with
  no approved estimate still refuses; the offline work gate proceeds and records
  `work_gate.offline_capture`, while with signal the warning is still required.
- Airplane-mode run in headless Chromium at Pixel 7 size, throwaway tenant, production build:
  saved the project for offline, went offline, reloaded — the project opened from the phone; set
  Demo to In progress; ran a phone timer on Water barrier ~3 s and stopped it; started a Siding
  photo session offline and added 20 photos; typed session notes; drafted a quick change order with
  a photo. Server had 0 rows of any of it while offline; the phone held 26 queued items and they
  survived a reload; Sync now was disabled. Back online, with 4 photo responses dropped after the
  server stored them: **20 photos / 20 distinct hashes, 1 session (offline, notes synced, ended),
  1 time entry (timer, created_offline), 1 change order (offline draft with photo), Demo
  in_progress** — exactly once. Then, with an issued change order and an issued invoice open,
  losing signal disabled the share/sign button and the record-payment button with the reason shown.
  16/16 checks, no console errors beyond the offline ones, teardown clean. Screenshots reviewed.
- That run found three defects the unit and live tests could not: route chunks cached under a key
  that never matched offline (page stuck on prerendered "Loading…"); `getSession()` able to hang
  offline; the capture screen reading a FileList after the input had cleared it. All fixed and
  re-run green.
- All fixtures torn down: 0 `c17-*` companies or users, 0 sync receipts, 0 objects in
  `project-photos` / `change-order-photos` afterwards.

STILL NEEDS A HUMAN
- The acceptance on a real phone: airplane mode on an Android, 20 real shutter presses, hours,
  status, a change order, then signal back. Automation set files on inputs and emulated offline.
- Installing it: open the deployed HTTPS site in Chrome on the Android and use Install app. The
  manifest and service worker are in place; installability was not checked on a device (there is
  no deployment yet).
- Weak, flapping signal for real, and a phone left offline long enough (over an hour) for the
  access token to expire, then reconnecting.
- The storage-pressure warning and the eviction banner have unit-tested logic but were not
  triggered in a browser; real eviction cannot be produced on demand.
- Two tabs syncing at once (the Web Lock path) was not exercised.

## Deploy — production on Vercel, signed-in home menu (2026-12-12)

**Built:** Vercel project `papertrail` linked to the repo (main deploys production), served at
`app.huestonehomes.com` (Cloudflare CNAME, DNS only) and `papertrail-lemon.vercel.app`. Supabase
env vars and `NEXT_PUBLIC_APP_URL` set on the project. `/` now shows a menu of every section and a
sign-out button when signed in; signed out it still offers sign in / create account.

**Verified:** first production build READY on Vercel; Vercel reports the domain correctly configured
and its certificate challenge accepted. The owner signed in on a real Android phone and landed on the
old placeholder — the reason for the menu. The menu was driven in a headless Pixel 7: signed-out
links, demo sign-in landing on 6 tiles, a tile navigating to /clients, sign-out returning to login,
no page errors. typecheck, lint, build and 18 unit files / 343 tests pass; the live suites were not
re-run (no server or schema change).

**Needs a human:** install from Chrome on the phone and run the airplane-mode pass. Stripe keys are
not set on Vercel, so card payments are off in production.

## UX — navigation, starter pricebook, creation wizards (2026-12-12)

**Built:** a top bar (Back, PaperTrail → Home) and a five-tab bottom bar on every staff page. A
starter pricebook for eastern Iowa (77 items, 42 assemblies, 6 phase lists with shot lists; labor
$105/hr at 0 % markup) installable per trade, and installed into Huestone Holdings. Four wizards:
New job (client → address → job → phases), New estimate (trades → assemblies → measurements →
review), Setup (company → address → billing → trades, loads the pricebook) and Add to pricebook
(single item or measured assembly with a sample takeoff). Home gets a New job button and a setup
prompt. Fixed the settings page saving the tax rate 100× too small.

**Verified:** each wizard driven end to end in a headless Pixel 7 against a local production build,
on throwaway tenants torn down afterwards (teardown confirmed clean each time):
- New job: client, property, project and 8 phases created exactly once.
- New estimate: 14 lines saved; the total the wizard showed ($16,857.00) equals the saved lines.
- Setup: profile saved with tax 700 bp, terms 15, deposit 30 %; 37 items / 17 assemblies / 3
  templates loaded; settings then shows 7.00 and re-saving keeps 700 bp; the prompt disappears.
- Pricebook: an item saved with the suggested code, cost and markup; an assembly saved with 2
  components; its preview ($361.80 for 10 openings) matched the hand calculation.
No page errors in any run. lint, typecheck, build pass; full suite 31 files / 673 tests, including
the live isolation suite. The starter installer's live test (4) and price-range unit tests (47) pass.

**Needs a human:** use the wizards on the real phone. The starter prices are researched estimates,
not quotes — check the items you use most against your supplier before sending an estimate. The
setup prompt will show on Huestone until its address and phone are filled in.

## C18 — project pipeline, dashboard, phase scheduling (2026-12-13)

**Built:** a pipeline board (Lead → Estimating → Approved → Scheduled → In progress → Complete →
Closed, plus Lost) whose cards offer, as buttons and as drop targets, only the moves the transition
map allows. The map is one pure function (`lib/pipeline.ts`) mirrored in SQL; `transition_project()`
is the only way status changes, and a trigger refuses any other write. Phase scheduling (start, end,
people) with a week view and a "not scheduled yet" list. An owner dashboard on Home: on today, on the
clock, waiting on the client (with days), who owes money (aging), over hours, and nudges (estimate
unviewed 7+ days, change order unsigned while work goes on, invoice past due), each linking to its
fix. Global search over clients, addresses, jobs and EST-/CO-/INV- numbers. Migration
`20261213000000_workflow` applied to the live project.

**Verified:**
- Unit: transition map 11 tests, workflow functions 12 tests.
- Live `test:pipeline` 14/14 on two seeded tenants: TypeScript and SQL agree on all 320 pair × fact
  combinations; a signed-in user's direct status update is refused (42501), as is an insert into
  approved; lead → approved refused without a signed estimate and allowed with one, with its audit
  event; complete refused while a phase is open; closed is final; the service role's raw update is
  refused too; another company's project 404s; every card's targets equal the map. Dashboard
  figures equal the seeded rows (on today, on the clock, waiting days, aging total = sum of open
  balances, over hours 60 min on a 1 h phase), all three nudges fire, and they go away when their
  condition does. Tenant B sees none of A's rows; search finds by name, job, address and invoice
  number, and nothing across companies. Teardown confirmed: 0 c18 companies, 0 users left.
- That live test found a real bug before shipping: "on the clock" was always empty (an embed on a
  column that references auth.users). Fixed, and the dashboard now throws on any failed query.
- `test:isolation` 117 (was 110): phase_assignee cross-tenant reads, cross-company assignment and
  removal refused, and project status cannot be written from the browser.
- Browser, local production build, throwaway tenant (torn down clean), 20 checks: Pixel 7 — legal
  move buttons only, a button move saves, scheduling a phase with a person shows in the week view
  and unlocks "→ Scheduled", the dashboard lists it under On today, search finds client, job and
  address; desktop window — drag to an illegal column does nothing, drag to a legal one saves; the
  API returns 409 for lead → closed and 400 for a status PATCH. No page errors.
- Gates: build, lint, typecheck pass; full suite 34 files / 717 tests.

**Needs a human:** use the board and schedule on the real phone. Drag has only been driven in a
headless desktop browser; on the phone, use the "→ Stage" buttons.

## Jobsite redesign and simplification pass (UX, not a spec)

**Built:** The app restyled to the "Jobsite" direction the user picked from three mockups: dark
background, one amber accent for actions, Barlow / Barlow Condensed self-hosted through next/font.
Every colour in `globals.css` is now a CSS variable; client pages (`/v/…`) put `.theme-paper` on
the whole frame and stay light. Four tabs (Today, Jobs, Money, More) with icons; a new More page holds
the pricebook, phase lists, settings and Sign out. Today is the dashboard rebuilt: an amber "on the
clock" card with Stop, "Needs you · N" rows each with one action, On today, Owed / Late tiles. The job
page opens on a hub: status, client · address, Clock / Photo / Change, phase progress, then five tabs.
Jobs now move through the pipeline by themselves (`autoMoves()` in `lib/pipeline.ts`,
`advanceProject()` in `lib/workflow-server.ts`): a dated phase → Scheduled; a timer start or phase
status change → In progress; the last phase done, or the clock that blocked it stopped → Complete.
Each step goes through `canTransition()` and `transition_project()`, so it is audited. Lead, Lost and
Closed stay manual. Status codes are shown as words (`lib/labels.ts`). A one-person company sees no
"Who's on it" picker. Fixed along the way: link-buttons were amber text on amber (the global link
colour now has zero specificity), and the phase board's running clock had kept a light style.

**Verified:**
- Unit: `autoMoves` 4 tests (every step it takes is one `canTransition` allows; it never enters
  Lead, Lost or Closed); `humanStatus` 3 tests.
- Browser, local production build, Pixel 7, throwaway solo tenant (torn down clean), 24 checks:
  dark background and Barlow Condensed headings; four tabs; setup prompt; no people picker when
  scheduling; dating a phase moved the job Approved → Scheduled; the hub's Clock started a timer on
  the current phase and moved the job → In progress, and the chip updated without a reload; all five
  job tabs fit; Today showed the running clock with dark text on amber and its Stop stopped the
  timer; completing one of two phases left the job In progress, the second moved it → Complete; three
  `project.status_changed` audit rows; amber link-buttons readable; client page light, frame
  included, with no app tabs. No page errors. I looked at every screenshot; the first pass found the
  four visual defects above, all fixed and re-checked.
- Gates: build, lint, typecheck pass. Full suite run 1: 35 files / 724 tests passed. Run 2, after the
  last UI fixes: 4 tests in `document-db` and `estimate-db` timed out at 5 s against the live
  project; re-run alone, both files passed 32/32 and no fixtures were left. Those suites are untouched
  by this change.

**Needs a human:** look at it on the real phone, in daylight and indoors. Fonts and contrast have only
been seen in headless Chromium.

## C19 — verifiable project evidence packet export (2026-12-14)

**Built:** "Evidence packet" on a job's Details tab (owner/admin). It makes one PDF of the job's
record: a cover page (letterhead, project, client, property, date range, client/internal mode, a
contents list with page numbers), then contract history (every issued estimate version with
superseded markers, every change order with its status, and the derivation of the current contract
total), signature certificates with hashes, the payment ledger, the phase record (estimated vs actual
hours, dates worked, time entries), the photo record (chronological, phase-labelled, captioned,
thumbnails) and the access log (when the client opened and signed each document). Scope: the whole
job, a date range or one phase. A client copy leaves out internal notes, costs, margins, payment
fees, photo GPS and internal-only photos; ticking "Include internal" puts them in.

Each packet is a `document` of kind `evidence_packet` (PKT-####) with its SHA-256, linked to an
`evidence_packet` row (migrations `20261214000000`, `20261214000001`, both applied) that freezes its
scope, mode and `as_of` instant. Nothing after `as_of` appears, and state is worked out from
timestamps, so regenerating a packet reads the same records and gives the same bytes. "Check"
compares the stored file with its hash and a fresh render with the stored file. "PDF + photos (ZIP)"
adds the full-resolution photos and a manifest of SHA-256s, uploaded to a private `packet-exports`
bucket and handed out as a 10-minute signed link. Packet rows can't be edited or deleted except
through `purge_evidence_packets(project_id)`. Packet PDFs are now refused to crew on
`/api/document/[id]`.

**Verified:**
- Unit (`lib/packet.test.ts`, 14): every section, in order; contract total = signed version +
  approved change orders only (declined and post-cut-off excluded); ledger balance, hours and
  variance; client copy contains none of 13 internal values while the internal record contains all
  of them, asserted both on the model and on text decoded from the rendered PDF; date and phase
  scopes; an earlier `as_of` hides later records; byte-identical regeneration; the cover's page
  numbers; a real JPEG thumbnail embeds; ZIP CRC-32 and determinism. Python's `zipfile` read a
  generated archive cleanly.
- Live (`npm run test:packet`, 9, both tenants seeded): a fully exercised job (a signed estimate, a
  signed change order, an invoice with a recorded check, two phases with time, a progress photo and
  an internal-only issue photo, two link opens). The stored PDF's text has every section and the
  right contract total, balance, hours, signature count, opens and photo count. Nothing from tenant B
  and no internal field in the client copy; all of them in the internal record. Both packets
  regenerate to the stored hash. Packet rows refuse update and delete (42501). The ZIP downloads with
  3 entries and no hash mismatch. A phase packet covers that phase only. Another company's phase or
  project is refused. Teardown left 0 companies, users, packets or export objects (checked after).
- Isolation: `evidence_packet` added to the per-table cross-tenant checks, plus a check that an
  authenticated user can't create, edit or delete a packet. `test:isolation` 1 file, 121 passed.
- Browser, local production build, Pixel 7, throwaway tenant (torn down clean), 6 checks: the panel
  on Details; the phase picker lists the job's phases; Make client packet downloads PKT-0001.pdf;
  it is listed as a client copy; Check reports the stored file intact and the regeneration identical.
- Looked at all nine pages of a rendered internal packet. That pass found that pdf-lib rejects a
  valid JPEG whose bytes don't start at offset 0 of their buffer ("SOI not found"); the renderer now
  copies image bytes first.
- Gates: build, lint, typecheck pass. Full suite: 37 files, 750 of 751 tests passed. The one failure
  was `document-db`'s concurrent-numbering test timing out at 5 s against the live project, the same
  flake as in the last entry. Re-run alone, `test:documents` passed 12/12. Untouched by this change.

**Needs a human:** open a real packet from a real job and read it. The live test's photos are tiny
synthetic JPEGs, so a packet with many real phone photos has not been made. The PDF is served
through a function response, which Vercel caps at 4.5 MB; a photo-heavy job could hit that (the ZIP
path has no such cap). Times are printed in UTC.
