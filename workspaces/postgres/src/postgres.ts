import { container, DeveloperError, Token } from '@leyyo/core';
import {
  SearchAuthenticationError,
  SearchEngine,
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
  type SearchSetupOptions,
  type SearchValue,
} from '@leyyo/search';
import {
  SqlAuthenticationError,
  SqlConstraintError,
  SqlDeadlockError,
  SqlQueryError,
  SqlUnavailableError,
  sqls,
} from '@leyyo/sql';
import { PostgresDatabase } from '@leyyo/sql-postgres';

/** The pg pool of a PostgreSQL database. */
type PgPool = PostgresDatabase['native'];

/** The options of `.postgres(...)`. */
export interface PostgresSearchOptions {
  /** The schema of the index tables; `public` when missing. */
  readonly schema?: string;
}

/** Options a PostgreSQL search setup collects, by setup method. */
export interface PostgresSearchSetupOptions extends SearchSetupOptions {
  readonly database?: string | Token<PostgresDatabase> | PostgresDatabase;
  readonly postgres?: PostgresSearchOptions;
}

/**
 * The setup of `PostgresSearchEngine`: `.database(...)`, `.postgres(...)`, `.search(...)`,
 * `.attach()`; all optional.
 */
export class PostgresSearchSetup extends SearchSetup<
  PostgresSearchEngine,
  PostgresSearchSetupOptions
> {
  /**
   * The database of `@leyyo/sql-postgres` it works on, by its name, a DI token or itself
   * (`prv.6.3`); `default` when left out.
   */
  database(database: string | Token<PostgresDatabase> | PostgresDatabase): this {
    return this.set('database', database);
  }

  /** Where the index tables are. */
  postgres(options: PostgresSearchOptions): this {
    return this.set('postgres', options);
  }
}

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
 * Full-text search in PostgreSQL tables, over a database of `@leyyo/sql-postgres`:
 * `PostgresSearchEngine.create('docs').database('main').attach()`. An index is a table of the
 * same name (`id text`, `doc jsonb`, `tsv tsvector` generated from the `text` fields with the
 * `simple` configuration) with GIN indexes on `tsv` and `doc`; its comment keeps the text
 * fields. A query matches every word as a lexeme, the last also as a prefix, ranked by
 * `ts_rank`; conditions and sorts run on the JSON of the document. The statements run on the
 * database's pool, which belongs to its own host: closing this engine leaves it open.
 */
export class PostgresSearchEngine extends SearchEngine<PgPool> {
  private readonly _database: string | Token<PostgresDatabase> | PostgresDatabase | undefined;
  private readonly _schema: string;
  private _resolved: PostgresDatabase | undefined;

  /** The setup of a PostgreSQL search engine. */
  static create(name?: string): PostgresSearchSetup {
    return new PostgresSearchSetup(name, (o, n) => new PostgresSearchEngine(n, o), []);
  }

  protected constructor(name: string | undefined, options: Readonly<PostgresSearchSetupOptions>) {
    super('postgres', name, options.search?.timeoutMs);
    this._database = options.database;
    this._schema = options.postgres?.schema ?? 'public';
  }

  /** The database of `@leyyo/sql-postgres` it works on, once it is open. */
  get database(): PostgresDatabase | undefined {
    return this._resolved;
  }

  /**
   * Resolves the database and opens it when it is not.
   * @throws {DeveloperError} `leyyo.sql.not-found` and the other checks of `sqls.get`,
   * `leyyo.search.postgres.not-a-postgres-database` for a token of something else.
   */
  protected async open(): Promise<PgPool> {
    const database = this._resolve();
    try {
      await database.connect();
    } catch (e) {
      throw this._fromSql(e, 'connect');
    }
    this._resolved = database;
    return database.native;
  }

  protected shut(): Promise<void> {
    this._resolved = undefined;
    return Promise.resolve();
  }

  protected async check(native: PgPool): Promise<void> {
    await native.query('SELECT 1');
  }

  protected async existsIndex(native: PgPool, index: string): Promise<boolean> {
    const result = await native.query<{ found: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = $1 AND tablename = $2) AS found',
      [this._schema, index],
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
    conditions.push(...query.where.map((c) => this._conditionOf(c, param)));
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
    const [first] = result.rows;
    if (first !== undefined) {
      return { items, total: Number(first.total) };
    }
    if (query.offset === 0) {
      return { items, total: 0 };
    }
    // A page after the last match has no row to carry the total.
    const counted = await native.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ${table}${where}`,
      values.slice(0, filtered),
    );
    return { items, total: counted.rows[0]?.count ?? 0 };
  }

  /** The class of `@leyyo/sql-postgres`'s mapping, as a class of this package. */
  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    const code = this._codeOf(e);
    if (code !== undefined && QUOTA_CLASSES.has(code.slice(0, 2)) && /^[0-9A-Z]{5}$/.test(code)) {
      return SearchQuotaError;
    }
    const mapped = this._resolved?.mapError(e);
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
    return `${this._quote(this._schema)}.${this._quote(index)}`;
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

  private _resolve(): PostgresDatabase {
    const given = this._database;
    if (given === undefined || typeof given === 'string') {
      return sqls.get(PostgresDatabase, given);
    }
    const value: unknown = given instanceof Token ? container.get(given) : given;
    if (!(value instanceof PostgresDatabase)) {
      throw new DeveloperError(
        'leyyo.search.postgres.not-a-postgres-database',
        'Only a database of @leyyo/sql-postgres can carry the search indexes',
        { engine: this.name, ...(given instanceof Token ? { token: given.toString() } : {}) },
      );
    }
    return value;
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
}
