import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { config, envSource, registry, Sealed } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { CacheRedis, ErrorReply, SocketClosedUnexpectedlyError } from '@leyyo/cache-redis';
import {
  SearchAuthenticationError,
  SearchEngineError,
  SearchQueryError,
  SearchQuotaError,
  SearchTimeoutError,
  SearchUnavailableError,
  searches,
} from '@leyyo/search';
import { searchKeys, searchSuite } from '@leyyo/search/testing';
import { SEARCH_REDIS_CONFIG, SearchRedis, SearchRedisConfig } from '@leyyo/search-redis';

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
const KEYS = ['URL', 'PREFIX', 'KEY_PREFIX', 'TIMEOUT_MS'];

describe.skipIf(url === undefined)('[2] the shared suite on Redis', () => {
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

describe('[3.1] Redis', { timeout: 60_000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
    searches.$testReset();
    cache.$testReset();
  });

  it('[3.1.1] a server that cannot be reached stops connect', async () => {
    const engine = SearchRedis.create('missing')
      .configure({ url: NOWHERE })
      .native({ socket: { reconnectStrategy: false } })
      .attach();
    await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
    expect(engine.isConnected).toBe(false);
    expect(engine.connection).toBeUndefined();
  });

  it.skipIf(url === undefined)(
    '[3.1.2] a write to a missing index fails instead of writing keys',
    async () => {
      const engine = attach('no-index');
      await engine.connect();
      const index = `leyyo_none_${String(process.pid)}`;
      engine.define(index, { fields: { title: 'text' } });
      await expect(engine.upsert(index, [{ id: 'a', title: 'x' }])).rejects.toThrow(
        SearchQueryError,
      );
      await expect(engine.get(index, ['a'])).rejects.toThrow(SearchQueryError);
      await expect(engine.delete(index, ['a'])).rejects.toThrow(SearchQueryError);
      expect(await engine.native.keys(`st${String(process.pid)}:${index}:*`)).toEqual([]);
      await engine.close();
    },
  );

  it.skipIf(url === undefined)(
    '[3.1.3] keeps keywords whole and case-sensitive, escapes them, and filters arrays of numbers and texts',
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
        expect(byCode.items.map((d) => d.id)).toEqual(['a']);
        const byScores = await engine.search(index, {
          where: [{ name: 'scores', op: 'includes', values: [1, 5] }],
        });
        expect(byScores.items).toEqual([
          { id: 'a', title: ['harbor', 'night sky'], code: 'a, b-c {x}|y', scores: [1, 5] },
        ]);
        expect((await engine.search(index, { query: 'sky' })).items.map((d) => d.id)).toEqual([
          'a',
        ]);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  it.skipIf(url === undefined)(
    '[3.1.4] adds new fields to an index, and refuses a field of another type',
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
        expect(found.items.map((d) => d.id)).toEqual(['a']);
        await expect(
          engine.ensureIndex(index, { fields: { title: 'text', rank: 'keyword' } }),
        ).rejects.toThrow(SearchQueryError);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  it.skipIf(url === undefined)(
    '[3.1.5] a one-letter last word matches as a whole word',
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
        expect((await engine.search(index, { query: 'plan b' })).items.map((d) => d.id)).toEqual([
          'a',
        ]);
        expect((await engine.search(index, { query: 'plan ba' })).items.map((d) => d.id)).toEqual([
          'b',
        ]);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  it('[3.1.6] shares an attached cache connection with the same url, prefix and options', async () => {
    const root = CacheRedis.create('app').configure({ url: NOWHERE }).attach();
    const opened = vi.spyOn(root, 'connect').mockResolvedValue();
    // The key prefix and the timeout are the engine's own fields: they don't keep it from sharing.
    const shared = SearchRedis.create('shared')
      .configure({ url: NOWHERE, keyPrefix: 'docs:', timeoutMs: 5000 })
      .attach();
    // Shared: the root is opened (the stub leaves it closed, so its client is not there yet).
    await expect(shared.connect()).rejects.toMatchObject({ code: 'leyyo.cache.not-open' });
    expect(opened).toHaveBeenCalledOnce();
    expect(root.isConnected).toBe(false);
    // Another prefix of the cache, or other options of node-redis: a connection of its own, whose
    // server its probe asks first (the stub stops it there).
    const own = vi.spyOn(CacheRedis.prototype, 'connect').mockResolvedValue();
    const other = SearchRedis.create('other').configure({ url: NOWHERE, prefix: 'other' }).attach();
    await expect(other.connect()).rejects.toMatchObject({ code: 'leyyo.cache.not-open' });
    const native = SearchRedis.create('native')
      .configure({ url: NOWHERE })
      .native({ name: 'search' })
      .attach();
    await expect(native.connect()).rejects.toMatchObject({ code: 'leyyo.cache.not-open' });
    expect(own).toHaveBeenCalledTimes(2);
    const connections = own.mock.contexts as CacheRedis[];
    expect(connections).not.toContain(root);
    expect(connections[1]?.$leyyo.library).toMatchObject({ name: 'search' });
    expect(opened).toHaveBeenCalledOnce();
  });

  it('[3.1.7] several matching cache connections stop connect with a developer error', async () => {
    CacheRedis.create('one').configure({ url: NOWHERE }).attach();
    CacheRedis.create('two').configure({ url: NOWHERE }).attach();
    const engine = SearchRedis.create().configure({ url: NOWHERE }).attach();
    await expect(engine.connect()).rejects.toMatchObject({ code: 'leyyo.search.ambiguous-share' });
  });

  it.skipIf(url === undefined)(
    '[3.1.8] synonyms of a second ensureIndex apply in place; the last word stays a prefix',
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
        expect(await found('couch')).toEqual(['s2']);
        await engine.ensureIndex(index, {
          fields: { name: 'text' },
          synonyms: [['sofa', 'couch']],
        });
        expect(await found('couch')).toEqual(['s1', 's2']);
        expect(await found('red couch')).toEqual(['s1']);
        expect(await found('blue cou')).toEqual(['s2']);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );
});

describe('[3.2] config', () => {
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

  it('[3.2.1] the main name reads SEARCH_REDIS_*', () => {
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
        expect(engine.$leyyo.options()).toMatchObject({
          url: 'redis://search:6379',
          prefix: 'svc',
          keyPrefix: 'docs:',
          timeoutMs: 2000,
        });
      },
    );
  });

  it('[3.2.2] falls back to CACHE_REDIS_*, except the secret URL', () => {
    searchKeys.runWith(
      {
        CACHE_REDIS_URL: 'redis://not-read:6379',
        CACHE_REDIS_PREFIX: 'svc',
        SEARCH_REDIS_URL: 'redis://search:6379',
      },
      () => {
        const engine = SearchRedis.create().configure(SEARCH_REDIS_CONFIG).attach();
        config.load({ sources: [envSource()] });
        expect(engine.$leyyo.options()).toMatchObject({
          url: 'redis://search:6379',
          prefix: 'svc',
        });
      },
    );
  });

  it('[3.2.3] another name reads SEARCH_REDIS_<NAME>_*, without the fallback', () => {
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
        expect(options).toMatchObject({ url: 'redis://reports:6379', keyPrefix: 'reports:' });
        expect(options.prefix).toBeUndefined();
      },
    );
  });

  it('[3.2.4] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchRedisConfig)[] = ['keyPrefix', 'timeoutMs'];
    expect(fields.filter((f) => registry.has(SearchRedisConfig, sealed, f))).toEqual(['keyPrefix']);
  });
});

