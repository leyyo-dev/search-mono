import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  SearchMemory,
  SearchQueryError,
  SearchRequestError,
  searches,
  searchMatcher,
} from '@leyyo/search';
describe('memory engine', () => {
  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t161] ranks documents with more whole words of the query first', async () => {
    const engine = SearchMemory.create('rank').configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('docs', {
      fields: { title: 'text', notes: { type: 'text', isArray: true } },
    });
    await engine.upsert('docs', [
      { id: 'a', title: 'Harbors and harbor towns' },
      { id: 'b', title: 'Harbor', notes: ['town walls'] },
      { id: 'c', title: 'Inland', notes: ['no sea'] },
    ]);
    const ids = async (query: string): Promise<string[]> =>
      (await engine.search('docs', { query })).items.map((d) => d.id);
    testMatch.same(await ids('harbor town'), ['b', 'a']);
    testMatch.same(await ids('harb'), ['a', 'b']);
    testMatch.same(await ids('sea'), ['c']);
    await engine.close();
  });

  test('[search-t411] a facet counts a value repeated in an array once per document', async () => {
    const engine = SearchMemory.create('facets').configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('docs', {
      fields: { tags: { type: 'keyword', isArray: true } },
    });
    await engine.upsert('docs', [
      { id: 'a', tags: ['sea', 'sea', 'sand'] },
      { id: 'b', tags: ['sea'] },
    ]);
    const result = await engine.search('docs', { facets: ['tags'] });
    testMatch.same(result.facets, { tags: { sea: 2, sand: 1 } });
    await engine.close();
  });

  test('[search-t490] a facet value named like a key of Object.prototype is counted like any other', () => {
    const documents = [
      { id: 'a', tag: ['constructor', '__proto__', 'ok'] },
      { id: 'b', tag: ['constructor', '__proto__'] },
    ];
    const facets = searchMatcher.facets(documents, ['tag']);
    assert.deepEqual(Object.entries(facets['tag'] ?? {}), [
      ['constructor', 2],
      ['__proto__', 2],
      ['ok', 1],
    ]);
  });

  test('[search-t162] a missing index is SearchQueryError, and documents are gone after close', async () => {
    const engine = SearchMemory.create('gone').configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    await engine.upsert('docs', [{ id: 'a', title: 'x' }]);
    await engine.close();
    await engine.connect();
    assert.equal(await engine.hasIndex('docs'), false);
    await assert.rejects(engine.upsert('docs', [{ id: 'a' }]), SearchQueryError);
    await assert.rejects(engine.get('docs', ['a']), SearchQueryError);
    await assert.rejects(engine.delete('docs', ['a']), SearchQueryError);
    await engine.close();
  });
});

describe('matcher', () => {
  test('[search-t163] a document without the field meets only the negations, and sorts last', () => {
    const clause = (op: 'eq' | 'not-eq' | 'gt' | 'in' | 'not-in' | 'between') => ({
      name: 'year',
      op,
      values: op === 'between' ? [1, 3] : [2],
      type: 'number' as const,
      isArray: false,
    });
    const without = { id: 'a' };
    assert.equal(searchMatcher.matches(without, [clause('eq')]), false);
    assert.equal(searchMatcher.matches(without, [clause('gt')]), false);
    assert.equal(searchMatcher.matches(without, [clause('in')]), false);
    assert.equal(searchMatcher.matches(without, [clause('between')]), false);
    assert.equal(searchMatcher.matches(without, [clause('not-eq')]), true);
    assert.equal(searchMatcher.matches(without, [clause('not-in')]), true);
    const arrays = (op: 'includes' | 'intersects' | 'not-intersects') => ({
      name: 'tags',
      op,
      values: ['x'],
      type: 'keyword' as const,
      isArray: true,
    });
    assert.equal(searchMatcher.matches(without, [arrays('includes')]), false);
    assert.equal(searchMatcher.matches(without, [arrays('intersects')]), false);
    assert.equal(searchMatcher.matches(without, [arrays('not-intersects')]), true);
    const order = [{ name: 'year', direction: 'desc' as const }];
    assert.equal(searchMatcher.compare(without, { id: 'b', year: 1 }, order), 1);
    assert.equal(searchMatcher.compare({ id: 'b', year: 1 }, without, order), -1);
    testMatch.same(searchMatcher.words('Çay-bahçesi, 2 TEA'), ['çay', 'bahçesi', '2', 'tea']);
  });
});

