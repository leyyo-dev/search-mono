import { afterEach, describe, test, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { strict as assert } from 'node:assert';
import { config, ConfigLoadError, envSource, registry, Sealed } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  SearchEngineError,
  SearchQueryError,
  SearchTimeoutError,
  SearchUnavailableError,
  searches,
  type SearchFacets,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search-testing';
import {
  SEARCH_MANTICORE_CONFIG,
  SearchManticore,
  SearchManticoreConfig,
} from '@leyyo/search-manticore';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a server when SEARCH_MANTICORE_URL is set; skipped otherwise.
const env = testTool.envOf('SEARCH_MANTICORE');
const url = env['url'];

/** An attached engine on the server of the tests. */
const attach = (name: string): SearchManticore =>
  SearchManticore.create(name)
    .configure({ url: url ?? '' })
    .attach();

describe.skipIf(url === undefined)('the shared suite on Manticore Search', () => {
  vitestKit.useRealRun({
    package: '@leyyo/search-manticore',
    target: 'Manticore Search (manticoresearch/manticore:latest)',
    kind: 'container',
  });
  searchSuite(2, { attach });
});

describe('Manticore Search', { timeout: 60_000 }, () => {
  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t416] two ascending keys and the id fit the five sort keys of Manticore, each with its missing column', () => {
    /** The private method of the driver this test calls. */
    interface Driver {
      _sortOf(query: unknown): { columns: string[]; orderBy: string[] };
    }
    const engine = SearchManticore.create('sorts')
      .configure({ url: 'http://127.0.0.1:1' })
      .attach() as unknown as Driver;
    const sort = engine._sortOf({
      orderBy: [
        { name: 'lang', direction: 'asc' },
        { name: 'year', direction: 'asc' },
        { name: 'id', direction: 'asc' },
      ],
    });
    assert.equal(sort.columns.length, 2);
    assert.equal(sort.orderBy.length, 5);
  });

  test('[search-t221] a server that cannot be reached stops connect', async () => {
    const engine = SearchManticore.create('missing')
      .configure({ url: 'http://127.0.0.1:1' })
      .native({ timeout: 1000 })
      .attach();
    await assert.rejects(engine.connect(), SearchUnavailableError);
    assert.equal(engine.isConnected, false);
  });

  test('[search-t420] an ok answer that is no JSON fails as SearchEngineError of its own, never a wrapped SyntaxError', async () => {
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (c: Buffer) => (body += c.toString()));
      request.on('end', () => {
        // A page of a proxy in front of the engine.
        const isPing = body.includes('SHOW VERSION');
        response.writeHead(200, { 'content-type': isPing ? 'application/json' : 'text/html' });
        response.end(isPing ? '[{"data":[]}]' : '<html>secret page');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const engine = SearchManticore.create('no-json')
      .configure({ url: `http://127.0.0.1:${String(port)}` })
      .attach();
    try {
      await engine.connect();
      const error = await testTool.rejectionOf(engine.hasIndex('docs'));
      assert.ok(error instanceof SearchEngineError);
      // Made here, not wrapped from the SyntaxError, whose message holds a part of the body.
      testMatch.same(error.params, {
        connection: 'no-json',
        driver: 'manticore',
        op: 'has-index',
        reason: 'no-json',
      });
    } finally {
      await engine.close();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test.skipIf(url === undefined)(
    '[search-t222] keeps quotes, backslashes and the case of keywords and ids exact',
    async () => {
      const engine = attach('quoting');
      await engine.connect();
      const index = `leyyo_quote_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, {
          fields: { title: 'text', code: 'keyword', rank: 'number' },
        });
        const odd = 'it\'s \\ "q" \n ç 😀';
        await engine.upsert(index, [
          { id: 'a', title: `harbor ${odd}`, code: odd, rank: 0.1234567, note: odd },
          { id: 'A', title: 'harbor', code: 'EN', rank: 16777217 },
          { id: 'b', title: 'harbor', code: 'en', rank: 2 },
        ]);
        testMatch.same(await engine.get(index, ['a']), [
          { id: 'a', title: `harbor ${odd}`, code: odd, rank: 0.1234567, note: odd },
        ]);
        const ids = async (...where: Parameters<typeof engine.search>[1][]): Promise<string[]> =>
          (await engine.search(index, where[0])).items.map((d) => d.id);
        testMatch.same(await ids({ where: [{ name: 'code', op: 'eq', values: [odd] }] }), ['a']);
        testMatch.same(await ids({ where: [{ name: 'code', op: 'eq', values: ['en'] }] }), ['b']);
        testMatch.same(await ids({ where: [{ name: 'id', op: 'eq', values: ['a'] }] }), ['a']);
        testMatch.same(await ids({ where: [{ name: 'rank', op: 'eq', values: [16777217] }] }), [
          'A',
        ]);
        testMatch.same(await ids({ where: [{ name: 'rank', op: 'eq', values: [0.1234567] }] }), [
          'a',
        ]);
        testMatch.same(await ids({ orderBy: [{ name: 'code', direction: 'asc' }] }), [
          'A',
          'b',
          'a',
        ]);
        testMatch.same(await ids({ query: "it's HARBOR" }), ['a']);
        testMatch.same(
          await ids({ query: 'harbor', orderBy: [{ name: 'id', direction: 'asc' }] }),
          ['A', 'a', 'b'],
        );
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t223] a document without a field meets the negations and sorts last',
    async () => {
      const engine = attach('missing-fields');
      await engine.connect();
      const index = `leyyo_missing_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, {
          fields: { title: 'text', lang: 'keyword', year: 'number', isDraft: 'boolean' },
        });
        await engine.upsert(index, [
          { id: 'a', lang: 'en', year: 2020, isDraft: false },
          { id: 'b', title: 'only a title' },
          { id: 'c', lang: 'tr', year: 0, isDraft: true },
        ]);
        const ids = async (...where: Parameters<typeof engine.search>[1][]): Promise<string[]> =>
          (await engine.search(index, where[0])).items.map((d) => d.id);
        testMatch.same(await ids({ where: [{ name: 'year', op: 'lt', values: [10] }] }), ['c']);
        testMatch.same(await ids({ where: [{ name: 'isDraft', op: 'eq', values: [false] }] }), [
          'a',
        ]);
        testMatch.same(await ids({ where: [{ name: 'lang', op: 'not-eq', values: ['en'] }] }), [
          'b',
          'c',
        ]);
        testMatch.same(await ids({ where: [{ name: 'year', op: 'not-in', values: [0] }] }), [
          'a',
          'b',
        ]);
        testMatch.same(await ids({ orderBy: [{ name: 'year', direction: 'asc' }] }), [
          'c',
          'a',
          'b',
        ]);
        testMatch.same(await ids({ orderBy: [{ name: 'lang', direction: 'desc' }] }), [
          'c',
          'a',
          'b',
        ]);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t224] a write to a missing index fails instead of making it',
    async () => {
      const engine = attach('no-index');
      await engine.connect();
      const index = `leyyo_absent_${String(process.pid)}`;
      engine.define(index, { fields: { title: 'text' } });
      try {
        await assert.rejects(engine.upsert(index, [{ id: 'a', title: 'x' }]), SearchQueryError);
        await assert.rejects(engine.get(index, ['a']), SearchQueryError);
        await assert.rejects(engine.delete(index, ['a']), SearchQueryError);
        assert.equal(await engine.hasIndex(index), false);
      } finally {
        await engine.close();
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t225] synonyms of a second ensureIndex apply in place; the last word stays a prefix',
    async () => {
      const engine = attach('same');
      await engine.connect();
      const index = `leyyo_same_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { name: 'text' } });
      const found = async (query: string): Promise<string[]> =>
        (await engine.search(index, { query })).items.map((d) => d.id).sort();
      try {
        await engine.upsert(index, [
          { id: 's1', name: 'Red sofa' },
          { id: 's2', name: 'Blue couch' },
        ]);
        testMatch.same(await found('couch'), ['s2']);
        await engine.ensureIndex(index, {
          fields: { name: 'text' },
          synonyms: [['sofa', 'couch']],
        });
        testMatch.same(await found('couch'), ['s1', 's2']);
        testMatch.same(await found('red couch'), ['s1']);
        testMatch.same(await found('blue cou'), ['s2']);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t441] typos turned on by a second ensureIndex: searches work, documents written again match them',
    async () => {
      const engine = attach('typos-later');
      await engine.connect();
      const index = `leyyo_typos_${String(process.pid)}`;
      const found = async (query: string): Promise<string[]> =>
        (await engine.search(index, { query })).items.map((d) => d.id).sort();
      try {
        await engine.ensureIndex(index, { fields: { name: 'text' }, language: 'en' });
        await engine.upsert(index, [
          { id: 'a', name: 'harbor running' },
          { id: 'b', name: 'harbor lights' },
        ]);
        const spec = { fields: { name: 'text' }, language: 'en', typos: true } as const;
        await engine.ensureIndex(index, spec);
        // What was written before stays found, by its words and their stems.
        testMatch.same(await found('harbor'), ['a', 'b']);
        testMatch.same(await found('runs harbor'), ['a']);
        await engine.upsert(index, [{ id: 'a', name: 'harbor running' }]);
        testMatch.same(await found('harbar running'), ['a']);
        // A table that has the infixes is left as it is.
        await engine.ensureIndex(index, spec);
        testMatch.same(await found('harbar running'), ['a']);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  test('[search-t442] a second ensureIndex adds missing infixes only, and keeps the language of the table', async () => {
    const statements: string[] = [];
    let settings = 'min_prefix_len = 1\nmorphology = stem_en';
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (c: Buffer) => (body += c.toString()));
      request.on('end', () => {
        statements.push(body);
        const data = body.startsWith('SHOW TABLES')
          ? [{ Table: 'docs', Type: 'rt' }]
          : body.startsWith('DESCRIBE')
            ? ['name', '_key', '_src', '_doc'].map((f) => ({ Field: f, Type: 'text' }))
            : body.endsWith(' SETTINGS')
              ? [{ Variable_name: 'settings', Value: settings }]
              : body.includes('COUNT(*)')
                ? [{ n: 2 }]
                : [];
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify([{ data }]));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const engine = SearchManticore.create('altered')
      .configure({ url: `http://127.0.0.1:${String(port)}` })
      .attach();
    const altered = (): string[] => statements.filter((s) => s.startsWith('ALTER'));
    try {
      await engine.connect();
      await engine.ensureIndex('docs', { fields: { name: 'text' }, language: 'tr', typos: true });
      testMatch.same(altered(), ["ALTER TABLE `docs` min_infix_len='2'"]);
      settings = 'min_prefix_len = 1\nmin_infix_len = 3';
      await engine.ensureIndex('docs', { fields: { name: 'text' }, typos: true });
      settings = 'min_prefix_len = 1';
      await engine.ensureIndex('docs', { fields: { name: 'text' } });
      assert.equal(altered().length, 1);
    } finally {
      await engine.close();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test.skipIf(url === undefined)(
    '[search-t457] a table of the application is no index: it is refused and never dropped',
    async () => {
      const engine = attach('foreign');
      await engine.connect();
      const index = `leyyo_foreign_${String(process.pid)}`;
      const sql = (statement: string): Promise<unknown> =>
        engine.native.utils.sql(statement, { rawResponse: true });
      await sql(`CREATE TABLE ${index} (title text)`);
      try {
        await sql(`INSERT INTO ${index} (id, title) VALUES (1, 'kept')`);
        assert.equal(await engine.hasIndex(index), false);
        const error = await testTool.rejectionOf(
          engine.ensureIndex(index, { fields: { title: 'text' } }),
        );
        assert.ok(error instanceof SearchQueryError);
        testMatch.like(error.params, { index, reason: 'not-a-search-index' });
        await engine.dropIndex(index);
        assert.match(JSON.stringify(await sql(`SELECT * FROM ${index}`)), /kept/);
      } finally {
        await sql(`DROP TABLE IF EXISTS ${index}`);
        await engine.close();
      }
    },
  );
});

describe('config', () => {
  afterEach(() => {
    searches.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[search-t226] reads SEARCH_MANTICORE_*, and SEARCH_MANTICORE_<NAME>_* for a named engine', () => {
    vi.stubEnv('SEARCH_MANTICORE_URL', 'https://manticore:9308');
    vi.stubEnv('SEARCH_MANTICORE_USERNAME', 'user');
    vi.stubEnv('SEARCH_MANTICORE_PASSWORD', 'secret');
    vi.stubEnv('SEARCH_MANTICORE_TOKEN', 'token');
    vi.stubEnv('SEARCH_MANTICORE_TIMEOUT_MS', '5000');
    vi.stubEnv('SEARCH_MANTICORE_DOCS_URL', 'https://docs:9308');
    const main = SearchManticore.create().configure(SEARCH_MANTICORE_CONFIG).attach();
    const docs = SearchManticore.create('docs').configure(SEARCH_MANTICORE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(main.$leyyo.options(), {
      url: 'https://manticore:9308',
      username: 'user',
      password: 'secret',
      token: 'token',
      timeoutMs: 5000,
    });
    testMatch.like(docs.$leyyo.options(), { url: 'https://docs:9308' });
  });

  test('[search-t227] a missing config stops connect with the config error', async () => {
    vi.stubEnv('SEARCH_MANTICORE_URL', undefined);
    const engine = SearchManticore.create().configure(SEARCH_MANTICORE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await assert.rejects(engine.connect(), ConfigLoadError);
  });

  test('[search-t228] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchManticoreConfig)[] = [
      'url',
      'username',
      'password',
      'token',
      'timeoutMs',
      'insecure',
    ];
    testMatch.same(
      fields.filter((f) => registry.has(SearchManticoreConfig, sealed, f)),
      ['url', 'username', 'password', 'token', 'insecure'],
    );
  });
});

describe('errors without a server', () => {
  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t482] a facet value named like a key of Object.prototype keeps its count', async () => {
    /** The private method of the driver this test calls. */
    interface Driver {
      _facetsOf(...args: unknown[]): Promise<SearchFacets>;
    }
    const engine = SearchManticore.create('facets')
      .configure({ url: 'http://127.0.0.1:1' })
      .attach();
    const hex = (value: string): string => Buffer.from(value).toString('hex');
    const data = [
      { v: hex('__proto__'), n: 3 },
      { v: hex('constructor'), n: 2 },
    ];
    const text = JSON.stringify([{ data }]);
    const native = { client: { callApi: () => Promise.resolve({ response: { text } }) } };
    const query = { facets: ['tag'], shape: { fields: { tag: { type: 'keyword' } } } };
    const facets = await (engine as unknown as Driver)._facetsOf(native, 'docs', query, []);
    assert.deepEqual(Object.entries(facets['tag'] ?? {}), [
      ['__proto__', 3],
      ['constructor', 2],
    ]);
  });

  test('[search-t229] a request without an answer: a timeout fails the call, a broken network is unavailable', () => {
    const engine = SearchManticore.create().configure({ url: 'https://manticore:9308' }).attach();
    const failed = (error: object): object => ({ error });
    const timedOut = Object.assign(new Error('Timeout of 60000ms exceeded'), {
      code: 'ECONNABORTED',
      timeout: 60_000,
    });
    assert.ok(engine.mapError(failed(timedOut)) instanceof SearchTimeoutError);
    const refused = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
    assert.ok(engine.mapError(failed(refused)) instanceof SearchUnavailableError);
    assert.ok(engine.mapError(failed(new Error('bad'))) instanceof SearchEngineError);
    assert.ok(engine.mapError({ status: 502, error: refused }) instanceof SearchUnavailableError);
    assert.ok(engine.mapError({ status: 500, error: new Error('x') }) instanceof SearchEngineError);
  });
});
