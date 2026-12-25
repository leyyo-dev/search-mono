import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, DeveloperError, envSource, registry, Sealed, logger } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  SearchAuthenticationError,
  SearchQueryError,
  SearchEngineError,
  SearchQuotaError,
  SearchTimeoutError,
  SearchUnavailableError,
  searches,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search-testing';
import { azureCredentials } from '@leyyo/cloud-azure';
import {
  SEARCH_AZURE_CONFIG,
  SearchAzure,
  SearchAzureConfig,
  type SearchAzureNative,
} from '@leyyo/search-azure';
import { azure } from '@leyyo/search-azure/sdk';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against Azure AI Search when SEARCH_AZURE_ENDPOINT and SEARCH_AZURE_API_KEY (an admin key)
// are set; skipped otherwise. Azure AI Search has no local server.
const env = testTool.envOf('SEARCH_AZURE');
const endpoint = env['endpoint'];
const key = env['apiKey'];

describe.skipIf(endpoint === undefined || key === undefined)(
  'the shared suite on Azure AI Search',
  () => {
    vitestKit.useRealRun({
      package: '@leyyo/search-azure',
      target: 'Azure AI Search',
      kind: 'account',
    });
    searchSuite(2, {
      attach: (name) =>
        SearchAzure.create(name)
          .configure({ endpoint: endpoint ?? '', apiKey: key ?? '' })
          .attach(),
      // Azure indexes in near real time: a write shows about a second after it returns.
      settleMs: 5000,
    });
  },
);

/** The HTTP client of the Azure options. */
type HttpClient = NonNullable<SearchAzureNative['httpClient']>;
/** A request the HTTP client sends. */
type HttpRequest = Parameters<HttpClient['sendRequest']>[0];
/** The headers of a response. */
type HttpHeaders = Awaited<ReturnType<HttpClient['sendRequest']>>['headers'];

/** A request the fake Azure received: its method, its path and its body. */
interface Received {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | undefined;
}

/** An answer of the fake Azure: a status and a body. */
type Answer = readonly [number, unknown];

/** Response headers of a JSON body. */
const jsonHeaders = (): HttpHeaders => {
  const map = new Map<string, string>([['content-type', 'application/json']]);
  return {
    get: (name) => map.get(name.toLowerCase()),
    has: (name) => map.has(name.toLowerCase()),
    set: (name, value) => map.set(name.toLowerCase(), String(value)),
    delete: (name) => map.delete(name.toLowerCase()),
    toJSON: () => Object.fromEntries(map),
    [Symbol.iterator]: () => map.entries(),
  };
};

/** The counters of the service statistics, enough for the SDK to read them. */
const usage = { usage: 0 };
const STATS = {
  counters: {
    aliasesCount: usage,
    documentCount: usage,
    indexesCount: usage,
    indexersCount: usage,
    dataSourcesCount: usage,
    storageSize: usage,
    synonymMaps: usage,
    skillsetCount: usage,
    vectorIndexSize: usage,
  },
  limits: {},
};

/** The replies of the fake to the calls every test makes. */
const defaults = ({ method, path, body }: Received): Answer => {
  if (path === '/servicestats') {
    return [200, STATS];
  }
  if (/^\/indexes\('[a-z_]+'\)$/.test(path)) {
    return method === 'GET'
      ? [404, { error: { code: '', message: 'No index with the name was found' } }]
      : [200, body];
  }
  if (path === '/indexes') {
    return [201, body];
  }
  if (path.endsWith('/docs/search.index')) {
    const value = (body?.['value'] as { id: string }[] | undefined) ?? [];
    return [200, { value: value.map((v) => ({ key: v.id, status: true, statusCode: 200 })) }];
  }
  if (path.endsWith('/docs/search.post.search')) {
    return [200, { '@odata.count': 0, value: [] }];
  }
  return [404, { error: { code: '', message: 'Not found' } }];
};

