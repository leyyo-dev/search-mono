<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                                              ░██
                                              ░██
 ░███████  ░███████ ░██████  ░██░████░███████ ░████████
░██       ░██    ░██     ░██ ░███   ░██    ░██░██    ░██
 ░███████ ░█████████░███████ ░██    ░██       ░██    ░██
       ░██░██      ░██   ░██ ░██    ░██    ░██░██    ░██
 ░███████  ░███████ ░█████░██░██     ░███████ ░██    ░██

          ░██                    ░██░██
          ░██                    ░██
 ░██████  ░██ ░████████ ░███████ ░██░██ ░██████
      ░██ ░██░██    ░██░██    ░██░██░██      ░██
 ░███████ ░██░██    ░██░██    ░██░██░██ ░███████
░██   ░██ ░██░██   ░███░██    ░██░██░██░██   ░██
 ░█████░██░██ ░█████░██ ░███████ ░██░██ ░█████░██
                    ░██
              ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 search
🟩 full-text-search
🟩 algolia

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-algolia

The Algolia driver of `@leyyo/search`, on `algoliasearch` 5. Applications import the client from
here (`algolia`) and never install it themselves.

```ts
import { AlgoliaSearchEngine } from '@leyyo/search-algolia';

AlgoliaSearchEngine.create('docs').algolia({ appId, apiKey }).attach();
// with the options of the client: timeouts, hosts, requester, ...
AlgoliaSearchEngine.create('docs')
  .algolia({ appId, apiKey, timeouts: { connect: 2000, read: 5000, write: 30000 } })
  .attach();
```

The key needs the rights to search, add and delete records, list indexes, change settings and
delete indexes. An index is an Algolia index:

| Leyyo                             | Algolia                                        |
| --------------------------------- | ---------------------------------------------- |
| `text` fields                     | `searchableAttributes`                         |
| `keyword`, `boolean`, array, `id` | `attributesForFaceting` as `filterOnly(...)`   |
| `number` and `date` fields        | numeric attributes (dates as epoch ms)         |
| `id`                              | `objectID`, and the `id` attribute of a record |

`ensureIndex` sets these settings and waits for them; every write (`upsert`, `delete`,
`dropIndex`) waits for its task, so it is visible when the call returns.

## Matching

- A query finds the records that have every word of it (`removeWordsIfNoResults: 'none'`), the
  last one also as a prefix (`queryType: 'prefixLast'`), with Algolia's typo tolerance and
  ranking.
- The conditions run in Algolia, in its filter syntax: `in` and `intersects` as `OR` groups,
  `not-eq`, `not-in` and `not-intersects` as `NOT` (a record without the field matches them).
- Without a sort, Algolia ranks and pages (`offset`, `length`); `total` is its `nbHits`.
- Algolia sorts per query only through replica indexes. A search with a sort (also one without a
  query, which sorts by `id`) takes the first 1000 matches of Algolia and sorts and pages them in
  the process. When more than 1000 records match, the sort covers only those 1000; `total` stays
  Algolia's count.
- Errors: a host that cannot be reached and 5xx are `SearchUnavailableError`, 401 and 403
  `SearchAuthenticationError`, 429 `SearchQuotaError`, 404 (an index that does not exist) and other
  4xx `SearchQueryError`. Algolia makes an index on its first write, so `upsert` on an index that
  does not exist makes it instead of failing.
