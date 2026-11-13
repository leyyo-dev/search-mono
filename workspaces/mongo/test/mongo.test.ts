import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { config, envSource } from '@leyyo/core';
import { documents } from '@leyyo/document';
import { DocumentMongodb, type DocumentMongodbOptions } from '@leyyo/document-mongodb';
import {
  SearchAuthenticationError,
  SearchQueryError,
  SearchQuotaError,
  SearchUnavailableError,
  searches,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import { SEARCH_MONGO_CONFIG, SearchMongo } from '@leyyo/search-mongo';

// Runs against a MongoDB with Atlas Search (Atlas, `mongodb/mongodb-atlas-local`) when
// SEARCH_MONGO_URL is set (mongodb://host:27017/?directConnection=true, with SEARCH_MONGO_DATABASE
// or DOCUMENT_MONGODB_DATABASE); skipped otherwise.
const url = process.env['SEARCH_MONGO_URL'];

/** The server of the tests; the URL is a secret of the config, so it has no fallback. */
const server: DocumentMongodbOptions = {
  url: url ?? 'mongodb://127.0.0.1:1',
  database:
    process.env['SEARCH_MONGO_DATABASE'] ??
    process.env['DOCUMENT_MONGODB_DATABASE'] ??
    'leyyo_test',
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
  'TIMEOUT_MS',
];

/** An error of the driver, by its name and code. */
const mongoError = (name: string, code?: number): Error =>
  Object.assign(new Error('mongo failed'), { name, code });

describe.skipIf(url === undefined)('[2] the shared suite on MongoDB Atlas Search', () => {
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

describe('[3.1] MongoDB Atlas Search', { timeout: 60_000 }, () => {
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
    expect(engine.store).toBe(store);
    return { store, engine };
  };

  it('[3.1.1] a server that cannot be reached stops connect', async () => {
    const engine = SearchMongo.create()
      .configure(NOWHERE)
      .native({ serverSelectionTimeoutMS: 500 })
      .attach();
    await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
    expect(engine.isConnected).toBe(false);
    expect(engine.store).toBeUndefined();
  });

  it('[3.1.3] maps the errors of the driver', () => {
    const engine = SearchMongo.create().configure(NOWHERE).attach();
    expect(engine.mapError(mongoError('MongoNetworkTimeoutError'))).toBeInstanceOf(
      SearchUnavailableError,
    );
    expect(engine.mapError(mongoError('MongoServerError', 18))).toBeInstanceOf(
      SearchAuthenticationError,
    );
    expect(engine.mapError(mongoError('MongoServerError', 146))).toBeInstanceOf(SearchQuotaError);
    expect(engine.mapError(mongoError('MongoServerError', 2))).toBeInstanceOf(SearchQueryError);
  });

  it.skipIf(url === undefined)(
    '[3.1.4] a write to a missing index fails instead of making it, and close leaves the store open',
    async () => {
      const { store, engine } = await open();
      const index = `leyyo_auto_${String(process.pid)}`;
      engine.define(index, { fields: { title: 'text' } });
      await expect(engine.upsert(index, [{ id: 'a', title: 'x' }])).rejects.toThrow(
        SearchQueryError,
      );
      await expect(engine.delete(index, ['a'])).rejects.toThrow(SearchQueryError);
      await expect(engine.get(index, ['a'])).rejects.toThrow(SearchQueryError);
      expect(await engine.hasIndex(index)).toBe(false);
      await engine.close();
      expect(store.isConnected).toBe(true);
    },
  );

  it.skipIf(url === undefined)(
    '[3.1.5] a search sees a write when it returns, and keeps no own field in the documents',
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
        expect(found).toEqual({
          items: [{ id: 'a', title: 'alpha', notes: ['beta gamma', 'delta'], rank: 1 }],
          total: 1,
        });
        // Documents without the field come last in both directions.
        const sorted = await engine.search(index, {
          query: 'a',
          orderBy: [{ name: 'rank', direction: 'desc' }],
        });
        expect(sorted.items.map((d) => d.id)).toEqual(['b', 'a']);
        const plain = await engine.search(index, {
          orderBy: [{ name: 'rank', direction: 'asc' }],
        });
        expect(plain.items.map((d) => d.id)).toEqual(['a', 'b', 'c']);
        expect(await engine.search(index, { query: 'alph', offset: 5, limit: 5 })).toEqual({
          items: [],
          total: 2,
        });
        await engine.delete(index, ['a']);
        expect((await engine.search(index, { query: 'alpha' })).items.map((d) => d.id)).toEqual([
          'b',
        ]);
      } finally {
        await engine.dropIndex(index);
      }
    },
  );

  it('[3.1.6] shares an attached store with the same parameters, else opens its own', async () => {
    const root = DocumentMongodb.create('app').configure(NOWHERE).attach();
    const opened = vi.spyOn(root, 'connect').mockResolvedValue();
    // The wait and the timeout are the engine's own fields: they don't keep it from sharing.
    const shared = SearchMongo.create('shared')
      .configure({ ...NOWHERE, indexWaitMs: 1000, timeoutMs: 5000 })
      .attach();
    // Shared: the root is opened (the stub leaves it closed, so its client is not there yet).
    await expect(shared.connect()).rejects.toMatchObject({ code: 'leyyo.document.not-open' });
    expect(opened).toHaveBeenCalledOnce();
    // Another database, or other options of the client: a store of its own.
    const own = vi.spyOn(DocumentMongodb.prototype, 'connect').mockResolvedValue();
    const other = SearchMongo.create('other')
      .configure({ ...NOWHERE, database: 'y' })
      .attach();
    await expect(other.connect()).rejects.toMatchObject({ code: 'leyyo.document.not-open' });
    const native = SearchMongo.create('native')
      .configure(NOWHERE)
      .native({ appName: 'search' })
      .attach();
    await expect(native.connect()).rejects.toMatchObject({ code: 'leyyo.document.not-open' });
    expect(own).toHaveBeenCalledTimes(2);
    const stores = own.mock.contexts as DocumentMongodb[];
    expect(stores).not.toContain(root);
    expect(stores[1]?.$leyyo.library).toEqual({ appName: 'search' });
    expect(opened).toHaveBeenCalledOnce();
  });

  it('[3.1.7] several matching stores stop connect with a developer error', async () => {
    DocumentMongodb.create('one').configure(NOWHERE).attach();
    DocumentMongodb.create('two').configure(NOWHERE).attach();
    const engine = SearchMongo.create().configure(NOWHERE).attach();
    await expect(engine.connect()).rejects.toMatchObject({ code: 'leyyo.search.ambiguous-share' });
  });

  it.skipIf(url === undefined)(
    '[3.1.8] keeps the analyzer of a language per text field, and changes the index only when it changes',
    async () => {
      const { store, engine } = await open();
      const index = `leyyo_langs_${String(process.pid)}`;
      const collection = store.connected.db.collection(index);
      await engine.ensureIndex(index, {
        fields: { title: { type: 'text', language: 'en' }, code: 'keyword' },
      });
      try {
        const [made]: Record<string, unknown>[] = await collection
          .listSearchIndexes('search')
          .toArray();
        expect(made?.['latestDefinition']).toMatchObject({
          mappings: { fields: { title: { type: 'string', analyzer: 'lucene.english' } } },
        });
        await engine.upsert(index, [{ id: 'a', title: 'Harbors closed' }]);
        expect((await engine.search(index, { query: 'harbor closed' })).total).toBe(1);
        const updated = vi.spyOn(Object.getPrototypeOf(collection), 'updateSearchIndex');
        await engine.ensureIndex(index, {
          fields: { title: { type: 'text', language: 'en' }, code: 'keyword' },
        });
        expect(updated).not.toHaveBeenCalled();
        await engine.ensureIndex(index, { fields: { title: 'text', code: 'keyword' } });
        expect(updated).toHaveBeenCalledOnce();
        await engine.upsert(index, [{ id: 'a', title: 'Harbors closed' }]);
        // Without a stem, the whole word is needed again.
        expect((await engine.search(index, { query: 'harbor closed' })).total).toBe(0);
      } finally {
        await engine.dropIndex(index);
      }
    },
  );
});

