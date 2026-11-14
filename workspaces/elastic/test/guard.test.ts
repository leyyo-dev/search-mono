import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/search-elastic', () => import('@leyyo/search-elastic'));
