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
  drop: (engine, isDropped) => {
    (engine as FakeEngine).isDropped = isDropped;
  },
  inject: (name) => InjectSearch(name),
  infra: true,
  reset: () => {
    connections.$testReset();
    // Forgets the metrics; they are created again at their first use.
    searchMetrics.$testReset();
  },
});
