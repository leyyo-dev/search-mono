import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { config, envSource, registry, Sealed } from '@leyyo/core';
import { documents } from '@leyyo/document';
import {
  DocumentCouchbase,
  type DocumentCouchbaseNative,
  type DocumentCouchbaseOptions,
} from '@leyyo/document-couchbase';
import { couchbase } from '@leyyo/document-couchbase/sdk';
import {
  SearchEngineError,
  SearchQueryError,
  SearchQuotaError,
  SearchTimeoutError,
  SearchUnavailableError,
  searches,
} from '@leyyo/search';
import { searchKeys, searchSuite } from '@leyyo/search-testing';
import {
  SEARCH_COUCHBASE_CONFIG,
  SearchCouchbase,
  SearchCouchbaseConfig,
} from '@leyyo/search-couchbase';
import { vitestKit } from '@leyyo/test/vitest';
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
  'PREFIX',
  'TIMEOUT_MS',
];

describe.skipIf(server === undefined)('the shared suite on Couchbase', () => {
  vitestKit.useRealRun({
    package: '@leyyo/search-couchbase',
    target: 'Couchbase Server 8.0.3 (couchbase/server:8.0.3)',
    kind: 'container',
  });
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
describe('Couchbase', { timeout: 120_000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
    searches.$testReset();
    documents.$testReset();
  });

  test('[search-t176] a server that cannot be reached stops connect', async () => {
    const engine = SearchCouchbase.create('nowhere')
      .configure(NOWHERE)
      .native({ timeouts: { connectTimeout: 1000, bootstrapTimeout: 1000 } })
      .attach();
    await assert.rejects(engine.connect(), SearchUnavailableError);
    assert.equal(engine.isConnected, false);
    assert.equal(engine.store, undefined);
  });

  test.skipIf(server === undefined)(
    '[search-t177] a write to a missing index fails instead of writing documents',
    async () => {
      const store = storeOf('no-index');
      const engine = engineOf('no-index-search');
      try {
        await engine.connect();
        const index = `leyyo_none_${String(process.pid)}`;
        engine.define(index, { fields: { title: 'text' } });
        await assert.rejects(engine.upsert(index, [{ id: 'a', title: 'x' }]), SearchQueryError);
        await assert.rejects(engine.get(index, ['a']), SearchQueryError);
        await assert.rejects(engine.delete(index, ['a']), SearchQueryError);
        assert.equal(await engine.hasIndex(index), false);
      } finally {
        await engine.close();
        await store.close();
      }
    },
  );

  test.skipIf(server === undefined)(
    '[search-t178] matches words like the matcher, keeps keywords whole, sorts missing values last, and refuses a field of another type',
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
        testMatch.same(await ids("don't"), ['a']);
        testMatch.same(await ids('SKY'), ['a']);
        testMatch.same(await ids('d'), ['a', 'b']);
        const byCode = await engine.search(index, {
          where: [{ name: 'code', op: 'eq', values: ['A b'] }],
        });
        testMatch.same(
          byCode.items.map((d) => d.id),
          ['a'],
        );
        for (const direction of ['asc', 'desc'] as const) {
          const sorted = await engine.search(index, { orderBy: [{ name: 'rank', direction }] });
          testMatch.same(
            sorted.items.map((d) => d.id),
            direction === 'asc' ? ['c', 'a', 'b'] : ['a', 'c', 'b'],
          );
        }
        testMatch.same(await engine.get(index, ['c']), [
          { id: 'c', title: ['other'], code: 'x', rank: 1, type: 'kept' },
        ]);
        await assert.rejects(
          engine.ensureIndex(index, { fields: { title: 'text', code: 'number' } }),
          SearchQueryError,
        );
      } finally {
        if (engine.isConnected) {
          await engine.dropIndex(index);
        }
        await engine.close();
        await store.close();
      }
    },
  );

  test('[search-t179] shares an attached store with the same parameters, else opens its own', async () => {
    const root = DocumentCouchbase.create('app').configure(NOWHERE).attach();
    const opened = vi.spyOn(root, 'connect').mockResolvedValue();
    // The wait and the timeout are the engine's own fields: they don't keep it from sharing.
    const shared = SearchCouchbase.create('shared')
      .configure({ ...NOWHERE, waitMs: 1000, timeoutMs: 5000 })
      .attach();
    // Shared: the root is opened (the stub leaves it closed, so its cluster is not there yet).
    await assert.rejects(shared.connect(), testMatch.error({ code: 'leyyo.document.not-open' }));
    assert.equal(opened.mock.calls.length, 1);
    // Another bucket: a store of its own, opened with the SDK's options of .native(...).
    const own = vi.spyOn(DocumentCouchbase.prototype, 'connect').mockResolvedValue();
    const other = SearchCouchbase.create('other')
      .configure({ ...NOWHERE, bucket: 'y' })
      .native({ timeouts: { connectTimeout: 500 } })
      .attach();
    await assert.rejects(other.connect(), testMatch.error({ code: 'leyyo.document.not-open' }));
    assert.equal(own.mock.calls.length, 1);
    const ownStore = own.mock.contexts[0] as DocumentCouchbase;
    assert.notEqual(ownStore, root);
    testMatch.same(ownStore.$leyyo.library, { timeouts: { connectTimeout: 500 } });
    assert.equal(opened.mock.calls.length, 1);
    // The same parameters with other options of the SDK: not shared either.
    const native = SearchCouchbase.create('native')
      .configure(NOWHERE)
      .native({ timeouts: { connectTimeout: 500 } })
      .attach();
    await assert.rejects(native.connect(), testMatch.error({ code: 'leyyo.document.not-open' }));
    assert.equal(own.mock.calls.length, 2);
    assert.notEqual(own.mock.contexts[1], root);
  });

  test('[search-t180] several matching stores stop connect with a developer error', async () => {
    DocumentCouchbase.create('one').configure(NOWHERE).attach();
    DocumentCouchbase.create('two').configure(NOWHERE).attach();
    const engine = SearchCouchbase.create().configure(NOWHERE).attach();
    await assert.rejects(
      engine.connect(),
      testMatch.error({ code: 'leyyo.search.ambiguous-share' }),
    );
  });

  test.skipIf(server === undefined)(
    '[search-t181] maps every language to its analyzer, and takes a changed language in place',
    async () => {
      const store = storeOf('languages');
      const engine = engineOf('languages-search');
      const index = `leyyo_langs_${String(process.pid)}`;
      const analyzers = async (): Promise<Record<string, string | undefined>> => {
        const found = await store.connected.scope.searchIndexes().getIndex(`search_${index}`);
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
        testMatch.like(
          await analyzers(),
          Object.fromEntries(languages.map((l) => [`body_${l}`, l])),
        );
        await engine.upsert(index, [{ id: 'a', body_en: 'Harbors closed' }]);
        assert.equal((await engine.search(index, { query: 'harbor closed' })).total, 1);
        await engine.ensureIndex(index, {
          fields: { ...Object.fromEntries(languages.map((l) => [`body_${l}`, 'text'])) },
        });
        testMatch.like(await analyzers(), { body_en: 'leyyo_words', body_tr: 'leyyo_words' });
      } finally {
        if (engine.isConnected) {
          await engine.dropIndex(index);
        }
        await engine.close();
        await store.close();
      }
    },
  );

  test('[search-t361] names its collections and search indexes after the prefix and never takes a search index of another for an index', async () => {
    /** The protected methods of the driver this test calls on a fake scope. */
    interface Driver {
      existsIndex(native: unknown, index: string): Promise<boolean>;
      removeIndex(native: unknown, index: string): Promise<void>;
    }
    /** A search index on a collection of the scope, with the analyzer of the engine or not. */
    const definitionOf = (collection: string, isOwn: boolean): object => ({
      params: {
        mapping: {
          types: { [`app.${collection}`]: { properties: {} } },
          analysis: isOwn ? { analyzers: { leyyo_words: {} } } : {},
        },
      },
    });
    const indexes = new Map<string, object>([
      ['products', definitionOf('products', true)],
      ['search_orders', definitionOf('search_orders', false)],
      ['search_users', definitionOf('search_users', true)],
      ['idx_products', definitionOf('idx_products', true)],
    ]);
    const dropped: string[] = [];
    const scope = {
      name: 'app',
      searchIndexes: () => ({
        getIndex: (name: string) =>
          indexes.has(name)
            ? Promise.resolve(indexes.get(name))
            : Promise.reject(new couchbase.IndexNotFoundError()),
        dropIndex: (name: string) => {
          dropped.push(`index ${name}`);
          return Promise.resolve();
        },
      }),
      bucket: {
        collections: () => ({
          dropCollection: (name: string, scopeName: string) => {
            dropped.push(`collection ${scopeName}.${name}`);
            return Promise.resolve();
          },
        }),
      },
    };
    const byDefault = SearchCouchbase.create('default')
      .configure(NOWHERE)
      .attach() as unknown as Driver;
    const prefixed = SearchCouchbase.create('prefixed')
      .configure({ ...NOWHERE, prefix: 'idx_' })
      .attach() as unknown as Driver;
    // `products` of the scope is not the index products: that is search_products.
    assert.equal(await byDefault.existsIndex(scope, 'products'), false);
    assert.equal(await byDefault.existsIndex(scope, 'users'), true);
    // A search index of the name without the analyzer of the engine is not an index.
    assert.equal(await byDefault.existsIndex(scope, 'orders'), false);
    assert.equal(await prefixed.existsIndex(scope, 'products'), true);
    await prefixed.removeIndex(scope, 'products');
    testMatch.same(dropped, ['index idx_products', 'collection app.idx_products']);
    const sealed = registry.get(Sealed);
    assert.equal(registry.has(SearchCouchbaseConfig, sealed, 'prefix'), true);
  });

  test('[search-t413] a record is read by key from the data service, never through the Search service', async () => {
    /** The protected method of the driver this test calls on a fake scope. */
    interface Driver {
      readRecord(native: unknown, key: string): Promise<string | undefined>;
    }
    const read: string[] = [];
    // The fake scope has no Search service: a search or a search index would fail the read.
    const scope = {
      name: 'app',
      collection: (name: string) => ({
        get: (key: string) => {
          read.push(`${name}/${key}`);
          return key === 'lock'
            ? Promise.resolve({ content: { value: 'v1' } })
            : Promise.reject(new couchbase.DocumentNotFoundError());
        },
      }),
    };
    const engine = SearchCouchbase.create('records')
      .configure(NOWHERE)
      .attach() as unknown as Driver;
    assert.equal(await engine.readRecord(scope, 'lock'), 'v1');
    assert.equal(await engine.readRecord(scope, 'none'), undefined);
    testMatch.same(read, ['search_leyyo_search_records/lock', 'search_leyyo_search_records/none']);
  });

  test('[search-t431] a search index the service refuses with a 400 because it has not learned of the collection yet is tried again; another refusal fails at once', async () => {
    /** The protected method of the driver this test calls on a fake scope. */
    interface Driver {
      makeIndex(native: unknown, index: string, shape: unknown): Promise<void>;
    }
    /** The SDK's error of a 400 of the Search service, with the body of the answer. */
    const refusalOf = (body: string): Error =>
      Object.assign(new couchbase.InvalidArgumentError(), {
        context: { response_code: 400, response_body: JSON.stringify({ error: body }) },
      });
    const refusals: Error[] = [];
    let upserts = 0;
    const scope = {
      name: 'app',
      bucket: {
        name: 'b',
        collections: () => ({
          createScope: () => Promise.resolve(),
          createCollection: () => Promise.resolve(),
        }),
      },
      collection: () => ({ exists: () => Promise.resolve({ exists: false }) }),
      searchIndexes: () => ({
        upsertIndex: () => {
          upserts += 1;
          const refusal = refusals.shift();
          return refusal === undefined ? Promise.resolve() : Promise.reject(refusal);
        },
      }),
      search: () => Promise.resolve({ rows: [], meta: {} }),
    };
    const engine = SearchCouchbase.create('late-collection')
      .configure(NOWHERE)
      .attach() as unknown as Driver;
    const shape = { fields: { title: { type: 'text', isArray: false, weight: 1 } }, synonyms: [] };
    // The answer of Couchbase 8.0.3 to a search index on a collection made a moment ago.
    refusals.push(
      refusalOf(
        "rest_create_index: error creating index: b.app.search_docs, err: manager_api: CreateIndex, Prepare failed, err: collection_utils: collection: 'search_docs' doesn't belong to scope: 'app' in bucket: 'b'",
      ),
    );
    await engine.makeIndex(scope, 'docs', shape);
    assert.equal(upserts, 2);
    const refused = refusalOf('rest_create_index: error creating index: bad mapping');
    refusals.push(refused);
    assert.equal(await engine.makeIndex(scope, 'docs', shape).catch((e: unknown) => e), refused);
    assert.equal(upserts, 3);
  });

  test('[search-t182] a busy or failing server fails the call only; an unreachable one is unavailable', () => {
    const engine = SearchCouchbase.create('errors').configure(NOWHERE).attach();
    assert.ok(engine.mapError(new couchbase.TemporaryFailureError()) instanceof SearchQuotaError);
    assert.ok(engine.mapError(new couchbase.RateLimitedError()) instanceof SearchQuotaError);
    assert.ok(
      engine.mapError(new couchbase.InternalServerFailureError()) instanceof SearchEngineError,
    );
    assert.ok(
      engine.mapError(new couchbase.UnambiguousTimeoutError()) instanceof SearchTimeoutError,
    );
    assert.ok(
      engine.mapError(new couchbase.ServiceNotAvailableError()) instanceof SearchUnavailableError,
    );
    assert.ok(
      engine.mapError(new couchbase.ClusterClosedError()) instanceof SearchUnavailableError,
    );
  });

  test.skipIf(server === undefined)(
    '[search-t183] a search gives the Search service the time left of the call',
    async () => {
      const store = storeOf('limit');
      const engine = SearchCouchbase.create('limit-search')
        .configure({ ...(server ?? NOWHERE), timeoutMs: 30_000 })
        .native(TIMEOUTS)
        .attach();
      const index = `leyyo_limit_${String(process.pid)}`;
      try {
        await engine.connect();
        await engine.ensureIndex(index, { fields: { title: 'text' } });
        const search = vi.spyOn(
          Object.getPrototypeOf(engine.native) as object as {
            search: () => unknown;
          },
          'search',
        );
        await engine.search(index, { query: 'x' });
        const options = (search.mock.calls[0] as unknown[] | undefined)?.[2] as
          { timeout?: number } | undefined;
        assert.ok(
          options?.timeout !== undefined && options.timeout > 0 && options.timeout <= 30_000,
        );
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

describe('config', () => {
  beforeAll(() => {
    // The keys of the machine never reach these tests.
    searchKeys.hide(['SEARCH_COUCHBASE', 'DOCUMENT_COUCHBASE', 'SEARCH_COUCHBASE_REPORTS'], KEYS);
  });

  afterEach(() => {
    searches.$testReset();
    documents.$testReset();
    config.$testReset();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  test('[search-t184] the main name reads SEARCH_COUCHBASE_*', () => {
    searchKeys.runWith(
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
        testMatch.like(engine.$leyyo.options(), {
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

  test('[search-t185] falls back to DOCUMENT_COUCHBASE_*, except the secret password', () => {
    searchKeys.runWith(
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
        testMatch.like(options, {
          url: 'couchbase://db',
          username: 'app',
          bucket: 'search',
          scope: '_default',
        });
        assert.equal(options.password, undefined);
      },
    );
  });

  test('[search-t186] another name reads SEARCH_COUCHBASE_<NAME>_*, without the fallback', () => {
    searchKeys.runWith(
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
        testMatch.like(engine.$leyyo.options(), {
          url: 'couchbase://reports',
          username: 'reports',
          bucket: 'reports',
          scope: '_default',
        });
      },
    );
  });
});
