import { vi } from 'vitest';

/** Environment keys in the config tests of drivers (the helpers need Vitest). */
class SearchKeys {
  /**
   * Hides the keys of the machine from the tests: every `{prefix}_{field}` is stubbed as unset
   * until `vi.unstubAllEnvs()`.
   */
  hide(prefixes: readonly string[], fields: readonly string[]): void {
    for (const field of fields) {
      for (const prefix of prefixes) {
        vi.stubEnv(`${prefix}_${field}`, undefined);
      }
    }
  }

  /** Runs `run` with the keys stubbed to the values, unset again after it, also when it throws. */
  runWith(values: Readonly<Record<string, string>>, run: () => void): void {
    for (const [key, value] of Object.entries(values)) {
      vi.stubEnv(key, value);
    }
    try {
      run();
    } finally {
      for (const key of Object.keys(values)) {
        vi.stubEnv(key, undefined);
      }
    }
  }
}

/** Environment keys in the config tests of drivers: `searchKeys.runWith({ SEARCH_X_URL }, run)`. */
export const searchKeys = new SearchKeys();
