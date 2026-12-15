/** The types of what the tests use of actions.js, which reaches a page as plain script. */
export interface Action {
  verb: string
  name: string | null
  targets: string[]
}
export interface Binding {
  keys: string[]
  actions: Action[]
}
export function parseActions(value: string): Action[] | null
export function parseHover(value: string): Action[] | null
export function parseKeys(value: string): Binding[] | null
export function installActions(): void
