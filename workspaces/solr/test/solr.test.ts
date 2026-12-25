import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  ConfigLoadError,
  envSource,
  provider,
  registry,
  Sealed,
  logger,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  SearchAuthenticationError,
  SearchEngineError,
  SearchQueryError,
  SearchQuotaError,
  SearchTimeoutError,
  SearchUnavailableError,
  searches,
  type SearchRequest,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search-testing';
import { AxiosProvider } from '@leyyo/http-axios';
import { SEARCH_SOLR_CONFIG, SearchSolr, SearchSolrConfig } from '@leyyo/search-solr';
import { vitestKit } from '@leyyo/test/vitest';
import { FakeSolrServer } from './fake-server.ts';

// The server tests run when SEARCH_SOLR_URL is set (SolrCloud, http://host:8983/solr); skipped
// otherwise.
const env = testTool.envOf('SEARCH_SOLR');
const url = env['url'];

/** An attached engine on the server of the tests. */
const attach = (name: string): SearchSolr =>
  SearchSolr.create(name)
    .configure({ url: url ?? '' })
    .attach();

describe.skipIf(url === undefined)('the shared suite on Solr', () => {
  vitestKit.useRealRun({
    package: '@leyyo/search-solr',
    target: 'Apache Solr 9 (solr:9)',
    kind: 'container',
  });
  beforeAll(() => {
    // Solr makes a collection slowly.
    AxiosProvider.create().client({ timeoutMs: 120_000 }).attach();
  });

  afterAll(() => {
    provider.$testClear('http-client');
  });

  searchSuite(2, { attach });
});

// Collections are made slowly, more so when every workspace runs at once.
describe('Solr', { timeout: 120_000 }, () => {
  beforeAll(() => {
    AxiosProvider.create().client({ timeoutMs: 120_000 }).attach();
  });

  afterAll(() => {
    provider.$testClear('http-client');
  });

  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t331] a server that cannot be reached stops connect', async () => {
    const engine = SearchSolr.create('missing')
      .configure({ url: 'http://127.0.0.1:1/solr', timeoutMs: 1000 })
      .attach();
    await assert.rejects(engine.connect(), SearchUnavailableError);
    assert.equal(engine.isConnected, false);
  });

  test.skipIf(url === undefined)(
    '[search-t332] escapes quotes, backslashes and the syntax of Lucene in queries and filters',
    async () => {
      const engine = attach('quoting');
      await engine.connect();
      const index = `leyyo_quote_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, {
          fields: { title: 'text', code: 'keyword', rank: 'number' },
        });
        const odd = 'say "hi" \\ (a OR b) AND c:d* [x TO y] -z';
        await engine.upsert(index, [
          { id: 'a', title: `harbor it's ${odd}`, code: odd, rank: -0.5, note: odd },
          { id: 'b', title: 'harbor town', code: 'EN', rank: 2 },
          { id: 'c', title: 'inland', code: 'en', rank: 16777217 },
        ]);
        testMatch.same(await engine.get(index, ['a']), [
          { id: 'a', title: `harbor it's ${odd}`, code: odd, rank: -0.5, note: odd },
        ]);
        const ids = async (request: SearchRequest): Promise<string[]> =>
          (await engine.search(index, request)).items.map((d) => d.id);
        testMatch.same(await ids({ where: [{ name: 'code', op: 'eq', values: [odd] }] }), ['a']);
        testMatch.same(await ids({ where: [{ name: 'code', op: 'in', values: ['en', odd] }] }), [
          'a',
          'c',
        ]);
        testMatch.same(await ids({ where: [{ name: 'rank', op: 'lt', values: [0] }] }), ['a']);
        testMatch.same(await ids({ where: [{ name: 'rank', op: 'eq', values: [16777217] }] }), [
          'c',
        ]);
        testMatch.same(await ids({ query: "it's HARBOR" }), ['a']);
        testMatch.same(await ids({ query: 'harbor (a OR' }), ['a']);
        testMatch.same((await ids({ query: '"harbor" -' })).sort(), ['a', 'b']);
        testMatch.same(await ids({ query: 'c:d*' }), ['a']);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t333] a write to a missing collection fails instead of making it',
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
    '[search-t334] the collection guesses no field: one it does not know is refused',
    async () => {
      const engine = attach('no-guess');
      await engine.connect();
      const index = `leyyo_guess_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, { fields: { title: 'text' } });
        await assert.rejects(
          engine.native.post(`${index}/update`, [{ id: 'a', guessed: 'x' }], {
            query: { commit: true },
          }),
          testMatch.error({ params: { status: 400 } }),
        );
        assert.equal(await engine.count(index), 0);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t335] a text field keeps its field type when the spec changes; typos match a single word',
    async () => {
      const engine = attach('settings');
      await engine.connect();
      const index = `leyyo_settings_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, { fields: { title: 'text' }, language: 'en' });
        await engine.ensureIndex(index, {
          fields: { title: { type: 'text', language: 'de' }, body: 'text' },
          language: 'fr',
          typos: true,
        });
        const response = await engine.native.get<{ fields?: { name: string; type: string }[] }>(
          `${index}/schema/fields`,
        );
        const types = Object.fromEntries((response.body.fields ?? []).map((f) => [f.name, f.type]));
        testMatch.like(types, { title: 'text_en', body: 'text_fr' });
        await engine.upsert(index, [{ id: 'a', title: 'Lighthouse' }]);
        const found = await engine.search(index, { query: 'lighthoose' });
        testMatch.same(
          found.items.map((i) => i.id),
          ['a'],
        );
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t455] an index that keeps the language it was made with says so in a warning',
    async () => {
      const engine = attach('kept');
      await engine.connect();
      const index = `leyyo_kept_${String(process.pid)}`;
      const lines = logger.$testCapture();
      try {
        await engine.ensureIndex(index, { fields: { title: 'text' }, language: 'en' });
        await engine.ensureIndex(index, { fields: { title: 'text' }, language: 'en' });
        testMatch.same(
          lines.filter((l) => l.level === 'warn'),
          [],
        );
        await engine.ensureIndex(index, { fields: { title: 'text' }, language: 'tr' });
        testMatch.like(
          lines.filter((l) => l.level === 'warn'),
          [
            {
              message: 'the index keeps the language it was made with; drop it and make it again',
              fields: { index, field: 'title', language: 'tr' },
            },
          ],
        );
      } finally {
        logger.$testReset();
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );
});

