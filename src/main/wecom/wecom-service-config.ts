import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type WecomServiceConfig = {
  serviceBaseUrl: string
  /** Each bot installs its listener at <botsDirectory>/<any name>/wecom-listener/. */
  botsDirectory: string
  defaultTimeoutMs: number
  /** Sending drives the WeCom window, far slower than reading or saving a draft. */
  sendTimeoutMs: number
}

/** The one place that names the local WeCom listener; add further data sources here. */
export const WECOM_SERVICE_CONFIG: WecomServiceConfig = {
  serviceBaseUrl: 'http://127.0.0.1:47823',
  botsDirectory: join(homedir(), '.orca', 'bots'),
  defaultTimeoutMs: 8000,
  sendTimeoutMs: 110_000
}

/** Looked up on every read, so a listener installed or restarted later is found without a relaunch. */
export async function findPanelTokenFilePath(botsDirectory: string): Promise<string | undefined> {
  let botNames: string[]
  try {
    botNames = await readdir(botsDirectory)
  } catch {
    return undefined
  }
  let newestPath: string | undefined
  let newestModifiedMs = -Infinity
  for (const botName of botNames) {
    const candidatePath = join(botsDirectory, botName, 'wecom-listener', 'panel-token.txt')
    const candidateStat = await stat(candidatePath).catch(() => undefined)
    // Several bots may each have run a listener; only the latest one still holds the live token.
    if (candidateStat?.isFile() && candidateStat.mtimeMs > newestModifiedMs) {
      newestPath = candidatePath
      newestModifiedMs = candidateStat.mtimeMs
    }
  }
  return newestPath
}