describe('highlights', () => {
  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t164] escapes the text as HTML unless told not to; marks every item of an array', async () => {
    const engine = SearchMemory.create('marks').configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('notes', {
      fields: { title: 'text', lines: { type: 'text', isArray: true } },
    });
    await engine.upsert('notes', [
      { id: 'n', title: '<b>harbor</b> & sea', lines: ['old harbor', 'no match', 'harbors'] },
    ]);
    const escaped = await engine.search('notes', { query: 'harbor', highlight: {} });
    testMatch.same(escaped.highlights, {
      n: {
        title: '&lt;b&gt;<em>harbor</em>&lt;/b&gt; &amp; sea',
        lines: 'old <em>harbor</em> … <em>harbors</em>',
      },
    });
    const raw = await engine.search('notes', {
      query: 'harbor',
      highlight: { isHtmlEscaped: false },
    });
    assert.equal(raw.highlights?.['n']?.['title'], '<b><em>harbor</em></b> & sea');
  });
});

describe('Turkish letters', () => {
  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t356] folds the dotted İ to i and keeps the dotless ı a letter of its own', () => {
    // 'İ'.toLowerCase() is i and a combining dot (U+0307), which used to split the word in two.
    testMatch.same(searchMatcher.words('İzmir, IZMIR izmir'), ['izmir', 'izmir', 'izmir']);
    assert.equal(searchMatcher.fold('İSTANBUL'), 'istanbul');
    // Written decomposed (i and the dot), the same word.
    assert.equal(searchMatcher.fold('i\u0307zmir'), 'izmir');
    // I lowercases to i whatever the language; ı is its own letter.
    testMatch.same(searchMatcher.words('ISPARTA ısparta Isparta'), [
      'isparta',
      'ısparta',
      'isparta',
    ]);
    // Combining marks stay in their word.
    testMatch.same(searchMatcher.words('cafe\u0301 au lait'), ['café', 'au', 'lait']);
  });

  test('[search-t357] the memory engine finds and marks İzmir for izmir and IZMIR, not ısparta for ISPARTA', async () => {
    const engine = SearchMemory.create('turkish').configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('cities', { fields: { name: 'text' } });
    await engine.upsert('cities', [
      { id: 'a', name: 'İzmir' },
      { id: 'b', name: 'ısparta' },
      { id: 'c', name: 'Isparta' },
    ]);
    const ids = async (query: string): Promise<string[]> =>
      (await engine.search('cities', { query })).items.map((d) => d.id);
    testMatch.same(await ids('izmir'), ['a']);
    testMatch.same(await ids('IZMIR'), ['a']);
    testMatch.same(await ids('İzm'), ['a']);
    testMatch.same(await ids('ISPARTA'), ['c']);
    testMatch.same(await ids('ısparta'), ['b']);
    const marked = await engine.search('cities', { query: 'izmir', highlight: {} });
    testMatch.same(marked.highlights, { a: { name: '<em>İzmir</em>' } });
    await engine.close();
  });
});

