import {
  connections,
  type ConnectionSpec,
  logger,
  Injectable,
  type Connection,
  healthChecks,
  OnBootstrap,
  OnShutdown,
} from '@leyyo/core';
import { SearchUnavailableError } from './search-unavailable.error.ts';
import type { SearchBase } from './base.ts';
import { searches } from './pool.ts';

const log = logger.named('leyyo.search.SearchHost');

// The pool with the methods the package uses itself.

/**
 * Puts the search engines into the lifecycle: an eager engine (`.configure({ eager: true })`,
 * `SEARCH_<DRIVER>_EAGER`, `SEARCH_EAGER`, the memory engine by default) opens at bootstrap, any
 * other on its first call; all close at shutdown.
 * Every connection gets a non-critical health check, `search-<name>`, in `healthChecks` of
 * `@leyyo/core` (`UP` and idle until the engine opens), and `searchMetrics` measures the
 * operations; they run once the application has plugged a health and metrics package into the
 * core. Joins the application when the package is imported; never call it yourself.
 */
@Injectable()
export class SearchHost {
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
    // Read and checked at start, also for an engine that opens later.
    list.forEach((d) => d.$leyyo.options());
    const specs = list.map((d) => this._specOf(d));
    specs.forEach((s) => connections.register(s));
    await Promise.all(specs.map((s) => connections.start(s)));
    this._registerChecks();
  }

  /** How `connections` opens an engine, and when (its direction, whether it is eager). */
  private _specOf(engine: SearchBase): ConnectionSpec {
    return {
      area: 'search',
      name: engine.name,
      open: () => engine.connect(),
      probe: () => connections.probe(engine),
      unavailable: () => new SearchUnavailableError({ engine: engine.name, op: 'down' }),
      direction: engine.direction,
      isEager: engine.$leyyo.isEager(),
    };
  }

  /**
   * Closes every connection; one that fails to close does not keep the others open, and its error
   * is logged.
   */
  @OnShutdown()
  async close(): Promise<void> {
    connections.stop('search');
    const list = searches.list();
    const results = await Promise.allSettled(list.map((d) => d.close()));
    // A failed close may lose data (a store that writes on close); it is never silent.
    results.forEach((r, index) => {
      if (r.status === 'rejected') {
        log.warn('a search engine failed to close', r.reason, { engine: list[index]?.name });
      }
    });
  }

  /** A non-critical check per connection, registered once per process. */
  private _registerChecks(): void {
    for (const connection of searches.list()) {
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
