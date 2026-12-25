import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { config, ConfigLoadError, envSource, logger, registry, Sealed } from '@leyyo/core';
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

  test.skipIf(url === undefined)(
    '[search-t447] a fill of the keyword digests that was cut off goes on with the next ensureIndex, and never writes over a newer document',
    async () => {
      const engine = attach('cut-fill');
      await engine.connect();
      const index = `leyyo_cut_${String(process.pid)}`;
      const collection = engine.native.collections(index);
      await engine.native.collections().create({
        name: index,
        metadata: { owner: 'search' },
        fields: [
          { name: '_id', type: 'string', sort: true },
          { name: 'lang', type: 'string', optional: true, sort: true, facet: true },
          { name: 'title', type: 'string', optional: true },
        ],
      });
      const documents = Array.from({ length: 50 }, (_, i) => ({
        id: String(i),
        _id: String(i),
        lang: 'tr',
        title: `old ${String(i)}`,
      }));
      await collection.documents().import(documents, { action: 'upsert' });
      const spec = { fields: { lang: 'keyword', title: 'text' } } as const;
      // The connection breaks at the first batch: the schema has the field, no document its digest.
      const documentsOf = collection.documents.bind(collection) as () => {
        import(...values: unknown[]): Promise<unknown>;
      };
      const importing = documentsOf();
      const original = importing.import.bind(importing);
      importing.import = () => Promise.reject(new SearchUnavailableError());
      await assert.rejects(engine.ensureIndex(index, spec), SearchUnavailableError);
      // The next one fills them, while another process writes one of the documents.
      let isWritten = false;
      importing.import = async (...values) => {
        if (!isWritten) {
          isWritten = true;
          await engine.upsert(index, [{ id: '7', lang: 'en', title: 'new' }]);
          await engine.delete(index, ['8']);
        }
        return original(...values);
      };
      await engine.ensureIndex(index, spec);
      const countOf = async (lang: string): Promise<number> =>
        (await engine.search(index, { where: [{ name: 'lang', op: 'eq', values: [lang] }] })).total;
      assert.equal(await countOf('tr'), 48);
      assert.equal(await countOf('en'), 1);
      testMatch.same(await engine.get(index, ['7', '8']), [{ id: '7', lang: 'en', title: 'new' }]);
      // Filled once, the documents are not read again; the metadata of others stays.
      importing.import = original;
      let exports = 0;
      const reading = importing as unknown as { exportStream(): Promise<unknown> };
      const exportStream = reading.exportStream.bind(reading);
      reading.exportStream = () => {
        exports += 1;
        return exportStream();
      };
      await engine.ensureIndex(index, spec);
      assert.equal(exports, 0);
      testMatch.like((await collection.retrieve()).metadata, { owner: 'search' });
      await engine.dropIndex(index);
      await engine.close();
    },
  );

  test.skipIf(url === undefined)(
    '[search-t468] documents a pod of an older version writes after the fill get their digests with the next ensureIndex, and a fill that never ends clean is not taken as done',
    async () => {
      const engine = attach('old-writers');
      await engine.connect();
      const index = `leyyo_old_${String(process.pid)}`;
      const collection = engine.native.collections(index);
      const spec = { fields: { lang: 'keyword' } } as const;
      const countOf = async (lang: string): Promise<number> =>
        (await engine.search(index, { where: [{ name: 'lang', op: 'eq', values: [lang] }] })).total;
      await engine.ensureIndex(index, spec);
      await engine.upsert(index, [{ id: 'a', lang: 'tr' }]);
      const write = (id: string): Promise<unknown> =>
        collection.documents().import([{ id, _id: id, lang: 'en' }], { action: 'upsert' });
      await write('a');
      await write('b');
      await engine.ensureIndex(index, spec);
      assert.equal(await countOf('en'), 2);
      assert.equal(await countOf('tr'), 0);
      // An older pod that writes all the time: every pass finds a document without its digest.
      const documents = collection.documents() as unknown as {
        import(...values: unknown[]): Promise<unknown>;
      };
      const original = documents.import.bind(documents);
      let written = 0;
      documents.import = async (...values) => {
        written += 1;
        await original([{ id: `w${String(written)}`, _id: `w${String(written)}`, lang: 'en' }], {
          action: 'upsert',
        });
        return original(...values);
      };
      await write('c');
      const lines = logger.$testCapture();
      try {
        await engine.ensureIndex(index, spec);
        assert.ok(
          lines.some((l) =>
            l.message.startsWith('documents without the digests of their keywords'),
          ),
        );
      } finally {
        logger.$testReset();
        documents.import = original;
      }
      await engine.ensureIndex(index, spec);
      assert.equal(await countOf('en'), await engine.count(index));
      await engine.dropIndex(index);
      await engine.close();
    },
  );

  test.skipIf(url === undefined)(
    '[search-t473] two applications with different keywords of one index do not undo the digests of each other',
    async () => {
      const [one, two] = [attach('shape-one'), attach('shape-two')];
      await one.connect();
      await two.connect();
      const index = `leyyo_shapes_${String(process.pid)}`;
      const small = { fields: { code: 'keyword' } } as const;
      const large = { fields: { code: 'keyword', tag: 'keyword' } } as const;
      await two.ensureIndex(index, large);
      await two.upsert(index, [{ id: 'a', code: 'x', tag: 't' }]);
      let exports = 0;
      for (const engine of [one, two]) {
        const collection = engine.native.collections(index);
        const reading = collection.documents() as unknown as { exportStream(): Promise<unknown> };
        const exportStream = reading.exportStream.bind(reading);
        reading.exportStream = () => {
          exports += 1;
          return exportStream();
        };
      }
      const start = async (): Promise<number> => {
        exports = 0;
        await one.ensureIndex(index, small);
        await two.ensureIndex(index, large);
        return exports;
      };
      assert.equal(await start(), 0);
      const where = [{ name: 'tag', op: 'eq', values: ['t'] }] as const;
      assert.equal((await two.search(index, { where: [...where] })).total, 1);
      // Written without the digest of `tag`: filled once, then right for both.
      await one.upsert(index, [{ id: 'b', code: 'y', tag: 't' }]);
      assert.ok((await start()) > 0);
      assert.equal((await two.search(index, { where: [...where] })).total, 2);
      assert.equal(await start(), 0);
      await two.dropIndex(index);
      await one.close();
      await two.close();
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
