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
import { TypesenseSearchEngine } from '@leyyo/search-typesense';

TypesenseSearchEngine.create('docs')
  .typesense({ nodes: [{ url: 'http://localhost:8108' }], apiKey })
  .attach();
```

An index is a Typesense collection. Every declared field is in its schema as optional: `text` and
`keyword` as `string`, `number` as `float`, `boolean` as `bool`, `date` as `int64` (epoch
milliseconds), arrays as their `[]` types; `keyword` fields that are not arrays are sortable.
Typesense cannot sort by its own `id`, so a copy of it is kept in `_id`, used for sorts and
filters on `id` and left out of the documents given back. Undeclared fields are stored without
being indexed. A new field of the spec is added to an existing collection; a field of another type
is dropped and added again. A query matches the documents with every word of it in the `text`
fields, the last word also as a prefix; Typesense's typo tolerance stays on. A sort takes at most
three keys, `id` among them, and documents without the field come last.
