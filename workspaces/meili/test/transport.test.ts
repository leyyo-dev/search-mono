import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { searches } from '@leyyo/search';
import { SEARCH_MEILI_CONFIG, SearchMeili } from '@leyyo/search-meili';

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
  test('[search-t392] off loopback an http:// url is refused at attach in production; https and loopback go', () => {
    load('production');
    assert.equal(
      testTool.codeOf(() =>
        SearchMeili.create().configure({ url: 'http://meili.internal:7700', apiKey: 'k' }).attach(),
      ),
      'leyyo.core.transport.refused',
    );
    searches.$testReset();
    SearchMeili.create().configure({ url: 'https://meili.internal:7700', apiKey: 'k' }).attach();
    searches.$testReset();
    SearchMeili.create().configure({ url: 'http://localhost:7700', apiKey: 'k' }).attach();
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[search-t393] an exception with a reason is accepted in production, from the options or SEARCH_MEILI_INSECURE_REASON', () => {
    load('production', {
      SEARCH_MEILI_URL: 'http://meili.internal:7700',
      SEARCH_MEILI_INSECURE_REASON: 'mTLS by the mesh',
    });
    SearchMeili.create().configure(SEARCH_MEILI_CONFIG).attach().$leyyo.options();
    SearchMeili.create('docs')
      .configure({
        url: 'http://docs.internal:7700',
        insecure: { reason: 'legacy server on a closed network' },
      })
      .attach();
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'meilisearch', name: 'main', tls: 'none', reason: 'mTLS by the mesh' },
      { kind: 'meilisearch', name: 'docs', reason: 'legacy server on a closed network' },
    ]);
    assert.equal(
      testTool.codeOf(() =>
        SearchMeili.create('blank')
          .configure({ url: 'http://docs.internal:7700', insecure: { reason: '' } })
          .attach(),
      ),
      'leyyo.core.transport.no-reason',
    );
  });
});
