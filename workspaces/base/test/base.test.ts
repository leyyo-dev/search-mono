import { afterEach, describe, expect, it } from 'vitest';
import { DeveloperError, Injectable, logger } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  InjectSearch,
  SEARCH_PATTERN_MAX_LENGTH,
  type SearchBase,
  SearchEngineError,
  searches,
  SearchHost,
  type SearchIndexSpec,
  SearchPatternLengthError,
  SearchQueryError,
  SearchQuotaError,
  SearchRegexRefusedError,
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

describe('[3.1] pool', () => {
  it('[3.1.3] gets an engine typed by its class, and checks the class', () => {
    const main = FakeEngine.create('main').configure({}).attach();
    expect(searches.get(FakeEngine, 'main')).toBe(main);
    expect(testTool.codeOf(() => searches.get(OtherEngine, 'main'))).toBe(
      'leyyo.search.wrong-class',
    );
  });
});

describe('[3.2] setup', () => {
  it('[3.2.2] .configure() is called once and is required', () => {
    expect(testTool.codeOf(() => FakeEngine.create('a').configure({}).configure({}))).toBe(
      'leyyo.search.repeated-option',
    );
    expect(testTool.codeOf(() => FakeEngine.create('b').attach())).toBe(
      'leyyo.search.missing-options',
    );
  });

  it('[3.2.3] the options are read when the engine opens', async () => {
    const engine = FakeEngine.create('c').configure({ timeoutMs: 5 }).attach();
    await engine.connect();
    expect(engine.options).toEqual({ timeoutMs: 5 });
  });
});

describe('[3.3] host', () => {
  it('[3.3.3] an engine that cannot open stops the bootstrap with a mapped error', async () => {
    const engine = FakeEngine.create('broken').configure({}).attach();
    engine.failOpen = fakeLibraryError('other', 'refused');
    const error = await testTool.rejectionOf(new SearchHost().connect());
    expect(error).toBeInstanceOf(SearchEngineError);
    expect((error as SearchEngineError).params).toMatchObject({
      engine: 'broken',
      op: 'connect',
    });
  });

  it('[3.3.4] a connection that fails to close is logged with its name; the others still close', async () => {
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
    expect(client.isClosed).toBe(true);
    const failed = lines.filter((l) => l.level === 'error');
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      message: 'a search engine failed to close',
      fields: { engine: 'broken' },
    });
    expect(failed[0]?.error).toBeDefined();
  });

  it('[3.3.5] a client that opens after the timeout of connect is closed when it arrives', async () => {
    const engine = FakeEngine.create('late').configure({ timeoutMs: 10 }).attach();
    let release = (): void => undefined;
    engine.openGate = new Promise((resolve) => {
      release = resolve;
    });
    await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
    release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(engine.opened).toHaveLength(1);
    expect(engine.opened[0]?.isClosed).toBe(true);
    expect(engine.isConnected).toBe(false);
  });

  it('[3.3.6] a late client is closed without touching the connection opened since', async () => {
    const engine = FakeEngine.create('retry').configure({ timeoutMs: 10 }).attach();
    let release = (): void => undefined;
    engine.openGate = new Promise((resolve) => {
      release = resolve;
    });
    await expect(engine.connect()).rejects.toThrow(SearchUnavailableError);
    engine.openGate = undefined;
    await engine.connect();
    const live = engine.native;
    release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(engine.opened).toHaveLength(2);
    expect(engine.opened.filter((c) => c.isClosed)).toHaveLength(1);
    expect(engine.native).toBe(live);
    expect(live.isClosed).toBe(false);
  });
});

