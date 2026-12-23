import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, ConfigLoadError, envSource, registry, Sealed } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  SearchAuthenticationError,
  SearchQueryError,
  SearchQuotaError,
  SearchUnavailableError,
  searches,
} from '@leyyo/search';
import { searchSuite } from '@leyyo/search-testing';
import {
  SEARCH_ALGOLIA_CONFIG,
  SearchAlgolia,
  SearchAlgoliaConfig,
  type SearchAlgoliaNative,
} from '@leyyo/search-algolia';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against Algolia when SEARCH_ALGOLIA_APP_ID and SEARCH_ALGOLIA_API_KEY are set; skipped
// otherwise. Algolia has no local server.
const env = testTool.envOf('SEARCH_ALGOLIA');
const appId = env['appId'];
const apiKey = env['apiKey'];

describe.skipIf(appId === undefined || apiKey === undefined)('the shared suite on Algolia', () => {
  vitestKit.useRealRun({ package: '@leyyo/search-algolia', target: 'Algolia', kind: 'account' });
  searchSuite(2, {
    attach: (name) =>
      SearchAlgolia.create(name)
        .configure({ appId: appId ?? '', apiKey: apiKey ?? '' })
        .attach(),
  });
});

/** A request the fake Algolia received: its method, its path and its body. */
interface Received {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | undefined;
}

/** An answer of the fake Algolia: a status and a body. */
type Answer = readonly [number, unknown];

/**
 * A requester of the Algolia client that answers in the process: `answer` gives the reply to a
 * request, every request is kept in `received`.
 */
const fake = (
  answer: (request: Received) => Answer | undefined,
): { options: Pick<SearchAlgoliaNative, 'requester'>; received: Received[] } => {
  const received: Received[] = [];
  return {
    received,
    options: {
      requester: {
        send: (request) => {
          const data = typeof request.data === 'string' ? request.data : undefined;
          const got: Received = {
            method: request.method,
            path: new URL(request.url).pathname,
            body: data === undefined ? undefined : (JSON.parse(data) as Record<string, unknown>),
          };
          received.push(got);
          const [status, body] = answer(got) ?? defaults(got);
          return Promise.resolve({ status, content: JSON.stringify(body), isTimedOut: false });
        },
      },
    },
  };
};

/** The replies of the fake to the calls every test makes. */
const defaults = ({ method, path }: Received): Answer => {
  if (path === '/1/indexes') {
    return [200, { items: [], nbPages: 0 }];
  }
  if (/\/task\/\d+$/.test(path)) {
    return [200, { status: 'published' }];
  }
  if (path.endsWith('/settings')) {
    return method === 'GET'
      ? [404, { message: 'Index does not exist', status: 404 }]
      : [200, { taskID: 7, updatedAt: '2026-01-01T00:00:00Z' }];
  }
  if (path.endsWith('/batch')) {
    return [200, { taskID: 8, objectIDs: [] }];
  }
  return [404, { message: 'Not found', status: 404 }];
};

/** An attached engine on a fake Algolia. */
const attach = (name: string, options: Pick<SearchAlgoliaNative, 'requester'>) =>
  SearchAlgolia.create(name)
    .configure({ appId: 'TESTAPP', apiKey: 'key' })
    .native(options)
    .attach();

const SPEC = {
  fields: {
    title: 'text',
    lang: 'keyword',
    year: 'number',
    isDraft: 'boolean',
    publishedAt: 'date',
    tags: { type: 'keyword', isArray: true },
  },
} as const;

