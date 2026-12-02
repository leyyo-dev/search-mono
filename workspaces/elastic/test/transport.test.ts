import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { searches } from '@leyyo/search';
import { SEARCH_ELASTIC_CONFIG, SearchElastic } from '@leyyo/search-elastic';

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
  test('[search-t386] off loopback an http:// node or unverified TLS is refused at attach in production; verified TLS and loopback go', () => {
    load('production');
    assert.equal(
      testTool.codeOf(() =>
        SearchElastic.create()
          .configure({
            nodes: ['https://es.internal:9200', 'http://es2.internal:9200'],
            apiKey: 'k',
          })
          .attach(),
      ),
      'leyyo.core.transport.refused',
    );
    searches.$testReset();
    assert.equal(
      testTool.codeOf(() =>
        SearchElastic.create()
          .configure({ nodes: ['https://es.internal:9200'], apiKey: 'k' })
          .native({ tls: { rejectUnauthorized: false } })
          .attach(),
      ),
      'leyyo.core.transport.refused',
    );
    searches.$testReset();
    SearchElastic.create()
      .configure({ nodes: ['https://es.internal:9200'], apiKey: 'k' })
      .native({ tls: { ca: 'a private CA' } })
      .attach();
    searches.$testReset();
    SearchElastic.create()
      .configure({ nodes: ['https://es.internal:9200'], apiKey: 'k' })
      .native({ tls: { rejectUnauthorized: false }, caFingerprint: 'AA:BB' })
      .attach();
    searches.$testReset();
    SearchElastic.create()
      .configure({ nodes: ['http://127.0.0.1:9200', 'http://localhost:9200'], apiKey: 'k' })
      .attach();
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[search-t387] an exception with a reason is accepted in production, from the options or SEARCH_ELASTIC_INSECURE_REASON', () => {
    load('production', {
      SEARCH_ELASTIC_NODES: 'http://es.internal:9200',
      SEARCH_ELASTIC_INSECURE_REASON: 'mTLS by the mesh',
    });
    SearchElastic.create().configure(SEARCH_ELASTIC_CONFIG).attach().$leyyo.options();
    SearchElastic.create('docs')
      .configure({
        nodes: ['http://docs.internal:9200'],
        insecure: { reason: 'legacy server on a closed network' },
      })
      .attach();
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'elastic', name: 'main', tls: 'none', reason: 'mTLS by the mesh' },
      { kind: 'elastic', name: 'docs', reason: 'legacy server on a closed network' },
    ]);
    assert.equal(
      testTool.codeOf(() =>
        SearchElastic.create('blank')
          .configure({ nodes: ['http://docs.internal:9200'], insecure: { reason: '' } })
          .attach(),
      ),
      'leyyo.core.transport.no-reason',
    );
  });
});
