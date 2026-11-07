# Workspaces

Written:

- @leyyo/search
- @leyyo/search-elastic
- @leyyo/search-open
- @leyyo/search-meili
- @leyyo/search-typesense
- @leyyo/search-flex
- @leyyo/search-fuse
- @leyyo/search-algolia

Proposed (not decided):

- @leyyo/search-couchbase: the Search service (FTS) of Couchbase, on a store of
  `@leyyo/document-couchbase`, so the entities' own database searches without a second system
- @leyyo/search-postgres: PostgreSQL full-text search (`tsvector`, GIN), on a database of
  `@leyyo/sql-postgres`
- @leyyo/search-mongo: MongoDB Atlas Search (`$search`), on a store of `@leyyo/document-mongodb`
- @leyyo/search-redis: the Redis Query Engine (`FT.SEARCH`), on `@leyyo/cache-redis` with a Redis
  kept for it, never the cache one
- @leyyo/search-manticore: Manticore Search, a light open-source server with an Elasticsearch-like
  HTTP API
- @leyyo/search-solr: Apache Solr
- @leyyo/search-orama: Orama, in process, written in TypeScript, with filters, facets and
  typo tolerance
- @leyyo/search-minisearch: MiniSearch, in process, small and fast
- @leyyo/search-azure: Azure AI Search (`prv.2.9`); Amazon OpenSearch Service is covered by
  `search-open` with its SigV4 signer
