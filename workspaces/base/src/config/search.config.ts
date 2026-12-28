import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `SearchConfig`. */
export const SEARCH_CONFIG = FQN.of('SearchConfig');

/**
 * The settings of every search engine of the process, `SEARCH_*`: operations force an open
 * without code. It wins over the same key of an engine's own config (`SEARCH_ELASTIC_EAGER`) and
 * over its `.configure(...)`.
 */
@Config(SEARCH_CONFIG, { prefix: 'SEARCH' })
export class SearchConfig {
  /**
   * `SEARCH_EAGER`: every engine opens at start (`true`) or on its first call (`false`); when
   * unset each engine's own `eager` decides (off by default, on for the memory engine).
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}
