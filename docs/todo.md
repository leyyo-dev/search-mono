# Later phases

- [1][acc] Run the **Algolia suite**: not run yet; no account here. Run it with
  `SEARCH_ALGOLIA_APP_ID` and `SEARCH_ALGOLIA_API_KEY`.
- [2][acc] Run the **Azure AI Search suite**: not run yet; no service here and no emulator. Run it
  with `SEARCH_AZURE_ENDPOINT` and `SEARCH_AZURE_API_KEY`.
- [3][low] Add **facets**: counts per value of keyword fields (Meilisearch, Typesense,
  Elasticsearch and Algolia have them; the in-process drivers through `searchMatcher`).
- [4][low] Add **highlights and snippets** of the matched words.
- [5][low] Add **OR filters and nested conditions**: a filter tree once a use needs it; `null` /
  `undefined` conditions (Typesense and Algolia cannot filter on a missing field).
- [6][low] Add **text operators on keywords**: `starts`, `contains`, `matches` of the list
  filters.
- [7][low] Add **writes without waiting**: an option for bulk loads that do not need to read their
  writes at once (Elasticsearch `refresh: false`, Meilisearch without waiting for the task).
- [8][low] Add **batches**: `upsert` sends one request; large loads are split by the application.
- [9][low] Add **languages**: an analyzer, stop words and stemming per index or field.
- [10][low] Add **synonyms, ranking rules, typo settings** through a common shape; through
  `native` until then.
- [11][low] Support **nested fields** (`address.city`).
