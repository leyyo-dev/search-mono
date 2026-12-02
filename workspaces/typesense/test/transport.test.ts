import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Agent } from 'node:https';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { searches } from '@leyyo/search';
import { SEARCH_TYPESENSE_CONFIG, SearchTypesense } from '@leyyo/search-typesense';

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
  test('[search-t390] off loopback an http:// node or an https agent that skips the check is refused at attach in production; verified TLS and loopback go', () => {
    load('production');
    assert.equal(
      testTool.codeOf(() =>
        SearchTypesense.create()
          .configure({ nodes: ['http://ts.internal:8108'], apiKey: 'k' })
          .attach(),
      ),
      'leyyo.core.transport.refused',
    );
    searches.$testReset();
    assert.equal(
      testTool.codeOf(() =>
        SearchTypesense.create()
          .configure({ nodes: ['https://ts.internal:8108'], apiKey: 'k' })
          .native({ httpsAgent: new Agent({ rejectUnauthorized: false }) })
          .attach(),
      ),
      'leyyo.core.transport.refused',
    );
    searches.$testReset();
    SearchTypesense.create()
      .configure({ nodes: ['https://ts.internal:8108'], apiKey: 'k' })
      .native({ httpsAgent: new Agent({ ca: 'a private CA' }) })
      .attach();
    searches.$testReset();
    SearchTypesense.create()
      .configure({ nodes: ['http://127.0.0.1:8108'], apiKey: 'k' })
      .attach();
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[search-t391] an exception with a reason is accepted in production, from the options or SEARCH_TYPESENSE_INSECURE_REASON', () => {
    load('production', {
      SEARCH_TYPESENSE_NODES: 'http://ts.internal:8108',
      SEARCH_TYPESENSE_API_KEY: 'k',
      SEARCH_TYPESENSE_INSECURE_REASON: 'mTLS by the mesh',
    });
    SearchTypesense.create().configure(SEARCH_TYPESENSE_CONFIG).attach().$leyyo.options();
    SearchTypesense.create('docs')
      .configure({
        nodes: ['http://docs.internal:8108'],
        apiKey: 'k',
        insecure: { reason: 'legacy server on a closed network' },
      })
      .attach();
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'typesense', name: 'main', tls: 'none', reason: 'mTLS by the mesh' },
      { kind: 'typesense', name: 'docs', reason: 'legacy server on a closed network' },
    ]);
    assert.equal(
      testTool.codeOf(() =>
        SearchTypesense.create('blank')
          .configure({
            nodes: ['http://docs.internal:8108'],
            apiKey: 'k',
            insecure: { reason: '' },
          })
          .attach(),
      ),
      'leyyo.core.transport.no-reason',
    );
  });
});
