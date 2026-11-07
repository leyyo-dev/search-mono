🟩 leyyo
🟩 search
🟩 full-text-search
🟩 minisearch

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-minisearch

The MiniSearch driver of `@leyyo/search`, on `minisearch` 7, in the process. Applications import
MiniSearch from here (`MiniSearch`) and never install it themselves.

```ts
import { MiniSearchEngine } from '@leyyo/search-minisearch';

MiniSearchEngine.create('docs').minisearch({}).attach();
// or with MiniSearch's own options: tokenize, processTerm, searchOptions, autoVacuum, ...
MiniSearchEngine.create('docs')
  .minisearch({ searchOptions: { fuzzy: 0.2, boost: { title: 2 } } })
  .attach();
```

Every index keeps its documents in a `Map` in the process, next to a MiniSearch instance whose
`fields` are the `text` fields (array items joined), its `idField` the Leyyo `id`. MiniSearch
stores no fields of its own. The documents are gone when the engine closes; it suits tests, small
sets and data rebuilt at start.

## Matching

- A query finds the documents that have every word of it, in any `text` field
  (`combineWith: 'AND'`, always, whatever `searchOptions` say).
- Only the last word also matches as the start of a longer one (`desert carav` finds _desert
  caravan_, `lighth keeper` does not find _lighthouse keeper_).
- No fuzzy matching by default; `searchOptions.fuzzy` and `searchOptions.prefix` of the setup
  replace the driver's defaults. MiniSearch's tokenizer splits on spaces and punctuation and
  lowercases; no stemming or stop words unless `processTerm` adds them.
- Without a sort, the highest MiniSearch (BM25+) scores first; ties by `id`.
- The conditions, the sort and the page run in the process over the matches (`searchMatcher`), so
  every operator and sort of `@leyyo/search` works, and `total` is exact.
- An upsert of a known id `discard`s its old entry and adds the new one; MiniSearch vacuums the
  discarded entries in the background (`autoVacuum`).
- A changed set of `text` fields (`ensureIndex` with more fields) builds the MiniSearch instance
  again from the documents.
- `fields`, `idField`, `storeFields` and `extractField` belong to the driver.
