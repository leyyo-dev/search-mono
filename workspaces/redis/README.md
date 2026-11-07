🟩 leyyo
🟩 search
🟩 full-text-search
🟩 redis
🟩 redisearch

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-redis

The Redis driver of `@leyyo/search`, on the Redis Query Engine (Redis 8, or Redis Stack), with the
node-redis of `@leyyo/cache-redis`. It opens a connection of its own; applications install no
Redis client themselves.

```ts
import { RedisSearchEngine } from '@leyyo/search-redis';

RedisSearchEngine.create('docs')
  .redis({ url: 'redis://localhost:6379', keyPrefix: 'search:' })
  .attach();
```

Redis keeps data in memory: use a Redis kept for search, with persistence, never the cache one.

## Mapping

A document is the JSON `search:<index>:<id>` (`JSON.SET`), kept exactly as it was given, dates as
epoch milliseconds; undeclared fields are stored, never indexed. The index is the query engine
index `search:<index>` (`FT.CREATE ... ON JSON PREFIX 1 search:<index>:`), without stop words:

| Field            | Attribute                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------- |
| `text`           | `TEXT NOSTEM`                                                                                 |
| `keyword`, `id`  | `TAG CASESENSITIVE` with a separator that never shows, so a value stays whole; `SORTABLE UNF` |
| `number`, `date` | `NUMERIC`, `SORTABLE`                                                                         |
| `boolean`        | `TAG` (`true` / `false`)                                                                      |
| arrays           | the same on `$.<field>[*]`, not sortable                                                      |

A new field of the spec is added with `FT.ALTER ... SCHEMA ADD`; Redis indexes the documents it
already has again in the background. A field of another type fails with `SearchQueryError`.
Writes are indexed before they return. A write, a read or a delete on an index that was not made
fails with `SearchQueryError` instead of touching keys.

## Searching

- The query: every word of it (runs of letters and digits, lowercase) in one of the `text` fields,
  `@title|body:(harbor dawn*)`; the last word also as a prefix. The engine expands prefixes of two
  characters or more only (`MINPREFIX`), so a one-letter last word matches as a whole word, and a
  prefix expands to at most 200 words (`MAXEXPANSIONS`). Redis tokenizes the documents itself: `_`
  belongs to a word there.
- Conditions: `@lang:{en|tr}`, `@year:[(2020 +inf]`, negations as `-@...`, so a document without
  the field matches them; `includes` is one clause per value.
- Without a sort, `FT.SEARCH` orders by score with `LIMIT offset limit` and gives the total.
- With a sort, `FT.AGGREGATE ... SORTBY` sorts by all its keys (`FT.SEARCH` takes one); it gives the
  ids of the page, the documents come from `JSON.MGET` and the total from an `FT.SEARCH ... LIMIT
0 0` of the same query. Documents without the field come last.
- `count` is the total of `*`.
