🟩 leyyo
🟩 search
🟩 full-text-search
🟩 azure
🟩 azure-ai-search

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-azure

The Azure AI Search driver of `@leyyo/search`, on `@azure/search-documents` 13. Applications
import the client from here (`azure`) and never install it themselves.

```ts
import { AzureSearchEngine, azure } from '@leyyo/search-azure';

AzureSearchEngine.create('docs')
  .azure({ endpoint, credential: new azure.AzureKeyCredential(adminKey) })
  .attach();
// or a token credential of @azure/identity, with the options of the clients
AzureSearchEngine.create('docs')
  .azure({ endpoint, credential: new DefaultAzureCredential(), retryOptions: { maxRetries: 2 } })
  .attach();
```

The credential needs the rights to read the service statistics, make, change and delete indexes,
and read and write documents (an admin key, or the roles Search Service Contributor and Search
Index Data Contributor). An index is an Azure index:

| Leyyo                         | Azure                                                    |
| ----------------------------- | -------------------------------------------------------- |
| index name                    | the same with `-` for `_` (`blog_posts` is `blog-posts`) |
| `id`                          | the key, `Edm.String`, filterable and sortable           |
| `text` fields                 | `Edm.String` / `Collection(Edm.String)`, searchable      |
| `keyword` fields              | `Edm.String` / `Collection(Edm.String)`, filterable      |
| `number` fields               | `Edm.Double` / `Collection(Edm.Double)`, filterable      |
| `boolean` fields              | `Edm.Boolean`, filterable                                |
| `date` fields                 | `Edm.Int64` epoch milliseconds, filterable               |
| undeclared fields, empty `[]` | JSON in one hidden string field, put back on every read  |

Fields that are not arrays (but booleans) are also sortable. `ensureIndex` on an existing index
keeps its fields and adds the new ones (Azure never drops a field; a changed type fails with
`SearchQueryError`).

## Matching

- A query finds the documents that have every word of it, the last one also as a prefix: the
  words (runs of letters and digits, lowercased) become a Lucene query, `+harbor +dawn*`, with
  `queryType: 'full'`, `searchMode: 'all'` and the `text` fields as `searchFields`. Azure's
  analyzer (`standard.lucene`) cuts the documents into words; no typo tolerance.
- The conditions run in Azure as an OData `$filter`: `eq`, `ne`, `gt`, `ge`, `lt`, `le`,
  `search.in` for `in` and `not-in`, `any` over arrays for `includes`, `intersects` and
  `not-intersects`. A document without the field matches the negations.
- Azure sorts (`orderby`, `id asc` last) and pages (`skip`, `top`); `total` is its count. Without
  a sort, a query gives the best scores first. A document without a sort field comes first in an
  ascending sort (Azure puts nulls first), not last as in the in-process drivers.
- Writes upload whole documents (`uploadDocuments`), so an upsert replaces every field.
- Azure indexes in near real time: a write shows in reads, searches and counts about a second
  after the call returns, not when it returns. Code that reads right after a write retries
  (the shared suite runs with `settleMs: 5000`); the driver does not sleep.
- `get` is a search with a filter on the ids, so it lags writes the same way.
- Errors: an endpoint that cannot be reached and 5xx are `SearchUnavailableError`, 401 and 403
  `SearchAuthenticationError`, 429 `SearchQuotaError`, 404 (an index that does not exist), other
  4xx and a batch with a failed document (207) `SearchQueryError`.
- An index name with two `_` in a row becomes a name Azure refuses (two dashes in a row).

The shared suite runs when `AZURE_SEARCH_ENDPOINT` and `AZURE_SEARCH_KEY` (an admin key) are set;
without them the unit tests run on a fake HTTP client of the SDK.