/**
 * An HTTP client of the Azure SDK that answers in the process: `answer` gives the reply to a
 * request (the defaults when it gives none), every request is kept in `received`.
 */
const fake = (
  answer: (request: Received) => Answer | undefined,
): { options: Pick<SearchAzureNative, 'httpClient'>; received: Received[] } => {
  const received: Received[] = [];
  return {
    received,
    options: {
      httpClient: {
        sendRequest: (request: HttpRequest) => {
          const got: Received = {
            method: request.method,
            path: decodeURIComponent(new URL(request.url).pathname),
            body:
              typeof request.body === 'string'
                ? (JSON.parse(request.body) as Record<string, unknown>)
                : undefined,
          };
          received.push(got);
          const [status, body] = answer(got) ?? defaults(got);
          return Promise.resolve({
            request,
            status,
            headers: jsonHeaders(),
            bodyAsText: body === undefined ? '' : JSON.stringify(body),
          });
        },
      },
    },
  };
};

/** An attached engine on a fake Azure. */
const attach = (name: string, options: Pick<SearchAzureNative, 'httpClient'>) =>
  SearchAzure.create(name)
    .configure({ endpoint: 'https://test.search.windows.net', apiKey: 'key' })
    .native({ retryOptions: { maxRetries: 0 }, ...options })
    .attach();

const SPEC = {
  fields: {
    title: 'text',
    notes: { type: 'text', isArray: true },
    lang: 'keyword',
    year: 'number',
    isDraft: 'boolean',
    publishedAt: 'date',
    tags: { type: 'keyword', isArray: true },
    scores: { type: 'number', isArray: true },
  },
} as const;

/** The name of the hidden field of the kept fields. */
const KEPT = 'leyyo_kept_fields_of_the_document_that_the_index_does_not_declare_as_json';

