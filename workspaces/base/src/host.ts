import {
  connections,
  logger,
  Injectable,
  type Connection,
  healthChecks,
  OnBootstrap,
  OnShutdown,
} from '@leyyo/core';
import { SearchUnavailableError } from './search-unavailable.error.ts';
import { searches, type SearchPoolImpl } from './pool.ts';

const log = logger.named('leyyo.search.SearchHost');

// The pool with the methods the package uses itself.
const enginePool = searches as SearchPoolImpl;

/**
 * Puts the search engines into the lifecycle: they open at bootstrap and close at shutdown.
 * Every connection gets a non-critical health check, `search-<name>`, in `healthChecks` of
 * `@leyyo/core`, and `searchMetrics` measures the operations; they run once the application has
 * plugged a health and metrics package into the core. Joins the application when the
 * package is imported; never call it yourself.
 */
@Injectable()
export class SearchHost {
  /**
   * Attaches the setups left without `.attach()`, then opens every connection; a required one that
   * fails stops the start, an optional one (`.optional()`) is tried again in the background.
   */
  @OnBootstrap()
  async connect(): Promise<void> {
    enginePool.verify();
    await Promise.all(
      enginePool.list().map((d) =>
        connections.open({
          area: 'search',
          name: d.name,
          open: () => d.connect(),
          probe: () => (d.isConnected ? d.ping() : d.connect()),
          unavailable: () => new SearchUnavailableError({ engine: d.name, op: 'down' }),
        }),
      ),
    );
    this._registerChecks();
  }

  /**
   * Closes every connection; one that fails to close does not keep the others open, and its error
   * is logged.
   */
  @OnShutdown()
  async close(): Promise<void> {
    connections.stop('search');
    const list = enginePool.list();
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
    for (const connection of enginePool.list()) {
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
