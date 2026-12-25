import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, envSource, registry, Sealed } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { documents } from '@leyyo/document';
import { DocumentMongodb, type DocumentMongodbOptions } from '@leyyo/document-mongodb';
import {
  SearchAuthenticationError,
  searches,
  SearchQueryError,
  SearchQuotaError,
  SearchTimeoutError,
  SearchUnavailableError,
} from '@leyyo/search';
import { searchKeys, searchSuite } from '@leyyo/search-testing';
import { SEARCH_MONGO_CONFIG, SearchMongo, SearchMongoConfig } from '@leyyo/search-mongo';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a MongoDB with Atlas Search (Atlas, `mongodb/mongodb-atlas-local`) when
// SEARCH_MONGO_URL is set (mongodb://host:27017/?directConnection=true, with SEARCH_MONGO_DATABASE
// or DOCUMENT_MONGODB_DATABASE); skipped otherwise.
const env = testTool.envOf('SEARCH_MONGO');
const url = env['url'];
/** Whether the keys name the catalog's server, not an account. */
const IS_LOCAL = /localhost|127\.0\.0\.1/.test(url ?? '');

/** The server of the tests; the URL is a secret of the config, so it has no fallback. */
const server: DocumentMongodbOptions = {
  url: url ?? 'mongodb://127.0.0.1:1',
  database: env['database'] ?? testTool.envOf('DOCUMENT_MONGODB')['database'] ?? 'leyyo_test',
};

/** A server nobody listens on. */
const NOWHERE: DocumentMongodbOptions = { url: 'mongodb://127.0.0.1:1', database: 'x' };

/** The keys of the configs, cleared for the config tests. */
const KEYS = [
  'URL',
  'DATABASE',
  'USERNAME',
  'PASSWORD',
  'SCAN_LIMIT',
  'INDEX_WAIT_MS',
  'PREFIX',
  'TIMEOUT_MS',
];

/** An error of the driver, by its name and code. */
const mongoError = (name: string, code?: number): Error =>
  Object.assign(new Error('mongo failed'), { name, code });

describe.skipIf(url === undefined)('the shared suite on MongoDB Atlas Search', () => {
  vitestKit.useRealRun({
    package: '@leyyo/search-mongo',
    target: IS_LOCAL
      ? 'MongoDB Atlas Local 8.0 (mongodb/mongodb-atlas-local:8.0)'
      : 'MongoDB Atlas',
    kind: IS_LOCAL ? 'emulator' : 'account',
  });
  // The engines share this attached store (dsr.5.5); attached when the suite runs, so a skipped
  // suite leaves the pool empty.
  let store: DocumentMongodb | undefined;
  beforeAll(() => {
    store = DocumentMongodb.create('search-suite').configure(server).attach();
  });

  // Registered before the suite's own afterAll, so it runs after it: the suite drops first.
  afterAll(async () => {
    await store?.close();
  });

  searchSuite(2, {
    attach: (name) => SearchMongo.create(name).configure(server).attach(),
  });
});

