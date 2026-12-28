import { Config, Field, Sealed } from '@leyyo/core';
import type { SearchOptions } from '@leyyo/search';
import type { FlexPreset } from '../flex-preset.ts';
import type { FlexTokenize } from '../flex-tokenize.ts';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `SearchFlexConfig`, its token in `.configure(...)`. */
export const SEARCH_FLEX_CONFIG = FQN.of('SearchFlexConfig');

/**
 * The options of a FlexSearch engine: the options of FlexSearch's `Index` that a value carries.
 * Its encoder, the context and a score function of its own go to `.native(...)`.
 */
export interface SearchFlexOptions extends SearchOptions {
  /** A preset of FlexSearch; the other options and the default `tokenize` win over it. */
  readonly preset?: FlexPreset | undefined;
  /** How words are matched; `forward` (every word also as a prefix) when missing. */
  readonly tokenize?: FlexTokenize | undefined;
  /** How many steps of relevance FlexSearch scores in; its own default when missing. */
  readonly resolution?: number | undefined;
  /** Whether the texts are written right to left. */
  readonly rtl?: boolean | undefined;
}

/**
 * The config of a FlexSearch engine, `SEARCH_FLEX_*`, read only when an engine uses it
 * (`.configure(SEARCH_FLEX_CONFIG)`). FlexSearch reads no environment variable of its own, so
 * there are no aliases.
 */
@Config(SEARCH_FLEX_CONFIG, { prefix: 'SEARCH_FLEX', onDemand: true })
export class SearchFlexConfig implements SearchFlexOptions {
  /** `SEARCH_FLEX_PRESET`: a preset of FlexSearch. */
  @Field('leyyo.search.flex.FlexPreset | undefined')
  @Sealed()
  preset: FlexPreset | undefined;
  /** `SEARCH_FLEX_TOKENIZE`: how words are matched; `forward` when missing. */
  @Field('leyyo.search.flex.FlexTokenize | undefined')
  @Sealed()
  tokenize: FlexTokenize | undefined;
  /** `SEARCH_FLEX_RESOLUTION`: how many steps of relevance FlexSearch scores in. */
  @Field('leyyo.core.Integer | undefined')
  @Sealed()
  resolution: number | undefined;
  /** `SEARCH_FLEX_RTL`: whether the texts are written right to left. */
  @Field('boolean | undefined')
  @Sealed()
  rtl: boolean | undefined;
  /** `SEARCH_FLEX_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_FLEX_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}