describe('Solr on a fake server', () => {
  let server: FakeSolrServer;

  beforeAll(() => {
    server = FakeSolrServer.create().client({ timeoutMs: 1000 }).attach();
  });

  afterAll(() => {
    provider.$testClear('http-client');
  });

  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t336] maps the HTTP status of an answer', async () => {
    const engine = SearchSolr.create('statuses')
      .configure({ url: 'https://solr:8983/solr' })
      .attach();
    await engine.connect();
    const cases: [number, typeof SearchQueryError][] = [
      [400, SearchQueryError],
      [404, SearchQueryError],
      [401, SearchAuthenticationError],
      [403, SearchAuthenticationError],
      [429, SearchQuotaError],
      [500, SearchEngineError],
      [503, SearchUnavailableError],
    ];
    for (const [status, cls] of cases) {
      server.next = { status, text: 'error' };
      await assert.rejects(engine.ping(), cls, String(status));
    }
  });

  test('[search-t337] sends no correlation id and asks the collections by the Collections API', async () => {
    const engine = SearchSolr.create('requests')
      .configure({ url: 'https://solr:8983/solr' })
      .attach();
    await engine.connect();
    assert.equal(await engine.hasIndex('docs'), false);
    const last = server.sent.at(-1);
    assert.equal(last?.url, 'https://solr:8983/solr/admin/collections?action=LIST');
    const headers = Object.keys(last.headers).map((k) => k.toLowerCase());
    assert.ok(!headers.includes('correlation-id'));
  });

  test('[search-t338] the credentials of the options win over those of .native(...)', async () => {
    const basic = SearchSolr.create('basic')
      .configure({ url: 'https://solr:8983/solr', username: 'user', password: 'secret' })
      .native({ tokenProvider: () => 'native', headers: { 'Request-Source': 'tests' } })
      .attach();
    await basic.connect();
    const sentBasic = server.sent.at(-1)?.headers ?? {};
    assert.equal(
      sentBasic['Authorization'] ?? sentBasic['authorization'],
      `Basic ${Buffer.from('user:secret').toString('base64')}`,
    );
    assert.equal(sentBasic['Request-Source'] ?? sentBasic['request-source'], 'tests');
    const bearer = SearchSolr.create('bearer')
      .configure({ url: 'https://solr:8983/solr', token: 'token' })
      .native({ basicAuth: { user: 'native', password: 'native' } })
      .attach();
    await bearer.connect();
    const sentBearer = server.sent.at(-1)?.headers ?? {};
    assert.equal(sentBearer['Authorization'] ?? sentBearer['authorization'], 'Bearer token');
  });

  test('[search-t339] a search that runs out of its time aborts its request', async () => {
    const engine = SearchSolr.create('hung')
      .configure({ url: 'https://solr:8983/solr', timeoutMs: 50 })
      .attach();
    await engine.connect();
    engine.define('docs', { fields: { title: 'text' } });
    server.hangs = /\/docs\/query/;
    try {
      await assert.rejects(engine.search('docs', { query: 'x' }), SearchTimeoutError);
      testMatch.same(server.aborted, ['https://solr:8983/solr/docs/query']);
    } finally {
      server.hangs = undefined;
    }
  });
});

describe('config', () => {
  afterEach(() => {
    searches.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[search-t340] reads SEARCH_SOLR_*, and SEARCH_SOLR_<NAME>_* for a named engine', () => {
    vi.stubEnv('SEARCH_SOLR_URL', 'https://solr:8983/solr');
    vi.stubEnv('SEARCH_SOLR_USERNAME', 'user');
    vi.stubEnv('SEARCH_SOLR_PASSWORD', 'secret');
    vi.stubEnv('SEARCH_SOLR_TOKEN', 'token');
    vi.stubEnv('SEARCH_SOLR_TIMEOUT_MS', '5000');
    vi.stubEnv('SEARCH_SOLR_DOCS_URL', 'https://docs:8983/solr');
    const main = SearchSolr.create().configure(SEARCH_SOLR_CONFIG).attach();
    const docs = SearchSolr.create('docs').configure(SEARCH_SOLR_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(main.$leyyo.options(), {
      url: 'https://solr:8983/solr',
      username: 'user',
      password: 'secret',
      token: 'token',
      timeoutMs: 5000,
    });
    testMatch.like(docs.$leyyo.options(), { url: 'https://docs:8983/solr' });
  });

  test('[search-t341] a missing config stops connect with the config error', async () => {
    vi.stubEnv('SEARCH_SOLR_URL', undefined);
    const engine = SearchSolr.create().configure(SEARCH_SOLR_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await assert.rejects(engine.connect(), ConfigLoadError);
  });

  test('[search-t342] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchSolrConfig)[] = [
      'url',
      'username',
      'password',
      'token',
      'timeoutMs',
      'insecure',
    ];
    testMatch.same(
      fields.filter((f) => registry.has(SearchSolrConfig, sealed, f)),
      ['url', 'username', 'password', 'token', 'insecure'],
    );
  });
});
