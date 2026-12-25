import { createStepBooks } from '@leyyo/migrate';
import type { SearchBase } from '@leyyo/search';

const books = createStepBooks<SearchBase>('search');

/**
 * The migrations of the search engines, written in code:
 * `searchMigrations.define({ connection, version, name, up })`: indexes, their fields and
 * settings, a reindex into a new index and the switch of an alias.
 */
export const searchMigrations = books.migrations;

/**
 * The seeds of the search engines, written in code:
 * `searchSeeds.define({ connection, environments, version, name, run })`.
 */
export const searchSeeds = books.seeds;
