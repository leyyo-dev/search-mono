import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  DeveloperError,
  errorTexts,
  Injectable,
  logger,
  UnprocessableContentError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  InjectSearch,
  SEARCH_PATTERN_MAX_LENGTH,
  SearchAuthenticationError,
  type SearchBase,
  SearchEngineError,
  searches,
  SearchHost,
  type SearchIndexSpec,
  SearchPatternLengthError,
  SearchQueryError,
  SearchQuotaError,
  SearchRegexRefusedError,
  SearchRequestError,
  SearchTimeoutError,
  SearchUnavailableError,
} from '@leyyo/search';
import { FakeEngine, FakeSetup, fakeLibraryError, OtherEngine } from './fake.ts';

const SPEC: SearchIndexSpec = {
  fields: {
    title: 'text',
    lang: 'keyword',
    year: 'number',
    isDraft: 'boolean',
    publishedAt: 'date',
    tags: { type: 'keyword', isArray: true },
    words: { type: 'text', isArray: true },
  },
};

/** An open fake engine with the `items` index declared. */
async function opened(name?: string): Promise<FakeEngine> {
  const engine = FakeEngine.create(name).configure({}).attach();
  await engine.connect();
  engine.define('items', SPEC);
  return engine;
}

afterEach(() => {
  searches.$testReset();
});

describe('pool', () => {
  test('[search-t117] gets an engine typed by its class, and checks the class', () => {
    const main = FakeEngine.create('main').configure({}).attach();
    assert.equal(searches.get(FakeEngine, 'main'), main);
    assert.equal(
      testTool.codeOf(() => searches.get(OtherEngine, 'main')),
      'leyyo.search.wrong-class',
    );
  });
});

describe('setup', () => {
  test('[search-t118] .configure() is called once and is required', () => {
    assert.equal(
      testTool.codeOf(() => FakeEngine.create('a').configure({}).configure({})),
      'leyyo.core.setup.repeated-option',
    );
    assert.equal(
      testTool.codeOf(() => FakeEngine.create('b').attach()),
      'leyyo.search.missing-options',
    );
  });

  test('[search-t119] the options are read when the engine opens', async () => {
    const engine = FakeEngine.create('c').configure({ timeoutMs: 5 }).attach();
    await engine.connect();
    testMatch.same(engine.options, { timeoutMs: 5 });
  });
});

