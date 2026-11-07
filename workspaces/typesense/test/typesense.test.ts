import { afterEach, describe, expect, it } from 'vitest';
import {
  SearchAuthenticationError,
  SearchQueryError,
  SearchUnavailableError,
  searches,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import { TypesenseSearchEngine } from '@leyyo/search-typesense';

const url = process.env['TYPESENSE_URL'];
const key = process.env['TYPESENSE_KEY'];

/** An attached engine on the server of the tests, with the key given. */
const attach = (name: string, apiKey = key ?? ''): TypesenseSearchEngine =>
  TypesenseSearchEngine.create(name)
    .typesense({
      nodes: [{ url: url ?? '' }],
      apiKey,
      connectionTimeoutSeconds: 30,
      logLevel: 'silent',
    })
    .attach();

describe.skipIf(url === undefined)('[2] the shared suite on Typesense', () => {
  searchSuite(2, { attach: (name) => attach(name) });
});

// Writes wait for the server, which is slow when every workspace runs at once.
describe('[3.1] Typesense', { timeout: 60_000 }, () => {
  afterEach(() => {
    searches.$testReset();
  });

  it('[3.1.1] a server that cannot be reached stops connect', async () => {
    const engine = TypesenseSearchEngine.create('missing')
      .typesense({
        nodes: [{ url: 'http://127.0.0.1:1' }],
        apiKey: 'none',
        numRetries: 0,
        connectionTimeoutSeconds: 1,
        logLevel: 'silent',
      })
      .attach();
    await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
    expect(engine.isConnected).toBe(false);
  });

  it.skipIf(url === undefined)('[3.1.2] a wrong API key stops connect', async () => {
    const engine = attach('wrong-key', 'wrong-key');
    await expect(engine.connect()).rejects.toThrow(SearchAuthenticationError);
    expect(engine.isConnected).toBe(false);
  });

  it.skipIf(url === undefined)(
    '[3.1.3] writes and reads of a missing index are SearchQueryError',
    async () => {
      const engine = attach('no-index');
      await engine.connect();
      const index = `leyyo_none_${String(process.pid)}`;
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
    '[3.1.4] escapes texts in filters, and keeps the copy of the id out of documents',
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
      expect(found.items).toEqual([
        { id: 'a', title: 'harbor', code: 'say `hi` \\ there && x:=[y]' },
      ]);
      const stored = await engine.native.collections(index).documents('b').retrieve();
      expect(stored).toMatchObject({ id: 'b', _id: 'b' });
      await engine.dropIndex(index);
      await engine.close();
    },
  );

  it.skipIf(url === undefined)('[3.1.5] changes the type of a field of an index', async () => {
    const engine = attach('retype');
    await engine.connect();
    const index = `leyyo_retype_${String(process.pid)}`;
    await engine.ensureIndex(index, { fields: { code: 'number' } });
    await engine.ensureIndex(index, { fields: { code: 'keyword' } });
    const { fields } = await engine.native.collections(index).retrieve();
    expect(fields.find((f) => f.name === 'code')).toMatchObject({ type: 'string', sort: true });
    await engine.dropIndex(index);
    await engine.close();
  });
});
