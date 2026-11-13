import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { config, envSource } from '@leyyo/core';
import { documents } from '@leyyo/document';
import {
  DocumentCouchbase,
  type DocumentCouchbaseNative,
  type DocumentCouchbaseOptions,
} from '@leyyo/document-couchbase';
import { SearchQueryError, SearchUnavailableError, searches } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import { SEARCH_COUCHBASE_CONFIG, SearchCouchbase } from '@leyyo/search-couchbase';
import { server } from './server.ts';

// Runs against a Couchbase with the Search service when SEARCH_COUCHBASE_URL (or
// DOCUMENT_COUCHBASE_URL) is set, with the username and bucket of the same keys and
// SEARCH_COUCHBASE_PASSWORD; skipped otherwise.

/** A cluster nobody listens on. */
const NOWHERE: DocumentCouchbaseOptions = {
  url: 'couchbase://127.0.0.1:1',
  username: 'x',
  password: 'x',
  bucket: 'x',
};

/** The SDK's timeouts of the tests: making a search index takes seconds. */
const TIMEOUTS: DocumentCouchbaseNative = {
  timeouts: { kvTimeout: 10_000, managementTimeout: 60_000, searchTimeout: 60_000 },
};

/** An attached store on the server of the tests, which the engines of the same options share. */
const storeOf = (name: string): DocumentCouchbase =>
  DocumentCouchbase.create(name)
    .configure(server ?? NOWHERE)
    .native(TIMEOUTS)
    .attach();

/** An attached engine on the server of the tests. */
const engineOf = (name: string): SearchCouchbase =>
  SearchCouchbase.create(name)
    .configure(server ?? NOWHERE)
    .native(TIMEOUTS)
    .attach();

/** The keys of the configs, cleared for the config tests. */
const KEYS = [
  'URL',
  'USERNAME',
  'PASSWORD',
  'BUCKET',
  'SCOPE',
  'SCAN_LIMIT',
  'WAIT_MS',
  'TIMEOUT_MS',
];

describe.skipIf(server === undefined)('[2] the shared suite on Couchbase', () => {
  // The engines share this attached store (dsr.5.5); attached when the suite runs, so a skipped
  // suite leaves the pool empty.
  let store: DocumentCouchbase | undefined;
  beforeAll(() => {
    store = storeOf('search-suite');
  });

  // Registered before the suite's own afterAll, so it runs after it: the suite drops first.
  afterAll(async () => {
    await store?.close();
  });

  // A search index whose fields changed is built again in the background (2.1.4).
  searchSuite(2, { attach: (name) => engineOf(name), settleMs: 30_000 });
});