describe('host', () => {
  test('[search-t120] an engine that cannot open stops the bootstrap with a mapped error', async () => {
    const engine = FakeEngine.create('broken').configure({ eager: true }).attach();
    engine.failOpen = fakeLibraryError('other', 'refused');
    const error = await testTool.rejectionOf(new SearchHost().connect());
    assert.ok(error instanceof SearchEngineError);
    testMatch.like(error.params, {
      connection: 'broken',
      op: 'connect',
    });
  });

  test('[search-t121] a connection that fails to close is logged with its name; the others still close', async () => {
    const broken = FakeEngine.create('broken').configure({}).attach();
    const other = FakeEngine.create('other').configure({}).attach();
    await broken.connect();
    await other.connect();
    const client = other.native;
    broken.failClose = fakeLibraryError('other', 'disk full');
    const lines = logger.$testCapture();
    try {
      await new SearchHost().close();
    } finally {
      logger.$testReset();
    }
    assert.equal(client.isClosed, true);
    const failed = lines.filter((l) => l.level === 'warn');
    assert.equal(failed.length, 1);
    testMatch.like(failed[0], {
      message: 'a search engine failed to close',
      fields: { engine: 'broken' },
    });
    assert.notEqual(failed[0]?.error, undefined);
  });

  test('[search-t418] a connection that does not close in time is named in a warning; the others still close', async () => {
    const hung = FakeEngine.create('hung').configure({}).attach();
    const other = FakeEngine.create('other').configure({}).attach();
    await hung.connect();
    await other.connect();
    vi.spyOn(hung, 'close').mockReturnValue(new Promise<void>(() => undefined));
    const lines = logger.$testCapture();
    try {
      const signal = new AbortController().signal;
      await new SearchHost().close({ stage: 'shutdown', signal, timeoutMs: 20 });
    } finally {
      logger.$testReset();
      vi.restoreAllMocks();
    }
    assert.equal(other.isConnected, false);
    const late = lines.filter((l) => l.level === 'warn');
    assert.equal(late.length, 1);
    testMatch.like(late[0], {
      message: 'a search engine did not close in time',
      fields: { area: 'search', connection: 'hung', timeoutMs: 10 },
    });
  });

  test('[search-t122] a client that opens after the timeout of connect is closed when it arrives', async () => {
    const engine = FakeEngine.create('late').configure({ timeoutMs: 10 }).attach();
    let release = (): void => undefined;
    engine.openGate = new Promise((resolve) => {
      release = resolve;
    });
    await assert.rejects(engine.connect(), SearchUnavailableError);
    release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(engine.opened.length, 1);
    assert.equal(engine.opened[0]?.isClosed, true);
    assert.equal(engine.isConnected, false);
  });

  test('[search-t123] a late client is closed without touching the connection opened since', async () => {
    const engine = FakeEngine.create('retry').configure({ timeoutMs: 10 }).attach();
    let release = (): void => undefined;
    engine.openGate = new Promise((resolve) => {
      release = resolve;
    });
    await assert.rejects(engine.connect(), SearchUnavailableError);
    engine.openGate = undefined;
    await engine.connect();
    const live = engine.native;
    release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(engine.opened.length, 2);
    assert.equal(engine.opened.filter((c) => c.isClosed).length, 1);
    assert.equal(engine.native, live);
    assert.equal(live.isClosed, false);
  });

  test('[search-t124] a second connect shares the open in flight; close waits for it and closes its client', async () => {
    const engine = FakeEngine.create('slow').configure({}).attach();
    let release = (): void => undefined;
    engine.openGate = new Promise((resolve) => {
      release = resolve;
    });
    const connecting = engine.connect();
    const second = engine.connect();
    const closing = engine.close();
    release();
    await Promise.all([connecting, second, closing]);
    assert.equal(engine.opened.length, 1);
    assert.equal(engine.opened[0]?.isClosed, true);
    assert.equal(engine.isConnected, false);
  });

  test('[search-t125] a late client that fails to close is logged as a warning', async () => {
    const engine = FakeEngine.create('late-broken').configure({ timeoutMs: 10 }).attach();
    let release = (): void => undefined;
    engine.openGate = new Promise((resolve) => {
      release = resolve;
    });
    await assert.rejects(engine.connect(), SearchUnavailableError);
    engine.failClose = fakeLibraryError('other', 'disk full');
    const lines = logger.$testCapture();
    try {
      release();
      await new Promise((resolve) => setTimeout(resolve, 5));
    } finally {
      logger.$testReset();
    }
    const failed = lines.filter((l) => l.message.includes('opened after the timeout'));
    assert.equal(failed.length, 1);
    testMatch.like(failed[0], { level: 'warn', fields: { engine: 'late-broken', op: 'connect' } });
  });
});

