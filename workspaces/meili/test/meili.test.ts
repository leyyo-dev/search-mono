import { afterEach, describe, expect, it } from 'vitest';
import {
  SearchAuthenticationError,
  SearchQueryError,
  SearchUnavailableError,
  searches,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import { MeiliSearchEngine } from '@leyyo/search-meili';

const url = process.env['MEILI_URL'];
const key = process.env['MEILI_KEY'];

/** An attached engine on the server of the tests. */
const attach = (name: string): MeiliSearchEngine =>
  MeiliSearchEngine.create(name)
    .meilisearch({ host: url ?? '', ...(key === undefined ? {} : { apiKey: key }) })
    .attach();

describe.skipIf(url === undefined)('[2] the shared suite on Meilisearch', () => {
  searchSuite(2, { attach });
});

// Writes wait for the server, which is slow when every workspace runs at once.
describe('[3.1] Meilisearch', { timeout: 60_000 }, () => {
  afterEach(() => {
    searches.$testReset();
  });

  it('[3.1.1] a server that cannot be reached stops connect', async () => {
    const engine = MeiliSearchEngine.create('missing')
      .meilisearch({ host: 'http://127.0.0.1:1', timeout: 1000 })
      .attach();
    await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
    expect(engine.isConnected).toBe(false);
  });

  it.skipIf(url === undefined)('[3.1.2] a wrong API key stops connect', async () => {
    const engine = MeiliSearchEngine.create('wrong-key')
      .meilisearch({ host: url ?? '', apiKey: 'wrong-key' })
      .attach();
    await expect(engine.connect()).rejects.toThrow(SearchAuthenticationError);
    expect(engine.isConnected).toBe(false);
  });

  it.skipIf(url === undefined)(
    '[3.1.3] a write to a missing index fails instead of making it',
    async () => {
      const engine = attach('no-auto-index');
      await engine.connect();
      const index = `leyyo_auto_${String(process.pid)}`;
      engine.define(index, { fields: { title: 'text' } });
      await expect(engine.upsert(index, [{ id: 'a', title: 'x' }])).rejects.toThrow(
        SearchQueryError,
      );
      await expect(engine.delete(index, ['a'])).rejects.toThrow(SearchQueryError);
      await expect(engine.get(index, ['a'])).rejects.toThrow(SearchQueryError);
      expect(await engine.hasIndex(index)).toBe(false);
      await engine.close();
    },
  );

  it.skipIf(url === undefined)(
    '[3.1.4] quotes texts in filters, and sorts before relevance',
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
      expect(found.items.map((d) => d.id)).toEqual(['a']);
      const sorted = await engine.search(index, {
        query: 'harbor',
        orderBy: [{ name: 'rank', direction: 'desc' }],
      });
      expect(sorted.items.map((d) => d.id)).toEqual(['b', 'a']);
      await engine.dropIndex(index);
      await engine.close();
    },
  );
});
