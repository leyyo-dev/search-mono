import { config, DeveloperError, EnvironmentItems, logger, systemInfo, tasks } from '@leyyo/core';
import {
  migrateLock,
  type MigrateHistoryRow,
  type MigrateKind,
  type MigrateSession,
  type MigrateStep,
  type MigrateTarget,
  MigrateLeaseLostError,
} from '@leyyo/migrate';
import type { SearchBase } from '@leyyo/search';
import { SearchMigrateConfig } from './config/migrate.config.ts';
import { searchMigrations, searchSeeds } from './steps.ts';

const log = logger.named('leyyo.search.SearchMigrateTarget');

/**
 * The start of the record of the history, on an engine with records: a JSON object, a field per
 * step, in `leyyo-migrate:history:<service>:<connection>`. Until 2026-12-25 it was the whole key,
 * one history for every application on the engine; it is still read for the steps of this one.
 */
export const SEARCH_MIGRATE_HISTORY_KEY = 'leyyo-migrate:history';
/**
 * The index of the histories on an engine without records: a document per application and
 * connection (`<service>__<connection>`) whose `steps` hold the JSON object; `history` is the one
 * of every application until 2026-12-25.
 */
export const SEARCH_MIGRATE_INDEX = 'leyyo_migrations';
/** The document of the history every application shared until 2026-12-25. */
const SHARED_DOCUMENT = 'history';
/** The kinds of steps, as the fields of the history start. */
const KINDS: readonly MigrateKind[] = ['migration', 'seed'];

/** A step in the history. */
interface HistoryEntry {
  readonly name: string;
  readonly checksum: string | null;
  readonly appliedAt: string;
  readonly durationMs: number;
}

/** Where the history is: read with what was read, written from it. */
interface HistoryStore {
  read(): Promise<{
    readonly raw: string | undefined;
    readonly entries: Readonly<Record<string, HistoryEntry>>;
  }>;
  write(raw: string | undefined, next: string): Promise<void>;
}

/** The entries of a history text. */
function entriesOf(raw: string | undefined): Readonly<Record<string, HistoryEntry>> {
  return raw === undefined ? {} : (JSON.parse(raw) as Record<string, HistoryEntry>);
}

/**
 * The migrations of one search engine. On an engine with records (`hasRecords`) the history is a
 * record written with `setRecordIf` and the lock is `migrateLock` of `@leyyo/migrate` (on
 * `@leyyo/lock`, in the lock store the application attaches), so pods may run them at start. On an engine without (Meilisearch, Typesense, Algolia, Azure AI
 * Search, Manticore) nothing keeps two processes apart, so they run only from a task
 * (`leyyo run search.migrate`, one process of a deploy job), with the history a document of the
 * index `leyyo_migrations`. Steps are code; an engine has no transaction, so a failing step may
 * leave part of its work done (and not recorded): steps are written to run again (`ensureIndex`,
 * a reindex into an index of its own and an alias switched at the end).
 */
export class SearchMigrateTarget implements MigrateTarget<SearchBase> {
  readonly area = 'search';
  readonly tech: string;
  readonly name: string;

  constructor(private readonly _engine: SearchBase) {
    this.tech = _engine.tech;
    this.name = _engine.name;
  }

  /** The record that holds the history of this application on the engine. */
  get historyKey(): string {
    return `${SEARCH_MIGRATE_HISTORY_KEY}:${this._service()}:${this.name}`;
  }

  /** The document of `leyyo_migrations` that holds it, on an engine without records. */
  get historyDocument(): string {
    return `${this._service()}__${this.name}`;
  }

  /**
   * The history without the lock, read from the engine as it is: its record, or on an engine
   * without records its document of `leyyo_migrations`; an empty list while it is missing, which
   * it never creates.
   */
  async applied(): Promise<readonly MigrateHistoryRow[]> {
    if (this._engine.hasRecords) {
      return this._rowsOf((await this._recordHistory().read()).entries);
    }
    if (!(await this._engine.hasIndex(SEARCH_MIGRATE_INDEX))) {
      return [];
    }
    return this._rowsOf((await this._indexHistory().read()).entries);
  }

  /**
   * Holds the lock of the engine while `work` runs (none on an engine without records, which
   * runs only in a task), the history read from its record or its document.
   * @throws {DeveloperError} `leyyo.search.migrate.task-only` on an engine without records outside
   * a task; the developer error of `migrateLock` when the application attached no lock store.
   */
  async locked<T>(work: (session: MigrateSession<SearchBase>) => Promise<T>): Promise<T> {
    if (this._engine.hasRecords) {
      const store = this._recordHistory();
      return migrateLock.hold((held) => work(this._session(store, () => held.check())), {
        connection: `${this.tech}/${this.name}`,
      });
    }
    if (!tasks.isTask) {
      throw new DeveloperError(
        'leyyo.search.migrate.task-only',
        `The migrations of ${this.tech} (${this.name}) run only from a task`,
        {
          connection: this.name,
          driver: this.tech,
          hint: `${this.tech} has no conditional write, so nothing keeps two pods that start together from running the same step; one process of a deploy job runs them instead (decided 2026-11-20).`,
          fix: `Run them with \`leyyo run search.migrate\` (and search.seed) in a job before the pods start, and leave SEARCH_MIGRATE_ON_START and SEARCH_SEED_ON_START off for an application on ${this.tech}.`,
        },
      );
    }
    return work(this._session(await this._documentHistory(), () => Promise.resolve()));
  }

