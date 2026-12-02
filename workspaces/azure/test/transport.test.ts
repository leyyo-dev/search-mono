import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { searches } from '@leyyo/search';
import { SEARCH_AZURE_CONFIG, SearchAzure } from '@leyyo/search-azure';

afterEach(() => {
  searches.$testReset();
  config.$testReset();
  transportPolicy.$testReset();
});

/** Loads a config of `environment` with `env`. */
function load(environment: string, env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source({ DEPLOY_ENV: environment, ...env })] });
}

describe('transport policy (common-1660)', () => {
  test('[search-t396] off loopback an http:// endpoint is refused at attach in production, allowInsecureConnection or not; https and loopback go', () => {
    load('production');
    assert.equal(
      testTool.codeOf(() =>
        SearchAzure.create()
          .configure({ endpoint: 'http://search.internal', apiKey: 'k' })
          .native({ allowInsecureConnection: true })
          .attach(),
      ),
      'leyyo.core.transport.refused',
    );
    searches.$testReset();
    SearchAzure.create()
      .configure({ endpoint: 'https://test.search.windows.net', apiKey: 'k' })
      .attach();
    searches.$testReset();
    SearchAzure.create()
      .configure({ endpoint: 'http://127.0.0.1:8080', apiKey: 'k' })
      .native({ allowInsecureConnection: true })
      .attach();
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[search-t397] an exception with a reason is accepted in production, from the options or SEARCH_AZURE_INSECURE_REASON', () => {
    load('production', {
      SEARCH_AZURE_ENDPOINT: 'http://search.internal',
      SEARCH_AZURE_API_KEY: 'k',
      SEARCH_AZURE_INSECURE_REASON: 'mTLS by the mesh',
    });
    SearchAzure.create().configure(SEARCH_AZURE_CONFIG).attach().$leyyo.options();
    SearchAzure.create('docs')
      .configure({
        endpoint: 'http://docs.internal',
        apiKey: 'k',
        insecure: { reason: 'legacy server on a closed network' },
      })
      .attach();
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'azure-search', name: 'main', tls: 'none', reason: 'mTLS by the mesh' },
      { kind: 'azure-search', name: 'docs', reason: 'legacy server on a closed network' },
    ]);
    assert.equal(
      testTool.codeOf(() =>
        SearchAzure.create('blank')
          .configure({ endpoint: 'http://docs.internal', apiKey: 'k', insecure: { reason: '' } })
          .attach(),
      ),
      'leyyo.core.transport.no-reason',
    );
  });
});
