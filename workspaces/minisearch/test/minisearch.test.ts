import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, envSource } from '@leyyo/core';
import { SearchQueryError, searches } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import { MiniSearch, SEARCH_MINISEARCH_CONFIG, SearchMinisearch } from '@leyyo/search-minisearch';

// MiniSearch runs in the process, so the shared suite always runs.
searchSuite(2, { attach: (name) => SearchMinisearch.create(name).configure({}).attach() });

describe('[3.1] MiniSearch', () => {
  afterEach(() => {
    searches.$testReset();
  });

  /** An open engine with one index of a title and notes. */
  const open = async (name: string): Promise<SearchMinisearch> => {
    const engine = SearchMinisearch.create(name).configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('docs', {
      fields: { title: 'text', notes: { type: 'text', isArray: true }, lang: 'keyword' },
    });
    return engine;
  };

  /** The ids a query finds, in order. */
  const ids = async (engine: SearchMinisearch, query: string): Promise<string[]> =>
    (await engine.search('docs', { query })).items.map((d) => d.id);

  it('[3.1.1] matches the words of a query across the text fields and array items', async () => {
    const engine = await open('across');
    await engine.upsert('docs', [
      { id: 'a', title: 'Harbor', notes: ['old town', 'sea walls'] },
      { id: 'b', title: 'Harbor', lang: 'town' },
    ]);
    expect(await ids(engine, 'harbor town')).toEqual(['a']);
    expect(await ids(engine, 'harbor wal')).toEqual(['a']);
    expect(await ids(engine, 'harbor zeppelin')).toEqual([]);
    await engine.close();
  });

  it('[3.1.2] only the last word of a query is a prefix', async () => {
    const engine = await open('prefix');
    await engine.upsert('docs', [{ id: 'a', title: 'Lighthouse keeper' }]);
    expect(await ids(engine, 'lighthouse kee')).toEqual(['a']);
    expect(await ids(engine, 'lighth keeper')).toEqual([]);
    await engine.close();
  });

  it('[3.1.3] an upsert and a delete change what queries find', async () => {
    const engine = await open('changes');
    await engine.upsert('docs', [
      { id: 'a', title: 'Mountain cabin' },
      { id: 'b', title: 'Mountain lake' },
    ]);
    expect(await ids(engine, 'mountain')).toHaveLength(2);
    await engine.upsert('docs', [{ id: 'a', title: 'Desert camp' }]);
    expect(await ids(engine, 'mountain')).toEqual(['b']);
    expect(await ids(engine, 'desert')).toEqual(['a']);
    await engine.delete('docs', ['b']);
    expect(await ids(engine, 'mountain')).toEqual([]);
    expect(await ids(engine, 'lake')).toEqual([]);
    await engine.close();
  });

  it('[3.1.4] a new text field is indexed for the documents already there', async () => {
    const engine = await open('rebuilt');
    await engine.upsert('docs', [{ id: 'a', title: 'Harbor', summary: 'lighthouse keeper' }]);
    expect(await ids(engine, 'keeper')).toEqual([]);
    await engine.ensureIndex('docs', { fields: { title: 'text', summary: 'text' } });
    expect(await ids(engine, 'keeper')).toEqual(['a']);
    await engine.close();
  });

  it('[3.1.5] takes the search options of MiniSearch, but always every word', async () => {
    const engine = SearchMinisearch.create('fuzzy')
      .configure({ fuzzy: 0.2 })
      .native({ searchOptions: { combineWith: 'OR' } })
      .attach();
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    await engine.upsert('docs', [
      { id: 'a', title: 'Mountain cabin' },
      { id: 'b', title: 'Mountain lake' },
    ]);
    expect(await ids(engine, 'mountan cabin')).toEqual(['a']);
    expect(engine.native.get('docs')?.index).toBeInstanceOf(MiniSearch);
    await engine.close();
  });

  it('[3.1.6] documents are gone after close', async () => {
    const engine = await open('gone');
    await engine.upsert('docs', [{ id: 'a', title: 'x' }]);
    await engine.close();
    await engine.connect();
    expect(await engine.hasIndex('docs')).toBe(false);
    await expect(engine.get('docs', ['a'])).rejects.toThrow(SearchQueryError);
    await engine.close();
  });

  it('[3.1.7] a query on an index without text fields finds nothing', async () => {
    const engine = SearchMinisearch.create('textless').configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('codes', { fields: { code: 'keyword' } });
    await engine.upsert('codes', [{ id: 'a', code: 'harbor' }]);
    expect(await engine.search('codes', { query: 'harbor' })).toEqual({
      items: [],
      limit: 20,
      offset: 0,
      total: 0,
    });
    expect((await engine.search('codes')).total).toBe(1);
    await engine.close();
  });

  it('[3.1.8] synonyms of a second ensureIndex apply in place; the last word stays a prefix', async () => {
    const engine = SearchMinisearch.create('same').configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('rooms', { fields: { name: 'text' } });
    const found = async (query: string): Promise<string[]> =>
      (await engine.search('rooms', { query })).items.map((d) => d.id).sort();
    try {
      await engine.upsert('rooms', [
        { id: 's1', name: 'Red sofa' },
        { id: 's2', name: 'Blue couch' },
      ]);
      expect(await found('couch')).toEqual(['s2']);
      await engine.ensureIndex('rooms', {
        fields: { name: 'text' },
        synonyms: [['sofa', 'couch']],
      });
      expect(await found('couch')).toEqual(['s1', 's2']);
      expect(await found('red couch')).toEqual(['s1']);
      expect(await found('blue cou')).toEqual(['s2']);
    } finally {
      await engine.close();
    }
  });
});

describe('[3.2] config', () => {
  afterEach(() => {
    searches.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  it('[3.2.1] reads SEARCH_MINISEARCH_*', () => {
    vi.stubEnv('SEARCH_MINISEARCH_FUZZY', '0.2');
    vi.stubEnv('SEARCH_MINISEARCH_MAX_FUZZY', '2');
    vi.stubEnv('SEARCH_MINISEARCH_PREFIX', 'true');
    vi.stubEnv('SEARCH_MINISEARCH_TIMEOUT_MS', '500');
    const engine = SearchMinisearch.create().configure(SEARCH_MINISEARCH_CONFIG).attach();
    config.load({ sources: [envSource()] });
    expect(engine.$leyyo.options()).toMatchObject({
      fuzzy: 0.2,
      maxFuzzy: 2,
      prefix: true,
      timeoutMs: 500,
    });
  });

  it('[3.2.2] a named engine reads SEARCH_MINISEARCH_<NAME>_*', () => {
    vi.stubEnv('SEARCH_MINISEARCH_FUZZY', '0.4');
    vi.stubEnv('SEARCH_MINISEARCH_DOCS_FUZZY', '0.1');
    const engine = SearchMinisearch.create('docs').configure(SEARCH_MINISEARCH_CONFIG).attach();
    config.load({ sources: [envSource()] });
    expect(engine.$leyyo.options()).toMatchObject({ fuzzy: 0.1 });
  });

  it('[3.2.3] prefix true makes every word a prefix; the options win over .native(...)', async () => {
    const engine = SearchMinisearch.create('prefix')
      .configure({ prefix: true })
      // prefix is no option of .native(...); given anyway, the one of the options wins.
      .native({ searchOptions: { prefix: false } as never })
      .attach();
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    await engine.upsert('docs', [{ id: 'a', title: 'Lighthouse keeper' }]);
    expect((await engine.search('docs', { query: 'lighth keep' })).total).toBe(1);
    await engine.close();
  });
});
