import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { provider } from '@leyyo/core';
import {
  SearchAuthenticationError,
  SearchQueryError,
  SearchQuotaError,
  SearchUnavailableError,
  searches,
  type SearchRequest,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import { AxiosProvider } from '@leyyo/http-axios';
import { SolrSearchEngine } from '@leyyo/search-solr';
import { FakeSolrServer } from './fake-server.ts';

// The server tests run when SOLR_URL is set (SolrCloud, http://host:8983/solr); skipped otherwise.
const url = process.env['SOLR_URL'];

/** An attached engine on the server of the tests. */
const attach = (name: string): SolrSearchEngine =>
  SolrSearchEngine.create(name)
    .solr({ url: url ?? '' })
    .attach();

describe.skipIf(url === undefined)('[2] the shared suite on Solr', () => {
  beforeAll(() => {
    // Solr makes a collection slowly.
    AxiosProvider.create().client({ timeoutMs: 120_000 }).attach();
  });

  afterAll(() => {
    provider.$testClear('http-client');
  });

  searchSuite(2, { attach });
});

// Collections are made slowly, more so when every workspace runs at once.
describe('[3.1] Solr', { timeout: 120_000 }, () => {
  beforeAll(() => {
    AxiosProvider.create().client({ timeoutMs: 120_000 }).attach();
  });

  afterAll(() => {
    provider.$testClear('http-client');
  });

  afterEach(() => {
    searches.$testReset();
  });

  it('[3.1.1] a server that cannot be reached stops connect', async () => {
    const engine = SolrSearchEngine.create('missing')
      .search({ timeoutMs: 1000 })
      .solr({ url: 'http://127.0.0.1:1/solr' })
      .attach();
    await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
    expect(engine.isConnected).toBe(false);
  });

  it.skipIf(url === undefined)(
    '[3.1.2] escapes quotes, backslashes and the syntax of Lucene in queries and filters',
    async () => {
      const engine = attach('quoting');
      await engine.connect();
      const index = `leyyo_quote_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, {
          fields: { title: 'text', code: 'keyword', rank: 'number' },
        });
        const odd = 'say "hi" \\ (a OR b) AND c:d* [x TO y] -z';
        await engine.upsert(index, [
          { id: 'a', title: `harbor it's ${odd}`, code: odd, rank: -0.5, note: odd },
          { id: 'b', title: 'harbor town', code: 'EN', rank: 2 },
          { id: 'c', title: 'inland', code: 'en', rank: 16777217 },
        ]);
        expect(await engine.get(index, ['a'])).toEqual([
          { id: 'a', title: `harbor it's ${odd}`, code: odd, rank: -0.5, note: odd },
        ]);
        const ids = async (request: SearchRequest): Promise<string[]> =>
          (await engine.search(index, request)).items.map((d) => d.id);
        expect(await ids({ where: [{ name: 'code', op: 'eq', values: [odd] }] })).toEqual(['a']);
        expect(await ids({ where: [{ name: 'code', op: 'in', values: ['en', odd] }] })).toEqual([
          'a',
          'c',
        ]);
        expect(await ids({ where: [{ name: 'rank', op: 'lt', values: [0] }] })).toEqual(['a']);
        expect(await ids({ where: [{ name: 'rank', op: 'eq', values: [16777217] }] })).toEqual([
          'c',
        ]);
        expect(await ids({ query: "it's HARBOR" })).toEqual(['a']);
        expect(await ids({ query: 'harbor (a OR' })).toEqual(['a']);
        expect((await ids({ query: '"harbor" -' })).sort()).toEqual(['a', 'b']);
        expect(await ids({ query: 'c:d*' })).toEqual(['a']);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  it.skipIf(url === undefined)(
    '[3.1.3] a write to a missing collection fails instead of making it',
    async () => {
      const engine = attach('no-index');
      await engine.connect();
      const index = `leyyo_absent_${String(process.pid)}`;
      engine.define(index, { fields: { title: 'text' } });
      try {
        await expect(engine.upsert(index, [{ id: 'a', title: 'x' }])).rejects.toThrow(
          SearchQueryError,
        );
        await expect(engine.get(index, ['a'])).rejects.toThrow(SearchQueryError);
        await expect(engine.delete(index, ['a'])).rejects.toThrow(SearchQueryError);
        expect(await engine.hasIndex(index)).toBe(false);
      } finally {
        await engine.close();
      }
    },
  );
  it.skipIf(url === undefined)(
    '[3.1.4] the collection guesses no field: one it does not know is refused',
    async () => {
      const engine = attach('no-guess');
      await engine.connect();
      const index = `leyyo_guess_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, { fields: { title: 'text' } });
        await expect(
          engine.native.post(`${index}/update`, [{ id: 'a', guessed: 'x' }], {
            query: { commit: true },
          }),
        ).rejects.toMatchObject({ params: { status: 400 } });
        expect(await engine.count(index)).toBe(0);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );
});

describe('[3.2] Solr on a fake server', () => {
  let server: FakeSolrServer;

  beforeAll(() => {
    server = FakeSolrServer.create().client({ timeoutMs: 1000 }).attach();
  });

  afterAll(() => {
    provider.$testClear('http-client');
  });

  afterEach(() => {
    searches.$testReset();
  });

  it('[3.2.1] maps the HTTP status of an answer', async () => {
    const engine = SolrSearchEngine.create('statuses')
      .solr({ url: 'http://solr:8983/solr' })
      .attach();
    await engine.connect();
    const cases: [number, typeof SearchQueryError][] = [
      [400, SearchQueryError],
      [404, SearchQueryError],
      [401, SearchAuthenticationError],
      [403, SearchAuthenticationError],
      [429, SearchQuotaError],
      [500, SearchUnavailableError],
      [503, SearchUnavailableError],
    ];
    for (const [status, cls] of cases) {
      server.next = { status, text: 'error' };
      await expect(engine.ping(), String(status)).rejects.toThrow(cls);
    }
  });

  it('[3.2.2] sends no correlation id and asks the collections by the Collections API', async () => {
    const engine = SolrSearchEngine.create('requests')
      .solr({ url: 'http://solr:8983/solr' })
      .attach();
    await engine.connect();
    expect(await engine.hasIndex('docs')).toBe(false);
    const last = server.sent.at(-1);
    expect(last?.url).toBe('http://solr:8983/solr/admin/collections?action=LIST');
    const headers = Object.keys(last?.headers ?? {}).map((k) => k.toLowerCase());
    expect(headers).not.toContain('correlation-id');
  });
});
