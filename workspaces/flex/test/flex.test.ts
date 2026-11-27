import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { config, ConfigLoadError, envSource, registry, Sealed } from '@leyyo/core';
import { SearchQueryError, searches } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing/suite';
import {
  FlexPresetItems,
  FlexTokenizeItems,
  SEARCH_FLEX_CONFIG,
  SearchFlex,
  SearchFlexConfig,
} from '@leyyo/search-flex';
import { FlexSearch } from '@leyyo/search-flex/sdk';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// FlexSearch runs in the process, so the shared suite always runs.
searchSuite(2, { attach: (name) => SearchFlex.create(name).configure({}).attach() });

describe('FlexSearch', () => {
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

  test('[search-t197] matches the words of a query across the text fields and array items', async () => {
    const engine = await open('across');
    await engine.upsert('docs', [
      { id: 'a', title: 'Harbor', notes: ['old town', 'sea walls'] },
      { id: 'b', title: 'Harbor', lang: 'town' },
    ]);
    testMatch.same(await ids(engine, 'harbor town'), ['a']);
    testMatch.same(await ids(engine, 'harbor wal'), ['a']);
    testMatch.same(await ids(engine, 'harbor zeppelin'), []);
    await engine.close();
  });

  test('[search-t198] an upsert and a delete change what queries find', async () => {
    const engine = await open('changes');
    await engine.upsert('docs', [
      { id: 'a', title: 'Mountain cabin' },
      { id: 'b', title: 'Mountain lake' },
    ]);
    assert.equal((await ids(engine, 'mountain')).length, 2);
    await engine.upsert('docs', [{ id: 'a', title: 'Desert camp' }]);
    testMatch.same(await ids(engine, 'mountain'), ['b']);
    testMatch.same(await ids(engine, 'desert'), ['a']);
    await engine.delete('docs', ['b']);
    testMatch.same(await ids(engine, 'mountain'), []);
    testMatch.same(await ids(engine, 'lake'), []);
    await engine.close();
  });

  test('[search-t199] a new text field is indexed for the documents already there', async () => {
    const engine = await open('rebuilt');
    await engine.upsert('docs', [{ id: 'a', title: 'Harbor', summary: 'lighthouse keeper' }]);
    testMatch.same(await ids(engine, 'keeper'), []);
    await engine.ensureIndex('docs', { fields: { title: 'text', summary: 'text' } });
    testMatch.same(await ids(engine, 'keeper'), ['a']);
    await engine.close();
  });

  test('[search-t200] takes the options of FlexSearch: strict words match no prefixes', async () => {
    const engine = SearchFlex.create('strict').configure({ tokenize: 'strict' }).attach();
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    await engine.upsert('docs', [{ id: 'a', title: 'Lighthouse' }]);
    testMatch.same(await ids(engine, 'lighthouse'), ['a']);
    testMatch.same(await ids(engine, 'lighth'), []);
    assert.ok(engine.native.get('docs')?.index instanceof FlexSearch.Index);
    await engine.close();
  });

  test('[search-t201] documents are gone after close', async () => {
    const engine = await open('gone');
    await engine.upsert('docs', [{ id: 'a', title: 'x' }]);
    await engine.close();
    await engine.connect();
    assert.equal(await engine.hasIndex('docs'), false);
    await assert.rejects(engine.get('docs', ['a']), SearchQueryError);
    await engine.close();
  });

  test('[search-t202] a query on an index without text fields finds nothing', async () => {
    const engine = SearchFlex.create('textless').configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('codes', { fields: { code: 'keyword' } });
    await engine.upsert('codes', [{ id: 'a', code: 'harbor' }]);
    testMatch.same(await engine.search('codes', { query: 'harbor' }), {
      items: [],
      limit: 20,
      offset: 0,
      total: 0,
    });
    assert.equal((await engine.search('codes')).total, 1);
    await engine.close();
  });

  test('[search-t203] synonyms of a second ensureIndex apply in place; the last word stays a prefix', async () => {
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
      testMatch.same(await found('couch'), ['s2']);
      await engine.ensureIndex('rooms', {
        fields: { name: 'text' },
        synonyms: [['sofa', 'couch']],
      });
      testMatch.same(await found('couch'), ['s1', 's2']);
      testMatch.same(await found('red couch'), ['s1']);
      testMatch.same(await found('blue cou'), ['s2']);
    } finally {
      await engine.close();
    }
  });
});

describe('config', () => {
  afterEach(() => {
    searches.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[search-t204] reads SEARCH_FLEX_*', () => {
    vi.stubEnv('SEARCH_FLEX_PRESET', 'match');
    vi.stubEnv('SEARCH_FLEX_TOKENIZE', 'full');
    vi.stubEnv('SEARCH_FLEX_RESOLUTION', '5');
    vi.stubEnv('SEARCH_FLEX_RTL', 'true');
    vi.stubEnv('SEARCH_FLEX_TIMEOUT_MS', '500');
    const engine = SearchFlex.create().configure(SEARCH_FLEX_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(engine.$leyyo.options(), {
      preset: 'match',
      tokenize: 'full',
      resolution: 5,
      rtl: true,
      timeoutMs: 500,
    });
  });

  test('[search-t205] a named engine reads SEARCH_FLEX_<NAME>_*', () => {
    vi.stubEnv('SEARCH_FLEX_TOKENIZE', 'full');
    vi.stubEnv('SEARCH_FLEX_DOCS_TOKENIZE', 'strict');
    const engine = SearchFlex.create('docs').configure(SEARCH_FLEX_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(engine.$leyyo.options(), { tokenize: 'strict' });
  });

  test('[search-t206] a tokenizer FlexSearch does not know stops connect with the config error', async () => {
    vi.stubEnv('SEARCH_FLEX_TOKENIZE', 'sideways');
    const engine = SearchFlex.create().configure(SEARCH_FLEX_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await assert.rejects(engine.connect(), ConfigLoadError);
    assert.equal(engine.isConnected, false);
  });

  test('[search-t207] takes the encoder from .native(...); the options win over it', async () => {
    // tokenize is no option of .native(...); given anyway, the one of the options wins.
    const engine = SearchFlex.create('native')
      .configure({ tokenize: 'strict' })
      .native({ encoder: 'Exact', tokenize: 'full' } as never)
      .attach();
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    await engine.upsert('docs', [{ id: 'a', title: 'Lighthouse' }]);
    // strict, not full: no part of a word matches.
    assert.equal((await engine.search('docs', { query: 'Lighth' })).total, 0);
    assert.equal((await engine.search('docs', { query: 'Lighthouse' })).total, 1);
    // the encoder Exact keeps the case.
    assert.equal((await engine.search('docs', { query: 'lighthouse' })).total, 0);
    await engine.close();
  });

  test('[search-t208] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchFlexConfig)[] = [
      'preset',
      'tokenize',
      'resolution',
      'rtl',
      'timeoutMs',
    ];
    testMatch.same(
      fields.filter((f) => registry.has(SearchFlexConfig, sealed, f)),
      ['preset', 'tokenize', 'resolution', 'rtl'],
    );
  });
});

describe('en texts', () => {
  const texts = en as Record<string, Record<string, string> | undefined>;

  test('[search-t209] every value of every literal has a text', () => {
    testMatch.same(
      Object.keys(texts['leyyo.search.flex.FlexPreset'] ?? {}).sort(),
      [...FlexPresetItems].sort(),
    );
    testMatch.same(
      Object.keys(texts['leyyo.search.flex.FlexTokenize'] ?? {}).sort(),
      [...FlexTokenizeItems].sort(),
    );
  });
});
