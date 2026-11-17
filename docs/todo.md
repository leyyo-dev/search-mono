# Later phases

- [1][acc] Run the **Algolia suite**: not run yet; no account here. Run it with
  `SEARCH_ALGOLIA_APP_ID` and `SEARCH_ALGOLIA_API_KEY`.
- [2][acc] Run the **Azure AI Search suite**: not run yet; no service here and no emulator. Run it
  with `SEARCH_AZURE_ENDPOINT` and `SEARCH_AZURE_API_KEY`.

## From the notes (user, 2026-11-17)

- [12][low] manticore parses a 2xx answer with `JSON.parse` unguarded (`manticore/src/manticore.ts`
  near 541) (audit 3, L6; defect catalog D5).
- [13][acc] Test `[3.1.5]` fails on a real Atlas cluster, also at HEAD; fix it and rerun the suite
  on the account (deep audit).

## Docs out of date (user, 2026-11-17)

Found while writing `docs/use-cases.md`; the code is right, the docs follow it.

- [14][mid] `docs/design.md` is out of date: it says seven drivers (16 exist); facets, highlights,
  synonyms, analyzers and ranking out of scope (they exist); conditions joined only with AND (`or` /
  `and` groups exist); out-of-range paging a `DeveloperError` (it is corrected; user mistakes are
  `SearchRequestError`, 422); skipping the write wait to do (`isWaiting`, `batchSize` exist);
  metrics out of scope (`search_operations_total` exists).
