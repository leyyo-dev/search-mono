import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, ConfigLoadError, envSource, registry, Sealed } from '@leyyo/core';
import { SearchQueryError, searches } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import {
  FlexPresetItems,
  FlexSearch,
  FlexTokenizeItems,
  SEARCH_FLEX_CONFIG,
  SearchFlex,
  SearchFlexConfig,
} from '@leyyo/search-flex';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// FlexSearch runs in the process, so the shared suite always runs.
searchSuite(2, { attach: (name) => SearchFlex.create(name).configure({}).attach() });

describe('[3.1] FlexSearch', () => {
  afterEach(() => {
    searches.$testReset();
  });

  /** An open engine with one index of a title and notes. */
  const open = async (name: string): Promise<SearchFlex> => {
    const engine = SearchFlex.create(name).configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('docs', {
      fields: { title: 'text', notes: { type: 'text', isArray: true }, lang: 'keyword' },
    });
    return engine;
  };

  /** The ids a query finds, in order. */
  const ids = async (engine: SearchFlex, query: string): Promise<string[]> =>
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

  it('[3.1.2] an upsert and a delete change what queries find', async () => {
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

  it('[3.1.3] a new text field is indexed for the documents already there', async () => {
    const engine = await open('rebuilt');
    await engine.upsert('docs', [{ id: 'a', title: 'Harbor', summary: 'lighthouse keeper' }]);
    expect(await ids(engine, 'keeper')).toEqual([]);
    await engine.ensureIndex('docs', { fields: { title: 'text', summary: 'text' } });
    expect(await ids(engine, 'keeper')).toEqual(['a']);
    await engine.close();
  });

  it('[3.1.4] takes the options of FlexSearch: strict words match no prefixes', async () => {
    const engine = SearchFlex.create('strict').configure({ tokenize: 'strict' }).attach();
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    await engine.upsert('docs', [{ id: 'a', title: 'Lighthouse' }]);
    expect(await ids(engine, 'lighthouse')).toEqual(['a']);
    expect(await ids(engine, 'lighth')).toEqual([]);
    expect(engine.native.get('docs')?.index).toBeInstanceOf(FlexSearch.Index);
    await engine.close();
  });

  it('[3.1.5] documents are gone after close', async () => {
    const engine = await open('gone');
    await engine.upsert('docs', [{ id: 'a', title: 'x' }]);
    await engine.close();
    await engine.connect();
    expect(await engine.hasIndex('docs')).toBe(false);
    await expect(engine.get('docs', ['a'])).rejects.toThrow(SearchQueryError);
    await engine.close();
  });

  it('[3.1.6] a query on an index without text fields finds nothing', async () => {
    const engine = SearchFlex.create('textless').configure({}).attach();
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

  it('[3.1.7] synonyms of a second ensureIndex apply in place; the last word stays a prefix', async () => {
    const engine = SearchFlex.create('same').configure({}).attach();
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

  it('[3.2.1] reads SEARCH_FLEX_*', () => {
    vi.stubEnv('SEARCH_FLEX_PRESET', 'match');
    vi.stubEnv('SEARCH_FLEX_TOKENIZE', 'full');
    vi.stubEnv('SEARCH_FLEX_RESOLUTION', '5');
    vi.stubEnv('SEARCH_FLEX_RTL', 'true');
    vi.stubEnv('SEARCH_FLEX_TIMEOUT_MS', '500');
    const engine = SearchFlex.create().configure(SEARCH_FLEX_CONFIG).attach();
    config.load({ sources: [envSource()] });
    expect(engine.$leyyo.options()).toMatchObject({
      preset: 'match',
      tokenize: 'full',
      resolution: 5,
      rtl: true,
      timeoutMs: 500,
    });
  });

  it('[3.2.2] a named engine reads SEARCH_FLEX_<NAME>_*', () => {
    vi.stubEnv('SEARCH_FLEX_TOKENIZE', 'full');
    vi.stubEnv('SEARCH_FLEX_DOCS_TOKENIZE', 'strict');
    const engine = SearchFlex.create('docs').configure(SEARCH_FLEX_CONFIG).attach();
    config.load({ sources: [envSource()] });
    expect(engine.$leyyo.options()).toMatchObject({ tokenize: 'strict' });
  });

  it('[3.2.3] a tokenizer FlexSearch does not know stops connect with the config error', async () => {
    vi.stubEnv('SEARCH_FLEX_TOKENIZE', 'sideways');
    const engine = SearchFlex.create().configure(SEARCH_FLEX_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await expect(engine.connect()).rejects.toBeInstanceOf(ConfigLoadError);
    expect(engine.isConnected).toBe(false);
  });

  it('[3.2.4] takes the encoder from .native(...); the options win over it', async () => {
    // tokenize is no option of .native(...); given anyway, the one of the options wins.
    const engine = SearchFlex.create('native')
      .configure({ tokenize: 'strict' })
      .native({ encoder: 'Exact', tokenize: 'full' } as never)
      .attach();
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    await engine.upsert('docs', [{ id: 'a', title: 'Lighthouse' }]);
    // strict, not full: no part of a word matches.
    expect((await engine.search('docs', { query: 'Lighth' })).total).toBe(0);
    expect((await engine.search('docs', { query: 'Lighthouse' })).total).toBe(1);
    // the encoder Exact keeps the case.
    expect((await engine.search('docs', { query: 'lighthouse' })).total).toBe(0);
    await engine.close();
  });

  it('[3.2.5] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchFlexConfig)[] = [
      'preset',
      'tokenize',
      'resolution',
      'rtl',
      'timeoutMs',
    ];
    expect(fields.filter((f) => registry.has(SearchFlexConfig, sealed, f))).toEqual([
      'preset',
      'tokenize',
      'resolution',
      'rtl',
    ]);
  });
});

describe('[3.3] en texts', () => {
  const texts = en as Record<string, Record<string, string> | undefined>;

  it('[3.3.1] every value of every literal has a text', () => {
    expect(Object.keys(texts['leyyo.search.flex.FlexPreset'] ?? {}).sort()).toEqual(
      [...FlexPresetItems].sort(),
    );
    expect(Object.keys(texts['leyyo.search.flex.FlexTokenize'] ?? {}).sort()).toEqual(
      [...FlexTokenizeItems].sort(),
    );
  });
});
