// The shared tests of the search packages. They need Vitest, so they live in this test-only
// package (a dev dependency); the fakes that need no Vitest stay in `@leyyo/search/testing`.
import './leyyo/guard.ts';

export { searchKeys } from './keys.ts';
export { searchSuite, type SearchSuiteTarget } from './suite.ts';