describe('Azure AI Search', () => {
  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t42] an endpoint that cannot be reached stops connect', async () => {
    const engine = SearchAzure.create('missing')
      .configure({
        endpoint: 'http://127.0.0.1:1',
        credential: new azure.AzureKeyCredential('key'),
      })
      .native({
        retryOptions: { maxRetries: 0 },
        allowInsecureConnection: true,
      })
      .attach();
    await assert.rejects(engine.connect(), SearchUnavailableError);
    assert.equal(engine.isConnected, false);
  });

  test('[search-t43] refused credentials stop connect', async () => {
    const { options } = fake(() => [403, { error: { code: '', message: 'Forbidden' } }]);
    const engine = attach('refused', options);
    await assert.rejects(engine.connect(), SearchAuthenticationError);
  });

  test('[search-t44] makes an index with a dashed name, the key, the fields and the hidden field', async () => {
    const { options, received } = fake(() => undefined);
    const engine = attach('make', options);
    await engine.connect();
    await engine.ensureIndex('my_docs', SPEC);
    const made = received.find((r) => r.method === 'POST' && r.path === '/indexes');
    const field = (name: string, type: string, flags: Record<string, boolean>) => ({
      name,
      type,
      facetable: false,
      ...flags,
    });
    const filterable = { searchable: false, filterable: true, sortable: true };
    const collection = { searchable: false, filterable: true, sortable: false };
    testMatch.like(made?.body, {
      name: 'my-docs',
      fields: [
        field('id', 'Edm.String', { key: true, ...filterable }),
        field('title', 'Edm.String', { searchable: true, filterable: false, sortable: false }),
        field('notes', 'Collection(Edm.String)', {
          searchable: true,
          filterable: false,
          sortable: false,
        }),
        field('lang', 'Edm.String', filterable),
        field('year', 'Edm.Double', filterable),
        field('isDraft', 'Edm.Boolean', { ...filterable, sortable: false }),
        field('publishedAt', 'Edm.Int64', filterable),
        field('tags', 'Collection(Edm.String)', collection),
        field('scores', 'Collection(Edm.Double)', collection),
        field(KEPT, 'Edm.String', { searchable: false, filterable: false, sortable: false }),
      ],
    });
    await engine.close();
  });

  test('[search-t45] an existing index keeps its fields and gets the new ones', async () => {
    const old = { name: 'legacy', type: 'Edm.String', filterable: true };
    const { options, received } = fake(({ method, path }) =>
      method === 'GET' && path === "/indexes('docs')"
        ? [200, { name: 'docs', fields: [{ name: 'id', type: 'Edm.String', key: true }, old] }]
        : undefined,
    );
    const engine = attach('update', options);
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    const put = received.find((r) => r.method === 'PUT');
    assert.equal(put?.path, "/indexes('docs')");
    const names = (put.body?.['fields'] as { name: string }[]).map((f) => f.name);
    testMatch.same(names, ['legacy', 'id', 'title', KEPT]);
    await engine.close();
  });

  test('[search-t46] uploads documents whole, undeclared fields and empty arrays in the hidden one', async () => {
    const { options, received } = fake(() => undefined);
    const engine = attach('write', options);
    await engine.connect();
    engine.define('docs', SPEC);
    await engine.upsert('docs', [
      { id: 'a', title: 'Harbor', publishedAt: '2020-03-01T10:00:00.000Z', tags: [], note: 'x' },
      { id: 'b', title: 'Cabin' },
    ]);
    const batch = received.find((r) => r.path === "/indexes('docs')/docs/search.index");
    testMatch.same(batch?.body, {
      value: [
        {
          '@search.action': 'upload',
          id: 'a',
          title: 'Harbor',
          publishedAt: 1583056800000,
          tags: [],
          [KEPT]: JSON.stringify({ fields: { note: 'x' }, empty: ['tags'] }),
        },
        { '@search.action': 'upload', id: 'b', title: 'Cabin' },
      ],
    });
    await engine.delete('docs', ['a']);
    testMatch.same(received.at(-1)?.body, { value: [{ '@search.action': 'delete', id: 'a' }] });
    await engine.close();
  });

  test('[search-t47] searches with every word, OData filters, the sort and the page', async () => {
    const hit = {
      '@search.score': 2.5,
      id: 'a',
      title: 'Harbor',
      notes: [],
      lang: null,
      tags: [],
      publishedAt: 1583056800000,
      [KEPT]: JSON.stringify({ fields: { note: 'x' }, empty: ['tags'] }),
    };
    const { options, received } = fake(({ path }) =>
      path.endsWith('/docs/search.post.search')
        ? [200, { '@odata.count': 41, value: [hit] }]
        : undefined,
    );
    const engine = attach('search', options);
    await engine.connect();
    engine.define('docs', SPEC);
    const result = await engine.search('docs', {
      query: "Quiet harbor's ligh",
      where: [
        { name: 'lang', op: 'in', values: ['en', "it's, ok"] },
        { name: 'year', op: 'not-in', values: [2021, 2022] },
        { name: 'year', op: 'between', values: [2000, 2030] },
        { name: 'isDraft', op: 'eq', values: [false] },
        { name: 'publishedAt', op: 'gte', values: ['2020-01-01T00:00:00Z'] },
        { name: 'tags', op: 'includes', values: ['sea', 'light'] },
        { name: 'tags', op: 'not-intersects', values: ['sand'] },
        { name: 'scores', op: 'intersects', values: [1, 2] },
        { name: 'id', op: 'not-eq', values: ['x'] },
      ],
      orderBy: [{ name: 'year', direction: 'desc' }],
      limit: 10,
      offset: 20,
    });
    testMatch.same(result, {
      items: [
        {
          id: 'a',
          title: 'Harbor',
          tags: [],
          publishedAt: '2020-03-01T10:00:00.000Z',
          note: 'x',
        },
      ],
      limit: 10,
      offset: 20,
      total: 41,
    });
    const search = received.find((r) => r.path.endsWith('/docs/search.post.search'));
    testMatch.same(search?.body, {
      search: '+quiet +harbor +s +ligh*',
      queryType: 'full',
      searchMode: 'all',
      searchFields: 'title,notes',
      count: true,
      skip: 20,
      top: 10,
      select: '*',
      orderby: 'year desc,id asc',
      filter:
        "search.in(lang, 'en|it''s, ok', '|') and not (year eq 2021 or year eq 2022) and " +
        '(year ge 2000 and year le 2030) and isDraft eq false and publishedAt ge 1577836800000 ' +
        "and (tags/any(t: t eq 'sea') and tags/any(t: t eq 'light')) and " +
        "not tags/any(t: search.in(t, 'sand', ',')) and scores/any(t: (t eq 1 or t eq 2)) and " +
        "id ne 'x'",
    });
    await engine.close();
  });

  test('[search-t48] without a query searches every document, relevance without a sort', async () => {
    const { options, received } = fake(() => undefined);
    const engine = attach('all', options);
    await engine.connect();
    engine.define('docs', SPEC);
    testMatch.same(await engine.search('docs'), { items: [], limit: 20, offset: 0, total: 0 });
    testMatch.like(received.at(-1)?.body, { search: '*', orderby: 'id asc' });
    assert.ok(!('searchFields' in (received.at(-1)?.body ?? {})));
    await engine.search('docs', { query: 'harbor' });
    assert.ok(!('orderby' in (received.at(-1)?.body ?? {})));
    engine.define('codes', { fields: { code: 'keyword' } });
    const before = received.length;
    testMatch.same(await engine.search('codes', { query: 'harbor' }), {
      items: [],
      limit: 20,
      offset: 0,
      total: 0,
    });
    assert.equal(received.length, before);
    await engine.close();
  });

  test('[search-t49] gets documents through a filter on their ids', async () => {
    const { options, received } = fake(({ path }) =>
      path.endsWith('/docs/search.post.search')
        ? [200, { value: [{ id: 'c', title: 'Dawn', lang: null }] }]
        : undefined,
    );
    const engine = attach('get', options);
    await engine.connect();
    engine.define('docs', SPEC);
    testMatch.same(await engine.get('docs', ['c', 'missing']), [{ id: 'c', title: 'Dawn' }]);
    testMatch.like(received.at(-1)?.body, {
      search: '*',
      filter: "search.in(id, 'c,missing', ',')",
      top: 2,
    });
    await engine.close();
  });

  test('[search-t50] maps the statuses of Azure to the error classes', async () => {
    const { options } = fake(({ path }) =>
      path.includes('/docs/') ? [404, { error: { code: '', message: 'No index' } }] : undefined,
    );
    const engine = attach('statuses', options);
    await engine.connect();
    engine.define('docs', SPEC);
    assert.equal(await engine.hasIndex('docs'), false);
    await assert.rejects(engine.search('docs', { query: 'x' }), SearchQueryError);
    await assert.rejects(engine.count('docs'), SearchQueryError);
    const status = (code: number): Error =>
      Object.assign(new Error('failed'), { name: 'RestError', statusCode: code });
    assert.ok(engine.mapError(status(401)) instanceof SearchAuthenticationError);
    assert.ok(engine.mapError(status(429)) instanceof SearchQuotaError);
    assert.ok(engine.mapError(status(400)) instanceof SearchQueryError);
    assert.ok(engine.mapError(status(207)) instanceof SearchQueryError);
    assert.ok(engine.mapError(status(503)) instanceof SearchUnavailableError);
    await engine.close();
  });

  test('[search-t51] makes an index with analyzers, a weights profile and a synonym map first', async () => {
    const { options, received } = fake(({ method, path, body }) =>
      method === 'PUT' && path.startsWith('/synonymmaps(') ? [201, body] : undefined,
    );
    const engine = attach('settings', options);
    await engine.connect();
    await engine.ensureIndex('docs', {
      fields: {
        title: { type: 'text', weight: 5, language: 'pt' },
        body: 'text',
        lang: 'keyword',
      },
      language: 'tr',
      synonyms: [
        ['sofa', 'couch'],
        ['tv', 'television'],
      ],
    });
    const map = received.find((r) => r.path.startsWith('/synonymmaps('));
    testMatch.like(map, {
      method: 'PUT',
      path: "/synonymmaps('docs-synonyms')",
      body: { name: 'docs-synonyms', format: 'solr', synonyms: 'sofa, couch\ntv, television' },
    });
    const at = received.findIndex((r) => r.method === 'POST' && r.path === '/indexes');
    assert.ok(at > received.findIndex((r) => r.path.startsWith('/synonymmaps(')));
    const made = received[at];
    const fields = made?.body?.['fields'] as Record<string, unknown>[];
    testMatch.like(
      fields.find((f) => f['name'] === 'title'),
      {
        analyzer: 'pt-PT.lucene',
        synonymMaps: ['docs-synonyms'],
      },
    );
    testMatch.like(
      fields.find((f) => f['name'] === 'body'),
      {
        analyzer: 'tr.lucene',
        synonymMaps: ['docs-synonyms'],
      },
    );
    assert.ok(!('analyzer' in (fields.find((f) => f['name'] === 'lang') ?? {})));
    testMatch.like(made?.body, {
      defaultScoringProfile: 'leyyo-weights',
      scoringProfiles: [{ name: 'leyyo-weights', text: { weights: { title: 5, body: 1 } } }],
    });
    await engine.close();
  });

  test('[search-t52] an existing index keeps its analyzers, drops the weights and the synonym map', async () => {
    const existing = {
      name: 'docs',
      fields: [
        { name: 'id', type: 'Edm.String', key: true },
        {
          name: 'title',
          type: 'Edm.String',
          analyzer: 'en.lucene',
          synonymMaps: ['docs-synonyms'],
        },
      ],
      scoringProfiles: [
        { name: 'leyyo-weights', text: { weights: { title: 5 } } },
        { name: 'own', text: { weights: { title: 2 } } },
      ],
      defaultScoringProfile: 'leyyo-weights',
    };
    const { options, received } = fake(({ method, path }) => {
      if (method === 'GET' && path === "/indexes('docs')") {
        return [200, existing];
      }
      return method === 'DELETE' && path.startsWith('/synonymmaps(') ? [204, undefined] : undefined;
    });
    const engine = attach('update-settings', options);
    await engine.connect();
    const lines = logger.$testCapture();
    try {
      await engine.ensureIndex('docs', {
        fields: { title: { type: 'text', language: 'de' }, body: { type: 'text', language: 'de' } },
      });
    } finally {
      logger.$testReset();
    }
    testMatch.like(
      lines.filter((l) => l.level === 'warn'),
      [{ fields: { index: 'docs', field: 'title', language: 'de', kept: 'en.lucene' } }],
    );
    const put = received.find((r) => r.method === 'PUT' && r.path === "/indexes('docs')");
    const fields = put?.body?.['fields'] as Record<string, unknown>[];
    testMatch.like(
      fields.find((f) => f['name'] === 'title'),
      {
        analyzer: 'en.lucene',
        synonymMaps: [],
      },
    );
    testMatch.like(
      fields.find((f) => f['name'] === 'body'),
      { analyzer: 'de.lucene' },
    );
    testMatch.same(put?.body?.['scoringProfiles'], [
      { name: 'own', text: { weights: { title: 2 } } },
    ]);
    assert.ok(!('defaultScoringProfile' in (put?.body ?? {})));
    testMatch.like(received.at(-1), {
      method: 'DELETE',
      path: "/synonymmaps('docs-synonyms')",
    });
    await engine.close();
  });

  test('[search-t53] with typos on gives the words fuzzy terms; with a language the last word whole', async () => {
    const { options, received } = fake(() => undefined);
    const engine = attach('typos', options);
    await engine.connect();
    engine.define('fuzzy', { fields: { name: 'text' }, typos: true });
    await engine.search('fuzzy', { query: 'lighthoose keeper of sea' });
    testMatch.like(received.at(-1)?.body, {
      search: '+(lighthoose OR lighthoose~2) +(keeper OR keeper~1) +of +sea*',
    });
    engine.define('spoken', { fields: { name: 'text' }, language: 'en' });
    await engine.search('spoken', { query: 'quiet harbors' });
    testMatch.like(received.at(-1)?.body, { search: '+quiet +(harbors OR harbors*)' });
    engine.define('plain', { fields: { name: 'text' }, typos: false });
    await engine.search('plain', { query: 'quiet harb' });
    testMatch.like(received.at(-1)?.body, { search: '+quiet +harb*' });
    await engine.close();
  });

  test('[search-t54] a request without an answer is unavailable only when the network broke', () => {
    const engine = attach('unanswered', fake(() => undefined).options);
    const rest = (code: string): Error =>
      Object.assign(new Error(code), { name: 'RestError', code });
    assert.ok(engine.mapError(rest('REQUEST_SEND_ERROR')) instanceof SearchUnavailableError);
    assert.ok(engine.mapError(rest('ECONNRESET')) instanceof SearchUnavailableError);
    assert.ok(engine.mapError(rest('PARSE_ERROR')) instanceof SearchEngineError);
    const timedOut = Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
    assert.ok(engine.mapError(timedOut) instanceof SearchTimeoutError);
    assert.ok(
      engine.mapError(
        Object.assign(new Error('x'), { name: 'RestError', statusCode: 500 }),
      ) instanceof SearchEngineError,
    );
  });

  test('[search-t55] a search that runs out of its time aborts its request', async () => {
    const signals: { readonly aborted: boolean }[] = [];
    const { options } = fake(() => undefined);
    const hung: Pick<SearchAzureNative, 'httpClient'> = {
      httpClient: {
        sendRequest: (request: HttpRequest) => {
          if (!request.url.includes('/docs/search.post.search')) {
            return options.httpClient?.sendRequest(request) ?? Promise.reject(new Error('none'));
          }
          const signal = request.abortSignal;
          if (signal !== undefined) {
            signals.push(signal);
          }
          return new Promise(() => undefined);
        },
      },
    };
    const engine = SearchAzure.create('hung')
      .configure({ endpoint: 'https://test.search.windows.net', apiKey: 'key', timeoutMs: 50 })
      .native({ retryOptions: { maxRetries: 0 }, ...hung })
      .attach();
    await engine.connect();
    engine.define('docs', SPEC);
    await assert.rejects(engine.search('docs', { query: 'x' }), SearchTimeoutError);
    assert.equal(signals.length, 1);
    assert.equal(signals[0]?.aborted, true);
    await engine.close();
  });
});

