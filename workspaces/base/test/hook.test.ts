import { afterEach, describe, expect, it } from 'vitest';
import { sourceHooks, type HookTransport, type SourceClosed, type SourceOpened } from '@leyyo/core';
import { SearchMemory, searches, type SearchOptions } from '@leyyo/search';
import { FakeEngine, FakeSetup, type FakeClient } from './fake.ts';

/** Waits until the hooks' calls, which are not awaited, ran. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A transport that keeps what it is sent. */
function fakeTransport(sent: { channel: string; data: object }[]): HookTransport {
  return {
    send: (channel, data) => {
      sent.push({ channel, data });
      return Promise.resolve();
    },
    request: () => Promise.reject(new Error('no request')),
    consume: () => Promise.resolve(() => Promise.resolve()),
  };
}

/** A driver built on another one (`dsr.5`): it shares a matching attached fake engine. */
class SharingEngine extends FakeEngine {
  /** The connection it would open itself. */
  static own: FakeEngine | undefined;

  static override create(name?: string): FakeSetup {
    return new FakeSetup(
      name,
      (settings, n, _library, hooks) => new SharingEngine(n, settings, hooks),
      undefined,
    );
  }

  protected override open(): Promise<FakeClient> {
    const own = SharingEngine.own;
    if (own !== undefined) {
      const attached = searches.list().filter((e) => e !== this) as FakeEngine[];
      this.shareOf(own, attached, 'document');
    }
    return super.open();
  }
}

afterEach(() => {
  searches.$testReset();
  SharingEngine.own = undefined;
  sourceHooks.$testReset();
});

describe('[8.1] hooks (docs/hooks.md)', () => {
  it('[8.1.1] a hook object and a transport get opened and closed', async () => {
    const opened: SourceOpened[] = [];
    const closed: SourceClosed[] = [];
    const sent: { channel: string; data: object }[] = [];
    searches.hook({ opened: (e) => void opened.push(e), closed: (e) => void closed.push(e) });
    searches.hook(fakeTransport(sent));
    const engine = SearchMemory.create('products').configure({ timeoutMs: 500 }).attach();
    await engine.connect();
    await settle();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      area: 'search',
      tech: 'memory',
      name: 'products',
      given: 'options',
      fields: { timeoutMs: 500 },
      omitted: [],
      hasNative: false,
    });
    expect(opened[0]?.sharedWith).toBeUndefined();
    expect(Number.isNaN(Date.parse(opened[0]?.openedAt ?? ''))).toBe(false);
    await engine.close();
    await settle();
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ area: 'search', tech: 'memory', name: 'products' });
    expect(closed[0]?.openMs).toBeGreaterThanOrEqual(0);
    expect(sent.map((s) => s.channel)).toEqual(['search.opened', 'search.closed']);
    expect(sent[0]?.data).toEqual(opened[0]);
  });

  it('[8.1.2] without a hook nothing is built', async () => {
    let reads = 0;
    // A field only the hook's event reads, counting its reads.
    const probe = {
      get probe(): string {
        reads += 1;
        return 'probe';
      },
    };
    const engine = SearchMemory.create()
      .configure(probe as SearchOptions)
      .attach();
    await engine.connect();
    await engine.close();
    await settle();
    expect(reads).toBe(0);
    searches.hook({});
    await engine.connect();
    await settle();
    expect(reads).toBeGreaterThan(0);
  });

  it('[8.1.3] a failing hook does not fail connect or close', async () => {
    searches.hook({
      opened: () => {
        throw new Error('sync');
      },
      closed: () => Promise.reject(new Error('down')),
    });
    searches.hook({ opened: () => Promise.reject(new Error('down')) });
    const engine = SearchMemory.create().configure({}).attach();
    await expect(engine.connect()).resolves.toBeUndefined();
    expect(engine.isConnected).toBe(true);
    await expect(engine.close()).resolves.toBeUndefined();
    await settle();
  });

  it('[8.1.4] a driver that shares a connection names it in sharedWith', async () => {
    const opened: SourceOpened[] = [];
    searches.hook({ opened: (e) => void opened.push(e) });
    FakeEngine.create('store').configure({ timeoutMs: 5 }).attach();
    SharingEngine.own = FakeEngine.create('own').configure({ timeoutMs: 5 }).$leyyo.build();
    const driver = SharingEngine.create('driver').configure({}).attach();
    await driver.connect();
    SharingEngine.own = FakeEngine.create('lone').configure({ timeoutMs: 1 }).$leyyo.build();
    await driver.close();
    await driver.connect();
    await settle();
    expect(opened.map((e) => [e.name, e.sharedWith])).toEqual([
      ['driver', { area: 'document', name: 'store' }],
      ['driver', undefined],
    ]);
  });

  it('[8.1.5] a connection with its own hook sends only to it, not to the area', async () => {
    const own: string[] = [];
    const area: string[] = [];
    searches.hook({ opened: (e) => void area.push(e.name) });
    const db = SearchMemory.create('events')
      .configure({})
      .hook({ opened: (e) => void own.push(e.name), closed: (e) => void own.push(`-${e.name}`) })
      .attach();
    await db.connect();
    await db.close();
    await settle();
    expect(own).toEqual(['events', '-events']);
    expect(area).toEqual([]);
  });

  it('[8.1.6] another connection without its own hook still sends to the area', async () => {
    const own: string[] = [];
    const area: string[] = [];
    searches.hook({ opened: (e) => void area.push(e.name) });
    const events = SearchMemory.create('events')
      .configure({})
      .hook({ opened: (e) => void own.push(e.name) })
      .attach();
    const reports = SearchMemory.create('reports').configure({}).attach();
    await events.connect();
    await reports.connect();
    await settle();
    expect(own).toEqual(['events']);
    expect(area).toEqual(['reports']);
    await events.close();
    await reports.close();
  });

  it('[8.1.7] an area hook with override takes the events of a connection with its own hook', async () => {
    const own: string[] = [];
    const area: string[] = [];
    const sent: { channel: string; data: object }[] = [];
    searches.hook({ opened: (e) => void area.push(e.name) }, { override: true });
    const db = SearchMemory.create('events')
      .configure({})
      .hook({ opened: (e) => void own.push(e.name) })
      .hook(fakeTransport(sent))
      .attach();
    await db.connect();
    await settle();
    expect(area).toEqual(['events']);
    expect(own).toEqual([]);
    expect(sent).toEqual([]);
    await db.close();
  });

  it('[8.1.8] a hook of every data source reaches a search connection', async () => {
    const opened: SourceOpened[] = [];
    sourceHooks.hook({ opened: (e) => void opened.push(e) });
    const db = SearchMemory.create('events').configure({}).attach();
    await db.connect();
    await settle();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ area: 'search', tech: 'memory', name: 'events' });
    await db.close();
  });

  it('[8.1.9] .hook(...) after .attach() is refused', () => {
    const setup = SearchMemory.create('events').configure({});
    setup.attach();
    expect(() => setup.hook({})).toThrow(/already attached/);
  });
});
