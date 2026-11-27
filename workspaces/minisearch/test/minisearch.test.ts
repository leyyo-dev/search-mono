import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { config, envSource } from '@leyyo/core';
import { SearchQueryError, searches } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing/suite';
import { SEARCH_MINISEARCH_CONFIG, SearchMinisearch } from '@leyyo/search-minisearch';
import { MiniSearch } from '@leyyo/search-minisearch/sdk';

// MiniSearch runs in the process, so the shared suite always runs.
searchSuite(2, { attach: (name) => SearchMinisearch.create(name).configure({}).attach() });

describe('MiniSearch', () => {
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

  test('[search-t244] matches the words of a query across the text fields and array items', async () => {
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

  test('[search-t245] only the last word of a query is a prefix', async () => {
    const engine = await open('prefix');
    await engine.upsert('docs', [{ id: 'a', title: 'Lighthouse keeper' }]);
    testMatch.same(await ids(engine, 'lighthouse kee'), ['a']);
    testMatch.same(await ids(engine, 'lighth keeper'), []);
    await engine.close();
  });

  test('[search-t246] an upsert and a delete change what queries find', async () => {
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

  test('[search-t247] a new text field is indexed for the documents already there', async () => {
    const engine = await open('rebuilt');
    await engine.upsert('docs', [{ id: 'a', title: 'Harbor', summary: 'lighthouse keeper' }]);
    testMatch.same(await ids(engine, 'keeper'), []);
    await engine.ensureIndex('docs', { fields: { title: 'text', summary: 'text' } });
    testMatch.same(await ids(engine, 'keeper'), ['a']);
    await engine.close();
  });

  test('[search-t248] takes the search options of MiniSearch, but always every word', async () => {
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
    testMatch.same(await ids(engine, 'mountan cabin'), ['a']);
    assert.ok(engine.native.get('docs')?.index instanceof MiniSearch);
    await engine.close();
  });

  test('[search-t249] documents are gone after close', async () => {
    const engine = await open('gone');
    await engine.upsert('docs', [{ id: 'a', title: 'x' }]);
    await engine.close();
    await engine.connect();
    assert.equal(await engine.hasIndex('docs'), false);
    await assert.rejects(engine.get('docs', ['a']), SearchQueryError);
    await engine.close();
  });

  test('[search-t250] a query on an index without text fields finds nothing', async () => {
    const engine = SearchMinisearch.create('textless').configure({}).attach();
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

  test('[search-t251] synonyms of a second ensureIndex apply in place; the last word stays a prefix', async () => {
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

  test('[search-t252] reads SEARCH_MINISEARCH_*', () => {
    vi.stubEnv('SEARCH_MINISEARCH_FUZZY', '0.2');
    vi.stubEnv('SEARCH_MINISEARCH_MAX_FUZZY', '2');
    vi.stubEnv('SEARCH_MINISEARCH_PREFIX', 'true');
    vi.stubEnv('SEARCH_MINISEARCH_TIMEOUT_MS', '500');
    const engine = SearchMinisearch.create().configure(SEARCH_MINISEARCH_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(engine.$leyyo.options(), {
      fuzzy: 0.2,
      maxFuzzy: 2,
      prefix: true,
      timeoutMs: 500,
    });
  });

  test('[search-t253] a named engine reads SEARCH_MINISEARCH_<NAME>_*', () => {
    vi.stubEnv('SEARCH_MINISEARCH_FUZZY', '0.4');
    vi.stubEnv('SEARCH_MINISEARCH_DOCS_FUZZY', '0.1');
    const engine = SearchMinisearch.create('docs').configure(SEARCH_MINISEARCH_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(engine.$leyyo.options(), { fuzzy: 0.1 });
  });

  test('[search-t254] prefix true makes every word a prefix; the options win over .native(...)', async () => {
    const engine = SearchMinisearch.create('prefix')
      .configure({ prefix: true })
      // prefix is no option of .native(...); given anyway, the one of the options wins.
      .native({ searchOptions: { prefix: false } as never })
      .attach();
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    await engine.upsert('docs', [{ id: 'a', title: 'Lighthouse keeper' }]);
    assert.equal((await engine.search('docs', { query: 'lighth keep' })).total, 1);
    await engine.close();
  });
});
