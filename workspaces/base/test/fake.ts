import type { HookSet } from '@leyyo/core';
import {
  SearchBase,
  SearchAuthenticationError,
  SearchQuotaError,
  SearchSetup,
  SearchTimeoutError,
  SearchUnavailableError,
  searchMatcher,
  type SearchDocument,
  type SearchErrorClass,
  type SearchIndexShape,
  type SearchPage,
  type SearchQuery,
  type SearchOptions,
  type SearchSettings,
  type SearchHook,
} from '@leyyo/search';

/** A fake native client: what was called, what it keeps, and what the next call throws. */
export interface FakeClient {
  readonly calls: string[];
  readonly documents: Map<string, SearchDocument>;
  readonly shapes: Map<string, SearchIndexShape>;
  /** The queries the driver received. */
  readonly queries: SearchQuery[];
  /** The next call fails with it. */
  next?: Error | undefined;
  /** Calls wait for it. */
  hold?: Promise<void> | undefined;
  /** The next count throws it synchronously, before it returns a promise. */
  throwNow?: Error | undefined;
  /** The signal and the time left each call ran with (`callSignal`, `callTimeLeftMs`). */
  readonly scopes: { readonly signal: AbortSignal | undefined; readonly timeLeftMs?: number }[];
  isClosed: boolean;
}

/** The kinds of errors of the fake library, by which the fake maps them. */
export type FakeErrorKind = 'quota' | 'auth' | 'timeout' | 'other';

/** An error of the fake library: a native error with the kind the fake maps it by. */
export type FakeLibraryError = Error & { readonly kind: FakeErrorKind };

/** An error of the fake library, as the library would throw it. */
export function fakeLibraryError(kind: FakeErrorKind, message = ''): FakeLibraryError {
  return Object.assign(new Error(message), { kind });
}

/** The kind of an error of the fake library; `undefined` for any other error. */
function kindOf(e: unknown): FakeErrorKind | undefined {
  const kind = e instanceof Error ? (e as { kind?: unknown }).kind : undefined;
  return kind === 'quota' || kind === 'auth' || kind === 'timeout' || kind === 'other'
    ? kind
    : undefined;
}

/** The setup of `FakeEngine`: `.configure({})`, `.attach()`. */
export class FakeSetup extends SearchSetup<FakeEngine, SearchOptions> {}

/** A search driver over the fake client, for the tests of the base; one index, `items`, exists. */
export class FakeEngine extends SearchBase<FakeClient> {
  /** When set, `open` fails with it. */
  failOpen: Error | undefined;
  /** When set, `shut` fails with it. */
  failClose: Error | undefined;
  /** When set, the open client's engine does not answer, as after a network cut or a restart. */
  isDropped = false;
  /** When set, `open` waits for it before it gives the client. */
  openGate: Promise<void> | undefined;
  /** Every client `open` gave. */
  readonly opened: FakeClient[] = [];
  static create(name?: string): FakeSetup {
    return new FakeSetup(
      name,
      (settings, n, _library, hooks) => new FakeEngine(n, settings, hooks),
      undefined,
    );
  }

  protected constructor(
    name: string,
    settings: SearchSettings<SearchOptions, SearchOptions>,
    hooks: HookSet<SearchHook> | undefined,
  ) {
    super('fake', name, settings, undefined, hooks);
  }

  /** The error class of an HTTP status, as the drivers that talk HTTP map it. */
  classOf(status: number): SearchErrorClass | undefined {
    return this.classOfStatus(status);
  }

  /** The options, as the driver reads them when it opens. */
  get options(): SearchOptions {
    return this.resolved();
  }

  protected async open(): Promise<FakeClient> {
    await this.openGate;
    if (this.failOpen !== undefined) {
      throw this.failOpen;
    }
    const client: FakeClient = {
      calls: [],
      documents: new Map(),
      shapes: new Map(),
      queries: [],
      scopes: [],
      isClosed: false,
    };
    this.opened.push(client);
    return client;
  }

