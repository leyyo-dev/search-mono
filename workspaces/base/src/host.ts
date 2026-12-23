import {
  connections,
  type ConnectionSpec,
  logger,
  Injectable,
  type Connection,
  healthChecks,
  OnBootstrap,
  OnReady,
  OnShutdown,
  OnVerify,
  timeLimits,
  type HookCall,
} from '@leyyo/core';
import { searchAttachWatch } from './attach-watch.ts';
import { SearchUnavailableError } from './search-unavailable.error.ts';
import type { SearchBase } from './base.ts';
import { searches } from './pool.ts';

const log = logger.named('leyyo.search.SearchHost');
const DEFAULT_SHUTDOWN_MS = 10_000;

// The pool with the methods the package uses itself.

/**
 * Puts the search engines into the lifecycle: an eager engine (`.configure({ eager: true })`,
 * `SEARCH_<DRIVER>_EAGER`, `SEARCH_EAGER`, the memory engine by default) opens at bootstrap, any
 * other on its first call; all close at shutdown.
 * Every connection gets a non-critical health check, `search-<name>`, in `healthChecks` of
 * `@leyyo/core` (`UP` and idle until the engine opens), and `searchMetrics` measures the
 * operations; they run once the application has plugged a health and metrics package into the
 * core. An engine attached after `connect` ran (inside a bootstrap hook that runs after it, or
 * while the application runs) joins the same way as it is attached. Joins the application when the
 * package is imported; never call it yourself.
 */
@Injectable()
export class SearchHost {
  /** The starts of the engines attached after `connect`, not waited for yet. */
  private _late: Promise<unknown>[] = [];
  /** Whether the start still waits for the late ones (`connectLate` at `verify` has not run). */
  private _isStarting = true;

  /**
   * Attaches the setups left without `.attach()`, reads the config of every engine (a wrong config
   * stops the start, opened or not), then opens the eager ones; any other opens on its first call
   * (its driver loads its library then). A required one that fails stops the start, an optional
   * one (`.optional()`) is tried again in the background.
   */
  @OnBootstrap()
  async connect(): Promise<void> {
    searches.$leyyo.verify();
    const list = searches.list();
    // From here on an engine joins as it is attached (record-39).
    this._late = [];
    this._isStarting = true;
    searchAttachWatch.watch((d) => {
      this._startLate(d);
    });
    // Read and checked at start, also for an engine that opens later.
    list.forEach((d) => d.$leyyo.options());
    const specs = list.map((d) => this._specOf(d));
    specs.forEach((s) => connections.register(s));
    await connections.startAll(specs);
    this._registerChecks();
  }

  /**
   * Waits for the engines attached after `connect` (inside a bootstrap or a ready hook): the
   * config of each was read as it was attached, and an eager one opens then. A wrong config or an
   * eager required engine that cannot open stops the start here, as in `connect`. Runs at
   * `ready` and again at `verify`, after every ready hook; one attached later still opens on its
   * first call (an eager one at once, its failure logged as an error).
   * @throws {ConfigLoadError} and the errors of an eager engine's open.
   */
  @OnReady()
  @OnVerify()
  async connectLate(call?: HookCall): Promise<void> {
    try {
      while (this._late.length > 0) {
        const batch = this._late;
        this._late = [];
        const failed = (await Promise.allSettled(batch)).find((r) => r.status === 'rejected');
        if (failed !== undefined) {
          throw failed.reason;
        }
      }
    } finally {
      if (call?.stage !== 'ready') {
        this._isStarting = false;
      }
    }
  }

  /**
   * Brings an engine attached after `connect` into the lifecycle: known to `connections` at
   * once, so its first call opens it; its config read and an eager one opened in the background,
   * waited for by `connectLate` during the start and logged as an error after it.
   */
  private _startLate(engine: SearchBase): void {
    const spec = this._specOf(engine, false);
    connections.register(spec);
    this._registerChecks([engine]);
    const starting = Promise.resolve().then(() => {
      engine.$leyyo.options();
      return connections.start(this._specOf(engine));
    });
    if (this._isStarting) {
      // `connectLate` reads the error; this copy keeps one nobody waits for from being unhandled.
      starting.catch(() => undefined);
      this._late.push(starting);
      return;
    }
    starting.catch((e: unknown) => {
      log.error('a search engine attached after the start failed', e, {
        engine: engine.name,
        driver: engine.tech,
      });
    });
  }

  /** How `connections` opens an engine, and when (its direction, whether it is eager). */
  private _specOf(engine: SearchBase, isEager = engine.$leyyo.isEager()): ConnectionSpec {
    return {
      area: 'search',
      name: engine.name,
      open: () => engine.connect(),
      probe: () => connections.probe(engine),
      unavailable: () =>
        new SearchUnavailableError({ connection: engine.name, driver: engine.tech, op: 'down' }),
      direction: engine.direction,
      isEager,
    };
  }

  /**
   * Closes every connection; one that fails to close does not keep the others open, and its error
   * is logged.
   * One that does not close within half the hook's time (5 s when called outside the lifecycle) is
   * named in a warning with its area and connection; the others go on.
   */
  @OnShutdown()
  async close(call?: HookCall): Promise<void> {
    searchAttachWatch.unwatch();
    this._late = [];
    connections.stop('search');
    // Half the hook's time per connection: a hung one is named here before the lifecycle gives up.
    const timeoutMs = Math.max(1, Math.floor((call?.timeoutMs ?? DEFAULT_SHUTDOWN_MS) / 2));
    // A close builds nothing: a setup left without .attach() was never started.
    await Promise.all(
      searches.$leyyo.attached().map(async (connection) => {
        // A failed close may lose data (a store that writes on close); it is never silent.
        const disconnecting = Promise.resolve()
          .then(() => connection.close())
          .catch((e: unknown) => {
            log.warn('a search engine failed to close', e, { engine: connection.name });
          });
        if (await timeLimits.outlasts(disconnecting, timeoutMs)) {
          log.warn('a search engine did not close in time', {
            area: 'search',
            connection: connection.name,
            timeoutMs,
          });
        }
      }),
    );
  }

  /** A non-critical check per connection, registered once per process. */
  private _registerChecks(list: readonly SearchBase[] = searches.list()): void {
    for (const connection of list) {
      const name = `search-${connection.name}`;
      if (!healthChecks.has(name)) {
        healthChecks.register({
          name,
          critical: false,
          ...this._connectionOf(connection.name),
          check: () => connection.ping(),
        });
      }
    }
  }

  /** The state of a connection for its health check, once it was opened. */
  private _connectionOf(name: string): { connection?: Connection } {
    const connection = connections.find('search', name);
    return connection === undefined ? {} : { connection };
  }
}
