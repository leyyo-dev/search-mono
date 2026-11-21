import { DeveloperError, type HookTransport, type HookAddOptions, testResets } from '@leyyo/core';
import { SEARCH_DEFAULT_NAME, type SearchBase } from './base.ts';
import { searchHooks, type SearchHook } from './hooks.ts';

/**
 * A class of search engines, abstract ones included. Only its prototype and name are needed, so
 * classes with a protected constructor (every driver) fit too.
 */
export interface SearchBaseClass<D extends SearchBase> {
  /** The prototype every connection of the class has. */
  readonly prototype: D;
  /** The class name, for messages. */
  readonly name: string;
}

/** The search engines of the process, by name. */
export interface SearchPool {
  /**
   * The connection of the name (`main` when none is given).
   * @throws {DeveloperError} `leyyo.search.not-found` when there is none.
   */
  get(name?: string): SearchBase;
  /**
   * The connection of the name, typed by its class (`main` when no name is given).
   * @throws {DeveloperError} `leyyo.search.not-found` when there is none, `leyyo.search.wrong-class`
   * when it is of another class.
   */
  get<D extends SearchBase>(cls: SearchBaseClass<D>, name?: string): D;
  /** The connection of the name, or `undefined`. */
  find(name?: string): SearchBase | undefined;
  /** Every connection, in the order they were attached. */
  list(): SearchBase[];
  /**
   * Attaches a hook (`docs/hooks.md` of leyyo/common-mono): a `SearchHook`, or a transport whose
   * `send` takes `search.opened` and `search.closed`. Every hook gets every event; secrets of the
   * driver's config go out as digests made with `options.digestKey`, else they are left out.
   * It reaches every connection without hooks of its own (`.hook(...)` of its setup); with
   * `options.override` also those, and their own hooks are skipped then. Only the application
   * attaches.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package`.
   */
  hook(hook: SearchHook | HookTransport, options?: HookAddOptions): void;
  /** Only for tests: forgets every connection, setup and hook without closing them. */
  $testReset(): void;
  /**
   * Members only leyyo packages use.
   * @internal
   */
  readonly $leyyo: SearchPoolLeyyo;
}

/**
 * The members of `SearchPool` only leyyo packages use: its `$leyyo` view.
 * @internal
 */
interface SearchPoolLeyyo {
  /** Remembers a setup until it is attached. */
  track(setup: object): void;

  /** Forgets a setup that was built outside the pool (`SearchSetup.$leyyo.build()`). */
  untrack(setup: object): void;

  /**
   * Adds an attached connection.
   * @throws {DeveloperError} `leyyo.search.duplicate-name`.
   */
  add(setup: object, engine: SearchBase): void;

  /**
   * Attaches every setup left without `.attach()`, in the order they were created; the host calls
   * it before it opens the connections.
   */
  verify(): void;
}

/** The pool with the methods the package uses itself; not exported from the package. */
class SearchPoolImpl implements SearchPool {
  private _view: SearchPoolLeyyo | undefined;

  /**
   * Members only leyyo packages use.
   * @internal
   */
  get $leyyo(): SearchPoolLeyyo {
    this._view ??= {
      track: (setup) => {
        this._track(setup);
      },
      untrack: (setup) => {
        this._untrack(setup);
      },
      add: (setup, engine) => {
        this._add(setup, engine);
      },
      verify: () => {
        this._verify();
      },
    };
    return this._view;
  }

  private readonly _engines = new Map<string, SearchBase>();
  private readonly _pending = new Set<object>();

  /** The connection of the name. */
  get(name?: string): SearchBase;
  /** The connection of the name, typed by its class. */
  get<D extends SearchBase>(cls: SearchBaseClass<D>, name?: string): D;
  get<D extends SearchBase>(
    clsOrName?: string | SearchBaseClass<D>,
    name?: string,
  ): SearchBase | D {
    const cls = typeof clsOrName === 'string' ? undefined : clsOrName;
    const given = (typeof clsOrName === 'string' ? clsOrName : name) ?? SEARCH_DEFAULT_NAME;
    const found = this._engines.get(given);
    if (found === undefined) {
      throw new DeveloperError('leyyo.search.not-found', 'No search engine of this name', {
        name: given,
        hint: 'Only the engines of setups made in the application are in the pool, under the name given to the setup (main without one).',
        fix: `Create the engine's setup with this name, e.g. SearchMeili.named('${given}').configure(SEARCH_MEILI_CONFIG), or ask for a name that was given.`,
      });
    }
    if (cls !== undefined && !Object.prototype.isPrototypeOf.call(cls.prototype, found)) {
      throw new DeveloperError(
        'leyyo.search.wrong-class',
        'The search engine of this name is of another class',
        {
          name: given,
          expected: cls.name,
          actual: found.constructor.name,
          hint: 'A name belongs to one engine; asking for it with a class checks that the engine is of that class.',
          fix: `Ask with the engine's own class, searches.get(${found.constructor.name}, '${given}'), or with SearchBase; or use the name of the ${cls.name} engine.`,
        },
      );
    }
    return found;
  }

  find(name = SEARCH_DEFAULT_NAME): SearchBase | undefined {
    return this._engines.get(name);
  }

  list(): SearchBase[] {
    return [...this._engines.values()];
  }

  hook(hook: SearchHook | HookTransport, options?: HookAddOptions): void {
    searchHooks.add(hook, options);
  }

  $testReset(): void {
    this._engines.clear();
    this._pending.clear();
    searchHooks.$testReset();
  }

  /** Remembers a setup until it is attached. */
  private _track(setup: object): void {
    this._pending.add(setup);
  }

  /** Forgets a setup that was built outside the pool (`SearchSetup.$leyyo.build()`). */
  private _untrack(setup: object): void {
    this._pending.delete(setup);
  }

  /**
   * Adds an attached connection.
   * @throws {DeveloperError} `leyyo.search.duplicate-name`.
   */
  private _add(setup: object, engine: SearchBase): void {
    this._pending.delete(setup);
    if (this._engines.has(engine.name)) {
      throw new DeveloperError(
        'leyyo.search.duplicate-name',
        'A search engine of this name is already attached',
        {
          name: engine.name,
          hint: 'Engines are looked up and injected by name, so every name is attached once.',
          fix: `Give the other setup another name: ${engine.constructor.name}.named('other-name').configure(...); a setup without a name is main.`,
        },
      );
    }
    this._engines.set(engine.name, engine);
  }

  /**
   * Attaches every setup left without `.attach()`, in the order they were created; the host calls
   * it before it opens the connections.
   */
  private _verify(): void {
    for (const setup of [...this._pending]) {
      (setup as { attach(): unknown }).attach();
    }
  }
}

/** The search engines of the process: `searches.get('reports')`. */
export const searches: SearchPool = new SearchPoolImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.search.searches', () => {
  searches.$testReset();
});
