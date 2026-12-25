import { connect, createServer, type Server, type Socket } from 'node:net';

/**
 * A proxy on 127.0.0.1 before a Redis server. After `freeze()` the sockets open by then stay open
 * and get no answer any more, like a server lost without a reset; later sockets work.
 */
export class FrozenProxy {
  private readonly _server: Server;
  private readonly _backends = new Map<Socket, Socket>();

  private constructor(port: number, host: string) {
    this._server = createServer((socket) => {
      const backend = connect(port, host);
      this._backends.set(socket, backend);
      socket.pipe(backend).pipe(socket);
      for (const [one, other] of [
        [socket, backend],
        [backend, socket],
      ] as const) {
        one.on('error', () => other.destroy());
        one.on('close', () => other.destroy());
      }
    });
  }

  /** Starts a proxy before the server of the URL. */
  static async start(url: string): Promise<FrozenProxy> {
    const { hostname, port } = new URL(url);
    const proxy = new FrozenProxy(Number(port === '' ? 6379 : port), hostname);
    await new Promise<void>((resolve) => proxy._server.listen(0, '127.0.0.1', resolve));
    return proxy;
  }

  /** A URL of the server that goes through the proxy. */
  through(url: string): string {
    const address = this._server.address();
    const through = new URL(url);
    through.hostname = '127.0.0.1';
    through.port = typeof address === 'object' && address !== null ? String(address.port) : '';
    return through.href;
  }

  /** The sockets open now get no answer any more. */
  freeze(): void {
    for (const [socket, backend] of this._backends) {
      socket.unpipe(backend);
      backend.unpipe(socket);
      backend.pause();
      socket.resume();
    }
  }

  /** Stops the proxy and drops its sockets. */
  async stop(): Promise<void> {
    for (const socket of this._backends.keys()) {
      socket.destroy();
    }
    await new Promise((resolve) => this._server.close(resolve));
  }
}
