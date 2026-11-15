import {
  connections,
  logger,
  Injectable,
  type Connection,
  OnBootstrap,
  OnShutdown,
  packageGuard,
} from '@leyyo/core';
import { SearchUnavailableError } from './search-unavailable.error.ts';
import { searchMetrics } from './metrics.ts';
import { searches, type SearchPoolImpl } from './pool.ts';

const log = logger.named('leyyo.search');

// The pool with the methods the package uses itself.
const enginePool = searches as SearchPoolImpl;

/**
 * Puts the search engines into the lifecycle: they open at bootstrap and close at shutdown.
 * When the application has imported `@leyyo/app-infra`, every connection gets a non-critical
 * health check, `search-<name>`, and `searchMetrics` measures the operations. Joins the application when the package is imported; never
 * call it yourself.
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
    await this._attachInfra();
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
        log.error('a search engine failed to close', r.reason, { engine: list[index]?.name });
      }
    });
  }

  /**
   * A check per connection and the metrics of `searchMetrics`, when the application has imported `@leyyo/app-infra`; it is never
   * loaded from here, so an application without it gets no infra endpoints.
   */
  private async _attachInfra(): Promise<void> {
    if (!packageGuard.has('@leyyo/app-infra')) {
      return;
    }
    const infra = await import('@leyyo/app-infra');
    searchMetrics.attach(infra.metrics);
    for (const connection of enginePool.list()) {
      const name = `search-${connection.name}`;
      if (!enginePool.checked.has(name)) {
        infra.health.register({
          name,
          critical: false,
          ...this._connectionOf(connection.name),
          check: () => connection.ping(),
        });
        enginePool.checked.add(name);
      }
    }
  }

  /** The state of a connection for its health check, once it was opened. */
  private _connectionOf(name: string): { connection?: Connection } {
    const connection = connections.find('search', name);
    return connection === undefined ? {} : { connection };
  }
}
