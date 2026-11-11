import {
  attachGuard,
  connections,
  DeveloperError,
  HookSet,
  sourceSettings,
  type ConfigClass,
  type ConfigRef,
  type HookTransport,
  type TransportHookOptions,
} from '@leyyo/core';
import { SEARCH_DEFAULT_NAME, type SearchBase, type SearchSettings } from './base.ts';
import type { SearchHook } from './hooks.ts';
import { searches, type SearchPoolImpl } from './pool.ts';

// The pool with the methods the package uses itself.
const enginePool = searches as SearchPoolImpl;

/**
 * Creates a search engine from where its settings come from, its name, `.native(...)` and its
 * own hooks (`.hook(...)`), which the driver passes on to `SearchBase`.
 */
export type SearchFactory<D extends SearchBase, O extends object, C extends object, L> = (
  settings: SearchSettings<O, C>,
  name: string,
  native: L | undefined,
  hooks: HookSet<SearchHook> | undefined,
) => D;

/**
 * What only the packages of leyyo use of a setup (`nam.1.6`).
 * @internal
 */
export interface SearchSetupLeyyo<D extends SearchBase> {
  /**
   * Creates the connection without adding it to the pool, for a package that owns it: no
   * `attachGuard`, no name in `searches`; the package opens and closes it.
   * @throws {DeveloperError} `leyyo.search.missing-options`, `leyyo.search.no-config`,
   * `leyyo.search.attached`.
   */
  build(): D;
}

/**
 * The setup of a search engine: `.configure(...)` (required), `.native(...)` (optional),
 * `.hook(...)` (optional), `.attach()`. Each method but `.hook(...)` is called at most once; a setup is attached once; one left without `.attach()` is
 * attached at the start. `L` is the type of the library's own options.
 */
export class SearchSetup<D extends SearchBase, O extends object, C extends object = O, L = never> {
  private readonly _name: string;
  private readonly _create: SearchFactory<D, O, C, L>;
  private readonly _own: ConfigClass<C> | undefined;
  private _given: { readonly value: O | ConfigRef<C> } | undefined;
  private _native: { readonly value: L } | undefined;
  private _hooks: HookSet<SearchHook> | undefined;
  private _isUsed = false;
  private _isOptional = false;
  private _leyyo: SearchSetupLeyyo<D> | undefined;

  /**
   * Takes the name given to `create`, how the connection is made and the driver's own config class
   * (none for a driver without one).
   */
  constructor(
    name: string | undefined,
    create: SearchFactory<D, O, C, L>,
    own: ConfigClass<C> | undefined,
  ) {
    this._name = name ?? SEARCH_DEFAULT_NAME;
    this._create = create;
    this._own = own;
    attachGuard.check({
      kind: 'search engine',
      name: this._name,
      owner: '@leyyo/search',
      skipCreator: true,
    });
    enginePool.track(this);
  }

  /**
   * The settings of the connection: its options (`{ url, apiKey }`), or its config, read
   * at bootstrap from the environment and the config files: the FQN token (`SEARCH_MEILI_CONFIG`),
   * the config class, or an arrow returning it. A connection named other than `main` reads
   * `<PREFIX>_<NAME>_*` (`SEARCH_MEILI_PRODUCTS_URL`).
   * @throws {DeveloperError} `leyyo.search.repeated-option`, `leyyo.search.attached`.
   */
  configure(value: O | ConfigRef<C>): this {
    this._assertOpen();
    this._assertOnce(this._given, 'configure');
    this._given = { value };
    return this;
  }

  /**
   * The library's own options, which no environment variable carries (TLS objects, credential objects,
   * timeouts of the client). Leyyo's own settings win over them; the driver says which.
   * @throws {DeveloperError} `leyyo.search.repeated-option`, `leyyo.search.attached`.
   */
  native(options: L): this {
    this._assertOpen();
    this._assertOnce(this._native, 'native');
    this._native = { value: options };
    return this;
  }

