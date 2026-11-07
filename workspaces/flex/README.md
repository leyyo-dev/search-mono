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

    ░████░██
   ░██   ░██
░████████░██ ░███████░██    ░██
   ░██   ░██░██    ░██░██  ░██
   ░██   ░██░█████████ ░█████
   ░██   ░██░██       ░██  ░██
   ░██   ░██ ░███████░██    ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 search
🟩 full-text-search
🟩 flexsearch

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-flex

The FlexSearch driver of `@leyyo/search`, on `flexsearch` 0.8, in the process. Applications
import FlexSearch from here (`FlexSearch`) and never install it themselves.

```ts
import { FlexSearchEngine } from '@leyyo/search-flex';

FlexSearchEngine.create('docs').flexsearch({}).attach();
// or with FlexSearch's own options: tokenize, encoder, resolution, context, preset, rtl, score
FlexSearchEngine.create('docs').flexsearch({ encoder: 'LatinBalance' }).attach();
```

Every index keeps its documents in a `Map` in the process, next to a FlexSearch `Index` over the
texts of their `text` fields (array items included), one entry per document. The documents are
gone when the engine closes; it suits tests, small sets and data rebuilt at start.

## Matching

- A query finds the documents that have every word of it, in any `text` field. With the default
  `tokenize: 'forward'`, each word also matches as the start of a longer one (`lighth` finds
  _lighthouse_), not only the last.
- No typo tolerance; FlexSearch's encoder folds case and accents. `tokenize: 'strict'` matches
  whole words only, `'full'` any part of a word.
- Without a sort, the order is FlexSearch's relevance; ties by `id`.
- The conditions, the sort and the page run in the process over the matches (`searchMatcher`), so
  every operator and sort of `@leyyo/search` works, and `total` is exact.
- A new `text` field (`ensureIndex` with more fields) builds the FlexSearch index again from the
  documents.
