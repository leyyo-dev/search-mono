import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { config, ConfigLoadError, envSource, registry, Sealed } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  SearchAuthenticationError,
  SearchEngineError,
  SearchQueryError,
  SearchTimeoutError,
  SearchUnavailableError,
  searches,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search-testing';
import {
  SEARCH_TYPESENSE_CONFIG,
  SearchTypesense,
  SearchTypesenseConfig,
} from '@leyyo/search-typesense';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a server when SEARCH_TYPESENSE_NODES (`;` between the nodes) and
// SEARCH_TYPESENSE_API_KEY are set; skipped otherwise.
const env = testTool.envOf('SEARCH_TYPESENSE');
const url = env['nodes'];
const key = env['apiKey'];

/** An attached engine on the server of the tests, with the key given. */
const attach = (name: string, apiKey = key ?? ''): SearchTypesense =>
  SearchTypesense.create(name)
    .configure({ nodes: (url ?? '').split(';'), apiKey })
    .native({ connectionTimeoutSeconds: 30, logLevel: 'silent' })
    .attach();

describe.skipIf(url === undefined)('the shared suite on Typesense', () => {
  vitestKit.useRealRun({
    package: '@leyyo/search-typesense',
    target: 'Typesense 29.0 (typesense/typesense:29.0)',
    kind: 'container',
  });
  searchSuite(2, { attach: (name) => attach(name) });
});

