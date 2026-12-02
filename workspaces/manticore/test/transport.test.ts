import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { searches } from '@leyyo/search';
import { SEARCH_MANTICORE_CONFIG, SearchManticore } from '@leyyo/search-manticore';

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
  test('[search-t394] off loopback an http:// url is refused at attach in production; https and loopback go', () => {
    load('production');
    assert.equal(
      testTool.codeOf(() =>
        SearchManticore.create()
          .configure({ url: 'http://manticore.internal:9308', username: 'u', password: 'p' })
          .attach(),
      ),
      'leyyo.core.transport.refused',
    );
    searches.$testReset();
    SearchManticore.create()
      .configure({ url: 'https://manticore.internal:9308', token: 't' })
      .attach();
    searches.$testReset();
    SearchManticore.create().configure({ url: 'http://127.0.0.1:9308', token: 't' }).attach();
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[search-t395] an exception with a reason is accepted in production, from the options or SEARCH_MANTICORE_INSECURE_REASON', () => {
    load('production', {
      SEARCH_MANTICORE_URL: 'http://manticore.internal:9308',
      SEARCH_MANTICORE_INSECURE_REASON: 'mTLS by the mesh',
    });
    SearchManticore.create().configure(SEARCH_MANTICORE_CONFIG).attach().$leyyo.options();
    SearchManticore.create('docs')
      .configure({
        url: 'http://docs.internal:9308',
        insecure: { reason: 'legacy server on a closed network' },
      })
      .attach();
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'manticore', name: 'main', tls: 'none', reason: 'mTLS by the mesh' },
      { kind: 'manticore', name: 'docs', reason: 'legacy server on a closed network' },
    ]);
    assert.equal(
      testTool.codeOf(() =>
        SearchManticore.create('blank')
          .configure({ url: 'http://docs.internal:9308', insecure: { reason: '' } })
          .attach(),
      ),
      'leyyo.core.transport.no-reason',
    );
  });
});
