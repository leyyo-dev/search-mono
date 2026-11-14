import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, envSource } from '@leyyo/core';
import { SearchQueryError, searches } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import { Fuse, SEARCH_FUSE_CONFIG, SearchFuse } from '@leyyo/search-fuse';

// Fuse.js runs in the process, so the shared suite always runs.
searchSuite(2, { attach: (name) => SearchFuse.create(name).configure({}).attach() });

describe('[3.1] Fuse.js', () => {
  afterEach(() => {
    searches.$testReset();
  });

  /** An open engine with one index of a title and notes. */
  const open = async (name: string, threshold?: number): Promise<SearchFuse> => {
    const engine = SearchFuse.create(name)
      .configure(threshold === undefined ? {} : { threshold })
      .attach();
    await engine.connect();
    await engine.ensureIndex('docs', {
      fields: { title: 'text', notes: { type: 'text', isArray: true }, lang: 'keyword' },
    });
    return engine;
  };

  /** The ids a query finds, in order. */
  const ids = async (engine: SearchFuse, query: string): Promise<string[]> =>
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

  it('[3.1.2] is fuzzy: a word a letter off matches, closer matches first', async () => {
    const engine = await open('fuzzy');
    await engine.upsert('docs', [
      { id: 'a', title: 'Lighthouse keeper' },
      { id: 'b', title: 'Lighthose keeper' },
      { id: 'c', title: 'Mountain cabin' },
    ]);
    expect(await ids(engine, 'lighthouse')).toEqual(['a', 'b']);
    expect(await ids(engine, 'mountan')).toEqual(['c']);
    await engine.close();
  });

  it('[3.1.3] a threshold of 0 takes exact words and their parts only', async () => {
    const engine = await open('exact', 0);
    await engine.upsert('docs', [
      { id: 'a', title: 'Lighthouse keeper' },
      { id: 'b', title: 'Mountain cabin' },
    ]);
    expect(await ids(engine, 'mountan')).toEqual([]);
    expect(await ids(engine, 'lighth')).toEqual(['a']);
    expect(engine.native.get('docs')?.fuse).toBeInstanceOf(Fuse);
    await engine.close();
  });

  it('[3.1.4] an upsert and a delete change what queries find', async () => {
    const engine = await open('changes');
    await engine.upsert('docs', [
      { id: 'a', title: 'Mountain cabin' },
      { id: 'b', title: 'Mountain lake' },
    ]);
    expect(await ids(engine, 'mountain')).toEqual(['a', 'b']);
    await engine.upsert('docs', [{ id: 'a', title: 'Desert camp' }]);
    expect(await ids(engine, 'mountain')).toEqual(['b']);
    expect(await ids(engine, 'desert')).toEqual(['a']);
    await engine.delete('docs', ['b']);
    expect(await ids(engine, 'mountain')).toEqual([]);
    expect(await ids(engine, 'lake')).toEqual([]);
    await engine.close();
  });

  it('[3.1.5] a new text field is searched for the documents already there', async () => {
    const engine = await open('rebuilt');
    await engine.upsert('docs', [{ id: 'a', title: 'Harbor', summary: 'lighthouse keeper' }]);
    expect(await ids(engine, 'keeper')).toEqual([]);
    await engine.ensureIndex('docs', { fields: { title: 'text', summary: 'text' } });
    expect(await ids(engine, 'keeper')).toEqual(['a']);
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
    const engine = SearchFuse.create('textless').configure({}).attach();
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
    const engine = SearchFuse.create('same').configure({}).attach();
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

  it('[3.2.1] reads SEARCH_FUSE_*', () => {
    vi.stubEnv('SEARCH_FUSE_THRESHOLD', '0.35');
    vi.stubEnv('SEARCH_FUSE_DISTANCE', '50');
    vi.stubEnv('SEARCH_FUSE_LOCATION', '2');
    vi.stubEnv('SEARCH_FUSE_IGNORE_LOCATION', 'false');
    vi.stubEnv('SEARCH_FUSE_IS_CASE_SENSITIVE', 'true');
    vi.stubEnv('SEARCH_FUSE_IGNORE_DIACRITICS', 'true');
    vi.stubEnv('SEARCH_FUSE_MIN_MATCH_CHAR_LENGTH', '3');
    vi.stubEnv('SEARCH_FUSE_TIMEOUT_MS', '500');
    const engine = SearchFuse.create().configure(SEARCH_FUSE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    expect(engine.$leyyo.options()).toMatchObject({
      threshold: 0.35,
      distance: 50,
      location: 2,
      ignoreLocation: false,
      isCaseSensitive: true,
      ignoreDiacritics: true,
      minMatchCharLength: 3,
      timeoutMs: 500,
    });
  });

  it('[3.2.2] a named engine reads SEARCH_FUSE_<NAME>_*', () => {
    vi.stubEnv('SEARCH_FUSE_THRESHOLD', '0.5');
    vi.stubEnv('SEARCH_FUSE_DOCS_THRESHOLD', '0.1');
    const engine = SearchFuse.create('docs').configure(SEARCH_FUSE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    expect(engine.$leyyo.options()).toMatchObject({ threshold: 0.1 });
  });

  it('[3.2.3] takes the options of Fuse.js from .native(...); the options win over it', async () => {
    const engine = SearchFuse.create('native')
      .configure({ threshold: 0 })
      // threshold is no option of .native(...); given anyway, the one of the options wins.
      .native({ tokenMatch: 'any', threshold: 0.6 } as never)
      .attach();
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    await engine.upsert('docs', [
      { id: 'a', title: 'Mountain lake' },
      { id: 'b', title: 'Desert road' },
    ]);
    // tokenMatch any: one word of the query is enough.
    expect((await engine.search('docs', { query: 'lake road' })).total).toBe(2);
    // threshold 0: a word a letter off does not match.
    expect((await engine.search('docs', { query: 'mountan' })).total).toBe(0);
    await engine.close();
  });
});
