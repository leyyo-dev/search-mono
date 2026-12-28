import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  config,
  logger,
  connections,
  developerWarnings,
  Injectable,
  Logger,
  OnBootstrap,
  OnReady,
  tasks,
  type DeveloperError,
  type HookSet,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  SearchHost,
  SearchUnavailableError,
  searches,
  type SearchBase,
  type SearchHook,
  type SearchOptions,
  type SearchSettings,
} from '@leyyo/search';
import { SearchMemory, SearchMemorySetup } from '@leyyo/search/testing';
import { locks } from '@leyyo/lock';
import { fakeLockClock } from '@leyyo/lock-testing';
import { MigrateLeaseLostError } from '@leyyo/migrate';
import {
  SEARCH_MIGRATE_HISTORY_KEY,
  SEARCH_MIGRATE_INDEX,
  searchMigrate,
  searchMigrations,
  SearchMigrateHost,
  SearchMigrateTarget,
  SearchSeedHost,
  searchSeeds,
} from '@leyyo/search-migrate';

/** A memory engine without records, as Meilisearch or Typesense are. */
class PlainMemory extends SearchMemory {
  protected override readonly keepsRecordsInProcess: boolean = false;

  static override create(name?: string): SearchMemorySetup {
    return new SearchMemorySetup(
      name,
      (settings, n, _library, hooks) => new PlainMemory(n, settings, hooks),
      undefined,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchOptions, SearchOptions>,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super(name, settings, hooks);
  }
}

/** An open memory engine: the catalog search of Velo. */
async function catalog(name?: string, plain = false): Promise<SearchBase> {
  const engine = (plain ? PlainMemory : SearchMemory).create(name).configure({}).attach();
  await engine.connect();
  return engine;
}

/** A migration that makes the products index and notes it ran. */
function productsMigration(ran: string[], version = 1): void {
  searchMigrations.define({
    connection: 'main',
    version,
    name: `products-${String(version)}`,
    up: async (engine) => {
      await engine.ensureIndex(`products_v${String(version)}`, {
        fields: { name: 'text', brand: 'keyword' },
      });
      ran.push(String(version));
    },
  });
}

beforeEach(() => {
  config.load({ sources: [testTool.source({ DEPLOY_ENV: 'test' }, 'env')] });
  locks.attachMemory();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.allSettled(searches.list().map((e) => e.close()));
  connections.$testReset();
  searches.$testReset();
  searchMigrations.$testReset();
  searchSeeds.$testReset();
  config.$testReset();
  locks.$testReset();
});

describe('an engine with records', () => {
  test('[search-t240] steps run once, by version, recorded in the history record', async () => {
    const engine = await catalog();
    const ran: string[] = [];
    productsMigration(ran, 2);
    productsMigration(ran, 1);
    const [report] = await searchMigrate.migrate();
    assert.equal(report?.area, 'search');
    testMatch.same(ran, ['1', '2']);
    testMatch.same((await searchMigrate.migrate())[0]?.applied, []);
    assert.equal(await engine.hasIndex('products_v2'), true);
    const history = JSON.parse(
      (await engine.getRecord(new SearchMigrateTarget(engine).historyKey)) ?? '{}',
    ) as Record<string, { name: string }>;
    testMatch.same(Object.keys(history).sort(), ['migration:1', 'migration:2']);
    // The lock is freed after the run.
    assert.notEqual(await locks.tryAcquire('migrate:memory/main'), undefined);
  });

  test('[search-t385] the run holds migrate:<tech>/<name> of the lock store: it waits for another pod, and takes the lock of a dead one once its lease ends', async () => {
    locks.$testReset();
    const clock = fakeLockClock(1_000_000);
    locks.attachMemory('main', { clock });
    await catalog();
    // A pod that died while it held the lock: its lease is never renewed.
    assert.notEqual(await locks.tryAcquire('migrate:memory/main', { leaseMs: 90_000 }), undefined);
    const ran: string[] = [];
    productsMigration(ran);
    const run = searchMigrate.migrate();
    await sleep(100);
    testMatch.same(ran, []);
    clock.advance(90_001);
    await run;
    testMatch.same(ran, ['1']);
  });

  test('[search-t242] seeds of DEPLOY_ENV on the engines named, and the tasks of the area', async () => {
    await catalog();
    await catalog('reviews');
    const seeded: string[] = [];
    searchSeeds.define({
      connection: 'reviews',
      environments: ['test'],
      version: 1,
      name: 'demo-reviews',
      run: (engine) => {
        seeded.push(engine.name);
        return Promise.resolve();
      },
    });
    const reports = await searchMigrate.seed(['--memory', 'reviews']);
    assert.equal(reports.length, 1);
    testMatch.same(seeded, ['reviews']);
    assert.ok(tasks.find('search.migrate') !== undefined);
    assert.ok(tasks.find('search.seed') !== undefined);
  });
});

describe('an engine without records', () => {
  test('[search-t243] runs only from a task; the history is a document of leyyo_migrations', async () => {
    const engine = await catalog(undefined, true);
    assert.equal(engine.hasRecords, false);
    const ran: string[] = [];
    productsMigration(ran);
    const refused = await testTool.rejectionOf(searchMigrate.migrate());
    assert.equal((refused as DeveloperError).code, 'leyyo.search.migrate.task-only');
    testMatch.same(ran, []);
    vi.spyOn(tasks, 'isTask', 'get').mockReturnValue(true);
    const [report] = await searchMigrate.migrate();
    testMatch.same(
      report?.applied.map((a) => a.name),
      ['products-1'],
    );
    testMatch.same((await searchMigrate.migrate())[0]?.applied, []);
    const [history] = await engine.get(SEARCH_MIGRATE_INDEX, [
      new SearchMigrateTarget(engine).historyDocument,
    ]);
    assert.ok(typeof history?.['steps'] === 'string');
    assert.ok(history['steps'].includes('"migration:1"'));
  });
});

describe('applications that share an engine', () => {
  /** Loads the config as an application of the name. */
  const actAs = (service: string): void => {
    config.$testReset();
    config.load({
      sources: [testTool.source({ DEPLOY_ENV: 'test', SEARCH_MIGRATE_SERVICE: service }, 'env')],
    });
    searchMigrations.$testReset();
  };
  const define = (ran: string[], name: string, version = 1): void => {
    searchMigrations.define({
      connection: 'main',
      version,
      name,
      up: () => {
        ran.push(name);
        return Promise.resolve();
      },
    });
  };

  test('[search-t451] each application runs its own step of the same version, on an engine with records and without', async () => {
    vi.spyOn(tasks, 'isTask', 'get').mockReturnValue(true);
    for (const isPlain of [false, true]) {
      const engine = await catalog(undefined, isPlain);
      const ran: string[] = [];
      for (const service of ['orders-service', 'reviews-service', 'orders-service']) {
        actAs(service);
        define(ran, `${service}-1`);
        await searchMigrate.migrate();
      }
      testMatch.same(ran, ['orders-service-1', 'reviews-service-1']);
      await engine.close();
      searches.$testReset();
    }
  });

  test('[search-t452] the steps an application has in the history shared until now do not run again; the ones of another application run', async () => {
    const engine = await catalog();
    const entryOf = (name: string): object => ({
      name,
      checksum: null,
      appliedAt: '2026-11-26T00:00:00.000Z',
      durationMs: 1,
    });
    await engine.setRecordIf(
      SEARCH_MIGRATE_HISTORY_KEY,
      undefined,
      JSON.stringify({ 'migration:1': entryOf('products'), 'migration:2': entryOf('reviews') }),
    );
    actAs('products-service');
    const ran: string[] = [];
    define(ran, 'products', 1);
    define(ran, 'brands', 2);
    await searchMigrate.migrate();
    testMatch.same(ran, ['brands']);
    testMatch.same((await new SearchMigrateTarget(engine).applied()).map((r) => r.name).sort(), [
      'brands',
      'products',
    ]);
  });
});

describe('a history written by another runner', () => {
  test('[search-t363] a lost compare of the history stops the run; nothing is taken as recorded', async () => {
    const db = await catalog();
    const ran: string[] = [];
    productsMigration(ran, 1);
    productsMigration(ran, 2);
    const other = JSON.stringify({
      'migration:1': {
        name: 'other',
        checksum: null,
        appliedAt: '2026-11-26T00:00:00.000Z',
        durationMs: 1,
      },
    });
    const { historyKey } = new SearchMigrateTarget(db);
    const write = db.setRecordIf.bind(db);
    vi.spyOn(db, 'setRecordIf').mockImplementation(async (key, expected, value) => {
      if (key === historyKey && value !== other) {
        // Another runner records the step between this run's read and its write.
        await write(key, expected, other);
      }
      return write(key, expected, value);
    });
    const failure = await testTool.rejectionOf(searchMigrate.migrate());
    assert.ok(failure instanceof MigrateLeaseLostError);
    // The next step never ran, and the other runner's history stands as it wrote it.
    testMatch.same(ran, ['1']);
    assert.equal(await db.getRecord(historyKey), other);
  });
});

describe('the migrations at start', () => {
  test('[search-t421] without SEARCH_MIGRATE_ON_START the host reads the history without the lock and warns of steps the code lacks; a missing history stays missing', async () => {
    const engine = await catalog();
    const plain = await catalog('plain', true);
    const ran: string[] = [];
    productsMigration(ran);
    const warn = vi.fn();
    vi.spyOn(Logger.prototype as unknown as Record<'warn', unknown>, 'warn', 'get').mockReturnValue(
      warn,
    );
    // No history yet: nothing to warn about, nothing applied, nothing created.
    await new SearchMigrateHost().migrate();
    testMatch.same(ran, []);
    assert.equal(warn.mock.calls.length, 0);
    assert.equal(await engine.getRecord(new SearchMigrateTarget(engine).historyKey), undefined);
    testMatch.same(await new SearchMigrateTarget(plain).applied(), []);
    assert.equal(await plain.hasIndex(SEARCH_MIGRATE_INDEX), false);
    productsMigration(ran, 2);
    await searchMigrate.migrate(['--memory']);
    // A pod of an older image knows step 1 only; another pod holds the lock, which the check
    // does not wait for.
    searchMigrations.$testReset();
    productsMigration(ran);
    await locks.tryAcquire('migrate:memory/main', { leaseMs: 90_000 });
    await new SearchMigrateHost().migrate();
    assert.equal(warn.mock.calls[0]?.[0], 'The history has steps the code does not');
    testMatch.like(warn.mock.calls[0][1], {
      area: 'search',
      tech: 'memory',
      connection: 'main',
      versions: [2],
      latest: 1,
    });
    testMatch.same(
      (await searchMigrate.check()).map((c) => [c.connection, c.unknown.map((r) => r.name)]),
      [['main', ['products-2']]],
    );
    // The history of an engine without records is its document, read once its index exists.
    vi.spyOn(tasks, 'isTask', 'get').mockReturnValue(true);
    searchMigrations.define({
      connection: 'plain',
      version: 1,
      name: 'plain-1',
      up: async (db) => {
        await db.ensureIndex('reviews', { fields: { text: 'text' } });
      },
    });
    await searchMigrate.migrate(['--memory', 'plain']);
    vi.spyOn(tasks, 'isTask', 'get').mockReturnValue(false);
    testMatch.same(
      (await new SearchMigrateTarget(plain).applied()).map((r) => r.name),
      ['plain-1'],
    );
    // Turned off, nothing is read.
    config.$testReset();
    config.load({
      sources: [
        testTool.source({ DEPLOY_ENV: 'test', SEARCH_MIGRATE_SHOULD_CHECK: 'false' }, 'env'),
      ],
    });
    warn.mockClear();
    await new SearchMigrateHost().migrate();
    assert.equal(warn.mock.calls.length, 0);
  });

  test('[search-t367] SEARCH_MIGRATE_ON_START opens every engine at start before it migrates; without it and without the check they stay idle', async () => {
    const ran: string[] = [];
    productsMigration(ran);
    config.$testReset();
    config.load({
      sources: [testTool.source({ DEPLOY_ENV: 'test', SEARCH_MIGRATE_ON_START: 'true' }, 'env')],
    });
    const main = SearchMemory.create().configure({ eager: false }).attach();
    const other = SearchMemory.create('other').configure({ eager: false }).attach();
    await new SearchHost().connect();
    assert.equal(main.isConnected, false);
    await new SearchMigrateHost().migrate();
    assert.equal(main.isConnected, true);
    assert.equal(other.isConnected, true);
    testMatch.same(ran, ['1']);
    await Promise.all([main.close(), other.close()]);
    connections.$testReset();
    searches.$testReset();
    config.$testReset();
    // Without it and without the check, which reads the history and so opens the engine, they
    // stay idle.
    config.load({
      sources: [
        testTool.source({ DEPLOY_ENV: 'test', SEARCH_MIGRATE_SHOULD_CHECK: 'false' }, 'env'),
      ],
    });
    const idle = SearchMemory.create().configure({ eager: false }).attach();
    await new SearchHost().connect();
    await new SearchMigrateHost().migrate();
    assert.equal(idle.isConnected, false);
    testMatch.same(ran, ['1']);
  });

  test('[search-t370] SEARCH_SEED_ON_START opens an engine on its first use by the seeds, not at start', async () => {
    config.$testReset();
    config.load({
      sources: [testTool.source({ DEPLOY_ENV: 'test', SEARCH_SEED_ON_START: 'true' }, 'env')],
    });
    const seeded: string[] = [];
    searchSeeds.define({
      connection: 'reviews',
      environments: ['test'],
      version: 1,
      name: 'demo-reviews',
      run: async (engine) => {
        // Opened by the run's first call on it (its history record), before the step.
        seeded.push(`${engine.name}:${String(engine.isConnected)}`);
        await engine.ensureIndex('reviews', { fields: { text: 'text' } });
      },
    });
    const main = SearchMemory.create().configure({ eager: false }).attach();
    const reviews = SearchMemory.create('reviews').configure({ eager: false }).attach();
    await new SearchHost().connect();
    // Idle after the start: the seeds run at the end of bootstrap.
    testMatch.same([main.isConnected, reviews.isConnected], [false, false]);
    assert.equal(connections.find('search', 'reviews')?.isIdle, true);
    await new SearchSeedHost().seed();
    testMatch.same(seeded, ['reviews:true']);
    assert.equal(reviews.isConnected, true);
    assert.equal(connections.find('search', 'reviews')?.isIdle, false);
    // An engine without seeds is not opened by the run.
    assert.equal(main.isConnected, false);
    await Promise.all([main.close(), reviews.close()]);
  });

  test("[search-t376] SEARCH_SEED_ON_START records a seed in the engine's history; a second start skips it", async () => {
    config.$testReset();
    config.load({
      sources: [testTool.source({ DEPLOY_ENV: 'test', SEARCH_SEED_ON_START: 'true' }, 'env')],
    });
    let runs = 0;
    searchSeeds.define({
      connection: 'reviews',
      environments: ['test'],
      version: 1,
      name: 'demo-reviews',
      run: () => {
        runs++;
        return Promise.resolve();
      },
    });
    const reviews = SearchMemory.create('reviews').configure({ eager: false }).attach();
    await new SearchHost().connect();
    await new SearchSeedHost().seed();
    await new SearchSeedHost().seed();
    assert.equal(runs, 1);
    const history = JSON.parse(
      (await reviews.getRecord(new SearchMigrateTarget(reviews).historyKey)) ?? '{}',
    ) as Record<string, { name: string }>;
    testMatch.same(Object.keys(history), ['seed:1']);
    assert.equal(history['seed:1']?.name, 'demo-reviews');
    // The lock is freed once the run ends.
    assert.notEqual(await locks.tryAcquire('migrate:memory/reviews'), undefined);
    await reviews.close();
  });

  test('[search-t377] the records of an engine in the process open it on their first use; without a host they need no open', async () => {
    const engine = SearchMemory.create('records').configure({ eager: false }).attach();
    const host = new SearchHost();
    await host.connect();
    assert.equal(engine.isConnected, false);
    assert.equal(await engine.setRecordIf('lease:x', undefined, 'a'), true);
    assert.equal(engine.isConnected, true);
    assert.equal(connections.find('search', 'records')?.isIdle, false);
    assert.equal(await engine.getRecord('lease:x'), 'a');
    // The host takes in what is attached while it runs (record-39); closed, it is no host.
    await host.close();
    // Without a host the engine keeps its records in the process, closed or not.
    const plain = SearchMemory.create('plain').configure({ eager: false }).attach();
    assert.equal(await plain.setRecordIf('lease:y', undefined, 'b'), true);
    assert.equal(plain.isConnected, false);
  });
});

/** A memory engine whose open fails while `FlakyMemory.isDown`: a server that is down. */
class FlakyMemory extends SearchMemory {
  static isDown = false;

