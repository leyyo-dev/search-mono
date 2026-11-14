import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/search-mongo', () => import('@leyyo/search-mongo'));