describe('MongoDB Atlas Search', { timeout: 60_000 }, () => {
  afterEach(async () => {
    for (const engine of searches.list()) {
      await engine.close();
    }
    for (const store of documents.list()) {
      await store.close();
    }
    vi.restoreAllMocks();
    searches.$testReset();
    documents.$testReset();
  });

  /** A store on the server of the tests, and an open engine sharing it. */
  const open = async (): Promise<{ store: DocumentMongodb; engine: SearchMongo }> => {
    const store = DocumentMongodb.create('mongo').configure(server).attach();
    const engine = SearchMongo.create('mongo-search').configure(server).attach();
    await engine.connect();
    assert.equal(engine.store, store);
    return { store, engine };
  };

  test('[search-t255] a server that cannot be reached stops connect', async () => {
    const engine = SearchMongo.create()
      .configure(NOWHERE)
      .native({ serverSelectionTimeoutMS: 500 })
      .attach();
    await assert.rejects(engine.connect(), SearchUnavailableError);
    assert.equal(engine.isConnected, false);
    assert.equal(engine.store, undefined);
  });

  test('[search-t256] maps the errors of the driver', () => {
    const engine = SearchMongo.create().configure(NOWHERE).attach();
    assert.ok(
      engine.mapError(mongoError('MongoNetworkTimeoutError')) instanceof SearchTimeoutError,
    );
    assert.ok(engine.mapError(mongoError('MongoNetworkError')) instanceof SearchUnavailableError);
    assert.ok(engine.mapError(mongoError('MongoServerError', 50)) instanceof SearchTimeoutError);
    assert.ok(
      engine.mapError(mongoError('MongoServerError', 18)) instanceof SearchAuthenticationError,
    );
    assert.ok(engine.mapError(mongoError('MongoServerError', 146)) instanceof SearchQuotaError);
    assert.ok(engine.mapError(mongoError('MongoServerError', 2)) instanceof SearchQueryError);
  });

  test.skipIf(url === undefined)(
    '[search-t257] a write to a missing index fails instead of making it, and close leaves the store open',
    async () => {
      const { store, engine } = await open();
      const index = `leyyo_auto_${String(process.pid)}`;
      engine.define(index, { fields: { title: 'text' } });
      await assert.rejects(engine.upsert(index, [{ id: 'a', title: 'x' }]), SearchQueryError);
      await assert.rejects(engine.delete(index, ['a']), SearchQueryError);
      await assert.rejects(engine.get(index, ['a']), SearchQueryError);
      assert.equal(await engine.hasIndex(index), false);
      await engine.close();
      assert.equal(store.isConnected, true);
    },
  );

  test.skipIf(url === undefined)(
    '[search-t258] a search sees a write when it returns, and keeps no own field in the documents',
    async () => {
      const { engine } = await open();
      const index = `leyyo_fresh_${String(process.pid)}`;
      await engine.ensureIndex(index, {
        fields: { title: 'text', notes: { type: 'text', isArray: true }, rank: 'number' },
      });
      try {
        await engine.upsert(index, [
          { id: 'a', title: 'alpha', notes: ['beta gamma', 'delta'], rank: 1 },
          { id: 'b', title: 'alphabet', rank: 2 },
          { id: 'c', title: 'omega' },
        ]);
        const found = await engine.search(index, { query: 'alpha delt' });
        testMatch.same(found, {
          items: [{ id: 'a', title: 'alpha', notes: ['beta gamma', 'delta'], rank: 1 }],
          limit: 20,
          offset: 0,
          total: 1,
        });
        // Documents without the field come last in both directions.
        const sorted = await engine.search(index, {
          query: 'a',
          orderBy: [{ name: 'rank', direction: 'desc' }],
        });
        testMatch.same(
          sorted.items.map((d) => d.id),
          ['b', 'a'],
        );
        const plain = await engine.search(index, {
          orderBy: [{ name: 'rank', direction: 'asc' }],
        });
        testMatch.same(
          plain.items.map((d) => d.id),
          ['a', 'b', 'c'],
        );
        testMatch.same(await engine.search(index, { query: 'alph', offset: 5, limit: 5 }), {
          items: [],
          limit: 5,
          offset: 5,
          total: 2,
        });
        await engine.delete(index, ['a']);
        testMatch.same(
          (await engine.search(index, { query: 'alpha' })).items.map((d) => d.id),
          ['b'],
        );
      } finally {
        await engine.dropIndex(index);
      }
    },
  );

  test('[search-t360] names its collections after the prefix and never takes a collection without the search index for an index', async () => {
    /** The protected methods of the driver this test calls on a fake database. */
    interface Driver {
      existsIndex(native: unknown, index: string): Promise<boolean>;
      makeIndex(native: unknown, index: string, shape: unknown): Promise<void>;
      removeIndex(native: unknown, index: string): Promise<void>;
    }
    /** The collections of the fake database: their search indexes and their document count. */
    const collections = new Map<string, { searchIndexes: string[]; count: number }>([
      ['products', { searchIndexes: [], count: 3 }],
      ['search_orders', { searchIndexes: [], count: 2 }],
      ['idx_products', { searchIndexes: ['search'], count: 0 }],
    ]);
    const dropped: string[] = [];
    const db = {
      listCollections: (filter: { name: string }) => ({
        toArray: () => Promise.resolve(collections.has(filter.name) ? [filter] : []),
      }),
      createCollection: (name: string) =>
        collections.has(name)
          ? Promise.reject(Object.assign(new Error('exists'), { code: 48 }))
          : Promise.resolve(),
      collection: (name: string) => ({
        listSearchIndexes: () => ({
          toArray: () =>
            Promise.resolve(
              (collections.get(name)?.searchIndexes ?? []).map((i) => ({
                name: i,
                latestDefinition: { mappings: { fields: { _w: { type: 'token' } } } },
              })),
            ),
        }),
        countDocuments: () => Promise.resolve(collections.get(name)?.count ?? 0),
        drop: () => {
          dropped.push(name);
          return Promise.resolve(true);
        },
      }),
    };
    const byDefault = SearchMongo.create('default')
      .configure(NOWHERE)
      .attach() as unknown as Driver;
    const prefixed = SearchMongo.create('prefixed')
      .configure({ ...NOWHERE, prefix: 'idx_' })
      .attach() as unknown as Driver;
    // The collection of the application is not the index `products`: that is search_products.
    assert.equal(await byDefault.existsIndex(db, 'products'), false);
    assert.equal(await prefixed.existsIndex(db, 'products'), true);
    // A collection of the name without the search index is not an index; with documents it is
    // never made one.
    assert.equal(await byDefault.existsIndex(db, 'orders'), false);
    await assert.rejects(
      byDefault.makeIndex(db, 'orders', { fields: {}, synonyms: [] }),
      testMatch.error({ name: 'SearchQueryError', params: { reason: 'not-a-search-index' } }),
    );
    await prefixed.removeIndex(db, 'products');
    testMatch.same(dropped, ['idx_products']);
    const sealed = registry.get(Sealed);
    assert.equal(registry.has(SearchMongoConfig, sealed, 'prefix'), true);
  });

  test('[search-t414] a record is read by its _id from the collection, never through Atlas Search', async () => {
    /** The protected method of the driver this test calls on a fake database. */
    interface Driver {
      readRecord(native: unknown, key: string): Promise<string | undefined>;
    }
    const read: unknown[] = [];
    // The fake database has no Atlas Search: an aggregate with $search would fail the read.
    const db = {
      collection: (name: string) => ({
        findOne: (filter: { _id: string }) => {
          read.push([name, filter]);
          return Promise.resolve(filter._id === 'lock' ? { _id: 'lock', value: 'v1' } : null);
        },
      }),
    };
    const engine = SearchMongo.create('records').configure(NOWHERE).attach() as unknown as Driver;
    assert.equal(await engine.readRecord(db, 'lock'), 'v1');
    assert.equal(await engine.readRecord(db, 'none'), undefined);
    testMatch.same(read, [
      ['search_leyyo_search_records', { _id: 'lock' }],
      ['search_leyyo_search_records', { _id: 'none' }],
    ]);
  });

  test('[search-t415] the words of a query carry no wildcard syntax; only the last gets the * of its prefix', async () => {
    /** The protected method of the driver this test calls on a fake database. */
    interface Driver {
      searchDocuments(native: unknown, index: string, query: unknown): Promise<unknown>;
    }
    const pipelines: { $search?: { compound: { must: unknown[] } } }[][] = [];
    const db = {
      listCollections: (filter: { name: string }) => ({
        toArray: () => Promise.resolve([filter]),
      }),
      collection: () => ({
        listSearchIndexes: () => ({
          toArray: () =>
            Promise.resolve([
              { name: 'search', latestDefinition: { mappings: { fields: { _w: {} } } } },
            ]),
        }),
        aggregate: (pipeline: { $search?: { compound: { must: unknown[] } } }[]) => {
          pipelines.push(pipeline);
          return { toArray: () => Promise.resolve([{ items: [], meta: [] }]) };
        },
      }),
    };
    const engine = SearchMongo.create('words').configure(NOWHERE).attach() as unknown as Driver;
    await engine.searchDocuments(db, 'docs', {
      query: 'sea* ha?bor (light)',
      where: [],
      orderBy: [],
      limit: 20,
      offset: 0,
      facets: [],
      shape: { fields: { title: { type: 'text', isArray: false, weight: 1 } }, synonyms: [] },
    });
    const queries: string[] = [];
    const collect = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(collect);
      } else if (typeof node === 'object' && node !== null) {
        for (const [key, value] of Object.entries(node)) {
          if (key === 'query' && typeof value === 'string') {
            queries.push(value);
          } else {
            collect(value);
          }
        }
      }
    };
    collect(pipelines[0]?.[0]?.$search?.compound.must);
    testMatch.same(queries, ['sea', 'ha', 'bor', 'light', 'light*']);
  });

  test('[search-t259] shares an attached store with the same parameters, else opens its own', async () => {
    const root = DocumentMongodb.create('app').configure(NOWHERE).attach();
    const opened = vi.spyOn(root, 'connect').mockResolvedValue();
    // The wait and the timeout are the engine's own fields: they don't keep it from sharing.
    const shared = SearchMongo.create('shared')
      .configure({ ...NOWHERE, indexWaitMs: 1000, timeoutMs: 5000 })
      .attach();
    // Shared: the root is opened (the stub leaves it closed, so its client is not there yet).
    await assert.rejects(shared.connect(), testMatch.error({ code: 'leyyo.document.not-open' }));
    assert.equal(opened.mock.calls.length, 1);
    // Another database, or other options of the client: a store of its own.
    const own = vi.spyOn(DocumentMongodb.prototype, 'connect').mockResolvedValue();
    const other = SearchMongo.create('other')
      .configure({ ...NOWHERE, database: 'y' })
      .attach();
    await assert.rejects(other.connect(), testMatch.error({ code: 'leyyo.document.not-open' }));
    const native = SearchMongo.create('native')
      .configure(NOWHERE)
      .native({ appName: 'search' })
      .attach();
    await assert.rejects(native.connect(), testMatch.error({ code: 'leyyo.document.not-open' }));
    assert.equal(own.mock.calls.length, 2);
    const stores = own.mock.contexts as DocumentMongodb[];
    assert.ok(!stores.includes(root));
    testMatch.same(stores[1]?.$leyyo.library, { appName: 'search' });
    assert.equal(opened.mock.calls.length, 1);
  });

  test('[search-t375] an eager root store is still shared: when it opens is no connection parameter', async () => {
    const root = DocumentMongodb.create('app')
      .configure({ ...NOWHERE, eager: true })
      .attach();
    const opened = vi.spyOn(root, 'connect').mockResolvedValue();
    const own = vi.spyOn(DocumentMongodb.prototype, 'connect');
    const shared = SearchMongo.create('shared').configure(NOWHERE).attach();
    // Shared: the root is opened (the stub leaves it closed, so its client is not there yet).
    await assert.rejects(shared.connect(), testMatch.error({ code: 'leyyo.document.not-open' }));
    assert.equal(opened.mock.calls.length, 1);
    assert.equal(own.mock.calls.length, 0);
  });

  test('[search-t260] several matching stores stop connect with a developer error', async () => {
    DocumentMongodb.create('one').configure(NOWHERE).attach();
    DocumentMongodb.create('two').configure(NOWHERE).attach();
    const engine = SearchMongo.create().configure(NOWHERE).attach();
    await assert.rejects(
      engine.connect(),
      testMatch.error({ code: 'leyyo.search.ambiguous-share' }),
    );
  });

  test.skipIf(url === undefined)(
    '[search-t261] keeps the analyzer of a language per text field, and changes the index only when it changes',
    async () => {
      const { store, engine } = await open();
      const index = `leyyo_langs_${String(process.pid)}`;
      const collection = store.connected.db.collection(`search_${index}`);
      await engine.ensureIndex(index, {
        fields: { title: { type: 'text', language: 'en' }, code: 'keyword' },
      });
      try {
        const [made]: Record<string, unknown>[] = await collection
          .listSearchIndexes('search')
          .toArray();
        testMatch.like(made?.['latestDefinition'], {
          mappings: { fields: { title: { type: 'string', analyzer: 'lucene.english' } } },
        });
        await engine.upsert(index, [{ id: 'a', title: 'Harbors closed' }]);
        assert.equal((await engine.search(index, { query: 'harbor closed' })).total, 1);
        const updated = vi.spyOn(Object.getPrototypeOf(collection), 'updateSearchIndex');
        await engine.ensureIndex(index, {
          fields: { title: { type: 'text', language: 'en' }, code: 'keyword' },
        });
        assert.equal(updated.mock.calls.length, 0);
        await engine.ensureIndex(index, { fields: { title: 'text', code: 'keyword' } });
        assert.equal(updated.mock.calls.length, 1);
        await engine.upsert(index, [{ id: 'a', title: 'Harbors closed' }]);
        // Without a stem, the whole word is needed again.
        assert.equal((await engine.search(index, { query: 'harbor closed' })).total, 0);
      } finally {
        await engine.dropIndex(index);
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t262] reads carry the time left of the call as maxTimeMS, so the server stops them',
    async () => {
      DocumentMongodb.create('mongo').configure(server).attach();
      const engine = SearchMongo.create('mongo-limit')
        .configure({ ...server, timeoutMs: 30_000 })
        .attach();
      await engine.connect();
      const index = `leyyo_limit_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { title: 'text' } });
      try {
        const collection = Object.getPrototypeOf(engine.native.collection(index)) as object;
        const aggregate = vi.spyOn(collection as { aggregate: () => unknown }, 'aggregate');
        const count = vi.spyOn(collection as { countDocuments: () => unknown }, 'countDocuments');
        await engine.search(index, {});
        await engine.search(index, { query: 'x' });
        await engine.count(index);
        // The two searches are the pipelines with a `$facet`; the driver runs countDocuments
        // through aggregate as well, so that inner call is left out of the search calls.
        const searches = aggregate.mock.calls.filter((c) =>
          ((c as unknown[])[0] as readonly object[]).some((stage) => '$facet' in stage),
        );
        assert.equal(searches.length, 2);
        assert.equal(count.mock.calls.length, 1);
        const limits = [...searches, ...count.mock.calls]
          .map((c) => (c as unknown[])[1])
          .map((o) => (o as { maxTimeMS?: number } | undefined)?.maxTimeMS);
        assert.ok(
          limits.every((ms) => ms !== undefined && ms > 0 && ms <= 30_000),
          String(limits),
        );
      } finally {
        await engine.dropIndex(index);
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t458] a collection of the application with a search index of the same name is refused and never dropped',
    async () => {
      const { engine } = await open();
      const index = `leyyo_foreign_${String(process.pid)}`;
      const target = engine.native.collection(`search_${index}`);
      try {
        await target.insertOne({ title: 'kept' });
        await target.createSearchIndex({
          name: 'search',
          definition: { mappings: { dynamic: true } },
        });
        assert.equal(await engine.hasIndex(index), false);
        const error = await testTool.rejectionOf(
          engine.ensureIndex(index, { fields: { title: 'text' } }),
        );
        assert.ok(error instanceof SearchQueryError);
        testMatch.like(error.params, { index, reason: 'not-a-search-index' });
        await engine.dropIndex(index);
        assert.equal(await target.countDocuments(), 1);
      } finally {
        await target.drop();
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t461] writes and deletes of the same documents at once do not wait for each other',
    async () => {
      const { engine } = await open();
      const other = SearchMongo.create('mongo-other')
        .configure({ ...server, indexWaitMs: 5000 })
        .attach();
      const index = `leyyo_race_${String(process.pid)}`;
      const spec = { fields: { title: 'text' } } as const;
      try {
        await other.connect();
        await engine.ensureIndex(index, spec);
        other.define(index, spec);
        const documentsOf = (title: string): { id: string; title: string }[] =>
          ['a', 'b', 'c'].map((id) => ({ id, title }));
        const isOver = { value: false };
        const rewriting = (async (): Promise<void> => {
          for (let round = 0; !isOver.value; round += 1) {
            await engine.upsert(index, documentsOf(`r${String(round)}`), { isWaiting: false });
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        })();
        try {
          for (let round = 0; round < 3; round += 1) {
            await other.upsert(index, documentsOf('mine'));
            await other.delete(index, ['a', 'b']);
          }
        } finally {
          isOver.value = true;
          await rewriting;
        }
        // With nobody else writing, a write still shows when it returns.
        await other.upsert(index, documentsOf('last'));
        assert.equal((await other.search(index, { query: 'last' })).total, 3);
        await other.delete(index, ['a']);
        assert.equal((await other.search(index, { query: 'last' })).total, 2);
      } finally {
        await engine.dropIndex(index);
      }
    },
  );

  test.skipIf(url === undefined)(
    '[search-t462] a write with isWaiting: false does not wait for the search index',
    async () => {
      const { engine } = await open();
      const index = `leyyo_bulk_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, { fields: { title: 'text' } });
        const aggregate = vi.spyOn(
          Object.getPrototypeOf(engine.native.collection('x')) as { aggregate: () => unknown },
          'aggregate',
        );
        await engine.upsert(index, [{ id: 'a', title: 'x' }], { isWaiting: false });
        await engine.delete(index, ['a'], { isWaiting: false });
        assert.equal(aggregate.mock.calls.length, 0);
      } finally {
        await engine.dropIndex(index);
      }
    },
  );
});

