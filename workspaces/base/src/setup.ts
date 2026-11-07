import { attachGuard, DeveloperError } from '@leyyo/core';
import type { SearchEngine } from './engine.ts';
import { searches, type SearchPoolImpl } from './pool.ts';

// The pool with the methods the package uses itself.
const enginePool = searches as SearchPoolImpl;

/** The options of `.search(...)`, the same for every driver. */
export interface SearchOptions {
  /**
   * How long a call may take; it fails with `SearchUnavailableError` after that, while the engine
   * may still finish it.
   */
  readonly timeoutMs?: number;
}

/** Options a setup collects, by setup method; a driver adds its own methods'. */
export interface SearchSetupOptions {
  /** The options of `.search(...)`. */
  readonly search?: SearchOptions;
}

/** Creates the connection from the collected options; a driver passes a closure over its constructor. */
export type SearchFactory<D extends SearchEngine, O extends SearchSetupOptions> = (
  options: Readonly<O>,
  name: string | undefined,
) => D;

/**
 * The setup of a search engine: `.search(...)`, the driver's own method, `.attach()`. Exactly one
 * of the driver's own methods is required, when the driver names any. Each method is called at
 * most once; a setup is attached once, and one never attached stops the start.
 */
export class SearchSetup<D extends SearchEngine, O extends SearchSetupOptions> {
  private readonly _name: string | undefined;
  private readonly _create: SearchFactory<D, O>;
  private readonly _required: readonly (keyof O & string)[];
  private readonly _options: Partial<O> = {};
  private _isUsed = false;

  /**
   * Takes the name given to `create`, how the connection is made and the driver's methods of
   * which exactly one must be called (`['meili']`; none for `[]`).
   */
  constructor(
    name: string | undefined,
    create: SearchFactory<D, O>,
    required: readonly (keyof O & string)[],
  ) {
    this._name = name;
    this._create = create;
    this._required = required;
    enginePool.track(this);
  }

  /**
   * The Leyyo options, the same for every driver; optional.
   * @throws {DeveloperError} `leyyo.search.repeated-option`, `leyyo.search.attached`.
   */
  search(options: SearchOptions): this {
    return this.set('search', options);
  }

  /**
   * Creates the connection and adds it to the pool; it opens at bootstrap.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package` (`attachGuard`), `leyyo.search.missing-options`
   * without one of the driver's methods, `leyyo.search.conflicting-options` with more than one,
   * `leyyo.search.attached`, `leyyo.search.duplicate-name` and the checks of the connection.
   */
  attach(): D {
    this._assertOpen();
    const name = this._name ?? 'default';
    attachGuard.check({ kind: 'search engine', name, owner: '@leyyo/search' });
    const given = this._required.filter((k) => Object.hasOwn(this._options, k));
    if (this._required.length > 0 && given.length === 0) {
      throw new DeveloperError(
        'leyyo.search.missing-options',
        'A search setup needs the method of its driver before .attach()',
        { name, methods: this._required },
      );
    }
    if (given.length > 1) {
      throw new DeveloperError(
        'leyyo.search.conflicting-options',
        'A search setup takes only one of the methods of its driver',
        { name, methods: given },
      );
    }
    this._isUsed = true;
    const engine = this._create(this._options as O, this._name);
    enginePool.add(this, engine);
    return engine;
  }

  /**
   * Stores the options of one setup method.
   * @throws {DeveloperError} `leyyo.search.repeated-option`, `leyyo.search.attached`.
   */
  protected set<K extends keyof O>(key: K, value: O[K]): this {
    this._assertOpen();
    if (Object.hasOwn(this._options, key)) {
      throw new DeveloperError(
        'leyyo.search.repeated-option',
        `.${String(key)}() can be called once on a search setup`,
        { method: String(key) },
      );
    }
    this._options[key] = value;
    return this;
  }

  private _assertOpen(): void {
    if (this._isUsed) {
      throw new DeveloperError(
        'leyyo.search.attached',
        'This search setup is already attached; create a new one',
      );
    }
  }
}
