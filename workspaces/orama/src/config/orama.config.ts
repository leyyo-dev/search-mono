import { Config, Field, Sealed } from '@leyyo/core';
import type { SearchOptions } from '@leyyo/search';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `SearchOramaConfig`, its token in `.configure(...)`. */
export const SEARCH_ORAMA_CONFIG = FQN.of('SearchOramaConfig');

/**
 * The options of an Orama engine: the options of Orama that a value carries. Its components (a
 * tokenizer with stemming and stop words), plugins, `boost` and `relevance` go to `.native(...)`.
 */
export interface SearchOramaOptions extends SearchOptions {
  /** The language of the default tokenizer (`english`, `turkish`, ...); `english` when missing. */
  readonly language?: string | undefined;
  /** How many edits a word of a query may be off; `0` when missing. */
  readonly tolerance?: number | undefined;
}

/**
 * The config of an Orama engine, `SEARCH_ORAMA_*`, read only when an engine uses it
 * (`.configure(SEARCH_ORAMA_CONFIG)`). Orama reads no environment variable of its own, so there
 * are no aliases.
 */
@Config(SEARCH_ORAMA_CONFIG, { prefix: 'SEARCH_ORAMA', onDemand: true })
export class SearchOramaConfig implements SearchOramaOptions {
  /** `SEARCH_ORAMA_LANGUAGE`: the language of the default tokenizer; `english` when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  language: string | undefined;
  /** `SEARCH_ORAMA_TOLERANCE`: how many edits a word of a query may be off; `0` when missing. */
  @Field('leyyo.core.Integer | undefined')
  tolerance: number | undefined;
  /** `SEARCH_ORAMA_TIMEOUT_MS`: how long a call may take; 5 minutes when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /**
   * `SEARCH_ORAMA_EAGER`: the engine opens at start; off when missing (it opens on its first call).
   * `SEARCH_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}
