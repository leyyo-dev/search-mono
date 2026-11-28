import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { cache } from '@leyyo/cache';
import { CacheRedis } from '@leyyo/cache-redis';
import { searches } from '@leyyo/search';
import { SearchRedis } from '@leyyo/search-redis';
import { testMatch, testTool } from '@leyyo/core/testing';

/** A server nobody listens on. */
const NOWHERE = 'redis://127.0.0.1:1';

// The servers that are not single ones: a Redis Cluster node (ly-redis-cluster) and Twemproxy
// (ly-twemproxy); each test runs when its URL is set.
const env = testTool.envOf('CACHE_REDIS');
const clusterUrl = env['clusterUrl'];
const proxyUrl = env['proxyUrl'];

const NOT_SINGLE = 'leyyo.cache.redis.not-single-server';

afterEach(() => {
  vi.restoreAllMocks();
  searches.$testReset();
  cache.$testReset();
});

describe('a cache connection set up as a cluster or a proxy', () => {
  test('[search-t325] one set up with .cluster() and the same url and prefix stops connect before anything connects', async () => {
    CacheRedis.create('cluster').configure({ url: NOWHERE, prefix: 'svc' }).cluster().attach();
    const connect = vi.spyOn(CacheRedis.prototype, 'connect');
    const engine = SearchRedis.create().configure({ url: NOWHERE, prefix: 'svc' }).attach();
    await assert.rejects(
      engine.connect(),
      testMatch.error({
        code: NOT_SINGLE,
        params: { area: 'search', connection: 'main', topology: 'cluster', cache: 'cluster' },
      }),
    );
    assert.equal(connect.mock.calls.length, 0);
    assert.equal(engine.isConnected, false);
  });

  test('[search-t326] one set up with .proxy() and the same url and prefix stops connect before anything connects', async () => {
    CacheRedis.create('proxy').configure({ url: NOWHERE, prefix: 'svc' }).proxy().attach();
    const connect = vi.spyOn(CacheRedis.prototype, 'connect');
    const engine = SearchRedis.create().configure({ url: NOWHERE, prefix: 'svc' }).attach();
    await assert.rejects(
      engine.connect(),
      testMatch.error({
        code: NOT_SINGLE,
        params: { area: 'search', topology: 'proxy', cache: 'proxy' },
      }),
    );
    assert.equal(connect.mock.calls.length, 0);
  });

  test('[search-t327] one with another prefix is not shared, so it is no error', async () => {
    CacheRedis.create('cluster').configure({ url: NOWHERE, prefix: 'cache' }).cluster().attach();
    const connect = vi.spyOn(CacheRedis.prototype, 'connect').mockResolvedValue();
    const engine = SearchRedis.create().configure({ url: NOWHERE, prefix: 'svc' }).attach();
    // Its own connection is asked first by its probe (the stub leaves the probe closed, so its
    // client is not there yet).
    await assert.rejects(engine.connect(), testMatch.error({ code: 'leyyo.cache.not-open' }));
    assert.equal(connect.mock.calls.length, 1);
  });
});

describe('the server is not a single one', { timeout: 30_000 }, () => {
  test.skipIf(clusterUrl === undefined)(
    '[search-t328] a Redis Cluster node stops connect with a developer error',
    async () => {
      const engine = SearchRedis.create('cluster')
        .configure({ url: clusterUrl ?? '' })
        .attach();
      await assert.rejects(
        engine.connect(),
        testMatch.error({
          code: NOT_SINGLE,
          params: { area: 'search', connection: 'cluster', topology: 'cluster' },
        }),
      );
      assert.equal(engine.isConnected, false);
      assert.equal(engine.connection, undefined);
    },
  );

  test.skipIf(proxyUrl === undefined)(
    '[search-t329] a proxy stops connect with a developer error',
    async () => {
      const engine = SearchRedis.create('proxy')
        .configure({ url: proxyUrl ?? '' })
        .attach();
      await assert.rejects(
        engine.connect(),
        testMatch.error({
          code: NOT_SINGLE,
          params: { area: 'search', connection: 'proxy', topology: 'proxy' },
        }),
      );
      assert.equal(engine.isConnected, false);
      assert.equal(engine.connection, undefined);
    },
  );

  test.skipIf(clusterUrl === undefined)(
    '[search-t330] a shared cache connection on a cluster node, set up without .cluster(), fails its own open and stops connect',
    async () => {
      const root = CacheRedis.create('plain')
        .configure({ url: clusterUrl ?? '' })
        .attach();
      const engine = SearchRedis.create()
        .configure({ url: clusterUrl ?? '' })
        .attach();
      try {
        await assert.rejects(
          engine.connect(),
          testMatch.error({
            code: 'leyyo.cache.redis.wrong-topology',
            params: { cache: 'plain', server: 'cluster' },
          }),
        );
        assert.equal(engine.connection, undefined);
        // The shared connection found out itself, before it opened.
        assert.equal(root.isConnected, false);
      } finally {
        await root.close();
      }
    },
  );
});