describe('[3.4] calls and errors', () => {
  it('[3.4.1] ensureIndex makes a missing index and updates a known one', async () => {
    const engine = await opened();
    await engine.ensureIndex('items', SPEC);
    await engine.ensureIndex('others', { fields: { name: 'keyword' } });
    expect(engine.native.calls).toEqual([
      'exists items',
      'update items',
      'exists others',
      'make others',
    ]);
    expect(engine.native.shapes.get('others')).toEqual({
      fields: { name: { type: 'keyword', isArray: false, weight: 1 } },
      synonyms: [],
    });
  });

  it('[3.4.2] drops a known index, and does nothing for a missing one', async () => {
    const engine = await opened();
    await engine.dropIndex('items');
    await engine.dropIndex('others');
    expect(engine.native.calls).toEqual(['exists items', 'remove items', 'exists others']);
  });

  it('[3.4.3] runs nothing before connect', async () => {
    const engine = FakeEngine.create().configure({}).attach();
    engine.define('items', SPEC);
    await expect(engine.count('items')).rejects.toThrow(SearchUnavailableError);
    await expect(engine.hasIndex('items')).rejects.toThrow(SearchUnavailableError);
    expect(testTool.codeOf(() => engine.native)).toBe('leyyo.search.not-open');
  });

  it('[3.4.4] maps the errors of the library, the original as the cause', async () => {
    const engine = await opened();
    const original = fakeLibraryError('quota', 'too many requests');
    engine.native.next = original;
    const error = await testTool.rejectionOf(engine.count('items'));
    expect(error).toBeInstanceOf(SearchQuotaError);
    expect((error as SearchQuotaError).params).toMatchObject({ engine: 'main', op: 'count' });
    expect((error as SearchQuotaError).$causes).toContain(original);
  });

  it('[3.4.5] an unknown error is SearchEngineError; an error of the platform stays', () => {
    const engine = FakeEngine.create().configure({}).attach();
    expect(engine.mapError(fakeLibraryError('other'))).toBeInstanceOf(SearchEngineError);
    const own = new SearchQueryError({ engine: 'x', op: 'y' });
    expect(engine.mapError(own)).toBe(own);
    const developer = new DeveloperError('x.y', 'z');
    expect(engine.mapError(developer)).toBe(developer);
  });

  it('[3.4.6] a call longer than timeoutMs is SearchTimeoutError', async () => {
    const engine = FakeEngine.create('slow').configure({ timeoutMs: 20 }).attach();
    await engine.connect();
    engine.define('items', SPEC);
    engine.native.hold = new Promise(() => undefined);
    const error = await testTool.rejectionOf(engine.count('items'));
    expect(error).toBeInstanceOf(SearchTimeoutError);
    expect((error as SearchTimeoutError).params).toMatchObject({
      op: 'count',
      timeoutMs: 20,
      $status: 504,
    });
    engine.native.hold = undefined;
    expect(await engine.count('items')).toBe(0);
  });

  it('[3.4.7] an index not declared in the process is refused', async () => {
    const engine = await opened();
    expect(await testTool.rejectionCodeOf(engine.count('others'))).toBe(
      'leyyo.search.unknown-index',
    );
    expect(await testTool.rejectionCodeOf(engine.search('others'))).toBe(
      'leyyo.search.unknown-index',
    );
    expect(await testTool.rejectionCodeOf(engine.upsert('others', [{ id: 'a' }]))).toBe(
      'leyyo.search.unknown-index',
    );
    expect(engine.native.calls).toEqual([]);
  });
});

