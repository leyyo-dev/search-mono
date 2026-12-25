import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, envSource, registry, Sealed, logger } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { CacheRedis } from '@leyyo/cache-redis';
import { ErrorReply, SocketClosedUnexpectedlyError } from '@leyyo/cache-redis/sdk';
import {
  SearchAuthenticationError,
  SearchEngineError,
  SearchQueryError,
  SearchQuotaError,
  SearchTimeoutError,
  SearchUnavailableError,
  searches,
  type SearchFacets,
} from '@leyyo/search';
import { searchKeys, searchSuite } from '@leyyo/search-testing';
import { SEARCH_REDIS_CONFIG, SearchRedis, SearchRedisConfig } from '@leyyo/search-redis';
import { vitestKit } from '@leyyo/test/vitest';
import { FrozenProxy } from './frozen-proxy.ts';

// Runs when SEARCH_REDIS_URL names a Redis 8 (or Redis Stack); skipped otherwise. The URL is a
// secret of the config, so it does not fall back to CACHE_REDIS_URL.
const env = testTool.envOf('SEARCH_REDIS');
const url = env['url'];

/** A server nobody listens on. */
const NOWHERE = 'redis://127.0.0.1:1';

/** An attached engine on the server of the tests, with keys of its own. */
const attach = (name: string, keyPrefix = `st${String(process.pid)}:`): SearchRedis =>
  SearchRedis.create(name)
    .configure({ url: url ?? '', keyPrefix })
    .attach();

/** The keys of the configs, cleared for the config tests. */
const KEYS = ['URL', 'PREFIX', 'KEY_PREFIX', 'TIMEOUT_MS', 'EAGER'];

describe.skipIf(url === undefined)('the shared suite on Redis', () => {
  vitestKit.useRealRun({
    package: '@leyyo/search-redis',
    target: 'Redis 8 (redis:8)',
    kind: 'container',
  });
  searchSuite(2, {
    attach: (name) => attach(name),
    gaps: {
      '19.6':
        "RediSearch wildcard patterns (w'...') match no literal backslash after a fixed prefix; the value is escaped, so it stays inside its condition",
      '19.7':
        'RediSearch finds no prefix or infix ending in an escaped backslash ({*c\\\\*}); the value is escaped, so it stays inside its condition',
    },
  });
});

