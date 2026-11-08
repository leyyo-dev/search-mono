import type { DocumentCouchbaseOptions } from '@leyyo/document-couchbase';

/** A key of the tests: `SEARCH_COUCHBASE_*`, else `DOCUMENT_COUCHBASE_*`, as the config falls back. */
const key = (field: string): string | undefined =>
  process.env[`SEARCH_COUCHBASE_${field}`] ?? process.env[`DOCUMENT_COUCHBASE_${field}`];

const url = key('URL');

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
        username: key('USERNAME') ?? 'Administrator',
        password: process.env['SEARCH_COUCHBASE_PASSWORD'],
        bucket: key('BUCKET') ?? 'leyyo_test',
        scope: key('SCOPE'),
      };
