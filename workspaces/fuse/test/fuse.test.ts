import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { config, envSource } from '@leyyo/core';
import { SearchQueryError, searches } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing/suite';
import { SEARCH_FUSE_CONFIG, SearchFuse } from '@leyyo/search-fuse';
import { Fuse } from '@leyyo/search-fuse/sdk';

// Fuse.js runs in the process, so the shared suite always runs.
searchSuite(2, { attach: (name) => SearchFuse.create(name).configure({}).attach() });

describe('Fuse.js', () => {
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

  test('[search-t210] matches the words of a query across the text fields and array items', async () => {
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

  test('[search-t211] is fuzzy: a word a letter off matches, closer matches first', async () => {
    const engine = await open('fuzzy');
    await engine.upsert('docs', [
      { id: 'a', title: 'Lighthouse keeper' },
      { id: 'b', title: 'Lighthose keeper' },
      { id: 'c', title: 'Mountain cabin' },
    ]);
    testMatch.same(await ids(engine, 'lighthouse'), ['a', 'b']);
    testMatch.same(await ids(engine, 'mountan'), ['c']);
    await engine.close();
  });

  test('[search-t212] a threshold of 0 takes exact words and their parts only', async () => {
    const engine = await open('exact', 0);
    await engine.upsert('docs', [
      { id: 'a', title: 'Lighthouse keeper' },
      { id: 'b', title: 'Mountain cabin' },
    ]);
    testMatch.same(await ids(engine, 'mountan'), []);
    testMatch.same(await ids(engine, 'lighth'), ['a']);
    assert.ok(engine.native.get('docs')?.fuse instanceof Fuse);
    await engine.close();
  });

  test('[search-t213] an upsert and a delete change what queries find', async () => {
    const engine = await open('changes');
    await engine.upsert('docs', [
      { id: 'a', title: 'Mountain cabin' },
      { id: 'b', title: 'Mountain lake' },
    ]);
    testMatch.same(await ids(engine, 'mountain'), ['a', 'b']);
    await engine.upsert('docs', [{ id: 'a', title: 'Desert camp' }]);
    testMatch.same(await ids(engine, 'mountain'), ['b']);
    testMatch.same(await ids(engine, 'desert'), ['a']);
    await engine.delete('docs', ['b']);
    testMatch.same(await ids(engine, 'mountain'), []);
    testMatch.same(await ids(engine, 'lake'), []);
    await engine.close();
  });

  test('[search-t214] a new text field is searched for the documents already there', async () => {
    const engine = await open('rebuilt');
    await engine.upsert('docs', [{ id: 'a', title: 'Harbor', summary: 'lighthouse keeper' }]);
    testMatch.same(await ids(engine, 'keeper'), []);
    await engine.ensureIndex('docs', { fields: { title: 'text', summary: 'text' } });
    testMatch.same(await ids(engine, 'keeper'), ['a']);
    await engine.close();
  });

  test('[search-t215] documents are gone after close', async () => {
    const engine = await open('gone');
    await engine.upsert('docs', [{ id: 'a', title: 'x' }]);
    await engine.close();
    await engine.connect();
    assert.equal(await engine.hasIndex('docs'), false);
    await assert.rejects(engine.get('docs', ['a']), SearchQueryError);
    await engine.close();
  });

  test('[search-t216] a query on an index without text fields finds nothing', async () => {
    const engine = SearchFuse.create('textless').configure({}).attach();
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

  test('[search-t217] synonyms of a second ensureIndex apply in place; the last word stays a prefix', async () => {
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

  test('[search-t218] reads SEARCH_FUSE_*', () => {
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
    testMatch.like(engine.$leyyo.options(), {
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

  test('[search-t219] a named engine reads SEARCH_FUSE_<NAME>_*', () => {
    vi.stubEnv('SEARCH_FUSE_THRESHOLD', '0.5');
    vi.stubEnv('SEARCH_FUSE_DOCS_THRESHOLD', '0.1');
    const engine = SearchFuse.create('docs').configure(SEARCH_FUSE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(engine.$leyyo.options(), { threshold: 0.1 });
  });

  test('[search-t220] takes the options of Fuse.js from .native(...); the options win over it', async () => {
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
    assert.equal((await engine.search('docs', { query: 'lake road' })).total, 2);
    // threshold 0: a word a letter off does not match.
    assert.equal((await engine.search('docs', { query: 'mountan' })).total, 0);
    await engine.close();
  });
});
