🟩 leyyo
🟩 search
🟩 full-text-search
🟩 mongodb
🟩 atlas-search

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-mongo

The MongoDB driver of `@leyyo/search`, with Atlas Search (Atlas, or `mongodb/mongodb-atlas-local`
with `mongot`), over a store of `@leyyo/document-mongodb`. It installs no library: the calls run on
the database of that store.

```ts
import { MongoStore } from '@leyyo/document-mongodb';
import { MongoSearchEngine } from '@leyyo/search-mongo';

MongoStore.create('main').mongo({ url, database: 'app' }).attach();
MongoSearchEngine.create('catalog').store('main').mongo({ indexWaitMs: 60_000 }).attach();
```

`.store(...)` takes the store by its name (`default` when left out), a DI token or the store
itself; it is resolved and opened when the engine connects, and a missing one stops the start with
a `DeveloperError`. `.mongo({ indexWaitMs })` sets how long index changes and writes wait for the
search index (60 s by default). The client belongs to the store: closing the search engine leaves
it open.

## Indexes

An index is a collection of the same name with the Atlas Search index `search`, with static
mappings (`dynamic: false`):

| Field type       | Mapping                      |
| ---------------- | ---------------------------- |
| `text`           | `string` (`lucene.standard`) |
| `keyword`        | `token`                      |
| `number`, `date` | `number` (dates as epoch ms) |
| `boolean`        | `boolean`                    |
| `_id` (the id)   | `token`                      |

A document is kept as `{ _id: id, _w, ...fields }`; `_w` stamps the documents of one write, and
the fields of the engine (`_id`, `_w`) never come back. `ensureIndex` creates the collection and
the search index, or updates the definition when the fields changed, and waits until the index is
`READY` and queryable. An index needs the collection and its search index: any call on a
collection without them is `SearchQueryError`, and a write never makes a collection.

## Writes

Atlas Search follows the collection in the background. So that a search sees a write when the call
returns, `upsert` waits until `$searchMeta` counts every document of its stamp, and `delete` until
it counts none of the ids; past `indexWaitMs` the call fails with `SearchUnavailableError` (the
write itself is done). This costs one or more extra calls per write, about a second on Atlas Local.

## Matching

A search with words runs `$search` with a `compound`: one `must` clause per word over every text
field, `text` for the words and `wildcard` (`word*`, `allowAnalyzedField`) for the last one, so the
last word matches as a prefix. Words are split like the memory engine (runs of letters and digits,
lowercase), so they never carry wildcard syntax. Matching follows `lucene.standard`: lowercased, no
stemming and no typo tolerance; numbers such as `3.14` stay one token, so the query `3` does not
find them. Without a sort the matches are ordered by `searchScore`, then by `_id`.

A search without words (no query, or one without letters or digits) is a plain aggregation:
`$match`, `$sort`, `$skip`, `$limit`, and `$count` for the total, read from the collection
directly.

## Conditions and sorts

- In `$search`: `eq` is `equals`; `in` and `intersects` are `in`; `includes` is one `equals` per
  value; ranges are `range`; all of them in `filter`. `not-eq`, `not-in` and `not-intersects` are
  the positive forms in `mustNot`, so a document without the field meets them.
- In the plain aggregation: `$eq`, `$ne`, `$in`, `$nin`, `$all`, `$gt`... — the same meaning.
- Sorts: in `$search` with `noData: 'highest'` ascending and `'lowest'` descending, in the
  aggregation with a flag per key, so a document without the field comes last in both directions.
  Keywords sort in byte order.

## Totals and errors

`$search` counts with `count: { type: 'total' }`, read through `$$SEARCH_META` in a `$facet` next
to the page, so a page after the last match still has its total. Errors: network and server
selection errors are `SearchUnavailableError`, codes 13 and 18 `SearchAuthenticationError`, the
memory and disk limits (146, 292, 14031) `SearchQuotaError`, other server errors
`SearchQueryError`.
