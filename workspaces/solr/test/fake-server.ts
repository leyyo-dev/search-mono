import type { ProviderFactory } from '@leyyo/core';
import {
  HttpClientProvider,
  HttpClientSetup,
  type HttpClientReply,
  type HttpClientRequest,
  type HttpClientSetupOptions,
} from '@leyyo/http';

const encoder = new TextEncoder();

/**
 * An http-client provider that answers like Solr to what the tests need: the health check and
 * the Collections API's LIST, with no collection. `next` answers the next request instead.
 */
export class FakeSolrServer extends HttpClientProvider<undefined> {
  readonly native = undefined;
  /** The requests it got. */
  readonly sent: HttpClientRequest[] = [];
  /** The requests whose URL it matches never get an answer. */
  hangs: RegExp | undefined;
  /** The URLs of the requests aborted while they waited. */
  readonly aborted: string[] = [];
  /** When set, the next request answers it. */
  next: { status: number; text: string } | undefined;

  static create(): HttpClientSetup<FakeSolrServer> {
    const factory: ProviderFactory<FakeSolrServer, HttpClientSetupOptions> = (o, n) =>
      new FakeSolrServer(n, o);
    return new HttpClientSetup(undefined, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<HttpClientSetupOptions>) {
    super('fake-solr', name, options.client);
  }

  send(request: HttpClientRequest): Promise<HttpClientReply> {
    this.sent.push(request);
    if (this.hangs?.test(request.url) === true) {
      // Never answers; ends when the request's signal aborts.
      return new Promise((_, reject) => {
        request.signal?.addEventListener('abort', () => {
          this.aborted.push(request.url);
          reject(new Error('aborted'));
        });
      });
    }
    const next = this.next;
    this.next = undefined;
    if (next !== undefined) {
      return Promise.resolve({
        status: next.status,
        headers: { 'content-type': 'text/plain' },
        body: encoder.encode(next.text),
      });
    }
    const path = new URL(request.url).pathname;
    const body = path.endsWith('/admin/collections')
      ? { responseHeader: { status: 0 }, collections: [] }
      : { responseHeader: { status: 0 }, status: 'OK' };
    return Promise.resolve({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: encoder.encode(JSON.stringify(body)),
    });
  }
}
