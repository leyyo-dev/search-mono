import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { config, ConfigLoadError, envSource, registry, Sealed } from '@leyyo/core';
import {
  SearchAuthenticationError,
  SearchEngineError,
  searches,
  SearchQueryError,
  SearchQuotaError,
  SearchTimeoutError,
  SearchUnavailableError,
  type SearchFacets,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search-testing';
import {
  SEARCH_POSTGRES_CONFIG,
  SearchPostgres,
  SearchPostgresConfig,
} from '@leyyo/search-postgres';
import { sqls, type SqlServerOptions } from '@leyyo/sql';
import { SqlPostgres } from '@leyyo/sql-postgres';
import { vitestKit } from '@leyyo/test/vitest';
import { server } from './server.ts';

// Runs against a real server when SEARCH_POSTGRES_HOST (or SQL_POSTGRES_HOST) is set, with
// SEARCH_POSTGRES_PASSWORD; skipped otherwise.

/** A server nobody listens on. */
const NOWHERE: SqlServerOptions = {
  host: '127.0.0.1',
  port: 1,
  database: 'x',
  user: 'x',
  password: 'x',
  connectTimeoutMs: 1000,
};

/** A pg error of a SQLSTATE. */
const pgError = (code: string): Error => Object.assign(new Error('pg failed'), { code });

/** The keys of pg and of the configs, cleared for the config tests. */
const KEYS = ['HOST', 'PORT', 'DATABASE', 'USER', 'PASSWORD', 'SCHEMA', 'PREFIX', 'TIMEOUT_MS'];

describe.skipIf(server === undefined)('the shared suite on PostgreSQL', () => {
  vitestKit.useRealRun({
    package: '@leyyo/search-postgres',
    target: 'PostgreSQL 16 (postgres:16-alpine)',
    kind: 'container',
  });
  // The engines share this attached connection (dsr.5.5); attached when the suite runs, so a
  // skipped suite leaves the pool empty.
  let sql: SqlPostgres | undefined;
  beforeAll(() => {
    sql = SqlPostgres.create('search-suite')
      .configure(server ?? NOWHERE)
      .attach();
  });

  // Registered before the suite's own afterAll, so it runs after it: the suite drops first.
  afterAll(async () => {
    await sql?.close();
  });

  searchSuite(2, {
    attach: (name) =>
      SearchPostgres.create(name)
        .configure(server ?? NOWHERE)
        .attach(),
  });
});

describe('PostgreSQL', { timeout: 60_000 }, () => {
  afterEach(async () => {
    for (const database of sqls.list()) {
      await database.close();
    }
    vi.restoreAllMocks();
    searches.$testReset();
    sqls.$testReset();
  });

  /** A connection on the server of the tests, and an open engine sharing it. */
  const open = async (): Promise<{ sql: SqlPostgres; engine: SearchPostgres }> => {
    const sql = SqlPostgres.create('pg')
      .configure(server ?? NOWHERE)
      .attach();
    const engine = SearchPostgres.create('pg-search')
      .configure(server ?? NOWHERE)
      .attach();
    await engine.connect();
    assert.equal(engine.database, sql);
    return { sql, engine };
  };

  test('[search-t291] maps the errors of pg through the mapping of @leyyo/sql-postgres', () => {
    const engine = SearchPostgres.create().configure(NOWHERE).attach();
    // Before connect the connection is not known: everything but the limits is SearchEngineError.
    assert.ok(engine.mapError(pgError('42P01')) instanceof SearchEngineError);
    assert.ok(engine.mapError(pgError('53300')) instanceof SearchQuotaError);
    // Once open, the connection of @leyyo/sql-postgres maps the errors.
    vi.spyOn(engine, 'database', 'get').mockReturnValue(
      SqlPostgres.create('pg').configure(NOWHERE).$leyyo.build(),
    );
    assert.ok(engine.mapError(pgError('42P01')) instanceof SearchQueryError);
    assert.ok(engine.mapError(pgError('28P01')) instanceof SearchAuthenticationError);
    assert.ok(engine.mapError(pgError('54000')) instanceof SearchQuotaError);
    assert.ok(engine.mapError(pgError('40P01')) instanceof SearchTimeoutError);
    assert.ok(engine.mapError(pgError('57014')) instanceof SearchTimeoutError);
    assert.ok(engine.mapError(pgError('ECONNREFUSED')) instanceof SearchUnavailableError);
  });

  test.skipIf(server === undefined)(
    '[search-t292] a table not made by a search engine is SearchQueryError, and close leaves the database open',
    async () => {
      const { sql, engine } = await open();
      const index = `leyyo_plain_${String(process.pid)}`;
      // A table of the application under the name the engine would give the index.
      const table = `search_${index}`;
      await sql.execute(`CREATE TABLE ${table} (id text)`);
      try {
        assert.equal(await engine.hasIndex(index), false);
        await assert.rejects(
          engine.ensureIndex(index, { fields: { title: 'text' } }),
          SearchQueryError,
        );
        await assert.rejects(engine.search(index, { query: 'x' }), SearchQueryError);
        // Not an index: dropping the index leaves the table.
        await engine.dropIndex(index);
        const found = await sql.execute<{ found: boolean }>(
          'SELECT to_regclass($1) IS NOT NULL AS found',
          [table],
        );
        assert.equal(found.rows[0]?.found, true);
      } finally {
        await sql.execute(`DROP TABLE ${table}`);
      }
      await engine.close();
      assert.equal(sql.isConnected, true);
    },
  );

  test.skipIf(server === undefined)(
    '[search-t293] rebuilds the text of an index when its text fields change, arrays included',
    async () => {
      const { engine } = await open();
      const index = `leyyo_texts_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { title: 'text' } });
      try {
        await engine.upsert(index, [
          { id: 'a', title: 'alpha', notes: ['beta gamma', 'delta'] },
          { id: 'b', title: 'other' },
        ]);
        testMatch.same((await engine.search(index, { query: 'beta' })).items, []);
        await engine.ensureIndex(index, {
          fields: { title: 'text', notes: { type: 'text', isArray: true } },
        });
        const found = await engine.search(index, { query: 'alpha delt' });
        testMatch.same(found.items, [{ id: 'a', title: 'alpha', notes: ['beta gamma', 'delta'] }]);
        assert.equal(found.total, 1);
      } finally {
        await engine.dropIndex(index);
      }
    },
  );

  test.skipIf(server === undefined)(
    '[search-t294] passes texts as parameters, ranks whole words, and counts past the last page',
    async () => {
      const { engine } = await open();
      const index = `leyyo_params_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { title: 'text', code: 'keyword' } });
      try {
        const code = `it's "quoted" \\ ); DROP TABLE ${index}; --`;
        await engine.upsert(index, [
          { id: 'a', title: 'harbors far away', code },
          { id: 'b', title: 'harbor harbor', code: 'plain' },
        ]);
        const quoted = await engine.search(index, {
          where: [{ name: 'code', op: 'eq', values: [code] }],
        });
        testMatch.same(
          quoted.items.map((d) => d.id),
          ['a'],
        );
        assert.equal((await engine.search(index, { query: "harbor' & !x:*" })).total, 0);
        testMatch.same(
          (await engine.search(index, { query: 'harbor' })).items.map((d) => d.id),
          ['b', 'a'],
        );
        testMatch.same(await engine.search(index, { offset: 5, limit: 5 }), {
          items: [],
          limit: 5,
          offset: 5,
          total: 2,
        });
        assert.equal((await engine.search(index, { query: '!!!' })).total, 0);
      } finally {
        await engine.dropIndex(index);
      }
    },
  );

  test.skipIf(server === undefined)(
    '[search-t295] keeps its tables in the schema it is given',
    async () => {
      const schema = `leyyo_search_${String(process.pid)}`;
      const sql = SqlPostgres.create('schema')
        .configure(server ?? NOWHERE)
        .attach();
      await sql.connect();
      await sql.execute(`CREATE SCHEMA ${schema}`);
      try {
        // The schema is the engine's own field: it shares the connection all the same.
        const engine = SearchPostgres.create('schema-search')
          .configure({ ...(server ?? NOWHERE), schema })
          .attach();
        await engine.connect();
        assert.equal(engine.database, sql);
        await engine.ensureIndex('docs_in_schema', { fields: { title: 'text' } });
        const found = await sql.execute<{ found: boolean }>(
          'SELECT to_regclass($1) IS NOT NULL AS found',
          [`${schema}.search_docs_in_schema`],
        );
        assert.equal(found.rows[0]?.found, true);
        await engine.dropIndex('docs_in_schema');
        assert.equal(await engine.hasIndex('docs_in_schema'), false);
      } finally {
        await sql.execute(`DROP SCHEMA ${schema} CASCADE`);
      }
    },
  );

  test('[search-t296] shares an attached connection with the same parameters, else opens its own', async () => {
    const root = SqlPostgres.create('app').configure(NOWHERE).attach();
    const opened = vi.spyOn(root, 'connect').mockResolvedValue();
    // The stub leaves the root closed; its pool is a stand-in, so the shared one opens on it.
    vi.spyOn(root, 'native', 'get').mockReturnValue({} as never);
    const shared = SearchPostgres.create('shared').configure(NOWHERE).attach();
    // Shared: the root is opened, and its pool is the one of the shared connection.
    await shared.connect();
    assert.equal(opened.mock.calls.length, 1);
    assert.equal(shared.database, root);
    // The schema and the timeout are the engine's own fields: they don't keep it from sharing.
    const schema = SearchPostgres.create('schema')
      .configure({ ...NOWHERE, schema: 'search', timeoutMs: 5000 })
      .attach();
    await schema.connect();
    assert.equal(schema.database, root);
    assert.equal(opened.mock.calls.length, 2);
    // Another database, or other options of pg: a connection of its own.
    const own = vi.spyOn(SqlPostgres.prototype, 'connect');
    const other = SearchPostgres.create('other')
      .configure({ ...NOWHERE, database: 'y' })
      .attach();
    await assert.rejects(other.connect(), SearchUnavailableError);
    const native = SearchPostgres.create('native')
      .configure(NOWHERE)
      .native({ application_name: 'search' })
      .attach();
    await assert.rejects(native.connect(), SearchUnavailableError);
    const owned = own.mock.contexts.slice(-2) as SqlPostgres[];
    assert.ok(!owned.includes(root));
    testMatch.same(owned[1]?.$leyyo.library, { application_name: 'search' });
    assert.equal(other.database, undefined);
    assert.equal(other.isConnected, false);
  });

  test('[search-t373] an eager root connection is still shared: when it opens is no connection parameter', async () => {
    // A variable, not a literal: the installed @leyyo/sql does not declare `eager` yet.
    const eagerRoot = { ...NOWHERE, eager: true };
    const root = SqlPostgres.create('app').configure(eagerRoot).attach();
    const opened = vi.spyOn(root, 'connect').mockResolvedValue();
    vi.spyOn(root, 'native', 'get').mockReturnValue({} as never);
    const shared = SearchPostgres.create('shared').configure(NOWHERE).attach();
    await shared.connect();
    assert.equal(opened.mock.calls.length, 1);
    assert.equal(shared.database, root);
  });

  test('[search-t297] several matching connections stop connect with a developer error', async () => {
    SqlPostgres.create('one').configure(NOWHERE).attach();
    SqlPostgres.create('two').configure(NOWHERE).attach();
    const engine = SearchPostgres.create().configure(NOWHERE).attach();
    await assert.rejects(
      engine.connect(),
      testMatch.error({ code: 'leyyo.search.ambiguous-share' }),
    );
  });

  test.skipIf(server === undefined)(
    '[search-t298] keeps a configuration per text field and rebuilds the text when a language or a weight changes',
    async () => {
      const { sql, engine } = await open();
      const index = `leyyo_langs_${String(process.pid)}`;
      const comment = async (): Promise<unknown> =>
        (
          await sql.execute<{ comment: string }>(
            'SELECT obj_description(to_regclass($1), $2) AS comment',
            [`search_${index}`, 'pg_class'],
          )
        ).rows[0]?.comment;
      await engine.ensureIndex(index, {
        fields: { title: { type: 'text', language: 'en', weight: 3 }, body: 'text' },
      });
      try {
        await engine.upsert(index, [{ id: 'a', title: 'Harbors closed', body: 'harbors closed' }]);
        testMatch.same(JSON.parse(String(await comment())), {
          leyyo: 'search',
          texts: ['body', 'title:english@C'],
        });
        assert.equal((await engine.search(index, { query: 'harbor closed' })).total, 1);
        await engine.ensureIndex(index, { fields: { title: 'text', body: 'text' } });
        testMatch.same(JSON.parse(String(await comment())), {
          leyyo: 'search',
          texts: ['body', 'title'],
        });
        // Without a stem, the whole word is needed again.
        assert.equal((await engine.search(index, { query: 'harbor closed' })).total, 0);
        assert.equal((await engine.search(index, { query: 'harbors closed' })).total, 1);
      } finally {
        await engine.dropIndex(index);
      }
    },
  );

  test('[search-t359] names its tables after the prefix and never takes a table without its comment for an index', async () => {
    /** The protected methods of the driver this test calls on a fake pool. */
    interface Driver {
      existsIndex(native: unknown, index: string): Promise<boolean>;
      removeIndex(native: unknown, index: string): Promise<void>;
      readRecord(native: unknown, key: string): Promise<string | undefined>;
    }
    const sent: { readonly text: string; readonly params: unknown }[] = [];
    let comment: string | null = 'a table of the application';
    const pool = {
      query: (text: string, params?: unknown): Promise<unknown> => {
        sent.push({ text, params });
        return Promise.resolve({ rows: [{ comment }], rowCount: 0 });
      },
    };
    const byDefault = SearchPostgres.create('default').configure(NOWHERE).attach();
    const prefixed = SearchPostgres.create('prefixed')
      .configure({ ...NOWHERE, schema: 'docs', prefix: 'idx_' })
      .attach();
    const driver = byDefault as unknown as Driver;
    assert.equal(await driver.existsIndex(pool, 'products'), false);
    testMatch.same(sent.at(-1)?.params, ['"public"."search_products"', 'pg_class']);
    comment = JSON.stringify({ leyyo: 'search', texts: ['title'] });
    assert.equal(await driver.existsIndex(pool, 'products'), true);
    await (prefixed as unknown as Driver).removeIndex(pool, 'products');
    assert.equal(sent.at(-1)?.text, 'DROP TABLE IF EXISTS "docs"."idx_products"');
    await driver.readRecord(pool, 'k');
    assert.ok(sent.at(-1)?.text.includes('"public"."search_leyyo_search_records"'));
    // PostgreSQL cuts names past 63 characters: the prefix leaves 56 for the index.
    await assert.rejects(
      driver.existsIndex(pool, 'a'.repeat(57)),
      testMatch.error({ code: 'leyyo.search.long-index-name' }),
    );
  });

  test('[search-t484] a facet value named like a key of Object.prototype keeps its count', async () => {
    /** The private method of the driver this test calls. */
    interface Driver {
      _facetsOf(...args: unknown[]): Promise<SearchFacets>;
    }
    const engine = SearchPostgres.create('facets').configure(NOWHERE).attach();
    const rows = [
      { facet: 'tag', value: '__proto__', n: 3 },
      { facet: 'tag', value: 'constructor', n: 2 },
    ];
    const native = { query: () => Promise.resolve({ rows }) };
    const query = { facets: ['tag'], shape: { fields: { tag: { type: 'keyword' } } } };
    const facets = await (engine as unknown as Driver)._facetsOf(native, query, 'docs', []);
    assert.deepEqual(Object.entries(facets['tag'] ?? {}), [
      ['__proto__', 3],
      ['constructor', 2],
    ]);
  });

  test('[search-t299] a duplicate key and a failed integrity rule are SearchQueryError', () => {
    const engine = SearchPostgres.create().configure(NOWHERE).attach();
    // Once open, the connection of @leyyo/sql-postgres maps the errors.
    vi.spyOn(engine, 'database', 'get').mockReturnValue(
      SqlPostgres.create('pg').configure(NOWHERE).$leyyo.build(),
    );
    // unique_violation, not_null_violation, foreign_key_violation, check_violation
    for (const code of ['23505', '23502', '23503', '23514']) {
      assert.ok(engine.mapError(pgError(code)) instanceof SearchQueryError);
    }
  });

  test.skipIf(server === undefined)(
    '[search-t300] a client whose rollback failed is destroyed, and the statement keeps its error',
    async () => {
      const { engine } = await open();
      const pool = engine.native;
      const original = pool.connect.bind(pool);
      const failure = pgError('42601');
      const released: unknown[] = [];
      const fake = {
        query: (sql: string) =>
          sql === 'BEGIN'
            ? Promise.resolve({ rows: [] })
            : Promise.reject(sql === 'ROLLBACK' ? new Error('connection lost') : failure),
        release: (e?: unknown) => void released.push(e),
      };
      // Only the client of a transaction is faked; pool.query takes its own with a callback.
      vi.spyOn(pool, 'connect').mockImplementation(((...args: unknown[]) =>
        args.length === 0 ? Promise.resolve(fake) : original(...(args as []))) as never);
      const error = await testTool.rejectionOf(
        engine.ensureIndex(`leyyo_rollback_${String(process.pid)}`, { fields: { title: 'text' } }),
      );
      assert.ok(error instanceof SearchQueryError);
      assert.ok(error.$causes.includes(failure));
      assert.equal(released.length, 1);
      assert.ok(released[0] instanceof Error);
    },
  );
});

