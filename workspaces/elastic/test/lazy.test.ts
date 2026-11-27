import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, testResets } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { SearchHost, searches } from '@leyyo/search';

/** Whether the client library was loaded, and how many clients it made. */
const library = vi.hoisted(() => ({ isLoaded: false, clients: 0 }));

// A stand-in of the Elasticsearch client that tells when it is loaded; no server is needed.
vi.mock('@elastic/elasticsearch', () => {
  library.isLoaded = true;
  class Client {
    constructor() {
      library.clients += 1;
    }
    info(): Promise<object> {
      return Promise.resolve({});
    }
    close(): Promise<void> {
      return Promise.resolve();
    }
  }
  class ResponseError {
    readonly meta = { statusCode: 500 };
  }
  return { Client, errors: { ResponseError } };
});

afterEach(async () => {
  connections.$testReset();
  searches.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

describe('an Elasticsearch engine opened on its first call', () => {
  test('[search-t366] the main entry and the start load no library, the open does; SEARCH_ELASTIC_EAGER opens at start; the client comes from /sdk', async () => {
    const { SEARCH_ELASTIC_CONFIG, SearchElastic } = await import('@leyyo/search-elastic');
    assert.equal(library.isLoaded, false);
    config.load({ sources: [testTool.source({ SEARCH_ELASTIC_NODES: 'http://localhost:9200' })] });
    const lazy = SearchElastic.create().configure(SEARCH_ELASTIC_CONFIG).attach();
    const host = new SearchHost();
    await host.connect();
    assert.equal(library.isLoaded, false);
    assert.equal(lazy.isConnected, false);
    await lazy.connect();
    assert.equal(library.isLoaded, true);
    assert.equal(library.clients, 1);
    await host.close();
    connections.$testReset();
    searches.$testReset();
    config.$testReset();
    config.load({
      sources: [
        testTool.source({
          SEARCH_ELASTIC_NODES: 'http://localhost:9200',
          SEARCH_ELASTIC_EAGER: 'true',
        }),
      ],
    });
    const eager = SearchElastic.create().configure(SEARCH_ELASTIC_CONFIG).attach();
    const again = new SearchHost();
    await again.connect();
    assert.equal(eager.$leyyo.isEager(), true);
    assert.equal(eager.isConnected, true);
    assert.equal(library.clients, 2);
    await again.close();
    const sdk = await import('@leyyo/search-elastic/sdk');
    assert.equal(typeof sdk.elasticsearch.Client, 'function');
  });
});
