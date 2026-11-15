import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { config, ConfigLoadError, envSource, registry, Sealed } from '@leyyo/core';
import {
  SearchAuthenticationError,
  SearchEngineError,
  searches,
  SearchQueryError,
  SearchQuotaError,
  SearchTimeoutError,
  SearchUnavailableError,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import {
  SEARCH_POSTGRES_CONFIG,
  SearchPostgres,
  SearchPostgresConfig,
} from '@leyyo/search-postgres';
import { sqls, type SqlServerOptions } from '@leyyo/sql';
import { SqlPostgres } from '@leyyo/sql-postgres';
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
const KEYS = ['HOST', 'PORT', 'DATABASE', 'USER', 'PASSWORD', 'SCHEMA', 'TIMEOUT_MS'];

describe.skipIf(server === undefined)('[2] the shared suite on PostgreSQL', () => {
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

describe('[3.1] PostgreSQL', { timeout: 60_000 }, () => {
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
    expect(engine.database).toBe(sql);
    return { sql, engine };
  };

  it('[3.1.3] maps the errors of pg through the mapping of @leyyo/sql-postgres', () => {
    const engine = SearchPostgres.create().configure(NOWHERE).attach();
    // Before connect the connection is not known: everything but the limits is SearchEngineError.
    expect(engine.mapError(pgError('42P01'))).toBeInstanceOf(SearchEngineError);
    expect(engine.mapError(pgError('53300'))).toBeInstanceOf(SearchQuotaError);
    // Once open, the connection of @leyyo/sql-postgres maps the errors.
    vi.spyOn(engine, 'database', 'get').mockReturnValue(
      SqlPostgres.create('pg').configure(NOWHERE).$leyyo.build(),
    );
    expect(engine.mapError(pgError('42P01'))).toBeInstanceOf(SearchQueryError);
    expect(engine.mapError(pgError('28P01'))).toBeInstanceOf(SearchAuthenticationError);
    expect(engine.mapError(pgError('54000'))).toBeInstanceOf(SearchQuotaError);
    expect(engine.mapError(pgError('40P01'))).toBeInstanceOf(SearchTimeoutError);
    expect(engine.mapError(pgError('57014'))).toBeInstanceOf(SearchTimeoutError);
    expect(engine.mapError(pgError('ECONNREFUSED'))).toBeInstanceOf(SearchUnavailableError);
  });

  it.skipIf(server === undefined)(
    '[3.1.4] a table not made by a search engine is SearchQueryError, and close leaves the database open',
    async () => {
      const { sql, engine } = await open();
      const table = `leyyo_plain_${String(process.pid)}`;
      await sql.execute(`CREATE TABLE ${table} (id text)`);
      try {
        expect(await engine.hasIndex(table)).toBe(true);
        await expect(engine.ensureIndex(table, { fields: { title: 'text' } })).rejects.toThrow(
          SearchQueryError,
        );
        await expect(engine.search(table, { query: 'x' })).rejects.toThrow(SearchQueryError);
      } finally {
        await sql.execute(`DROP TABLE ${table}`);
      }
      await engine.close();
      expect(sql.isConnected).toBe(true);
    },
  );

  it.skipIf(server === undefined)(
    '[3.1.5] rebuilds the text of an index when its text fields change, arrays included',
    async () => {
      const { engine } = await open();
      const index = `leyyo_texts_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { title: 'text' } });
      try {
        await engine.upsert(index, [
          { id: 'a', title: 'alpha', notes: ['beta gamma', 'delta'] },
          { id: 'b', title: 'other' },
        ]);
        expect((await engine.search(index, { query: 'beta' })).items).toEqual([]);
        await engine.ensureIndex(index, {
          fields: { title: 'text', notes: { type: 'text', isArray: true } },
        });
        const found = await engine.search(index, { query: 'alpha delt' });
        expect(found.items).toEqual([{ id: 'a', title: 'alpha', notes: ['beta gamma', 'delta'] }]);
        expect(found.total).toBe(1);
      } finally {
        await engine.dropIndex(index);
      }
    },
  );

  it.skipIf(server === undefined)(
    '[3.1.6] passes texts as parameters, ranks whole words, and counts past the last page',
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
        expect(quoted.items.map((d) => d.id)).toEqual(['a']);
        expect((await engine.search(index, { query: "harbor' & !x:*" })).total).toBe(0);
        expect((await engine.search(index, { query: 'harbor' })).items.map((d) => d.id)).toEqual([
          'b',
          'a',
        ]);
        expect(await engine.search(index, { offset: 5, limit: 5 })).toEqual({
          items: [],
          limit: 5,
          offset: 5,
          total: 2,
        });
        expect((await engine.search(index, { query: '!!!' })).total).toBe(2);
      } finally {
        await engine.dropIndex(index);
      }
    },
  );

  it.skipIf(server === undefined)(
    '[3.1.7] keeps its tables in the schema it is given',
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
        expect(engine.database).toBe(sql);
        await engine.ensureIndex('docs_in_schema', { fields: { title: 'text' } });
        const found = await sql.execute<{ found: boolean }>(
          'SELECT to_regclass($1) IS NOT NULL AS found',
          [`${schema}.docs_in_schema`],
        );
        expect(found.rows[0]?.found).toBe(true);
        await engine.dropIndex('docs_in_schema');
        expect(await engine.hasIndex('docs_in_schema')).toBe(false);
      } finally {
        await sql.execute(`DROP SCHEMA ${schema} CASCADE`);
      }
    },
  );

  it('[3.1.8] shares an attached connection with the same parameters, else opens its own', async () => {
    const root = SqlPostgres.create('app').configure(NOWHERE).attach();
    const opened = vi.spyOn(root, 'connect').mockResolvedValue();
    // The stub leaves the root closed; its pool is a stand-in, so the shared one opens on it.
    vi.spyOn(root, 'native', 'get').mockReturnValue({} as never);
    const shared = SearchPostgres.create('shared').configure(NOWHERE).attach();
    // Shared: the root is opened, and its pool is the one of the shared connection.
    await shared.connect();
    expect(opened).toHaveBeenCalledOnce();
    expect(shared.database).toBe(root);
    // The schema and the timeout are the engine's own fields: they don't keep it from sharing.
    const schema = SearchPostgres.create('schema')
      .configure({ ...NOWHERE, schema: 'search', timeoutMs: 5000 })
      .attach();
    await schema.connect();
    expect(schema.database).toBe(root);
    expect(opened).toHaveBeenCalledTimes(2);
    // Another database, or other options of pg: a connection of its own.
    const own = vi.spyOn(SqlPostgres.prototype, 'connect');
    const other = SearchPostgres.create('other')
      .configure({ ...NOWHERE, database: 'y' })
      .attach();
    await expect(other.connect()).rejects.toThrow(SearchUnavailableError);
    const native = SearchPostgres.create('native')
      .configure(NOWHERE)
      .native({ application_name: 'search' })
      .attach();
    await expect(native.connect()).rejects.toThrow(SearchUnavailableError);
    const owned = own.mock.contexts.slice(-2) as SqlPostgres[];
    expect(owned).not.toContain(root);
    expect(owned[1]?.$leyyo.library).toEqual({ application_name: 'search' });
    expect(other.database).toBeUndefined();
    expect(other.isConnected).toBe(false);
  });

  it('[3.1.9] several matching connections stop connect with a developer error', async () => {
    SqlPostgres.create('one').configure(NOWHERE).attach();
    SqlPostgres.create('two').configure(NOWHERE).attach();
    const engine = SearchPostgres.create().configure(NOWHERE).attach();
    await expect(engine.connect()).rejects.toMatchObject({ code: 'leyyo.search.ambiguous-share' });
  });

  it.skipIf(server === undefined)(
    '[3.1.10] keeps a configuration per text field and rebuilds the text when a language or a weight changes',
    async () => {
      const { sql, engine } = await open();
      const index = `leyyo_langs_${String(process.pid)}`;
      const comment = async (): Promise<unknown> =>
        (
          await sql.execute<{ comment: string }>(
            'SELECT obj_description(to_regclass($1), $2) AS comment',
            [index, 'pg_class'],
          )
        ).rows[0]?.comment;
      await engine.ensureIndex(index, {
        fields: { title: { type: 'text', language: 'en', weight: 3 }, body: 'text' },
      });
      try {
        await engine.upsert(index, [{ id: 'a', title: 'Harbors closed', body: 'harbors closed' }]);
        expect(JSON.parse(String(await comment()))).toEqual({
          leyyo: 'search',
          texts: ['body', 'title:english@C'],
        });
        expect((await engine.search(index, { query: 'harbor closed' })).total).toBe(1);
        await engine.ensureIndex(index, { fields: { title: 'text', body: 'text' } });
        expect(JSON.parse(String(await comment()))).toEqual({
          leyyo: 'search',
          texts: ['body', 'title'],
        });
        // Without a stem, the whole word is needed again.
        expect((await engine.search(index, { query: 'harbor closed' })).total).toBe(0);
        expect((await engine.search(index, { query: 'harbors closed' })).total).toBe(1);
      } finally {
        await engine.dropIndex(index);
      }
    },
  );

  it('[3.1.11] a duplicate key and a failed integrity rule are SearchQueryError', () => {
    const engine = SearchPostgres.create().configure(NOWHERE).attach();
    // Once open, the connection of @leyyo/sql-postgres maps the errors.
    vi.spyOn(engine, 'database', 'get').mockReturnValue(
      SqlPostgres.create('pg').configure(NOWHERE).$leyyo.build(),
    );
    // unique_violation, not_null_violation, foreign_key_violation, check_violation
    for (const code of ['23505', '23502', '23503', '23514']) {
      expect(engine.mapError(pgError(code))).toBeInstanceOf(SearchQueryError);
    }
  });
});

describe('[3.2] config', () => {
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

  it('[3.2.1] the main name reads SEARCH_POSTGRES_*', () => {
    const keys = {
      SEARCH_POSTGRES_HOST: 'search-db',
      SEARCH_POSTGRES_PORT: '5433',
      SEARCH_POSTGRES_DATABASE: 'docs',
      SEARCH_POSTGRES_USER: 'reader',
      SEARCH_POSTGRES_PASSWORD: 'secret',
      SEARCH_POSTGRES_SCHEMA: 'search',
      SEARCH_POSTGRES_TIMEOUT_MS: '2000',
    };
    stub(keys);
    try {
      const engine = SearchPostgres.create().configure(SEARCH_POSTGRES_CONFIG).attach();
      config.load({ sources: [envSource()] });
      expect(engine.$leyyo.options()).toMatchObject({
        host: 'search-db',
        port: 5433,
        database: 'docs',
        user: 'reader',
        password: 'secret',
        schema: 'search',
        timeoutMs: 2000,
      });
    } finally {
      unstub(keys);
    }
  });

  it('[3.2.2] falls back to SQL_POSTGRES_*, except the secret password', async () => {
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
      expect(options).toMatchObject({ host: 'db', database: 'app', user: 'app', schema: 'search' });
      expect(options.password).toBeUndefined();
      const empty = SearchPostgres.create('none').configure(SEARCH_POSTGRES_CONFIG).attach();
      vi.stubEnv('SQL_POSTGRES_HOST', undefined);
      config.$testReset();
      config.load({ sources: [envSource()] });
      await expect(empty.connect()).rejects.toBeInstanceOf(ConfigLoadError);
    } finally {
      unstub(keys);
    }
  });

  it('[3.2.3] another name reads SEARCH_POSTGRES_<NAME>_*, without the fallback', async () => {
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
      expect(options).toMatchObject({
        host: 'reports-db',
        database: 'reports',
        user: 'reports',
        schema: 'r',
      });
      expect(options.port).toBeUndefined();
      const missing = SearchPostgres.create('other').configure(SEARCH_POSTGRES_CONFIG).attach();
      vi.stubEnv('SQL_POSTGRES_HOST', 'db');
      await expect(missing.connect()).rejects.toBeInstanceOf(ConfigLoadError);
    } finally {
      unstub(keys);
      vi.stubEnv('SQL_POSTGRES_HOST', undefined);
    }
  });

  it("[3.2.4] pg's own variables are aliases, before the fallback", () => {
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
      expect(engine.$leyyo.options()).toMatchObject({
        host: 'pg-host',
        port: 5434,
        database: 'pg-db',
        user: 'pg-user',
      });
    } finally {
      unstub(keys);
    }
  });

  it('[3.2.5] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchPostgresConfig)[] = ['schema', 'timeoutMs'];
    expect(fields.filter((f) => registry.has(SearchPostgresConfig, sealed, f))).toEqual(['schema']);
  });
});
