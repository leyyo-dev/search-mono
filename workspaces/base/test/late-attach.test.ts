import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  type BaseError,
  config,
  connections,
  DeveloperError,
  Injectable,
  logger,
  OnBootstrap,
  OnReady,
  testResets,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { SearchHost, searches, SearchUnavailableError } from '@leyyo/search';
import { FakeEngine } from './fake.ts';

afterEach(async () => {
  connections.$testReset();
  searches.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

/** What the application's hooks of a test do; set by the test before the start. */
const steps: { bootstrap: () => Promise<void> | void; ready: () => Promise<void> | void } = {
  bootstrap: () => undefined,
  ready: () => undefined,
};

/** An application class whose bootstrap hook runs after `SearchHost` opened the engines. */
@Injectable()
class AppSetup {
  @OnBootstrap({ after: [SearchHost] })
  async attach(): Promise<void> {
    await steps.bootstrap();
  }

  @OnReady()
  async use(): Promise<void> {
    await steps.ready();
  }
}

/** An application class whose bootstrap hook says it runs before `SearchHost`. */
@Injectable()
class EarlySetup {
  @OnBootstrap({ before: [SearchHost] })
  attach(): void {
    FakeEngine.create('early').configure({}).attach();
  }
}

function load(env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source(env, 'env')] });
}

describe('engines attached inside a bootstrap hook (record-39)', () => {
  test('[search-t422] an engine attached in a bootstrap hook after the host opens on its first call and has its health check', async () => {
    const infra = testTool.infra();
    load();
    let late: FakeEngine | undefined;
    steps.bootstrap = () => {
      late = FakeEngine.create('late').configure({}).attach();
    };
    steps.ready = () => undefined;
    const lifecycle = testTool.lifecycle([SearchHost, AppSetup]);
    await lifecycle.start();
    try {
      assert.ok(late !== undefined);
      assert.equal(late.isConnected, false);
      assert.equal(connections.find('search', 'late')?.isIdle, true);
      assert.ok(infra.checks.has('search-late'));
      await late.ping();
      assert.equal(late.isConnected, true);
      assert.equal(late.opened.length, 1);
    } finally {
      await lifecycle.stop();
    }
    assert.equal(late.isConnected, false);
  });

  test('[search-t423] an eager engine attached in a bootstrap hook is open before the ready hooks use it, opened once', async () => {
    load();
    let late: FakeEngine | undefined;
    let wasOpenAtReady: boolean | undefined;
    steps.bootstrap = () => {
      late = FakeEngine.create('late').configure({ eager: true }).attach();
    };
    steps.ready = async () => {
      await late?.ping();
      wasOpenAtReady = late?.isConnected;
    };
    const lifecycle = testTool.lifecycle([SearchHost, AppSetup]);
    await lifecycle.start();
    try {
      assert.equal(wasOpenAtReady, true);
      assert.equal(late?.opened.length, 1);
    } finally {
      await lifecycle.stop();
    }
    assert.equal(late.isConnected, false);
  });

  test('[search-t424] an eager engine attached in a bootstrap hook that cannot open fails the start with SearchUnavailableError', async () => {
    load({ CONNECTIONS_START_TRIES: '1' });
    steps.bootstrap = () => {
      const late = FakeEngine.create('late').configure({ eager: true }).attach();
      late.failOpen = new SearchUnavailableError({
        connection: late.name,
        driver: late.tech,
        op: 'connect',
      });
    };
    steps.ready = () => undefined;
    const lifecycle = testTool.lifecycle([SearchHost, AppSetup]);
    const error = (await testTool.rejectionOf(lifecycle.start())) as BaseError;
    testMatch.like(error.params, { target: 'SearchHost', member: 'connectLate' });
    assert.ok(error.$causes[0] instanceof SearchUnavailableError, String(error.$causes[0]));
    assert.equal(lifecycle.state, 'failed');
  });

  test('[search-t425] wrong options of an engine attached in a bootstrap hook fail the start', async () => {
    load();
    // The options are read when the engine joins, not at `.attach()`: the hook itself ends well.
    let isAttached = false;
    steps.bootstrap = () => {
      FakeEngine.create('late').configure({ timeoutMs: -1 }).attach();
      isAttached = true;
    };
    steps.ready = () => undefined;
    const lifecycle = testTool.lifecycle([SearchHost, AppSetup]);
    // A developer error comes out of the start as it is.
    const error = await testTool.rejectionOf(lifecycle.start());
    assert.equal(isAttached, true);
    assert.ok(error instanceof DeveloperError, String(error));
    assert.throws(
      () => {
        throw error;
      },
      testMatch.error({ code: 'leyyo.search.invalid-timeout' }),
    );
    assert.equal(lifecycle.state, 'failed');
  });

  test('[search-t426] an engine attached while the application runs opens on its first call and closes at shutdown', async () => {
    load();
    steps.bootstrap = () => undefined;
    steps.ready = () => undefined;
    const lifecycle = testTool.lifecycle([SearchHost, AppSetup]);
    await lifecycle.start();
    const late = FakeEngine.create('runtime').configure({}).attach();
    try {
      await late.ping();
      assert.equal(late.isConnected, true);
      assert.equal(late.opened.length, 1);
    } finally {
      await lifecycle.stop();
    }
    assert.equal(late.isConnected, false);
  });

  test('[search-t427] an eager engine attached while the application runs that cannot open is logged as an error, and its call fails', async () => {
    load({ CONNECTIONS_START_TRIES: '1' });
    steps.bootstrap = () => undefined;
    steps.ready = () => undefined;
    const lifecycle = testTool.lifecycle([SearchHost, AppSetup]);
    await lifecycle.start();
    const lines = logger.$testCapture();
    try {
      const late = FakeEngine.create('runtime').configure({ eager: true }).attach();
      late.failOpen = new SearchUnavailableError({
        connection: late.name,
        driver: late.tech,
        op: 'connect',
      });
      await testTool.until(() =>
        lines.some((line) => line.message === 'a search engine attached after the start failed'),
      );
      assert.ok((await testTool.rejectionOf(late.ping())) instanceof SearchUnavailableError);
    } finally {
      await lifecycle.stop();
    }
  });

  test('[search-t428] a bootstrap hook that says before: [SearchHost] attaches in time: the host opens it as any other', async () => {
    load();
    const lifecycle = testTool.lifecycle([SearchHost, EarlySetup]);
    await lifecycle.start();
    try {
      assert.equal(connections.find('search', 'early')?.isIdle, true);
      await searches.get('early').ping();
    } finally {
      await lifecycle.stop();
    }
  });

  test('[search-t429] an engine attached after the shutdown is not opened', async () => {
    load();
    steps.bootstrap = () => undefined;
    steps.ready = () => undefined;
    const lifecycle = testTool.lifecycle([SearchHost, AppSetup]);
    await lifecycle.start();
    await lifecycle.stop();
    const late = FakeEngine.create('after').configure({ eager: true }).attach();
    await testTool.flush();
    assert.equal(late.isConnected, false);
    assert.equal(late.opened.length, 0);
  });
});
