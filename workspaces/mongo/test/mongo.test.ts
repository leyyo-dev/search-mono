import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { documents } from '@leyyo/document';
import { MongoStore } from '@leyyo/document-mongodb';
import {
  SearchAuthenticationError,
  SearchQueryError,
  SearchQuotaError,
  SearchUnavailableError,
  searches,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import { MongoSearchEngine } from '@leyyo/search-mongo';

// Runs against a MongoDB with Atlas Search (Atlas, `mongodb/mongodb-atlas-local`) when
// MONGO_SEARCH_URL is set (mongodb://host:27017/database?directConnection=true); skipped otherwise.
const url = process.env['MONGO_SEARCH_URL'];

/** The store's options from a connection URL. */
function storeOf(value: string): { url: string; database: string } {
  const parsed = new URL(value);
  return {
    url: `${parsed.protocol}//${parsed.host}/${parsed.search}`,
    database: parsed.pathname.slice(1),
  };
}

/** An error of the driver, by its name and code. */
const mongoError = (name: string, code?: number): Error =>
  Object.assign(new Error('mongo failed'), { name, code });

describe.skipIf(url === undefined)('[2] the shared suite on MongoDB Atlas Search', () => {
  const store = MongoStore.create('search-suite')
    .mongo(storeOf(url ?? 'mongodb://127.0.0.1:1/x'))
    .attach();

  // Registered before the suite's own afterAll, so it runs after it: the suite drops first.
  afterAll(async () => {
    await store.close();
  });

  searchSuite(2, {
    attach: (name) => MongoSearchEngine.create(name).store(store).attach(),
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
    searches.$testReset();
    documents.$testReset();
  });

  /** A store on the server of the tests, and an open engine on it. */
  const open = async (): Promise<{ store: MongoStore; engine: MongoSearchEngine }> => {
    const store = MongoStore.create('mongo')
      .mongo(storeOf(url ?? ''))
      .attach();
    const engine = MongoSearchEngine.create('mongo-search').store(store).attach();
    await engine.connect();
    return { store, engine };
  };

  it('[3.1.1] a server that cannot be reached stops connect', async () => {
    const store = MongoStore.create()
      .mongo({ url: 'mongodb://127.0.0.1:1', database: 'x', serverSelectionTimeoutMS: 500 })
      .attach();
    const engine = MongoSearchEngine.create().store(store).attach();
    await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
  });

  it('[3.1.2] a missing store stops connect with a developer error', async () => {
    const engine = MongoSearchEngine.create().store('missing').attach();
    await expect(engine.connect()).rejects.toMatchObject({ code: 'leyyo.document.not-found' });
  });

  it('[3.1.3] maps the errors of the driver', () => {
    const engine = MongoSearchEngine.create().attach();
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
});
