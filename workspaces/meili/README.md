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
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental — 0.x, no stability promise yet.

# @leyyo/search-meili

The Meilisearch driver of `@leyyo/search`, on `meilisearch`. Applications import the client from the
`/sdk` entry (`import { meilisearch } from '@leyyo/search-meili/sdk'`) and never install it
themselves; the main entry exports no library, so importing the driver loads none.

```ts
import { SEARCH_MEILI_CONFIG, SearchMeili } from '@leyyo/search-meili';

SearchMeili.configure(SEARCH_MEILI_CONFIG); // reads SEARCH_MEILI_*
SearchMeili.create('docs')
  .configure({ url: 'http://localhost:7700', apiKey, timeoutMs: 5_000 })
  .native({ timeout: 10_000 })
  .attach();
```

| Key                       | Field       | Notes                                              |
| ------------------------- | ----------- | -------------------------------------------------- |
| `SEARCH_MEILI_URL`        | `url`       | required; the address of the server                |
| `SEARCH_MEILI_API_KEY`    | `apiKey`    | secret; missing for a server without a key         |
| `SEARCH_MEILI_TIMEOUT_MS` | `timeoutMs` | how long a call may take                           |
| `SEARCH_MEILI_EAGER`      | `eager`     | opens at bootstrap; on its first call when missing |

An engine named other than `main` reads `SEARCH_MEILI_<NAME>_*`. The client reads no environment
variable, so there are no aliases. `.native(...)` takes the rest of the client's options (its
request timeout, `requestInit` with headers, a custom HTTP client, the wait of tasks); the url and
the API key of the options win.

An index is a Meilisearch index with the primary key `id`. The `text` fields are its searchable
attributes; the other fields and `id` are filterable, and the `keyword`, `number` and `date`
fields that are not arrays sortable. Its ranking rules put `sort` first, so a sort given with a
query wins over relevance; without one, Meilisearch's ranking orders the matches. A query matches
the documents with every word of it (`matchingStrategy: 'all'`), the last word also as a prefix;
Meilisearch's typo tolerance stays on unless the spec says `typos: false`. Every write waits for its task, a failed task fails the
call, and a write to a missing index fails instead of making it. A search asks for one page from
the start, so its total is exact up to the index's `maxTotalHits` (1000 by default).

An engine opens on its first call (a search, a write, `ensureIndex`, a ping), and the driver loads
its library then; `eager` (`SEARCH_MEILI_EAGER`, or `SEARCH_EAGER` for every engine, which wins)
opens it at bootstrap. Its config is read and checked at bootstrap either way, and `.native` exists
once it is open (after a call or `await engine.connect()`).

The main entry exports no library: a project that has `import { meilisearch } from
'@leyyo/search-meili'` changes it to `import { meilisearch } from '@leyyo/search-meili/sdk'`.

<!-- lists:start -->

## Environment variables

| Key                       | Type                 | Default    | Secret | Aliases |
| ------------------------- | -------------------- | ---------- | ------ | ------- |
| `SEARCH_MEILI_URL`        | text                 | (required) |        |         |
| `SEARCH_MEILI_API_KEY`    | text \| undefined    | (optional) | secret |         |
| `SEARCH_MEILI_TIMEOUT_MS` | integer \| undefined | (optional) |        |         |
| `SEARCH_MEILI_EAGER`      | boolean \| undefined | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The package defines no developer error codes.

## Literals

The package defines no literals.

<!-- lists:end -->
