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
  // The contract opens every connection at bootstrap: eager; `lazy` tests the open on the first
  // call (dsr.3.8), search-t364 and search-t365 what is the area's own.
  setup: (name) => FakeEngine.create(name).configure({ eager: true }),
  bare: (name) => FakeEngine.create(name),
  host: () => new SearchHost(),
  operate: (engine) => engine.ping(),
  unavailable: SearchUnavailableError,
  failOpen: (engine, isFailing) => {
    (engine as FakeEngine).failOpen = isFailing
      ? new SearchUnavailableError({ connection: engine.name, driver: engine.tech, op: 'connect' })
      : undefined;
  },
  drop: (engine, isDropped) => {
    (engine as FakeEngine).isDropped = isDropped;
  },
  inject: (name) => InjectSearch(name),
  infra: true,
  lazy: {
    setup: (name) => FakeEngine.create(name).configure({}),
    native: (engine) => engine.native,
    hold: (engine) => {
      let release = (): void => undefined;
      (engine as FakeEngine).openGate = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        release();
      };
    },
  },
  reset: () => {
    connections.$testReset();
    // Forgets the metrics; they are created again at their first use.
    searchMetrics.$testReset();
  },
});
