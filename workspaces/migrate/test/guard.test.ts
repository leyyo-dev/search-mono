import { guardSuite } from '@leyyo/test/vitest';

guardSuite(2, '@leyyo/search-migrate', () => import('@leyyo/search-migrate'));