describe('nested fields', () => {
  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t165] refuses names with __, too deep a nesting and arrays of objects', async () => {
    const engine = SearchMemory.create('deep').configure({}).attach();
    await engine.connect();
    assert.equal(
      await testTool.rejectionCodeOf(
        engine.ensureIndex('bad_spec', { fields: { a__b: 'keyword' } }),
      ),
      'leyyo.search.invalid-spec',
    );
    assert.equal(
      await testTool.rejectionCodeOf(
        engine.ensureIndex('bad_spec', { fields: { 'a.b.c.d.e': 'keyword' } }),
      ),
      'leyyo.search.invalid-spec',
    );
    await engine.ensureIndex('places', { fields: { 'address.city': 'keyword' } });
    assert.equal(
      await testTool.rejectionCodeOf(
        engine.upsert('places', [{ id: 'p', a: { b: { c: { d: { e: 1 } } } } }]),
      ),
      'leyyo.search.invalid-document',
    );
    assert.equal(
      await testTool.rejectionCodeOf(
        engine.upsert('places', [{ id: 'p', list: [{ x: 1 }] as unknown as string[] }]),
      ),
      'leyyo.search.invalid-document',
    );
    assert.equal(
      await testTool.rejectionCodeOf(engine.upsert('places', [{ id: 'p', address: 'Izmir' }])),
      'leyyo.search.invalid-document',
    );
    assert.ok(
      (await testTool.rejectionOf(
        engine.search('places', { where: [{ name: 'address__city', op: 'eq', values: ['x'] }] }),
      )) instanceof SearchRequestError,
    );
  });
});

describe('wildcard patterns', () => {
  afterEach(() => {
    searches.$testReset();
  });

  test('[search-t166] a pattern with many stars runs in linear time on a text that nearly matches', async () => {
    const engine = SearchMemory.create('like').configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('codes', { fields: { code: 'keyword' } });
    await engine.upsert('codes', [
      { id: 'a', code: 'a'.repeat(5000) },
      { id: 'b', code: `${'a'.repeat(5000)}b` },
    ]);
    const started = performance.now();
    const found = await engine.search('codes', {
      where: [{ name: 'code', op: 'matches', values: ['*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*b'] }],
    });
    assert.ok(performance.now() - started < 1000);
    testMatch.same(
      found.items.map((d) => d.id),
      ['b'],
    );
    await engine.close();
  });

  test('[search-t167] * and ? are the only wildcards; ? is one character, also a newline or an emoji', () => {
    const like = (code: string, pattern: string): boolean =>
      searchMatcher.matches({ id: 'x', code }, [
        { name: 'code', op: 'matches', values: [pattern], type: 'keyword', isArray: false },
      ]);
    assert.equal(like('a.c', 'a.c'), true);
    assert.equal(like('abc', 'a.c'), false);
    assert.equal(like('a(b)c', 'a(b)c'), true);
    assert.equal(like('a\\b', 'a\\b'), true);
    assert.equal(like('a\nb', 'a?b'), true);
    assert.equal(like('a\u{1F600}b', 'a?b'), true);
    assert.equal(like('ab', 'a*?*b'), false);
    assert.equal(like('axb', 'a*?*b'), true);
    assert.equal(like('', '*'), true);
    assert.equal(like('a*b?c', '*a*'), true);
  });

  test('[search-t419] a snippet keeps a tag of the text whole: never a word, never cut in two', async () => {
    const engine = SearchMemory.create('tags').configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    await engine.upsert('docs', [
      { id: 'a', title: 'alpha <b>harbor</b> beta gamma' },
      { id: 'b', title: 'a < b and c > d harbor' },
    ]);
    const found = await engine.search('docs', {
      query: 'harbor',
      highlight: { pre: '[', post: ']', snippetWords: 2 },
    });
    testMatch.same(found.highlights, {
      // Before: `… [harbor]&lt;/b …`, the tag cut after its name.
      a: { title: '… [harbor]&lt;/b&gt; beta …' },
      b: { title: '… [harbor]' },
    });
    const b = await engine.search('docs', { query: 'b', highlight: { pre: '[', post: ']' } });
    // `b` inside a tag is no word of the text (`beta` matches as the prefix); after `< ` it is.
    testMatch.same(b.highlights, {
      a: { title: 'alpha &lt;b&gt;harbor&lt;/b&gt; [beta] gamma' },
      b: { title: 'a &lt; [b] and c &gt; d harbor' },
    });
  });
});