describe('Redis', { timeout: 60_000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
    searches.$testReset();
    cache.$testReset();
  });

  test('[search-t306] a server that cannot be reached stops connect', async () => {
    const engine = SearchRedis.create('missing')
      .configure({ url: NOWHERE })
      .native({ socket: { reconnectStrategy: false } })
      .attach();
    await assert.rejects(engine.connect(), SearchUnavailableError);
    assert.equal(engine.isConnected, false);
    assert.equal(engine.connection, undefined);
  });

  test.skipIf(url === undefined)(
    '[search-t307] a write to a missing index fails instead of writing keys',
    async () => {
      const engine = attach('no-index');
      await engine.connect();
      const index = `leyyo_none_${String(process.pid)}`;
      engine.define(index, { fields: { title: 'text' } });
      await assert.rejects(engine.upsert(index, [{ id: 'a', title: 'x' }]), SearchQueryError);
      await assert.rejects(engine.get(index, ['a']), SearchQueryError);
      await assert.rejects(engine.delete(index, ['a']), SearchQueryError);
      testMatch.same(await engine.native.keys(`st${String(process.pid)}:${index}:*`), []);
      await engine.close();
    },
  );

  test.skipIf(url === undefined)(
    '[search-t308] keeps keywords whole and case-sensitive, escapes them, and filters arrays of numbers and texts',
    async () => {
      const engine = attach('tags');
      await engine.connect();
      const index = `leyyo_tags_${String(process.pid)}`;
      await engine.ensureIndex(index, {
        fields: {
          title: { type: 'text', isArray: true },
          code: 'keyword',
          scores: { type: 'number', isArray: true },
        },
      });
      try {
        await engine.upsert(index, [
          { id: 'a', title: ['harbor', 'night sky'], code: 'a, b-c {x}|y', scores: [1, 5] },
          { id: 'b', title: ['harbor'], code: 'A, B-C {X}|Y', scores: [3] },
        ]);
        const byCode = await engine.search(index, {
          where: [{ name: 'code', op: 'eq', values: ['a, b-c {x}|y'] }],
        });
        testMatch.same(
          byCode.items.map((d) => d.id),
          ['a'],
        );
        const byScores = await engine.search(index, {
          where: [{ name: 'scores', op: 'includes', values: [1, 5] }],
        });
        testMatch.same(byScores.items, [
          { id: 'a', title: ['harbor', 'night sky'], code: 'a, b-c {x}|y', scores: [1, 5] },
        ]);
        testMatch.same(
          (await engine.search(index, { query: 'sky' })).items.map((d) => d.id),
          ['a'],
        );
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t309] adds new fields to an index, and refuses a field of another type',
    async () => {
      const engine = attach('alter');
      await engine.connect();
      const index = `leyyo_alter_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { title: 'text', rank: 'number' } });
      try {
        await engine.upsert(index, [{ id: 'a', title: 'one', rank: 1, lang: 'en' }]);
        await engine.ensureIndex(index, {
          fields: { title: 'text', rank: 'number', lang: 'keyword' },
        });
        // Documents written before FT.ALTER are indexed again in the background; a new write
        // is indexed at once.
        await engine.upsert(index, [{ id: 'a', title: 'one', rank: 1, lang: 'en' }]);
        const found = await engine.search(index, {
          where: [{ name: 'lang', op: 'eq', values: ['en'] }],
        });
        testMatch.same(
          found.items.map((d) => d.id),
          ['a'],
        );
        await assert.rejects(
          engine.ensureIndex(index, { fields: { title: 'text', rank: 'keyword' } }),
          SearchQueryError,
        );
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t310] a one-letter last word matches as a whole word',
    async () => {
      const engine = attach('short');
      await engine.connect();
      const index = `leyyo_short_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { title: 'text' } });
      try {
        await engine.upsert(index, [
          { id: 'a', title: 'plan b' },
          { id: 'b', title: 'plan backup' },
        ]);
        testMatch.same(
          (await engine.search(index, { query: 'plan b' })).items.map((d) => d.id),
          ['a'],
        );
        testMatch.same(
          (await engine.search(index, { query: 'plan ba' })).items.map((d) => d.id),
          ['b'],
        );
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  test('[search-t417] the index declares only the id and the fields of the spec; undeclared fields are never indexed', async () => {
    /** The protected method of the driver this test calls on a fake client. */
    interface Driver {
      makeIndex(native: unknown, index: string, shape: unknown): Promise<void>;
    }
    const sent: string[][] = [];
    const client = {
      sendCommand: (command: string[]) => {
        sent.push(command);
        return Promise.resolve('OK');
      },
    };
    const engine = SearchRedis.create('schema')
      .configure({ url: NOWHERE })
      .attach() as unknown as Driver;
    await engine.makeIndex(client, 'docs', {
      fields: { title: { type: 'text', isArray: false, weight: 1 } },
      synonyms: [],
    });
    const command = sent[0] ?? [];
    const paths = command.slice(command.indexOf('SCHEMA') + 1).filter((w) => w.startsWith('$.'));
    testMatch.same(paths, ['$.id', '$.title']);
  });

  test('[search-t432] a new or altered index is ready once the engine has scanned its keys', async () => {
    /** The protected methods of the driver this test calls on a fake client. */
    interface Driver {
      makeIndex(native: unknown, index: string, shape: unknown): Promise<void>;
      updateIndex(native: unknown, index: string, shape: unknown): Promise<void>;
    }
    const sent: string[] = [];
    let scans = 0;
    const client = {
      sendCommand: (command: string[]) => {
        const name = command[0] ?? '';
        sent.push(name);
        if (name !== 'FT.INFO') {
          scans = 2;
          return Promise.resolve('OK');
        }
        scans -= 1;
        return Promise.resolve({
          attributes: [{ attribute: 'title', type: 'TEXT' }],
          indexing: scans >= 0 ? 1 : 0,
        });
      },
    };
    const engine = SearchRedis.create('scanned')
      .configure({ url: NOWHERE })
      .attach() as unknown as Driver;
    const text = { type: 'text', isArray: false, weight: 1 };
    await engine.makeIndex(client, 'docs', { fields: { title: text }, synonyms: [] });
    // Asked until the background scan of FT.CREATE is over.
    testMatch.same(sent, ['FT.CREATE', 'FT.INFO', 'FT.INFO', 'FT.INFO']);
    sent.length = 0;
    await engine.updateIndex(client, 'docs', { fields: { title: text, body: text }, synonyms: [] });
    testMatch.same(sent, ['FT.INFO', 'FT.ALTER', 'FT.INFO', 'FT.INFO', 'FT.INFO']);
    sent.length = 0;
    // Nothing to add: no scan to wait for.
    await engine.updateIndex(client, 'docs', { fields: { title: text }, synonyms: [] });
    testMatch.same(sent, ['FT.INFO']);
  });

  test.skipIf(url === undefined)(
    '[search-t433] a document written right after its index was made is found at once, also while other keys fill the server',
    async () => {
      const engine = attach('fresh');
      await engine.connect();
      const client = engine.native as unknown as {
        sendCommand(args: readonly string[]): Promise<unknown>;
      };
      // Keys of no index: the scan of a new index walks them too, which is when a search missed.
      const fillers = Array.from(
        { length: 300 },
        (_, i) => `st${String(process.pid)}:leyyo_fill:${String(i)}`,
      );
      await Promise.all(fillers.map((k) => client.sendCommand(['SET', k, 'x', 'EX', '120'])));
      try {
        for (let round = 0; round < 40; round += 1) {
          const index = `leyyo_fresh_${String(process.pid)}_${String(round)}`;
          await engine.ensureIndex(index, { fields: { name: 'text' }, typos: true });
          try {
            await engine.upsert(index, [{ id: 't1', name: 'Lighthouse keeper' }]);
            const found = await engine.search(index, { query: 'lighthoose keeper' });
            testMatch.same(
              found.items.map((d) => d.id),
              ['t1'],
            );
          } finally {
            await engine.dropIndex(index);
          }
        }
      } finally {
        await client.sendCommand(['UNLINK', ...fillers]);
        await engine.close();
      }
    },
  );

  test('[search-t311] shares an attached cache connection with the same url, prefix and options', async () => {
    const root = CacheRedis.create('app').configure({ url: NOWHERE }).attach();
    const opened = vi.spyOn(root, 'connect').mockResolvedValue();
    // The key prefix and the timeout are the engine's own fields: they don't keep it from sharing.
    const shared = SearchRedis.create('shared')
      .configure({ url: NOWHERE, keyPrefix: 'docs:', timeoutMs: 5000 })
      .attach();
    // Shared: the root is opened (the stub leaves it closed, so its client is not there yet).
    await assert.rejects(shared.connect(), testMatch.error({ code: 'leyyo.cache.not-open' }));
    assert.equal(opened.mock.calls.length, 1);
    assert.equal(root.isConnected, false);
    // Another prefix of the cache, or other options of node-redis: a connection of its own, whose
    // server its probe asks first (the stub stops it there).
    const own = vi.spyOn(CacheRedis.prototype, 'connect').mockResolvedValue();
    const other = SearchRedis.create('other').configure({ url: NOWHERE, prefix: 'other' }).attach();
    await assert.rejects(other.connect(), testMatch.error({ code: 'leyyo.cache.not-open' }));
    const native = SearchRedis.create('native')
      .configure({ url: NOWHERE })
      .native({ name: 'search' })
      .attach();
    await assert.rejects(native.connect(), testMatch.error({ code: 'leyyo.cache.not-open' }));
    assert.equal(own.mock.calls.length, 2);
    const connections = own.mock.contexts as CacheRedis[];
    assert.ok(!connections.includes(root));
    testMatch.like(connections[1]?.$leyyo.library, { name: 'search' });
    assert.equal(opened.mock.calls.length, 1);
  });

  test('[search-t374] an eager root cache connection is still shared: when it opens is no connection parameter', async () => {
    // A variable, not a literal: the installed @leyyo/cache does not declare `eager` yet.
    const eagerRoot = { url: NOWHERE, eager: true };
    const root = CacheRedis.create('app').configure(eagerRoot).attach();
    const opened = vi.spyOn(root, 'connect').mockResolvedValue();
    const own = vi.spyOn(CacheRedis.prototype, 'connect');
    const shared = SearchRedis.create('shared').configure({ url: NOWHERE }).attach();
    // Shared: the root is opened (the stub leaves it closed, so its client is not there yet).
    await assert.rejects(shared.connect(), testMatch.error({ code: 'leyyo.cache.not-open' }));
    assert.equal(opened.mock.calls.length, 1);
    assert.equal(own.mock.calls.length, 0);
  });

  test('[search-t312] several matching cache connections stop connect with a developer error', async () => {
    CacheRedis.create('one').configure({ url: NOWHERE }).attach();
    CacheRedis.create('two').configure({ url: NOWHERE }).attach();
    const engine = SearchRedis.create().configure({ url: NOWHERE }).attach();
    await assert.rejects(
      engine.connect(),
      testMatch.error({ code: 'leyyo.search.ambiguous-share' }),
    );
  });

  test.skipIf(url === undefined)(
    '[search-t313] synonyms of a second ensureIndex apply in place; the last word stays a prefix',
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
    '[search-t456] an index that keeps the language it was made with says so in a warning',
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

  test.skipIf(url === undefined)(
    '[search-t460] an index of the application is refused and never dropped with its keys',
    async () => {
      const engine = attach('foreign');
      await engine.connect();
      const index = `leyyo_foreign_${String(process.pid)}`;
      const name = `st${String(process.pid)}:${index}`;
      const command = (...parts: string[]): Promise<unknown> => engine.native.sendCommand(parts);
      try {
        await command('HSET', `${name}:1`, 'title', 'kept');
        await command(
          'FT.CREATE',
          name,
          'ON',
          'HASH',
          'PREFIX',
          '1',
          `${name}:`,
          'SCHEMA',
          'title',
          'TEXT',
        );
        assert.equal(await engine.hasIndex(index), false);
        const error = await testTool.rejectionOf(
          engine.ensureIndex(index, { fields: { title: 'text' } }),
        );
        assert.ok(error instanceof SearchQueryError);
        testMatch.like(error.params, { index, reason: 'not-a-search-index' });
        await engine.dropIndex(index);
        assert.equal(await command('HGET', `${name}:1`, 'title'), 'kept');
      } finally {
        await command('FT.DROPINDEX', name, 'DD').catch(() => undefined);
        await engine.close();
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t464] a command without an answer fails after its own time limit, and the connection is replaced',
    async () => {
      const proxy = await FrozenProxy.start(url ?? '');
      const index = `leyyo_frozen_${String(process.pid)}`;
      const engine = SearchRedis.create('frozen')
        .configure({
          url: proxy.through(url ?? ''),
          keyPrefix: `st${String(process.pid)}:`,
          commandTimeoutMs: 300,
          timeoutMs: 10_000,
        })
        .attach();
      try {
        await engine.connect();
        await engine.ensureIndex(index, { fields: { title: 'text' } });
        await engine.upsert(index, [{ id: 'a', title: 'harbor' }]);
        proxy.freeze();
        for (const call of [
          () => engine.search(index, { query: 'harbor' }),
          () => engine.upsert(index, [{ id: 'b', title: 'x' }]),
          () => engine.delete(index, ['b']),
          () => engine.ping(),
        ]) {
          const startedAt = Date.now();
          const error = await testTool.rejectionOf(call());
          assert.ok(error instanceof SearchTimeoutError);
          testMatch.like(error.params, { reason: 'no-answer', timeoutMs: 300 });
          assert.ok(Date.now() - startedAt < 3000);
        }
        // The cache connection swaps its client once a command of its own ran out of its time (2 s).
        await vi.waitFor(
          async () => {
            assert.equal((await engine.search(index, { query: 'harbor' })).total, 1);
          },
          { timeout: 10_000, interval: 200 },
        );
      } finally {
        await engine.dropIndex(index);
        await engine.close();
        await proxy.stop();
      }
    },
    30_000,
  );
});

describe('config', () => {
  beforeAll(() => {
    // The keys of the machine never reach these tests.
    searchKeys.hide(['SEARCH_REDIS', 'CACHE_REDIS', 'SEARCH_REDIS_REPORTS'], KEYS);
  });

  afterEach(() => {
    searches.$testReset();
    cache.$testReset();
    config.$testReset();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  test('[search-t314] the main name reads SEARCH_REDIS_*', () => {
    searchKeys.runWith(
      {
        SEARCH_REDIS_URL: 'redis://search:6379',
        SEARCH_REDIS_PREFIX: 'svc',
        SEARCH_REDIS_KEY_PREFIX: 'docs:',
        SEARCH_REDIS_TIMEOUT_MS: '2000',
      },
      () => {
        const engine = SearchRedis.create().configure(SEARCH_REDIS_CONFIG).attach();
        config.load({ sources: [envSource()] });
        testMatch.like(engine.$leyyo.options(), {
          url: 'redis://search:6379',
          prefix: 'svc',
          keyPrefix: 'docs:',
          timeoutMs: 2000,
        });
      },
    );
  });

  test('[search-t315] falls back to CACHE_REDIS_*, except the secret URL', () => {
    searchKeys.runWith(
      {
        CACHE_REDIS_URL: 'redis://not-read:6379',
        CACHE_REDIS_PREFIX: 'svc',
        SEARCH_REDIS_URL: 'redis://search:6379',
      },
      () => {
        const engine = SearchRedis.create().configure(SEARCH_REDIS_CONFIG).attach();
        config.load({ sources: [envSource()] });
        testMatch.like(engine.$leyyo.options(), {
          url: 'redis://search:6379',
          prefix: 'svc',
        });
      },
    );
  });

  test('[search-t371] reads CACHE_REDIS_EAGER through the fallback when SEARCH_REDIS_EAGER is unset; its own key wins', () => {
    searchKeys.runWith(
      { SEARCH_REDIS_URL: 'redis://search:6379', CACHE_REDIS_EAGER: 'true' },
      () => {
        const engine = SearchRedis.create().configure(SEARCH_REDIS_CONFIG).attach();
        config.load({ sources: [envSource()] });
        assert.equal(engine.$leyyo.options().eager, true);
        assert.equal(engine.$leyyo.isEager(), true);
      },
    );
    searches.$testReset();
    cache.$testReset();
    config.$testReset();
    searchKeys.runWith(
      {
        SEARCH_REDIS_URL: 'redis://search:6379',
        CACHE_REDIS_EAGER: 'true',
        SEARCH_REDIS_EAGER: 'false',
      },
      () => {
        const engine = SearchRedis.create().configure(SEARCH_REDIS_CONFIG).attach();
        config.load({ sources: [envSource()] });
        assert.equal(engine.$leyyo.options().eager, false);
        assert.equal(engine.$leyyo.isEager(), false);
      },
    );
  });

  test('[search-t316] another name reads SEARCH_REDIS_<NAME>_*, without the fallback', () => {
    searchKeys.runWith(
      {
        SEARCH_REDIS_REPORTS_URL: 'redis://reports:6379',
        SEARCH_REDIS_REPORTS_KEY_PREFIX: 'reports:',
        CACHE_REDIS_PREFIX: 'not-read',
      },
      () => {
        const engine = SearchRedis.create('reports').configure(SEARCH_REDIS_CONFIG).attach();
        config.load({ sources: [envSource()] });
        const options = engine.$leyyo.options();
        testMatch.like(options, { url: 'redis://reports:6379', keyPrefix: 'reports:' });
        assert.equal(options.prefix, undefined);
      },
    );
  });

  test('[search-t317] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchRedisConfig)[] = ['keyPrefix', 'timeoutMs'];
    testMatch.same(
      fields.filter((f) => registry.has(SearchRedisConfig, sealed, f)),
      ['keyPrefix'],
    );
  });
});

describe('errors of node-redis', () => {
  /** An error of node-redis's class `kind`: its name stays `Error`, only its class tells it. */
  const ofClass = (kind: string): Error =>
    Object.defineProperty(new Error(kind), 'constructor', { value: { name: kind } });

  test('[search-t483] a facet value named like a key of Object.prototype keeps its count', async () => {
    /** The private method of the driver this test calls. */
    interface Driver {
      _facetsOf(...args: unknown[]): Promise<SearchFacets>;
    }
    const engine = SearchRedis.create('facets').configure({ url: 'redis://127.0.0.1:1' }).attach();
    const reply = {
      results: [
        { extra_attributes: { tag: '__proto__', n: '3' } },
        { extra_attributes: { tag: 'constructor', n: '2' } },
      ],
    };
    const native = { sendCommand: () => Promise.resolve(reply) };
    const query = { facets: ['tag'], shape: { fields: { tag: { type: 'keyword' } } } };
    const facets = await (engine as unknown as Driver)._facetsOf(native, 'docs', '*', query);
    assert.deepEqual(Object.entries(facets['tag'] ?? {}), [
      ['__proto__', 3],
      ['constructor', 2],
    ]);
  });

  test('[search-t318] a command timeout is SearchTimeoutError, a broken socket SearchUnavailableError, refused credentials SearchAuthenticationError', () => {
    const engine = SearchRedis.create('errors').configure({ url: 'redis://127.0.0.1:1' }).attach();
    assert.ok(engine.mapError(ofClass('TimeoutError')) instanceof SearchTimeoutError);
    assert.ok(
      engine.mapError(new SocketClosedUnexpectedlyError()) instanceof SearchUnavailableError,
    );
    assert.ok(engine.mapError(ofClass('ConnectionTimeoutError')) instanceof SearchUnavailableError);
    assert.ok(
      engine.mapError(new Error('WRONGPASS invalid username-password pair')) instanceof
        SearchAuthenticationError,
    );
  });

  test('[search-t319] only a network code is SearchUnavailableError; a Node.js ERR_* code is a mistake', () => {
    const engine = SearchRedis.create('codes').configure({ url: NOWHERE }).attach();
    const withCode = (code: string): Error => Object.assign(new Error(code), { code });
    for (const code of ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE']) {
      assert.ok(engine.mapError(withCode(code)) instanceof SearchUnavailableError);
    }
    for (const code of ['ERR_INVALID_ARG_TYPE', 'ERR_OUT_OF_RANGE', 'ENOENT']) {
      const mapped = engine.mapError(withCode(code));
      assert.ok(mapped instanceof SearchEngineError);
      assert.ok(!(mapped instanceof SearchUnavailableError));
    }
  });

  test('[search-t320] a failed pipeline is classified by its first failed reply', () => {
    const engine = SearchRedis.create('pipeline').configure({ url: NOWHERE }).attach();
    const pipeline = (...replies: unknown[]): Error =>
      Object.assign(ofClass('MultiErrorReply'), { replies });
    assert.ok(
      engine.mapError(pipeline('OK', new ErrorReply('OOM command not allowed'))) instanceof
        SearchQuotaError,
    );
    assert.ok(
      engine.mapError(pipeline(new ErrorReply('NOPERM no rights'))) instanceof
        SearchAuthenticationError,
    );
    assert.ok(
      engine.mapError(pipeline(new ErrorReply('ERR unknown index'))) instanceof SearchQueryError,
    );
  });
});

describe.skipIf(url === undefined)('a client that opens after the timeout', () => {
  vitestKit.useRealRun({
    package: '@leyyo/search-redis',
    target: 'Redis 8 (redis:8)',
    kind: 'container',
  });
  afterEach(() => {
    searches.$testReset();
    cache.$testReset();
  });

  test('[search-t321] shut closes the client it is given, never the live connection', async () => {
    const engine = attach('late');
    await engine.connect();
    const live = engine.connection;
    // What a connect that timed out does when its open arrives: the base passes the late client.
    const driver = engine as unknown as {
      open(): Promise<{ readonly isOpen: boolean }>;
      shut(native: unknown): Promise<void>;
    };
    const late = await driver.open();
    await driver.shut(late);
    assert.equal(late.isOpen, false);
    assert.equal(engine.connection, live);
    assert.equal(engine.native.isOpen, true);
    assert.equal(await engine.hasIndex('leyyo_late'), false);
    await engine.close();
  });
});

describe.skipIf(url === undefined)('a shared cache connection that replaces its client', () => {
  vitestKit.useRealRun({
    package: '@leyyo/search-redis',
    target: 'Redis 8 (redis:8)',
    kind: 'container',
  });
  afterEach(() => {
    searches.$testReset();
    cache.$testReset();
  });

  test('[search-t322] calls and the ping use the new client, never the closed one', async () => {
    const root = CacheRedis.create('app')
      .configure({ url: url ?? '' })
      .attach();
    await root.connect();
    const engine = attach('replaced');
    await engine.connect();
    try {
      assert.equal(engine.connection, root);
      const before = root.native;
      // What a cache command that ran out of its time does: a new client, the old one closed.
      (root as unknown as { commandTimedOut(op: string): void }).commandTimedOut('get');
      await vi.waitFor(
        () => {
          assert.notEqual(root.native, before);
          assert.equal(before.isOpen, false);
        },
        { timeout: 5000 },
      );
      assert.equal(engine.native, root.native);
      assert.equal(engine.connection, root);
      await engine.ping();
      assert.equal(await engine.hasIndex('leyyo_replaced'), false);
    } finally {
      await engine.close();
      await root.close();
    }
  });
});

describe.skipIf(url === undefined)(
  'results the query engine cut or fanned out',
  { timeout: 60_000 },
  () => {
    vitestKit.useRealRun({
      package: '@leyyo/search-redis',
      target: 'Redis 8 (redis:8)',
      kind: 'container',
    });
    afterEach(() => {
      vi.restoreAllMocks();
      searches.$testReset();
      cache.$testReset();
    });

    test('[search-t323] a result the query engine cut at its timeout fails instead of coming back short', async () => {
      const engine = attach('cut');
      await engine.connect();
      const index = `leyyo_cut_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { title: 'text' } });
      try {
        await engine.upsert(index, [{ id: 'a', title: 'alpha' }]);
        const client = engine.native as unknown as {
          sendCommand(args: readonly string[]): Promise<unknown>;
        };
        const send = client.sendCommand.bind(client);
        vi.spyOn(client, 'sendCommand').mockImplementation(async (args: readonly string[]) => {
          const reply = await send(args);
          return args[0] === 'FT.SEARCH'
            ? { ...(reply as object), warning: ['Timeout limit was reached'] }
            : reply;
        });
        const error = await testTool.rejectionOf(engine.search(index, { query: 'alpha' }));
        assert.ok(error instanceof SearchTimeoutError);
        testMatch.like(error.params, { reason: 'partial-result' });
        vi.restoreAllMocks();
        assert.equal((await engine.search(index, { query: 'alpha' })).total, 1);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    });

    test('[search-t324] the values of an array facet are counted a few at a time', async () => {
      const engine = attach('fan');
      await engine.connect();
      const index = `leyyo_fan_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { tags: { type: 'keyword', isArray: true } } });
      try {
        const tags = Array.from({ length: 40 }, (_, i) => `t${String(i)}`);
        await engine.upsert(index, [{ id: 'a', tags }]);
        const client = engine.native as unknown as {
          sendCommand(args: readonly string[]): Promise<unknown>;
        };
        const send = client.sendCommand.bind(client);
        let running = 0;
        let most = 0;
        vi.spyOn(client, 'sendCommand').mockImplementation(async (args: readonly string[]) => {
          running += 1;
          most = Math.max(most, running);
          try {
            return await send(args);
          } finally {
            running -= 1;
          }
        });
        const found = await engine.search(index, { facets: ['tags'] });
        assert.equal(Object.keys(found.facets?.['tags'] ?? {}).length, 40);
        assert.ok(most <= 18, String(most));
      } finally {
        vi.restoreAllMocks();
        await engine.dropIndex(index);
        await engine.close();
      }
    });
  },
);
