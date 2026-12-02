import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, provider, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { searches } from '@leyyo/search';
import { SEARCH_SOLR_CONFIG, SearchSolr } from '@leyyo/search-solr';
import { FakeSolrServer } from './fake-server.ts';

/** Loads a config of `environment` with `env`. */
function load(environment: string, env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source({ DEPLOY_ENV: environment, ...env })] });
}

// The HttpClient of @leyyo/http reports the url when the engine opens; the fake server answers.
describe('transport policy (common-1660)', () => {
  beforeAll(() => {
    FakeSolrServer.create().client({ timeoutMs: 1000 }).attach();
  });

  afterAll(() => {
    provider.$testClear('http-client');
  });

  afterEach(() => {
    searches.$testReset();
    config.$testReset();
    transportPolicy.$testReset();
  });

  test('[search-t398] off loopback an http:// url is refused when the engine opens in production; https and loopback go', async () => {
    load('production');
    const plain = SearchSolr.create()
      .configure({ url: 'http://solr.internal:8983/solr', username: 'u', password: 'p' })
      .attach();
    assert.equal(await testTool.rejectionCodeOf(plain.connect()), 'leyyo.core.transport.refused');
    await SearchSolr.create('tls').configure({ url: 'https://solr:8983/solr' }).attach().connect();
    await SearchSolr.create('local')
      .configure({ url: 'http://127.0.0.1:8983/solr' })
      .attach()
      .connect();
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[search-t399] an exception with a reason is accepted in production, from the options or SEARCH_SOLR_INSECURE_REASON', async () => {
    load('production', {
      SEARCH_SOLR_URL: 'http://solr.internal:8983/solr',
      SEARCH_SOLR_INSECURE_REASON: 'mTLS by the mesh',
    });
    await SearchSolr.create().configure(SEARCH_SOLR_CONFIG).attach().connect();
    await SearchSolr.create('docs')
      .configure({
        url: 'http://docs.internal:8983/solr',
        insecure: { reason: 'legacy server on a closed network' },
      })
      .attach()
      .connect();
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'http', tls: 'none', reason: 'mTLS by the mesh' },
      { kind: 'http', reason: 'legacy server on a closed network' },
    ]);
    const blank = SearchSolr.create('blank')
      .configure({ url: 'http://blank.internal:8983/solr', insecure: { reason: '' } })
      .attach();
    assert.equal(await testTool.rejectionCodeOf(blank.connect()), 'leyyo.core.transport.no-reason');
  });
});