describe('calls and errors', () => {
  test('[search-t126] ensureIndex makes a missing index and updates a known one', async () => {
    const engine = await opened();
    await engine.ensureIndex('items', SPEC);
    await engine.ensureIndex('others', { fields: { name: 'keyword' } });
    testMatch.same(engine.native.calls, [
      'exists items',
      'update items',
      'exists others',
      'make others',
    ]);
    testMatch.same(engine.native.shapes.get('others'), {
      fields: { name: { type: 'keyword', isArray: false, weight: 1 } },
      synonyms: [],
    });
  });

  test('[search-t127] drops a known index, and does nothing for a missing one', async () => {
    const engine = await opened();
    await engine.dropIndex('items');
    await engine.dropIndex('others');
    testMatch.same(engine.native.calls, ['exists items', 'remove items', 'exists others']);
  });

  test('[search-t128] runs nothing before connect', async () => {
    const engine = FakeEngine.create().configure({}).attach();
    engine.define('items', SPEC);
    await assert.rejects(engine.count('items'), SearchUnavailableError);
    await assert.rejects(engine.hasIndex('items'), SearchUnavailableError);
    assert.equal(
      testTool.codeOf(() => engine.native),
      'leyyo.search.not-open',
    );
  });

  test('[search-t129] maps the errors of the library, the original as the cause', async () => {
    const engine = await opened();
    const original = fakeLibraryError('quota', 'too many requests');
    engine.native.next = original;
    const error = await testTool.rejectionOf(engine.count('items'));
    assert.ok(error instanceof SearchQuotaError);
    testMatch.like(error.params, { connection: 'main', driver: 'fake', op: 'count' });
    assert.ok(error.$causes.includes(original));
  });

  test('[search-t130] an unknown error is SearchEngineError; an error of the platform stays', () => {
    const engine = FakeEngine.create().configure({}).attach();
    assert.ok(engine.mapError(fakeLibraryError('other')) instanceof SearchEngineError);
    const own = new SearchQueryError({ connection: 'x', op: 'y' });
    assert.equal(engine.mapError(own), own);
    const developer = new DeveloperError('x.y', 'z');
    assert.equal(engine.mapError(developer), developer);
  });

  test('[search-t131] a call longer than timeoutMs is SearchTimeoutError', async () => {
    const engine = FakeEngine.create('slow').configure({ timeoutMs: 20 }).attach();
    await engine.connect();
    engine.define('items', SPEC);
    engine.native.hold = new Promise(() => undefined);
    const error = await testTool.rejectionOf(engine.count('items'));
    assert.ok(error instanceof SearchTimeoutError);
    testMatch.like(error.params, {
      op: 'count',
      timeoutMs: 20,
      $status: 504,
    });
    engine.native.hold = undefined;
    assert.equal(await engine.count('items'), 0);
  });

  test('[search-t132] an index not declared in the process is refused', async () => {
    const engine = await opened();
    assert.equal(
      await testTool.rejectionCodeOf(engine.count('others')),
      'leyyo.search.unknown-index',
    );
    assert.equal(
      await testTool.rejectionCodeOf(engine.search('others')),
      'leyyo.search.unknown-index',
    );
    assert.equal(
      await testTool.rejectionCodeOf(engine.upsert('others', [{ id: 'a' }])),
      'leyyo.search.unknown-index',
    );
    testMatch.same(engine.native.calls, []);
  });

  test('[search-t133] without timeoutMs a call has a 5-minute limit (dsr.10.3); 0 turns it off', async () => {
    vi.useFakeTimers();
    try {
      /** A count that never answers: its error once it ends, `done` if it answers. */
      const hung = async (engine: FakeEngine): Promise<{ outcome: Promise<unknown> }> => {
        await engine.connect();
        engine.define('items', SPEC);
        engine.native.hold = new Promise(() => undefined);
        const outcome = engine.count('items').then(
          () => 'done',
          (e: unknown) => e,
        );
        return { outcome };
      };
      /** How `outcome` stands after `ms` more: its result, or `pending`. */
      const after = async (call: { outcome: Promise<unknown> }, ms: number): Promise<unknown> => {
        await vi.advanceTimersByTimeAsync(ms);
        return Promise.race([call.outcome, Promise.resolve('pending')]);
      };
      const plain = await hung(FakeEngine.create('ceiling').configure({}).attach());
      assert.equal(await after(plain, 299_000), 'pending');
      const late = await after(plain, 1000);
      assert.ok(late instanceof SearchTimeoutError);
      testMatch.like(late.params, { op: 'count', timeoutMs: 300_000 });
      const off = await hung(FakeEngine.create('no-ceiling').configure({ timeoutMs: 0 }).attach());
      assert.equal(await after(off, 3_600_000), 'pending');
    } finally {
      vi.useRealTimers();
    }
  });

  test('[search-t134] a driver call that throws at once fails that call; its timer never rejects unhandled', async () => {
    const engine = FakeEngine.create('sync').configure({ timeoutMs: 20 }).attach();
    await engine.connect();
    engine.define('items', SPEC);
    engine.native.throwNow = fakeLibraryError('quota', 'at once');
    await assert.rejects(engine.count('items'), SearchQuotaError);
    // Past the timeout: an orphaned timer would reject with nobody listening and fail the run.
    await testTool.settle(60);
    assert.equal(await engine.count('items'), 0);
  });

  test('[search-t135] a call that times out aborts the signal the driver got; the time left is given', async () => {
    const engine = FakeEngine.create('abort').configure({ timeoutMs: 30 }).attach();
    await engine.connect();
    engine.define('items', SPEC);
    engine.native.hold = new Promise(() => undefined);
    await assert.rejects(engine.count('items'), SearchTimeoutError);
    const [scope] = engine.native.scopes;
    assert.ok(scope?.signal instanceof AbortSignal);
    assert.equal(scope.signal.aborted, true);
    assert.ok(scope.signal.reason instanceof SearchTimeoutError);
    assert.ok(scope.timeLeftMs !== undefined && scope.timeLeftMs > 0 && scope.timeLeftMs <= 30);
    engine.native.hold = undefined;
    await engine.count('items');
    assert.equal(engine.native.scopes[1]?.signal?.aborted, false);
    const off = FakeEngine.create('no-limit').configure({ timeoutMs: 0 }).attach();
    await off.connect();
    off.define('items', SPEC);
    await off.count('items');
    testMatch.same(off.native.scopes, [{ signal: undefined }]);
  });

  test('[search-t136] a timeoutMs that is not an integer from 0 to 2^31-1 does not open', async () => {
    for (const timeoutMs of [-1, 1.5, 2_147_483_648, Number.POSITIVE_INFINITY, Number.NaN]) {
      const engine = FakeEngine.create(`bad`).configure({ timeoutMs }).attach();
      assert.equal(
        await testTool.rejectionCodeOf(engine.connect()),
        'leyyo.search.invalid-timeout',
      );
      assert.equal(engine.opened.length, 0);
      searches.$testReset();
    }
    const top = FakeEngine.create('top').configure({ timeoutMs: 2_147_483_647 }).attach();
    await top.connect();
    assert.equal(top.isConnected, true);
  });

  test('[search-t137] an HTTP 500 is SearchEngineError and leaves the connection up; 502 and 503 are unavailable', () => {
    const engine = FakeEngine.create().configure({}).attach();
    assert.equal(engine.classOf(500), SearchEngineError);
    assert.equal(engine.classOf(501), SearchEngineError);
    assert.equal(engine.classOf(502), SearchUnavailableError);
    assert.equal(engine.classOf(503), SearchUnavailableError);
    assert.equal(engine.classOf(504), SearchTimeoutError);
    assert.equal(engine.classOf(429), SearchQuotaError);
    assert.equal(engine.classOf(404), SearchQueryError);
    assert.equal(engine.classOf(200), undefined);
  });
});

