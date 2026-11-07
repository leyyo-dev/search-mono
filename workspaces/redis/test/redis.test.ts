import { afterEach, describe, expect, it } from 'vitest';
import { SearchQueryError, SearchUnavailableError, searches } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import { RedisSearchEngine } from '@leyyo/search-redis';

// Runs when REDIS_SEARCH_URL names a Redis 8 (or Redis Stack); skipped otherwise.
const url = process.env['REDIS_SEARCH_URL'];

/** An attached engine on the server of the tests, with keys of its own. */
const attach = (name: string, keyPrefix = `st${String(process.pid)}:`): RedisSearchEngine =>
  RedisSearchEngine.create(name)
    .redis({ url: url ?? '', keyPrefix })
    .attach();

describe.skipIf(url === undefined)('[2] the shared suite on Redis', () => {
  searchSuite(2, { attach: (name) => attach(name) });
});

describe('[3.1] Redis', { timeout: 60_000 }, () => {
  afterEach(() => {
    searches.$testReset();
  });

  it('[3.1.1] a server that cannot be reached stops connect', async () => {
    const engine = RedisSearchEngine.create('missing')
      .redis({ url: 'redis://127.0.0.1:1', socket: { reconnectStrategy: false } })
      .attach();
    await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
    expect(engine.isConnected).toBe(false);
  });

  it.skipIf(url === undefined)(
    '[3.1.2] a write to a missing index fails instead of writing keys',
    async () => {
      const engine = attach('no-index');
      await engine.connect();
      const index = `leyyo_none_${String(process.pid)}`;
      engine.define(index, { fields: { title: 'text' } });
      await expect(engine.upsert(index, [{ id: 'a', title: 'x' }])).rejects.toThrow(
        SearchQueryError,
      );
      await expect(engine.get(index, ['a'])).rejects.toThrow(SearchQueryError);
      await expect(engine.delete(index, ['a'])).rejects.toThrow(SearchQueryError);
      expect(await engine.native.keys(`st${String(process.pid)}:${index}:*`)).toEqual([]);
      await engine.close();
    },
  );

  it.skipIf(url === undefined)(
    '[3.1.3] keeps keywords whole and case-sensitive, escapes them, and filters arrays of numbers and texts',
    async () => {
      const engine = attach('tags');
      await engine.connect();
      const index = `leyyo_tags_${String(process.pid)}`;
      await engine.ensureIndex(index, {
        fields: {
          title: { type: 'text', isArray: true },
          code: 'keyword',
          scores: { type: 'number', isArray: true },
        },
      });
      try {
        await engine.upsert(index, [
          { id: 'a', title: ['harbor', 'night sky'], code: 'a, b-c {x}|y', scores: [1, 5] },
          { id: 'b', title: ['harbor'], code: 'A, B-C {X}|Y', scores: [3] },
        ]);
        const byCode = await engine.search(index, {
          where: [{ name: 'code', op: 'eq', values: ['a, b-c {x}|y'] }],
        });
        expect(byCode.items.map((d) => d.id)).toEqual(['a']);
        const byScores = await engine.search(index, {
          where: [{ name: 'scores', op: 'includes', values: [1, 5] }],
        });
        expect(byScores.items).toEqual([
          { id: 'a', title: ['harbor', 'night sky'], code: 'a, b-c {x}|y', scores: [1, 5] },
        ]);
        expect((await engine.search(index, { query: 'sky' })).items.map((d) => d.id)).toEqual([
          'a',
        ]);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  it.skipIf(url === undefined)(
    '[3.1.4] adds new fields to an index, and refuses a field of another type',
    async () => {
      const engine = attach('alter');
      await engine.connect();
      const index = `leyyo_alter_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { title: 'text', rank: 'number' } });
      try {
        await engine.upsert(index, [{ id: 'a', title: 'one', rank: 1, lang: 'en' }]);
        await engine.ensureIndex(index, {
          fields: { title: 'text', rank: 'number', lang: 'keyword' },
        });
        // Documents written before FT.ALTER are indexed again in the background; a new write
        // is indexed at once.
        await engine.upsert(index, [{ id: 'a', title: 'one', rank: 1, lang: 'en' }]);
        const found = await engine.search(index, {
          where: [{ name: 'lang', op: 'eq', values: ['en'] }],
        });
        expect(found.items.map((d) => d.id)).toEqual(['a']);
        await expect(
          engine.ensureIndex(index, { fields: { title: 'text', rank: 'keyword' } }),
        ).rejects.toThrow(SearchQueryError);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  it.skipIf(url === undefined)(
    '[3.1.5] a one-letter last word matches as a whole word',
    async () => {
      const engine = attach('short');
      await engine.connect();
      const index = `leyyo_short_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { title: 'text' } });
      try {
        await engine.upsert(index, [
          { id: 'a', title: 'plan b' },
          { id: 'b', title: 'plan backup' },
        ]);
        expect((await engine.search(index, { query: 'plan b' })).items.map((d) => d.id)).toEqual([
          'a',
        ]);
        expect((await engine.search(index, { query: 'plan ba' })).items.map((d) => d.id)).toEqual([
          'b',
        ]);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );
});
