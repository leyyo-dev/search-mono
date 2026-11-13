import { afterEach, describe, expect, it } from 'vitest';
import { SearchMemory, SearchQueryError, searches, searchMatcher } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';

// The memory engine is the reference of the suite.
searchSuite(6, { attach: (name) => SearchMemory.create(name).configure({}).attach() });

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
