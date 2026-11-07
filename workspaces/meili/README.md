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

                         ░██░██░██
                            ░██
░█████████████  ░███████ ░██░██░██
░██   ░██   ░██░██    ░██░██░██░██
░██   ░██   ░██░█████████░██░██░██
░██   ░██   ░██░██       ░██░██░██
░██   ░██   ░██ ░███████ ░██░██░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 search
🟩 full-text-search
🟩 meilisearch

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-meili

The Meilisearch driver of `@leyyo/search`, on `meilisearch`. Applications import the client from
here (`meilisearch`) and never install it themselves.

```ts
import { MeiliSearchEngine } from '@leyyo/search-meili';

MeiliSearchEngine.create('docs').meilisearch({ host: 'http://localhost:7700', apiKey }).attach();
```

An index is a Meilisearch index with the primary key `id`. The `text` fields are its searchable
attributes; the other fields and `id` are filterable, and the `keyword`, `number` and `date`
fields that are not arrays sortable. Its ranking rules put `sort` first, so a sort given with a
query wins over relevance; without one, Meilisearch's ranking orders the matches. A query matches
the documents with every word of it (`matchingStrategy: 'all'`), the last word also as a prefix;
Meilisearch's typo tolerance stays on. Every write waits for its task, a failed task fails the
call, and a write to a missing index fails instead of making it. A search asks for one page from
the start, so its total is exact up to the index's `maxTotalHits` (1000 by default).
