import {
  SearchEngine,
  SearchQuotaError,
  SearchSetup,
  searchMatcher,
  type SearchDocument,
  type SearchErrorClass,
  type SearchIndexShape,
  type SearchPage,
  type SearchQuery,
  type SearchSetupOptions,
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
  isClosed: boolean;
}

/** An error of the fake library, with the kind the fake maps it by. */
export class FakeLibraryError extends Error {
  readonly kind: 'quota' | 'other';

  constructor(kind: 'quota' | 'other', message = '') {
    super(message);
    this.kind = kind;
  }
}

/** The options of the fake driver's own methods. */
export interface FakeOptions {
  readonly flag?: boolean;
}

/** Options a fake setup collects, by setup method. */
export interface FakeSetupOptions extends SearchSetupOptions {
  readonly fake?: FakeOptions;
  readonly other?: FakeOptions;
}

/** The setup of `FakeEngine`: `.fake(...)` or `.other(...)`, never both. */
export class FakeSetup extends SearchSetup<FakeEngine, FakeSetupOptions> {
  /** The fake's own options. */
  fake(options: FakeOptions): this {
    return this.set('fake', options);
  }

  /** The fake's second mode. */
  other(options: FakeOptions): this {
    return this.set('other', options);
  }
}

/** A search driver over the fake client, for the tests of the base; one index, `items`, exists. */
export class FakeEngine extends SearchEngine<FakeClient> {
  /** When set, `open` fails with it. */
  failOpen: Error | undefined;
  /** The options the setup collected. */
  readonly options: Readonly<FakeSetupOptions>;

  static create(name?: string): FakeSetup {
    return new FakeSetup(name, (o, n) => new FakeEngine(n, o), ['fake', 'other']);
  }

  protected constructor(name: string | undefined, options: Readonly<FakeSetupOptions>) {
    super('fake', name, options.search?.timeoutMs);
    this.options = options;
  }

  protected open(): Promise<FakeClient> {
    if (this.failOpen !== undefined) {
      return Promise.reject(this.failOpen);
    }
    return Promise.resolve({
      calls: [],
      documents: new Map(),
      shapes: new Map(),
      queries: [],
      isClosed: false,
    });
  }

  protected shut(native: FakeClient): Promise<void> {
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
    return e instanceof FakeLibraryError && e.kind === 'quota' ? SearchQuotaError : undefined;
  }

  /** Records the call, waits for `hold`, then throws `next` once or gives the value. */
  private async _next<T>(native: FakeClient, call: string, value: T): Promise<T> {
    native.calls.push(call);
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
    return new FakeSetup(name, (o, n) => new OtherEngine(n, o), ['fake', 'other']);
  }
}
