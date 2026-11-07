import { afterEach, describe, expect, it } from 'vitest';
import { SearchQueryError, searches } from '@leyyo/search';
import { searchSuite } from '@leyyo/search/testing';
import { OramaSearchEngine, orama } from '@leyyo/search-orama';

// Orama runs in the process, so the shared suite always runs.
searchSuite(2, { attach: (name) => OramaSearchEngine.create(name).orama({}).attach() });

describe('[3.1] Orama', () => {
  afterEach(() => {
    searches.$testReset();
  });

  /** An open engine with one index of a title and notes. */
  const open = async (name: string): Promise<OramaSearchEngine> => {
    const engine = OramaSearchEngine.create(name).orama({}).attach();
    await engine.connect();
    await engine.ensureIndex('docs', {
      fields: { title: 'text', notes: { type: 'text', isArray: true }, lang: 'keyword' },
    });
    return engine;
  };

  /** The ids a query finds, in order. */
  const ids = async (engine: OramaSearchEngine, query: string): Promise<string[]> =>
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

  it('[3.1.4] ranks by score without a sort, and takes the tolerance of Orama', async () => {
    const engine = await open('ranked');
    await engine.upsert('docs', [
      { id: 'a', title: 'A quiet harbor between hills, fields and long forgotten roads' },
      { id: 'b', title: 'Harbor harbor' },
    ]);
    expect(await ids(engine, 'harbor')).toEqual(['b', 'a']);
    expect(await ids(engine, 'harbro')).toEqual([]);
    await engine.close();
    const tolerant = OramaSearchEngine.create('tolerant').orama({ tolerance: 1 }).attach();
    await tolerant.connect();
    await tolerant.ensureIndex('docs', { fields: { title: 'text' } });
    await tolerant.upsert('docs', [{ id: 'a', title: 'Mountain' }]);
    expect(await ids(tolerant, 'mountan')).toEqual(['a']);
    await tolerant.close();
  });

  it('[3.1.5] stop words of the tokenizer drop out of the query', async () => {
    const engine = OramaSearchEngine.create('stops')
      .orama({ components: { tokenizer: { stopWords: ['the'] } } })
      .attach();
    await engine.connect();
    await engine.ensureIndex('docs', { fields: { title: 'text' } });
    await engine.upsert('docs', [
      { id: 'a', title: 'Harbor lights' },
      { id: 'b', title: 'Mountain' },
    ]);
    expect(await ids(engine, 'the harbor')).toEqual(['a']);
    expect((await engine.search('docs', { query: 'the' })).total).toBe(2);
    await engine.close();
  });

  it('[3.1.6] documents are gone after close, and the database is Orama', async () => {
    const engine = await open('gone');
    await engine.upsert('docs', [{ id: 'a', title: 'x' }]);
    expect(orama.count(engine.native.get('docs')?.db ?? orama.create({ schema: {} }))).toBe(1);
    await engine.close();
    await engine.connect();
    expect(await engine.hasIndex('docs')).toBe(false);
    await expect(engine.get('docs', ['a'])).rejects.toThrow(SearchQueryError);
    await engine.close();
  });

  it('[3.1.7] a query on an index without text fields finds nothing', async () => {
    const engine = OramaSearchEngine.create('textless').orama({}).attach();
    await engine.connect();
    await engine.ensureIndex('codes', { fields: { code: 'keyword' } });
    await engine.upsert('codes', [{ id: 'a', code: 'harbor' }]);
    expect(await engine.search('codes', { query: 'harbor' })).toEqual({ items: [], total: 0 });
    expect((await engine.search('codes')).total).toBe(1);
    await engine.close();
  });
});
