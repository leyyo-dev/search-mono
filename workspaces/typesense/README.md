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

   ░██
   ░██
░████████░██    ░██░████████  ░███████  ░███████  ░███████ ░████████  ░███████  ░███████
   ░██   ░██    ░██░██    ░██░██    ░██░██       ░██    ░██░██    ░██░██       ░██    ░██
   ░██   ░██    ░██░██    ░██░█████████ ░███████ ░█████████░██    ░██ ░███████ ░█████████
   ░██   ░██   ░███░███   ░██░██              ░██░██       ░██    ░██       ░██░██
    ░████ ░█████░██░██░█████  ░███████  ░███████  ░███████ ░██    ░██ ░███████  ░███████
                ░██░██
          ░███████ ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 search
🟩 full-text-search
🟩 typesense

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-typesense

The Typesense driver of `@leyyo/search`, on `typesense`. Applications import the client from here
(`typesense`) and never install it themselves.

```ts
import { SEARCH_TYPESENSE_CONFIG, SearchTypesense } from '@leyyo/search-typesense';

SearchTypesense.create().configure(SEARCH_TYPESENSE_CONFIG).attach(); // reads SEARCH_TYPESENSE_*
SearchTypesense.create('docs')
  .configure({ nodes: ['http://localhost:8108'], apiKey, timeoutMs: 5_000 })
  .native({ connectionTimeoutSeconds: 10, logLevel: 'warn' })
  .attach();
```

| Key                           | Field       | Notes                                             |
| ----------------------------- | ----------- | ------------------------------------------------- |
| `SEARCH_TYPESENSE_NODES`      | `nodes`     | required; the addresses of the nodes, `;` between |
| `SEARCH_TYPESENSE_API_KEY`    | `apiKey`    | required, secret                                  |
| `SEARCH_TYPESENSE_TIMEOUT_MS` | `timeoutMs` | how long a call may take                          |

An engine named other than `main` reads `SEARCH_TYPESENSE_<NAME>_*`. The client reads no
environment variable, so there are no aliases. `.native(...)` takes the rest of the client's
options (the nearest node, its timeouts and retries, headers, HTTP agents, the log level); the
nodes and the API key of the options win.

An index is a Typesense collection. Every declared field is in its schema as optional: `text` and
`keyword` as `string`, `number` as `float`, `boolean` as `bool`, `date` as `int64` (epoch
milliseconds), arrays as their `[]` types; `keyword` fields that are not arrays are sortable.
Typesense cannot sort by its own `id`, so a copy of it is kept in `_id`, used for sorts and
filters on `id` and left out of the documents given back. Undeclared fields are stored without
being indexed. A new field of the spec is added to an existing collection; a field of another type
is dropped and added again. A query matches the documents with every word of it in the `text`
fields, the last word also as a prefix; Typesense's typo tolerance stays on. A sort takes at most
three keys, `id` among them, and documents without the field come last.

<!-- lists:start -->

## Environment variables

| Key                           | Type                 | Default    | Secret | Aliases |
| ----------------------------- | -------------------- | ---------- | ------ | ------- |
| `SEARCH_TYPESENSE_NODES`      | List<text>           | (required) |        |         |
| `SEARCH_TYPESENSE_API_KEY`    | text                 | (required) | secret |         |
| `SEARCH_TYPESENSE_TIMEOUT_MS` | integer \| undefined | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The package defines no developer error codes.

## Literals

The package defines no literals.

<!-- lists:end -->