describe('documents and searches', () => {
  test('[search-t138] get gives the documents in the order of the ids, once each', async () => {
    const engine = await opened();
    await engine.upsert('items', [{ id: 'a' }, { id: 'b', lang: 'en' }]);
    const documents = await engine.get('items', ['b', 'x', 'a', 'b']);
    testMatch.same(documents, [{ id: 'b', lang: 'en' }, { id: 'a' }]);
    assert.ok(engine.native.calls.includes('fetch b,x,a'));
  });

  test('[search-t139] calls nothing for no documents or ids', async () => {
    const engine = await opened();
    await engine.upsert('items', []);
    testMatch.same(await engine.get('items', []), []);
    await engine.delete('items', []);
    testMatch.same(engine.native.calls, []);
    await engine.delete('items', ['a', 'a', 'b']);
    testMatch.same(engine.native.calls, ['delete a,b']);
  });

  test('[search-t140] keeps dates as epoch milliseconds in the engine and gives ISO times back', async () => {
    const engine = await opened();
    await engine.upsert('items', [
      { id: 'a', publishedAt: '2026-01-02T03:04:05+03:00', lang: null, year: undefined },
    ]);
    testMatch.same(engine.native.documents.get('a'), {
      id: 'a',
      publishedAt: Date.UTC(2026, 0, 2, 0, 4, 5),
    });
    testMatch.same(await engine.get('items', ['a']), [
      { id: 'a', publishedAt: '2026-01-02T00:04:05.000Z' },
    ]);
  });

  test('[search-t141] search fills the defaults, sorts by id without a query and keeps the limit', async () => {
    const engine = await opened();
    await engine.upsert(
      'items',
      ['d', 'b', 'a', 'c'].map((id) => ({ id })),
    );
    const result = await engine.search('items', { limit: 3 });
    testMatch.same(result, {
      items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      limit: 3,
      offset: 0,
      total: 4,
    });
    testMatch.like(engine.native.queries[0], {
      query: '',
      where: [],
      orderBy: [{ name: 'id', direction: 'asc' }],
      limit: 3,
      offset: 0,
    });
  });

  test('[search-t142] a query without a sort leaves the order to the engine; a sort ends with id', async () => {
    const engine = await opened();
    await engine.search('items', { query: '  harbor ' });
    await engine.search('items', {
      query: 'harbor',
      orderBy: [{ name: 'year', direction: 'desc' }],
    });
    await engine.search('items', { orderBy: [{ name: 'id', direction: 'desc' }] });
    testMatch.same(
      engine.native.queries.map((q) => [q.query, q.orderBy]),
      [
        ['harbor', []],
        [
          'harbor',
          [
            { name: 'year', direction: 'desc' },
            { name: 'id', direction: 'asc' },
          ],
        ],
        ['', [{ name: 'id', direction: 'desc' }]],
      ],
    );
  });

  test('[search-t143] conditions reach the driver with the type of their field, dates in milliseconds', async () => {
    const engine = await opened();
    await engine.search('items', {
      where: [
        { name: 'publishedAt', op: 'gte', values: ['2026-01-01T00:00:00Z'] },
        { name: 'tags', op: 'intersects', values: ['a', 'b'] },
        { name: 'id', op: 'in', values: ['x'] },
      ],
    });
    testMatch.same(engine.native.queries[0]?.where, [
      {
        name: 'publishedAt',
        op: 'gte',
        values: [Date.UTC(2026, 0, 1)],
        type: 'date',
        isArray: false,
      },
      { name: 'tags', op: 'intersects', values: ['a', 'b'], type: 'keyword', isArray: true },
      { name: 'id', op: 'in', values: ['x'], type: 'keyword', isArray: false },
    ]);
  });

  test('[search-t144] a query of no letter or digit finds nothing without asking the engine', async () => {
    const engine = await opened();
    await engine.upsert('items', [{ id: 'a', title: 'quiet harbor' }]);
    testMatch.same(await engine.search('items', { query: '!!! ?' }), {
      items: [],
      limit: 20,
      offset: 0,
      total: 0,
    });
    testMatch.same(engine.native.queries, []);
    await engine.search('items', { query: 'harbor!' });
    assert.equal(engine.native.queries.length, 1);
  });
});

