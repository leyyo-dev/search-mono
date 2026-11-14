import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/search-postgres', () => import('@leyyo/search-postgres'));
