/**
 * The reader's own script for a document of a snapshot (draft -01, Sections 7.1 to 7.3). No script a file carries runs (the policy of core/serve.ts
 * refuses them all); what a page does on a click is done by this, which the main process puts in each frame of a snapshot: the basic actions in every
 * document, the standard behaviours in those that load a script of `_wsnp/`. The sources are plain JavaScript, put together as text, and reach the
 * page unchanged by the build.
 */
import choices from '../../vendor/pagekeep-offline/choices.js?raw'
import disclosure from '../../vendor/pagekeep-offline/disclosure.js?raw'
import editors from '../../vendor/pagekeep-offline/editors.js?raw'
import index from '../../vendor/pagekeep-offline/index.js?raw'
import lightbox from '../../vendor/pagekeep-offline/lightbox.js?raw'
import modal from '../../vendor/pagekeep-offline/modal.js?raw'
import pager from '../../vendor/pagekeep-offline/pager.js?raw'
import sequence from '../../vendor/pagekeep-offline/sequence.js?raw'
import slider from '../../vendor/pagekeep-offline/slider.js?raw'
import splitter from '../../vendor/pagekeep-offline/splitter.js?raw'
import tabs from '../../vendor/pagekeep-offline/tabs.js?raw'
import toggles from '../../vendor/pagekeep-offline/toggles.js?raw'
import actions from './actions.js?raw'
import behaviours from './behaviours.js?raw'
import clicks from './clicks.js?raw'

export interface ReaderOptions {
  /** The host of the snapshot (`wsnp://<host>/`). */
  host: string
  /** The files of the archive under `_wsnp/`. */
  files: string[]
}

/** The sources are modules, each a function or two: without their imports and exports they are one script. */
const plain = (source: string): string => source.replace(/^import .*$/gm, '').replace(/^export /gm, '')

const BODY = [choices, disclosure, editors, lightbox, modal, pager, sequence, slider, splitter, tabs, toggles, index, actions, clicks, behaviours].map(plain).join('\n')

export function readerScript(options: ReaderOptions): string {
  return `(() => {
if (Object.prototype.hasOwnProperty.call(window, '__wsnpReader')) return
Object.defineProperty(window, '__wsnpReader', { value: true })
${BODY}
installActions()
recordClicks()
runBehaviours(${JSON.stringify(options)}, OFFLINE_MODULES)
})()`
}
