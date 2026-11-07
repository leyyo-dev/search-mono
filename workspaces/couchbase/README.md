🟩 leyyo
🟩 search
🟩 full-text-search
🟩 couchbase

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-couchbase

The Couchbase driver of `@leyyo/search`, on the Search service (FTS) of Couchbase Server 7.6 or
later, over a store of `@leyyo/document-couchbase`. Applications install no Couchbase client
themselves.

```ts
import { CouchbaseStore } from '@leyyo/document-couchbase';
import { CouchbaseSearchEngine } from '@leyyo/search-couchbase';

CouchbaseStore.create('main').couchbase({ url, bucket: 'app', username, password }).attach();
CouchbaseSearchEngine.create('docs').store('main').couchbase({ scope: 'search' }).attach();
```

`.store(...)` takes the store's name, a DI token or the store itself (`default` when left out);
the cluster belongs to the store, so closing the engine leaves it open. `.couchbase(...)` names the
scope of the indexes (`search` by default, made when missing) and how long the engine waits for the
Search service (`waitMs`, 60 s by default). The native client is that scope.

## Mapping

An index is a collection of the scope with a scoped search index of the same name on it
(`bucket.scope.index` in the service); making an index makes both and waits until the search index
answers, dropping it drops both. A document is kept under its id with KV `upsert`, exactly as it
was given (dates as epoch milliseconds, undeclared fields stored, never indexed); reads are KV
`get`s. The type mapping of the collection indexes only the declared fields and `id`:

| Field            | Mapping                                                          |
| ---------------- | ---------------------------------------------------------------- |
| `text`           | `text` with `leyyo_words`: runs of letters and digits, lowercase |
| `keyword`, `id`  | `text` with the `keyword` analyzer, doc values                   |
| `number`, `date` | `number`, doc values                                             |
| `boolean`        | `boolean`                                                        |

Arrays are mapped like their items, without doc values. A new field of the spec is added to the
mapping and the service builds the index again; a field of another type fails with
`SearchQueryError`.

## Consistency

The Search service indexes in the background. Every write and delete waits until the search index
has taken it in: a search at the sequence numbers of its mutations (`at_plus`), so the write is
visible when the call returns. The SDK's `consistentWith` names a scoped index by its short name,
which the service ignores; the engine sends the vectors under the full name itself. Documents
written before a field was added are indexed again in the background.

## Searching

- The query: a conjunction of one query per word (the words of `searchMatcher`, lowercase), each a
  `term` in one of the `text` fields, the last a `prefix`. The analyzer cuts words the same way, so
  matching is exact; there is no stemming and no typo tolerance.
- Conditions: `term`, `numericRange` and `booleanField` queries in the conjunction; negations go to
  `must_not` of a boolean query, so a document without the field matches them.
- Sort: field sorts (`string` for keywords and `id`, `number` for numbers and dates), documents
  without the field last; without a sort the service's score. `skip` and `limit` cut the page,
  `total_rows` is the total, and the documents come from KV in the order of the hits.
- `count` is the total of `match_all`.
