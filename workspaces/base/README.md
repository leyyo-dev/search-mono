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
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 search
🟩 full-text-search
🟩 search-engine

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search

The search base of the Leyyo platform: named engines, indexes with typed fields, documents,
full-text search with the filters, sorts and pages of the leyyo list filters, one set of errors, a
memory engine and the shared driver tests (`@leyyo/search/testing`). Drivers extend
`SearchEngine`; the application attaches them and injects them with `@InjectSearch`.

```ts
import { InjectSearch, MemorySearchEngine, type SearchEngine } from '@leyyo/search';

MemorySearchEngine.create('catalog').memory().attach();

class ProductSearch {
  @InjectSearch('catalog') accessor catalog!: SearchEngine;

  async start(): Promise<void> {
    await this.catalog.ensureIndex('products', {
      fields: {
        name: 'text',
        brand: 'keyword',
        price: 'number',
        isActive: 'boolean',
        createdAt: 'date',
        tags: { type: 'keyword', isArray: true },
      },
    });
  }

  async find(query: string) {
    return this.catalog.search('products', {
      query,
      where: [{ name: 'price', op: 'between', values: [10, 50] }],
      orderBy: [{ name: 'createdAt', direction: 'desc' }],
      limit: 20,
      offset: 0,
    });
    // { items: [{ id, name, brand, ... }], total }
  }
}
```

- An index is used once it is declared in the process: `ensureIndex` declares it and makes it (or
  adds new fields to it), `define` only declares it, for a process that uses an index another one
  makes. The base checks every document, condition and sort against the fields.
- `text` fields are searched by the query: a document matches when it has every word of the query,
  the last one also as a prefix; how words are matched (typos, stems, languages) is the engine's.
  The other types are filtered and sorted; `date` values are ISO 8601 times.
- Without a sort a search with a query gives the best matches first; one without a query is sorted
  by `id`. `limit` is 1 to 250 (20 by default), `offset + limit` at most 1000.
- Writes are visible to searches when `upsert` and `delete` return.

The memory implementation is `MemorySearchEngine`: it reads every document, matches each word of
the query as the start of a word, and has no typo tolerance or stemming. `searchMatcher` filters,
sorts and pages documents in the process for the drivers that keep them there.

## Health and metrics

When the application has imported `@leyyo/app-infra`, `SearchHost` gives every engine a
non-critical health check, `search-<name>` (`ping()`), and `searchMetrics` measures the operations
on the metrics endpoint, in the base, so every driver is covered:

| Metric                              | Labels                       |
| ----------------------------------- | ---------------------------- |
| `search_operations_total`           | `connection`, `op`, `result` |
| `search_operation_duration_seconds` | `connection`, `op`           |

`op` is `ensure-index`, `has-index`, `drop-index`, `upsert`, `get`, `delete`, `count`, `search`
or `ping`; `result` is `ok` or `error`. Index names, document ids and query text are never labels.
Without `@leyyo/app-infra` nothing is measured.
