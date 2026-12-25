import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, ConfigLoadError, envSource, registry, Sealed, logger } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  SearchEngineError,
  SearchQueryError,
  SearchTimeoutError,
  SearchUnavailableError,
  searches,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search-testing';
import { Transport } from '@elastic/elasticsearch';
import { SEARCH_ELASTIC_CONFIG, SearchElastic, SearchElasticConfig } from '@leyyo/search-elastic';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a server when SEARCH_ELASTIC_NODES is set (`;` between the nodes, with
// SEARCH_ELASTIC_USERNAME and SEARCH_ELASTIC_PASSWORD for a server with security); skipped otherwise.
const env = testTool.envOf('SEARCH_ELASTIC');
const url = env['nodes'];
const username = env['username'];
const password = env['password'];
const server = {
  nodes: (url ?? '').split(';'),
  ...(username === undefined ? {} : { username }),
  ...(password === undefined ? {} : { password }),
};

describe.skipIf(url === undefined)('the shared suite on Elasticsearch', () => {
  vitestKit.useRealRun({
    package: '@leyyo/search-elastic',
    target: 'Elasticsearch 9.1.5 (elasticsearch:9.1.5)',
    kind: 'container',
  });
  searchSuite(2, {
    attach: (name) => SearchElastic.create(name).configure(server).attach(),
  });
});

// Writes wait for the server, which is slow when every workspace runs at once.
describe('Elasticsearch', { timeout: 60_000 }, () => {
  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t187] a server that cannot be reached stops connect', async () => {
    const engine = SearchElastic.create('missing')
      .configure({ nodes: ['http://127.0.0.1:1'] })
      .native({ maxRetries: 0, requestTimeout: 1000 })
      .attach();
    await assert.rejects(engine.connect(), SearchUnavailableError);
    assert.equal(engine.isConnected, false);
  });

  test.skipIf(url === undefined)(
    '[search-t188] maps the declared fields, keeps undeclared ones out of the mapping',
    async () => {
      const engine = SearchElastic.create('mapping').configure(server).attach();
      await engine.connect();
      const index = `leyyo_mapping_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, {
          fields: { title: 'text', at: 'date', tags: { type: 'keyword', isArray: true } },
        });
        await engine.upsert(index, [{ id: 'a', title: 'x', at: '2024-01-01T00:00:00.000Z', n: 1 }]);
        const mapping = await engine.native.indices.getMapping({ index });
        testMatch.same(mapping[index]?.mappings, {
          dynamic: 'false',
          properties: {
            id: { type: 'keyword' },
            title: { type: 'text' },
            at: { type: 'date', format: 'epoch_millis' },
            tags: { type: 'keyword' },
          },
        });
        const stored = await engine.native.get({ index, id: 'a' });
        testMatch.same(stored._source, { id: 'a', title: 'x', at: 1704067200000, n: 1 });
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t189] a write to an index that does not exist is SearchQueryError and makes none',
    async () => {
      const engine = SearchElastic.create('no-index').configure(server).attach();
      await engine.connect();
      const index = `leyyo_missing_${String(process.pid)}`;
      engine.define(index, { fields: { title: 'text' } });
      try {
        await assert.rejects(engine.upsert(index, [{ id: 'a', title: 'x' }]), SearchQueryError);
        await assert.rejects(engine.get(index, ['a']), SearchQueryError);
        await assert.rejects(engine.delete(index, ['a']), SearchQueryError);
        assert.equal(await engine.hasIndex(index), false);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t190] the words of a query may be spread over several text fields',
    async () => {
      const engine = SearchElastic.create('fields').configure(server).attach();
      await engine.connect();
      const index = `leyyo_fields_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, {
          fields: { title: 'text', notes: { type: 'text', isArray: true } },
        });
        await engine.upsert(index, [
          { id: 'a', title: 'Harbor', notes: ['town walls'] },
          { id: 'b', title: 'Harbor town' },
          { id: 'c', title: 'Inland', notes: ['no sea'] },
        ]);
        const ids = async (query: string): Promise<string[]> =>
          (await engine.search(index, { query })).items.map((d) => d.id).sort();
        testMatch.same(await ids('harbor wal'), ['a']);
        testMatch.same(await ids('HARBOR to'), ['a', 'b']);
        testMatch.same(await ids('harbor - town'), ['a', 'b']);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t191] a text field keeps its analyzer when the spec changes; typos match a single word',
    async () => {
      const engine = SearchElastic.create('settings').configure(server).attach();
      await engine.connect();
      const index = `leyyo_settings_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, { fields: { title: 'text' }, language: 'en' });
        await engine.ensureIndex(index, {
          fields: { title: { type: 'text', language: 'de' }, body: 'text' },
          language: 'fr',
          typos: true,
        });
        const mapping = await engine.native.indices.getMapping({ index });
        testMatch.like(mapping[index]?.mappings.properties, {
          title: { type: 'text', analyzer: 'english' },
          body: { type: 'text', analyzer: 'french' },
        });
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
    '[search-t453] an index that keeps the language it was made with says so in a warning',
    async () => {
      const engine = SearchElastic.create('kept').configure(server).attach();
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

describe('config', () => {
  afterEach(() => {
    searches.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[search-t192] reads SEARCH_ELASTIC_*, and SEARCH_ELASTIC_<NAME>_* for a named engine', () => {
    vi.stubEnv('SEARCH_ELASTIC_NODES', 'https://a:9200;https://b:9200');
    vi.stubEnv('SEARCH_ELASTIC_API_KEY', 'key');
    vi.stubEnv('SEARCH_ELASTIC_USERNAME', 'user');
    vi.stubEnv('SEARCH_ELASTIC_PASSWORD', 'secret');
    vi.stubEnv('SEARCH_ELASTIC_TIMEOUT_MS', '5000');
    vi.stubEnv('SEARCH_ELASTIC_DOCS_NODES', 'https://docs:9200');
    const main = SearchElastic.create().configure(SEARCH_ELASTIC_CONFIG).attach();
    const docs = SearchElastic.create('docs').configure(SEARCH_ELASTIC_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(main.$leyyo.options(), {
      nodes: ['https://a:9200', 'https://b:9200'],
      apiKey: 'key',
      username: 'user',
      password: 'secret',
      timeoutMs: 5000,
    });
    testMatch.like(docs.$leyyo.options(), { nodes: ['https://docs:9200'] });
  });

  test('[search-t193] a missing config stops connect with the config error', async () => {
    vi.stubEnv('SEARCH_ELASTIC_NODES', undefined);
    const engine = SearchElastic.create().configure(SEARCH_ELASTIC_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await assert.rejects(engine.connect(), ConfigLoadError);
  });

  test('[search-t194] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchElasticConfig)[] = [
      'nodes',
      'apiKey',
      'username',
      'password',
      'timeoutMs',
      'insecure',
    ];
    testMatch.same(
      fields.filter((f) => registry.has(SearchElasticConfig, sealed, f)),
      ['nodes', 'apiKey', 'username', 'password', 'insecure'],
    );
  });
});

describe('calls without a server', () => {
  afterEach(() => {
    searches.$testReset();
    vi.restoreAllMocks();
  });

  /** The answer of the transport for a body, as the client reads it. */
  const wrap = (body: unknown): unknown => body;

  /**
   * An open engine whose transport answers every request with `answer` of its path, without a
   * server; the options of each request are kept.
   */
  async function faked(
    answer: (path: string, options: { signal?: AbortSignal }) => Promise<unknown>,
    timeoutMs?: number,
  ): Promise<SearchElastic> {
    vi.spyOn(Transport.prototype, 'request').mockImplementation(
      (params: { path: string }, options?: { signal?: AbortSignal }) => {
        const pending = answer(params.path, options ?? {}).then(wrap);
        return Object.assign(pending, { abort: () => undefined });
      },
    );
    const engine = SearchElastic.create('faked')
      .configure({
        nodes: ['http://127.0.0.1:1'],
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      })
      .attach();
    await engine.connect();
    engine.define('items', { fields: { title: 'text' } });
    return engine;
  }

  test('[search-t195] a search whose answer misses failed shards fails instead of giving a short page', async () => {
    const hits = {
      total: { value: 1, relation: 'eq' },
      hits: [{ _id: 'a', _source: { id: 'a' } }],
    };
    const shards = (failed: number): object => ({
      total: 2,
      successful: 2 - failed,
      skipped: 0,
      failed,
    });
    let answer: object = { timed_out: false, _shards: shards(1), hits };
    const engine = await faked((path) =>
      Promise.resolve(path.endsWith('/_search') ? answer : { version: { number: '9.0.0' } }),
    );
    const error = await testTool.rejectionOf(engine.search('items', { query: 'x' }));
    assert.ok(error instanceof SearchEngineError);
    testMatch.like(error.params, { reason: 'shards-failed', failed: 1 });
    answer = { timed_out: true, _shards: shards(0), hits };
    await assert.rejects(engine.search('items', { query: 'x' }), SearchTimeoutError);
    answer = { timed_out: false, _shards: shards(0), hits };
    testMatch.same((await engine.search('items', { query: 'x' })).items, [{ id: 'a' }]);
  });

  test('[search-t196] a search that runs out of its time aborts its request', async () => {
    let signal: AbortSignal | undefined;
    const engine = await faked((path, options) => {
      if (!path.endsWith('/_search')) {
        return Promise.resolve({ version: { number: '9.0.0' } });
      }
      signal = options.signal;
      return new Promise(() => undefined);
    }, 50);
    await assert.rejects(engine.search('items', { query: 'x' }), SearchTimeoutError);
    assert.equal(signal?.aborted, true);
  });
});