  /** The history as a record of the engine. */
  private _recordHistory(): HistoryStore {
    return {
      read: async () => {
        const raw = await this._engine.getRecord(this.historyKey);
        const shared = await this._engine.getRecord(SEARCH_MIGRATE_HISTORY_KEY);
        return { raw, entries: { ...this._ownOf(entriesOf(shared)), ...entriesOf(raw) } };
      },
      write: async (raw, next) => {
        // Only the holder of the lock writes the history; the compare guards all the same.
        if (!(await this._engine.setRecordIf(this.historyKey, raw, next))) {
          // Another runner wrote the history since it was read: the lock no longer guards this
          // run, so it stops; the step stays unrecorded and runs again on the next run.
          throw new MigrateLeaseLostError({ connection: `${this.tech}/${this.name}` });
        }
      },
    };
  }

  /** The history as a document of `leyyo_migrations`, made when it is missing. */
  private async _documentHistory(): Promise<HistoryStore> {
    await this._engine.ensureIndex(SEARCH_MIGRATE_INDEX, { fields: { steps: 'text' } });
    return this._indexHistory();
  }

  /** The history as the document of `leyyo_migrations`, which must exist. */
  private _indexHistory(): HistoryStore {
    return {
      read: async () => {
        const documents = await this._engine.get(SEARCH_MIGRATE_INDEX, [
          this.historyDocument,
          SHARED_DOCUMENT,
        ]);
        const stepsOf = (id: string): string | undefined => {
          const steps = documents.find((d) => d.id === id)?.['steps'];
          return typeof steps === 'string' ? steps : undefined;
        };
        const raw = stepsOf(this.historyDocument);
        return {
          raw,
          entries: { ...this._ownOf(entriesOf(stepsOf(SHARED_DOCUMENT))), ...entriesOf(raw) },
        };
      },
      write: async (_raw, next) => {
        await this._engine.upsert(SEARCH_MIGRATE_INDEX, [
          { id: this.historyDocument, steps: next },
        ]);
      },
    };
  }

  /** The name of the application in the histories, fit for the id of a document on every engine. */
  private _service(): string {
    const service = config.get(SearchMigrateConfig).service ?? systemInfo.serviceName ?? 'unknown';
    return service.replaceAll(/[^A-Za-z0-9_-]/g, '-');
  }

  /**
   * The steps of this application in the history that every application on the engine shared until
   * 2026-12-25: the ones whose version and name are those of a step of the connection. A step of
   * another application under the same version is pending here, as it never ran for this one.
   */
  private _ownOf(
    shared: Readonly<Record<string, HistoryEntry>>,
  ): Readonly<Record<string, HistoryEntry>> {
    const steps = [
      ...searchMigrations.list(this.name),
      ...EnvironmentItems.flatMap((e) => searchSeeds.list(this.name, e)),
    ];
    const names = new Map(steps.map((s) => [`${s.kind}:${String(s.version)}`, s.name]));
    const own: Record<string, HistoryEntry> = {};
    for (const [field, entry] of Object.entries(shared)) {
      const name = names.get(field);
      if (name === entry.name) {
        own[field] = entry;
      } else if (name !== undefined) {
        log.warn('A step of the shared history belongs to another application', {
          engine: this.name,
          step: field,
          name,
          recorded: entry.name,
        });
      }
    }
    return own;
  }

  /** The session of the engine over a history; `check` stops a step once the lock is lost. */
  private _session(history: HistoryStore, check: () => Promise<void>): MigrateSession<SearchBase> {
    return {
      applied: async () => this._rowsOf((await history.read()).entries),
      apply: async (step: MigrateStep<SearchBase>): Promise<number> => {
        // Another process may hold the lock by now: no step runs without it.
        await check();
        const startedAt = Date.now();
        await step.run?.(this._engine);
        const durationMs = Date.now() - startedAt;
        const { raw, entries } = await history.read();
        const next: Record<string, HistoryEntry> = {
          ...entries,
          [`${step.kind}:${String(step.version)}`]: {
            name: step.name,
            checksum: step.checksum ?? null,
            appliedAt: new Date(startedAt).toISOString(),
            durationMs,
          },
        };
        await check();
        await history.write(raw, JSON.stringify(next));
        return durationMs;
      },
    };
  }

  /** The rows of the engine from the history. */
  private _rowsOf(entries: Readonly<Record<string, HistoryEntry>>): readonly MigrateHistoryRow[] {
    return Object.entries(entries).flatMap(([field, entry]) => {
      const [kind, version] = field.split(':');
      if (!KINDS.includes(kind as MigrateKind) || version === undefined) {
        return [];
      }
      return [
        {
          kind: kind as MigrateKind,
          version: Number(version),
          name: entry.name,
          checksum: entry.checksum,
        },
      ];
    });
  }
}