describe('[3.5] documents and searches', () => {
  it('[3.5.1] get gives the documents in the order of the ids, once each', async () => {
    const engine = await opened();
    await engine.upsert('items', [{ id: 'a' }, { id: 'b', lang: 'en' }]);
    const documents = await engine.get('items', ['b', 'x', 'a', 'b']);
    expect(documents).toEqual([{ id: 'b', lang: 'en' }, { id: 'a' }]);
    expect(engine.native.calls).toContain('fetch b,x,a');
  });

  it('[3.5.2] calls nothing for no documents or ids', async () => {
    const engine = await opened();
    await engine.upsert('items', []);
    expect(await engine.get('items', [])).toEqual([]);
    await engine.delete('items', []);
    expect(engine.native.calls).toEqual([]);
    await engine.delete('items', ['a', 'a', 'b']);
    expect(engine.native.calls).toEqual(['delete a,b']);
  });

  it('[3.5.3] keeps dates as epoch milliseconds in the engine and gives ISO times back', async () => {
    const engine = await opened();
    await engine.upsert('items', [
      { id: 'a', publishedAt: '2026-01-02T03:04:05+03:00', lang: null, year: undefined },
    ]);
    expect(engine.native.documents.get('a')).toEqual({
      id: 'a',
      publishedAt: Date.UTC(2026, 0, 2, 0, 4, 5),
    });
    expect(await engine.get('items', ['a'])).toEqual([
      { id: 'a', publishedAt: '2026-01-02T00:04:05.000Z' },
    ]);
  });

  it('[3.5.4] search fills the defaults, sorts by id without a query and keeps the limit', async () => {
    const engine = await opened();
    await engine.upsert(
      'items',
      ['d', 'b', 'a', 'c'].map((id) => ({ id })),
    );
    const result = await engine.search('items', { limit: 3 });
    expect(result).toEqual({
      items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      limit: 3,
      offset: 0,
      total: 4,
    });
    expect(engine.native.queries[0]).toMatchObject({
      query: '',
      where: [],
      orderBy: [{ name: 'id', direction: 'asc' }],
      limit: 3,
      offset: 0,
    });
  });

  it('[3.5.5] a query without a sort leaves the order to the engine; a sort ends with id', async () => {
    const engine = await opened();
    await engine.search('items', { query: '  harbor ' });
    await engine.search('items', {
      query: 'harbor',
      orderBy: [{ name: 'year', direction: 'desc' }],
    });
    await engine.search('items', { orderBy: [{ name: 'id', direction: 'desc' }] });
    expect(engine.native.queries.map((q) => [q.query, q.orderBy])).toEqual([
      ['harbor', []],
      [
        'harbor',
        [
          { name: 'year', direction: 'desc' },
          { name: 'id', direction: 'asc' },
        ],
      ],
      ['', [{ name: 'id', direction: 'desc' }]],
    ]);
  });

  it('[3.5.6] conditions reach the driver with the type of their field, dates in milliseconds', async () => {
    const engine = await opened();
    await engine.search('items', {
      where: [
        { name: 'publishedAt', op: 'gte', values: ['2026-01-01T00:00:00Z'] },
        { name: 'tags', op: 'intersects', values: ['a', 'b'] },
        { name: 'id', op: 'in', values: ['x'] },
      ],
    });
    expect(engine.native.queries[0]?.where).toEqual([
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
});

describe('[3.6] checks of the arguments', () => {
  it('[3.6.1] an index name is snake_case, 3 to 63 characters', async () => {
    const engine = await opened();
    for (const name of ['ab', 'Items', 'my-items', '1items', 'x'.repeat(64)]) {
      expect(await testTool.rejectionCodeOf(engine.hasIndex(name)), name).toBe(
        'leyyo.search.invalid-index',
      );
    }
    expect(
      testTool.codeOf(() => {
        engine.define('Items', SPEC);
      }),
    ).toBe('leyyo.search.invalid-index');
    expect(await engine.hasIndex('my_items_2')).toBe(false);
  });

  it('[3.6.2] a spec has named fields of known types; only some may be arrays', () => {
    const engine = FakeEngine.create().configure({}).attach();
    const define = (fields: object): string | undefined =>
      testTool.codeOf(() => {
        engine.define('items', { fields } as SearchIndexSpec);
      });
    expect(define({ id: 'keyword' })).toBe('leyyo.search.invalid-spec');
    expect(define({ _key: 'keyword' })).toBe('leyyo.search.invalid-spec');
    expect(define({ 'a-b': 'keyword' })).toBe('leyyo.search.invalid-spec');
    expect(define({ year: 'integer' })).toBe('leyyo.search.invalid-spec');
    expect(define({ when: { type: 'date', isArray: true } })).toBe('leyyo.search.invalid-spec');
    expect(define({ flags: { type: 'boolean', isArray: true } })).toBe('leyyo.search.invalid-spec');
    expect(define({ sizes: { type: 'number', isArray: true } })).toBeUndefined();
  });

  it('[3.6.3] a document has an id and values that fit its declared fields', async () => {
    const engine = await opened();
    const upsert = (document: object): Promise<string | undefined> =>
      testTool.rejectionCodeOf(engine.upsert('items', [document as never]));
    expect(await upsert({ id: '' })).toBe('leyyo.search.invalid-document');
    expect(await upsert({ id: 'a b' })).toBe('leyyo.search.invalid-document');
    expect(await upsert({ id: 'x'.repeat(201) })).toBe('leyyo.search.invalid-document');
    expect(await upsert({ id: 'a', 'a-b': 1 })).toBe('leyyo.search.invalid-document');
    expect(await upsert({ id: 'a', year: '2020' })).toBe('leyyo.search.invalid-document');
    expect(await upsert({ id: 'a', year: Infinity })).toBe('leyyo.search.invalid-document');
    expect(await upsert({ id: 'a', isDraft: 1 })).toBe('leyyo.search.invalid-document');
    expect(await upsert({ id: 'a', publishedAt: '2026-01-01' })).toBe(
      'leyyo.search.invalid-document',
    );
    expect(await upsert({ id: 'a', tags: 'x' })).toBe('leyyo.search.invalid-document');
    expect(await upsert({ id: 'a', tags: ['x', 1] })).toBe('leyyo.search.invalid-document');
    expect(await upsert({ id: 'a', lang: ['en'] })).toBe('leyyo.search.invalid-document');
    expect(await upsert({ id: 'a', year: { nested: true } })).toBe('leyyo.search.invalid-document');
    expect(await upsert({ id: 'a', extra: ['x', 1] })).toBe('leyyo.search.invalid-document');
    expect(await testTool.rejectionCodeOf(engine.upsert('items', [{ id: 'a' }, { id: 'a' }]))).toBe(
      'leyyo.search.invalid-document',
    );
    expect(await testTool.rejectionCodeOf(engine.get('items', ['a/b']))).toBe(
      'leyyo.search.invalid-id',
    );
    expect(await testTool.rejectionCodeOf(engine.delete('items', ['']))).toBe(
      'leyyo.search.invalid-id',
    );
    expect(engine.native.calls).toEqual([]);
    await engine.upsert('items', [
      { id: 'a', words: ['x', 'y'], extra: ['x'], rank: 1, isOk: true },
    ]);
    expect(engine.native.calls).toEqual(['upsert a']);
  });

  it('[3.6.4] a search has a page in the window and conditions that fit their fields', async () => {
    const engine = await opened();
    const search = (request: object): Promise<string | undefined> =>
      testTool.rejectionCodeOf(engine.search('items', request));
    const invalid = 'leyyo.search.invalid-request';
    expect(await search({ query: 1 })).toBe(invalid);
    expect(await search({ limit: 1.5 })).toBe(invalid);
    expect(await search({ offset: 0.5 })).toBe(invalid);
    const condition = (c: object): Promise<string | undefined> => search({ where: [c] });
    expect(await condition({ name: 'missing', op: 'eq', values: ['x'] })).toBe(invalid);
    expect(await condition({ name: 'title', op: 'eq', values: ['x'] })).toBe(invalid);
    expect(await condition({ name: 'lang', op: 'like', values: ['x'] })).toBe(invalid);
    expect(await condition({ name: 'lang', op: 'gt', values: ['x'] })).toBe(invalid);
    expect(await condition({ name: 'lang', op: 'eq', values: 'x' })).toBe(invalid);
    expect(await condition({ name: 'lang', op: 'eq', values: ['x', 'y'] })).toBe(invalid);
    expect(await condition({ name: 'lang', op: 'in', values: [] })).toBe(invalid);
    expect(await condition({ name: 'lang', op: 'eq', values: [1] })).toBe(invalid);
    expect(await condition({ name: 'year', op: 'between', values: [1] })).toBe(invalid);
    expect(await condition({ name: 'isDraft', op: 'in', values: [true] })).toBe(invalid);
    expect(await condition({ name: 'publishedAt', op: 'gt', values: ['yesterday'] })).toBe(invalid);
    expect(await condition({ name: 'tags', op: 'eq', values: ['x'] })).toBe(invalid);
    expect(await condition({ name: 'lang', op: 'includes', values: ['x'] })).toBe(invalid);
    const order = (o: object): Promise<string | undefined> => search({ orderBy: [o] });
    expect(await order({ name: 'title', direction: 'asc' })).toBe(invalid);
    expect(await order({ name: 'isDraft', direction: 'asc' })).toBe(invalid);
    expect(await order({ name: 'tags', direction: 'asc' })).toBe(invalid);
    expect(await order({ name: 'year', direction: 'up' })).toBe(invalid);
    expect(
      await search({
        orderBy: [
          { name: 'year', direction: 'asc' },
          { name: 'year', direction: 'desc' },
        ],
      }),
    ).toBe(invalid);
    expect(engine.native.calls).toEqual([]);
  });

  it('[3.6.5] a limit or an offset out of range is corrected to the nearest allowed value', async () => {
    const engine = await opened();
    const window = async (request: object): Promise<[number, number]> => {
      const result = await engine.search('items', request);
      const sent = engine.native.queries.at(-1);
      expect([sent?.limit, sent?.offset]).toEqual([result.limit, result.offset]);
      return [result.limit, result.offset];
    };
    expect(await window({ limit: 0 })).toEqual([1, 0]);
    expect(await window({ limit: -5 })).toEqual([1, 0]);
    expect(await window({ limit: 251 })).toEqual([250, 0]);
    expect(await window({ offset: -1 })).toEqual([20, 0]);
    expect(await window({ offset: 990, limit: 20 })).toEqual([20, 980]);
    expect(await window({ offset: 5000, limit: 500 })).toEqual([250, 750]);
    expect(await window({})).toEqual([20, 0]);
  });

  it('[3.6.6] names of the object prototype are no declared fields', async () => {
    const engine = await opened();
    const invalid = 'leyyo.search.invalid-request';
    for (const name of ['toString', 'constructor', 'hasOwnProperty', 'valueOf']) {
      const condition = engine.search('items', { where: [{ name, op: 'eq', values: ['x'] }] });
      expect(await testTool.rejectionCodeOf(condition)).toBe(invalid);
      const order = engine.search('items', { orderBy: [{ name, direction: 'asc' }] });
      expect(await testTool.rejectionCodeOf(order)).toBe(invalid);
    }
    await engine.upsert('items', [{ id: 'p', toString: 'x', constructor: 1 }]);
    expect(await engine.get('items', ['p'])).toEqual([{ id: 'p', toString: 'x', constructor: 1 }]);
  });

  it('[3.6.7] a matches pattern is refused when it is a regular expression or too long', async () => {
    const engine = await opened();
    const matches = (value: string): Promise<unknown> =>
      testTool.rejectionOf(
        engine.search('items', { where: [{ name: 'lang', op: 'matches', values: [value] }] }),
      );
    const regex = await matches('/a.*b/');
    expect(regex).toBeInstanceOf(SearchRegexRefusedError);
    expect((regex as SearchRegexRefusedError).params).not.toHaveProperty('pattern');
    expect((regex as SearchRegexRefusedError).sensitive['pattern']).toBe('/a.*b/');
    const long = 'a'.repeat(SEARCH_PATTERN_MAX_LENGTH + 1);
    const tooLong = await matches(long);
    expect(tooLong).toBeInstanceOf(SearchPatternLengthError);
    expect((tooLong as SearchPatternLengthError).sensitive['pattern']).toBe(long);
    expect(await matches('a'.repeat(SEARCH_PATTERN_MAX_LENGTH))).toBeUndefined();
    expect(await matches('/')).toBeUndefined();
    expect(engine.native.queries).toHaveLength(2);
  });
});

describe('[3.7] injection', () => {
  it('[3.7.1] injects an engine by its name and by its class', () => {
    @Injectable()
    class CatalogService {
      @InjectSearch() accessor main!: SearchBase;
      @InjectSearch('docs') accessor docs!: SearchBase;
      @InjectSearch(FakeEngine, 'docs') accessor typed!: FakeEngine;
      @InjectSearch(OtherEngine, 'docs') accessor wrong!: OtherEngine;
    }
    const service = new CatalogService();
    const main = FakeEngine.create().configure({}).attach();
    const docs = FakeEngine.create('docs').configure({}).attach();
    expect(service.main).toBe(main);
    expect(service.docs).toBe(docs);
    expect(service.typed).toBe(docs);
    expect(testTool.codeOf(() => service.wrong)).toBe('leyyo.search.wrong-class');
  });
});

describe('[3.8] sharing (dsr.5.5)', () => {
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

  it('[3.8.1] an attached connection with the same parameters is shared, another one is not', async () => {
    const same = FakeEngine.create('same').configure({ timeoutMs: 5 }).attach();
    FakeEngine.create('other').configure({ timeoutMs: 9 }).attach();
    const own = FakeEngine.create('own').configure({ timeoutMs: 5 }).$leyyo.build();
    const driver = SharingEngine.create('driver').configure({}).$leyyo.build() as SharingEngine;
    await same.connect();
    await own.connect();
    expect(driver.pick(own)).toBe(same);
    const lone = FakeEngine.create('lone').configure({ timeoutMs: 1 }).$leyyo.build();
    await lone.connect();
    expect(driver.pick(lone)).toBeUndefined();
  });

  it('[3.8.2] several matching connections stop the start', async () => {
    const a = FakeEngine.create('a').configure({ timeoutMs: 5 }).attach();
    const b = FakeEngine.create('b').configure({ timeoutMs: 5 }).attach();
    const own = FakeEngine.create('own').configure({ timeoutMs: 5 }).$leyyo.build();
    const driver = SharingEngine.create('driver').configure({}).$leyyo.build() as SharingEngine;
    await Promise.all([a.connect(), b.connect(), own.connect()]);
    expect(testTool.codeOf(() => driver.pick(own))).toBe('leyyo.search.ambiguous-share');
  });
});
