import { HookSet, type SourceHook } from '@leyyo/core';

/**
 * The hook of the search engines (`docs/hooks.md` of leyyo/common-mono): `opened` when a
 * connection opens, `closed` when it closes. Attached with `searches.hook(...)`.
 */
export type SearchHook = SourceHook;

/** The hooks attached with `searches.hook(...)`; the base sends them its events. */
export const searchHooks = new HookSet<SearchHook>('search', '@leyyo/search');