  static override create(name?: string): SearchMemorySetup {
    return new SearchMemorySetup(
      name,
      (settings, n, _library, hooks) => new FlakyMemory(n, settings, hooks),
      undefined,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchOptions, SearchOptions>,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super(name, settings, hooks);
  }

  protected override open(): ReturnType<SearchMemory['open']> {
    return FlakyMemory.isDown
      ? Promise.reject(
          new SearchUnavailableError({ connection: this.name, driver: this.tech, op: 'connect' }),
        )
      : super.open();
  }
}

describe('an engine down at start', () => {
  afterEach(() => {
    FlakyMemory.isDown = false;
  });

  /** Loads the config with the migrations and the seeds at start. */
  const onStart = (): void => {
    config.$testReset();
    config.load({
      sources: [
        testTool.source(
          { DEPLOY_ENV: 'test', SEARCH_MIGRATE_ON_START: 'true', SEARCH_SEED_ON_START: 'true' },
          'env',
        ),
      ],
    });
  };

  test('[search-t383] an optional engine that is down stops nothing; it is migrated, then seeded, when it is back', async () => {
    vi.useFakeTimers();
    onStart();
    const ran: string[] = [];
    productsMigration(ran);
    searchSeeds.define({
      connection: 'main',
      environments: ['test'],
      version: 1,
      name: 'demo-products',
      run: () => {
        ran.push('seed');
        return Promise.resolve();
      },
    });
    FlakyMemory.isDown = true;
    FlakyMemory.create().configure({}).optional().attach();
    const host = new SearchHost();
    await host.connect();
    await new SearchMigrateHost().migrate();
    await new SearchSeedHost().seed();
    testMatch.same(ran, []);
    const connection = connections.find('search', 'main');
    assert.equal(connection?.isUp, false);
    FlakyMemory.isDown = false;
    await vi.advanceTimersByTimeAsync(1000);
    assert.equal(connection.isUp, true);
    testMatch.same(ran, ['1', 'seed']);
    assert.equal(connection.isRestoring, false);
    // Done once: a later return runs nothing again.
    connection.report(new SearchUnavailableError({ connection: 'main', op: 'test' }));
    connection.report();
    await vi.advanceTimersByTimeAsync(0);
    testMatch.same(ran, ['1', 'seed']);
    await host.close();
  });

  test('[search-t384] a required engine that is down still stops the start', async () => {
    onStart();
    const ran: string[] = [];
    productsMigration(ran);
    FlakyMemory.isDown = true;
    FlakyMemory.create().configure({ eager: false }).attach();
    await new SearchHost().connect();
    await assert.rejects(new SearchMigrateHost().migrate(), SearchUnavailableError);
    testMatch.same(ran, []);
  });
});

/** What the application's hooks of a test do; set by the test before the start. */
const lateSteps: { bootstrap: () => void; ready: () => void } = {
  bootstrap: () => undefined,
  ready: () => undefined,
};

/** An application class whose bootstrap hook runs after the migrations of the start. */
@Injectable()
class LateSetup {
  @OnBootstrap({ after: [SearchMigrateHost] })
  attach(): void {
    lateSteps.bootstrap();
  }

