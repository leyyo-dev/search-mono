import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, ConfigLoadError, envSource, registry, Sealed } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  SearchAuthenticationError,
  SearchQueryError,
  SearchUnavailableError,
  searches,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import {
  SEARCH_TYPESENSE_CONFIG,
  SearchTypesense,
  SearchTypesenseConfig,
} from '@leyyo/search-typesense';

// Runs against a server when SEARCH_TYPESENSE_NODES (`;` between the nodes) and
// SEARCH_TYPESENSE_API_KEY are set; skipped otherwise.
const env = testTool.envOf('SEARCH_TYPESENSE');
const url = env['nodes'];
const key = env['apiKey'];

/** An attached engine on the server of the tests, with the key given. */
const attach = (name: string, apiKey = key ?? ''): SearchTypesense =>
  SearchTypesense.create(name)
    .configure({ nodes: (url ?? '').split(';'), apiKey })
    .native({ connectionTimeoutSeconds: 30, logLevel: 'silent' })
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
    const engine = SearchTypesense.create('missing')
      .configure({ nodes: ['http://127.0.0.1:1'], apiKey: 'none' })
      .native({ numRetries: 0, connectionTimeoutSeconds: 1, logLevel: 'silent' })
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

  it.skipIf(url === undefined)(
    '[3.1.6] brings the language and the synonyms of an existing index to the spec',
    async () => {
      const engine = attach('settings');
      await engine.connect();
      const index = `leyyo_settings_${String(process.pid)}`;
      await engine.ensureIndex(index, {
        fields: { name: 'text' },
        synonyms: [
          ['sofa', 'couch'],
          ['tv', 'television'],
        ],
      });
      await engine.ensureIndex(index, {
        fields: { name: { type: 'text', language: 'de' } },
        synonyms: [['sofa', 'couch']],
      });
      const { fields } = await engine.native.collections(index).retrieve();
      expect(fields.find((f) => f.name === 'name')).toMatchObject({ locale: 'de', stem: true });
      const { synonyms } = await engine.native.apiCall.get<{ synonyms: { id: string }[] }>(
        `/collections/${index}/synonyms`,
      );
      expect(synonyms.map((s) => s.id)).toEqual(['leyyo-0']);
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

  it('[3.2.1] reads SEARCH_TYPESENSE_*, and SEARCH_TYPESENSE_<NAME>_* for a named engine', () => {
    vi.stubEnv('SEARCH_TYPESENSE_NODES', 'http://a:8108;http://b:8108');
    vi.stubEnv('SEARCH_TYPESENSE_API_KEY', 'secret');
    vi.stubEnv('SEARCH_TYPESENSE_TIMEOUT_MS', '5000');
    vi.stubEnv('SEARCH_TYPESENSE_DOCS_NODES', 'http://docs:8108');
    vi.stubEnv('SEARCH_TYPESENSE_DOCS_API_KEY', 'docs-secret');
    const main = SearchTypesense.create().configure(SEARCH_TYPESENSE_CONFIG).attach();
    const docs = SearchTypesense.create('docs').configure(SEARCH_TYPESENSE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    expect(main.$leyyo.options()).toMatchObject({
      nodes: ['http://a:8108', 'http://b:8108'],
      apiKey: 'secret',
      timeoutMs: 5000,
    });
    expect(docs.$leyyo.options()).toMatchObject({
      nodes: ['http://docs:8108'],
      apiKey: 'docs-secret',
    });
  });

  it('[3.2.2] a missing config stops connect with the config error', async () => {
    vi.stubEnv('SEARCH_TYPESENSE_NODES', 'http://a:8108');
    vi.stubEnv('SEARCH_TYPESENSE_API_KEY', undefined);
    const engine = SearchTypesense.create().configure(SEARCH_TYPESENSE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await expect(engine.connect()).rejects.toBeInstanceOf(ConfigLoadError);
  });

  it('[3.2.3] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchTypesenseConfig)[] = ['nodes', 'apiKey', 'timeoutMs'];
    expect(fields.filter((f) => registry.has(SearchTypesenseConfig, sealed, f))).toEqual([
      'nodes',
      'apiKey',
    ]);
  });
});
