import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeveloperError } from '@leyyo/core';
import {
  SearchPatternLengthError,
  SearchQueryError,
  SearchRegexRefusedError,
  SearchUnavailableError,
  type SearchCondition,
  type SearchDocument,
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
   * Tests the target cannot pass, by their id within the file (`'5.2'` for `[2.5.2]`), with the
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
export function searchSuite(file: number, target: SearchSuiteTarget): void {
  const n = String(file);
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
      (target.gaps?.[id] === undefined ? it : it.skip)(title, run, TIMEOUT_MS);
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

  describe(`[${n}.1] indexes`, () => {
    test('1.1')(`[${n}.1.1] makes an index, and again does nothing`, async () => {
      expect(await engine.hasIndex(index)).toBe(true);
      await engine.ensureIndex(index, SPEC);
      expect(await engine.hasIndex(index)).toBe(true);
    });

    test('1.2')(`[${n}.1.2] an unknown index does not exist`, async () => {
      expect(await engine.hasIndex(`${index}_missing`)).toBe(false);
    });

    test('1.3')(`[${n}.1.3] drops an index, and a missing one quietly`, async () => {
      const [dropped = ''] = others;
      await engine.ensureIndex(dropped, { fields: { title: 'text' } });
      expect(await engine.hasIndex(dropped)).toBe(true);
      await engine.dropIndex(dropped);
      expect(await engine.hasIndex(dropped)).toBe(false);
      await engine.dropIndex(dropped);
    });

    test('1.4')(`[${n}.1.4] adds a field to an existing index`, async () => {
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
        expect(found.items.map((d) => d.id)).toEqual(['p']);
      });
    });
  });

  describe(`[${n}.2] documents`, () => {
    test('2.1')(`[${n}.2.1] writes documents and counts them`, async () => {
      await engine.upsert(index, DOCUMENTS);
      await settled(async () => {
        expect(await engine.count(index)).toBe(5);
      });
    });

    test('2.2')(
      `[${n}.2.2] gets documents in the order of the ids, skipping unknown ones`,
      async () => {
        const found = await settled(async () => {
          const documents = await engine.get(index, ['c', 'missing', 'a']);
          expect(documents).toHaveLength(2);
          return documents;
        });
        expect(found).toEqual([DOCUMENTS[2], DOCUMENTS[0]]);
      },
    );

    test('2.3')(`[${n}.2.3] an upsert of a known id replaces all its fields`, async () => {
      await engine.upsert(index, [{ id: 'x', title: 'temporary page', lang: 'it', year: 2000 }]);
      await engine.upsert(index, [{ id: 'x', title: 'temporary page', lang: 'es' }]);
      await settled(async () => {
        expect(await engine.get(index, ['x'])).toEqual([
          { id: 'x', title: 'temporary page', lang: 'es' },
        ]);
      });
    });

    test('2.4')(`[${n}.2.4] deletes documents, skipping unknown ids`, async () => {
      await engine.delete(index, ['x', 'missing']);
      await settled(async () => {
        expect(await engine.get(index, ['x'])).toEqual([]);
        expect(await engine.count(index)).toBe(5);
      });
    });

    test('2.5')(
      `[${n}.2.5] keeps undeclared fields and leaves out fields without a value`,
      async () => {
        await engine.upsert(index, [
          { id: 'y', title: 'extra things', note: 'kept', rank: 3, lang: null, year: undefined },
        ]);
        await settled(async () => {
          expect(await engine.get(index, ['y'])).toEqual([
            { id: 'y', title: 'extra things', note: 'kept', rank: 3 },
          ]);
        });
        await engine.delete(index, ['y']);
        await settled(async () => {
          expect(await engine.count(index)).toBe(5);
        });
      },
    );
  });

  describe(`[${n}.3] search`, () => {
    test('3.1')(`[${n}.3.1] without a query finds every document, by id`, async () => {
      const result = await engine.search(index);
      expect(result.items.map((d) => d.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
      expect(result.total).toBe(5);
      expect(result.items[3]).toEqual(DOCUMENTS[3]);
    });

    test('3.2')(`[${n}.3.2] gives a page of the limit from the offset`, async () => {
      const result = await engine.search(index, { limit: 2, offset: 2 });
      expect(result.items.map((d) => d.id)).toEqual(['c', 'd']);
      expect(result.total).toBe(5);
      expect(await idsOf({ limit: 2, offset: 4 })).toEqual(['e']);
    });

    test('3.3')(`[${n}.3.3] finds the documents with a word of the query`, async () => {
      const result = await engine.search(index, { query: 'harbor' });
      expect(result.items.map((d) => d.id).sort()).toEqual(['a', 'c']);
      expect(result.total).toBe(2);
    });

    test('3.4')(`[${n}.3.4] finds only the documents with every word of the query`, async () => {
      expect(await idsOf({ query: 'harbor dawn' })).toEqual(['c']);
      expect(await idsOf({ query: 'mountain winter' })).toEqual(['b']);
    });

    test('3.5')(`[${n}.3.5] takes the last word of the query as a prefix`, async () => {
      expect((await idsOf({ query: 'lighth' })).sort()).toEqual(['a']);
      expect((await idsOf({ query: 'desert carav' })).sort()).toEqual(['d']);
    });

    test('3.6')(`[${n}.3.6] a query that matches nothing finds nothing`, async () => {
      const result = await engine.search(index, { query: 'zeppelin' });
      expect(result.items).toEqual([]);
      expect(result.total).toBe(0);
    });

    test('3.7')(`[${n}.3.7] sorts the matches of a query when asked`, async () => {
      expect(
        await idsOf({ query: 'harbor', orderBy: [{ name: 'year', direction: 'desc' }] }),
      ).toEqual(['c', 'a']);
    });

    test('3.8')(`[${n}.3.8] filters the matches of a query`, async () => {
      expect(
        await idsOf({ query: 'harbor', where: [{ name: 'isDraft', op: 'eq', values: [false] }] }),
      ).toEqual(['a']);
    });
  });

  describe(`[${n}.4] filters`, () => {
    test('4.1')(`[${n}.4.1] on keywords`, async () => {
      expect(await where({ name: 'lang', op: 'eq', values: ['en'] })).toEqual(['a', 'c']);
      expect(await where({ name: 'lang', op: 'not-eq', values: ['en'] })).toEqual(['b', 'd', 'e']);
      expect(await where({ name: 'lang', op: 'in', values: ['tr', 'de'] })).toEqual(['b', 'd']);
      expect(await where({ name: 'lang', op: 'not-in', values: ['tr', 'de'] })).toEqual([
        'a',
        'c',
        'e',
      ]);
    });

    test('4.2')(`[${n}.4.2] on numbers`, async () => {
      expect(await where({ name: 'year', op: 'eq', values: [2021] })).toEqual(['b']);
      expect(await where({ name: 'year', op: 'not-eq', values: [2021] })).toEqual([
        'a',
        'c',
        'd',
        'e',
      ]);
      expect(await where({ name: 'year', op: 'gt', values: [2021] })).toEqual(['c', 'd']);
      expect(await where({ name: 'year', op: 'gte', values: [2021] })).toEqual(['b', 'c', 'd']);
      expect(await where({ name: 'year', op: 'lt', values: [2021] })).toEqual(['a', 'e']);
      expect(await where({ name: 'year', op: 'lte', values: [2020] })).toEqual(['a', 'e']);
      expect(await where({ name: 'year', op: 'between', values: [2020, 2022] })).toEqual([
        'a',
        'b',
        'c',
      ]);
      expect(await where({ name: 'year', op: 'in', values: [2019, 2023] })).toEqual(['d', 'e']);
      expect(await where({ name: 'year', op: 'not-in', values: [2019, 2023] })).toEqual([
        'a',
        'b',
        'c',
      ]);
    });

    test('4.3')(`[${n}.4.3] on booleans`, async () => {
      expect(await where({ name: 'isDraft', op: 'eq', values: [true] })).toEqual(['b', 'c']);
      expect(await where({ name: 'isDraft', op: 'not-eq', values: [true] })).toEqual([
        'a',
        'd',
        'e',
      ]);
    });

    test('4.4')(`[${n}.4.4] on dates, with ISO 8601 times`, async () => {
      expect(
        await where({ name: 'publishedAt', op: 'gte', values: ['2021-06-15T08:30:00.000Z'] }),
      ).toEqual(['b', 'c', 'd']);
      expect(
        await where({ name: 'publishedAt', op: 'lt', values: ['2020-03-01T10:00:00Z'] }),
      ).toEqual(['e']);
      expect(
        await where({
          name: 'publishedAt',
          op: 'between',
          values: ['2020-01-01T00:00:00+03:00', '2021-12-31T23:59:59Z'],
        }),
      ).toEqual(['a', 'b']);
      expect(
        await where({ name: 'publishedAt', op: 'eq', values: ['2022-01-20T15:00:00+03:00'] }),
      ).toEqual(['c']);
    });

    test('4.5')(`[${n}.4.5] on arrays`, async () => {
      expect(await where({ name: 'tags', op: 'includes', values: ['sea', 'light'] })).toEqual([
        'a',
      ]);
      expect(await where({ name: 'tags', op: 'intersects', values: ['light', 'snow'] })).toEqual([
        'a',
        'b',
        'd',
      ]);
      expect(await where({ name: 'tags', op: 'not-intersects', values: ['sea', 'sand'] })).toEqual([
        'b',
        'e',
      ]);
    });

    test('4.6')(`[${n}.4.6] on ids, and joins conditions with AND`, async () => {
      expect(await where({ name: 'id', op: 'in', values: ['e', 'b'] })).toEqual(['b', 'e']);
      expect(await where({ name: 'id', op: 'not-eq', values: ['a'] })).toEqual([
        'b',
        'c',
        'd',
        'e',
      ]);
      expect(
        await where(
          { name: 'isDraft', op: 'eq', values: [false] },
          { name: 'year', op: 'gt', values: [2019] },
          { name: 'tags', op: 'intersects', values: ['light'] },
        ),
      ).toEqual(['a', 'd']);
    });
  });

  describe(`[${n}.5] sort`, () => {
    test('5.1')(`[${n}.5.1] by a number, and by a date`, async () => {
      expect(await idsOf({ orderBy: [{ name: 'year', direction: 'desc' }] })).toEqual([
        'd',
        'c',
        'b',
        'a',
        'e',
      ]);
      expect(await idsOf({ orderBy: [{ name: 'publishedAt', direction: 'asc' }] })).toEqual([
        'e',
        'a',
        'b',
        'c',
        'd',
      ]);
    });

    test('5.2')(`[${n}.5.2] by several keys`, async () => {
      expect(
        await idsOf({
          orderBy: [
            { name: 'lang', direction: 'asc' },
            { name: 'year', direction: 'desc' },
          ],
        }),
      ).toEqual(['d', 'c', 'a', 'e', 'b']);
    });

    test('5.3')(`[${n}.5.3] by id, and by id after equal keys`, async () => {
      expect(await idsOf({ orderBy: [{ name: 'id', direction: 'desc' }] })).toEqual([
        'e',
        'd',
        'c',
        'b',
        'a',
      ]);
      expect(await idsOf({ orderBy: [{ name: 'lang', direction: 'desc' }], limit: 4 })).toEqual([
        'b',
        'e',
        'a',
        'c',
      ]);
    });
  });

  describe(`[${n}.6] errors`, () => {
    test('6.1')(
      `[${n}.6.1] an index declared but not made in the engine is SearchQueryError`,
      async () => {
        const missing = others[2] ?? '';
        engine.define(missing, SPEC);
        await expect(engine.search(missing, { query: 'harbor' })).rejects.toThrow(SearchQueryError);
        await expect(engine.count(missing)).rejects.toThrow(SearchQueryError);
      },
    );

    test('6.2')(`[${n}.6.2] the error names the engine and the operation`, async () => {
      const missing = others[2] ?? '';
      engine.define(missing, SPEC);
      const error = await engine.search(missing).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(SearchQueryError);
      expect((error as SearchQueryError).params).toMatchObject({
        engine: engine.name,
        op: 'search',
      });
    });
  });

  describe(`[${n}.7] connection`, () => {
    test('7.1')(`[${n}.7.1] gives the native client while open, and answers ping`, async () => {
      expect(engine.isConnected).toBe(true);
      expect(engine.native).toBeDefined();
      await engine.ping();
    });

    test('7.2')(`[${n}.7.2] a closed engine runs nothing and has no native client`, async () => {
      const other = target.attach(`suite-${suffix.replace('_', '-')}-closed`);
      await other.connect();
      await other.close();
      expect(other.isConnected).toBe(false);
      other.define(index, SPEC);
      await expect(other.search(index)).rejects.toThrow(SearchUnavailableError);
      await expect(other.ping()).rejects.toThrow(SearchUnavailableError);
      expect(() => other.native).toThrow(DeveloperError);
    });
  });

  describe(`[${n}.8] writes`, () => {
    const writes = `${index}_w`;
    const docs = (count: number): SearchDocument[] =>
      Array.from({ length: count }, (_, i) => ({
        id: `w${String(i)}`,
        title: 'batch',
        lang: 'en',
      }));

    test('8.1')(`[${n}.8.1] a large write goes in requests of batchSize, deletes too`, async () => {
      await engine.ensureIndex(writes, SPEC);
      await engine.upsert(writes, docs(7), { batchSize: 3 });
      await settled(async () => {
        expect(await engine.count(writes)).toBe(7);
      });
      await engine.delete(
        writes,
        docs(5).map((d) => d.id),
        { batchSize: 2 },
      );
      await settled(async () => {
        expect(await engine.count(writes)).toBe(2);
      });
      const wrong = await engine.upsert(writes, docs(1), { batchSize: 0 }).catch((e: unknown) => e);
      expect((wrong as DeveloperError).code).toBe('leyyo.search.invalid-write');
    });

    test('8.2')(
      `[${n}.8.2] a write that does not wait shows after the engine's refresh`,
      async () => {
        await engine.ensureIndex(writes, SPEC);
        await engine.upsert(writes, [{ id: 'later', title: 'unhurried', lang: 'tr' }], {
          isWaiting: false,
        });
        await expect
          .poll(async () => (await engine.get(writes, ['later'])).length, {
            timeout: 20_000,
            interval: 250,
          })
          .toBe(1);
        await engine.delete(writes, ['later'], { isWaiting: false });
        await expect
          .poll(async () => (await engine.get(writes, ['later'])).length, {
            timeout: 20_000,
            interval: 250,
          })
          .toBe(0);
      },
    );
  });

  /** Whether the engine runs every operator; else the search must be refused as unsupported. */
  const refuses = async (ops: readonly string[], run: () => Promise<unknown>): Promise<boolean> => {
    if (ops.every((o) => (engine.filterOps as readonly string[]).includes(o))) {
      return false;
    }
    const error = await run().catch((e: unknown) => e);
    expect((error as DeveloperError).code).toBe('leyyo.search.unsupported-filter');
    return true;
  };

  describe(`[${n}.9] groups of conditions`, () => {
    test('9.1')(`[${n}.9.1] or joins conditions; groups nest`, async () => {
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
        expect((error as DeveloperError).code).toBe('leyyo.search.unsupported-filter');
        return;
      }
      await settled(async () => {
        expect(await either()).toEqual(['b', 'd']);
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
      expect(nested).toEqual(['c', 'd']);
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
      expect(withText).toEqual(['c']);
    });
  });

  describe(`[${n}.10] missing values`, () => {
    const sparse = `${index}_n`;

    test('10.1')(
      `[${n}.10.1] null finds documents without the field, not-null those with it`,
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
          expect(await ids([{ name: 'year', op: 'null', values: [] }])).toEqual(['n2', 'n3']);
        });
        expect(await ids([{ name: 'year', op: 'not-null', values: [] }])).toEqual(['n1']);
        expect(await ids([{ name: 'lang', op: 'null', values: [] }])).toEqual(['n3']);
      },
    );
  });

  describe(`[${n}.11] text operators on keywords`, () => {
    test('11.1')(
      `[${n}.11.1] starts, contains and matches compare the text, case-sensitive`,
      async () => {
        const code = (op: 'starts' | 'contains' | 'matches', value: string): Promise<string[]> =>
          where({ name: 'code', op, values: [value] });
        if (await refuses(['starts', 'contains', 'matches'], () => code('starts', 'SKU-'))) {
          return;
        }
        await settled(async () => {
          expect(await code('starts', 'SKU-')).toEqual(['a', 'b', 'e']);
        });
        expect(await code('starts', 'sku-')).toEqual([]);
        expect(await code('contains', '20')).toEqual(['b', 'd']);
        expect(await code('matches', 'ART-?01')).toEqual(['c', 'd']);
        expect(await code('matches', '*X')).toEqual(['e']);
      },
    );
  });

  describe(`[${n}.12] facets`, () => {
    test('12.1')(
      `[${n}.12.1] counts the values of keyword and boolean fields over every match`,
      async () => {
        const facets = engine.hasArrayFacets ? ['lang', 'tags', 'isDraft'] : ['lang', 'isDraft'];
        if (!engine.hasFacets) {
          const error = await engine.search(index, { facets }).catch((e: unknown) => e);
          expect((error as DeveloperError).code).toBe('leyyo.search.unsupported-filter');
          return;
        }
        await settled(async () => {
          const all = await engine.search(index, { facets, limit: 1 });
          expect(all.facets).toEqual({
            lang: { en: 2, tr: 1, de: 1, fr: 1 },
            ...(engine.hasArrayFacets
              ? { tags: { sea: 2, light: 2, snow: 1, food: 1, sand: 1, river: 1 } }
              : {}),
            isDraft: { true: 2, false: 3 },
          });
        });
        if (!engine.hasArrayFacets) {
          const error = await engine.search(index, { facets: ['tags'] }).catch((e: unknown) => e);
          expect((error as DeveloperError).code).toBe('leyyo.search.unsupported-filter');
          return;
        }
        const english = await engine.search(index, {
          facets: ['tags'],
          where: [{ name: 'lang', op: 'eq', values: ['en'] }],
        });
        expect(english.facets).toEqual({ tags: { sea: 2, light: 1, food: 1 } });
        const plain = await engine.search(index, { limit: 1 });
        expect(plain.facets).toBeUndefined();
      },
    );
  });

  describe(`[${n}.13] highlights`, () => {
    test('13.1')(
      `[${n}.13.1] marks the words of the query in the text fields of the page, the last as a prefix`,
      async () => {
        await settled(async () => {
          const found = await engine.search(index, { query: 'harbor', highlight: {} });
          expect(found.highlights).toEqual({
            a: { title: 'Quiet <em>harbor</em> lighthouse' },
            c: { title: '<em>Harbor</em> market at dawn' },
          });
        });
        const prefix = await engine.search(index, {
          query: 'quiet light',
          highlight: { pre: '[', post: ']', snippetWords: 2 },
        });
        expect(prefix.highlights).toEqual({ a: { title: '[Quiet] harbor …' } });
        const plain = await engine.search(index, { query: 'harbor' });
        expect(plain.highlights).toBeUndefined();
      },
    );
  });

  describe(`[${n}.14] nested fields`, () => {
    test('14.1')(
      `[${n}.14.1] fields of nested objects are declared, searched, filtered, sorted, counted and given back with dots`,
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
          expect(found.items.map((d) => d.id)).toEqual(['p3', 'p1']);
        });
        expect(await engine.get(deep, ['p1'])).toEqual([first]);
        await settled(async () => {
          const text = await engine.search(deep, { query: 'harbor', highlight: {} });
          expect(text.items.map((d) => d.id)).toEqual(['p1']);
          expect(text.highlights).toEqual({ p1: { 'address.note': 'near the <em>harbor</em>' } });
        });
        if (engine.hasFacets) {
          const counted = await engine.search(deep, { facets: ['address.city'] });
          expect(counted.facets).toEqual({ 'address.city': { Izmir: 2, Ankara: 1 } });
        }
        const wrong = await engine
          .ensureIndex(`${deep}x`, { fields: { address: 'keyword', 'address.city': 'keyword' } })
          .catch((e: unknown) => e);
        expect((wrong as DeveloperError).code).toBe('leyyo.search.invalid-spec');
      },
    );
  });

  describe(`[${n}.15] languages`, () => {
    test('15.1')(
      `[${n}.15.1] a text field in English finds the stems of its words; a language the engine lacks is refused`,
      async () => {
        const spoken = `${index}_l`;
        if (!engine.languages.includes('en')) {
          const refused = await engine
            .ensureIndex(spoken, { fields: { body: 'text' }, language: 'en' })
            .catch((e: unknown) => e);
          expect((refused as DeveloperError).code).toBe('leyyo.search.unsupported-setting');
          return;
        }
        await engine.ensureIndex(spoken, { fields: { body: 'text' }, language: 'en' });
        await engine.upsert(spoken, [
          { id: 'l1', body: 'The harbors were quiet at night' },
          { id: 'l2', body: 'A mountain cabin in winter' },
        ]);
        await settled(async () => {
          const found = await engine.search(spoken, { query: 'harbor quiet' });
          expect(found.items.map((d) => d.id)).toEqual(['l1']);
        });
      },
    );
  });

  describe(`[${n}.16] weights`, () => {
    test('16.1')(`[${n}.16.1] a match in a heavier text field ranks first`, async () => {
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
        expect((refused as DeveloperError).code).toBe('leyyo.search.unsupported-setting');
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
          expect(found.items.map((d) => d.id)).toEqual(ids);
        });
      }
    });
  });

  describe(`[${n}.17] synonyms`, () => {
    test('17.1')(`[${n}.17.1] a word of a group of synonyms finds the others`, async () => {
      const same = `${index}_s`;
      const spec: SearchIndexSpec = {
        fields: { name: 'text' },
        synonyms: [['sofa', 'couch']],
      };
      if (!engine.hasSynonyms) {
        const refused = await engine.ensureIndex(same, spec).catch((e: unknown) => e);
        expect((refused as DeveloperError).code).toBe('leyyo.search.unsupported-setting');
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
          expect(found.items.map((d) => d.id).sort()).toEqual(['s1', 's2']);
        });
      }
    });
  });

  describe(`[${n}.18] typos`, () => {
    test('18.1')(
      `[${n}.18.1] with typos on a word a letter away matches; with typos off it does not`,
      async () => {
        const spec = (typos: boolean): SearchIndexSpec => ({ fields: { name: 'text' }, typos });
        if (!engine.hasTypoSettings) {
          const refused = await engine
            .ensureIndex(`${index}_t`, spec(true))
            .catch((e: unknown) => e);
          expect((refused as DeveloperError).code).toBe('leyyo.search.unsupported-setting');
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
            expect(found.items.map((d) => d.id)).toEqual(ids);
          });
        }
      },
    );
  });

  describe(`[${n}.19] special characters in values`, () => {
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
          expect(await engine.count(hostileIndex)).toBe(4);
          const all = await engine.search(hostileIndex, { limit: 10 });
          expect(all.items.map((d) => d.id)).toEqual(['v1', 'v2', 'v3', 'v4']);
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

    test('19.1')(`[${n}.19.1] equality and lists take the values as they are`, async () => {
      if (!has('eq', 'not-eq', 'in', 'not-in')) {
        return;
      }
      expect(await ofT1({ name: 'code', op: 'eq', values: [hostile] })).toEqual(['v1']);
      expect(await ofT1({ name: 'code', op: 'not-eq', values: [hostile] })).toEqual(['v2']);
      expect(await ofT1({ name: 'code', op: 'in', values: [hostile, 'a-b.c'] })).toEqual([
        'v1',
        'v2',
      ]);
      expect(await ofT1({ name: 'code', op: 'not-in', values: [hostile] })).toEqual(['v2']);
      expect(await ofT1({ name: 'code', op: 'eq', values: [`${hostile}' | '`] })).toEqual([]);
      expect(await ofT1({ name: 'code', op: 'eq', values: ['a-b?c'] })).toEqual([]);
      if (has('includes', 'intersects', 'not-intersects')) {
        expect(await ofT1({ name: 'tags', op: 'includes', values: [`x'y`, 'p\\q'] })).toEqual([
          'v1',
        ]);
        expect(await ofT1({ name: 'tags', op: 'intersects', values: ['p\\q', 'a.b'] })).toEqual([
          'v1',
          'v2',
        ]);
        expect(await ofT1({ name: 'tags', op: 'not-intersects', values: [`x'y`] })).toEqual(['v2']);
      }
    });

    test('19.2')(`[${n}.19.2] starts and contains take every character literally`, async () => {
      if (
        await refuses(['starts', 'contains'], () =>
          ofT1({ name: 'code', op: 'starts', values: ['a'] }),
        )
      ) {
        return;
      }
      // Two characters each: some engines search no shorter infix.
      for (const pair of [`'b`, `b"`, 'd.', 'e(', 'f-', 'g*', '*h', 'h?', '?i']) {
        expect(await ofT1({ name: 'code', op: 'contains', values: [pair] }), pair).toEqual(['v1']);
      }
      expect(await ofT1({ name: 'code', op: 'contains', values: ['a-'] })).toEqual(['v2']);
      expect(await ofT1({ name: 'code', op: 'contains', values: ['.c'] })).toEqual(['v2']);
      expect(await ofT1({ name: 'code', op: 'starts', values: [`a'b"c`] })).toEqual(['v1']);
      expect(await ofT1({ name: 'code', op: 'starts', values: ['a.'] })).toEqual([]);
      expect(await ofT1({ name: 'code', op: 'starts', values: ['a*'] })).toEqual([]);
      expect(await ofT1({ name: 'code', op: 'contains', values: ['g*h?i'] })).toEqual(['v1']);
      expect(await ofT1({ name: 'code', op: 'contains', values: ['b*c'] })).toEqual([]);
      expect(await ofT1({ name: 'code', op: 'contains', values: ['.*'] })).toEqual([]);
      expect(await ofT1({ name: 'code', op: 'contains', values: ['b?c'] })).toEqual([]);
    });

    test('19.3')(`[${n}.19.3] a matches pattern treats only * and ? as wildcards`, async () => {
      if (await refuses(['matches'], () => ofT1({ name: 'code', op: 'matches', values: ['a*'] }))) {
        return;
      }
      expect(await ofT1({ name: 'code', op: 'matches', values: [`a'b"c?d.e(f-g*`] })).toEqual([
        'v1',
      ]);
      expect(await ofT1({ name: 'code', op: 'matches', values: ['a?b?c'] })).toEqual(['v2']);
      expect(await ofT1({ name: 'code', op: 'matches', values: ['a.b*'] })).toEqual([]);
      expect(await ofT1({ name: 'code', op: 'matches', values: ['*(f-g*'] })).toEqual(['v1']);
      expect(await ofT1({ name: 'code', op: 'matches', values: ['*(f|g*'] })).toEqual([]);
    });

    test('19.4')(`[${n}.19.4] a value never breaks out of its condition`, async () => {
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
          expect(
            found.every((id) => id === 'v1' || id === 'v2'),
            `${op} ${attack}`,
          ).toBe(true);
          if (op !== 'matches') {
            expect(found, `${op} ${attack}`).toEqual([]);
          }
        }
      }
    });

    test('19.5')(
      `[${n}.19.5] a regular expression or a pattern over the limit is refused before the engine`,
      async () => {
        if (!has('matches')) {
          return;
        }
        await expect(ofT1({ name: 'code', op: 'matches', values: ['/a.*/'] })).rejects.toThrow(
          SearchRegexRefusedError,
        );
        await expect(
          ofT1({ name: 'code', op: 'matches', values: ['a'.repeat(101)] }),
        ).rejects.toThrow(SearchPatternLengthError);
      },
    );

    test('19.6')(`[${n}.19.6] a matches pattern takes a backslash literally`, async () => {
      if (!has('matches')) {
        return;
      }
      expect(await ofT1({ name: 'code', op: 'matches', values: [`a'b"c\\d*`] })).toEqual(['v1']);
      expect(await ofT1({ name: 'code', op: 'matches', values: ['*\\d.e(*'] })).toEqual(['v1']);
    });

    test('19.7')(`[${n}.19.7] starts and contains take a backslash literally`, async () => {
      if (!has('starts', 'contains')) {
        return;
      }
      expect(await ofT1({ name: 'code', op: 'starts', values: [`a'b"c\\d.`] })).toEqual(['v1']);
      expect(await ofT1({ name: 'code', op: 'starts', values: [`a'b"c\\`] })).toEqual(['v1']);
      expect(await ofT1({ name: 'code', op: 'contains', values: ['c\\'] })).toEqual(['v1']);
      expect(await ofT1({ name: 'code', op: 'contains', values: ['\\d'] })).toEqual(['v1']);
      expect(await ofT1({ name: 'code', op: 'contains', values: ['\\'] })).toEqual(['v1']);
    });
  });
}
