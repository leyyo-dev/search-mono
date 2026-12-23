import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  config,
  ConfigLoadError,
  envSource,
  registry,
  Sealed,
  sourceHookTool,
  type SourceOpened,
} from '@leyyo/core';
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
import { MeilisearchRequestError } from 'meilisearch';
import { SEARCH_MEILI_CONFIG, SearchMeili, SearchMeiliConfig } from '@leyyo/search-meili';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a server when SEARCH_MEILI_URL is set (with SEARCH_MEILI_API_KEY for a server with
// a master key); skipped otherwise.
const env = testTool.envOf('SEARCH_MEILI');
const url = env['url'];
const apiKey = env['apiKey'];
const server = { url: url ?? '', ...(apiKey === undefined ? {} : { apiKey }) };

/** An attached engine on the server of the tests. */
const attach = (name: string): SearchMeili => SearchMeili.create(name).configure(server).attach();

describe.skipIf(url === undefined)('the shared suite on Meilisearch', () => {
  vitestKit.useRealRun({
    package: '@leyyo/search-meili',
    target: 'Meilisearch (getmeili/meilisearch:latest)',
    kind: 'container',
  });
  searchSuite(2, { attach });
});

// Writes wait for the server, which is slow when every workspace runs at once.
describe('Meilisearch', { timeout: 60_000 }, () => {
  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t230] a server that cannot be reached stops connect', async () => {
    // Port 2, not 1: fetch refuses port 1 itself ("bad port"), a mistake of the address that fails
    // the call only; nobody listening on a port is the refused connection of an unreachable server.
    const engine = SearchMeili.create('missing')
      .configure({ url: 'http://127.0.0.1:2' })
      .native({ timeout: 1000 })
      .attach();
    await assert.rejects(engine.connect(), SearchUnavailableError);
    assert.equal(engine.isConnected, false);
  });

  test.skipIf(url === undefined)('[search-t231] a wrong API key stops connect', async () => {
    const engine = SearchMeili.create('wrong-key')
      .configure({ url: url ?? '', apiKey: 'wrong-key' })
      .attach();
    await assert.rejects(engine.connect(), SearchAuthenticationError);
    assert.equal(engine.isConnected, false);
  });

  test.skipIf(url === undefined)(
    '[search-t232] a write to a missing index fails instead of making it',
    async () => {
      const engine = attach('no-auto-index');
      await engine.connect();
      const index = `leyyo_auto_${String(process.pid)}`;
      engine.define(index, { fields: { title: 'text' } });
      await assert.rejects(engine.upsert(index, [{ id: 'a', title: 'x' }]), SearchQueryError);
      await assert.rejects(engine.delete(index, ['a']), SearchQueryError);
      await assert.rejects(engine.get(index, ['a']), SearchQueryError);
      assert.equal(await engine.hasIndex(index), false);
      await engine.close();
    },
  );

  test.skipIf(url === undefined)(
    '[search-t233] quotes texts in filters, and sorts before relevance',
    async () => {
      const engine = attach('quoting');
      await engine.connect();
      const index = `leyyo_quote_${String(process.pid)}`;
      await engine.ensureIndex(index, {
        fields: { title: 'text', code: 'keyword', rank: 'number' },
      });
      await engine.upsert(index, [
        { id: 'a', title: 'harbor harbor harbor', code: 'say "hi" \\ there', rank: 1 },
        { id: 'b', title: 'harbor', code: 'plain', rank: 2 },
      ]);
      const found = await engine.search(index, {
        where: [{ name: 'code', op: 'eq', values: ['say "hi" \\ there'] }],
      });
      testMatch.same(
        found.items.map((d) => d.id),
        ['a'],
      );
      const sorted = await engine.search(index, {
        query: 'harbor',
        orderBy: [{ name: 'rank', direction: 'desc' }],
      });
      testMatch.same(
        sorted.items.map((d) => d.id),
        ['b', 'a'],
      );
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

  test('[search-t234] reads SEARCH_MEILI_*, and SEARCH_MEILI_<NAME>_* for a named engine', () => {
    vi.stubEnv('SEARCH_MEILI_URL', 'https://meili:7700');
    vi.stubEnv('SEARCH_MEILI_API_KEY', 'secret');
    vi.stubEnv('SEARCH_MEILI_TIMEOUT_MS', '5000');
    vi.stubEnv('SEARCH_MEILI_DOCS_URL', 'https://docs:7700');
    const main = SearchMeili.create().configure(SEARCH_MEILI_CONFIG).attach();
    const docs = SearchMeili.create('docs').configure(SEARCH_MEILI_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(main.$leyyo.options(), {
      url: 'https://meili:7700',
      apiKey: 'secret',
      timeoutMs: 5000,
    });
    testMatch.like(docs.$leyyo.options(), { url: 'https://docs:7700' });
  });

  test('[search-t235] a missing config stops connect with the config error', async () => {
    vi.stubEnv('SEARCH_MEILI_URL', undefined);
    const engine = SearchMeili.create().configure(SEARCH_MEILI_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await assert.rejects(engine.connect(), ConfigLoadError);
  });

  test('[search-t236] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchMeiliConfig)[] = ['url', 'apiKey', 'timeoutMs', 'insecure'];
    testMatch.same(
      fields.filter((f) => registry.has(SearchMeiliConfig, sealed, f)),
      ['url', 'apiKey', 'insecure'],
    );
  });
});

describe('hooks', () => {
  afterEach(() => {
    searches.$testReset();
    config.$testReset();
    vi.restoreAllMocks();
  });

  test('[search-t237] a @Secret field given in options goes out as a digest, never in clear', async () => {
    // No server: the client is not created, only the base's open and close run.
    const proto = SearchMeili.prototype as unknown as {
      open(): Promise<unknown>;
      shut(): Promise<void>;
    };
    vi.spyOn(proto, 'open').mockResolvedValue({});
    vi.spyOn(proto, 'shut').mockResolvedValue(undefined);
    const key = { id: 'k1', secret: 'hook-key' };
    const opened: SourceOpened[] = [];
    searches.hook({ opened: (e) => void opened.push(e) }, { digestKey: key });
    const engine = SearchMeili.create()
      .configure({ url: 'https://meili:7700', apiKey: 'Foobar123!!' })
      .attach();
    await engine.connect();
    await engine.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    testMatch.like(opened[0], {
      area: 'search',
      tech: 'meili',
      given: 'options',
      fields: { url: 'https://meili:7700' },
    });
    testMatch.same(opened[0]?.fields['apiKey'], sourceHookTool.digest('Foobar123!!', key));
    assert.ok(!JSON.stringify(opened).includes('Foobar123'));
  });

  test('[search-t412] opened tells where each config key came from and that .native(...) was given, never their values', async () => {
    const proto = SearchMeili.prototype as unknown as {
      open(): Promise<unknown>;
      shut(): Promise<void>;
    };
    vi.spyOn(proto, 'open').mockResolvedValue({});
    vi.spyOn(proto, 'shut').mockResolvedValue(undefined);
    const opened: SourceOpened[] = [];
    searches.hook({ opened: (e) => void opened.push(e) });
    const engine = SearchMeili.create()
      .configure(SEARCH_MEILI_CONFIG)
      .native({ requestInit: { headers: { 'Native-Marker': 'native-value-42' } } })
      .attach();
    config.load({
      sources: [
        testTool.source({
          SEARCH_MEILI_URL: 'https://meili-xyz:7700',
          SEARCH_MEILI_TIMEOUT_MS: '4321',
        }),
      ],
    });
    await engine.connect();
    await engine.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    testMatch.like(opened[0], { given: 'config', hasNative: true });
    const keys = JSON.stringify(opened[0]?.config);
    assert.ok(keys.includes('SEARCH_MEILI'));
    assert.ok(!keys.includes('meili-xyz'));
    assert.ok(!keys.includes('4321'));
    assert.ok(!JSON.stringify(opened).includes('native-value-42'));
  });
});

describe('calls without a server', () => {
  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t238] a request without an answer is unavailable only when the network broke', async () => {
    // The driver loads its library when it opens; a server that answers the version opens it.
    const server = createServer((_request: IncomingMessage, response: ServerResponse) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ pkgVersion: '1.0.0' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const engine = SearchMeili.create()
      .configure({ url: `http://127.0.0.1:${String(port)}` })
      .attach();
    try {
      await engine.connect();
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const broken = new MeilisearchRequestError(
      'https://meili:7700',
      new TypeError('fetch failed', { cause: refused }),
    );
    assert.ok(engine.mapError(broken) instanceof SearchUnavailableError);
    const aborted = new MeilisearchRequestError(
      'https://meili:7700',
      new DOMException('This operation was aborted', 'AbortError'),
    );
    assert.ok(engine.mapError(aborted) instanceof SearchEngineError);
    await engine.close();
  });

  test('[search-t239] a search that runs out of its time closes its request', async () => {
    const closed: string[] = [];
    const server = createServer((request: IncomingMessage, response: ServerResponse) => {
      if (request.url?.endsWith('/search') === true) {
        // Never answers; the request ends when the client gives it up.
        request.on('close', () => closed.push(request.url ?? ''));
        return;
      }
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ pkgVersion: '1.0.0' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const engine = SearchMeili.create('hung')
        .configure({ url: `http://127.0.0.1:${String(port)}`, timeoutMs: 100 })
        .attach();
      await engine.connect();
      engine.define('items', { fields: { title: 'text' } });
      await assert.rejects(engine.search('items', { query: 'x' }), SearchTimeoutError);
      await testTool.settle(100);
      testMatch.same(closed, ['/indexes/items/search']);
      await engine.close();
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
