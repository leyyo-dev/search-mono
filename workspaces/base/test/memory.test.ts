import { afterEach, describe, expect, it } from 'vitest';
import { SearchMemory, SearchQueryError, searches, searchMatcher } from '@leyyo/search';
describe('[6.8] memory engine', () => {
  afterEach(() => {
    searches.$testReset();
  });

  it('[6.8.1] ranks documents with more whole words of the query first', async () => {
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
    expect(await ids('harbor town')).toEqual(['b', 'a']);
    expect(await ids('harb')).toEqual(['a', 'b']);
    expect(await ids('sea')).toEqual(['c']);
    await engine.close();
  });

  it('[6.8.2] a missing index is SearchQueryError, and documents are gone after close', async () => {
    const engine = SearchMemory.create('gone').configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    await engine.upsert('docs', [{ id: 'a', title: 'x' }]);
    await engine.close();
    await engine.connect();
    expect(await engine.hasIndex('docs')).toBe(false);
    await expect(engine.upsert('docs', [{ id: 'a' }])).rejects.toThrow(SearchQueryError);
    await expect(engine.get('docs', ['a'])).rejects.toThrow(SearchQueryError);
    await expect(engine.delete('docs', ['a'])).rejects.toThrow(SearchQueryError);
    await engine.close();
  });
});

describe('[6.9] matcher', () => {
  it('[6.9.1] a document without the field meets only the negations, and sorts last', () => {
    const clause = (op: 'eq' | 'not-eq' | 'gt' | 'in' | 'not-in' | 'between') => ({
      name: 'year',
      op,
      values: op === 'between' ? [1, 3] : [2],
      type: 'number' as const,
      isArray: false,
    });
    const without = { id: 'a' };
    expect(searchMatcher.matches(without, [clause('eq')])).toBe(false);
    expect(searchMatcher.matches(without, [clause('gt')])).toBe(false);
    expect(searchMatcher.matches(without, [clause('in')])).toBe(false);
    expect(searchMatcher.matches(without, [clause('between')])).toBe(false);
    expect(searchMatcher.matches(without, [clause('not-eq')])).toBe(true);
    expect(searchMatcher.matches(without, [clause('not-in')])).toBe(true);
    const arrays = (op: 'includes' | 'intersects' | 'not-intersects') => ({
      name: 'tags',
      op,
      values: ['x'],
      type: 'keyword' as const,
      isArray: true,
    });
    expect(searchMatcher.matches(without, [arrays('includes')])).toBe(false);
    expect(searchMatcher.matches(without, [arrays('intersects')])).toBe(false);
    expect(searchMatcher.matches(without, [arrays('not-intersects')])).toBe(true);
    const order = [{ name: 'year', direction: 'desc' as const }];
    expect(searchMatcher.compare(without, { id: 'b', year: 1 }, order)).toBe(1);
    expect(searchMatcher.compare({ id: 'b', year: 1 }, without, order)).toBe(-1);
    expect(searchMatcher.words('Çay-bahçesi, 2 TEA')).toEqual(['çay', 'bahçesi', '2', 'tea']);
  });
});

describe('[6.10] highlights', () => {
  afterEach(() => {
    searches.$testReset();
  });

  it('[6.10.1] escapes the text as HTML unless told not to; marks every item of an array', async () => {
    const engine = SearchMemory.create('marks').configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('notes', {
      fields: { title: 'text', lines: { type: 'text', isArray: true } },
    });
    await engine.upsert('notes', [
      { id: 'n', title: '<b>harbor</b> & sea', lines: ['old harbor', 'no match', 'harbors'] },
    ]);
    const escaped = await engine.search('notes', { query: 'harbor', highlight: {} });
    expect(escaped.highlights).toEqual({
      n: {
        title: '&lt;b&gt;<em>harbor</em>&lt;/b&gt; &amp; sea',
        lines: 'old <em>harbor</em> … <em>harbors</em>',
      },
    });
    const raw = await engine.search('notes', {
      query: 'harbor',
      highlight: { isHtmlEscaped: false },
    });
    expect(raw.highlights?.['n']?.['title']).toBe('<b><em>harbor</em></b> & sea');
  });
});

describe('[6.11] nested fields', () => {
  afterEach(() => {
    searches.$testReset();
  });

  it('[6.11.1] refuses names with __, too deep a nesting and arrays of objects', async () => {
    const engine = SearchMemory.create('deep').configure({}).attach();
    await engine.connect();
    const codeOf = (e: unknown): unknown => (e as { code?: unknown }).code;
    const spec = await engine
      .ensureIndex('bad_spec', { fields: { a__b: 'keyword' } })
      .catch((e: unknown) => e);
    expect(codeOf(spec)).toBe('leyyo.search.invalid-spec');
    const tooDeep = await engine
      .ensureIndex('bad_spec', { fields: { 'a.b.c.d.e': 'keyword' } })
      .catch((e: unknown) => e);
    expect(codeOf(tooDeep)).toBe('leyyo.search.invalid-spec');
    await engine.ensureIndex('places', { fields: { 'address.city': 'keyword' } });
    const nested = await engine
      .upsert('places', [{ id: 'p', a: { b: { c: { d: { e: 1 } } } } }])
      .catch((e: unknown) => e);
    expect(codeOf(nested)).toBe('leyyo.search.invalid-document');
    const objects = await engine
      .upsert('places', [{ id: 'p', list: [{ x: 1 }] as unknown as string[] }])
      .catch((e: unknown) => e);
    expect(codeOf(objects)).toBe('leyyo.search.invalid-document');
    const flat = await engine
      .upsert('places', [{ id: 'p', address: 'Izmir' }])
      .catch((e: unknown) => e);
    expect(codeOf(flat)).toBe('leyyo.search.invalid-document');
    const request = await engine
      .search('places', { where: [{ name: 'address__city', op: 'eq', values: ['x'] }] })
      .catch((e: unknown) => e);
    expect(codeOf(request)).toBe('leyyo.search.invalid-request');
  });
});

describe('[6.12] wildcard patterns', () => {
  afterEach(() => {
    searches.$testReset();
  });

  it('[6.12.1] a pattern with many stars runs in linear time on a text that nearly matches', async () => {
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
    expect(performance.now() - started).toBeLessThan(1000);
    expect(found.items.map((d) => d.id)).toEqual(['b']);
    await engine.close();
  });

  it('[6.12.2] * and ? are the only wildcards; ? is one character, also a newline or an emoji', () => {
    const like = (code: string, pattern: string): boolean =>
      searchMatcher.matches({ id: 'x', code }, [
        { name: 'code', op: 'matches', values: [pattern], type: 'keyword', isArray: false },
      ]);
    expect(like('a.c', 'a.c')).toBe(true);
    expect(like('abc', 'a.c')).toBe(false);
    expect(like('a(b)c', 'a(b)c')).toBe(true);
    expect(like('a\\b', 'a\\b')).toBe(true);
    expect(like('a\nb', 'a?b')).toBe(true);
    expect(like('a\u{1F600}b', 'a?b')).toBe(true);
    expect(like('ab', 'a*?*b')).toBe(false);
    expect(like('axb', 'a*?*b')).toBe(true);
    expect(like('', '*')).toBe(true);
    expect(like('a*b?c', '*a*')).toBe(true);
  });
});
