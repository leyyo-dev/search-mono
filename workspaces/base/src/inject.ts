import { builtin, registry } from '@leyyo/core';
import type { SearchBase } from './base.ts';
import { searches, type SearchBaseClass } from './pool.ts';

/** What `@InjectSearch` was given. */
interface InjectSearchOptions {
  readonly cls?: SearchBaseClass<SearchBase>;
  readonly name?: string;
}

const injectSearchDef = builtin('leyyo.search.InjectSearch', () =>
  registry.define<InjectSearchOptions>({
    fqn: 'leyyo.search.InjectSearch',
    targets: ['accessor'],
    category: 'di',
    tags: ['search'],
    replace: ({ cls, name }) => ({
      get: (): SearchBase => (cls === undefined ? searches.get(name) : searches.get(cls, name)),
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
 * bootstrap does not matter: `@InjectSearch('docs') accessor engine!: SearchBase`, typed with
 * `@InjectSearch(SearchMeili, 'docs') accessor meili!: SearchMeili`. Without a name it is
 * `main`; a missing connection, or one of another class, throws on access.
 */
export const InjectSearch = injectSearchDef.factory(
  <D extends SearchBase = SearchBase>(
    clsOrName?: SearchBaseClass<D> | string,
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
