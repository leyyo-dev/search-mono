import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, DeveloperError, testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { SearchHost, searches, SearchUnavailableError } from '@leyyo/search';
import { SearchMemory } from '@leyyo/search/testing';
import { FakeEngine } from './fake.ts';

afterEach(async () => {
  connections.$testReset();
  searches.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

describe('an engine opened on its first call', () => {
  test('[search-t364] the options of an engine that opens later are read and checked at start', async () => {
    config.load({ sources: [testTool.source()] });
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
});

describe('an aborted open', () => {
  test('[search-t446] an open its caller aborts fails at once, so the next connect opens again; the late client is closed', async () => {
    const engine = FakeEngine.create('aborted').configure({}).attach();
    let release = (): void => undefined;
    engine.openGate = new Promise((resolve) => {
      release = resolve;
    });
    const controller = new AbortController();
    const connecting = engine.connect(controller.signal);
    // The open is on its way.
    await new Promise((resolve) => setTimeout(resolve, 1));
    controller.abort();
    await assert.rejects(connecting, SearchUnavailableError);
    engine.openGate = undefined;
    // Aborted before it begins: nothing is opened.
    await assert.rejects(engine.connect(controller.signal), SearchUnavailableError);
    assert.equal(engine.opened.length, 0);
    await engine.connect(new AbortController().signal);
    const live = engine.native;
    release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(engine.native, live);
    testMatch.same(
      engine.opened.map((c) => c.isClosed),
      [false, true],
    );
    await engine.close();
  });
});
