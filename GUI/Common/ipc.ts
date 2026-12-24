import type { AgentEvent } from './types'

export async function ipcCall<T = unknown>(op: string, args?: Record<string, unknown>): Promise<T> {
  if (!window.uranium || typeof window.uranium.call !== 'function') {
    throw new Error('Uranium backend bridge unavailable.')
  }
  return window.uranium.call<T>(op, args)
}

export function ipcListen(cb: () => void): () => void {
  if (!window.uranium || typeof window.uranium.listen !== 'function') {
    return () => {}
  }
  return window.uranium.listen(cb)
}

export function ipcOnEvent(cb: (ev: AgentEvent) => void): () => void {
  if (!window.uranium || typeof window.uranium.onEvent !== 'function') {
    return () => {}
  }
  return window.uranium.onEvent(cb)
}

export interface CopyLoginUrlResult {
  ok: boolean
  url: string
  code: string
  live: boolean
  defaultUrl: string
  copied: boolean
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false
  try {
    const ok = await ipcCall<boolean>('copyText', { text })
    if (ok) return true
  } catch {
  }
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export async function copyProviderLoginUrl(
  agentKey: string,
  start = true,
): Promise<CopyLoginUrlResult> {
  const res = await ipcCall<CopyLoginUrlResult>('copyLoginUrl', { agentKey, start, timeoutMs: 10000 })
  if (res?.url && !res.copied) {
    const copied = await copyToClipboard(res.url)
    return { ...res, copied }
  }
  return res
}
