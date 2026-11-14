import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, ConfigLoadError, envSource, registry, Sealed } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { SearchQueryError, SearchUnavailableError, searches } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import {
  SEARCH_MANTICORE_CONFIG,
  SearchManticore,
  SearchManticoreConfig,
} from '@leyyo/search-manticore';

// Runs against a server when SEARCH_MANTICORE_URL is set; skipped otherwise.
const env = testTool.envOf('SEARCH_MANTICORE');
const url = env['url'];

/** An attached engine on the server of the tests. */
const attach = (name: string): SearchManticore =>
  SearchManticore.create(name)
    .configure({ url: url ?? '' })
    .attach();

describe.skipIf(url === undefined)('[2] the shared suite on Manticore Search', () => {
  searchSuite(2, { attach });
});

describe('[3.1] Manticore Search', { timeout: 60_000 }, () => {
  afterEach(() => {
    searches.$testReset();
  });

  it('[3.1.1] a server that cannot be reached stops connect', async () => {
    const engine = SearchManticore.create('missing')
      .configure({ url: 'http://127.0.0.1:1' })
      .native({ timeout: 1000 })
      .attach();
    await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
    expect(engine.isConnected).toBe(false);
  });

  it.skipIf(url === undefined)(
    '[3.1.2] keeps quotes, backslashes and the case of keywords and ids exact',
    async () => {
      const engine = attach('quoting');
      await engine.connect();
      const index = `leyyo_quote_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, {
          fields: { title: 'text', code: 'keyword', rank: 'number' },
        });
        const odd = 'it\'s \\ "q" \n ç 😀';
        await engine.upsert(index, [
          { id: 'a', title: `harbor ${odd}`, code: odd, rank: 0.1234567, note: odd },
          { id: 'A', title: 'harbor', code: 'EN', rank: 16777217 },
          { id: 'b', title: 'harbor', code: 'en', rank: 2 },
        ]);
        expect(await engine.get(index, ['a'])).toEqual([
          { id: 'a', title: `harbor ${odd}`, code: odd, rank: 0.1234567, note: odd },
        ]);
        const ids = async (...where: Parameters<typeof engine.search>[1][]): Promise<string[]> =>
          (await engine.search(index, where[0])).items.map((d) => d.id);
        expect(await ids({ where: [{ name: 'code', op: 'eq', values: [odd] }] })).toEqual(['a']);
        expect(await ids({ where: [{ name: 'code', op: 'eq', values: ['en'] }] })).toEqual(['b']);
        expect(await ids({ where: [{ name: 'id', op: 'eq', values: ['a'] }] })).toEqual(['a']);
        expect(await ids({ where: [{ name: 'rank', op: 'eq', values: [16777217] }] })).toEqual([
          'A',
        ]);
        expect(await ids({ where: [{ name: 'rank', op: 'eq', values: [0.1234567] }] })).toEqual([
          'a',
        ]);
        expect(await ids({ orderBy: [{ name: 'code', direction: 'asc' }] })).toEqual([
          'A',
          'b',
          'a',
        ]);
        expect(await ids({ query: "it's HARBOR" })).toEqual(['a']);
        expect(await ids({ query: 'harbor', orderBy: [{ name: 'id', direction: 'asc' }] })).toEqual(
          ['A', 'a', 'b'],
        );
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  it.skipIf(url === undefined)(
    '[3.1.3] a document without a field meets the negations and sorts last',
    async () => {
      const engine = attach('missing-fields');
      await engine.connect();
      const index = `leyyo_missing_${String(process.pid)}`;
      try {
        await engine.ensureIndex(index, {
          fields: { title: 'text', lang: 'keyword', year: 'number', isDraft: 'boolean' },
        });
        await engine.upsert(index, [
          { id: 'a', lang: 'en', year: 2020, isDraft: false },
          { id: 'b', title: 'only a title' },
          { id: 'c', lang: 'tr', year: 0, isDraft: true },
        ]);
        const ids = async (...where: Parameters<typeof engine.search>[1][]): Promise<string[]> =>
          (await engine.search(index, where[0])).items.map((d) => d.id);
        expect(await ids({ where: [{ name: 'year', op: 'lt', values: [10] }] })).toEqual(['c']);
        expect(await ids({ where: [{ name: 'isDraft', op: 'eq', values: [false] }] })).toEqual([
          'a',
        ]);
        expect(await ids({ where: [{ name: 'lang', op: 'not-eq', values: ['en'] }] })).toEqual([
          'b',
          'c',
        ]);
        expect(await ids({ where: [{ name: 'year', op: 'not-in', values: [0] }] })).toEqual([
          'a',
          'b',
        ]);
        expect(await ids({ orderBy: [{ name: 'year', direction: 'asc' }] })).toEqual([
          'c',
          'a',
          'b',
        ]);
        expect(await ids({ orderBy: [{ name: 'lang', direction: 'desc' }] })).toEqual([
          'c',
          'a',
          'b',
        ]);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );

  it.skipIf(url === undefined)(
    '[3.1.4] a write to a missing index fails instead of making it',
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
    '[3.1.5] synonyms of a second ensureIndex apply in place; the last word stays a prefix',
    async () => {
      const engine = attach('same');
      await engine.connect();
      const index = `leyyo_same_${String(process.pid)}`;
      await engine.ensureIndex(index, { fields: { name: 'text' } });
      const found = async (query: string): Promise<string[]> =>
        (await engine.search(index, { query })).items.map((d) => d.id).sort();
      try {
        await engine.upsert(index, [
          { id: 's1', name: 'Red sofa' },
          { id: 's2', name: 'Blue couch' },
        ]);
        expect(await found('couch')).toEqual(['s2']);
        await engine.ensureIndex(index, {
          fields: { name: 'text' },
          synonyms: [['sofa', 'couch']],
        });
        expect(await found('couch')).toEqual(['s1', 's2']);
        expect(await found('red couch')).toEqual(['s1']);
        expect(await found('blue cou')).toEqual(['s2']);
      } finally {
        await engine.dropIndex(index);
        await engine.close();
      }
    },
  );
});

describe('[3.2] config', () => {
  afterEach(() => {
    searches.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  it('[3.2.1] reads SEARCH_MANTICORE_*, and SEARCH_MANTICORE_<NAME>_* for a named engine', () => {
    vi.stubEnv('SEARCH_MANTICORE_URL', 'http://manticore:9308');
    vi.stubEnv('SEARCH_MANTICORE_USERNAME', 'user');
    vi.stubEnv('SEARCH_MANTICORE_PASSWORD', 'secret');
    vi.stubEnv('SEARCH_MANTICORE_TOKEN', 'token');
    vi.stubEnv('SEARCH_MANTICORE_TIMEOUT_MS', '5000');
    vi.stubEnv('SEARCH_MANTICORE_DOCS_URL', 'http://docs:9308');
    const main = SearchManticore.create().configure(SEARCH_MANTICORE_CONFIG).attach();
    const docs = SearchManticore.create('docs').configure(SEARCH_MANTICORE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    expect(main.$leyyo.options()).toMatchObject({
      url: 'http://manticore:9308',
      username: 'user',
      password: 'secret',
      token: 'token',
      timeoutMs: 5000,
    });
    expect(docs.$leyyo.options()).toMatchObject({ url: 'http://docs:9308' });
  });

  it('[3.2.2] a missing config stops connect with the config error', async () => {
    vi.stubEnv('SEARCH_MANTICORE_URL', undefined);
    const engine = SearchManticore.create().configure(SEARCH_MANTICORE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await expect(engine.connect()).rejects.toBeInstanceOf(ConfigLoadError);
  });

  it('[3.2.3] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchManticoreConfig)[] = [
      'url',
      'username',
      'password',
      'token',
      'timeoutMs',
    ];
    expect(fields.filter((f) => registry.has(SearchManticoreConfig, sealed, f))).toEqual([
      'url',
      'username',
      'password',
      'token',
    ]);
  });
});
