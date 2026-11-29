import { ipcMain, MessageChannelMain } from 'electron'
import type {
  IpcMainEvent,
  IpcMainInvokeEvent,
  MessagePortMain,
  WebContents,
} from 'electron'
import { channels } from '../shared/ipc'
import type { Place } from '../shared/places'
import { isTrustedSender } from './security'

/**
 * What the main process answers on ipcMain, only for this app's frames and,
 * while developing, the dev server's: a lock, a new page in place of the one
 * asking, and a port to the vault host for each page, which its preload asks
 * for once.
 */
export function listenToPages(
  devOrigin: string | undefined,
  {
    lock,
    replace,
    connect,
  }: {
    lock: () => void
    replace: (page: WebContents, place: Place | null) => void
    connect: (port: MessagePortMain) => void
  },
): void {
  const trusted = (event: IpcMainEvent | IpcMainInvokeEvent) =>
    isTrustedSender(event.senderFrame?.origin, devOrigin)
  ipcMain.handle('vault:lock', (event, payload: unknown) => {
    if (!trusted(event)) throw new Error('forbidden')
    if (!channels['vault:lock'].safeParse(payload).success)
      throw new Error('invalid-argument')
    lock()
  })
  ipcMain.handle('page:replace', (event, payload: unknown) => {
    if (!trusted(event)) throw new Error('forbidden')
    const place = channels['page:replace'].safeParse(payload)
    if (!place.success) throw new Error('invalid-argument')
    replace(event.sender, place.data)
  })
  ipcMain.on('vault:port', (event) => {
    const frame = event.senderFrame
    if (!frame || !trusted(event)) return
    const { port1, port2 } = new MessageChannelMain()
    connect(port2)
    frame.postMessage('vault:port', null, [port1])
  })
}
