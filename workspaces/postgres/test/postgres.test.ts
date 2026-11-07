import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { Token } from '@leyyo/core';
import {
  SearchAuthenticationError,
  SearchEngineError,
  SearchQueryError,
  SearchQuotaError,
  SearchUnavailableError,
  searches,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import { PostgresSearchEngine } from '@leyyo/search-postgres';
import { sqls, type SqlServerOptions } from '@leyyo/sql';
import { PostgresDatabase } from '@leyyo/sql-postgres';

// Runs against a real server when POSTGRES_SEARCH_URL is set
// (postgres://user:password@host:port/database); skipped otherwise.
const url = process.env['POSTGRES_SEARCH_URL'];

/** A server nobody listens on. */
const NOWHERE: SqlServerOptions = {
  host: '127.0.0.1',
  port: 1,
  database: 'x',
  user: 'x',
  password: 'x',
  connectTimeoutMs: 1000,
};

/** The options of `.sql(...)` from a connection URL. */
function optionsOf(value: string): SqlServerOptions {
  const parsed = new URL(value);
  return {
    host: parsed.hostname,
    ...(parsed.port === '' ? {} : { port: Number(parsed.port) }),
    database: parsed.pathname.slice(1),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
  };
}

/** A pg error of a SQLSTATE. */
const pgError = (code: string): Error => Object.assign(new Error('pg failed'), { code });

describe.skipIf(url === undefined)('[2] the shared suite on PostgreSQL', () => {
  const sql = PostgresDatabase.create('search-suite')
    .sql(url === undefined ? NOWHERE : optionsOf(url))
    .attach();

  // Registered before the suite's own afterAll, so it runs after it: the suite drops first.
  afterAll(async () => {
    await sql.close();
  });

  searchSuite(2, {
    attach: (name) => PostgresSearchEngine.create(name).database('search-suite').attach(),
  });
});

describe('[3.1] PostgreSQL', { timeout: 60_000 }, () => {
  afterEach(async () => {
    for (const database of sqls.list()) {
      await database.close();
    }
    searches.$testReset();
    sqls.$testReset();
  });

  /** A database on the server of the tests, and an open engine on it. */
  const open = async (
    schema?: string,
  ): Promise<{ sql: PostgresDatabase; engine: PostgresSearchEngine }> => {
    const sql = PostgresDatabase.create('pg')
      .sql(optionsOf(url ?? ''))
      .attach();
    const setup = PostgresSearchEngine.create('pg-search').database(sql);
    const engine = (schema === undefined ? setup : setup.postgres({ schema })).attach();
    await engine.connect();
    return { sql, engine };
  };

  it('[3.1.1] takes the database by its name, `default` without one, or itself', async () => {
    const main = PostgresDatabase.create().sql(NOWHERE).attach();
    const other = PostgresDatabase.create('other').sql(NOWHERE).attach();
    for (const setup of [
      PostgresSearchEngine.create('a'),
      PostgresSearchEngine.create('b').database('other'),
      PostgresSearchEngine.create('c').database(other),
    ]) {
      const engine = setup.attach();
      await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
      expect(engine.database).toBeUndefined();
    }
    expect(main.isConnected).toBe(false);
    const byToken = PostgresSearchEngine.create('d')
      .database(new Token<PostgresDatabase>('other-db'))
      .attach();
    await expect(byToken.connect()).rejects.toThrow();
  });

  it('[3.1.2] a missing database stops connect with a developer error', async () => {
    const engine = PostgresSearchEngine.create().database('missing').attach();
    await expect(engine.connect()).rejects.toMatchObject({ code: 'leyyo.sql.not-found' });
  });

  it('[3.1.3] maps the errors of pg through the mapping of @leyyo/sql-postgres', () => {
    const engine = PostgresSearchEngine.create().attach();
    // Before connect the database is not known: everything but the limits is SearchEngineError.
    expect(engine.mapError(pgError('42P01'))).toBeInstanceOf(SearchEngineError);
    expect(engine.mapError(pgError('53300'))).toBeInstanceOf(SearchQuotaError);
    (engine as unknown as { _resolved: PostgresDatabase })._resolved = PostgresDatabase.create('pg')
      .sql(NOWHERE)
      .attach();
    expect(engine.mapError(pgError('42P01'))).toBeInstanceOf(SearchQueryError);
    expect(engine.mapError(pgError('28P01'))).toBeInstanceOf(SearchAuthenticationError);
    expect(engine.mapError(pgError('54000'))).toBeInstanceOf(SearchQuotaError);
    expect(engine.mapError(pgError('40P01'))).toBeInstanceOf(SearchUnavailableError);
    expect(engine.mapError(pgError('ECONNREFUSED'))).toBeInstanceOf(SearchUnavailableError);
  });

  it.skipIf(url === undefined)(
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

  it.skipIf(url === undefined)(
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

  it.skipIf(url === undefined)(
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
          total: 2,
        });
        expect((await engine.search(index, { query: '!!!' })).total).toBe(2);
      } finally {
        await engine.dropIndex(index);
      }
    },
  );

  it.skipIf(url === undefined)('[3.1.7] keeps its tables in the schema it is given', async () => {
    const schema = `leyyo_search_${String(process.pid)}`;
    const sql = PostgresDatabase.create('schema')
      .sql(optionsOf(url ?? ''))
      .attach();
    await sql.connect();
    await sql.execute(`CREATE SCHEMA ${schema}`);
    try {
      const engine = PostgresSearchEngine.create('schema-search')
        .database(sql)
        .postgres({ schema })
        .attach();
      await engine.connect();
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
  });
});
