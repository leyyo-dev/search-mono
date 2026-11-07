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

          ░██                     ░██   ░██
          ░██                     ░██
 ░███████ ░██ ░██████  ░███████░████████░██ ░███████
░██    ░██░██      ░██░██         ░██   ░██░██    ░██
░█████████░██ ░███████ ░███████   ░██   ░██░██
░██       ░██░██   ░██       ░██  ░██   ░██░██    ░██
 ░███████ ░██ ░█████░██░███████    ░████░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 search
🟩 full-text-search
🟩 elasticsearch

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-elastic

The Elasticsearch driver of `@leyyo/search`, on `@elastic/elasticsearch` 9. Applications import
the client from here (`elasticsearch`) and never install it themselves.

```ts
import { ElasticSearchEngine } from '@leyyo/search-elastic';

ElasticSearchEngine.create('catalog')
  .elasticsearch({ node: 'http://localhost:9200', auth: { apiKey } })
  .attach();
```

An index is an Elasticsearch index with `dynamic: false`: the declared fields are mapped, other
fields are only kept in `_source` and given back as they were.

| Field     | Mapping                               |
| --------- | ------------------------------------- |
| `id`      | `keyword` (also the `_id`), for sorts |
| `text`    | `text` (standard analyzer)            |
| `keyword` | `keyword`                             |
| `number`  | `double`                              |
| `boolean` | `boolean`                             |
| `date`    | `date`, `format: 'epoch_millis'`      |

A new field of the spec is added to an existing index; a field of another type fails with
`SearchQueryError`. Writes are bulk calls with `refresh: 'wait_for'`, so they show in searches
when they return (after up to the index's refresh interval, 1 s by default); a write to an index
that does not exist fails instead of making one. A query matches the documents that have every
word of it in some `text` field, the last word also as a prefix; without a sort the best matches
come first, then by `id`.
