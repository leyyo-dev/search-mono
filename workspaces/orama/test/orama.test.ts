import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { config, envSource, registry, Sealed } from '@leyyo/core';
import { SearchEngineError, SearchQueryError, searches } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing/suite';
import { SEARCH_ORAMA_CONFIG, SearchOrama, SearchOramaConfig } from '@leyyo/search-orama';
import { orama } from '@leyyo/search-orama/sdk';

// Orama runs in the process, so the shared suite always runs.
searchSuite(2, { attach: (name) => SearchOrama.create(name).configure({}).attach() });

describe('Orama', () => {
  afterEach(() => {
    searches.$testReset();
  });

  /** An open engine with one index of a title and notes. */
  const open = async (name: string): Promise<SearchOrama> => {
    const engine = SearchOrama.create(name).configure({}).attach();
    await engine.connect();
    await engine.ensureIndex('docs', {
      fields: { title: 'text', notes: { type: 'text', isArray: true }, lang: 'keyword' },
    });
    return engine;
  };

  /** The ids a query finds, in order. */
  const ids = async (engine: SearchOrama, query: string): Promise<string[]> =>
    (await engine.search('docs', { query })).items.map((d) => d.id);

  test('[search-t278] matches the words of a query across the text fields and array items', async () => {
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

  test('[search-t279] an upsert and a delete change what queries find', async () => {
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

  test('[search-t280] a new text field is indexed for the documents already there', async () => {
    const engine = await open('rebuilt');
    await engine.upsert('docs', [{ id: 'a', title: 'Harbor', summary: 'lighthouse keeper' }]);
    testMatch.same(await ids(engine, 'keeper'), []);
    await engine.ensureIndex('docs', { fields: { title: 'text', summary: 'text' } });
    testMatch.same(await ids(engine, 'keeper'), ['a']);
    await engine.close();
  });

  test('[search-t281] ranks by score without a sort, and takes the tolerance of Orama', async () => {
    const engine = await open('ranked');
    await engine.upsert('docs', [
      { id: 'a', title: 'A quiet harbor between hills, fields and long forgotten roads' },
      { id: 'b', title: 'Harbor harbor' },
    ]);
    testMatch.same(await ids(engine, 'harbor'), ['b', 'a']);
    testMatch.same(await ids(engine, 'harbro'), []);
    await engine.close();
    const tolerant = SearchOrama.create('tolerant').configure({ tolerance: 1 }).attach();
    await tolerant.connect();
    await tolerant.ensureIndex('docs', { fields: { title: 'text' } });
    await tolerant.upsert('docs', [{ id: 'a', title: 'Mountain' }]);
    testMatch.same(await ids(tolerant, 'mountan'), ['a']);
    await tolerant.close();
  });

  test('[search-t282] stop words of the tokenizer drop out of the query', async () => {
    const engine = SearchOrama.create('stops')
      .configure({})
      .native({ components: { tokenizer: { stopWords: ['the'] } } })
      .attach();
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    await engine.upsert('docs', [
      { id: 'a', title: 'Harbor lights' },
      { id: 'b', title: 'Mountain' },
    ]);
    testMatch.same(await ids(engine, 'the harbor'), ['a']);
    assert.equal((await engine.search('docs', { query: 'the' })).total, 2);
    await engine.close();
  });

  test('[search-t283] documents are gone after close, and the database is Orama', async () => {
    const engine = await open('gone');
    await engine.upsert('docs', [{ id: 'a', title: 'x' }]);
    assert.equal(orama.count(engine.native.get('docs')?.db ?? orama.create({ schema: {} })), 1);
    await engine.close();
    await engine.connect();
    assert.equal(await engine.hasIndex('docs'), false);
    await assert.rejects(engine.get('docs', ['a']), SearchQueryError);
    await engine.close();
  });

  test('[search-t284] a query on an index without text fields finds nothing', async () => {
    const engine = SearchOrama.create('textless').configure({}).attach();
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

  test('[search-t285] synonyms of a second ensureIndex apply in place; the last word stays a prefix', async () => {
    const engine = SearchOrama.create('same').configure({}).attach();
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

  test('[search-t286] reads SEARCH_ORAMA_*', () => {
    vi.stubEnv('SEARCH_ORAMA_LANGUAGE', 'turkish');
    vi.stubEnv('SEARCH_ORAMA_TOLERANCE', '1');
    vi.stubEnv('SEARCH_ORAMA_TIMEOUT_MS', '500');
    const engine = SearchOrama.create().configure(SEARCH_ORAMA_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(engine.$leyyo.options(), {
      language: 'turkish',
      tolerance: 1,
      timeoutMs: 500,
    });
  });

  test('[search-t287] a named engine reads SEARCH_ORAMA_<NAME>_*', () => {
    vi.stubEnv('SEARCH_ORAMA_TOLERANCE', '2');
    vi.stubEnv('SEARCH_ORAMA_DOCS_TOLERANCE', '1');
    const engine = SearchOrama.create('docs').configure(SEARCH_ORAMA_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(engine.$leyyo.options(), { tolerance: 1 });
  });

  test('[search-t288] a language Orama does not know stops connect', async () => {
    const engine = SearchOrama.create('klingon').configure({ language: 'klingon' }).attach();
    await assert.rejects(engine.connect(), SearchEngineError);
    assert.equal(engine.isConnected, false);
  });

  test('[search-t289] the tolerance of the options wins over one of .native(...)', async () => {
    const engine = SearchOrama.create('native')
      .configure({ tolerance: 0 })
      // tolerance is no option of .native(...); given anyway, the one of the options wins.
      .native({ tolerance: 2 } as never)
      .attach();
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    await engine.upsert('docs', [{ id: 'a', title: 'Mountain' }]);
    assert.equal((await engine.search('docs', { query: 'mountan' })).total, 0);
    await engine.close();
  });

  test('[search-t290] the connection fields are sealed (dsr.9.1), the tuning ones are not', () => {
    const sealed = registry.get(Sealed);
    const fields: (keyof SearchOramaConfig)[] = ['language', 'tolerance', 'timeoutMs'];
    testMatch.same(
      fields.filter((f) => registry.has(SearchOramaConfig, sealed, f)),
      ['language'],
    );
  });
});