// Making a search index takes seconds.
describe('[3.1] Couchbase', { timeout: 120_000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
    searches.$testReset();
    documents.$testReset();
  });

  it('[3.1.2] a server that cannot be reached stops connect', async () => {
    const engine = SearchCouchbase.create('nowhere')
      .configure(NOWHERE)
      .native({ timeouts: { connectTimeout: 1000, bootstrapTimeout: 1000 } })
      .attach();
    await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
    expect(engine.isConnected).toBe(false);
    expect(engine.store).toBeUndefined();
  });

  it.skipIf(server === undefined)(
    '[3.1.3] a write to a missing index fails instead of writing documents',
    async () => {
      const store = storeOf('no-index');
      const engine = engineOf('no-index-search');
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

  it.skipIf(server === undefined)(
    '[3.1.4] matches words like the matcher, keeps keywords whole, sorts missing values last, and refuses a field of another type',
    async () => {
      const store = storeOf('words');
      const engine = engineOf('words-search');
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

  it('[3.1.5] shares an attached store with the same parameters, else opens its own', async () => {
    const root = DocumentCouchbase.create('app').configure(NOWHERE).attach();
    const opened = vi.spyOn(root, 'connect').mockResolvedValue();
    // The wait and the timeout are the engine's own fields: they don't keep it from sharing.
    const shared = SearchCouchbase.create('shared')
      .configure({ ...NOWHERE, waitMs: 1000, timeoutMs: 5000 })
      .attach();
    // Shared: the root is opened (the stub leaves it closed, so its cluster is not there yet).
    await expect(shared.connect()).rejects.toMatchObject({ code: 'leyyo.document.not-open' });
    expect(opened).toHaveBeenCalledOnce();
    // Another bucket: a store of its own, opened with the SDK's options of .native(...).
    const own = vi.spyOn(DocumentCouchbase.prototype, 'connect').mockResolvedValue();
    const other = SearchCouchbase.create('other')
      .configure({ ...NOWHERE, bucket: 'y' })
      .native({ timeouts: { connectTimeout: 500 } })
      .attach();
    await expect(other.connect()).rejects.toMatchObject({ code: 'leyyo.document.not-open' });
    expect(own).toHaveBeenCalledOnce();
    const ownStore = own.mock.contexts[0] as DocumentCouchbase;
    expect(ownStore).not.toBe(root);
    expect(ownStore.$leyyo.library).toEqual({ timeouts: { connectTimeout: 500 } });
    expect(opened).toHaveBeenCalledOnce();
    // The same parameters with other options of the SDK: not shared either.
    const native = SearchCouchbase.create('native')
      .configure(NOWHERE)
      .native({ timeouts: { connectTimeout: 500 } })
      .attach();
    await expect(native.connect()).rejects.toMatchObject({ code: 'leyyo.document.not-open' });
    expect(own).toHaveBeenCalledTimes(2);
    expect(own.mock.contexts[1]).not.toBe(root);
  });

  it('[3.1.6] several matching stores stop connect with a developer error', async () => {
    DocumentCouchbase.create('one').configure(NOWHERE).attach();
    DocumentCouchbase.create('two').configure(NOWHERE).attach();
    const engine = SearchCouchbase.create().configure(NOWHERE).attach();
    await expect(engine.connect()).rejects.toMatchObject({ code: 'leyyo.search.ambiguous-share' });
  });

  it.skipIf(server === undefined)(
    '[3.1.7] maps every language to its analyzer, and takes a changed language in place',
    async () => {
      const store = storeOf('languages');
      const engine = engineOf('languages-search');
      const index = `leyyo_langs_${String(process.pid)}`;
      const analyzers = async (): Promise<Record<string, string | undefined>> => {
        const found = await store.connected.scope.searchIndexes().getIndex(index);
        const params = found.params as {
          mapping: {
            types: Record<
              string,
              { properties: Record<string, { fields: { analyzer?: string }[] }> }
            >;
          };
        };
        const [type] = Object.values(params.mapping.types);
        return Object.fromEntries(
          Object.entries(type?.properties ?? {}).map(([n, p]) => [n, p.fields[0]?.analyzer]),
        );
      };
      try {
        await engine.connect();
        const languages = engine.languages;
        await engine.ensureIndex(index, {
          fields: Object.fromEntries(
            languages.map((l) => [`body_${l}`, { type: 'text', language: l }]),
          ),
        });
        expect(await analyzers()).toMatchObject(
          Object.fromEntries(languages.map((l) => [`body_${l}`, l])),
        );
        await engine.upsert(index, [{ id: 'a', body_en: 'Harbors closed' }]);
        expect((await engine.search(index, { query: 'harbor closed' })).total).toBe(1);
        await engine.ensureIndex(index, {
          fields: { ...Object.fromEntries(languages.map((l) => [`body_${l}`, 'text'])) },
        });
        expect(await analyzers()).toMatchObject({ body_en: 'leyyo_words', body_tr: 'leyyo_words' });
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

describe('[3.2] config', () => {
  beforeAll(() => {
    // The keys of the machine never reach these tests.
    for (const field of KEYS) {
      for (const prefix of ['SEARCH_COUCHBASE', 'DOCUMENT_COUCHBASE', 'SEARCH_COUCHBASE_REPORTS']) {
        vi.stubEnv(`${prefix}_${field}`, undefined);
      }
    }
  });

  afterEach(() => {
    searches.$testReset();
    documents.$testReset();
    config.$testReset();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  /** Runs a test with keys stubbed, cleared again after it. */
  const withKeys = (values: Readonly<Record<string, string>>, run: () => void): void => {
    for (const [key, value] of Object.entries(values)) {
      vi.stubEnv(key, value);
    }
    try {
      run();
    } finally {
      for (const key of Object.keys(values)) {
        vi.stubEnv(key, undefined);
      }
    }
  };

  it('[3.2.1] the main name reads SEARCH_COUCHBASE_*', () => {
    withKeys(
      {
        SEARCH_COUCHBASE_URL: 'couchbase://search',
        SEARCH_COUCHBASE_USERNAME: 'reader',
        SEARCH_COUCHBASE_PASSWORD: 'secret',
        SEARCH_COUCHBASE_BUCKET: 'docs',
        SEARCH_COUCHBASE_SCOPE: 'search',
        SEARCH_COUCHBASE_WAIT_MS: '30000',
        SEARCH_COUCHBASE_TIMEOUT_MS: '2000',
      },
      () => {
        const engine = SearchCouchbase.create().configure(SEARCH_COUCHBASE_CONFIG).attach();
        config.load({ sources: [envSource()] });
        expect(engine.$leyyo.options()).toMatchObject({
          url: 'couchbase://search',
          username: 'reader',
          password: 'secret',
          bucket: 'docs',
          scope: 'search',
          waitMs: 30_000,
          timeoutMs: 2000,
        });
      },
    );
  });

  it('[3.2.2] falls back to DOCUMENT_COUCHBASE_*, except the secret password', () => {
    withKeys(
      {
        DOCUMENT_COUCHBASE_URL: 'couchbase://db',
        DOCUMENT_COUCHBASE_USERNAME: 'app',
        DOCUMENT_COUCHBASE_PASSWORD: 'not-read',
        DOCUMENT_COUCHBASE_BUCKET: 'app',
        SEARCH_COUCHBASE_BUCKET: 'search',
      },
      () => {
        const engine = SearchCouchbase.create().configure(SEARCH_COUCHBASE_CONFIG).attach();
        config.load({ sources: [envSource()] });
        const options = engine.$leyyo.options();
        expect(options).toMatchObject({
          url: 'couchbase://db',
          username: 'app',
          bucket: 'search',
          scope: '_default',
        });
        expect(options.password).toBeUndefined();
      },
    );
  });

  it('[3.2.3] another name reads SEARCH_COUCHBASE_<NAME>_*, without the fallback', () => {
    withKeys(
      {
        SEARCH_COUCHBASE_REPORTS_URL: 'couchbase://reports',
        SEARCH_COUCHBASE_REPORTS_USERNAME: 'reports',
        SEARCH_COUCHBASE_REPORTS_BUCKET: 'reports',
        DOCUMENT_COUCHBASE_SCOPE: 'not-read',
      },
      () => {
        const engine = SearchCouchbase.create('reports')
          .configure(SEARCH_COUCHBASE_CONFIG)
          .attach();
        config.load({ sources: [envSource()] });
        expect(engine.$leyyo.options()).toMatchObject({
          url: 'couchbase://reports',
          username: 'reports',
          bucket: 'reports',
          scope: '_default',
        });
      },
    );
  });
});