// Writes wait for the server, which is slow when every workspace runs at once.
describe('Typesense', { timeout: 60_000 }, () => {
  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t343] a server that cannot be reached stops connect', async () => {
    const engine = SearchTypesense.create('missing')
      .configure({ nodes: ['http://127.0.0.1:1'], apiKey: 'none' })
      .native({ numRetries: 0, connectionTimeoutSeconds: 1, logLevel: 'silent' })
      .attach();
    await assert.rejects(engine.connect(), SearchUnavailableError);
    assert.equal(engine.isConnected, false);
  });

  test.skipIf(url === undefined)('[search-t344] a wrong API key stops connect', async () => {
    const engine = attach('wrong-key', 'wrong-key');
    await assert.rejects(engine.connect(), SearchAuthenticationError);
    assert.equal(engine.isConnected, false);
  });

  test.skipIf(url === undefined)(
    '[search-t345] writes and reads of a missing index are SearchQueryError',
    async () => {
      const engine = attach('no-index');
      await engine.connect();
      const index = `leyyo_none_${String(process.pid)}`;
      engine.define(index, { fields: { title: 'text' } });
      await assert.rejects(engine.upsert(index, [{ id: 'a', title: 'x' }]), SearchQueryError);
      await assert.rejects(engine.delete(index, ['a']), SearchQueryError);
      await assert.rejects(engine.get(index, ['a']), SearchQueryError);
      assert.equal(await engine.hasIndex(index), false);
      await engine.close();
    },
  );

  test.skipIf(url === undefined)(
    '[search-t346] escapes texts in filters, and keeps the copy of the id out of documents',
    async () => {
      const engine = attach('quoting');
      await engine.connect();
      const index = `leyyo_quote_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { title: 'text', code: 'keyword' } });
      await engine.upsert(index, [
        { id: 'a', title: 'harbor', code: 'say `hi` \\ there && x:=[y]' },
        { id: 'b', title: 'harbor', code: 'plain' },
      ]);
      const found = await engine.search(index, {
        where: [{ name: 'code', op: 'eq', values: ['say `hi` \\ there && x:=[y]'] }],
      });
      testMatch.same(found.items, [
        { id: 'a', title: 'harbor', code: 'say `hi` \\ there && x:=[y]' },
      ]);
      const stored = await engine.native.collections(index).documents('b').retrieve();
      testMatch.like(stored, { id: 'b', _id: 'b' });
      await engine.dropIndex(index);
      await engine.close();
    },
  );

  test.skipIf(url === undefined)(
    '[search-t347] changes the type of a field of an index',
    async () => {
      const engine = attach('retype');
      await engine.connect();
      const index = `leyyo_retype_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { code: 'number' } });
      await engine.ensureIndex(index, { fields: { code: 'keyword' } });
      const { fields } = await engine.native.collections(index).retrieve();
      testMatch.like(
        fields.find((f) => f.name === 'code'),
        { type: 'string', sort: true },
      );
      await engine.dropIndex(index);
      await engine.close();
    },
  );

  test.skipIf(url === undefined)(
    '[search-t348] brings the language and the synonyms of an existing index to the spec',
    async () => {
      const engine = attach('settings');
      await engine.connect();
      const index = `leyyo_settings_${String(process.pid)}`;
      await engine.ensureIndex(index, {
        fields: { name: 'text' },
        synonyms: [
          ['sofa', 'couch'],
          ['tv', 'television'],
        ],
      });
      await engine.ensureIndex(index, {
        fields: { name: { type: 'text', language: 'de' } },
        synonyms: [['sofa', 'couch']],
      });
      const { fields } = await engine.native.collections(index).retrieve();
      testMatch.like(
        fields.find((f) => f.name === 'name'),
        { locale: 'de', stem: true },
      );
      const { synonyms } = await engine.native.apiCall.get<{ synonyms: { id: string }[] }>(
        `/collections/${index}/synonyms`,
      );
      testMatch.same(
        synonyms.map((s) => s.id),
        ['leyyo-0'],
      );
      await engine.dropIndex(index);
      await engine.close();
    },
  );

  test.skipIf(url === undefined)(
    '[search-t349] ids and keywords that differ only in case or symbols are told apart by get, delete and filters',
    async () => {
      const engine = attach('exact');
      await engine.connect();
      const index = `leyyo_exact_${String(process.pid)}`;
      await engine.ensureIndex(index, {
        fields: { code: 'keyword', tags: { type: 'keyword', isArray: true } },
      });
      await engine.upsert(index, [
        { id: 'A-B', code: 'a-b.c', tags: ['X.y'] },
        { id: 'ab', code: 'ABC', tags: ['xy'] },
      ]);
      const idsOf = async (
        name: string,
        op: 'eq' | 'intersects',
        values: string[],
      ): Promise<string[]> =>
        (await engine.search(index, { where: [{ name, op, values }] })).items.map((d) => d.id);
      testMatch.same(await idsOf('code', 'eq', ['abc']), []);
      testMatch.same(await idsOf('code', 'eq', ['ABC']), ['ab']);
      testMatch.same(await idsOf('tags', 'intersects', ['xy']), ['ab']);
      testMatch.same(await idsOf('id', 'eq', ['ab']), ['ab']);
      testMatch.same(
        (await engine.get(index, ['ab'])).map((d) => d.id),
        ['ab'],
      );
      await engine.delete(index, ['ab']);
      testMatch.same(
        (await engine.get(index, ['A-B', 'ab'])).map((d) => d.id),
        ['A-B'],
      );
      await engine.dropIndex(index);
      await engine.close();
    },
  );

  test.skipIf(url === undefined)(
    '[search-t350] the documents of an index made before the keyword digests get them, so filters find them',
    async () => {
      const engine = attach('digests');
      await engine.connect();
      const index = `leyyo_digests_${String(process.pid)}`;
      await engine.native.collections().create({
        name: index,
        fields: [
          { name: '_id', type: 'string', sort: true },
          { name: 'code', type: 'string', optional: true, sort: true, facet: true },
        ],
      });
      await engine.native
        .collections(index)
        .documents()
        .import(
          [
            { id: 'a', _id: 'a', code: 'a-b' },
            { id: 'b', _id: 'b', code: 'AB' },
          ],
          { action: 'upsert' },
        );
      await engine.ensureIndex(index, { fields: { code: 'keyword' } });
      const found = await engine.search(index, {
        where: [{ name: 'code', op: 'eq', values: ['a-b'] }],
      });
      testMatch.same(found.items, [{ id: 'a', code: 'a-b' }]);
      await engine.dropIndex(index);
      await engine.close();
    },
  );
});

