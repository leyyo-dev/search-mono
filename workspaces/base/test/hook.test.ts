import { afterEach, describe, expect, it } from 'vitest';
import { sourceHooks, type SourceClosed, type SourceOpened } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { SearchMemory, searches } from '@leyyo/search';
import { FakeEngine, FakeSetup, type FakeClient } from './fake.ts';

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
    searches.hook(testTool.transport(sent));
    const engine = SearchMemory.create('products').configure({ timeoutMs: 500 }).attach();
    await engine.connect();
    await testTool.settle();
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
    await testTool.settle();
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ area: 'search', tech: 'memory', name: 'products' });
    expect(closed[0]?.openMs).toBeGreaterThanOrEqual(0);
    expect(sent.map((s) => s.channel)).toEqual(['search.opened', 'search.closed']);
    expect(sent[0]?.data).toEqual(opened[0]);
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
    await testTool.settle();
    expect(opened.map((e) => [e.name, e.sharedWith])).toEqual([
      ['driver', { area: 'document', name: 'store' }],
      ['driver', undefined],
    ]);
  });
});
