import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { searches } from '@leyyo/search';
import { SEARCH_OPEN_CONFIG, SearchOpen } from '@leyyo/search-open';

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
  test('[search-t388] off loopback an http:// node or unverified TLS is refused at attach in production; verified TLS and loopback go', () => {
    load('production');
    assert.equal(
      testTool.codeOf(() =>
        SearchOpen.create()
          .configure({ nodes: ['http://os.internal:9200'], username: 'u', password: 'p' })
          .attach(),
      ),
      'leyyo.core.transport.refused',
    );
    searches.$testReset();
    assert.equal(
      testTool.codeOf(() =>
        SearchOpen.create()
          .configure({ nodes: ['https://os.internal:9200'], username: 'u', password: 'p' })
          .native({ ssl: { rejectUnauthorized: false } })
          .attach(),
      ),
      'leyyo.core.transport.refused',
    );
    searches.$testReset();
    SearchOpen.create()
      .configure({ nodes: ['https://os.internal:9200'], username: 'u', password: 'p' })
      .native({ ssl: { ca: 'a private CA' } })
      .attach();
    searches.$testReset();
    SearchOpen.create()
      .configure({ nodes: ['http://127.0.0.1:9200'], username: 'u', password: 'p' })
      .attach();
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[search-t389] an exception with a reason is accepted in production, from the options or SEARCH_OPEN_INSECURE_REASON', () => {
    load('production', {
      SEARCH_OPEN_NODES: 'http://os.internal:9200',
      SEARCH_OPEN_INSECURE_REASON: 'mTLS by the mesh',
    });
    SearchOpen.create().configure(SEARCH_OPEN_CONFIG).attach().$leyyo.options();
    SearchOpen.create('docs')
      .configure({
        nodes: ['http://docs.internal:9200'],
        insecure: { reason: 'legacy server on a closed network' },
      })
      .attach();
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'opensearch', name: 'main', tls: 'none', reason: 'mTLS by the mesh' },
      { kind: 'opensearch', name: 'docs', reason: 'legacy server on a closed network' },
    ]);
    assert.equal(
      testTool.codeOf(() =>
        SearchOpen.create('blank')
          .configure({ nodes: ['http://docs.internal:9200'], insecure: { reason: '' } })
          .attach(),
      ),
      'leyyo.core.transport.no-reason',
    );
  });
});
