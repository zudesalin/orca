import { homedir } from 'node:os'
import { join } from 'node:path'

export type WecomServiceConfig = {
  serviceBaseUrl: string
  tokenFilePath: string
  defaultTimeoutMs: number
  /** Sending drives the WeCom window, far slower than reading or saving a draft. */
  sendTimeoutMs: number
}

/** The one place that names the local WeCom listener; add further data sources here. */
export const WECOM_SERVICE_CONFIG: WecomServiceConfig = {
  serviceBaseUrl: 'http://127.0.0.1:47823',
  tokenFilePath: join(homedir(), '.orca', 'bots', 'ai', 'wecom-listener', 'panel-token.txt'),
  defaultTimeoutMs: 8000,
  sendTimeoutMs: 110_000
}
