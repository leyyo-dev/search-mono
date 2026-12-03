import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Config, config, connections, Field, testResets, type HookSet } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  SearchConnectionScopeItems,
  SearchHost,
  SearchSetup,
  searches,
  type SearchConnectionScope,
  type SearchHook,
  type SearchOptions,
  type SearchSettings,
} from '@leyyo/search';
import { SearchMemory } from '@leyyo/search/testing';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

afterEach(async () => {
  connections.$testReset();
  searches.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

@Config('search.test.ScopedMemoryConfig', { prefix: 'SEARCH_SCOPED_MEMORY', onDemand: true })
class ScopedMemoryConfig implements SearchOptions {
  @Field('leyyo.core.Integer')
  timeoutMs!: number;
}

/**
 * A memory engine with a config whose options ask for a client per request, as a driver that turns
 * its config's values (`toOptions`) might.
 */
class ScopedMemory extends SearchMemory {
  static scoped(name?: string): SearchSetup<ScopedMemory, SearchOptions, ScopedMemoryConfig> {
    return new SearchSetup<ScopedMemory, SearchOptions, ScopedMemoryConfig>(
      name,
      (settings, n, _library, hooks) => new ScopedMemory(n, settings, hooks),
      ScopedMemoryConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchOptions, ScopedMemoryConfig>,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super(name, settings, hooks);
  }

  protected override toOptions(values: SearchOptions): SearchOptions {
    return { timeoutMs: values.timeoutMs, connectionScope: 'request' };
  }
}

/** A memory engine that opens a client per request, as an edge driver would. */
class EdgeMemory extends SearchMemory {
  static edge(name?: string): SearchSetup<EdgeMemory, SearchOptions> {
    return new SearchSetup<EdgeMemory, SearchOptions>(
      name,
      (settings, n, _library, hooks) => new EdgeMemory(n, settings, hooks),
      undefined,
    );
  }

  protected override get connectionScopes(): readonly SearchConnectionScope[] {
    return ['process', 'request'];
  }
}

describe('connection scope', () => {
  test('[search-t378] an engine runs for the process; a driver without request refuses it at attach, or at start from a config; the lazy open stays', async () => {
    config.load({ sources: [testTool.source()] });
    const main = SearchMemory.create('main').configure({}).attach();
    const given = SearchMemory.create('given')
      .configure({ connectionScope: 'process', eager: false })
      .attach();
    assert.equal(main.connectionScope, 'process');
    assert.equal(given.connectionScope, 'process');
    // The scope does not change when an engine opens (dsr.3.8): read at start, opened on use.
    const host = new SearchHost();
    await host.connect();
    assert.equal(main.isConnected, true);
    assert.equal(given.isConnected, false);
    await given.ping();
    assert.equal(given.isConnected, true);
    await host.close();
    assert.equal(
      testTool.codeOf(() =>
        SearchMemory.create('edge').configure({ connectionScope: 'request' }).attach(),
      ),
      'leyyo.search.unsupported-scope',
    );

    connections.$testReset();
    searches.$testReset();
    config.$testReset();
    ScopedMemory.scoped().configure(ScopedMemoryConfig).attach();
    config.load({ sources: [testTool.source({ SEARCH_SCOPED_MEMORY_TIMEOUT_MS: '1000' })] });
    assert.equal(
      await testTool.rejectionCodeOf(new SearchHost().connect()),
      'leyyo.search.unsupported-scope',
    );
  });

  test('[search-t379] a driver that runs per request takes the request scope; every scope has a text', async () => {
    config.load({ sources: [testTool.source()] });
    const edge = EdgeMemory.edge('edge').configure({ connectionScope: 'request' }).attach();
    assert.equal(edge.connectionScope, 'request');
    const host = new SearchHost();
    await host.connect();
    assert.equal(edge.isConnected, false);
    await edge.ping();
    assert.equal(edge.isConnected, true);
    await host.close();

    // Never eager with the request scope, not even on a driver that is by default: `eager: true`
    // is refused at attach, `SEARCH_EAGER` at start.
    assert.equal(
      testTool.codeOf(() =>
        EdgeMemory.edge('eager').configure({ connectionScope: 'request', eager: true }).attach(),
      ),
      'leyyo.search.eager-request',
    );
    connections.$testReset();
    searches.$testReset();
    config.$testReset();
    EdgeMemory.edge('edge').configure({ connectionScope: 'request' }).attach();
    config.load({ sources: [testTool.source({ SEARCH_EAGER: 'true' }, 'env')] });
    assert.equal(
      await testTool.rejectionCodeOf(new SearchHost().connect()),
      'leyyo.search.eager-request',
    );

    const texts = (en as Record<string, Record<string, string> | undefined>)[
      'leyyo.search.SearchConnectionScope'
    ];
    testMatch.same(Object.keys(texts ?? {}).sort(), [...SearchConnectionScopeItems].sort());
  });
});