  @OnReady()
  use(): void {
    lateSteps.ready();
  }
}

/** A migration and a seed of the test environment for an engine, each noting that it ran. */
function stepsOf(name: string, order: string[], fail: () => boolean = () => false): void {
  searchMigrations.define({
    connection: name,
    version: 1,
    name: `products-${name}`,
    up: async (engine) => {
      if (fail()) {
        await engine.ensureIndex('', { fields: {} });
      }
      await engine.ensureIndex('products', { fields: { name: 'text' } });
      order.push(`migrate:${name}`);
    },
  });
  searchSeeds.define({
    connection: name,
    environments: ['test'],
    version: 1,
    name: `demo-${name}`,
    run: () => {
      order.push(`seed:${name}`);
      return Promise.resolve();
    },
  });
}

/** Loads the config with the migrations and the seeds at start. */
function bothOnStart(): void {
  config.$testReset();
  config.load({
    sources: [
      testTool.source(
        { DEPLOY_ENV: 'test', SEARCH_MIGRATE_ON_START: 'true', SEARCH_SEED_ON_START: 'true' },
        'env',
      ),
    ],
  });
}

describe('an engine attached after the migrate host ran (record-39)', () => {
  const hosts = [SearchSeedHost, LateSetup, SearchMigrateHost, SearchHost];

  afterEach(() => {
    FlakyMemory.isDown = false;
    lateSteps.bootstrap = () => undefined;
    lateSteps.ready = () => undefined;
  });

  test('[search-t434] one attached in a bootstrap hook is opened, migrated and seeded before the ready stage, one attached in a ready hook at verify; migrations before seeds, nothing twice', async () => {
    bothOnStart();
    const order: string[] = [];
    let atReady: string[] | undefined;
    ['main', 'boot', 'ready'].forEach((name) => {
      stepsOf(name, order);
    });
    SearchMemory.create().configure({}).attach();
    let boot: SearchBase | undefined;
    lateSteps.bootstrap = () => {
      boot = SearchMemory.create('boot').configure({ eager: false }).attach();
    };
    lateSteps.ready = () => {
      atReady = [...order];
      SearchMemory.create('ready').configure({ eager: false }).attach();
    };
    const lifecycle = testTool.lifecycle(hosts);
    await lifecycle.start();
    try {
      testMatch.same(atReady, ['migrate:main', 'migrate:boot', 'seed:main', 'seed:boot']);
      testMatch.same(order.slice(4), ['migrate:ready', 'seed:ready']);
      // Opened at start, as the engines attached in time are.
      assert.equal(boot?.isConnected, true);
      assert.equal(searches.get('ready').isConnected, true);
    } finally {
      await lifecycle.stop();
    }
  });

  test('[search-t435] a late migration that fails stops the start; one attached while the application runs gets no steps until the application runs them', async () => {
    bothOnStart();
    const order: string[] = [];
    const steps = { isFailing: false };
    stepsOf('ready', order, () => steps.isFailing);
    stepsOf('runtime', order);
    SearchMemory.create().configure({}).attach();
    lateSteps.ready = () => {
      SearchMemory.create('ready').configure({}).attach();
    };
    const lifecycle = testTool.lifecycle(hosts);
    await lifecycle.start();
    try {
      testMatch.same(order, ['migrate:ready', 'seed:ready']);
      SearchMemory.create('runtime').configure({}).attach();
      await testTool.flush();
      testMatch.same(order, ['migrate:ready', 'seed:ready']);
      await searchMigrate.migrate(['--memory', 'runtime']);
      assert.equal(order.at(-1), 'migrate:runtime');
    } finally {
      await lifecycle.stop();
    }
    connections.$testReset();
    searches.$testReset();
    SearchMemory.create().configure({}).attach();
    steps.isFailing = true;
    order.length = 0;
    const failing = testTool.lifecycle(hosts);
    const error = await testTool.rejectionOf(failing.start());
    assert.ok(error instanceof Error);
    assert.equal(failing.state, 'failed');
    testMatch.same(order, []);
  });

  test('[search-t436] a late optional engine that is down stops nothing; it is migrated, then seeded, when it is back', async () => {
    vi.useFakeTimers();
    bothOnStart();
    const order: string[] = [];
    stepsOf('boot', order);
    SearchMemory.create().configure({}).attach();
    FlakyMemory.isDown = true;
    lateSteps.bootstrap = () => {
      FlakyMemory.create('boot').configure({}).optional().attach();
    };
    const lifecycle = testTool.lifecycle(hosts);
    await lifecycle.start();
    try {
      testMatch.same(order, []);
      const connection = connections.find('search', 'boot');
      assert.equal(connection?.isUp, false);
      FlakyMemory.isDown = false;
      await vi.advanceTimersByTimeAsync(1000);
      assert.equal(connection.isUp, true);
      testMatch.same(order, ['migrate:boot', 'seed:boot']);
    } finally {
      vi.useRealTimers();
      await lifecycle.stop();
    }
  });
  // The id comes from the sql block reserved for the tests of record-39's warning in every
  // repository (sql-t457 … sql-t462), as the flow ids of a saga test: not an id of this repo.
  test('[sql-t462] an engine attached while the application runs is warned of once, with what did not run and how to run it; one attached during the start, or with nothing to run at start, is not', async () => {
    @Injectable()
    class ReadySetup {
      /** Attaches one in the last stage the start still serves. */
      @OnReady()
      attach(): void {
        SearchMemory.create('ready').configure({}).attach();
      }
    }
    const onStart = (value: string): void => {
      config.$testReset();
      config.load({
        sources: [
          testTool.source(
            { DEPLOY_ENV: 'test', SEARCH_MIGRATE_ON_START: value, SEARCH_SEED_ON_START: value },
            'env',
          ),
        ],
      });
    };
    SearchMemory.create().configure({}).attach();
    onStart('true');
    developerWarnings.$testReset();
    const warn = vi.spyOn(developerWarnings, 'warn');
    const lifecycle = testTool.lifecycle([
      SearchSeedHost,
      ReadySetup,
      SearchMigrateHost,
      SearchHost,
    ]);
    await lifecycle.start();
    try {
      assert.equal(
        warn.mock.calls.filter((c) => c[0] === 'leyyo.search.migrate.late.source').length,
        0,
      );
      const runtime = SearchMemory.create('runtime').configure({ eager: false }).attach();
      SearchMemory.create('reports').configure({ eager: false }).attach();
      const late = warn.mock.calls.filter((c) => c[0] === 'leyyo.search.migrate.late.source');
      assert.deepEqual(
        late.map((c) => c[2]?.['engine']),
        ['runtime', 'reports'],
      );
      testMatch.like(late[0]?.[2], {
        engine: 'runtime',
        driver: 'memory',
        skipped: ['migrations', 'seeds'],
      });
      assert.match(
        String(late[0]?.[2]?.['fix']),
        /searchMigrate\.migrate\(\['--memory', 'runtime'\]\)/,
      );
      // Nothing ran and nothing was opened for it.
      assert.equal(runtime.isConnected, false);
    } finally {
      await lifecycle.stop();
      connections.$testReset();
    }
    // Stopped: the host of the pool ended the watch, the observer with it.
    SearchMemory.create('after-stop').configure({}).attach();
    assert.equal(warn.mock.calls.length, 2);
    // Without steps at start nothing is skipped, so nothing is said.
    searches.$testReset();
    SearchMemory.create().configure({}).attach();
    onStart('false');
    const quiet = testTool.lifecycle([SearchSeedHost, SearchMigrateHost, SearchHost]);
    await quiet.start();
    try {
      SearchMemory.create('runtime').configure({}).attach();
      assert.equal(warn.mock.calls.length, 2);
    } finally {
      await quiet.stop();
      connections.$testReset();
      developerWarnings.$testReset();
    }
  });

  test('[search-t437] the warning of a search engine attached after the steps is really logged by the core, under a key it takes, and the application runs on', async () => {
    config.$testReset();
    config.load({
      sources: [testTool.source({ DEPLOY_ENV: 'test', SEARCH_MIGRATE_ON_START: 'true' }, 'env')],
    });
    SearchMemory.create().configure({ eager: false }).attach();
    developerWarnings.$testReset();
    const records = logger.$testCapture();
    const lines = (): typeof records =>
      records.filter((r) => r.message === 'developer warning' || r.level === 'error');
    const lifecycle = testTool.lifecycle([SearchSeedHost, SearchMigrateHost, SearchHost]);
    await lifecycle.start();
    try {
      assert.equal(lines().length, 0);
      SearchMemory.create('late').configure({ eager: false }).attach();
      // No spy: the core checked the key and wrote the line (a key it refuses comes out as an error).
      testMatch.like(lines(), [
        {
          level: 'warn',
          message: 'developer warning',
          error: { code: 'leyyo.search.migrate.late.source', params: { engine: 'late' } },
        },
      ]);
    } finally {
      await lifecycle.stop();
      connections.$testReset();
      developerWarnings.$testReset();
    }
  });
});