describe('config', () => {
  afterEach(() => {
    searches.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[search-t351] reads SEARCH_TYPESENSE_*, and SEARCH_TYPESENSE_<NAME>_* for a named engine', () => {
    vi.stubEnv('SEARCH_TYPESENSE_NODES', 'https://a:8108;https://b:8108');
    vi.stubEnv('SEARCH_TYPESENSE_API_KEY', 'secret');
    vi.stubEnv('SEARCH_TYPESENSE_TIMEOUT_MS', '5000');
    vi.stubEnv('SEARCH_TYPESENSE_DOCS_NODES', 'https://docs:8108');
    vi.stubEnv('SEARCH_TYPESENSE_DOCS_API_KEY', 'docs-secret');
    const main = SearchTypesense.create().configure(SEARCH_TYPESENSE_CONFIG).attach();
    const docs = SearchTypesense.create('docs').configure(SEARCH_TYPESENSE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(main.$leyyo.options(), {
      nodes: ['https://a:8108', 'https://b:8108'],
      apiKey: 'secret',
      timeoutMs: 5000,
    });
    testMatch.like(docs.$leyyo.options(), {
      nodes: ['https://docs:8108'],
      apiKey: 'docs-secret',
    });
  });

  test('[search-t352] a missing config stops connect with the config error', async () => {
    vi.stubEnv('SEARCH_TYPESENSE_NODES', 'https://a:8108');
    vi.stubEnv('SEARCH_TYPESENSE_API_KEY', undefined);
    const engine = SearchTypesense.create().configure(SEARCH_TYPESENSE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await assert.rejects(engine.connect(), ConfigLoadError);
  });

  test('[search-t353] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchTypesenseConfig)[] = ['nodes', 'apiKey', 'timeoutMs', 'insecure'];
    testMatch.same(
      fields.filter((f) => registry.has(SearchTypesenseConfig, sealed, f)),
      ['nodes', 'apiKey', 'insecure'],
    );
  });
});

describe('calls without a server', () => {
  afterEach(() => {
    searches.$testReset();
  });

  /** An error of axios, as the client rejects with it when no answer came. */
  const axiosError = (code: string): Error =>
    Object.assign(new Error(code), { isAxiosError: true, code });

  test('[search-t354] a request without an answer is unavailable only when the network broke', () => {
    const engine = SearchTypesense.create()
      .configure({ nodes: ['https://typesense:8108'], apiKey: 'k' })
      .attach();
    assert.ok(engine.mapError(axiosError('ECONNREFUSED')) instanceof SearchUnavailableError);
    assert.ok(engine.mapError(axiosError('ECONNABORTED')) instanceof SearchTimeoutError);
    assert.ok(engine.mapError(axiosError('ERR_CANCELED')) instanceof SearchEngineError);
    assert.ok(engine.mapError(axiosError('ERR_BAD_OPTION_VALUE')) instanceof SearchEngineError);
  });

  test('[search-t355] a search that runs out of its time closes its request and tries no other', async () => {
    const searched: string[] = [];
    let closed = 0;
    const server = createServer((request: IncomingMessage, response: ServerResponse) => {
      if (request.url?.includes('/documents/search') === true) {
        // Never answers; the request ends when the client gives it up.
        searched.push(request.url);
        request.on('close', () => (closed += 1));
        return;
      }
      response.setHeader('content-type', 'application/json');
      response.end('[]');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const engine = SearchTypesense.create('hung')
        .configure({ nodes: [`http://127.0.0.1:${String(port)}`], apiKey: 'k', timeoutMs: 1000 })
        .native({ logLevel: 'silent' })
        .attach();
      await engine.connect();
      engine.define('items', { fields: { title: 'text' } });
      await assert.rejects(engine.search('items', { query: 'x' }), SearchTimeoutError);
      await testTool.settle(300);
      assert.equal(searched.length, 1);
      assert.equal(closed, 1);
      await engine.close();
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
