// The shared tests (they need Vitest); `@leyyo/search/testing` loads without it, so a script or
// an example can take its memory drivers and helpers next to those of other packages.
export { searchKeys } from './keys.ts';
export { searchSuite, type SearchSuiteTarget } from './suite.ts';
