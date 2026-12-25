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
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/search-elastic

The Elasticsearch driver of `@leyyo/search`, on `@elastic/elasticsearch` 9. Applications import the
client from the `/sdk` entry (`import { elasticsearch } from '@leyyo/search-elastic/sdk'`) and never
install it themselves; the main entry exports no library, so importing the driver loads none (search-t366).

```ts
import { SEARCH_ELASTIC_CONFIG, SearchElastic } from '@leyyo/search-elastic';

SearchElastic.configure(SEARCH_ELASTIC_CONFIG); // reads SEARCH_ELASTIC_*
SearchElastic.create('catalog')
  .configure({ nodes: ['https://localhost:9200'], apiKey, timeoutMs: 5_000 })
  .native({ tls: { ca }, requestTimeout: 10_000 })
  .attach();
```

| Key                              | Field             | Notes                                                    |
| -------------------------------- | ----------------- | -------------------------------------------------------- |
| `SEARCH_ELASTIC_NODES`           | `nodes`           | required; the addresses of the nodes, `;` between        |
| `SEARCH_ELASTIC_API_KEY`         | `apiKey`          | secret; wins over the user                               |
| `SEARCH_ELASTIC_USERNAME`        | `username`        | the user of Basic auth; missing without security         |
| `SEARCH_ELASTIC_PASSWORD`        | `password`        | secret; the password of the user                         |
| `SEARCH_ELASTIC_TIMEOUT_MS`      | `timeoutMs`       | how long a call may take                                 |
| `SEARCH_ELASTIC_EAGER`           | `eager`           | opens at bootstrap; on its first call when missing       |
| `SEARCH_ELASTIC_INSECURE_REASON` | `insecure.reason` | the exception from the transport policy, with its reason |

**Behaviour change (2026-12-02, common-1660):** the connection goes through the transport policy of
`@leyyo/core` (`transportPolicy`) in every environment. Before, an `http://` node off loopback was
taken as it was, with its credentials in plain text.

- An `http://` node off loopback, or `.native({ tls: { rejectUnauthorized: false } })` without
  `caFingerprint`, is refused at attach (or when the config is read, at start) with
  `leyyo.core.transport.refused` (search-t386). On loopback (`localhost`, `127.0.0.1`, `::1`)
  nothing changes.
- Fix: use `https://` nodes; a server signed by a private CA is verified against it,
  `.native({ tls: { ca } })` or `caFingerprint`, never `rejectUnauthorized: false` (search-t386). Only when
  something else protects the path (a service mesh doing mTLS, a legacy server on a closed network),
  give the engine an exception with its reason,
  `.configure({ ..., insecure: { reason: 'mTLS by the mesh' } })` or
  `SEARCH_ELASTIC_INSECURE_REASON` (search-t387), or trust the whole network once with
  `TRANSPORT_TRUSTED_HOSTS`. The reason is required in `staging` and `production`; every exception
  is warned about once and listed in the health output (`transport-exceptions`).

An engine named other than `main` reads `SEARCH_ELASTIC_<NAME>_*`. The client reads no
environment variable for its connection, so there are no aliases. `.native(...)` takes the rest of
the client's options (TLS, its request timeout and retries, headers, sniffing, the connection
pool); the nodes and the credentials of the options win (`node`, `nodes`, `auth` and `cloud` of
`.native(...)` are dropped with a warning). Elastic Cloud is reached by its endpoint URL.

An index is an Elasticsearch index with `dynamic: false`: the declared fields are mapped, other
fields are only kept in `_source` and given back as they were.

| Field     | Mapping                                |
| --------- | -------------------------------------- |
| `id`      | `keyword` (also the `_id`), for sorts  |
| `text`    | `text` (standard or language analyzer) |
| `keyword` | `keyword`                              |
| `number`  | `double`                               |
| `boolean` | `boolean`                              |
| `date`    | `date`, `format: 'epoch_millis'`       |

A new field of the spec is added to an existing index; a field of another type fails with
`SearchQueryError`. Writes are bulk calls with `refresh: 'wait_for'`, so they show in searches
when they return (after up to the index's refresh interval, 1 s by default); a write to an index
that does not exist fails instead of making one. A query matches the documents that have every
word of it in some `text` field, the last word also as a prefix; without a sort the best matches
come first, then by `id`.

Index settings: all nine languages, per field, as the built-in analyzers (`english`, `turkish`,
`german`, `french`, `spanish`, `italian`, `portuguese`, `dutch`, `russian`); weights as field
boosts in the query (`title^3`); synonyms expanded in the query (a one-word chunk of a group finds
any word of it; a prefix is not expanded), so a change takes effect without touching the index;
typos `true` as `fuzziness: 'AUTO'` (`best_fields`, so the words of one chunk must then be in one
field), `false` and none as exact words. The analyzer of a mapped text field never changes: a
later language of an existing field is ignored with a warning (drop the index and make it again to
change it; search-t191, search-t453).

An engine opens on its first call (a search, a write, `ensureIndex`, a ping), and the driver loads
its library then; `eager` (`SEARCH_ELASTIC_EAGER`, or `SEARCH_EAGER` for every engine, which wins)
opens it at bootstrap. Its config is read and checked at bootstrap either way, and `.native` exists
once it is open (after a call or `await engine.connect()`).

The main entry exports no library: a project that has `import { elasticsearch } from
'@leyyo/search-elastic'` changes it to `import { elasticsearch } from '@leyyo/search-elastic/sdk'`.

## Records

`getRecord` and `setRecordIf` (`hasRecords` is true) keep small keyed texts for leases and locks
across processes in the index `leyyo_search_records`, made at the first use (one shard, `dynamic: false`,
`value` a `keyword` that is stored but not indexed): one document `{ value }` per key, the key
being its `_id`. A read is a realtime GET by id, so it sees the latest write without a refresh. A
write is conditional on the version Elasticsearch keeps per document: a new record is created with
`op_type: create`, a change or a removal names the `_seq_no` and `_primary_term` it read; a 409
(another process wrote first) answers `false`, so of two processes that read the same value only
one writes.

<!-- lists:start -->

## Environment variables

| Key                              | Type                 | Default    | Secret | Aliases |
| -------------------------------- | -------------------- | ---------- | ------ | ------- |
| `SEARCH_ELASTIC_NODES`           | List<text>           | (required) |        |         |
| `SEARCH_ELASTIC_API_KEY`         | text \| undefined    | (optional) | secret |         |
| `SEARCH_ELASTIC_USERNAME`        | text \| undefined    | (optional) |        |         |
| `SEARCH_ELASTIC_PASSWORD`        | text \| undefined    | (optional) | secret |         |
| `SEARCH_ELASTIC_TIMEOUT_MS`      | integer \| undefined | (optional) |        |         |
| `SEARCH_ELASTIC_EAGER`           | boolean \| undefined | (optional) |        |         |
| `SEARCH_ELASTIC_INSECURE_REASON` | text \| undefined    | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The package defines no developer error codes.

## Literals

The package defines no literals.

<!-- lists:end -->
