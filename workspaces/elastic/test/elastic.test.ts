import { afterEach, describe, expect, it } from 'vitest';
import { SearchQueryError, SearchUnavailableError, searches } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import { ElasticSearchEngine } from '@leyyo/search-elastic';

const url = process.env['ELASTIC_URL'];

describe.skipIf(url === undefined)('[2] the shared suite on Elasticsearch', () => {
  searchSuite(2, {
    attach: (name) =>
      ElasticSearchEngine.create(name)
        .elasticsearch({ node: url ?? '' })
        .attach(),
  });
});

// Writes wait for the server, which is slow when every workspace runs at once.
describe('[3.1] Elasticsearch', { timeout: 60_000 }, () => {
  afterEach(() => {
    searches.$testReset();
  });

  it('[3.1.1] a server that cannot be reached stops connect', async () => {
    const engine = ElasticSearchEngine.create('missing')
      .elasticsearch({ node: 'http://127.0.0.1:1', maxRetries: 0, requestTimeout: 1000 })
      .attach();
    await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
    expect(engine.isConnected).toBe(false);
  });

  it.skipIf(url === undefined)(
    '[3.1.2] maps the declared fields, keeps undeclared ones out of the mapping',
    async () => {
      const engine = ElasticSearchEngine.create('mapping')
        .elasticsearch({ node: url ?? '' })
        .attach();
      await engine.connect();
      const index = `leyyo_mapping_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, {
          fields: { title: 'text', at: 'date', tags: { type: 'keyword', isArray: true } },
        });
        await engine.upsert(index, [{ id: 'a', title: 'x', at: '2024-01-01T00:00:00.000Z', n: 1 }]);
        const mapping = await engine.native.indices.getMapping({ index });
        expect(mapping[index]?.mappings).toEqual({
          dynamic: 'false',
          properties: {
            id: { type: 'keyword' },
            title: { type: 'text' },
            at: { type: 'date', format: 'epoch_millis' },
            tags: { type: 'keyword' },
          },
        });
        const stored = await engine.native.get({ index, id: 'a' });
        expect(stored._source).toEqual({ id: 'a', title: 'x', at: 1704067200000, n: 1 });
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  it.skipIf(url === undefined)(
    '[3.1.3] a write to an index that does not exist is SearchQueryError and makes none',
    async () => {
      const engine = ElasticSearchEngine.create('no-index')
        .elasticsearch({ node: url ?? '' })
        .attach();
      await engine.connect();
      const index = `leyyo_missing_${String(process.pid)}`;
      engine.define(index, { fields: { title: 'text' } });
      try {
        await expect(engine.upsert(index, [{ id: 'a', title: 'x' }])).rejects.toThrow(
          SearchQueryError,
        );
        await expect(engine.get(index, ['a'])).rejects.toThrow(SearchQueryError);
        await expect(engine.delete(index, ['a'])).rejects.toThrow(SearchQueryError);
        expect(await engine.hasIndex(index)).toBe(false);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  it.skipIf(url === undefined)(
    '[3.1.4] the words of a query may be spread over several text fields',
    async () => {
      const engine = ElasticSearchEngine.create('fields')
        .elasticsearch({ node: url ?? '' })
        .attach();
      await engine.connect();
      const index = `leyyo_fields_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, {
          fields: { title: 'text', notes: { type: 'text', isArray: true } },
        });
        await engine.upsert(index, [
          { id: 'a', title: 'Harbor', notes: ['town walls'] },
          { id: 'b', title: 'Harbor town' },
          { id: 'c', title: 'Inland', notes: ['no sea'] },
        ]);
        const ids = async (query: string): Promise<string[]> =>
          (await engine.search(index, { query })).items.map((d) => d.id).sort();
        expect(await ids('harbor wal')).toEqual(['a']);
        expect(await ids('HARBOR to')).toEqual(['a', 'b']);
        expect(await ids('harbor - town')).toEqual(['a', 'b']);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );
});
