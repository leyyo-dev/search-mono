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

  test.skipIf(url === undefined)(
    '[search-t449] the documents of an index made before the keyword digests get them, and a newer document is never written over',
    async () => {
      const engine = attach('digests');
      await engine.connect();
      const index = `leyyo_digests_${String(process.pid)}`;
      const spec = { fields: { lang: 'keyword', title: 'text' } } as const;
      const target = engine.native.index(index);
      await engine.native.createIndex(index, { primaryKey: 'id' }).waitTask();
      await target
        .updateSettings({ searchableAttributes: ['title'], filterableAttributes: ['id', 'lang'] })
        .waitTask();
      await target
        .addDocuments(
          Array.from({ length: 1200 }, (_, i) => ({ id: String(i), lang: 'TR', title: 'old' })),
        )
        .waitTask();
      // Another process writes and deletes documents between the read of a page and its update.
      const indexOf = engine.native.index.bind(engine.native);
      let isWritten = false;
      const native = engine.native as unknown as { index(name: string): typeof target };
      native.index = (name) => {
        const found: typeof target = indexOf(name);
        const updating = found.updateDocuments.bind(found);
        found.updateDocuments = ((...values: Parameters<typeof updating>) => {
          if (isWritten) {
            return updating(...values);
          }
          isWritten = true;
          const first = engine
            .upsert(index, [{ id: '7', lang: 'tr', title: 'new' }])
            .then(() => engine.delete(index, ['8']));
          return { waitTask: async (o: object) => (await first, updating(...values).waitTask(o)) };
        }) as typeof updating;
        return found;
      };
      await engine.ensureIndex(index, spec);
      const countOf = async (lang: string): Promise<number> =>
        (await engine.search(index, { where: [{ name: 'lang', op: 'eq', values: [lang] }] })).total;
      assert.equal(await engine.count(index), 1199);
      assert.equal(await countOf('tr'), 1);
      const { results } = await target.getDocuments({ limit: 1, filter: 'lang = TR' });
      assert.equal(typeof results[0]?.['_k_lang'], 'string');
      testMatch.same(await engine.get(index, ['7', '8']), [{ id: '7', lang: 'tr', title: 'new' }]);
      await engine.dropIndex(index);
      await engine.close();
    },
  );

  test.skipIf(url === undefined)(
    '[search-t467] documents a pod of an older version writes after the fill get their digests with the next ensureIndex; while one goes on writing, a filter fails instead of missing them',
    async () => {
      const engine = attach('old-writers');
      await engine.connect();
      const index = `leyyo_old_${String(process.pid)}`;
      const spec = { fields: { lang: 'keyword' } } as const;
      const target = engine.native.index(index);
      const countOf = async (lang: string): Promise<number> =>
        (await engine.search(index, { where: [{ name: 'lang', op: 'eq', values: [lang] }] })).total;
      await engine.ensureIndex(index, spec);
      await engine.upsert(index, [{ id: 'a', lang: 'tr' }]);
      const write = (id: string): Promise<unknown> =>
        target.addDocuments([{ id, lang: 'en' }]).waitTask();
      await write('a');
      await write('b');
      await engine.ensureIndex(index, spec);
      assert.equal(await countOf('en'), 2);
      assert.equal(await countOf('tr'), 0);
      // An older pod that writes all the time: every pass finds a document without its digests.
      const indexOf = engine.native.index.bind(engine.native);
      const native = engine.native as unknown as { index(name: string): typeof target };
      let written = 0;
      native.index = (name) => {
        const found: typeof target = indexOf(name);
        const updating = found.updateDocuments.bind(found);
        found.updateDocuments = ((...values: Parameters<typeof updating>) => {
          written += 1;
          const first = write(`w${String(written)}`);
          return { waitTask: async (o: object) => (await first, updating(...values).waitTask(o)) };
        }) as typeof updating;
        return found;
      };
      await write('c');
      await engine.ensureIndex(index, spec);
      await assert.rejects(countOf('en'), SearchQueryError);
      native.index = indexOf;
      await engine.ensureIndex(index, spec);
      assert.equal(await countOf('en'), await engine.count(index));
      await engine.dropIndex(index);
      await engine.close();
    },
    60_000,
  );

  test.skipIf(url === undefined)(
    '[search-t469] an index without a text searches its declared fields only, never the digests',
    async () => {
      const engine = attach('declared-only');
      await engine.connect();
      const index = `leyyo_declared_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { lang: 'keyword', rank: 'number' } });
      testMatch.same(await engine.native.index(index).getSearchableAttributes(), ['lang', 'rank']);
      await engine.dropIndex(index);
      await engine.close();
    },
  );

  test.skipIf(url === undefined)(
    '[search-t472] a document written while the digests of its old content are filled in ends with those of its new content',
    async () => {
      const engine = attach('late-patch');
      await engine.connect();
      const index = `leyyo_late_${String(process.pid)}`;
      const spec = { fields: { lang: 'keyword' } } as const;
      await engine.ensureIndex(index, spec);
      // A pod of an older version wrote it.
      await engine.native
        .index(index)
        .addDocuments([{ id: 'a', lang: 'en' }])
        .waitTask();
      const indexOf = engine.native.index.bind(engine.native);
      const native = engine.native as unknown as {
        index(name: string): ReturnType<typeof indexOf>;
      };
      let isWritten = false;
      native.index = (name) => {
        const found = indexOf(name);
        const updating = found.updateDocuments.bind(found);
        found.updateDocuments = ((...values: Parameters<typeof updating>) => {
          if (isWritten) {
            return updating(...values);
          }
          isWritten = true;
          const first = engine.upsert(index, [{ id: 'a', lang: 'tr' }]);
          return { waitTask: async (o: object) => (await first, updating(...values).waitTask(o)) };
        }) as typeof updating;
        return found;
      };
      await engine.ensureIndex(index, spec);
      assert.equal(isWritten, true);
      const totalOf = async (lang: string): Promise<number> =>
        (await engine.search(index, { where: [{ name: 'lang', op: 'eq', values: [lang] }] })).total;
      assert.deepEqual([await totalOf('tr'), await totalOf('en')], [1, 0]);
      await engine.dropIndex(index);
      await engine.close();
    },
  );
});

describe('the wait for a task', { timeout: 20_000 }, () => {
  afterEach(() => {
    searches.$testReset();
  });

  /** Runs with an engine on a server whose tasks are done `taskMs` after the first write. */
  async function withTasks(
    name: string,
    taskMs: number,
    options: { readonly timeoutMs?: number },
    run: (engine: SearchMeili, polls: () => number) => Promise<void>,
  ): Promise<void> {
    let doneAt = Infinity;
    let polls = 0;
    const slow = createServer((request, response) => {
      const path = request.url ?? '';
      const isWrite = path.includes('/documents');
      if (isWrite) {
        doneAt = Math.min(doneAt, Date.now() + taskMs);
      }
      const isPoll = path.startsWith('/tasks/');
      polls += isPoll ? 1 : 0;
      const status = Date.now() >= doneAt ? 'succeeded' : 'processing';
      response.writeHead(isWrite ? 202 : 200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify(
          isWrite
            ? { taskUid: 1, indexUid: 'docs', status: 'enqueued' }
            : isPoll
              ? { uid: 1, status, error: null }
              : { pkgVersion: '1.0.0', uid: 'docs', primaryKey: 'id' },
        ),
      );
    });
    await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
    const { port } = slow.address() as AddressInfo;
    const engine = SearchMeili.create(name)
      .configure({ url: `http://127.0.0.1:${String(port)}`, ...options })
      .attach();
    engine.define('docs', { fields: { title: 'text' } });
    try {
      await engine.connect();
      await run(engine, () => polls);
    } finally {
      await engine.close();
      slow.closeAllConnections();
      await new Promise((resolve) => slow.close(resolve));
    }
  }

  test('[search-t443] a task longer than the 5 seconds of the library is waited for, within timeoutMs or without a limit', async () => {
    let written = 0;
    await Promise.all(
      [{}, { timeoutMs: 15_000 }, { timeoutMs: 0 }].map((options, index) =>
        withTasks(`slow-${String(index)}`, 5_500, options, async (engine) => {
          await engine.upsert('docs', [{ id: 'a', title: 'x' }]);
          written++;
        }),
      ),
    );
    assert.equal(written, 3);
  });

  test('[search-t444] the wait ends with the call: a timed-out write asks for its task no more', async () => {
    await withTasks('endless', 60_000, { timeoutMs: 300 }, async (engine, polls) => {
      await assert.rejects(engine.upsert('docs', [{ id: 'a', title: 'x' }]), SearchTimeoutError);
      await new Promise((resolve) => setTimeout(resolve, 200));
      const after = polls();
      assert.ok(after > 0);
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(polls(), after);
    });
  });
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
