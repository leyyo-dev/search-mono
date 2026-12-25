import { DeveloperError, type HookSet } from '@leyyo/core';
import {
  SEARCH_FACET_VALUES,
  SearchAuthenticationError,
  SearchBase,
  type SearchClause,
  type SearchDocument,
  SearchEngineError,
  type SearchErrorClass,
  type SearchFacets,
  type SearchHook,
  type SearchIndexShape,
  type SearchLanguage,
  searchMatcher,
  type SearchOrder,
  type SearchPage,
  type SearchQuery,
  SearchQueryError,
  SearchQuotaError,
  type SearchSettings,
  SearchSetup,
  SearchTimeoutError,
  SearchUnavailableError,
  type SearchValue,
} from '@leyyo/search';
import {
  SqlAuthenticationError,
  SqlDeadlockError,
  SqlDuplicateError,
  SqlIntegrityError,
  SqlQueryError,
  SqlUnavailableError,
  sqls,
} from '@leyyo/sql';
import { SqlPostgres, type SqlPostgresOptions, type SqlPostgresSetup } from '@leyyo/sql-postgres';
import { SearchPostgresConfig, type SearchPostgresOptions } from './config/postgres.config.ts';

/** The pg pool of a PostgreSQL database. */
type PgPool = SqlPostgres['native'];

/**
 * The library's own options of `.native(...)`: pg's pool config (TLS details, `application_name`),
 * as `@leyyo/sql-postgres` takes them.
 */
export type SearchPostgresNative = Parameters<SqlPostgresSetup['native']>[0];

/**
 * The setup of `SearchPostgres`: `.configure(...)`, `.native(...)` with pg's pool config for a
 * connection of its own, `.attach()`.
 */
export class SearchPostgresSetup extends SearchSetup<
  SearchPostgres,
  SearchPostgresOptions,
  SearchPostgresOptions,
  SearchPostgresNative
> {}

/** The error classes of `@leyyo/sql`, as the classes of this package. */
const SQL_CLASSES: readonly (readonly [unknown, SearchErrorClass])[] = [
  [SqlUnavailableError, SearchUnavailableError],
  [SqlAuthenticationError, SearchAuthenticationError],
  [SqlDeadlockError, SearchTimeoutError],
  [SqlQueryError, SearchQueryError],
  // The package has no conflict class: a duplicate key and a failed integrity rule are both
  // faults of the statement.
  [SqlDuplicateError, SearchQueryError],
  [SqlIntegrityError, SearchQueryError],
];

/**
 * SQLSTATE classes of a limit: insufficient resources (`53`: disk full, out of memory, too many
 * connections) and program limits (`54`: e.g. a text too long for a `tsvector`).
 */
const QUOTA_CLASSES = new Set(['53', '54']);

/**
 * SQLSTATEs of a statement that ran out of time: canceled by `statement_timeout` (57014), a lock
 * not available in time (55P03).
 */
const TIMEOUT_STATES = new Set(['57014', '55P03']);

/** SQLSTATE of a relation that already exists. */
const DUPLICATE_TABLE = '42P07';

/**
 * The SQLSTATE of a unique violation: two `CREATE TABLE IF NOT EXISTS` at once may both pass the
 * check, and the slower one fails on the catalog's unique type name.
 */
const UNIQUE_VIOLATION = '23505';

/** The longest name of a table: PostgreSQL cuts longer ones (`NAMEDATALEN` - 1). */
const MAX_NAME_LENGTH = 63;

/**
 * The table of the records (`getRecord`, `setRecordIf`), in the schema of the index tables, after
 * the prefix of the engine.
 */
const RECORDS = 'leyyo_search_records';