  protected shut(native: FakeClient): Promise<void> {
    if (this.failClose !== undefined) {
      return Promise.reject(this.failClose);
    }
    native.isClosed = true;
    return Promise.resolve();
  }

  protected check(native: FakeClient): Promise<void> {
    return this._next(native, 'check', undefined);
  }

  protected existsIndex(native: FakeClient, index: string): Promise<boolean> {
    return this._next(native, `exists ${index}`, index === 'items' || native.shapes.has(index));
  }

  protected makeIndex(native: FakeClient, index: string, shape: SearchIndexShape): Promise<void> {
    native.shapes.set(index, shape);
    return this._next(native, `make ${index}`, undefined);
  }

  protected updateIndex(native: FakeClient, index: string, shape: SearchIndexShape): Promise<void> {
    native.shapes.set(index, shape);
    return this._next(native, `update ${index}`, undefined);
  }

  protected removeIndex(native: FakeClient, index: string): Promise<void> {
    native.shapes.delete(index);
    return this._next(native, `remove ${index}`, undefined);
  }

  protected upsertDocuments(
    native: FakeClient,
    _index: string,
    documents: readonly SearchDocument[],
  ): Promise<void> {
    for (const document of documents) {
      native.documents.set(document.id, document);
    }
    return this._next(native, `upsert ${documents.map((d) => d.id).join(',')}`, undefined);
  }

  protected fetchDocuments(
    native: FakeClient,
    _index: string,
    ids: readonly string[],
  ): Promise<SearchDocument[]> {
    const found = [...native.documents.values()].filter((d) => ids.includes(d.id)).reverse();
    return this._next(native, `fetch ${ids.join(',')}`, found);
  }

  protected deleteDocuments(
    native: FakeClient,
    _index: string,
    ids: readonly string[],
  ): Promise<void> {
    return this._next(native, `delete ${ids.join(',')}`, undefined);
  }

  protected countDocuments(native: FakeClient): Promise<number> {
    const error = native.throwNow;
    if (error !== undefined) {
      native.throwNow = undefined;
      throw error;
    }
    return this._next(native, 'count', native.documents.size);
  }

  protected searchDocuments(
    native: FakeClient,
    _index: string,
    query: SearchQuery,
  ): Promise<SearchPage> {
    native.queries.push(query);
    // Every document, more than the limit, as a driver may give them.
    const page = searchMatcher.page(native.documents.values(), { ...query, limit: 1000 });
    return this._next(native, `search ${String(query.limit)}`, page);
  }

  protected errorClassOf(e: unknown): SearchErrorClass | undefined {
    const kind = kindOf(e);
    return kind === 'quota'
      ? SearchQuotaError
      : kind === 'auth'
        ? SearchAuthenticationError
        : kind === 'timeout'
          ? SearchTimeoutError
          : undefined;
  }

  /** Records the call, waits for `hold`, then throws `next` once or gives the value. */
  private async _next<T>(native: FakeClient, call: string, value: T): Promise<T> {
    if (this.isDropped) {
      throw new SearchUnavailableError({ connection: this.name, driver: this.tech, op: call });
    }
    native.calls.push(call);
    const timeLeftMs = this.callTimeLeftMs;
    native.scopes.push({
      signal: this.callSignal,
      ...(timeLeftMs === undefined ? {} : { timeLeftMs }),
    });
    await native.hold;
    const error = native.next;
    native.next = undefined;
    if (error !== undefined) {
      throw error;
    }
    return value;
  }
}

/** Another driver class, for the class checks of the pool. */
export class OtherEngine extends FakeEngine {
  static override create(name?: string): FakeSetup {
    return new FakeSetup(
      name,
      (settings, n, _library, hooks) => new OtherEngine(n, settings, hooks),
      undefined,
    );
  }
}