describe('checks of the arguments', () => {
  test('[search-t145] an index name is snake_case, 3 to 63 characters', async () => {
    const engine = await opened();
    for (const name of ['ab', 'Items', 'my-items', '1items', 'x'.repeat(64)]) {
      assert.equal(
        await testTool.rejectionCodeOf(engine.hasIndex(name)),
        'leyyo.search.invalid-index',
        name,
      );
    }
    assert.equal(
      testTool.codeOf(() => {
        engine.define('Items', SPEC);
      }),
      'leyyo.search.invalid-index',
    );
    assert.equal(await engine.hasIndex('my_items_2'), false);
  });

  test('[search-t146] a spec has named fields of known types; only some may be arrays', () => {
    const engine = FakeEngine.create().configure({}).attach();
    const define = (fields: object): string | undefined =>
      testTool.codeOf(() => {
        engine.define('items', { fields } as SearchIndexSpec);
      });
    assert.equal(define({ id: 'keyword' }), 'leyyo.search.invalid-spec');
    assert.equal(define({ _key: 'keyword' }), 'leyyo.search.invalid-spec');
    assert.equal(define({ 'a-b': 'keyword' }), 'leyyo.search.invalid-spec');
    assert.equal(define({ year: 'integer' }), 'leyyo.search.invalid-spec');
    assert.equal(define({ when: { type: 'date', isArray: true } }), 'leyyo.search.invalid-spec');
    assert.equal(
      define({ flags: { type: 'boolean', isArray: true } }),
      'leyyo.search.invalid-spec',
    );
    assert.equal(define({ sizes: { type: 'number', isArray: true } }), undefined);
  });

  test('[search-t147] a document has an id and values that fit its declared fields', async () => {
    const engine = await opened();
    const upsert = (document: object): Promise<string | undefined> =>
      testTool.rejectionCodeOf(engine.upsert('items', [document as never]));
    assert.equal(await upsert({ id: '' }), 'leyyo.search.invalid-document');
    assert.equal(await upsert({ id: 'a b' }), 'leyyo.search.invalid-document');
    assert.equal(await upsert({ id: 'x'.repeat(201) }), 'leyyo.search.invalid-document');
    assert.equal(await upsert({ id: 'a', 'a-b': 1 }), 'leyyo.search.invalid-document');
    assert.equal(await upsert({ id: 'a', year: '2020' }), 'leyyo.search.invalid-document');
    assert.equal(await upsert({ id: 'a', year: Infinity }), 'leyyo.search.invalid-document');
    assert.equal(await upsert({ id: 'a', isDraft: 1 }), 'leyyo.search.invalid-document');
    assert.equal(
      await upsert({ id: 'a', publishedAt: '2026-01-01' }),
      'leyyo.search.invalid-document',
    );
    assert.equal(await upsert({ id: 'a', tags: 'x' }), 'leyyo.search.invalid-document');
    assert.equal(await upsert({ id: 'a', tags: ['x', 1] }), 'leyyo.search.invalid-document');
    assert.equal(await upsert({ id: 'a', lang: ['en'] }), 'leyyo.search.invalid-document');
    assert.equal(
      await upsert({ id: 'a', year: { nested: true } }),
      'leyyo.search.invalid-document',
    );
    assert.equal(await upsert({ id: 'a', extra: ['x', 1] }), 'leyyo.search.invalid-document');
    assert.equal(
      await testTool.rejectionCodeOf(engine.upsert('items', [{ id: 'a' }, { id: 'a' }])),
      'leyyo.search.invalid-document',
    );
    assert.equal(
      await testTool.rejectionCodeOf(engine.get('items', ['a/b'])),
      'leyyo.search.invalid-id',
    );
    assert.equal(
      await testTool.rejectionCodeOf(engine.delete('items', [''])),
      'leyyo.search.invalid-id',
    );
    testMatch.same(engine.native.calls, []);
    await engine.upsert('items', [
      { id: 'a', words: ['x', 'y'], extra: ['x'], rank: 1, isOk: true },
    ]);
    testMatch.same(engine.native.calls, ['upsert a']);
  });

  test('[search-t148] a search has a page in the window and conditions that fit their fields', async () => {
    const engine = await opened();
    const search = async (request: object): Promise<string | undefined> => {
      const e = await testTool.rejectionOf(engine.search('items', request));
      return e instanceof SearchRequestError ? 'invalid' : String(e);
    };
    const invalid = 'invalid';
    assert.equal(await search({ query: 1 }), invalid);
    const condition = (c: object): Promise<string | undefined> => search({ where: [c] });
    assert.equal(await condition({ name: 'missing', op: 'eq', values: ['x'] }), invalid);
    assert.equal(await condition({ name: 'title', op: 'eq', values: ['x'] }), invalid);
    assert.equal(await condition({ name: 'lang', op: 'like', values: ['x'] }), invalid);
    assert.equal(await condition({ name: 'lang', op: 'gt', values: ['x'] }), invalid);
    assert.equal(await condition({ name: 'lang', op: 'eq', values: 'x' }), invalid);
    assert.equal(await condition({ name: 'lang', op: 'eq', values: ['x', 'y'] }), invalid);
    assert.equal(await condition({ name: 'lang', op: 'in', values: [] }), invalid);
    assert.equal(await condition({ name: 'lang', op: 'eq', values: [1] }), invalid);
    assert.equal(await condition({ name: 'year', op: 'between', values: [1] }), invalid);
    assert.equal(await condition({ name: 'isDraft', op: 'in', values: [true] }), invalid);
    assert.equal(
      await condition({ name: 'publishedAt', op: 'gt', values: ['yesterday'] }),
      invalid,
    );
    assert.equal(await condition({ name: 'tags', op: 'eq', values: ['x'] }), invalid);
    assert.equal(await condition({ name: 'lang', op: 'includes', values: ['x'] }), invalid);
    const order = (o: object): Promise<string | undefined> => search({ orderBy: [o] });
    assert.equal(await order({ name: 'title', direction: 'asc' }), invalid);
    assert.equal(await order({ name: 'isDraft', direction: 'asc' }), invalid);
    assert.equal(await order({ name: 'tags', direction: 'asc' }), invalid);
    assert.equal(await order({ name: 'year', direction: 'up' }), invalid);
    assert.equal(
      await search({
        orderBy: [
          { name: 'year', direction: 'asc' },
          { name: 'year', direction: 'desc' },
        ],
      }),
      invalid,
    );
    testMatch.same(engine.native.calls, []);
  });

  test('[search-t149] a limit or an offset out of range is corrected to the nearest allowed value', async () => {
    const engine = await opened();
    const window = async (request: object): Promise<[number, number]> => {
      const result = await engine.search('items', request);
      const sent = engine.native.queries.at(-1);
      testMatch.same([sent?.limit, sent?.offset], [result.limit, result.offset]);
      return [result.limit, result.offset];
    };
    testMatch.same(await window({ limit: 0 }), [1, 0]);
    testMatch.same(await window({ limit: -5 }), [1, 0]);
    testMatch.same(await window({ limit: 251 }), [250, 0]);
    testMatch.same(await window({ offset: -1 }), [20, 0]);
    testMatch.same(await window({ offset: 990, limit: 20 }), [20, 980]);
    testMatch.same(await window({ offset: 5000, limit: 500 }), [250, 750]);
    testMatch.same(await window({}), [20, 0]);
  });

  test('[search-t150] names of the object prototype are no declared fields', async () => {
    const engine = await opened();
    for (const name of ['toString', 'constructor', 'hasOwnProperty', 'valueOf']) {
      const condition = engine.search('items', { where: [{ name, op: 'eq', values: ['x'] }] });
      assert.ok((await testTool.rejectionOf(condition)) instanceof SearchRequestError);
      const order = engine.search('items', { orderBy: [{ name, direction: 'asc' }] });
      assert.ok((await testTool.rejectionOf(order)) instanceof SearchRequestError);
    }
    await engine.upsert('items', [{ id: 'p', toString: 'x', constructor: 1 }]);
    testMatch.same(await engine.get('items', ['p']), [{ id: 'p', toString: 'x', constructor: 1 }]);
  });

  test('[search-t151] a matches pattern is refused when it is a regular expression or too long', async () => {
    const engine = await opened();
    const matches = (value: string): Promise<unknown> =>
      testTool.rejectionOf(
        engine.search('items', { where: [{ name: 'lang', op: 'matches', values: [value] }] }),
      );
    const regex = await matches('/a.*b/');
    assert.ok(regex instanceof SearchRegexRefusedError);
    assert.ok(!('pattern' in regex.params));
    assert.equal(regex.sensitive['pattern'], '/a.*b/');
    const long = 'a'.repeat(SEARCH_PATTERN_MAX_LENGTH + 1);
    const tooLong = await matches(long);
    assert.ok(tooLong instanceof SearchPatternLengthError);
    assert.equal(tooLong.sensitive['pattern'], long);
    assert.equal(await matches('a'.repeat(SEARCH_PATTERN_MAX_LENGTH)), undefined);
    assert.equal(await matches('/'), undefined);
    assert.equal(engine.native.queries.length, 2);
  });

  test('[search-t152] a user mistake is a SearchRequestError (422) with its reason; a fraction is rounded', async () => {
    const engine = await opened();
    const error = await testTool.rejectionOf(
      engine.search('items', { where: [{ name: 'missing', op: 'eq', values: ['x'] }] }),
    );
    assert.ok(error instanceof SearchRequestError);
    assert.ok(error instanceof UnprocessableContentError);
    testMatch.like(error.params, { index: 'items', reason: 'missing is not a declared field' });
    const window = async (request: object): Promise<[number, number]> => {
      const result = await engine.search('items', request);
      return [result.limit, result.offset];
    };
    testMatch.same(await window({ limit: 1.5, offset: 0.4 }), [2, 0]);
    testMatch.same(await window({ limit: Number.NaN, offset: Infinity }), [20, 0]);
    testMatch.same(await window({ limit: '5', offset: '3' }), [20, 0]);
  });

  test('[search-t439] an invalid search answers a caller with its reason and no connection, driver or index, while the service reads them all', async () => {
    const engine = await opened();
    const error = await testTool.rejectionOf(
      engine.search('items', { where: [{ name: 'missing', op: 'eq', values: ['x'] }] }),
    );
    assert.ok(error instanceof SearchRequestError);
    testMatch.like(error.params, { connection: engine.name, driver: engine.tech, index: 'items' });
    assert.equal(error.message, 'The items search is invalid: missing is not a declared field');
    const json = error.toPublicJSON();
    assert.deepEqual(json.params, { reason: 'missing is not a declared field' });
    assert.equal(json.message, 'The search is invalid: missing is not a declared field');
    assert.equal(errorTexts.localize(error), json.message);
  });

  test('[search-t440] every error class of the package keeps the same params out of an answer', () => {
    const params = { connection: 'main', driver: 'fake', index: 'items', op: 'search' };
    for (const cls of [
      SearchAuthenticationError,
      SearchEngineError,
      SearchPatternLengthError,
      SearchQueryError,
      SearchQuotaError,
      SearchRegexRefusedError,
      SearchRequestError,
      SearchTimeoutError,
      SearchUnavailableError,
    ]) {
      const error = new cls(params);
      assert.deepEqual(error.toPublicJSON().params, { op: 'search' }, cls.name);
      assert.equal(error.params['index'], 'items', cls.name);
    }
  });
});

