import { testResets } from '@leyyo/core';
import type { SearchBase } from './base.ts';

/**
 * Tells the host of the engines attached after it opened the others (inside a bootstrap hook
 * that runs after it, or while the application runs), so they join the lifecycle too (record-39).
 * Internal to `@leyyo/search`.
 */
export interface SearchAttachWatch {
  /** Sets who is told of every engine attached from now on; the host, once it took its list. */
  watch(listener: (engine: SearchBase) => void): void;
  /** Ends the watch; the host at shutdown. */
  unwatch(): void;
  /** Tells the listener of an attached engine; the pool calls it. Nothing without a listener. */
  added(engine: SearchBase): void;
}

class SearchAttachWatchImpl implements SearchAttachWatch {
  private _listener: ((engine: SearchBase) => void) | undefined;

  watch(listener: (engine: SearchBase) => void): void {
    this._listener = listener;
  }

  unwatch(): void {
    this._listener = undefined;
  }

  added(engine: SearchBase): void {
    this._listener?.(engine);
  }
}

/** The watch of the engines attached after `SearchHost` started. */
export const searchAttachWatch: SearchAttachWatch = new SearchAttachWatchImpl();

// Back to the start in a test: a host of an earlier test never opens what a later one attaches.
testResets.register('leyyo.search.attach-watch', () => {
  searchAttachWatch.unwatch();
});
