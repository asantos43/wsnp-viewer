import { app, type Session, type WebContents } from 'electron'

/**
 * WebRTC is not a request: neither the policy of a page nor `webRequest` sees it, and a page's script could reach a server with it. It takes all of these
 * to close it: the policy stops its UDP, the proxy, which leads nowhere, stops its TCP, and the resolver rule stops the look-up of a name (which would
 * carry the name to whoever answers for it). The application needs no network at all: its pages come from its own protocols, and a web link opens in the
 * system's browser.
 */
const NOWHERE: Electron.ProxyConfig = {
  mode: 'fixed_servers',
  // (The discard port of this computer, where nothing answers.)
  proxyRules: 'http://127.0.0.1:9',
  // Without this, addresses of this computer and of the local link would go around the proxy.
  proxyBypassRules: '<-loopback>',
}

/** For the whole application, before it is ready: no name is looked up. */
export const sealResolver = (): void => app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')

/** For every session that renders what is in a snapshot, before anything is loaded in it. */
export const sealSession = (ses: Session): Promise<void> => ses.setProxy(NOWHERE)

/** For every web contents that renders what is in a snapshot, before anything is loaded in it. */
export const sealContents = (contents: WebContents): void => contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