  /**
   * Makes the connection optional: the application starts without it. When it cannot open, it is
   * logged once as down and tried again in the background; its operations fail at once with
   * `SearchUnavailableError` until it is back. Every connection is required otherwise.
   * @throws {DeveloperError} `leyyo.search.repeated-option`, `leyyo.search.attached`.
   */
  optional(): this {
    this._assertOpen();
    this._assertOnce(this._isOptional ? true : undefined, 'optional');
    this._isOptional = true;
    connections.markOptional('search', this._name);
    return this;
  }

  /**
   * Attaches a hook of this connection only (`docs/hooks.md` of leyyo/common-mono, section 1.1):
   * a `SearchHook`, or a transport whose `send` takes `search.opened` and `search.closed`. The only setup
   * method that may be called several times; each call adds a hook. A connection with hooks of its
   * own sends its events only to them, not to the defaults (`sourceHooks.hook` of `@leyyo/core`,
   * `searches.hook`), unless a default was attached with `override`. Only the application attaches.
   * @throws {DeveloperError} `leyyo.search.attached`, `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package`.
   */
  hook(value: SearchHook | HookTransport, options?: TransportHookOptions): this {
    this._assertOpen();
    const hooks = this._hooks ?? new HookSet<SearchHook>('search', '@leyyo/search');
    hooks.add(value, options);
    this._hooks = hooks;
    return this;
  }

  /**
   * Creates the connection and adds it to the pool; it opens at bootstrap.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package` (`attachGuard`), `leyyo.search.missing-options` without
   * `.configure(...)`, `leyyo.search.no-config`, `leyyo.search.attached`,
   * `leyyo.search.duplicate-name` and the checks of the connection.
   */
  attach(): D {
    this._assertOpen();
    attachGuard.check({
      kind: 'search engine',
      name: this._name,
      owner: '@leyyo/search',
    });
    const engine = this._build();
    enginePool.add(this, engine);
    return engine;
  }

  /**
   * The view of the setup for the packages of leyyo.
   * @internal
   */
  get $leyyo(): SearchSetupLeyyo<D> {
    this._leyyo ??= {
      build: () => {
        this._assertOpen();
        const engine = this._build();
        enginePool.untrack(this);
        return engine;
      },
    };
    return this._leyyo;
  }

  /** Creates the connection from what the setup was given. */
  private _build(): D {
    if (this._given === undefined) {
      throw new DeveloperError(
        'leyyo.search.missing-options',
        'A search setup needs .configure(...) before .attach()',
        {
          name: this._name,
          method: 'configure',
          hint: 'An engine is built from its settings: the options themselves or the config section read at bootstrap.',
          fix: `Configure the "${this._name}" setup before it is attached: .configure({ url, apiKey }) or .configure(SEARCH_MEILI_CONFIG) (the FQN of the driver's config).\nOr start with the static form: SearchMeili.named('${this._name}').configure(...).`,
        },
      );
    }
    this._isUsed = true;
    const settings = sourceSettings.of(
      this._given.value,
      this._own,
      { area: 'search', name: this._name },
      SEARCH_DEFAULT_NAME,
    );
    return this._create(settings, this._name, this._native?.value, this._hooks);
  }

  private _assertOnce(value: unknown, method: string): void {
    if (value !== undefined) {
      throw new DeveloperError(
        'leyyo.search.repeated-option',
        `.${method}() can be called once on a search setup`,
        {
          method,
          hint: 'Each setup method sets one group of options; a second call would silently replace the first.',
          fix: `Pass everything in one .${method}(...) call on the "${this._name}" setup; for a second engine create another setup with another name.`,
        },
      );
    }
  }

  private _assertOpen(): void {
    if (this._isUsed) {
      throw new DeveloperError(
        'leyyo.search.attached',
        'This search setup is already attached; create a new one',
        {
          hint: 'A setup builds its engine once, at .attach() or at bootstrap; changing it afterwards would not reach the engine.',
          fix: `Call .configure(...), .native(...) and .hook(...) before .attach() on the "${this._name}" setup; for another engine create a new setup, e.g. SearchMeili.named('other-name').configure(...).`,
        },
      );
    }
  }
}