describe('[3.2] config', () => {
  beforeAll(() => {
    // The keys of the machine never reach these tests.
    for (const field of KEYS) {
      for (const prefix of ['SEARCH_MONGO', 'DOCUMENT_MONGODB', 'SEARCH_MONGO_REPORTS']) {
        vi.stubEnv(`${prefix}_${field}`, undefined);
      }
    }
  });

  afterEach(() => {
    searches.$testReset();
    documents.$testReset();
    config.$testReset();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  /** Runs a test with keys stubbed, cleared again after it. */
  const withKeys = (values: Readonly<Record<string, string>>, run: () => void): void => {
    for (const [key, value] of Object.entries(values)) {
      vi.stubEnv(key, value);
    }
    try {
      run();
    } finally {
      for (const key of Object.keys(values)) {
        vi.stubEnv(key, undefined);
      }
    }
  };

  it('[3.2.1] the main name reads SEARCH_MONGO_*', () => {
    withKeys(
      {
        SEARCH_MONGO_URL: 'mongodb://search:27017',
        SEARCH_MONGO_DATABASE: 'docs',
        SEARCH_MONGO_USERNAME: 'reader',
        SEARCH_MONGO_PASSWORD: 'secret',
        SEARCH_MONGO_INDEX_WAIT_MS: '5000',
        SEARCH_MONGO_TIMEOUT_MS: '2000',
      },
      () => {
        const engine = SearchMongo.create().configure(SEARCH_MONGO_CONFIG).attach();
        config.load({ sources: [envSource()] });
        expect(engine.$leyyo.options()).toMatchObject({
          url: 'mongodb://search:27017',
          database: 'docs',
          username: 'reader',
          password: 'secret',
          indexWaitMs: 5000,
          timeoutMs: 2000,
        });
      },
    );
  });

  it('[3.2.2] falls back to DOCUMENT_MONGODB_*, except the secret URL and password', () => {
    withKeys(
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
        expect(options).toMatchObject({
          url: 'mongodb://search:27017',
          database: 'app',
          username: 'app',
        });
        expect(options.password).toBeUndefined();
      },
    );
  });

  it('[3.2.3] another name reads SEARCH_MONGO_<NAME>_*, without the fallback', () => {
    withKeys(
      {
        SEARCH_MONGO_REPORTS_URL: 'mongodb://reports:27017',
        SEARCH_MONGO_REPORTS_DATABASE: 'reports',
        DOCUMENT_MONGODB_USERNAME: 'not-read',
      },
      () => {
        const engine = SearchMongo.create('reports').configure(SEARCH_MONGO_CONFIG).attach();
        config.load({ sources: [envSource()] });
        const options = engine.$leyyo.options();
        expect(options).toMatchObject({ url: 'mongodb://reports:27017', database: 'reports' });
        expect(options.username).toBeUndefined();
      },
    );
  });
});