describe('injection', () => {
  test('[search-t153] injects an engine by its name and by its class', () => {
    @Injectable()
    class CatalogService {
      @InjectSearch()
      accessor main!: SearchBase;
      @InjectSearch('docs')
      accessor docs!: SearchBase;
      @InjectSearch(FakeEngine, 'docs')
      accessor typed!: FakeEngine;
      @InjectSearch(OtherEngine, 'docs')
      accessor wrong!: OtherEngine;
    }
    const service = new CatalogService();
    const main = FakeEngine.create().configure({}).attach();
    const docs = FakeEngine.create('docs').configure({}).attach();
    assert.equal(service.main, main);
    assert.equal(service.docs, docs);
    assert.equal(service.typed, docs);
    assert.equal(
      testTool.codeOf(() => service.wrong),
      'leyyo.search.wrong-class',
    );
  });
});

describe('sharing (dsr.5.5)', () => {
  /** A driver built on the fake engine, which shares a matching attached one. */
  class SharingEngine extends FakeEngine {
    static override create(name?: string): FakeSetup {
      return new FakeSetup(
        name,
        (settings, n, _library, hooks) => new SharingEngine(n, settings, hooks),
        undefined,
      );
    }

    pick(own: FakeEngine): FakeEngine | undefined {
      return this.shareOf(own, searches.list() as FakeEngine[], 'search');
    }
  }

  test('[search-t154] an attached connection with the same parameters is shared, also one that names the process scope; another one is not', async () => {
    const same = FakeEngine.create('same').configure({ timeoutMs: 5 }).attach();
    FakeEngine.create('other').configure({ timeoutMs: 9 }).attach();
    const own = FakeEngine.create('own').configure({ timeoutMs: 5 }).$leyyo.build();
    const driver = SharingEngine.create('driver').configure({}).$leyyo.build() as SharingEngine;
    await same.connect();
    await own.connect();
    assert.equal(driver.pick(own), same);
    const lone = FakeEngine.create('lone').configure({ timeoutMs: 1 }).$leyyo.build();
    await lone.connect();
    assert.equal(driver.pick(lone), undefined);
    // `connectionScope: 'process'` is the default: named on one side only, still shared (sql-22).
    const named = FakeEngine.create('named')
      .configure({ timeoutMs: 3, connectionScope: 'process' })
      .attach();
    const plainOwn = FakeEngine.create('plain').configure({ timeoutMs: 3 }).$leyyo.build();
    await named.connect();
    await plainOwn.connect();
    assert.equal(driver.pick(plainOwn), named);
  });

  test('[search-t155] several matching connections stop the start', async () => {
    const a = FakeEngine.create('a').configure({ timeoutMs: 5 }).attach();
    const b = FakeEngine.create('b').configure({ timeoutMs: 5 }).attach();
    const own = FakeEngine.create('own').configure({ timeoutMs: 5 }).$leyyo.build();
    const driver = SharingEngine.create('driver').configure({}).$leyyo.build() as SharingEngine;
    await Promise.all([a.connect(), b.connect(), own.connect()]);
    assert.equal(
      testTool.codeOf(() => driver.pick(own)),
      'leyyo.search.ambiguous-share',
    );
  });
});