describe('Algolia', () => {
  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t29] a host that cannot be reached stops connect', async () => {
    const engine = SearchAlgolia.create('missing')
      .configure({ appId: 'TESTAPP', apiKey: 'key' })
      .native({
        hosts: [{ url: '127.0.0.1', port: 1, protocol: 'http', accept: 'readWrite' }],
        timeouts: { connect: 1000, read: 1000, write: 1000 },
      })
      .attach();
    await assert.rejects(engine.connect(), SearchUnavailableError);
    assert.equal(engine.isConnected, false);
  });

  test('[search-t30] refused credentials stop connect', async () => {
    const { options } = fake(() => [403, { message: 'Invalid Application-ID or API key' }]);
    const engine = attach('refused', options);
    await assert.rejects(engine.connect(), SearchAuthenticationError);
  });

  test('[search-t31] makes an index with its settings and waits for the task', async () => {
    const { options, received } = fake(() => undefined);
    const engine = attach('settings', options);
    await engine.connect();
    await engine.ensureIndex('docs', SPEC);
    const settings = received.find((r) => r.method === 'PUT' && r.path.endsWith('/settings'));
    assert.equal(settings?.path, '/1/indexes/docs/settings');
    testMatch.same(settings.body, {
      searchableAttributes: ['title'],
      attributesForFaceting: [
        'filterOnly(id)',
        'filterOnly(lang)',
        'filterOnly(isDraft)',
        'filterOnly(tags)',
      ],
      queryType: 'prefixLast',
      removeWordsIfNoResults: 'none',
      paginationLimitedTo: 1000,
      indexLanguages: [],
      queryLanguages: [],
      ignorePlurals: false,
      removeStopWords: false,
      typoTolerance: true,
    });
    testMatch.same(received.map((r) => r.path).slice(-3), [
      '/1/indexes/docs/task/7',
      '/1/indexes/docs/synonyms/batch',
      '/1/indexes/docs/task/8',
    ]);
    await engine.close();
  });

  test('[search-t32] writes records with the id as objectID and waits for the task', async () => {
    const { options, received } = fake(() => undefined);
    const engine = attach('write', options);
    await engine.connect();
    engine.define('docs', SPEC);
    await engine.upsert('docs', [
      { id: 'a', title: 'Harbor', publishedAt: '2020-03-01T10:00:00.000Z' },
    ]);
    const batch = received.find((r) => r.path === '/1/indexes/docs/batch');
    testMatch.same(batch?.body, {
      requests: [
        {
          action: 'addObject',
          body: { id: 'a', title: 'Harbor', publishedAt: 1583056800000, objectID: 'a' },
        },
      ],
    });
    assert.equal(received.at(-1)?.path, '/1/indexes/docs/task/8');
    await engine.close();
  });

  test('[search-t33] filters in Algolia syntax and pages relevance on the server', async () => {
    const hit = {
      objectID: 'a',
      id: 'a',
      title: 'Harbor',
      publishedAt: 1583056800000,
      _rankingInfo: { nbTypos: 0 },
    };
    const { options, received } = fake(({ path }) =>
      path.endsWith('/query') ? [200, { hits: [hit], nbHits: 41, page: 0 }] : undefined,
    );
    const engine = attach('relevance', options);
    await engine.connect();
    engine.define('docs', SPEC);
    const result = await engine.search('docs', {
      query: 'harbor',
      where: [
        { name: 'lang', op: 'in', values: ['en', 'say "hi"'] },
        { name: 'year', op: 'not-eq', values: [2021] },
        { name: 'isDraft', op: 'eq', values: [false] },
        {
          name: 'publishedAt',
          op: 'between',
          values: ['2020-01-01T00:00:00Z', '2021-01-01T00:00:00Z'],
        },
        { name: 'tags', op: 'includes', values: ['sea', 'light'] },
        { name: 'id', op: 'not-in', values: ['x'] },
      ],
      limit: 10,
      offset: 20,
    });
    testMatch.same(result, {
      items: [{ id: 'a', title: 'Harbor', publishedAt: '2020-03-01T10:00:00.000Z' }],
      limit: 10,
      offset: 20,
      total: 41,
    });
    const query = received.find((r) => r.path === '/1/indexes/docs/query');
    testMatch.like(query?.body, {
      query: 'harbor',
      queryType: 'prefixLast',
      removeWordsIfNoResults: 'none',
      offset: 20,
      length: 10,
      filters:
        '(lang:"en" OR lang:"say \\"hi\\"") AND NOT year = 2021 AND isDraft:false AND ' +
        'publishedAt:1577836800000 TO 1609459200000 AND tags:"sea" AND tags:"light" AND ' +
        'NOT id:"x"',
    });
    await engine.close();
  });

  test('[search-t34] sorts the matches of the 1000-hit window in the process', async () => {
    const hits = [
      { objectID: 'a', id: 'a', year: 2020 },
      { objectID: 'b', id: 'b', year: 2022 },
      { objectID: 'c', id: 'c', year: 2021 },
    ];
    const { options, received } = fake(({ path }) =>
      path.endsWith('/query') ? [200, { hits, nbHits: 3 }] : undefined,
    );
    const engine = attach('sorted', options);
    await engine.connect();
    engine.define('docs', SPEC);
    const result = await engine.search('docs', {
      orderBy: [{ name: 'year', direction: 'desc' }],
      limit: 2,
      offset: 1,
    });
    testMatch.same(result, {
      items: [
        { id: 'c', year: 2021 },
        { id: 'a', year: 2020 },
      ],
      limit: 2,
      offset: 1,
      total: 3,
    });
    testMatch.like(received.find((r) => r.path.endsWith('/query'))?.body, {
      query: '',
      page: 0,
      hitsPerPage: 1000,
    });
    await engine.close();
  });

  test('[search-t35] maps the statuses of Algolia to the error classes', async () => {
    const { options } = fake(({ path }) =>
      path.endsWith('/query') ? [404, { message: 'Index does not exist', status: 404 }] : undefined,
    );
    const engine = attach('statuses', options);
    await engine.connect();
    engine.define('docs', SPEC);
    assert.equal(await engine.hasIndex('docs'), false);
    await assert.rejects(engine.search('docs', { query: 'x' }), SearchQueryError);
    await assert.rejects(engine.count('docs'), SearchQueryError);
    const status = (code: number): Error =>
      Object.assign(new Error('failed'), { name: 'ApiError', status: code });
    assert.ok(engine.mapError(status(401)) instanceof SearchAuthenticationError);
    assert.ok(engine.mapError(status(429)) instanceof SearchQuotaError);
    assert.ok(engine.mapError(status(400)) instanceof SearchQueryError);
    assert.ok(engine.mapError(status(503)) instanceof SearchUnavailableError);
    await engine.close();
  });

  test('[search-t36] sets the language, the weights, the typos and the synonyms of an index', async () => {
    const { options, received } = fake(() => undefined);
    const engine = attach('index-settings', options);
    await engine.connect();
    await engine.ensureIndex('docs', {
      fields: {
        title: { type: 'text', weight: 5 },
        name: { type: 'text', weight: 5 },
        body: 'text',
        summary: { type: 'text', weight: 10 },
      },
      language: 'tr',
      synonyms: [
        ['sofa', 'Couch'],
        ['tv', 'television'],
      ],
      typos: false,
    });
    const settings = received.find((r) => r.method === 'PUT' && r.path.endsWith('/settings'));
    testMatch.like(settings?.body, {
      searchableAttributes: ['summary', 'title,name', 'body'],
      indexLanguages: ['tr'],
      queryLanguages: ['tr'],
      ignorePlurals: true,
      removeStopWords: true,
      typoTolerance: false,
    });
    const synonyms = received.find((r) => r.path === '/1/indexes/docs/synonyms/batch');
    testMatch.same(synonyms?.body, [
      { objectID: 'leyyo-0', type: 'synonym', synonyms: ['sofa', 'couch'] },
      { objectID: 'leyyo-1', type: 'synonym', synonyms: ['tv', 'television'] },
    ]);
    await assert.rejects(
      engine.ensureIndex('mixed', {
        fields: { title: { type: 'text', language: 'en' }, body: { type: 'text', language: 'de' } },
      }),
      testMatch.error({ code: 'leyyo.search.unsupported-setting' }),
    );
    await engine.close();
  });
});

