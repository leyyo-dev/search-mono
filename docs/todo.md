# Later phases

- [1][acc] Run the **Algolia suite**: not run yet; no account here. Run it with
  `SEARCH_ALGOLIA_APP_ID` and `SEARCH_ALGOLIA_API_KEY`.
- [2][acc] Run the **Azure AI Search suite**: not run yet; no service here and no emulator. Run it
  with `SEARCH_AZURE_ENDPOINT` and `SEARCH_AZURE_API_KEY`.

## From the notes (user, 2026-11-17)

- [12][low] A query of only punctuation (`"!!!"`) gives no chunks, `must` stays empty and every
  document matches (`base/src/query-dsl.ts` near 77). manticore parses a 2xx answer with
  `JSON.parse` unguarded (`manticore/src/manticore.ts` near 541) (audit 3, L6; defect catalog D5).
- [13][acc] Test `[3.1.5]` fails on a real Atlas cluster, also at HEAD; fix it and rerun the suite
  on the account (deep audit).
