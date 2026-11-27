import { createRequire } from 'node:module';

/** The HTTP client of `manticoresearch`: the address, the timeout and the credentials of every call. */
export interface ManticoreApiClient {
  /** The address of the server, `http://localhost:9308` style. */
  basePath: string;
  /** The timeout of every call, in milliseconds; 60 000 by default. */
  timeout: number;
  /** Headers of every call. */
  defaultHeaders: Record<string, string>;
  /** The credentials of the calls that take them. */
  readonly authentications: {
    readonly basicAuth: { type: 'basic'; username?: string; password?: string };
    readonly bearerAuth: { type: 'bearer'; accessToken?: string };
  };
  /**
   * Sends a request: the path, the method, the path, query, header and form parameters, the body,
   * the credentials to apply, the content types, the accepted types, the type of the answer (`null`
   * for none: the answer is read from `response.text`) and another base path.
   */
  callApi(
    path: string,
    method: string,
    pathParams: Record<string, unknown>,
    queryParams: Record<string, unknown>,
    headerParams: Record<string, unknown>,
    formParams: Record<string, unknown>,
    body: unknown,
    authNames: readonly string[],
    contentTypes: readonly string[],
    accepts: readonly string[],
    returnType: unknown,
    apiBasePath: string | null,
  ): Promise<{ data: unknown; response: { status: number; text: string } }>;
}

/** The answer of the SQL endpoint: an array of statement results with `rawResponse`. */
export interface ManticoreSqlResponse {
  /** The parsed answer. */
  getActualInstance(): unknown;
}

/** The SQL endpoint (`/sql`) of the server. */
export interface ManticoreUtilsApi {
  /** Runs SQL statements, separated by `;`; `rawResponse: true` gives every result as it is. */
  sql(body: string, options?: { readonly rawResponse?: boolean }): Promise<ManticoreSqlResponse>;
}

/** The document endpoints (`/insert`, `/replace`, `/update`, `/delete`, `/bulk`) of the server. */
export interface ManticoreIndexApi {
  /** Inserts a document. */
  insert(request: object): Promise<unknown>;
  /** Inserts or replaces a document. */
  replace(request: object): Promise<unknown>;
  /** Updates attributes of documents. */
  update(request: object): Promise<unknown>;
  /** Deletes documents. */
  delete(request: object): Promise<unknown>;
  /** Runs NDJSON operations. */
  bulk(body: string): Promise<unknown>;
}

/** The search endpoint (`/search`) of the server. */
export interface ManticoreSearchApi {
  /** Runs a search of the JSON API. */
  search(request: object): Promise<unknown>;
}

/**
 * The parts of `manticoresearch` the driver uses, typed: the package ships no types. Every class
 * of the package is there at runtime.
 */
export interface ManticoreLibrary {
  /** The HTTP client; `new ApiClient('http://localhost:9308')`. */
  readonly ApiClient: new (basePath?: string) => ManticoreApiClient;
  /** The SQL endpoint. */
  readonly UtilsApi: new (client?: ManticoreApiClient) => ManticoreUtilsApi;
  /** The document endpoints. */
  readonly IndexApi: new (client?: ManticoreApiClient) => ManticoreIndexApi;
  /** The search endpoint. */
  readonly SearchApi: new (client?: ManticoreApiClient) => ManticoreSearchApi;
}

/** Loads `manticoresearch` on its first use, so importing the driver loads no library. */
export interface ManticoreLoader {
  /** The official client of Manticore Search, loaded once (a CommonJS package without types). */
  load(): ManticoreLibrary;
}

class ManticoreLoaderImpl implements ManticoreLoader {
  private _library: ManticoreLibrary | undefined;

  load(): ManticoreLibrary {
    this._library ??= createRequire(import.meta.url)('manticoresearch') as ManticoreLibrary;
    return this._library;
  }
}

/** Loads `manticoresearch` on its first use (when an engine opens). */
export const manticoreLoader: ManticoreLoader = new ManticoreLoaderImpl();
