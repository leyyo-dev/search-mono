import { testTool } from '@leyyo/core/testing';
import type { DocumentCouchbaseOptions } from '@leyyo/document-couchbase';

/** A key of the tests: `SEARCH_COUCHBASE_*`, else `DOCUMENT_COUCHBASE_*`, as the config falls back. */
const own = testTool.envOf('SEARCH_COUCHBASE');
const shared = testTool.envOf('DOCUMENT_COUCHBASE');
const key = (field: string): string | undefined => own[field] ?? shared[field];

const url = key('url');

/**
 * The server of the tests, from `SEARCH_COUCHBASE_*` (`dsr.7.1`) with the fallback of the config to
 * `DOCUMENT_COUCHBASE_*`; the password is read only from `SEARCH_COUCHBASE_PASSWORD`, like a secret
 * of the config. `undefined` without a URL, and the tests against a server are skipped.
 */
export const server: DocumentCouchbaseOptions | undefined =
  url === undefined
    ? undefined
    : {
        url,
        username: key('username') ?? 'Administrator',
        password: own['password'],
        bucket: key('bucket') ?? 'leyyo_test',
        scope: key('scope'),
      };
