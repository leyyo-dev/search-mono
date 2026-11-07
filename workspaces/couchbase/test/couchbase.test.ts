import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { documents } from '@leyyo/document';
import { CouchbaseStore } from '@leyyo/document-couchbase';
import { SearchQueryError, SearchUnavailableError, searches } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import { CouchbaseSearchEngine } from '@leyyo/search-couchbase';

// Runs against a Couchbase with the Search service when COUCHBASE_SEARCH_URL is set, with
// COUCHBASE_SEARCH_USER, COUCHBASE_SEARCH_PASSWORD and COUCHBASE_SEARCH_BUCKET; skipped otherwise.
const env = process.env;
const url = env['COUCHBASE_SEARCH_URL'];

/** A store on the server of the tests; the indexes go into the scope `search` of its bucket. */
const storeOf = (name: string): CouchbaseStore =>
  CouchbaseStore.create(name)
    .couchbase({
      url: url ?? 'couchbase://127.0.0.1:1',
      bucket: env['COUCHBASE_SEARCH_BUCKET'] ?? 'leyyo_test',
      scope: '_default',
      username: env['COUCHBASE_SEARCH_USER'] ?? '',
      password: env['COUCHBASE_SEARCH_PASSWORD'] ?? '',
      timeouts: { kvTimeout: 10_000, managementTimeout: 60_000, searchTimeout: 60_000 },
    })
    .attach();

describe.skipIf(url === undefined)('[2] the shared suite on Couchbase', () => {
  const store = storeOf('search-suite');

  // Registered before the suite's own afterAll, so it runs after it: the suite drops first.
  afterAll(async () => {
    await store.close();
  });

  searchSuite(2, { attach: (name) => CouchbaseSearchEngine.create(name).store(store).attach() });
});

// Making a search index takes seconds.
describe('[3.1] Couchbase', { timeout: 120_000 }, () => {
  afterEach(() => {
    searches.$testReset();
    documents.$testReset();
  });

  it('[3.1.1] a missing store stops connect with a developer error', async () => {
    const engine = CouchbaseSearchEngine.create().store('missing').attach();
    await expect(engine.connect()).rejects.toMatchObject({ code: 'leyyo.document.not-found' });
  });

  it('[3.1.2] a server that cannot be reached stops connect', async () => {
    const store = CouchbaseStore.create('nowhere')
      .couchbase({
        url: 'couchbase://127.0.0.1:1',
        bucket: 'x',
        scope: '_default',
        username: 'x',
        password: 'x',
        timeouts: { connectTimeout: 1000, bootstrapTimeout: 1000 },
      })
      .attach();
    const engine = CouchbaseSearchEngine.create('nowhere').store(store).attach();
    await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
    expect(engine.isConnected).toBe(false);
  });

  it.skipIf(url === undefined)(
    '[3.1.3] a write to a missing index fails instead of writing documents',
    async () => {
      const store = storeOf('no-index');
      const engine = CouchbaseSearchEngine.create('no-index').store(store).attach();
      try {
        await engine.connect();
        const index = `leyyo_none_${String(process.pid)}`;
        engine.define(index, { fields: { title: 'text' } });
        await expect(engine.upsert(index, [{ id: 'a', title: 'x' }])).rejects.toThrow(
          SearchQueryError,
        );
        await expect(engine.get(index, ['a'])).rejects.toThrow(SearchQueryError);
        await expect(engine.delete(index, ['a'])).rejects.toThrow(SearchQueryError);
        expect(await engine.hasIndex(index)).toBe(false);
      } finally {
        await engine.close();
        await store.close();
      }
    },
  );

  it.skipIf(url === undefined)(
    '[3.1.4] matches words like the matcher, keeps keywords whole, sorts missing values last, and refuses a field of another type',
    async () => {
      const store = storeOf('words');
      const engine = CouchbaseSearchEngine.create('words').store(store).attach();
      const index = `leyyo_words_${String(process.pid)}`;
      try {
        await engine.connect();
        await engine.ensureIndex(index, {
          fields: { title: { type: 'text', isArray: true }, code: 'keyword', rank: 'number' },
        });
        await engine.upsert(index, [
          { id: 'a', title: ["Don't stop", 'night sky'], code: 'A b', rank: 2 },
          { id: 'b', title: ['Dont'], code: 'a b' },
          { id: 'c', title: ['other'], code: 'x', rank: 1, type: 'kept' },
        ]);
        const ids = async (query: string): Promise<string[]> =>
          (await engine.search(index, { query })).items.map((d) => d.id).sort();
        expect(await ids("don't")).toEqual(['a']);
        expect(await ids('SKY')).toEqual(['a']);
        expect(await ids('d')).toEqual(['a', 'b']);
        const byCode = await engine.search(index, {
          where: [{ name: 'code', op: 'eq', values: ['A b'] }],
        });
        expect(byCode.items.map((d) => d.id)).toEqual(['a']);
        for (const direction of ['asc', 'desc'] as const) {
          const sorted = await engine.search(index, { orderBy: [{ name: 'rank', direction }] });
          expect(sorted.items.map((d) => d.id)).toEqual(
            direction === 'asc' ? ['c', 'a', 'b'] : ['a', 'c', 'b'],
          );
        }
        expect(await engine.get(index, ['c'])).toEqual([
          { id: 'c', title: ['other'], code: 'x', rank: 1, type: 'kept' },
        ]);
        await expect(
          engine.ensureIndex(index, { fields: { title: 'text', code: 'number' } }),
        ).rejects.toThrow(SearchQueryError);
      } finally {
        if (engine.isConnected) {
          await engine.dropIndex(index);
        }
        await engine.close();
        await store.close();
      }
    },
  );
});
