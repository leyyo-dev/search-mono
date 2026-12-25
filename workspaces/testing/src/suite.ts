import { afterAll, beforeAll, describe, test as vitestTest, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { DeveloperError } from '@leyyo/core';
import {
  SearchPatternLengthError,
  SearchQueryError,
  SearchRegexRefusedError,
  SearchUnavailableError,
  type SearchCondition,
  type SearchDocument,
  type SearchFilterOp,
  type SearchBase,
  type SearchIndexSpec,
  type SearchRequest,
} from '@leyyo/search';

/** What the suite runs on. */
export interface SearchSuiteTarget {
  /** Creates an attached, unopened engine; the name is unique per call. */
  readonly attach: (name: string) => SearchBase;
  /**
   * How long a written document may take to show in reads and searches, for engines that index in
   * the background; the suite retries its checks until then. 0 by default.
   */
  readonly settleMs?: number;
  /**
   * Tests the target cannot pass, by the key the suite gives them (`'5.2'`), with the
   * reason. They are skipped.
   */
  readonly gaps?: Readonly<Record<string, string>>;
}

const SPEC: SearchIndexSpec = {
  fields: {
    title: 'text',
    lang: 'keyword',
    year: 'number',
    isDraft: 'boolean',
    publishedAt: 'date',
    tags: { type: 'keyword', isArray: true },
    code: 'keyword',
  },
};

/** The documents of the suite, by id. */
const DOCUMENTS: readonly SearchDocument[] = [
  {
    id: 'a',
    code: 'SKU-100',
    title: 'Quiet harbor lighthouse',
    lang: 'en',
    year: 2020,
    isDraft: false,
    publishedAt: '2020-03-01T10:00:00.000Z',
    tags: ['sea', 'light'],
  },
  {
    id: 'b',
    code: 'SKU-200',
    title: 'Mountain cabin in winter',
    lang: 'tr',
    year: 2021,
    isDraft: true,
    publishedAt: '2021-06-15T08:30:00.000Z',
    tags: ['snow'],
  },
  {
    id: 'c',
    code: 'ART-101',
    title: 'Harbor market at dawn',
    lang: 'en',
    year: 2022,
    isDraft: true,
    publishedAt: '2022-01-20T12:00:00.000Z',
    tags: ['sea', 'food'],
  },
  {
    id: 'd',
    code: 'ART-201',
    title: 'Desert caravan under stars',
    lang: 'de',
    year: 2023,
    isDraft: false,
    publishedAt: '2023-09-05T18:45:00.000Z',
    tags: ['sand', 'light'],
  },
  {
    id: 'e',
    code: 'SKU-300X',
    title: 'Forest river canoe trip',
    lang: 'fr',
    year: 2019,
    isDraft: false,
    publishedAt: '2019-11-11T07:00:00.000Z',
    tags: ['river'],
  },
];

/** How long a test or a hook of the suite may take; remote engines make indexes slowly. */
const TIMEOUT_MS = 120_000;

/**
 * The behaviour every search driver must have: `searchSuite(2, { attach })`. The suite opens the
 * engine, works on indexes of its own, drops them and closes the engine at the end.
 */
export function searchSuite(_file: number, target: SearchSuiteTarget): void {
  const suffix = `${String(process.pid)}_${String(Date.now())}`;
  const index = `leyyo_suite_${suffix}`;
  const others = [
    `${index}_x`,
    `${index}_a`,
    `${index}_m`,
    `${index}_w`,
    `${index}_n`,
    `${index}_d`,
    `${index}_l`,
    `${index}_g`,
    `${index}_h`,
    `${index}_s`,
    `${index}_t`,
    `${index}_u`,
    `${index}_v`,
  ];
  let engine: SearchBase;

  /** `it` with the timeout of a remote engine, skipped for a gap of the target. */
  const test =
    (id: string) =>
    (title: string, run: () => Promise<void>): void => {
      (target.gaps?.[id] === undefined ? vitestTest : vitestTest.skip)(title, run, TIMEOUT_MS);
    };

  /** Runs a check until it passes or `settleMs` is over. */
  const settled = async <T>(check: () => Promise<T>): Promise<T> => {
    const until = Date.now() + (target.settleMs ?? 0);
    for (;;) {
      try {
        return await check();
      } catch (e) {
        if (Date.now() >= until) {
          throw e;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  };

  /** The ids a search finds, in order. */
  const idsOf = async (request: SearchRequest): Promise<string[]> =>
    (await engine.search(index, request)).items.map((d) => d.id);

  /** The ids a search with conditions finds, in the order of the ids. */
  const where = (...conditions: SearchCondition[]): Promise<string[]> =>
    idsOf({ where: conditions });

  beforeAll(async () => {
    engine = target.attach(`suite-${suffix.replace('_', '-')}`);
    await engine.connect();
    await engine.ensureIndex(index, SPEC);
  }, TIMEOUT_MS);

  afterAll(async () => {
    if (engine.isConnected) {
      for (const name of [index, ...others]) {
        await engine.dropIndex(name);
      }
      await engine.close();
    }
  }, TIMEOUT_MS);

  describe(`indexes`, () => {
    test('1.1')(`[search-t63] makes an index, and again does nothing`, async () => {
      assert.equal(await engine.hasIndex(index), true);
      await engine.ensureIndex(index, SPEC);
      assert.equal(await engine.hasIndex(index), true);
    });

    test('1.2')(`[search-t64] an unknown index does not exist`, async () => {
      assert.equal(await engine.hasIndex(`${index}_missing`), false);
    });

    test('1.3')(`[search-t65] drops an index, and a missing one quietly`, async () => {
      const [dropped = ''] = others;
      await engine.ensureIndex(dropped, { fields: { title: 'text' } });
      assert.equal(await engine.hasIndex(dropped), true);
      await engine.dropIndex(dropped);
      assert.equal(await engine.hasIndex(dropped), false);
      await engine.dropIndex(dropped);
    });

    test('1.4')(`[search-t66] adds a field to an existing index`, async () => {
      const altered = others[1] ?? '';
      await engine.ensureIndex(altered, { fields: { title: 'text' } });
      await engine.ensureIndex(altered, { fields: { title: 'text', views: 'number' } });
      await engine.upsert(altered, [
        { id: 'p', title: 'popular', views: 7 },
        { id: 'q', title: 'quiet', views: 2 },
      ]);
      await settled(async () => {
        const found = await engine.search(altered, {
          where: [{ name: 'views', op: 'gte', values: [5] }],
        });
        testMatch.same(
          found.items.map((d) => d.id),
          ['p'],
        );
      });
    });
  });

  describe(`documents`, () => {
    test('2.1')(`[search-t67] writes documents and counts them`, async () => {
      await engine.upsert(index, DOCUMENTS);
      await settled(async () => {
        assert.equal(await engine.count(index), 5);
      });
    });

    test('2.2')(
      `[search-t68] gets documents in the order of the ids, skipping unknown ones`,
      async () => {
        const found = await settled(async () => {
          const documents = await engine.get(index, ['c', 'missing', 'a']);
          assert.equal(documents.length, 2);
          return documents;
        });
        testMatch.same(found, [DOCUMENTS[2], DOCUMENTS[0]]);
      },
    );

    test('2.3')(`[search-t69] an upsert of a known id replaces all its fields`, async () => {
      await engine.upsert(index, [{ id: 'x', title: 'temporary page', lang: 'it', year: 2000 }]);
      await engine.upsert(index, [{ id: 'x', title: 'temporary page', lang: 'es' }]);
      await settled(async () => {
        testMatch.same(await engine.get(index, ['x']), [
          { id: 'x', title: 'temporary page', lang: 'es' },
        ]);
      });
    });

    test('2.4')(`[search-t70] deletes documents, skipping unknown ids`, async () => {
      await engine.delete(index, ['x', 'missing']);
      await settled(async () => {
        testMatch.same(await engine.get(index, ['x']), []);
        assert.equal(await engine.count(index), 5);
      });
    });

    test('2.5')(
      `[search-t71] keeps undeclared fields and leaves out fields without a value`,
      async () => {
        await engine.upsert(index, [
          { id: 'y', title: 'extra things', note: 'kept', rank: 3, lang: null, year: undefined },
        ]);
        await settled(async () => {
          testMatch.same(await engine.get(index, ['y']), [
            { id: 'y', title: 'extra things', note: 'kept', rank: 3 },
          ]);
        });
        await engine.delete(index, ['y']);
        await settled(async () => {
          assert.equal(await engine.count(index), 5);
        });
      },
    );
  });

  describe(`search`, () => {
    test('3.1')(`[search-t72] without a query finds every document, by id`, async () => {
      const result = await engine.search(index);
      testMatch.same(
        result.items.map((d) => d.id),
        ['a', 'b', 'c', 'd', 'e'],
      );
      assert.equal(result.total, 5);
      testMatch.same(result.items[3], DOCUMENTS[3]);
    });

    test('3.2')(`[search-t73] gives a page of the limit from the offset`, async () => {
      const result = await engine.search(index, { limit: 2, offset: 2 });
      testMatch.same(
        result.items.map((d) => d.id),
        ['c', 'd'],
      );
      assert.equal(result.total, 5);
      testMatch.same(await idsOf({ limit: 2, offset: 4 }), ['e']);
    });

    test('3.3')(`[search-t74] finds the documents with a word of the query`, async () => {
      const result = await engine.search(index, { query: 'harbor' });
      testMatch.same(result.items.map((d) => d.id).sort(), ['a', 'c']);
      assert.equal(result.total, 2);
    });

    test('3.4')(`[search-t75] finds only the documents with every word of the query`, async () => {
      testMatch.same(await idsOf({ query: 'harbor dawn' }), ['c']);
      testMatch.same(await idsOf({ query: 'mountain winter' }), ['b']);
    });

    test('3.5')(`[search-t76] takes the last word of the query as a prefix`, async () => {
      testMatch.same((await idsOf({ query: 'lighth' })).sort(), ['a']);
      testMatch.same((await idsOf({ query: 'desert carav' })).sort(), ['d']);
    });

    test('3.6')(`[search-t77] a query that matches nothing finds nothing`, async () => {
      const result = await engine.search(index, { query: 'zeppelin' });
      testMatch.same(result.items, []);
      assert.equal(result.total, 0);
    });

    test('3.7')(`[search-t78] sorts the matches of a query when asked`, async () => {
      testMatch.same(
        await idsOf({ query: 'harbor', orderBy: [{ name: 'year', direction: 'desc' }] }),
        ['c', 'a'],
      );
    });

    test('3.8')(`[search-t79] filters the matches of a query`, async () => {
      testMatch.same(
        await idsOf({ query: 'harbor', where: [{ name: 'isDraft', op: 'eq', values: [false] }] }),
        ['a'],
      );
    });
  });

  describe(`filters`, () => {
    test('4.1')(`[search-t80] on keywords`, async () => {
      testMatch.same(await where({ name: 'lang', op: 'eq', values: ['en'] }), ['a', 'c']);
      testMatch.same(await where({ name: 'lang', op: 'not-eq', values: ['en'] }), ['b', 'd', 'e']);
      testMatch.same(await where({ name: 'lang', op: 'in', values: ['tr', 'de'] }), ['b', 'd']);
      testMatch.same(await where({ name: 'lang', op: 'not-in', values: ['tr', 'de'] }), [
        'a',
        'c',
        'e',
      ]);
    });

    test('4.2')(`[search-t81] on numbers`, async () => {
      testMatch.same(await where({ name: 'year', op: 'eq', values: [2021] }), ['b']);
      testMatch.same(await where({ name: 'year', op: 'not-eq', values: [2021] }), [
        'a',
        'c',
        'd',
        'e',
      ]);
      testMatch.same(await where({ name: 'year', op: 'gt', values: [2021] }), ['c', 'd']);
      testMatch.same(await where({ name: 'year', op: 'gte', values: [2021] }), ['b', 'c', 'd']);
      testMatch.same(await where({ name: 'year', op: 'lt', values: [2021] }), ['a', 'e']);
      testMatch.same(await where({ name: 'year', op: 'lte', values: [2020] }), ['a', 'e']);
      testMatch.same(await where({ name: 'year', op: 'between', values: [2020, 2022] }), [
        'a',
        'b',
        'c',
      ]);
      testMatch.same(await where({ name: 'year', op: 'in', values: [2019, 2023] }), ['d', 'e']);
      testMatch.same(await where({ name: 'year', op: 'not-in', values: [2019, 2023] }), [
        'a',
        'b',
        'c',
      ]);
    });

    test('4.3')(`[search-t82] on booleans`, async () => {
      testMatch.same(await where({ name: 'isDraft', op: 'eq', values: [true] }), ['b', 'c']);
      testMatch.same(await where({ name: 'isDraft', op: 'not-eq', values: [true] }), [
        'a',
        'd',
        'e',
      ]);
    });

    test('4.4')(`[search-t83] on dates, with ISO 8601 times`, async () => {
      testMatch.same(
        await where({ name: 'publishedAt', op: 'gte', values: ['2021-06-15T08:30:00.000Z'] }),
        ['b', 'c', 'd'],
      );
      testMatch.same(
        await where({ name: 'publishedAt', op: 'lt', values: ['2020-03-01T10:00:00Z'] }),
        ['e'],
      );
      testMatch.same(
        await where({
          name: 'publishedAt',
          op: 'between',
          values: ['2020-01-01T00:00:00+03:00', '2021-12-31T23:59:59Z'],
        }),
        ['a', 'b'],
      );
      testMatch.same(
        await where({ name: 'publishedAt', op: 'eq', values: ['2022-01-20T15:00:00+03:00'] }),
        ['c'],
      );
    });

    test('4.5')(`[search-t84] on arrays`, async () => {
      testMatch.same(await where({ name: 'tags', op: 'includes', values: ['sea', 'light'] }), [
        'a',
      ]);
      testMatch.same(await where({ name: 'tags', op: 'intersects', values: ['light', 'snow'] }), [
        'a',
        'b',
        'd',
      ]);
      testMatch.same(await where({ name: 'tags', op: 'not-intersects', values: ['sea', 'sand'] }), [
        'b',
        'e',
      ]);
    });

    test('4.6')(`[search-t85] on ids, and joins conditions with AND`, async () => {
      testMatch.same(await where({ name: 'id', op: 'in', values: ['e', 'b'] }), ['b', 'e']);
      testMatch.same(await where({ name: 'id', op: 'not-eq', values: ['a'] }), [
        'b',
        'c',
        'd',
        'e',
      ]);
      testMatch.same(
        await where(
          { name: 'isDraft', op: 'eq', values: [false] },
          { name: 'year', op: 'gt', values: [2019] },
          { name: 'tags', op: 'intersects', values: ['light'] },
        ),
        ['a', 'd'],
      );
    });
  });

  describe(`sort`, () => {
    test('5.1')(`[search-t86] by a number, and by a date`, async () => {
      testMatch.same(await idsOf({ orderBy: [{ name: 'year', direction: 'desc' }] }), [
        'd',
        'c',
        'b',
        'a',
        'e',
      ]);
      testMatch.same(await idsOf({ orderBy: [{ name: 'publishedAt', direction: 'asc' }] }), [
        'e',
        'a',
        'b',
        'c',
        'd',
      ]);
    });

    test('5.2')(`[search-t87] by several keys`, async () => {
      testMatch.same(
        await idsOf({
          orderBy: [
            { name: 'lang', direction: 'asc' },
            { name: 'year', direction: 'desc' },
          ],
        }),
        ['d', 'c', 'a', 'e', 'b'],
      );
    });

    test('5.3')(`[search-t88] by id, and by id after equal keys`, async () => {
      testMatch.same(await idsOf({ orderBy: [{ name: 'id', direction: 'desc' }] }), [
        'e',
        'd',
        'c',
        'b',
        'a',
      ]);
      testMatch.same(await idsOf({ orderBy: [{ name: 'lang', direction: 'desc' }], limit: 4 }), [
        'b',
        'e',
        'a',
        'c',
      ]);
    });
  });

  describe(`errors`, () => {
    test('6.1')(
      `[search-t89] an index declared but not made in the engine is SearchQueryError`,
      async () => {
        const missing = others[2] ?? '';
        engine.define(missing, SPEC);
        await assert.rejects(engine.search(missing, { query: 'harbor' }), SearchQueryError);
        await assert.rejects(engine.count(missing), SearchQueryError);
      },
    );

    test('6.2')(`[search-t90] the error names the engine and the operation`, async () => {
      const missing = others[2] ?? '';
      engine.define(missing, SPEC);
      const error = await engine.search(missing).then(
        () => undefined,
        (e: unknown) => e,
      );
      assert.ok(error instanceof SearchQueryError);
      testMatch.like(error.params, {
        connection: engine.name,
        driver: engine.tech,
        op: 'search',
      });
    });
  });

  describe(`connection`, () => {
    test('7.1')(`[search-t91] gives the native client while open, and answers ping`, async () => {
      assert.equal(engine.isConnected, true);
      assert.notEqual(engine.native, undefined);
      await engine.ping();
    });

    test('7.2')(`[search-t92] a closed engine runs nothing and has no native client`, async () => {
      const other = target.attach(`suite-${suffix.replace('_', '-')}-closed`);
      await other.connect();
      await other.close();
      assert.equal(other.isConnected, false);
      other.define(index, SPEC);
      await assert.rejects(other.search(index), SearchUnavailableError);
      await assert.rejects(other.ping(), SearchUnavailableError);
      assert.throws(() => other.native, DeveloperError);
    });
  });

  describe(`writes`, () => {
    const writes = `${index}_w`;
    const docs = (count: number): SearchDocument[] =>
      Array.from({ length: count }, (_, i) => ({
        id: `w${String(i)}`,
        title: 'batch',
        lang: 'en',
      }));

    test('8.1')(
      `[search-t93] a large write goes in requests of batchSize, deletes too`,
      async () => {
        await engine.ensureIndex(writes, SPEC);
        await engine.upsert(writes, docs(7), { batchSize: 3 });
        await settled(async () => {
          assert.equal(await engine.count(writes), 7);
        });
        await engine.delete(
          writes,
          docs(5).map((d) => d.id),
          { batchSize: 2 },
        );
        await settled(async () => {
          assert.equal(await engine.count(writes), 2);
        });
        const wrong = await engine
          .upsert(writes, docs(1), { batchSize: 0 })
          .catch((e: unknown) => e);
        assert.equal((wrong as DeveloperError).code, 'leyyo.search.invalid-write');
      },
    );

    test('8.2')(
      `[search-t94] a write that does not wait shows after the engine's refresh`,
      async () => {
        await engine.ensureIndex(writes, SPEC);
        await engine.upsert(writes, [{ id: 'later', title: 'unhurried', lang: 'tr' }], {
          isWaiting: false,
        });
        await vi.waitFor(
          async () => {
            assert.equal((await engine.get(writes, ['later'])).length, 1);
          },
          {
            timeout: 20_000,
            interval: 250,
          },
        );
        await engine.delete(writes, ['later'], { isWaiting: false });
        await vi.waitFor(
          async () => {
            assert.equal((await engine.get(writes, ['later'])).length, 0);
          },
          {
            timeout: 20_000,
            interval: 250,
          },
        );
      },
    );
  });

  /** Whether the engine runs every operator; else the search must be refused as unsupported. */
  const refuses = async (ops: readonly string[], run: () => Promise<unknown>): Promise<boolean> => {
    if (ops.every((o) => (engine.filterOps as readonly string[]).includes(o))) {
      return false;
    }
    const error = await run().catch((e: unknown) => e);
    assert.equal((error as DeveloperError).code, 'leyyo.search.unsupported-filter');
    return true;
  };

  describe(`groups of conditions`, () => {
    test('9.1')(`[search-t95] or joins conditions; groups nest`, async () => {
      const either = (): Promise<string[]> =>
        idsOf({
          where: [
            {
              or: [
                { name: 'lang', op: 'eq', values: ['tr'] },
                { name: 'year', op: 'gte', values: [2023] },
              ],
            },
          ],
        });
      if (!engine.hasFilterGroups) {
        const error = await either().catch((e: unknown) => e);
        assert.equal((error as DeveloperError).code, 'leyyo.search.unsupported-filter');
        return;
      }
      await settled(async () => {
        testMatch.same(await either(), ['b', 'd']);
      });
      const nested = await idsOf({
        where: [
          { name: 'lang', op: 'in', values: ['en', 'de'] },
          {
            or: [
              {
                and: [
                  { name: 'isDraft', op: 'eq', values: [true] },
                  { name: 'year', op: 'gt', values: [2021] },
                ],
              },
              { name: 'tags', op: 'intersects', values: ['sand'] },
            ],
          },
        ],
      });
      testMatch.same(nested, ['c', 'd']);
      const withText = await idsOf({
        query: 'harbor',
        where: [
          {
            or: [
              { name: 'lang', op: 'eq', values: ['tr'] },
              { name: 'year', op: 'gte', values: [2022] },
            ],
          },
        ],
      });
      testMatch.same(withText, ['c']);
    });
  });

  describe(`missing values`, () => {
    const sparse = `${index}_n`;

    test('10.1')(
      `[search-t96] null finds documents without the field, not-null those with it`,
      async () => {
        await engine.ensureIndex(sparse, SPEC);
        await engine.upsert(sparse, [
          { id: 'n1', title: 'full', lang: 'en', year: 1 },
          { id: 'n2', title: 'half', lang: 'tr' },
          { id: 'n3', title: 'bare' },
        ]);
        const ids = async (where: SearchCondition[]): Promise<string[]> =>
          (await engine.search(sparse, { where })).items.map((d) => d.id);
        if (
          await refuses(['null', 'not-null'], () => ids([{ name: 'year', op: 'null', values: [] }]))
        ) {
          return;
        }
        await settled(async () => {
          testMatch.same(await ids([{ name: 'year', op: 'null', values: [] }]), ['n2', 'n3']);
        });
        testMatch.same(await ids([{ name: 'year', op: 'not-null', values: [] }]), ['n1']);
        testMatch.same(await ids([{ name: 'lang', op: 'null', values: [] }]), ['n3']);
      },
    );
  });

  describe(`text operators on keywords`, () => {
    test('11.1')(
      `[search-t97] starts, contains and matches compare the text, case-sensitive`,
      async () => {
        const code = (op: 'starts' | 'contains' | 'matches', value: string): Promise<string[]> =>
          where({ name: 'code', op, values: [value] });
        if (await refuses(['starts', 'contains', 'matches'], () => code('starts', 'SKU-'))) {
          return;
        }
        await settled(async () => {
          testMatch.same(await code('starts', 'SKU-'), ['a', 'b', 'e']);
        });
        testMatch.same(await code('starts', 'sku-'), []);
        testMatch.same(await code('contains', '20'), ['b', 'd']);
        testMatch.same(await code('matches', 'ART-?01'), ['c', 'd']);
        testMatch.same(await code('matches', '*X'), ['e']);
      },
    );
  });

  describe(`facets`, () => {
    test('12.1')(
      `[search-t98] counts the values of keyword and boolean fields over every match`,
      async () => {
        const facets = engine.hasArrayFacets ? ['lang', 'tags', 'isDraft'] : ['lang', 'isDraft'];
        if (!engine.hasFacets) {
          const error = await engine.search(index, { facets }).catch((e: unknown) => e);
          assert.equal((error as DeveloperError).code, 'leyyo.search.unsupported-filter');
          return;
        }
        await settled(async () => {
          const all = await engine.search(index, { facets, limit: 1 });
          testMatch.same(all.facets, {
            lang: { en: 2, tr: 1, de: 1, fr: 1 },
            ...(engine.hasArrayFacets
              ? { tags: { sea: 2, light: 2, snow: 1, food: 1, sand: 1, river: 1 } }
              : {}),
            isDraft: { true: 2, false: 3 },
          });
        });
        if (!engine.hasArrayFacets) {
          const error = await engine.search(index, { facets: ['tags'] }).catch((e: unknown) => e);
          assert.equal((error as DeveloperError).code, 'leyyo.search.unsupported-filter');
          return;
        }
        const english = await engine.search(index, {
          facets: ['tags'],
          where: [{ name: 'lang', op: 'eq', values: ['en'] }],
        });
        testMatch.same(english.facets, { tags: { sea: 2, light: 1, food: 1 } });
        const plain = await engine.search(index, { limit: 1 });
        assert.equal(plain.facets, undefined);
      },
    );
  });

  describe(`highlights`, () => {
    test('13.1')(
      `[search-t99] marks the words of the query in the text fields of the page, the last as a prefix`,
      async () => {
        await settled(async () => {
          const found = await engine.search(index, { query: 'harbor', highlight: {} });
          testMatch.same(found.highlights, {
            a: { title: 'Quiet <em>harbor</em> lighthouse' },
            c: { title: '<em>Harbor</em> market at dawn' },
          });
        });
        const prefix = await engine.search(index, {
          query: 'quiet light',
          highlight: { pre: '[', post: ']', snippetWords: 2 },
        });
        testMatch.same(prefix.highlights, { a: { title: '[Quiet] harbor …' } });
        const plain = await engine.search(index, { query: 'harbor' });
        assert.equal(plain.highlights, undefined);
      },
    );
  });

  describe(`nested fields`, () => {
    test('14.1')(
      `[search-t100] fields of nested objects are declared, searched, filtered, sorted, counted and given back with dots`,
      async () => {
        const deep = `${index}_d`;
        await engine.ensureIndex(deep, {
          fields: {
            name: 'text',
            'address.city': 'keyword',
            'address.geo.zip': 'number',
            'address.note': 'text',
          },
        });
        const first: SearchDocument = {
          id: 'p1',
          name: 'Blue door',
          address: { city: 'Izmir', geo: { zip: 35000 }, note: 'near the harbor' },
          extra: { color: 'blue' },
        };
        await engine.upsert(deep, [
          first,
          { id: 'p2', name: 'Red door', address: { city: 'Ankara', geo: { zip: 6000 } } },
          { id: 'p3', name: 'Green door', address: { city: 'Izmir', geo: { zip: 35100 } } },
        ]);
        await settled(async () => {
          const found = await engine.search(deep, {
            where: [{ name: 'address.city', op: 'eq', values: ['Izmir'] }],
            orderBy: [{ name: 'address.geo.zip', direction: 'desc' }],
          });
          testMatch.same(
            found.items.map((d) => d.id),
            ['p3', 'p1'],
          );
        });
        testMatch.same(await engine.get(deep, ['p1']), [first]);
        await settled(async () => {
          const text = await engine.search(deep, { query: 'harbor', highlight: {} });
          testMatch.same(
            text.items.map((d) => d.id),
            ['p1'],
          );
          testMatch.same(text.highlights, { p1: { 'address.note': 'near the <em>harbor</em>' } });
        });
        if (engine.hasFacets) {
          const counted = await engine.search(deep, { facets: ['address.city'] });
          testMatch.same(counted.facets, { 'address.city': { Izmir: 2, Ankara: 1 } });
        }
        const wrong = await engine
          .ensureIndex(`${deep}x`, { fields: { address: 'keyword', 'address.city': 'keyword' } })
          .catch((e: unknown) => e);
        assert.equal((wrong as DeveloperError).code, 'leyyo.search.invalid-spec');
      },
    );
  });

  describe(`languages`, () => {
    test('15.1')(
      `[search-t101] a text field in English finds the stems of its words; a language the engine lacks is refused`,
      async () => {
        const spoken = `${index}_l`;
        if (!engine.languages.includes('en')) {
          const refused = await engine
            .ensureIndex(spoken, { fields: { body: 'text' }, language: 'en' })
            .catch((e: unknown) => e);
          assert.equal((refused as DeveloperError).code, 'leyyo.search.unsupported-setting');
          return;
        }
        await engine.ensureIndex(spoken, { fields: { body: 'text' }, language: 'en' });
        await engine.upsert(spoken, [
          { id: 'l1', body: 'The harbors were quiet at night' },
          { id: 'l2', body: 'A mountain cabin in winter' },
        ]);
        await settled(async () => {
          const found = await engine.search(spoken, { query: 'harbor quiet' });
          testMatch.same(
            found.items.map((d) => d.id),
            ['l1'],
          );
        });
      },
    );
  });

  describe(`weights`, () => {
    test('16.1')(`[search-t102] a match in a heavier text field ranks first`, async () => {
      const fields = (title: number, body: number): SearchIndexSpec => ({
        fields: {
          title: { type: 'text', weight: title },
          body: { type: 'text', weight: body },
        },
      });
      if (!engine.hasFieldWeights) {
        const refused = await engine
          .ensureIndex(`${index}_g`, fields(5, 1))
          .catch((e: unknown) => e);
        assert.equal((refused as DeveloperError).code, 'leyyo.search.unsupported-setting');
        return;
      }
      const documents: SearchDocument[] = [
        { id: 'g1', title: 'Harbor view', body: 'a quiet place by the water' },
        { id: 'g2', title: 'Quiet place', body: 'a view of the harbor' },
      ];
      for (const [name, spec, ids] of [
        [`${index}_g`, fields(10, 1), ['g1', 'g2']],
        [`${index}_h`, fields(1, 10), ['g2', 'g1']],
      ] as const) {
        await engine.ensureIndex(name, spec);
        await engine.upsert(name, documents);
        await settled(async () => {
          const found = await engine.search(name, { query: 'harbor' });
          testMatch.same(
            found.items.map((d) => d.id),
            ids,
          );
        });
      }
    });
  });

  describe(`synonyms`, () => {
    test('17.1')(`[search-t103] a word of a group of synonyms finds the others`, async () => {
      const same = `${index}_s`;
      const spec: SearchIndexSpec = {
        fields: { name: 'text' },
        synonyms: [['sofa', 'couch']],
      };
      if (!engine.hasSynonyms) {
        const refused = await engine.ensureIndex(same, spec).catch((e: unknown) => e);
        assert.equal((refused as DeveloperError).code, 'leyyo.search.unsupported-setting');
        return;
      }
      await engine.ensureIndex(same, spec);
      await engine.upsert(same, [
        { id: 's1', name: 'Red sofa' },
        { id: 's2', name: 'Blue couch' },
        { id: 's3', name: 'Green chair' },
      ]);
      for (const query of ['couch', 'sofa']) {
        await settled(async () => {
          const found = await engine.search(same, { query });
          testMatch.same(found.items.map((d) => d.id).sort(), ['s1', 's2']);
        });
      }
    });
  });

  describe(`typos`, () => {
    test('18.1')(
      `[search-t104] with typos on a word a letter away matches; with typos off it does not`,
      async () => {
        const spec = (typos: boolean): SearchIndexSpec => ({ fields: { name: 'text' }, typos });
        if (!engine.hasTypoSettings) {
          const refused = await engine
            .ensureIndex(`${index}_t`, spec(true))
            .catch((e: unknown) => e);
          assert.equal((refused as DeveloperError).code, 'leyyo.search.unsupported-setting');
          return;
        }
        for (const [name, typos, ids] of [
          [`${index}_t`, true, ['t1']],
          [`${index}_u`, false, []],
        ] as const) {
          await engine.ensureIndex(name, spec(typos));
          await engine.upsert(name, [
            { id: 't1', name: 'Lighthouse keeper' },
            { id: 't2', name: 'Mountain guide' },
          ]);
          await settled(async () => {
            const found = await engine.search(name, { query: 'lighthoose keeper' });
            testMatch.same(
              found.items.map((d) => d.id),
              ids,
            );
          });
        }
      },
    );
  });

  describe(`special characters in values`, () => {
    const hostileIndex = `${index}_v`;
    /** A value with every character a query syntax or a pattern may treat as special. */
    const hostile = `a'b"c\\d.e(f-g*h?i`;
    const hostileSpec: SearchIndexSpec = {
      fields: { tenant: 'keyword', code: 'keyword', tags: { type: 'keyword', isArray: true } },
    };
    let isReady = false;

    /** The ids of tenant t1 a condition finds; t2 holds the same values and must never show. */
    const ofT1 = async (condition: SearchCondition): Promise<string[]> => {
      if (!isReady) {
        await engine.ensureIndex(hostileIndex, hostileSpec);
        await engine.upsert(hostileIndex, [
          { id: 'v1', tenant: 't1', code: hostile, tags: [`x'y`, 'p\\q'] },
          { id: 'v2', tenant: 't1', code: 'a-b.c', tags: ['a.b'] },
          { id: 'v3', tenant: 't2', code: hostile, tags: [`x'y`, 'p\\q'] },
          { id: 'v4', tenant: 't2', code: 'a-b.c', tags: ['a.b'] },
        ]);
        isReady = true;
        await settled(async () => {
          assert.equal(await engine.count(hostileIndex), 4);
          const all = await engine.search(hostileIndex, { limit: 10 });
          testMatch.same(
            all.items.map((d) => d.id),
            ['v1', 'v2', 'v3', 'v4'],
          );
        });
      }
      const found = await engine.search(hostileIndex, {
        where: [{ name: 'tenant', op: 'eq', values: ['t1'] }, condition],
        orderBy: [{ name: 'id', direction: 'asc' }],
      });
      return found.items.map((d) => d.id);
    };
    const has = (...ops: string[]): boolean =>
      ops.every((o) => (engine.filterOps as readonly string[]).includes(o));

    test('19.1')(`[search-t105] equality and lists take the values as they are`, async () => {
      if (!has('eq', 'not-eq', 'in', 'not-in')) {
        return;
      }
      testMatch.same(await ofT1({ name: 'code', op: 'eq', values: [hostile] }), ['v1']);
      testMatch.same(await ofT1({ name: 'code', op: 'not-eq', values: [hostile] }), ['v2']);
      testMatch.same(await ofT1({ name: 'code', op: 'in', values: [hostile, 'a-b.c'] }), [
        'v1',
        'v2',
      ]);
      testMatch.same(await ofT1({ name: 'code', op: 'not-in', values: [hostile] }), ['v2']);
      testMatch.same(await ofT1({ name: 'code', op: 'eq', values: [`${hostile}' | '`] }), []);
      testMatch.same(await ofT1({ name: 'code', op: 'eq', values: ['a-b?c'] }), []);
      if (has('includes', 'intersects', 'not-intersects')) {
        testMatch.same(await ofT1({ name: 'tags', op: 'includes', values: [`x'y`, 'p\\q'] }), [
          'v1',
        ]);
        testMatch.same(await ofT1({ name: 'tags', op: 'intersects', values: ['p\\q', 'a.b'] }), [
          'v1',
          'v2',
        ]);
        testMatch.same(await ofT1({ name: 'tags', op: 'not-intersects', values: [`x'y`] }), ['v2']);
      }
    });

    test('19.8')(
      `[search-t448] keywords and ids that differ only in case or accents are different values`,
      async () => {
        const twins = {
          fields: { code: 'keyword', tags: { type: 'keyword', isArray: true } },
        } as const;
        const name = `${index}_twins`;
        await engine.ensureIndex(name, twins);
        await engine.upsert(name, [
          { id: 'a', code: 'ABC', tags: ['T1'] },
          { id: 'A', code: 'abc', tags: ['t1'] },
          { id: 'b', code: 'cay', tags: ['T1', 't1'] },
          { id: 'c', code: 'çay', tags: [] },
        ]);
        await settled(async () => {
          assert.equal((await engine.search(name, { limit: 10 })).total, 4);
        });
        const ofTwins = async (
          field: string,
          op: SearchFilterOp,
          values: string[],
        ): Promise<string[]> =>
          (await engine.search(name, { where: [{ name: field, op, values }] })).items
            .map((d) => d.id)
            .sort();
        testMatch.same(await ofTwins('code', 'eq', ['abc']), ['A']);
        testMatch.same(await ofTwins('code', 'not-eq', ['abc']), ['a', 'b', 'c']);
        testMatch.same(await ofTwins('code', 'in', ['ABC', 'çay']), ['a', 'c']);
        testMatch.same(await ofTwins('id', 'eq', ['a']), ['a']);
        if (has('intersects', 'includes')) {
          testMatch.same(await ofTwins('tags', 'intersects', ['t1']), ['A', 'b']);
          testMatch.same(await ofTwins('tags', 'includes', ['T1', 't1']), ['b']);
        }
        await engine.dropIndex(name);
      },
    );

    test('19.2')(`[search-t106] starts and contains take every character literally`, async () => {
      if (
        await refuses(['starts', 'contains'], () =>
          ofT1({ name: 'code', op: 'starts', values: ['a'] }),
        )
      ) {
        return;
      }
      // Two characters each: some engines search no shorter infix.
      for (const pair of [`'b`, `b"`, 'd.', 'e(', 'f-', 'g*', '*h', 'h?', '?i']) {
        testMatch.same(await ofT1({ name: 'code', op: 'contains', values: [pair] }), ['v1'], pair);
      }
      testMatch.same(await ofT1({ name: 'code', op: 'contains', values: ['a-'] }), ['v2']);
      testMatch.same(await ofT1({ name: 'code', op: 'contains', values: ['.c'] }), ['v2']);
      testMatch.same(await ofT1({ name: 'code', op: 'starts', values: [`a'b"c`] }), ['v1']);
      testMatch.same(await ofT1({ name: 'code', op: 'starts', values: ['a.'] }), []);
      testMatch.same(await ofT1({ name: 'code', op: 'starts', values: ['a*'] }), []);
      testMatch.same(await ofT1({ name: 'code', op: 'contains', values: ['g*h?i'] }), ['v1']);
      testMatch.same(await ofT1({ name: 'code', op: 'contains', values: ['b*c'] }), []);
      testMatch.same(await ofT1({ name: 'code', op: 'contains', values: ['.*'] }), []);
      testMatch.same(await ofT1({ name: 'code', op: 'contains', values: ['b?c'] }), []);
    });

    test('19.3')(`[search-t107] a matches pattern treats only * and ? as wildcards`, async () => {
      if (await refuses(['matches'], () => ofT1({ name: 'code', op: 'matches', values: ['a*'] }))) {
        return;
      }
      testMatch.same(await ofT1({ name: 'code', op: 'matches', values: [`a'b"c?d.e(f-g*`] }), [
        'v1',
      ]);
      testMatch.same(await ofT1({ name: 'code', op: 'matches', values: ['a?b?c'] }), ['v2']);
      testMatch.same(await ofT1({ name: 'code', op: 'matches', values: ['a.b*'] }), []);
      testMatch.same(await ofT1({ name: 'code', op: 'matches', values: ['*(f-g*'] }), ['v1']);
      testMatch.same(await ofT1({ name: 'code', op: 'matches', values: ['*(f|g*'] }), []);
    });

    test('19.4')(`[search-t108] a value never breaks out of its condition`, async () => {
      const attacks = [
        `x\\' | @tenant:{t2} | w'x`,
        `x' | @tenant:{t2} | w'x`,
        `x\\\\' | -@tenant:{t1} | w'*`,
        `x" OR tenant:t2 OR code:"x`,
        `x\\" OR tenant:t2 OR code:\\"x`,
        `x') OR (tenant = 't2') OR ('x`,
        `x} | @tenant:{t2`,
        `*\\`,
      ];
      for (const attack of attacks) {
        for (const op of ['eq', 'starts', 'contains', 'matches'] as const) {
          if (!has(op)) {
            continue;
          }
          const found = await ofT1({ name: 'code', op, values: [attack] });
          assert.equal(
            found.every((id) => id === 'v1' || id === 'v2'),
            true,
            `${op} ${attack}`,
          );
          if (op !== 'matches') {
            testMatch.same(found, [], `${op} ${attack}`);
          }
        }
      }
    });

    test('19.5')(
      `[search-t109] a regular expression or a pattern over the limit is refused before the engine`,
      async () => {
        if (!has('matches')) {
          return;
        }
        await assert.rejects(
          ofT1({ name: 'code', op: 'matches', values: ['/a.*/'] }),
          SearchRegexRefusedError,
        );
        await assert.rejects(
          ofT1({ name: 'code', op: 'matches', values: ['a'.repeat(101)] }),
          SearchPatternLengthError,
        );
      },
    );

    test('19.6')(`[search-t110] a matches pattern takes a backslash literally`, async () => {
      if (!has('matches')) {
        return;
      }
      testMatch.same(await ofT1({ name: 'code', op: 'matches', values: [`a'b"c\\d*`] }), ['v1']);
      testMatch.same(await ofT1({ name: 'code', op: 'matches', values: ['*\\d.e(*'] }), ['v1']);
    });

    test('19.7')(`[search-t111] starts and contains take a backslash literally`, async () => {
      if (!has('starts', 'contains')) {
        return;
      }
      testMatch.same(await ofT1({ name: 'code', op: 'starts', values: [`a'b"c\\d.`] }), ['v1']);
      testMatch.same(await ofT1({ name: 'code', op: 'starts', values: [`a'b"c\\`] }), ['v1']);
      testMatch.same(await ofT1({ name: 'code', op: 'contains', values: ['c\\'] }), ['v1']);
      testMatch.same(await ofT1({ name: 'code', op: 'contains', values: ['\\d'] }), ['v1']);
      testMatch.same(await ofT1({ name: 'code', op: 'contains', values: ['\\'] }), ['v1']);
    });
  });

  describe(`records`, () => {
    // The lease of a reindex of Velo's catalog, under a key of this run only.
    const key = (name: string): string => `suite:${suffix}:${name}`;
    /** A test of an engine with records; skipped on one without (`hasRecords`). */
    const withRecords =
      (id: string) =>
      (title: string, body: () => Promise<void>): void => {
        (target.gaps?.[id] === undefined ? vitestTest : vitestTest.skip)(
          title,
          async (context) => {
            if (!engine.hasRecords) {
              context.skip('the engine keeps no records');
            }
            await body();
          },
          TIMEOUT_MS,
        );
      };

    withRecords('20.1')(
      `[search-t112] a missing record is written once; a second taker is refused`,
      async () => {
        const lease = key('lease-1');
        assert.equal(await engine.getRecord(lease), undefined);
        assert.equal(await engine.setRecordIf(lease, undefined, 'pod-a'), true);
        assert.equal(await engine.setRecordIf(lease, undefined, 'pod-b'), false);
        assert.equal(await engine.getRecord(lease), 'pod-a');
        assert.equal(await engine.setRecordIf(lease, 'pod-a', undefined), true);
      },
    );

    withRecords('20.2')(
      `[search-t113] a record is written from the value read; a stale value is refused`,
      async () => {
        const lease = key('lease-2');
        await engine.setRecordIf(lease, undefined, 'pod-a|100');
        assert.equal(await engine.setRecordIf(lease, 'pod-a|100', 'pod-b|200'), true);
        assert.equal(await engine.setRecordIf(lease, 'pod-a|100', 'pod-c|300'), false);
        assert.equal(await engine.getRecord(lease), 'pod-b|200');
        assert.equal(await engine.setRecordIf(lease, 'pod-b|200', undefined), true);
      },
    );

    withRecords('20.3')(
      `[search-t114] a record is removed only while it holds the value`,
      async () => {
        const lease = key('lease-3');
        await engine.setRecordIf(lease, undefined, 'pod-a');
        assert.equal(await engine.setRecordIf(lease, 'pod-b', undefined), false);
        assert.equal(await engine.getRecord(lease), 'pod-a');
        assert.equal(await engine.setRecordIf(lease, 'pod-a', undefined), true);
        assert.equal(await engine.getRecord(lease), undefined);
        assert.equal(await engine.setRecordIf(lease, 'pod-a', undefined), false);
        assert.equal(await engine.setRecordIf(lease, undefined, 'pod-c'), true);
        assert.equal(await engine.getRecord(lease), 'pod-c');
        await engine.setRecordIf(lease, 'pod-c', undefined);
      },
    );

    withRecords('20.4')(`[search-t115] of many takers at once, one wins`, async () => {
      const lease = key('lease-4');
      const won = await Promise.all(
        ['pod-a', 'pod-b', 'pod-c', 'pod-d'].map((pod) =>
          engine.setRecordIf(lease, undefined, pod),
        ),
      );
      assert.equal(won.filter((w) => w).length, 1);
      const holder = await engine.getRecord(lease);
      assert.ok(holder !== undefined);
      await engine.setRecordIf(lease, holder, undefined);
    });

    test('20.5')(
      `[search-t116] a key that is no plain text, or an engine without records, is a developer error`,
      async () => {
        await assert.rejects(
          engine.getRecord('lease 1'),
          (e: unknown) =>
            e instanceof DeveloperError &&
            e.code ===
              (engine.hasRecords
                ? 'leyyo.search.invalid-record-key'
                : 'leyyo.search.no-compare-and-set'),
        );
      },
    );
  });
}
