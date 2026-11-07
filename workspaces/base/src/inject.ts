import { builtin, registry } from '@leyyo/core';
import type { SearchEngine } from './engine.ts';
import { searches, type SearchEngineClass } from './pool.ts';

/** What `@InjectSearch` was given. */
interface InjectSearchOptions {
  readonly cls?: SearchEngineClass<SearchEngine>;
  readonly name?: string;
}

const injectSearchDef = builtin('leyyo.search.InjectSearch', () =>
  registry.define<InjectSearchOptions>({
    fqn: 'leyyo.search.InjectSearch',
    targets: ['accessor'],
    category: 'di',
    tags: ['search'],
    replace: ({ cls, name }) => ({
      get: (): SearchEngine => (cls === undefined ? searches.get(name) : searches.get(cls, name)),
    }),
  }),
);

/** The accessor decorator of `@InjectSearch`. */
type SearchAccessorDecorator<T> = <This>(
  target: ClassAccessorDecoratorTarget<This, T>,
  context: ClassAccessorDecoratorContext<This, T>,
) => ClassAccessorDecoratorResult<This, T>;

/**
 * Injects a search engine of the pool, read on every access, so the order of setup and
 * bootstrap does not matter: `@InjectSearch('docs') accessor engine!: SearchEngine`, typed with
 * `@InjectSearch(MeiliSearchEngine, 'docs') accessor meili!: MeiliSearchEngine`. Without a name it is
 * `default`; a missing connection, or one of another class, throws on access.
 */
export const InjectSearch = injectSearchDef.factory(
  <D extends SearchEngine = SearchEngine>(
    clsOrName?: SearchEngineClass<D> | string,
    name?: string,
  ): SearchAccessorDecorator<D> => {
    const options: InjectSearchOptions =
      typeof clsOrName === 'string'
        ? { name: clsOrName }
        : clsOrName === undefined
          ? {}
          : { cls: clsOrName, ...(name === undefined ? {} : { name }) };
    return injectSearchDef.decorate(options) as unknown as SearchAccessorDecorator<D>;
  },
);
