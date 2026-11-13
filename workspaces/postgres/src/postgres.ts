import { DeveloperError, type HookSet } from '@leyyo/core';
import {
  SearchAuthenticationError,
  SearchBase,
  SearchEngineError,
  SearchQueryError,
  SearchQuotaError,
  SearchSetup,
  SearchUnavailableError,
  searchMatcher,
  type SearchClause,
  type SearchDocument,
  type SearchErrorClass,
  type SearchIndexShape,
  type SearchOrder,
  type SearchPage,
  type SearchQuery,
  type SearchSettings,
  type SearchValue,
  type SearchHook,
  SEARCH_FACET_VALUES,
  type SearchFacets,
} from '@leyyo/search';
import {
  SqlAuthenticationError,
  SqlConstraintError,
  SqlDeadlockError,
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
  [SqlDeadlockError, SearchUnavailableError],
  [SqlQueryError, SearchQueryError],
  [SqlConstraintError, SearchQueryError],
];

/**
 * SQLSTATE classes of a limit: insufficient resources (`53`: disk full, out of memory, too many
 * connections) and program limits (`54`: e.g. a text too long for a `tsvector`).
 */
const QUOTA_CLASSES = new Set(['53', '54']);

/** SQLSTATE of a relation that already exists. */
const DUPLICATE_TABLE = '42P07';

const RANGES = { gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;

/** What the comment of an index table holds. */
interface TableComment {
  readonly leyyo: 'search';
  /** The `text` fields the `tsv` column is made of, sorted. */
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
 * opens one of its own, which it closes with itself. An index is a table of the same name
 * (`id text`, `doc jsonb`, `tsv tsvector` generated from the `text` fields with the `simple`
 * configuration) with GIN indexes on `tsv` and `doc`; its comment keeps the text fields. A query
 * matches every word as a lexeme, the last also as a prefix, ranked by `ts_rank`; conditions and
 * sorts run on the JSON of the document.
 */
export class SearchPostgres extends SearchBase<PgPool, SearchPostgresOptions> {
  override readonly hasFacets: boolean = true;
  private readonly _library: SearchPostgresNative | undefined;
  private _database: SqlPostgres | undefined;
  private _isOwned = false;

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

  /** The connection of `@leyyo/sql-postgres` it works on, its own or a shared one, once it is open. */
  get database(): SqlPostgres | undefined {
    return this._database;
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
    this._database = database;
    this._isOwned = shared === undefined;
    return database.native;
  }

  protected async shut(): Promise<void> {
    const database = this._database;
    const isOwned = this._isOwned;
    this._database = undefined;
    this._isOwned = false;
    if (isOwned) {
      await database?.close();
    }
  }

  protected async check(native: PgPool): Promise<void> {
    await native.query('SELECT 1');
  }

  protected async existsIndex(native: PgPool, index: string): Promise<boolean> {
    const result = await native.query<{ found: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = $1 AND tablename = $2) AS found',
      [this._schema(), index],
    );
    return result.rows[0]?.found === true;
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
    if (known.texts.join(',') === texts.join(',')) {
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
      // Words are runs of letters and digits, so they never carry the syntax of a tsquery.
      const text = words.map((w, i) => (i === words.length - 1 ? `${w}:*` : w)).join(' & ');
      const tsquery = `to_tsquery('simple', ${param(text)})`;
      conditions.push(`tsv @@ ${tsquery}`);
      rank = `ts_rank(tsv, ${tsquery})`;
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
    const facets: Record<string, Record<string, number>> = Object.fromEntries(
      query.facets.map((f) => [f, {}]),
    );
    for (const row of result.rows) {
      const bucket = facets[row.facet];
      if (bucket !== undefined) {
        bucket[row.value] = row.n;
      }
    }
    return facets;
  }

  /** The class of `@leyyo/sql-postgres`'s mapping, as a class of this package. */
  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    const code = this._codeOf(e);
    if (code !== undefined && QUOTA_CLASSES.has(code.slice(0, 2)) && /^[0-9A-Z]{5}$/.test(code)) {
      return SearchQuotaError;
    }
    const mapped = this._database?.mapError(e);
    return SQL_CLASSES.find(([sql]) => mapped instanceof (sql as typeof SqlQueryError))?.[1];
  }

  /** The `text` fields of a shape, sorted. */
  private _textsOf(shape: SearchIndexShape): string[] {
    return Object.entries(shape.fields)
      .filter(([, f]) => f.type === 'text')
      .map(([n]) => n)
      .sort();
  }

  /**
   * The expression of the `tsv` column: the strings of every text field (a text or an array of
   * texts) with the `simple` configuration.
   */
  private _tsvectorOf(texts: readonly string[]): string {
    if (texts.length === 0) {
      return `''::tsvector`;
    }
    return texts
      .map(
        (t) =>
          `jsonb_to_tsvector('simple'::regconfig, coalesce(doc->${this._literal(t)}, 'null'::jsonb), '["string"]'::jsonb)`,
      )
      .join(' || ');
  }

  /** The statement that writes the comment of an index table. */
  private _commentOf(table: string, texts: readonly string[]): string {
    const comment: TableComment = { leyyo: 'search', texts };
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
    const comment = result.rows[0]?.comment;
    try {
      const parsed = JSON.parse(comment ?? '') as Partial<TableComment>;
      if (parsed.leyyo === 'search' && Array.isArray(parsed.texts)) {
        return { leyyo: 'search', texts: parsed.texts };
      }
    } catch {
      // Not a comment of this package; failed below.
    }
    throw new SearchQueryError({ engine: this.name, op, index, reason: 'not-a-search-index' });
  }

  /** Runs statements in one transaction on a client of the pool. */
  private async _transaction(native: PgPool, statements: readonly string[]): Promise<void> {
    const client = await native.connect();
    try {
      await client.query('BEGIN');
      for (const statement of statements) {
        await client.query(statement);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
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

  /** The quoted name of an index table. */
  private _table(index: string): string {
    return `${this._quote(this._schema())}.${this._quote(index)}`;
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
    return cls.from(e, { engine: this.name, op });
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
    };
  }
}
