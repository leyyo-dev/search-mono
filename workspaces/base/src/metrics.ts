import { metricFactory, testResets, type MetricCounter, type MetricHistogram } from '@leyyo/core';

/** How an operation ended. */
export type OperationResult = 'ok' | 'error';

/**
 * The Prometheus metrics of the search engines, created through `metricFactory` of `@leyyo/core`
 * at their first use. Nothing is measured until the application plugs a metrics package into the
 * core.
 */
export interface SearchMetrics {
  /**
   * Counts an operation of a connection (`search`, `upsert`, `get`, `ping`, ...) and how long it
   * took.
   */
  measured(connection: string, op: string, result: OperationResult, seconds: number): void;
  /** Only for tests: forgets the metrics, so they are created again at their next use. */
  $testReset(): void;
}

class SearchMetricsImpl implements SearchMetrics {
  private _operations: MetricCounter | undefined;
  private _duration: MetricHistogram | undefined;

  measured(connection: string, op: string, result: OperationResult, seconds: number): void {
    this._operations ??= metricFactory.createCounter({
      name: 'search_operations_total',
      help: 'Operations of a search engine, by how they ended',
      labelNames: ['connection', 'op', 'result'],
    });
    this._duration ??= metricFactory.createHistogram({
      name: 'search_operation_duration_seconds',
      help: 'How long an operation of a search engine took',
      labelNames: ['connection', 'op'],
    });
    this._operations.inc({ connection, op, result });
    this._duration.observe({ connection, op }, seconds);
  }

  $testReset(): void {
    this._operations = undefined;
    this._duration = undefined;
  }
}

/** The metrics of the search engines of the process. */
export const searchMetrics: SearchMetrics = new SearchMetricsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.search.metrics', () => {
  searchMetrics.$testReset();
});
