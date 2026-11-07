# Later phases

- **Algolia suite**: not run yet; no account here. Run it with `ALGOLIA_APP_ID` and
  `ALGOLIA_API_KEY`.
- **Azure AI Search suite**: not run yet; no service here and no emulator. Run it with
  `AZURE_SEARCH_ENDPOINT` and `AZURE_SEARCH_KEY`.
- **Couchbase suite**: not run yet (2026-11-07); needs the credentials of the local Couchbase
  (`COUCHBASE_SEARCH_URL`, `COUCHBASE_SEARCH_USER`, `COUCHBASE_SEARCH_PASSWORD`).
- **The entity side** (leyyo/entity-mono): `@InSearch`, `@Filterable` and `@Sortable` fields make
  the index spec; an `entity.record-written` event through the outbox feeds `upsert`;
  `FilterRequest.query` and `GET .../pairs?query=` go through `search`, then the store by id;
  `repo.reindex()` fills an index.
- **Facets**: counts per value of keyword fields (Meilisearch, Typesense, Elasticsearch and
  Algolia have them; the in-process drivers through `searchMatcher`).
- **Highlights and snippets** of the matched words.
- **OR filters and nested conditions**: a filter tree once a use needs it; `null` / `undefined`
  conditions (Typesense and Algolia cannot filter on a missing field).
- **Text operators on keywords**: `starts`, `contains`, `matches` of the list filters.
- **Writes without waiting**: an option for bulk loads that do not need to read their writes at
  once (Elasticsearch `refresh: false`, Meilisearch without waiting for the task).
- **Batches**: `upsert` sends one request; large loads split by the application.
- **Languages**: an analyzer, stop words and stemming per index or field.
- **Synonyms, ranking rules, typo settings** through a common shape; through `native` until then.
- **Nested fields** (`address.city`).
- **Metrics**: `search_requests_total{engine, op}`, `search_request_duration_seconds` with the
  infra phase.
