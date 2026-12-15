/** The types of what the tests use of actions.js, which reaches a page as plain script. */
export function parseActions(value: string): { verb: string; name: string | null; targets: string[] }[] | null
export function installActions(): void