describe('config', () => {
  beforeAll(() => {
    // The keys of the machine never reach these tests.
    searchKeys.hide(['SEARCH_MONGO', 'DOCUMENT_MONGODB', 'SEARCH_MONGO_REPORTS'], KEYS);
  });

  afterEach(() => {
    searches.$testReset();
    documents.$testReset();
    config.$testReset();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  test('[search-t263] the main name reads SEARCH_MONGO_*', () => {
    searchKeys.runWith(
      {
        SEARCH_MONGO_URL: 'mongodb://search:27017',
        SEARCH_MONGO_DATABASE: 'docs',
        SEARCH_MONGO_USERNAME: 'reader',
        SEARCH_MONGO_PASSWORD: 'secret',
        SEARCH_MONGO_INDEX_WAIT_MS: '5000',
        SEARCH_MONGO_PREFIX: 'idx_',
        SEARCH_MONGO_TIMEOUT_MS: '2000',
      },
      () => {
        const engine = SearchMongo.create().configure(SEARCH_MONGO_CONFIG).attach();
        config.load({ sources: [envSource()] });
        testMatch.like(engine.$leyyo.options(), {
          url: 'mongodb://search:27017',
          database: 'docs',
          username: 'reader',
          password: 'secret',
          indexWaitMs: 5000,
          prefix: 'idx_',
          timeoutMs: 2000,
        });
      },
    );
  });

  test('[search-t264] falls back to DOCUMENT_MONGODB_*, except the secret URL and password', () => {
    searchKeys.runWith(
      {
        DOCUMENT_MONGODB_URL: 'mongodb://not-read',
        DOCUMENT_MONGODB_DATABASE: 'app',
        DOCUMENT_MONGODB_USERNAME: 'app',
        DOCUMENT_MONGODB_PASSWORD: 'not-read',
        SEARCH_MONGO_URL: 'mongodb://search:27017',
      },
      () => {
        const engine = SearchMongo.create().configure(SEARCH_MONGO_CONFIG).attach();
        config.load({ sources: [envSource()] });
        const options = engine.$leyyo.options();
        testMatch.like(options, {
          url: 'mongodb://search:27017',
          database: 'app',
          username: 'app',
        });
        assert.equal(options.password, undefined);
      },
    );
  });

  test('[search-t265] another name reads SEARCH_MONGO_<NAME>_*, without the fallback', () => {
    searchKeys.runWith(
      {
        SEARCH_MONGO_REPORTS_URL: 'mongodb://reports:27017',
        SEARCH_MONGO_REPORTS_DATABASE: 'reports',
        DOCUMENT_MONGODB_USERNAME: 'not-read',
      },
      () => {
        const engine = SearchMongo.create('reports').configure(SEARCH_MONGO_CONFIG).attach();
        config.load({ sources: [envSource()] });
        const options = engine.$leyyo.options();
        testMatch.like(options, { url: 'mongodb://reports:27017', database: 'reports' });
        assert.equal(options.username, undefined);
      },
    );
  });
});