describe('config', () => {
  afterEach(() => {
    searches.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[search-t56] reads SEARCH_AZURE_*', () => {
    vi.stubEnv('SEARCH_AZURE_ENDPOINT', 'https://test.search.windows.net');
    vi.stubEnv('SEARCH_AZURE_API_KEY', 'secret');
    vi.stubEnv('SEARCH_AZURE_TIMEOUT_MS', '5000');
    const engine = SearchAzure.create().configure(SEARCH_AZURE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(engine.$leyyo.options(), {
      endpoint: 'https://test.search.windows.net',
      apiKey: 'secret',
      timeoutMs: 5000,
    });
  });

  test('[search-t57] without an API key the Entra ID credential of @leyyo/cloud-azure signs the calls', async () => {
    vi.stubEnv('SEARCH_AZURE_ENDPOINT', 'https://test.search.windows.net');
    vi.stubEnv('SEARCH_AZURE_API_KEY', undefined);
    vi.stubEnv('SEARCH_AZURE_MANAGED_IDENTITY_CLIENT_ID', 'search-identity');
    const asked: unknown[] = [];
    const credentialOf = vi.spyOn(azureCredentials, 'credentialOf').mockImplementation((o) => {
      asked.push(o.managedIdentityClientId);
      return {
        getToken: () =>
          Promise.resolve({ token: 'entra-token', expiresOnTimestamp: Date.now() + 3_600_000 }),
      };
    });
    const authorizations: (string | undefined)[] = [];
    const engine = SearchAzure.create()
      .configure(SEARCH_AZURE_CONFIG)
      .native({
        retryOptions: { maxRetries: 0 },
        httpClient: {
          sendRequest: (request: HttpRequest) => {
            authorizations.push(request.headers.get('authorization'));
            const [status, body] = defaults({
              method: request.method,
              path: new URL(request.url).pathname,
              body: undefined,
            });
            return Promise.resolve({
              request,
              status,
              headers: jsonHeaders(),
              bodyAsText: body === undefined ? '' : JSON.stringify(body),
            });
          },
        },
      })
      .attach();
    try {
      config.load({ sources: [envSource()] });
      await engine.connect();
      assert.deepEqual(asked, ['search-identity']);
      assert.equal(authorizations[0], 'Bearer entra-token');
      await engine.close();
    } finally {
      credentialOf.mockRestore();
    }
  });

  test('[search-t58] a named engine reads SEARCH_AZURE_<NAME>_*', () => {
    vi.stubEnv('SEARCH_AZURE_DOCS_ENDPOINT', 'https://docs.search.windows.net');
    vi.stubEnv('SEARCH_AZURE_DOCS_API_KEY', 'docs-secret');
    const engine = SearchAzure.create('docs').configure(SEARCH_AZURE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(engine.$leyyo.options(), {
      endpoint: 'https://docs.search.windows.net',
      apiKey: 'docs-secret',
    });
  });

  test('[search-t59] options take one of the API key, a credential and the Entra ID options', async () => {
    const keyAndEntra = SearchAzure.create('key-and-entra')
      .configure({
        endpoint: 'https://test.search.windows.net',
        apiKey: 'key',
        managedIdentityClientId: 'search-identity',
      })
      .attach();
    await assert.rejects(
      keyAndEntra.connect(),
      testMatch.error({ code: 'leyyo.search.azure.repeated-credential' }),
    );
    const both = SearchAzure.create('both')
      .configure({
        endpoint: 'https://test.search.windows.net',
        apiKey: 'key',
        credential: new azure.AzureKeyCredential('key'),
      })
      .attach();
    await assert.rejects(both.connect(), DeveloperError);
  });

  test('[search-t60] a credential object of the options signs the calls', async () => {
    const { options, received } = fake(() => undefined);
    const engine = SearchAzure.create('credential')
      .configure({
        endpoint: 'https://test.search.windows.net',
        credential: new azure.AzureKeyCredential('key'),
      })
      .native({ retryOptions: { maxRetries: 0 }, ...options })
      .attach();
    await engine.connect();
    assert.equal(received[0]?.path, '/servicestats');
    await engine.close();
  });

  test('[search-t61] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchAzureConfig)[] = ['endpoint', 'apiKey', 'timeoutMs', 'insecure'];
    testMatch.same(
      fields.filter((f) => registry.has(SearchAzureConfig, sealed, f)),
      ['endpoint', 'apiKey', 'insecure'],
    );
  });

  test('[search-t62] the Entra ID fields of @leyyo/cloud-azure are read under SEARCH_AZURE_*', () => {
    vi.stubEnv('SEARCH_AZURE_ENDPOINT', 'https://test.search.windows.net');
    vi.stubEnv('SEARCH_AZURE_TENANT_ID', 'tenant');
    vi.stubEnv('SEARCH_AZURE_CLIENT_ID', 'app');
    vi.stubEnv('SEARCH_AZURE_CLIENT_SECRET', 'secret');
    const engine = SearchAzure.create().configure(SEARCH_AZURE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(engine.$leyyo.options(), {
      tenantId: 'tenant',
      clientId: 'app',
      clientSecret: 'secret',
    });
    assert.equal(registry.has(SearchAzureConfig, registry.get(Sealed), 'clientSecret'), true);
  });
});
