import {
  dataSourcePools,
  DeveloperError,
  type DataSourceClass,
  type DataSourcePool,
} from '@leyyo/core';
import { searchAttachWatch } from './attach-watch.ts';
import type { SearchBase } from './base.ts';
import { searchHooks, type SearchHook } from './hooks.ts';

/**
 * A class of search engines, abstract ones included. Only its prototype and name are needed, so
 * classes with a protected constructor (every driver) fit too.
 */
export type SearchBaseClass<D extends SearchBase> = DataSourceClass<D>;

/**
 * The search engines of the process, by name: the pool of `@leyyo/core`.
 * A read attaches the setups left without `.attach()` first.
 */
export type SearchPool = DataSourcePool<SearchBase, SearchHook>;

/** The search engines of the process: `searches.get('reports')`. */
export const searches: SearchPool = dataSourcePools.create<SearchBase, SearchHook>({
  hooks: searchHooks,
  resetKey: 'leyyo.search.searches',
  // One attached after the host started joins the lifecycle too (record-39).
  onAdd: (engine) => {
    searchAttachWatch.added(engine);
  },
  errors: {
    notFound: (name) =>
      new DeveloperError('leyyo.search.not-found', 'No search engine of this name', {
        name,
        hint: 'Only the engines of setups made in the application are in the pool, under the name name to the setup (main without one).',
        fix: `Create the engine's setup with this name, e.g. SearchMeili.named('${name}').configure(SEARCH_MEILI_CONFIG), or ask for a name that was name.`,
      }),
    wrongClass: (name, expected, found) =>
      new DeveloperError(
        'leyyo.search.wrong-class',
        'The search engine of this name is of another class',
        {
          name,
          expected,
          actual: found.constructor.name,
          hint: 'A name belongs to one engine; asking for it with a class checks that the engine is of that class.',
          fix: `Ask with the engine's own class, searches.get(${found.constructor.name}, '${name}'), or with SearchBase; or use the name of the ${expected} engine.`,
        },
      ),
    duplicateName: (engine) =>
      new DeveloperError(
        'leyyo.search.duplicate-name',
        'A search engine of this name is already attached',
        {
          name: engine.name,
          hint: 'Engines are looked up and injected by name, so every name is attached once.',
          fix: `Give the other setup another name: ${engine.constructor.name}.named('other-name').configure(...); a setup without a name is main.`,
        },
      ),
  },
});
