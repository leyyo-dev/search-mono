🟩 leyyo
🟩 search
🟩 full-text-search
🟩 postgres
🟩 postgresql

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/search-postgres

The PostgreSQL driver of `@leyyo/search`, with PostgreSQL's full-text search, over a database of
`@leyyo/sql-postgres`. It installs no library: the statements run on the pg pool of that
database.

```ts
import { PostgresDatabase } from '@leyyo/sql-postgres';
import { PostgresSearchEngine } from '@leyyo/search-postgres';

PostgresDatabase.create('main').sql({ host, database, user, password }).attach();
PostgresSearchEngine.create('catalog').database('main').postgres({ schema: 'search' }).attach();
```

`.database(...)` takes the database by its name (`default` when left out), a DI token or the
database itself; it is resolved and opened when the engine connects, and a missing one stops the
start with a `DeveloperError`. `.postgres({ schema })` names the schema of the index tables
(`public` by default); the schema must exist. The pool belongs to the SQL database: closing the
search engine leaves it open.

## Indexes

An index is a table of the same name in the schema (index names fit PostgreSQL's 63 characters as
they are, so no prefix is added):

| Column | Type                                     | Holds                                     |
| ------ | ---------------------------------------- | ----------------------------------------- |
| `id`   | `text COLLATE "C"`, primary key          | the id                                    |
| `doc`  | `jsonb`                                  | every other field, dates as epoch ms      |
| `tsv`  | `tsvector`, generated from `doc`, stored | the words of the `text` fields (`simple`) |

with a GIN index on `tsv` and a GIN index (`jsonb_path_ops`) on `doc`. The comment of the table
(`{"leyyo":"search","texts":[...]}`) keeps the text fields; `ensureIndex` on a table without it is
`SearchQueryError`. When the text fields change, `ensureIndex` rebuilds `tsv` and its index in one
transaction; other new fields need nothing, `doc` takes any field. Making an index runs in one
transaction too; one made by another process meanwhile is brought to the spec instead.

## Matching

`tsv` is `jsonb_to_tsvector('simple', ...)` over every text field, so arrays of texts are searched
too. The query is split into words like the memory engine (runs of letters and digits, lowercase)
and becomes `to_tsquery('simple', 'word1 & word2 & last:*')`, passed as a parameter: every word
must be a lexeme of the document, the last one only its start. A query without a word (`'!!!'`)
matches every document. Without a sort, the matches are ranked by `ts_rank` and then by `id`.

The `simple` configuration lowercases and has no stemming, stop words or typo tolerance. Its parser
differs from the word split of the query in a few cases: it keeps numbers such as `3.14`, e-mail
addresses, URLs and host names as one lexeme (the query `3` does not find `3.14`), while hyphenated
words are kept whole and as their parts, so both `e-mail` and `mail` match.

## Conditions and sorts

- `eq`, `in`, `includes`, `intersects` are containments (`doc @> {"field": value}`, `@> ANY(...)`),
  which use the GIN index of `doc`; `not-eq`, `not-in`, `not-intersects` are their negation, so a
  document without the field meets them.
- `gt`, `gte`, `lt`, `lte`, `between` compare the field as `numeric` (numbers and dates).
- Conditions on `id` run on the column.
- Sorts: keywords as text in byte order (`COLLATE "C"`), numbers and dates as `numeric`, `id` on
  the column; a document without the field comes last in both directions. Sorts and ranges scan
  the matches; there are no expression indexes per field.
- Every value goes to PostgreSQL as a parameter. Field names are checked by the base (a letter
  followed by letters, digits or `_`) before they are written into the statement.

## Totals and errors

The total is `count(*) over ()` of the page; a page after the last match counts with a second
statement. Errors are mapped through `@leyyo/sql-postgres`: an unreachable server or a deadlock is
`SearchUnavailableError`, refused credentials `SearchAuthenticationError`, a missing table or a bad
statement `SearchQueryError`, and the SQLSTATE classes `53` (insufficient resources) and `54`
(program limits, e.g. a text too long for a `tsvector`) `SearchQuotaError`.