describe('config', () => {
  afterEach(() => {
    searches.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[search-t37] reads SEARCH_ALGOLIA_*', () => {
    vi.stubEnv('SEARCH_ALGOLIA_APP_ID', 'APP1');
    vi.stubEnv('SEARCH_ALGOLIA_API_KEY', 'secret');
    vi.stubEnv('SEARCH_ALGOLIA_TIMEOUT_MS', '5000');
    const engine = SearchAlgolia.create().configure(SEARCH_ALGOLIA_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(engine.$leyyo.options(), {
      appId: 'APP1',
      apiKey: 'secret',
      timeoutMs: 5000,
    });
  });

  test('[search-t38] a missing API key stops connect with the config error', async () => {
    vi.stubEnv('SEARCH_ALGOLIA_APP_ID', 'APP1');
    vi.stubEnv('SEARCH_ALGOLIA_API_KEY', undefined);
    const engine = SearchAlgolia.create().configure(SEARCH_ALGOLIA_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await assert.rejects(engine.connect(), ConfigLoadError);
  });

  test('[search-t39] a named engine reads SEARCH_ALGOLIA_<NAME>_*', () => {
    vi.stubEnv('SEARCH_ALGOLIA_DOCS_APP_ID', 'APP2');
    vi.stubEnv('SEARCH_ALGOLIA_DOCS_API_KEY', 'docs-secret');
    const engine = SearchAlgolia.create('docs').configure(SEARCH_ALGOLIA_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(engine.$leyyo.options(), { appId: 'APP2', apiKey: 'docs-secret' });
  });

  test('[search-t40] the options of the client come from .native(...)', async () => {
    const { options, received } = fake(() => undefined);
    const engine = SearchAlgolia.create('native')
      .configure({ appId: 'TESTAPP', apiKey: 'key' })
      .native(options)
      .attach();
    await engine.connect();
    assert.equal(received[0]?.path, '/1/indexes');
    assert.equal(engine.$leyyo.library, options);
    await engine.close();
  });

  test('[search-t41] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchAlgoliaConfig)[] = ['appId', 'apiKey', 'timeoutMs'];
    testMatch.same(
      fields.filter((f) => registry.has(SearchAlgoliaConfig, sealed, f)),
      ['appId', 'apiKey'],
    );
  });
});
