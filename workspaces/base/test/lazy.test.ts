import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, DeveloperError, testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { SearchHost, searches } from '@leyyo/search';
import { SearchMemory } from '@leyyo/search/testing';
import { FakeEngine } from './fake.ts';

afterEach(async () => {
  connections.$testReset();
  searches.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

describe('an engine opened on its first call', () => {
  test('[search-t364] stays idle at start, opens on its first call once for concurrent calls; a wrong config still stops the start', async () => {
    config.load({ sources: [testTool.source()] });
    const lazy = FakeEngine.create('lazy').configure({}).attach();
    let release: () => void = () => undefined;
    lazy.openGate = new Promise((resolve) => {
      release = resolve;
    });
    const host = new SearchHost();
    await host.connect();
    assert.equal(lazy.direction, 'outbound');
    assert.equal(lazy.$leyyo.isEager(), false);
    assert.equal(lazy.isConnected, false);
    assert.equal(lazy.opened.length, 0);
    assert.equal(connections.find('search', 'lazy')?.isIdle, true);
    assert.throws(() => lazy.native, testMatch.error({ code: 'leyyo.search.not-open' }));
    lazy.define('items', { fields: { title: 'text' } });
    // Two first calls at once share one open.
    const first = lazy.count('items');
    const second = lazy.count('items');
    release();
    testMatch.same(await Promise.all([first, second]), [0, 0]);
    assert.equal(lazy.opened.length, 1);
    assert.equal(lazy.isConnected, true);
    assert.equal(connections.find('search', 'lazy')?.isIdle, false);
    await host.close();
    connections.$testReset();
    searches.$testReset();
    // The options are read at start, also for an engine that opens later.
    FakeEngine.create('wrong').configure({ timeoutMs: -1 }).attach();
    const wrong = await testTool.rejectionOf(new SearchHost().connect());
    assert.ok(wrong instanceof DeveloperError);
    assert.throws(
      () => {
        throw wrong;
      },
      testMatch.error({ code: 'leyyo.search.invalid-timeout' }),
    );
    assert.equal(searches.get('wrong').isConnected, false);
  });

  test('[search-t365] eager, the memory default and SEARCH_EAGER decide what opens at start; the area key wins', async () => {
    config.load({ sources: [testTool.source()] });
    const eager = FakeEngine.create('eager').configure({ eager: true }).attach();
    const memory = SearchMemory.create('memory').configure({}).attach();
    const quiet = SearchMemory.create('quiet').configure({ eager: false }).attach();
    const host = new SearchHost();
    await host.connect();
    assert.equal(eager.isConnected, true);
    assert.equal(memory.isConnected, true);
    assert.equal(quiet.isConnected, false);
    await quiet.ping();
    assert.equal(quiet.isConnected, true);
    await host.close();
    connections.$testReset();
    searches.$testReset();
    config.$testReset();
    // SEARCH_EAGER=false wins over eager and the memory default ...
    config.load({ sources: [testTool.source({ SEARCH_EAGER: 'false' })] });
    const forced = FakeEngine.create('forced').configure({ eager: true }).attach();
    const plain = SearchMemory.create('plain').configure({}).attach();
    const off = new SearchHost();
    await off.connect();
    assert.equal(forced.isConnected, false);
    assert.equal(plain.isConnected, false);
    await off.close();
    connections.$testReset();
    searches.$testReset();
    config.$testReset();
    // ... and SEARCH_EAGER=true over an engine's own `eager: false`.
    config.load({ sources: [testTool.source({ SEARCH_EAGER: 'true' })] });
    const kept = FakeEngine.create('kept').configure({ eager: false }).attach();
    const on = new SearchHost();
    await on.connect();
    assert.equal(kept.isConnected, true);
    await on.close();
  });

  test('[search-t369] the health check of an idle optional engine is UP with connection idle and does not open it; once opened, it pings; an idle required one is opened by its check', async () => {
    const infra = testTool.infra();
    config.load({ sources: [testTool.source()] });
    const lazy = FakeEngine.create('lazy').configure({}).optional().attach();
    const needed = FakeEngine.create('needed').configure({}).attach();
    const host = new SearchHost();
    await host.connect();
    try {
      const check = infra.checks.get('search-lazy');
      assert.notEqual(check, undefined);
      const ping = vi.spyOn(lazy, 'ping');
      const idle = await check?.check(new AbortController().signal);
      assert.equal(ping.mock.calls.length, 0);
      testMatch.like(idle, { status: 'UP', details: { connection: 'idle' } });
      assert.equal(lazy.opened.length, 0);
      assert.equal(lazy.isConnected, false);
      assert.equal(connections.find('search', 'lazy')?.isIdle, true);
      // Opened by its first call, the check runs the engine's ping.
      lazy.define('items', { fields: { title: 'text' } });
      assert.equal(await lazy.count('items'), 0);
      assert.equal(lazy.opened.length, 1);
      await check?.check(new AbortController().signal);
      assert.equal(ping.mock.calls.length, 1);
      assert.equal(lazy.opened.length, 1);
      // A required engine left idle is opened by its check, so a server that is down reads DOWN.
      assert.equal(needed.isConnected, false);
      const neededCheck = infra.checks.get('search-needed');
      assert.ok(neededCheck !== undefined);
      // The check resolves (UP) with what the ping gives, nothing.
      assert.equal(await neededCheck.check(new AbortController().signal), undefined);
      assert.equal(needed.opened.length, 1);
      assert.equal(needed.isConnected, true);
    } finally {
      await host.close();
    }
  });
});
