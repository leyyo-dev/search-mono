🟩 leyyo
🟩 search
🟩 full-text-search
🟩 solr

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-solr

The Apache Solr driver of `@leyyo/search`, for Solr 9 in SolrCloud mode, over the HTTP API of Solr
through the `HttpClient` of `@leyyo/http` (Solr has no maintained Node library). The application
attaches an http-client provider (`@leyyo/http-axios`).

```ts
import { AxiosProvider } from '@leyyo/http-axios';
import { SolrSearchEngine } from '@leyyo/search-solr';

AxiosProvider.create().client({ timeoutMs: 60_000 }).attach();
SolrSearchEngine.create('catalog')
  .solr({ url: 'http://solr:8983/solr', basicAuth: { user, password } })
  .attach();
```

Solr is a third party: no correlation id, no baggage, credentials only from `tokenProvider`
(Bearer) or `basicAuth` (Basic). `.search({ timeoutMs })` is also the timeout of every request;
otherwise the provider's. `native` is the `HttpClient`.

## Indexes

An index is a collection of one shard and one replica, made with the Collections API without a
configset name, so Solr copies `_default` to `{index}.AUTOCREATED` (dropped with the collection),
and with the core property `update.autoCreateFields=false`: the field guessing of `_default` is
off, a field Solr does not know is refused.

| Field     | Schema API field                                                  |
| --------- | ----------------------------------------------------------------- |
| `id`      | the unique key `id` of `_default` (`string`)                      |
| `_src`    | `string`, stored only: the document as written (JSON), given back |
| `text`    | `text_general`, indexed, not stored                               |
| `keyword` | `string`, doc values, `sortMissingLast`                           |
| `number`  | `pdouble`, doc values, `sortMissingLast`                          |
| `boolean` | `boolean`, doc values, `sortMissingLast`                          |
| `date`    | `plong` of epoch milliseconds, doc values, `sortMissingLast`      |

Arrays are `multiValued`. A new field of the spec is added with `add-field`; a field of another
type is left as it is. Undeclared fields are never sent to Solr; they live in `_src` only.

## Writes, reads, searches

- Writes and deletes go to `/update` with `commit=true&softCommit=true`, so they are visible when
  the call returns. Reads are the real-time get (`/get?ids=...&fl=_src`).
- Searches go to the JSON Request API (`/query`). A query matches the documents that have every
  whitespace chunk of it in some `text` field, as a phrase (analyzed like the documents), the last
  chunk also with its last word as a prefix (`title:dawn*`). Chunks are quoted, so Lucene's syntax
  never gets through. Without a sort the best matches (`score`) come first, then by `id`.
- Each condition is one filter query: a quoted term (`lang:"en"`), a range (`year:{"2021" TO *]`),
  `field:("a" OR "b")`, `+tags:"a" +tags:"b"` for `includes`, and a negative query for the
  negations, which a document without the field meets.
- Sorts use the doc values; a document without the field comes last both ways. The total is
  `numFound`, exact.

## Errors

A timeout or no answer is `SearchUnavailableError`; 401 and 403 `SearchAuthenticationError`; 429
`SearchQuotaError`; other 4xx (an unknown collection, an unknown field) `SearchQueryError`; 5xx
`SearchUnavailableError`; a failure reported by the Collections API `SearchEngineError`.

## Tests

`SOLR_URL=http://localhost:8983/solr npm test` runs the shared suite with `@leyyo/http-axios`;
without it, it is skipped. A fake server checks the status mapping either way. Solr makes a
collection in seconds (tens of seconds on a slow Docker), so the tests have long timeouts.
