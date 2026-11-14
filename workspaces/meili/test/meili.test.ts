import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  config,
  ConfigLoadError,
  envSource,
  registry,
  Sealed,
  sourceHookTool,
  type SourceOpened,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  SearchAuthenticationError,
  SearchQueryError,
  SearchUnavailableError,
  searches,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import { SEARCH_MEILI_CONFIG, SearchMeili, SearchMeiliConfig } from '@leyyo/search-meili';

// Runs against a server when SEARCH_MEILI_URL is set (with SEARCH_MEILI_API_KEY for a server with
// a master key); skipped otherwise.
const env = testTool.envOf('SEARCH_MEILI');
const url = env['url'];
const apiKey = env['apiKey'];
const server = { url: url ?? '', ...(apiKey === undefined ? {} : { apiKey }) };

/** An attached engine on the server of the tests. */
const attach = (name: string): SearchMeili => SearchMeili.create(name).configure(server).attach();

describe.skipIf(url === undefined)('[2] the shared suite on Meilisearch', () => {
  searchSuite(2, { attach });
});

// Writes wait for the server, which is slow when every workspace runs at once.
describe('[3.1] Meilisearch', { timeout: 60_000 }, () => {
  afterEach(() => {
    searches.$testReset();
  });

  it('[3.1.1] a server that cannot be reached stops connect', async () => {
    const engine = SearchMeili.create('missing')
      .configure({ url: 'http://127.0.0.1:1' })
      .native({ timeout: 1000 })
      .attach();
    await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
    expect(engine.isConnected).toBe(false);
  });

  it.skipIf(url === undefined)('[3.1.2] a wrong API key stops connect', async () => {
    const engine = SearchMeili.create('wrong-key')
      .configure({ url: url ?? '', apiKey: 'wrong-key' })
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

describe('[3.2] config', () => {
  afterEach(() => {
    searches.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  it('[3.2.1] reads SEARCH_MEILI_*, and SEARCH_MEILI_<NAME>_* for a named engine', () => {
    vi.stubEnv('SEARCH_MEILI_URL', 'http://meili:7700');
    vi.stubEnv('SEARCH_MEILI_API_KEY', 'secret');
    vi.stubEnv('SEARCH_MEILI_TIMEOUT_MS', '5000');
    vi.stubEnv('SEARCH_MEILI_DOCS_URL', 'http://docs:7700');
    const main = SearchMeili.create().configure(SEARCH_MEILI_CONFIG).attach();
    const docs = SearchMeili.create('docs').configure(SEARCH_MEILI_CONFIG).attach();
    config.load({ sources: [envSource()] });
    expect(main.$leyyo.options()).toMatchObject({
      url: 'http://meili:7700',
      apiKey: 'secret',
      timeoutMs: 5000,
    });
    expect(docs.$leyyo.options()).toMatchObject({ url: 'http://docs:7700' });
  });

  it('[3.2.2] a missing config stops connect with the config error', async () => {
    vi.stubEnv('SEARCH_MEILI_URL', undefined);
    const engine = SearchMeili.create().configure(SEARCH_MEILI_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await expect(engine.connect()).rejects.toBeInstanceOf(ConfigLoadError);
  });

  it('[3.2.3] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchMeiliConfig)[] = ['url', 'apiKey', 'timeoutMs'];
    expect(fields.filter((f) => registry.has(SearchMeiliConfig, sealed, f))).toEqual([
      'url',
      'apiKey',
    ]);
  });
});

describe('[3.3] hooks', () => {
  afterEach(() => {
    searches.$testReset();
    vi.restoreAllMocks();
  });

  it('[3.3.1] a @Secret field given in options goes out as a digest, never in clear', async () => {
    // No server: the client is not created, only the base's open and close run.
    const proto = SearchMeili.prototype as unknown as {
      open(): Promise<unknown>;
      shut(): Promise<void>;
    };
    vi.spyOn(proto, 'open').mockResolvedValue({});
    vi.spyOn(proto, 'shut').mockResolvedValue(undefined);
    const key = { id: 'k1', secret: 'hook-key' };
    const opened: SourceOpened[] = [];
    searches.hook({ opened: (e) => void opened.push(e) }, { digestKey: key });
    const engine = SearchMeili.create()
      .configure({ url: 'http://meili:7700', apiKey: 'Fener77!!' })
      .attach();
    await engine.connect();
    await engine.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(opened[0]).toMatchObject({
      area: 'search',
      tech: 'meili',
      given: 'options',
      fields: { url: 'http://meili:7700' },
    });
    expect(opened[0]?.fields['apiKey']).toEqual(sourceHookTool.digest('Fener77!!', key));
    expect(JSON.stringify(opened)).not.toContain('Fener77');
  });
});
