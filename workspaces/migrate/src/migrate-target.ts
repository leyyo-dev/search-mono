import { DeveloperError, tasks } from '@leyyo/core';
import {
  migrateLease,
  type LeaseStore,
  type MigrateHistoryRow,
  type MigrateKind,
  type MigrateSession,
  type MigrateStep,
  type MigrateTarget,
  MigrateLeaseLostError,
} from '@leyyo/migrate';
import type { SearchBase } from '@leyyo/search';

/** The record of the lease: `{owner}|{until}`. */
export const SEARCH_MIGRATE_LEASE_KEY = 'leyyo-migrate:lease';
/** The record of the history, on an engine with records: a JSON object, a field per step. */
export const SEARCH_MIGRATE_HISTORY_KEY = 'leyyo-migrate:history';
/**
 * The index of the history on an engine without records: one document (`history`) whose `steps`
 * hold the JSON object.
 */
export const SEARCH_MIGRATE_INDEX = 'leyyo_migrations';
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
 * The lease of an engine's migrations: a record (`setRecordIf` of `@leyyo/search`, written
 * atomically in each engine's own way), taken while it is missing or its holder's time is up,
 * moved on only from the value read. Its time is the clock of the process that wrote it.
 */
class SearchLeaseStore implements LeaseStore {
  constructor(private readonly _engine: SearchBase) {}

  async take(owner: string, until: number): Promise<boolean> {
    const state = `${owner}|${String(until)}`;
    if (await this._engine.setRecordIf(SEARCH_MIGRATE_LEASE_KEY, undefined, state)) {
      return true;
    }
    const now = await this._engine.getRecord(SEARCH_MIGRATE_LEASE_KEY);
    if (now === undefined || Number(now.slice(now.lastIndexOf('|') + 1)) > Date.now()) {
      // Given up just now (the next poll takes it), or still held.
      return false;
    }
    return this._engine.setRecordIf(SEARCH_MIGRATE_LEASE_KEY, now, state);
  }

  async renew(owner: string, until: number): Promise<boolean> {
    const now = await this._engine.getRecord(SEARCH_MIGRATE_LEASE_KEY);
    if (now?.startsWith(`${owner}|`) !== true) {
      return false;
    }
    return this._engine.setRecordIf(SEARCH_MIGRATE_LEASE_KEY, now, `${owner}|${String(until)}`);
  }

  async release(owner: string): Promise<void> {
    const now = await this._engine.getRecord(SEARCH_MIGRATE_LEASE_KEY);
    if (now?.startsWith(`${owner}|`) === true) {
      await this._engine.setRecordIf(SEARCH_MIGRATE_LEASE_KEY, now, undefined);
    }
  }
}

/**
 * The migrations of one search engine. On an engine with records (`hasRecords`) the history is a
 * record and the lock a lease record (`migrateLease` of `@leyyo/migrate` over `setRecordIf`), so
 * pods may run them at start. On an engine without (Meilisearch, Typesense, Algolia, Azure AI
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

  /**
   * Holds the lease of the engine while `work` runs (none on an engine without records, which
   * runs only in a task), the history read from its record or its document.
   * @throws {DeveloperError} `leyyo.search.migrate.task-only` on an engine without records outside
   * a task.
   */
  async locked<T>(work: (session: MigrateSession<SearchBase>) => Promise<T>): Promise<T> {
    if (this._engine.hasRecords) {
      const store = this._recordHistory();
      return migrateLease.hold(
        new SearchLeaseStore(this._engine),
        (held) =>
          work(
            this._session(store, () => {
              held.check();
            }),
          ),
        { connection: `${this.tech}/${this.name}` },
      );
    }
    if (!tasks.isTask) {
      throw new DeveloperError(
        'leyyo.search.migrate.task-only',
        `The migrations of ${this.tech} (${this.name}) run only from a task`,
        {
          engine: this.name,
          tech: this.tech,
          hint: `${this.tech} has no conditional write, so nothing keeps two pods that start together from running the same step; one process of a deploy job runs them instead (decided 2026-11-20).`,
          fix: `Run them with \`leyyo run search.migrate\` (and search.seed) in a job before the pods start, and leave SEARCH_MIGRATE_ON_START and SEARCH_SEED_ON_START off for an application on ${this.tech}.`,
        },
      );
    }
    return work(this._session(await this._documentHistory(), () => undefined));
  }

  /** The history as a record of the engine. */
  private _recordHistory(): HistoryStore {
    return {
      read: async () => {
        const raw = await this._engine.getRecord(SEARCH_MIGRATE_HISTORY_KEY);
        return { raw, entries: entriesOf(raw) };
      },
      write: async (raw, next) => {
        // Only the holder of the lease writes the history; the compare guards all the same.
        if (!(await this._engine.setRecordIf(SEARCH_MIGRATE_HISTORY_KEY, raw, next))) {
          // Another runner wrote the history since it was read: the lease no longer guards this
          // run, so it stops; the step stays unrecorded and runs again on the next run.
          throw new MigrateLeaseLostError({ connection: `${this.tech}/${this.name}` });
        }
      },
    };
  }

  /** The history as a document of `leyyo_migrations`, made when it is missing. */
  private async _documentHistory(): Promise<HistoryStore> {
    await this._engine.ensureIndex(SEARCH_MIGRATE_INDEX, { fields: { steps: 'text' } });
    return {
      read: async () => {
        const [document] = await this._engine.get(SEARCH_MIGRATE_INDEX, ['history']);
        const steps = document?.['steps'];
        const raw = typeof steps === 'string' ? steps : undefined;
        return { raw, entries: entriesOf(raw) };
      },
      write: async (_raw, next) => {
        await this._engine.upsert(SEARCH_MIGRATE_INDEX, [{ id: 'history', steps: next }]);
      },
    };
  }

  /** The session of the engine over a history; `check` stops a step once the lease is lost. */
  private _session(history: HistoryStore, check: () => void): MigrateSession<SearchBase> {
    return {
      applied: async () => this._rowsOf((await history.read()).entries),
      apply: async (step: MigrateStep<SearchBase>): Promise<number> => {
        // Another process may hold the lease by now: no step runs without it.
        check();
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
        check();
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
