import '@leyyo/app-infra';
import { health, metrics, MetricsService } from '@leyyo/app-infra';
import { connections } from '@leyyo/core';
import {
  InjectSearch,
  SearchHost,
  searches,
  searchMetrics,
  SearchUnavailableError,
} from '@leyyo/search';
import { dataSourceContractSuite } from '@leyyo/test/vitest';
import { FakeEngine } from './fake.ts';

// The contract of the area (the leyyo `dsr` rule), through the fake engine.
dataSourceContractSuite(10, {
  area: 'search',
  tech: 'fake',
  pool: searches,
  setup: (name) => FakeEngine.create(name).configure({}),
  bare: (name) => FakeEngine.create(name),
  host: () => new SearchHost(),
  operate: (engine) => engine.ping(),
  unavailable: SearchUnavailableError,
  failOpen: (engine, isFailing) => {
    (engine as FakeEngine).failOpen = isFailing
      ? new SearchUnavailableError({ engine: engine.name, op: 'connect' })
      : undefined;
  },
  health,
  inject: (name) => InjectSearch(name),
  metrics: {
    service: () => new MetricsService(),
    attach: (service) => {
      searchMetrics.attach(service);
    },
    render: (service) => service.render(),
  },
  reset: () => {
    connections.$testReset();
    health.$testReset();
    // The host attaches the metrics to infra's shared service, which keeps their names.
    metrics.registry.clear();
    searchMetrics.$testReset();
  },
});