describe('[3.3] errors of node-redis', () => {
  /** An error of node-redis's class `kind`: its name stays `Error`, only its class tells it. */
  const ofClass = (kind: string): Error =>
    Object.defineProperty(new Error(kind), 'constructor', { value: { name: kind } });

  it('[3.3.1] a command timeout is SearchTimeoutError, a broken socket SearchUnavailableError, refused credentials SearchAuthenticationError', () => {
    const engine = SearchRedis.create('errors').configure({ url: 'redis://127.0.0.1:1' }).attach();
    expect(engine.mapError(ofClass('TimeoutError'))).toBeInstanceOf(SearchTimeoutError);
    expect(engine.mapError(new SocketClosedUnexpectedlyError())).toBeInstanceOf(
      SearchUnavailableError,
    );
    expect(engine.mapError(ofClass('ConnectionTimeoutError'))).toBeInstanceOf(
      SearchUnavailableError,
    );
    expect(engine.mapError(new Error('WRONGPASS invalid username-password pair'))).toBeInstanceOf(
      SearchAuthenticationError,
    );
  });

  it('[3.3.2] only a network code is SearchUnavailableError; a Node.js ERR_* code is a mistake', () => {
    const engine = SearchRedis.create('codes').configure({ url: NOWHERE }).attach();
    const withCode = (code: string): Error => Object.assign(new Error(code), { code });
    for (const code of ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE']) {
      expect(engine.mapError(withCode(code))).toBeInstanceOf(SearchUnavailableError);
    }
    for (const code of ['ERR_INVALID_ARG_TYPE', 'ERR_OUT_OF_RANGE', 'ENOENT']) {
      const mapped = engine.mapError(withCode(code));
      expect(mapped).toBeInstanceOf(SearchEngineError);
      expect(mapped).not.toBeInstanceOf(SearchUnavailableError);
    }
  });

  it('[3.3.3] a failed pipeline is classified by its first failed reply', () => {
    const engine = SearchRedis.create('pipeline').configure({ url: NOWHERE }).attach();
    const pipeline = (...replies: unknown[]): Error =>
      Object.assign(ofClass('MultiErrorReply'), { replies });
    expect(
      engine.mapError(pipeline('OK', new ErrorReply('OOM command not allowed'))),
    ).toBeInstanceOf(SearchQuotaError);
    expect(engine.mapError(pipeline(new ErrorReply('NOPERM no rights')))).toBeInstanceOf(
      SearchAuthenticationError,
    );
    expect(engine.mapError(pipeline(new ErrorReply('ERR unknown index')))).toBeInstanceOf(
      SearchQueryError,
    );
  });
});

describe.skipIf(url === undefined)('[3.4] a client that opens after the timeout', () => {
  afterEach(() => {
    searches.$testReset();
    cache.$testReset();
  });

  it('[3.4.1] shut closes the client it is given, never the live connection', async () => {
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
    expect(late.isOpen).toBe(false);
    expect(engine.connection).toBe(live);
    expect(engine.native.isOpen).toBe(true);
    expect(await engine.hasIndex('leyyo_late')).toBe(false);
    await engine.close();
  });
});
