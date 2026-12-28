import { Config, Field } from '@leyyo/core';
import type { SearchOptions } from '@leyyo/search';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `SearchMinisearchConfig`, its token in `.configure(...)`. */
export const SEARCH_MINISEARCH_CONFIG = FQN.of('SearchMinisearchConfig');

/**
 * The options of a MiniSearch engine: the search options of MiniSearch that a value carries. The
 * tokenizer, `processTerm`, `boost` and the other options go to `.native(...)`.
 */
export interface SearchMinisearchOptions extends SearchOptions {
  /**
   * How far a word may be off: below `1` a share of its length, from `1` a number of edits; no
   * fuzzy matching when missing.
   */
  readonly fuzzy?: number | undefined;
  /** The most edits `fuzzy` allows; MiniSearch's `6` when missing. */
  readonly maxFuzzy?: number | undefined;
  /** Whether every word also matches as a prefix (`true`) or none (`false`); the last only when missing. */
  readonly prefix?: boolean | undefined;
}

/**
 * The config of a MiniSearch engine, `SEARCH_MINISEARCH_*`, read only when an engine uses it
 * (`.configure(SEARCH_MINISEARCH_CONFIG)`). MiniSearch reads no environment variable of its own,
 * so there are no aliases.
 */
@Config(SEARCH_MINISEARCH_CONFIG, { prefix: 'SEARCH_MINISEARCH', onDemand: true })
export class SearchMinisearchConfig implements SearchMinisearchOptions {
  /** `SEARCH_MINISEARCH_FUZZY`: how far a word may be off; no fuzzy matching when missing. */
  @Field('number | undefined')
  fuzzy: number | undefined;
  /** `SEARCH_MINISEARCH_MAX_FUZZY`: the most edits `fuzzy` allows. */
  @Field('leyyo.core.Integer | undefined')
  maxFuzzy: number | undefined;
  /** `SEARCH_MINISEARCH_PREFIX`: every word a prefix, or none; the last only when missing. */
  @Field('boolean | undefined')
  prefix: boolean | undefined;
  /** `SEARCH_MINISEARCH_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_MINISEARCH_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}
