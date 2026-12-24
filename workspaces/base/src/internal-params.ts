/**
 * The params of the package's errors that tell the inside of the service: the code that catches
 * an error reads them and the log writes them, but no caller gets them (`internalParams` of
 * `@ErrorDef`), so the default answer names no connection, driver or index of the engine. The
 * `reason`, the `field` and the limits stay: the caller needs them to mend its search. A service
 * that wants one of them in its answer turns the error into its own.
 */
export const SEARCH_INTERNAL_PARAMS: readonly string[] = ['connection', 'driver', 'index'];
