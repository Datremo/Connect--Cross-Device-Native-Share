/** When this version of the app was built (ms; 0 in development). Set by vite.config.ts. */
declare const __BUILD__: number
export const BUILD: number = __BUILD__

/** A connected device runs a newer version: check for an update now. */
export const NEWER_BUILD_EVENT = 'connect:newer-build'
