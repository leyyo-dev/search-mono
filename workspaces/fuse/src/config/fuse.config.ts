import { Config, Field } from '@leyyo/core';
import type { SearchOptions } from '@leyyo/search';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `SearchFuseConfig`, its token in `.configure(...)`. */
export const SEARCH_FUSE_CONFIG = FQN.of('SearchFuseConfig');

/**
 * The options of a Fuse.js engine: the options of Fuse.js that a value carries, over the defaults
 * of the driver. The others (the tokenizer, a sort function, extended search) go to `.native(...)`.
 */
export interface SearchFuseOptions extends SearchOptions {
  /** How far a word may be off, from `0` (exact parts) to `1` (anything); `0.2` when missing. */
  readonly threshold?: number | undefined;
  /** How far from `location` a match may be; used only without `ignoreLocation`. */
  readonly distance?: number | undefined;
  /** Where in a text a match is expected; used only without `ignoreLocation`. */
  readonly location?: number | undefined;
  /** Whether a match counts wherever it stands; `true` when missing. */
  readonly ignoreLocation?: boolean | undefined;
  /** Whether the case of letters counts. */
  readonly isCaseSensitive?: boolean | undefined;
  /** Whether accents are ignored. */
  readonly ignoreDiacritics?: boolean | undefined;
  /** The fewest letters a match has. */
  readonly minMatchCharLength?: number | undefined;
}

/**
 * The config of a Fuse.js engine, `SEARCH_FUSE_*`, read only when an engine uses it
 * (`.configure(SEARCH_FUSE_CONFIG)`). Fuse.js reads no environment variable of its own, so there
 * are no aliases.
 */
@Config(SEARCH_FUSE_CONFIG, { prefix: 'SEARCH_FUSE', onDemand: true })
export class SearchFuseConfig implements SearchFuseOptions {
  /** `SEARCH_FUSE_THRESHOLD`: how far a word may be off, `0` to `1`; `0.2` when missing. */
  @Field('number | undefined')
  threshold: number | undefined;
  /** `SEARCH_FUSE_DISTANCE`: how far from `location` a match may be. */
  @Field('leyyo.core.Integer | undefined')
  distance: number | undefined;
  /** `SEARCH_FUSE_LOCATION`: where in a text a match is expected. */
  @Field('leyyo.core.Integer | undefined')
  location: number | undefined;
  /** `SEARCH_FUSE_IGNORE_LOCATION`: whether a match counts wherever it stands; `true` when missing. */
  @Field('boolean | undefined')
  ignoreLocation: boolean | undefined;
  /** `SEARCH_FUSE_IS_CASE_SENSITIVE`: whether the case of letters counts. */
  @Field('boolean | undefined')
  isCaseSensitive: boolean | undefined;
  /** `SEARCH_FUSE_IGNORE_DIACRITICS`: whether accents are ignored. */
  @Field('boolean | undefined')
  ignoreDiacritics: boolean | undefined;
  /** `SEARCH_FUSE_MIN_MATCH_CHAR_LENGTH`: the fewest letters a match has. */
  @Field('leyyo.core.Integer | undefined')
  minMatchCharLength: number | undefined;
  /** `SEARCH_FUSE_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_FUSE_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}
