import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/search-couchbase', () => import('@leyyo/search-couchbase'));
