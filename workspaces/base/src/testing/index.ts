// The memory engine, here like the memory implementations of the other leyyo data sources; it is
// still exported from `@leyyo/search` too.
export {
  SearchMemory,
  SearchMemorySetup,
  type MemorySearchData,
  type MemorySearchIndex,
} from './memory.ts';
