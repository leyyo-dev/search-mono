🟩 leyyo
🟩 search
🟩 full-text-search
🟩 orama

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-orama

The Orama driver of `@leyyo/search`, on `@orama/orama` 3, in the process. Applications import
Orama from here (`orama`) and never install it themselves.

```ts
import { OramaSearchEngine } from '@leyyo/search-orama';

OramaSearchEngine.create('docs').orama({}).attach();
// or with Orama's own options: language, components (tokenizer, stemming, stop words), plugins,
// tolerance, boost, relevance
OramaSearchEngine.create('docs')
  .orama({ components: { tokenizer: { stemming: true, stopWords: ['the', 'a'] } }, tolerance: 1 })
  .attach();
```

Every index keeps its documents in a `Map` in the process, next to an Orama database whose
schema is the `text` fields (`string`, or `string[]` for arrays), its ids the Leyyo ids. Only the
id and the texts go into Orama. The documents are gone when the engine closes; it suits tests,
small sets and data rebuilt at start.

## Matching

- A query finds the documents that have every word of it, in any `text` field (one field may hold
  one word, another the next). The driver searches Orama once per word and keeps the documents
  every search found: Orama's own `threshold: 0` counts matched words per field, so it misses
  words spread over several fields.
- Each word also matches as the start of a longer one (`lighth` finds _lighthouse_), not only the
  last: Orama matches prefixes for every word.
- No typo tolerance by default; `tolerance: 1` allows one edit per word. The default tokenizer
  (English) folds case and accents, without stemming or stop words; a word the tokenizer drops (a
  stop word) drops out of the query, and a query of stop words only finds every document.
- Without a sort, the highest Orama (BM25) scores first, summed over the words; ties by `id`.
- The conditions, the sort and the page run in the process over the matches (`searchMatcher`), not
  in Orama's `where` and `sortBy`, so every operator and sort of `@leyyo/search` works the same as
  in the other in-process drivers, and `total` is exact.
- A changed set of `text` fields (`ensureIndex` with more fields) builds the Orama database again
  from the documents.
- `schema`, `id` and `sort` of `create` belong to the driver.