describe('config', () => {
  beforeAll(() => {
    // The keys of the machine never reach these tests.
    for (const field of KEYS) {
      for (const prefix of ['SEARCH_POSTGRES', 'SQL_POSTGRES', 'SEARCH_POSTGRES_REPORTS']) {
        vi.stubEnv(`${prefix}_${field}`, undefined);
      }
    }
    for (const alias of ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER']) {
      vi.stubEnv(alias, undefined);
    }
  });

  afterEach(() => {
    searches.$testReset();
    sqls.$testReset();
    config.$testReset();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  /** Stubs keys for one test; the stubs of `beforeAll` come back after it. */
  const stub = (values: Readonly<Record<string, string>>): void => {
    for (const [key, value] of Object.entries(values)) {
      vi.stubEnv(key, value);
    }
  };

  /** Clears the keys a test stubbed. */
  const unstub = (values: Readonly<Record<string, string>>): void => {
    for (const key of Object.keys(values)) {
      vi.stubEnv(key, undefined);
    }
  };

  test('[search-t301] the main name reads SEARCH_POSTGRES_*', () => {
    const keys = {
      SEARCH_POSTGRES_HOST: 'search-db',
      SEARCH_POSTGRES_PORT: '5433',
      SEARCH_POSTGRES_DATABASE: 'docs',
      SEARCH_POSTGRES_USER: 'reader',
      SEARCH_POSTGRES_PASSWORD: 'secret',
      SEARCH_POSTGRES_SCHEMA: 'search',
      SEARCH_POSTGRES_PREFIX: 'idx_',
      SEARCH_POSTGRES_TIMEOUT_MS: '2000',
    };
    stub(keys);
    try {
      const engine = SearchPostgres.create().configure(SEARCH_POSTGRES_CONFIG).attach();
      config.load({ sources: [envSource()] });
      testMatch.like(engine.$leyyo.options(), {
        host: 'search-db',
        port: 5433,
        database: 'docs',
        user: 'reader',
        password: 'secret',
        schema: 'search',
        prefix: 'idx_',
        timeoutMs: 2000,
      });
    } finally {
      unstub(keys);
    }
  });

  test('[search-t302] falls back to SQL_POSTGRES_*, except the secret password', async () => {
    const keys = {
      SQL_POSTGRES_HOST: 'db',
      SQL_POSTGRES_DATABASE: 'app',
      SQL_POSTGRES_USER: 'app',
      SQL_POSTGRES_PASSWORD: 'not-read',
      SEARCH_POSTGRES_SCHEMA: 'search',
    };
    stub(keys);
    try {
      const engine = SearchPostgres.create().configure(SEARCH_POSTGRES_CONFIG).attach();
      config.load({ sources: [envSource()] });
      const options = engine.$leyyo.options();
      testMatch.like(options, { host: 'db', database: 'app', user: 'app', schema: 'search' });
      assert.equal(options.password, undefined);
      const empty = SearchPostgres.create('none').configure(SEARCH_POSTGRES_CONFIG).attach();
      vi.stubEnv('SQL_POSTGRES_HOST', undefined);
      config.$testReset();
      config.load({ sources: [envSource()] });
      await assert.rejects(empty.connect(), ConfigLoadError);
    } finally {
      unstub(keys);
    }
  });

  test('[search-t303] another name reads SEARCH_POSTGRES_<NAME>_*, without the fallback', async () => {
    const keys = {
      SEARCH_POSTGRES_REPORTS_HOST: 'reports-db',
      SEARCH_POSTGRES_REPORTS_DATABASE: 'reports',
      SEARCH_POSTGRES_REPORTS_USER: 'reports',
      SEARCH_POSTGRES_REPORTS_SCHEMA: 'r',
      SQL_POSTGRES_PORT: '6000',
    };
    stub(keys);
    try {
      const engine = SearchPostgres.create('reports').configure(SEARCH_POSTGRES_CONFIG).attach();
      config.load({ sources: [envSource()] });
      const options = engine.$leyyo.options();
      testMatch.like(options, {
        host: 'reports-db',
        database: 'reports',
        user: 'reports',
        schema: 'r',
      });
      assert.equal(options.port, undefined);
      const missing = SearchPostgres.create('other').configure(SEARCH_POSTGRES_CONFIG).attach();
      vi.stubEnv('SQL_POSTGRES_HOST', 'db');
      await assert.rejects(missing.connect(), ConfigLoadError);
    } finally {
      unstub(keys);
      vi.stubEnv('SQL_POSTGRES_HOST', undefined);
    }
  });

  test("[search-t304] pg's own variables are aliases, before the fallback", () => {
    const keys = {
      PGHOST: 'pg-host',
      PGPORT: '5434',
      PGDATABASE: 'pg-db',
      PGUSER: 'pg-user',
      SQL_POSTGRES_HOST: 'not-read',
    };
    stub(keys);
    try {
      const engine = SearchPostgres.create().configure(SEARCH_POSTGRES_CONFIG).attach();
      config.load({ sources: [envSource()] });
      testMatch.like(engine.$leyyo.options(), {
        host: 'pg-host',
        port: 5434,
        database: 'pg-db',
        user: 'pg-user',
      });
    } finally {
      unstub(keys);
    }
  });

  test('[search-t305] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchPostgresConfig)[] = ['schema', 'prefix', 'timeoutMs'];
    testMatch.same(
      fields.filter((f) => registry.has(SearchPostgresConfig, sealed, f)),
      ['schema', 'prefix'],
    );
  });
});
