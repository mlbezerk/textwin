# Development

Requirements: Node 22+, pnpm 10, Postgres 16.

```sh
pnpm install
pnpm build
createdb textwin_test   # tests use TEST_DATABASE_URL, default postgres://textwin:textwin@localhost:5432/textwin_test
pnpm test
```

- `packages/engine`: text extraction (PDF, Word, PowerPoint, OpenDocument, RTF,
  HTML, text), keyed fingerprints and the pairwise report. No database, no keys.
- `apps/server`: the Fastify server: LTI 1.3 (`src/lti`), pages inside the LMS
  (`src/web/tool.ts`), admin pages (`src/admin`), database (`src/db`, Drizzle).
- `apps/server/test/support/mock-lms.ts`: a small LTI 1.3 platform used by the
  tests. It signs launches, answers token requests, records scores and serves a
  class list.

## Database changes

Edit `apps/server/src/db/schema.ts`, then `pnpm --filter @textwin/server db:generate`.
Migrations run when the server starts.

## Screenshots

`test/support/screenshots.ts` runs Textwin inside the mock LMS in a browser and
saves screenshots. It needs Playwright, which is not a dependency:

```sh
cd apps/server && npx tsx test/support/screenshots.ts ../../screenshots
```