/** A fake engine with synonyms, and the prefixed names of a driver on a shared database. */
class PrefixEngine extends FakeEngine {
  override readonly hasSynonyms: boolean = true;
  static override create(name?: string): FakeSetup {
    return new FakeSetup(
      name,
      (settings, n, _library, hooks) => new PrefixEngine(n, settings, hooks),
      undefined,
    );
  }

  /** `prefixedName`, open to the tests. */
  nameOf(prefix: string | undefined, name: string, maxLength?: number): string {
    return this.prefixedName(prefix, name, maxLength);
  }
}

describe('names on a shared database', () => {
  test('[search-t358] puts the prefix, search_ by default, before a name; refuses a bad prefix and too long a name', () => {
    const engine = PrefixEngine.create('prefixed').configure({}).attach() as PrefixEngine;
    assert.equal(engine.nameOf(undefined, 'products'), 'search_products');
    assert.equal(engine.nameOf('idx_', 'products'), 'idx_products');
    assert.equal(engine.nameOf('', 'products'), 'products');
    for (const prefix of ['Search_', '_x', 'a-b', 'search:', 'a'.repeat(31)]) {
      assert.equal(
        testTool.codeOf(() => engine.nameOf(prefix, 'products')),
        'leyyo.search.invalid-prefix',
      );
    }
    assert.equal(engine.nameOf(undefined, 'a'.repeat(56), 63).length, 63);
    assert.equal(
      testTool.codeOf(() => engine.nameOf(undefined, 'a'.repeat(57), 63)),
      'leyyo.search.long-index-name',
    );
  });

  test('[search-t362] folds the words of a synonym group like the words of a text', async () => {
    const engine = PrefixEngine.create('synonyms').configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('cities', {
      fields: { name: 'text' },
      synonyms: [['İzmir', 'IZMIR', 'Smyrna']],
    });
    testMatch.same(engine.native.shapes.get('cities')?.synonyms, [['izmir', 'smyrna']]);
  });
});
