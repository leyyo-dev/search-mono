🟩 leyyo
🟩 search
🟩 full-text-search
🟩 manticore

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-manticore

The Manticore Search driver of `@leyyo/search`, on the official client `manticoresearch` 10. It
talks SQL over the HTTP endpoint (`/sql`) of the server. Applications import the client from here
(`manticoresearch`, typed by this package: the client ships no types) and never install it
themselves.

```ts
import { ManticoreSearchEngine } from '@leyyo/search-manticore';

ManticoreSearchEngine.create('catalog')
  .manticore({ url: 'http://manticore:9308', username, password })
  .attach();
```

`.manticore(...)` takes `url`, `username` and `password` (Basic) or `token` (Bearer), and
`timeoutMs` (of every HTTP call, 60 s by default). `native` holds the client (`client`) and its
SQL, document and search endpoints (`utils`, `index`, `search`).

## Indexes

An index is a real-time table, made with `min_prefix_len='1'`:

| Column         | Holds                                                                       |
| -------------- | --------------------------------------------------------------------------- |
| `id`           | Manticore's 64-bit id: 63 bits of the SHA-256 of the id                     |
| a `text` field | a full-text field, indexed and not stored; an array's items joined          |
| `_key`         | `string`: the id as the hex of its UTF-8, for filters and sorts             |
| `_src`         | `string`: the document as written (JSON), given back as it is               |
| `_doc`         | `json`: the declared fields other than `text`, which filters and sorts read |

- Only the `text` fields are columns; a new one is added with `ALTER TABLE ... ADD COLUMN`
  (documents written before it are not indexed for it). Other fields need no change of the table.
- Numbers are kept in the JSON attribute, not in a `float` column: Manticore has no double, and a
  `float` is 32 bits. Dates are epoch milliseconds there, booleans JSON booleans.
- Manticore compares strings case-insensitively, also `=`. Keywords and the id are therefore kept
  as the hex of their UTF-8: equal only when they are equal, sorted by code point.
- Documents are read from `_src`: JSON attributes come back with 6 decimals only.
- Two ids of the same 63-bit hash would replace each other; reads drop a document of another id,
  but a write cannot tell. Unlikely below billions of documents.

## Writes, reads, searches

- Writes are `REPLACE` statements of up to 500 rows (and about 4 MB); a real-time table
  searches them when the call returns. Reads are `SELECT _src ... WHERE id IN (...)`.
- A query matches the documents that have every word of it in the `text` fields, the last word
  also as a prefix: `MATCH('harbor dawn*')`. Its words are runs of letters and digits, lowercased,
  so no operator of Manticore's full-text syntax gets through. Without a sort the best matches
  (`WEIGHT()`) come first, then by `id`.
- Conditions read `_doc.<field>` (and `_key` for `id`): `=`, `!=`, `<` ... `>=`, `IN`, `NOT IN`;
  `includes` is one `IN` per value, `intersects` an `IN`, `not-intersects` a `NOT IN` (on a JSON
  array they test its items). A document without the field meets the negations only.
- Sorts read `_doc.<field>`. Manticore puts a missing value first in an ascending sort, so an
  `IS NULL` column is sorted before it. Manticore takes 5 sort keys: these columns are added only
  while they fit (two keys and `id` always fit), and more than four keys besides `id` fail with
  `SearchQueryError`.
- The total is `total_found` of `SHOW META`, exact (`cutoff=0`, `max_matches=1000`).

## Errors

No answer (refused, broken, timed out) is `SearchUnavailableError`; 401 and 403
`SearchAuthenticationError`; 429 or a "maxed out" answer `SearchQuotaError`; other 4xx and a 500
with Manticore's reason (an unknown table, a wrong statement) `SearchQueryError`; other 5xx
`SearchUnavailableError`.

## Tests

`MANTICORE_URL=http://localhost:9308 npm test` runs the shared suite; without it, it is skipped.
