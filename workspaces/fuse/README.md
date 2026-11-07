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

    ░████
   ░██
░████████░██    ░██ ░███████  ░███████
   ░██   ░██    ░██░██       ░██    ░██
   ░██   ░██    ░██ ░███████ ░█████████
   ░██   ░██   ░███       ░██░██
   ░██    ░█████░██ ░███████  ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 search
🟩 full-text-search
🟩 fuse
🟩 fuzzy-search

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-fuse

The Fuse.js driver of `@leyyo/search`, on `fuse.js` 7, in the process. Applications import Fuse
from here (`Fuse`) and never install it themselves.

```ts
import { FuseSearchEngine } from '@leyyo/search-fuse';

FuseSearchEngine.create('docs').fuse({}).attach();
// or with Fuse's own options over the defaults of the driver
FuseSearchEngine.create('docs').fuse({ threshold: 0.3, ignoreDiacritics: true }).attach();
```

Every index keeps its documents in a `Map` in the process, next to a Fuse instance whose keys are
the `text` fields (array items included). The documents are gone when the engine closes; it
suits tests, small sets and data rebuilt at start.

## Matching

Fuse.js is fuzzy. The driver runs it in token search (`useTokenSearch: true`, `tokenMatch: 'all'`,
`ignoreLocation: true`, `threshold: 0.2`):

- A query finds the documents that have every word of it, in any `text` field.
- Each word of the query is compared with each word of the document, wherever it stands: a word
  that starts with it or contains it matches (`lighth`, `carav`), and so does one about a letter
  off in five (`mountan` finds _mountain_). A transposition counts as two letters.
- So a query finds more than an exact engine would: short words with a typo, and words inside
  longer ones (`car` finds _caravan_, and _scar_). `threshold: 0` keeps only exact words and their
  parts; a higher threshold is looser.
- Without a sort, the best Fuse scores come first; ties by `id`.
- The conditions, the sort and the page run in the process over the matches (`searchMatcher`), so
  every operator and sort of `@leyyo/search` works, and `total` is exact.
- Fuse reads every document on each search: fine for thousands, slow for millions.
- `keys`, `includeScore` and `getFn` belong to the driver; every other option of Fuse passes
  through, also `useExtendedSearch` (which changes the meaning of the query text).