const RANGES = { gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;

/** The text search configuration of each language. */
const CONFIGS: Readonly<Record<SearchLanguage, string>> = {
  en: 'english',
  tr: 'turkish',
  de: 'german',
  fr: 'french',
  es: 'spanish',
  it: 'italian',
  pt: 'portuguese',
  nl: 'dutch',
  ru: 'russian',
};

/** The configuration of a text field without a language: lowercased words, nothing else. */
const SIMPLE = 'simple';

/** The weight classes of a `tsvector`, in the order of the weights array of `ts_rank`. */
const CLASSES = ['D', 'C', 'B', 'A'] as const;

/** A weight class of a `tsvector`. */
type WeightClass = (typeof CLASSES)[number];

/** How a `text` field goes into the `tsv` column. */
interface TextColumn {
  /** The name of the field. */
  readonly name: string;
  /** Its text search configuration. */
  readonly config: string;
  /** Its weight, 1 to 10. */
  readonly weight: number;
  /** Its weight class. */
  readonly weightClass: WeightClass;
}

/** What the comment of an index table holds. */
interface TableComment {
  readonly leyyo: 'search';
  /**
   * The `text` fields the `tsv` column is made of, sorted: the name, with `:config` when not
   * `simple` and `@class` when not `D`.
   */
  readonly texts: readonly string[];
}

/** A row of an index table. */
interface Row {
  readonly id: string;
  readonly doc: Readonly<Record<string, SearchValue>>;
  readonly total?: string | number;
}

/**
 * Full-text search in PostgreSQL tables, over a connection of `@leyyo/sql-postgres`:
 * `SearchPostgres.create().configure(SEARCH_POSTGRES_CONFIG).attach()` reads `SEARCH_POSTGRES_*`,
 * `.configure({ host, database, user, password, schema })` takes the options. At bootstrap it
 * shares an attached `SqlPostgres` with the same connection parameters and `.native(...)`, or
 * opens one of its own, which it closes with itself. An index is a table named after it behind the
 * prefix of the engine (`search_` by default: `search_products`) (`id text`, `doc jsonb`, `tsv tsvector` generated from the `text` fields, each with the
 * configuration of its language, `simple` without one, and the class of its weight) with GIN
 * indexes on `tsv` and `doc`; its comment marks it as an index and keeps the text fields, and a
 * table without that comment is never taken for an index, nor dropped. A query matches every word (or
 * one of its synonyms) as a lexeme, the last also as a prefix, ranked by `ts_rank`; conditions and
 * sorts run on the JSON of the document.
 */
export class SearchPostgres extends SearchBase<PgPool, SearchPostgresOptions> {
  override readonly hasFacets: boolean = true;
  override readonly hasFieldWeights: boolean = true;
  override readonly hasSynonyms: boolean = true;
  private readonly _library: SearchPostgresNative | undefined;
  /**
   * The connection of `@leyyo/sql-postgres` behind each client it opened, its own or a shared one. A client that opened after
   * the timeout of connect stays here until `shut` closes it, so it never takes the live one's place.
   */
  private readonly _opened = new Map<
    PgPool,
    { readonly database: SqlPostgres; readonly isOwned: boolean }
  >();

  /** The setup of a PostgreSQL search engine. */
  static create(name?: string): SearchPostgresSetup {
    return new SearchPostgresSetup(
      name,
      (settings, n, library, hooks) => new SearchPostgres(n, settings, library, hooks),
      SearchPostgresConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchPostgresOptions, SearchPostgresOptions>,
    library: SearchPostgresNative | undefined,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('postgres', name, settings, library, hooks);
    this._library = library;
  }

  /** Every language of `SearchLanguage`: PostgreSQL ships a configuration for each. */
  override get languages(): readonly SearchLanguage[] {
    return Object.keys(CONFIGS) as SearchLanguage[];
  }

  /** The connection of `@leyyo/sql-postgres` it works on, its own or a shared one, once it is open. */
  get database(): SqlPostgres | undefined {
    return this.isConnected ? this._opened.get(this.native)?.database : undefined;
  }

  /**
   * Shares an attached PostgreSQL connection with the same parameters, or opens one of its own.
   * @throws {DeveloperError} `leyyo.search.ambiguous-share` when several attached connections
   * match.
   */
  protected async open(): Promise<PgPool> {
    const setup = SqlPostgres.create(this.name).configure(this._serverOf());
    const own = (this._library === undefined ? setup : setup.native(this._library)).$leyyo.build();
    const attached = sqls.list().filter((d): d is SqlPostgres => d instanceof SqlPostgres);
    const shared = this.shareOf(own, attached, 'sql');
    const database = shared ?? own;
    try {
      // A shared connection may not be open yet when this engine starts first; opening it again
      // is nothing, and its own host closes it.
      await database.connect();
    } catch (e) {
      throw this._fromSql(e, 'connect');
    }
    this._opened.set(database.native, { database, isOwned: shared === undefined });
    return database.native;
  }

  protected async shut(native: PgPool): Promise<void> {
    // A late client of a shared connection is the live one's client too: it stays open.
    if (this.isConnected && this.native === native) {
      return;
    }
    const opened = this._opened.get(native);
    this._opened.delete(native);
    if (opened?.isOwned === true) {
      await opened.database.close();
    }
  }

  protected async check(native: PgPool): Promise<void> {
    await native.query('SELECT 1');
  }

  /** Only a table with the comment of a search engine is an index; another one is never taken. */
  protected async existsIndex(native: PgPool, index: string): Promise<boolean> {
    const result = await native.query<{ comment: string | null }>(
      'SELECT obj_description(to_regclass($1), $2) AS comment',
      [this._table(index), 'pg_class'],
    );
    return this._parsedOf(result.rows[0]?.comment) !== undefined;
  }

  protected async makeIndex(native: PgPool, index: string, shape: SearchIndexShape): Promise<void> {
    const table = this._table(index);
    const texts = this._textsOf(shape);
    try {
      await this._transaction(native, [
        `CREATE TABLE ${table} (id text COLLATE "C" PRIMARY KEY, doc jsonb NOT NULL, tsv tsvector GENERATED ALWAYS AS (${this._tsvectorOf(texts)}) STORED)`,
        `CREATE INDEX ON ${table} USING gin (tsv)`,
        `CREATE INDEX ON ${table} USING gin (doc jsonb_path_ops)`,
        this._commentOf(table, texts),
      ]);
    } catch (e) {
      // Made by another process meanwhile: bring it to the shape instead.
      if (this._codeOf(e) === DUPLICATE_TABLE) {
        await this.updateIndex(native, index, shape);
        return;
      }
      throw e;
    }
  }

  protected async updateIndex(
    native: PgPool,
    index: string,
    shape: SearchIndexShape,
  ): Promise<void> {
    const table = this._table(index);
    const known = await this._commentFor(native, index, 'ensure-index');
    const texts = this._textsOf(shape);
    if (known.texts.join(',') === this._describedOf(texts).join(',')) {
      return;
    }
    // Dropping the column drops its index too.
    await this._transaction(native, [
      `ALTER TABLE ${table} DROP COLUMN tsv, ADD COLUMN tsv tsvector GENERATED ALWAYS AS (${this._tsvectorOf(texts)}) STORED`,
      `CREATE INDEX ON ${table} USING gin (tsv)`,
      this._commentOf(table, texts),
    ]);
  }

  protected async removeIndex(native: PgPool, index: string): Promise<void> {
    await native.query(`DROP TABLE IF EXISTS ${this._table(index)}`);
  }

  protected async upsertDocuments(
    native: PgPool,
    index: string,
    documents: readonly SearchDocument[],
  ): Promise<void> {
    const ids = documents.map((d) => d.id);
    const docs = documents.map((d) =>
      JSON.stringify(Object.fromEntries(Object.entries(d).filter(([n]) => n !== 'id'))),
    );
    await native.query(
      `INSERT INTO ${this._table(index)} (id, doc) SELECT * FROM unnest($1::text[], $2::jsonb[]) ON CONFLICT (id) DO UPDATE SET doc = excluded.doc`,
      [ids, docs],
    );
  }

  protected async fetchDocuments(
    native: PgPool,
    index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const result = await native.query<Row>(
      `SELECT id, doc FROM ${this._table(index)} WHERE id = ANY($1::text[])`,
      [[...ids]],
    );
    return result.rows.map((r) => this._documentOf(r));
  }

  protected async deleteDocuments(
    native: PgPool,
    index: string,
    ids: readonly string[],
  ): Promise<void> {
    await native.query(`DELETE FROM ${this._table(index)} WHERE id = ANY($1::text[])`, [[...ids]]);
  }

  protected async countDocuments(native: PgPool, index: string): Promise<number> {
    const result = await native.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ${this._table(index)}`,
    );
    return result.rows[0]?.count ?? 0;
  }

  protected async searchDocuments(
    native: PgPool,
    index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    const table = this._table(index);
    const values: unknown[] = [];
    const param = (value: unknown): string => {
      values.push(value);
      return `$${String(values.length)}`;
    };
    const conditions: string[] = [];
    let rank: string | undefined;
    const words = searchMatcher.words(query.query);
    if (words.length > 0) {
      const tsquery = this._tsqueryOf(words, query.shape, param);
      conditions.push(`tsv @@ ${tsquery}`);
      const weights = this._rankWeightsOf(this._textsOf(query.shape));
      rank = `ts_rank(${weights === undefined ? '' : `${weights}, `}tsv, ${tsquery})`;
    }
    conditions.push(
      ...query.where.map((f) =>
        this.foldFilter(f, {
          leaf: (c) => this._conditionOf(c, param),
          and: (parts) => `(${parts.join(' AND ')})`,
          or: (parts) => `(${parts.join(' OR ')})`,
        }),
      ),
    );
    const where = conditions.length === 0 ? '' : ` WHERE ${conditions.join(' AND ')}`;
    const filtered = values.length;
    const orderBy =
      query.orderBy.length === 0
        ? `${rank === undefined ? '' : `${rank} DESC, `}id`
        : query.orderBy.map((o) => this._orderOf(o, query)).join(', ');
    const result = await native.query<Row>(
      `SELECT id, doc, count(*) OVER () AS total FROM ${table}${where} ORDER BY ${orderBy} LIMIT ${param(query.limit)} OFFSET ${param(query.offset)}`,
      values,
    );
    const items = result.rows.map((r) => this._documentOf(r));
    const facets =
      query.facets.length === 0
        ? {}
        : {
            facets: await this._facetsOf(
              native,
              query,
              `${table}${where}`,
              values.slice(0, filtered),
            ),
          };
    const [first] = result.rows;
    if (first !== undefined) {
      return { items, total: Number(first.total), ...facets };
    }
    if (query.offset === 0) {
      return { items, total: 0, ...facets };
    }
    // A page after the last match has no row to carry the total.
    const counted = await native.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ${table}${where}`,
      values.slice(0, filtered),
    );
    return { items, total: counted.rows[0]?.count ?? 0, ...facets };
  }

  /**
   * The counts of the facets over the matches (`source` is the table and its WHERE, whose
   * parameters are `values`): each value of a field, an array's values once per document.
   */
  private async _facetsOf(
    native: PgPool,
    query: SearchQuery,
    source: string,
    values: unknown[],
  ): Promise<SearchFacets> {
    const parts = query.facets.map((f) => {
      const key = this._literal(f);
      const items = `CASE jsonb_typeof(m.doc->${key}) WHEN 'array' THEN m.doc->${key} ELSE jsonb_build_array(m.doc->${key}) END`;
      return (
        `(SELECT ${key} AS facet, v AS value, count(DISTINCT m.id)::int AS n` +
        ` FROM (SELECT id, doc FROM ${source}) AS m` +
        ` CROSS JOIN LATERAL jsonb_array_elements_text(${items}) AS v` +
        ` WHERE m.doc ? ${key} GROUP BY v ORDER BY n DESC, v LIMIT ${String(SEARCH_FACET_VALUES)})`
      );
    });
    const result = await native.query<{ facet: string; value: string; n: number }>(
      parts.join(' UNION ALL '),
      values,
    );
    // Maps, not objects: a value may be named `__proto__`.
    const facets = new Map(query.facets.map((f) => [f, new Map<string, number>()] as const));
    for (const row of result.rows) {
      facets.get(row.facet)?.set(row.value, row.n);
    }
    return Object.fromEntries([...facets].map(([f, b]) => [f, Object.fromEntries(b)]));
  }

  /** Makes the table of the records when it is missing; another process making it too is fine. */
  protected override async prepareRecords(native: PgPool): Promise<void> {
    try {
      await native.query(
        `CREATE TABLE IF NOT EXISTS ${this._table(RECORDS)} (key text PRIMARY KEY, value text NOT NULL)`,
      );
    } catch (e) {
      const code = this._codeOf(e);
      if (code !== DUPLICATE_TABLE && code !== UNIQUE_VIOLATION) {
        throw e;
      }
    }
  }

  /** Reads the record's row by its primary key; a committed write is seen at once. */
  protected override async readRecord(native: PgPool, key: string): Promise<string | undefined> {
    const result = await native.query<{ value: string }>(
      `SELECT value FROM ${this._table(RECORDS)} WHERE key = $1`,
      [key],
    );
    return result.rows[0]?.value;
  }

  /**
   * Writes a record in one statement, by its row count: a create is `INSERT ... ON CONFLICT DO
   * NOTHING`, which the primary key lets only one taker win; a change or a removal is an `UPDATE` /
   * `DELETE` on the key and the value expected. Such a statement locks the row, and one that waited
   * for another's lock checks the value again on the row that one left, so it writes nothing when
   * the value changed meanwhile.
   */
  protected override async writeRecordIf(
    native: PgPool,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    const table = this._table(RECORDS);
    if (expected === undefined) {
      if (next === undefined) {
        return (await this.readRecord(native, key)) === undefined;
      }
      const result = await native.query(
        `INSERT INTO ${table} (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
        [key, next],
      );
      return result.rowCount === 1;
    }
    const result =
      next === undefined
        ? await native.query(`DELETE FROM ${table} WHERE key = $1 AND value = $2`, [key, expected])
        : await native.query(`UPDATE ${table} SET value = $3 WHERE key = $1 AND value = $2`, [
            key,
            expected,
            next,
          ]);
    return result.rowCount === 1;
  }

  /** The class of `@leyyo/sql-postgres`'s mapping, as a class of this package. */
  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    const code = this._codeOf(e);
    if (code !== undefined && QUOTA_CLASSES.has(code.slice(0, 2)) && /^[0-9A-Z]{5}$/.test(code)) {
      return SearchQuotaError;
    }
    if (code !== undefined && TIMEOUT_STATES.has(code)) {
      return SearchTimeoutError;
    }
    const mapped = this.database?.mapError(e);
    return SQL_CLASSES.find(([sql]) => mapped instanceof (sql as typeof SqlQueryError))?.[1];
  }

  /**
   * The `text` fields of a shape, sorted, with their configuration and weight class. The distinct
   * weights of the index, from low to high, take the classes `D`, `C`, `B`, `A`; with more than
   * four of them neighbouring weights share a class. One weight for all keeps every field in `D`.
   */
  private _textsOf(shape: SearchIndexShape): TextColumn[] {
    const fields = Object.entries(shape.fields)
      .filter(([, f]) => f.type === 'text')
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const weights = [...new Set(fields.map(([, f]) => f.weight))].sort((a, b) => a - b);
    const spread = Math.max(weights.length, CLASSES.length);
    return fields.map(([name, f]) => ({
      name,
      config: f.language === undefined ? SIMPLE : CONFIGS[f.language],
      weight: f.weight,
      weightClass:
        CLASSES[Math.floor((weights.indexOf(f.weight) * CLASSES.length) / spread)] ?? 'D',
    }));
  }

  /** The text fields as the comment of an index table keeps them. */
  private _describedOf(texts: readonly TextColumn[]): string[] {
    return texts.map(
      (t) =>
        `${t.name}${t.config === SIMPLE ? '' : `:${t.config}`}${t.weightClass === 'D' ? '' : `@${t.weightClass}`}`,
    );
  }

  /**
   * The weights array of `ts_rank` (`D`, `C`, `B`, `A`): each class weighs the highest weight of
   * its fields, divided by 10. None when every field is in one class: the default ranking.
   */
  private _rankWeightsOf(texts: readonly TextColumn[]): string | undefined {
    if (new Set(texts.map((t) => t.weightClass)).size < 2) {
      return undefined;
    }
    // The shape was checked by the base: weights are whole numbers from 1 to 10.
    const weights = CLASSES.map(() => 0);
    texts.forEach((t) => {
      const at = CLASSES.indexOf(t.weightClass);
      weights[at] = Math.max(weights[at] ?? 0, t.weight / 10);
    });
    return `'{${weights.join(',')}}'::float4[]`;
  }

  /**
   * The tsquery of the words of a query: every word must match (`&&`), in any configuration of the
   * text fields, or as one of its synonyms (`||`); the last word is also matched as a prefix.
   * Words are runs of letters and digits, so they never carry the syntax of a tsquery; they go
   * through `param` all the same.
   */
  private _tsqueryOf(
    words: readonly string[],
    shape: SearchIndexShape,
    param: (value: unknown) => string,
  ): string {
    const configs = [...new Set(this._textsOf(shape).map((t) => t.config))];
    if (configs.length === 0) {
      configs.push(SIMPLE);
    }
    const placeholders = new Map<string, string>();
    const placeholder = (text: string): string => {
      const known = placeholders.get(text);
      if (known !== undefined) {
        return known;
      }
      const made = param(text);
      placeholders.set(text, made);
      return made;
    };
    const parts = words.map((w, i) => {
      const others = shape.synonyms.filter((g) => g.includes(w)).flat();
      const texts = [
        i === words.length - 1 ? `${w}:*` : w,
        ...new Set(others.filter((o) => o !== w)),
      ];
      const terms = configs.flatMap((c) =>
        texts.map((t) => `to_tsquery('${c}', ${placeholder(t)})`),
      );
      return `(${terms.join(' || ')})`;
    });
    return `(${parts.join(' && ')})`;
  }

  /**
   * The expression of the `tsv` column: the strings of every text field (a text or an array of
   * texts) with its configuration, set to its weight class when that is not `D`.
   */
  private _tsvectorOf(texts: readonly TextColumn[]): string {
    if (texts.length === 0) {
      return `''::tsvector`;
    }
    return texts
      .map((t) => {
        const vector = `jsonb_to_tsvector('${t.config}'::regconfig, coalesce(doc->${this._literal(t.name)}, 'null'::jsonb), '["string"]'::jsonb)`;
        return t.weightClass === 'D' ? vector : `setweight(${vector}, '${t.weightClass}')`;
      })
      .join(' || ');
  }

  /** The statement that writes the comment of an index table. */
  private _commentOf(table: string, texts: readonly TextColumn[]): string {
    const comment: TableComment = { leyyo: 'search', texts: this._describedOf(texts) };
    return `COMMENT ON TABLE ${table} IS ${this._literal(JSON.stringify(comment))}`;
  }

  /**
   * The comment of an index table.
   * @throws {SearchQueryError} when the table was not made by a search engine.
   */
  private async _commentFor(native: PgPool, index: string, op: string): Promise<TableComment> {
    const result = await native.query<{ comment: string | null }>(
      'SELECT obj_description(to_regclass($1), $2) AS comment',
      [this._table(index), 'pg_class'],
    );
    const parsed = this._parsedOf(result.rows[0]?.comment);
    if (parsed === undefined) {
      throw new SearchQueryError({
        connection: this.name,
        driver: this.tech,
        op,
        index,
        reason: 'not-a-search-index',
      });
    }
    return parsed;
  }

  /** The comment of an index table, parsed; `undefined` for a table not made by a search engine. */
  private _parsedOf(comment: string | null | undefined): TableComment | undefined {
    try {
      const parsed = JSON.parse(comment ?? '') as Partial<TableComment> | null;
      if (parsed?.leyyo === 'search' && Array.isArray(parsed.texts)) {
        return { leyyo: 'search', texts: parsed.texts };
      }
    } catch {
      // Not a comment of this package.
    }
    return undefined;
  }

  /** Runs statements in one transaction on a client of the pool. */
  private async _transaction(native: PgPool, statements: readonly string[]): Promise<void> {
    const client = await native.connect();
    // A client whose rollback failed is in an unknown state (a transaction still open, a broken
    // connection): it is destroyed, never given out again. The error of the statement stays.
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      for (const statement of statements) {
        await client.query(statement);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch((f: unknown) => {
        broken =
          f instanceof Error
            ? f
            : new SearchEngineError({ connection: this.name, driver: this.tech, op: 'rollback' });
      });
      throw e;
    } finally {
      client.release(broken);
    }
  }

  /** A document of a row: the id and the fields of the JSON. */
  private _documentOf(row: Row): SearchDocument {
    return { ...row.doc, id: row.id };
  }

  /** One clause on the JSON of the document, or on `id`; its values go through `param`. */
  private _conditionOf(clause: SearchClause, param: (value: unknown) => string): string {
    const { name, op, values } = clause;
    const [first, second] = values;
    if (name === 'id') {
      switch (op) {
        case 'eq':
          return `id = ${param(first)}`;
        case 'not-eq':
          return `id <> ${param(first)}`;
        case 'not-in':
          return `NOT (id = ANY(${param([...values])}::text[]))`;
        case 'in':
          return `id = ANY(${param([...values])}::text[])`;
        case 'starts':
        case 'contains':
        case 'matches':
          return `id LIKE ${param(this._likeOf(op, String(first)))} ESCAPE '\\'`;
        // Every document has an id.
        case 'null':
          return 'false';
        case 'not-null':
          return 'true';
        // The base allows only the operators above on `id`.
        case 'gt':
        case 'gte':
        case 'lt':
        case 'lte':
        case 'between':
        case 'includes':
        case 'intersects':
        case 'not-intersects':
          break;
      }
    }
    // Containment (`@>`) uses the GIN index of the document.
    const contains = (value: unknown): string =>
      `doc @> ${param(JSON.stringify({ [name]: value }))}::jsonb`;
    const containsAny = (items: readonly unknown[]): string =>
      `doc @> ANY(${param(items.map((v) => JSON.stringify({ [name]: v })))}::jsonb[])`;
    const number = `(CASE WHEN jsonb_typeof(doc->${this._literal(name)}) = 'number' THEN (doc->${this._literal(name)})::numeric END)`;
    switch (op) {
      case 'eq':
        return contains(first);
      case 'not-eq':
        return `NOT (${contains(first)})`;
      case 'in':
        return containsAny(values);
      case 'not-in':
        return `NOT (${containsAny(values)})`;
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
        return `${number} ${RANGES[op]} ${param(first)}::numeric`;
      case 'between':
        return `${number} BETWEEN ${param(first)}::numeric AND ${param(second)}::numeric`;
      case 'includes':
        return contains([...values]);
      case 'intersects':
        return containsAny(values.map((v) => [v]));
      case 'not-intersects':
        return `NOT (${containsAny(values.map((v) => [v]))})`;
      case 'starts':
      case 'contains':
      case 'matches':
        return `(doc->>${this._literal(name)}) LIKE ${param(this._likeOf(op, String(first)))} ESCAPE '\\'`;
      // A document never keeps a null: the field is missing.
      case 'null':
        return `NOT (doc ? ${param(name)})`;
      case 'not-null':
        return `doc ? ${param(name)}`;
    }
  }

  /** The LIKE pattern of a text operator, its own `%`, `_` and `\\` escaped. */
  private _likeOf(op: 'starts' | 'contains' | 'matches', value: string): string {
    const escaped = value.replace(/[\\%_]/g, '\\$&');
    switch (op) {
      case 'starts':
        return `${escaped}%`;
      case 'contains':
        return `%${escaped}%`;
      case 'matches':
        return escaped.replaceAll('*', '%').replaceAll('?', '_');
    }
  }

  /** One key of the sort; a document without the field comes last in both directions. */
  private _orderOf(order: SearchOrder, query: SearchQuery): string {
    const direction = order.direction === 'asc' ? 'ASC' : 'DESC';
    if (order.name === 'id') {
      return `id ${direction}`;
    }
    const key = this._literal(order.name);
    const expression =
      query.shape.fields[order.name]?.type === 'keyword'
        ? `(doc->>${key}) COLLATE "C"`
        : `(CASE WHEN jsonb_typeof(doc->${key}) = 'number' THEN (doc->${key})::numeric END)`;
    return `${expression} ${direction} NULLS LAST`;
  }

  /**
   * The quoted name of the table of an index (or of the records): the name after the prefix of the
   * engine, `search_` by default, so it never takes the name of a table of the application.
   */
  private _table(index: string): string {
    const name = this.prefixedName(this.resolved().prefix, index, MAX_NAME_LENGTH);
    return `${this._quote(this._schema())}.${this._quote(name)}`;
  }

  /** A name, quoted: `"docs"`. */
  private _quote(name: string): string {
    return `"${name.replaceAll('"', '""')}"`;
  }

  /** A text as an SQL literal: `'title'`. Only for names checked by the base and own JSON. */
  private _literal(text: string): string {
    return `'${text.replaceAll("'", "''")}'`;
  }

  /** The `code` of a pg error: a SQLSTATE of the server or a socket code of Node.js. */
  private _codeOf(e: unknown): string | undefined {
    if (typeof e !== 'object' || e === null || !('code' in e)) {
      return undefined;
    }
    return typeof e.code === 'string' ? e.code : undefined;
  }

  /** The schema of the index tables. */
  private _schema(): string {
    return this.resolved().schema ?? 'public';
  }

  /** An error of the database's own `connect`, as a class of this package. */
  private _fromSql(e: unknown, op: string): unknown {
    if (e instanceof DeveloperError) {
      return e;
    }
    const cls =
      SQL_CLASSES.find(([sql]) => e instanceof (sql as typeof SqlQueryError))?.[1] ??
      SearchEngineError;
    return cls.from(e, { connection: this.name, driver: this.tech, op });
  }

  /** The connection parameters of the options: those of `@leyyo/sql-postgres` (`dsr.5.5`). */
  private _serverOf(): SqlPostgresOptions {
    const o = this.resolved();
    return {
      host: o.host,
      port: o.port,
      database: o.database,
      user: o.user,
      password: o.password,
      pool: o.pool,
      connectTimeoutMs: o.connectTimeoutMs,
      statementTimeoutMs: o.statementTimeoutMs,
      ssl: o.ssl,
      // The exception from the transport policy (common-1660), checked by SqlPostgres.
      insecure: o.insecure,
    };
  }
}
