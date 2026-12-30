import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { openJournalDomainDatabase } from '../native-chat/agent-session-journal/database/journal-domain-database'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  BOT_SYNC_PACKAGE_BEGIN_METHOD,
  BOT_SYNC_PACKAGE_CHUNK_METHOD,
  BOT_SYNC_PUSH_CHUNK_METHOD,
  BOT_SYNC_PUSH_METHOD,
  BotSyncPushChunkParams,
  BotSyncPushParams,
  BotSyncRequestParams
} from '../../shared/computer-sync/bot-sync-protocol'
import {
  BOTS_SYNC_CHUNKED_RUNTIME_CAPABILITY,
  BOTS_SYNC_PACKAGE_RUNTIME_CAPABILITY
} from '../../shared/bot-runtime-capabilities'
import { createTestSyncStore, makeTestBot } from '../computer-sync/computer-sync-test-fixture'
import type * as BotHomeModule from '../bots/workspaces/bot-home'
import { pushBotSync, pushBotSyncFromEnv } from './bot-sync-runtime'
import type { BotSyncSourceEnv } from './bot-sync-source-transport'
import {
  applyBotSyncPackage,
  receiveBotSyncPushChunk,
  type BotSyncTargetDeps
} from './bot-sync-target'

const appPaths = vi.hoisted(() => ({ userData: '', botsRoot: '', botItemsFile: '' }))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => appPaths.userData
}))
vi.mock('../bots/workspaces/bot-home', async (importOriginal) => {
  const actual = await importOriginal<typeof BotHomeModule>()
  return {
    ...actual,
    botsRootFolder: () => appPaths.botsRoot
  }
})
vi.mock('../bots/items/bot-items-input', () => ({
  botItemsStoreFile: () => appPaths.botItemsFile
}))

const tempDirs: string[] = []

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-sync-protocol-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function seedSession(
  dbFile: string,
  options: { sessionId: string; workspaceId: string; itemIds: string[]; itemText?: string }
): void {
  mkdirSync(dirname(dbFile), { recursive: true })
  const { db } = openJournalDomainDatabase(dbFile)
  try {
    db.prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)').run(
      options.sessionId,
      JSON.stringify({
        schemaVersion: 2,
        sessionId: options.sessionId,
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: options.workspaceId,
          workspaceKind: 'folder'
        },
        provider: 'grok',
        conversationName: 'Chat',
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000
      })
    )
    db.prepare(
      `INSERT INTO journal_chat_state
         (session_id, workspace_id, epoch, last_sequence, retained_sequence, last_activity_at)
       VALUES (?, ?, 'epoch-a', ?, ?, ?)`
    ).run(
      options.sessionId,
      options.workspaceId,
      options.itemIds.length,
      options.itemIds.length,
      1_700_000_000_000
    )
    const insert = db.prepare(
      `INSERT INTO journal_items
         (session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
          kind, message_role, hidden, root, payload_json)
       VALUES (?, 'epoch-a', ?, ?, 1, ?, 0, 1, 'message', 'user', 0, 1, ?)`
    )
    options.itemIds.forEach((itemId, index) => {
      insert.run(
        options.sessionId,
        itemId,
        index + 1,
        index + 1,
        JSON.stringify({
          itemId,
          sequence: index + 1,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: options.itemText ?? itemId }]
          }
        })
      )
    })
  } finally {
    db.close()
  }
}

describe('botSync protocol negotiation', () => {
  it('uses the local runtime package protocol when a paired target is this same computer', async () => {
    const root = makeRoot()
    appPaths.userData = root
    appPaths.botsRoot = join(root, 'bots')
    appPaths.botItemsFile = join(root, 'bot-items.sqlite')
    const selfInstallationId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    writeFileSync(
      join(root, 'host-installation.json'),
      JSON.stringify({ installationId: selfInstallationId })
    )
    mkdirSync(join(root, 'bots', 'alice'), { recursive: true })
    mkdirSync(join(root, 'bots', 'bob'), { recursive: true })
    const fixture = createTestSyncStore(root)
    fixture.store.saveBot(
      makeTestBot({ id: 'bot-1', name: 'Alice', folder: 'alice', folderWorkspaceId: 'fw-a' })
    )
    fixture.store.saveBot(
      makeTestBot({ id: 'bot-2', name: 'Bob', folder: 'bob', folderWorkspaceId: 'fw-b' })
    )
    writeFileSync(join(root, 'bots', 'alice', 'SOUL.md'), 'alice soul')
    seedSession(join(root, 'agent-session-domain.db'), {
      sessionId: 's1',
      workspaceId: folderWorkspaceKey('fw-a'),
      itemIds: ['m1', 'm2']
    })
    const remoteCalls: string[] = []
    const orchestration = {
      listOrchestrationWorkerServers: async () => [
        { environmentId: 'env-windows', name: 'windows' }
      ],
      callOrchestrationWorkerServer: async (
        _selector: string,
        method: string
      ): Promise<unknown> => {
        remoteCalls.push(method)
        if (method === 'status.get') {
          return {
            runtimeId: 'old-runtime',
            appVersion: '1.4.214',
            capabilities: [],
            hostDescriptor: { installationId: selfInstallationId }
          }
        }
        if (method === 'bots.roster') {
          return { bots: [] }
        }
        throw Object.assign(new Error(`Unknown method: ${method}`), { code: 'method_not_found' })
      }
    }
    const runtime = { parts: { host: { store: fixture.store }, orchestration } }
    const request = BotSyncRequestParams.parse({
      sourceBotId: 'bot-1',
      environmentId: 'env-windows',
      targetBotId: 'bot-2',
      createIfMissing: false,
      scopes: { conversations: true, botConfig: true, items: false, projects: false }
    })

    const preview = await pushBotSync(runtime, request, true)
    expect(preview.dryRun).toBe(true)
    expect(preview.stats.sessions).toEqual({ added: 0, skipped: 1 })
    expect(preview.stats.messages).toEqual({ added: 0, skipped: 2 })
    expect(preview.stats.files).toEqual({ added: 1, skipped: 0 })

    const pushed = await pushBotSync(runtime, request, false)
    expect(pushed.dryRun).toBe(false)
    expect(pushed.stats.sessions).toEqual({ added: 0, skipped: 1 })
    expect(pushed.stats.messages).toEqual({ added: 0, skipped: 2 })
    expect(pushed.stats.files).toEqual({ added: 1, skipped: 0 })
    expect(readFileSync(join(root, 'bots', 'bob', 'SOUL.md'), 'utf8')).toBe('alice soul')
    const replay = await pushBotSync(runtime, request, false)
    expect(replay.target.created).toBe(false)
    expect(replay.stats.sessions).toEqual({ added: 0, skipped: 1 })
    expect(replay.stats.messages).toEqual({ added: 0, skipped: 2 })
    expect(replay.stats.files).toEqual({ added: 0, skipped: 1 })
    expect(remoteCalls).toContain('status.get')
    expect(remoteCalls).not.toContain(BOT_SYNC_PACKAGE_BEGIN_METHOD)
    expect(remoteCalls).not.toContain(BOT_SYNC_PACKAGE_CHUNK_METHOD)
  })

  it('falls back to the legacy direct push for an older target without the package protocol', async () => {
    const root = makeRoot()
    const sourceDir = join(root, 'source')
    const targetDir = join(root, 'target')
    mkdirSync(join(sourceDir, 'bots', 'alice'), { recursive: true })
    mkdirSync(join(targetDir, 'bots', 'bob'), { recursive: true })
    const sourceStore = createTestSyncStore(sourceDir)
    const targetStore = createTestSyncStore(targetDir)
    sourceStore.store.saveBot(
      makeTestBot({ id: 'bot-1', name: 'Alice', folder: 'alice', folderWorkspaceId: 'fw-a' })
    )
    targetStore.store.saveBot(
      makeTestBot({ id: 'bot-2', name: 'Bob', folder: 'bob', folderWorkspaceId: 'fw-b' })
    )
    writeFileSync(join(sourceDir, 'bots', 'alice', 'SOUL.md'), 'alice soul')
    seedSession(join(sourceDir, 'agent-session-domain.db'), {
      sessionId: 's1',
      workspaceId: folderWorkspaceKey('fw-a'),
      itemIds: ['m1', 'm2']
    })
    const targetDeps: BotSyncTargetDeps = {
      store: targetStore.store,
      paths: {
        botsRoot: () => join(targetDir, 'bots'),
        agentSessionDbFile: () => join(targetDir, 'agent-session-domain.db'),
        botItemsFile: () => join(targetDir, 'bot-items.sqlite')
      }
    }
    const seenMethods: string[] = []
    const env = {
      store: sourceStore.store,
      paths: {
        botsRoot: () => join(sourceDir, 'bots'),
        agentSessionDbFile: () => join(sourceDir, 'agent-session-domain.db'),
        botItemsFile: () => join(sourceDir, 'bot-items.sqlite')
      },
      orchestration: {
        listOrchestrationWorkerServers: async () => [{ environmentId: 'env-old', name: 'Old PC' }],
        callOrchestrationWorkerServer: async (
          _selector: string,
          method: string,
          params: unknown
        ): Promise<unknown> => {
          seenMethods.push(method)
          if (method === 'status.get') {
            return { runtimeId: 'old-runtime', appVersion: '1.4.214', capabilities: [] }
          }
          if (method === BOT_SYNC_PUSH_METHOD) {
            const parsed = BotSyncPushParams.parse(JSON.parse(JSON.stringify(params)))
            return JSON.parse(JSON.stringify(await applyBotSyncPackage(targetDeps, parsed)))
          }
          throw Object.assign(new Error(`Unknown method: ${method}`), {
            code: 'method_not_found'
          })
        }
      }
    } satisfies BotSyncSourceEnv
    const request = BotSyncRequestParams.parse({
      sourceBotId: 'bot-1',
      environmentId: 'env-old',
      targetBotId: 'bot-2',
      createIfMissing: false,
      scopes: { conversations: true, botConfig: true, items: false, projects: false }
    })

    const pushed = await pushBotSyncFromEnv(env, request, false)
    expect(pushed.stats.sessions).toEqual({ added: 1, skipped: 0 })
    expect(pushed.stats.messages).toEqual({ added: 2, skipped: 0 })
    expect(seenMethods).toContain('status.get')
    expect(seenMethods).toContain(BOT_SYNC_PUSH_METHOD)
    expect(seenMethods).not.toContain(BOT_SYNC_PACKAGE_BEGIN_METHOD)
  })

  it('reports the older target version when its legacy upload cannot fit a large payload', async () => {
    const root = makeRoot()
    const sourceDir = join(root, 'source')
    mkdirSync(join(sourceDir, 'bots', 'alice'), { recursive: true })
    const sourceStore = createTestSyncStore(sourceDir)
    sourceStore.store.saveBot(
      makeTestBot({ id: 'bot-1', name: 'Alice', folder: 'alice', folderWorkspaceId: 'fw-a' })
    )
    const itemIds = Array.from({ length: 40 }, (_, index) => `m${index + 1}`)
    seedSession(join(sourceDir, 'agent-session-domain.db'), {
      sessionId: 's1',
      workspaceId: folderWorkspaceKey('fw-a'),
      itemIds,
      itemText: 'x'.repeat(30_000)
    })
    const seenMethods: string[] = []
    const env = {
      store: sourceStore.store,
      paths: {
        botsRoot: () => join(sourceDir, 'bots'),
        agentSessionDbFile: () => join(sourceDir, 'agent-session-domain.db'),
        botItemsFile: () => join(sourceDir, 'bot-items.sqlite')
      },
      orchestration: {
        listOrchestrationWorkerServers: async () => [{ environmentId: 'env-old', name: 'Old PC' }],
        callOrchestrationWorkerServer: async (
          _selector: string,
          method: string
        ): Promise<unknown> => {
          seenMethods.push(method)
          if (method === 'status.get') {
            return { runtimeId: 'old-runtime', appVersion: '1.4.214', capabilities: [] }
          }
          throw Object.assign(new Error(`Unknown method: ${method}`), {
            code: 'method_not_found'
          })
        }
      }
    } satisfies BotSyncSourceEnv
    const request = BotSyncRequestParams.parse({
      sourceBotId: 'bot-1',
      environmentId: 'env-old',
      targetBotId: 'bot-2',
      createIfMissing: true,
      scopes: { conversations: true, botConfig: false, items: false, projects: false }
    })

    const error = await pushBotSyncFromEnv(env, request, true).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'bot_sync_target_unsupported' })
    expect((error as Error).message).toContain('1.4.214')
    expect((error as Error).message).toMatch(/does not support this sync protocol/u)
    expect(seenMethods).toEqual(['status.get'])
  })

  it('chunks a large legacy push when the older target advertises chunked JSON support', async () => {
    const root = makeRoot()
    const sourceDir = join(root, 'source')
    const targetDir = join(root, 'target')
    mkdirSync(join(sourceDir, 'bots', 'alice'), { recursive: true })
    mkdirSync(join(targetDir, 'bots', 'bob'), { recursive: true })
    const sourceStore = createTestSyncStore(sourceDir)
    const targetStore = createTestSyncStore(targetDir)
    sourceStore.store.saveBot(
      makeTestBot({ id: 'bot-1', name: 'Alice', folder: 'alice', folderWorkspaceId: 'fw-a' })
    )
    targetStore.store.saveBot(
      makeTestBot({ id: 'bot-2', name: 'Bob', folder: 'bob', folderWorkspaceId: 'fw-b' })
    )
    const itemIds = Array.from({ length: 40 }, (_, index) => `m${index + 1}`)
    seedSession(join(sourceDir, 'agent-session-domain.db'), {
      sessionId: 's1',
      workspaceId: folderWorkspaceKey('fw-a'),
      itemIds,
      itemText: 'z'.repeat(30_000)
    })
    const targetDeps: BotSyncTargetDeps = {
      store: targetStore.store,
      paths: {
        botsRoot: () => join(targetDir, 'bots'),
        agentSessionDbFile: () => join(targetDir, 'agent-session-domain.db'),
        botItemsFile: () => join(targetDir, 'bot-items.sqlite')
      }
    }
    const seenMethods: string[] = []
    const env = {
      store: sourceStore.store,
      paths: {
        botsRoot: () => join(sourceDir, 'bots'),
        agentSessionDbFile: () => join(sourceDir, 'agent-session-domain.db'),
        botItemsFile: () => join(sourceDir, 'bot-items.sqlite')
      },
      orchestration: {
        listOrchestrationWorkerServers: async () => [{ environmentId: 'env-old', name: 'Old PC' }],
        callOrchestrationWorkerServer: async (
          _selector: string,
          method: string,
          params: unknown
        ): Promise<unknown> => {
          seenMethods.push(method)
          if (method === 'status.get') {
            return {
              runtimeId: 'old-runtime',
              appVersion: '1.4.300-local.old',
              capabilities: [BOTS_SYNC_CHUNKED_RUNTIME_CAPABILITY]
            }
          }
          if (method === BOT_SYNC_PUSH_CHUNK_METHOD) {
            const parsed = BotSyncPushChunkParams.parse(JSON.parse(JSON.stringify(params)))
            return JSON.parse(JSON.stringify(await receiveBotSyncPushChunk(targetDeps, parsed)))
          }
          throw Object.assign(new Error(`Unknown method: ${method}`), {
            code: 'method_not_found'
          })
        }
      }
    } satisfies BotSyncSourceEnv
    const request = BotSyncRequestParams.parse({
      sourceBotId: 'bot-1',
      environmentId: 'env-old',
      targetBotId: 'bot-2',
      createIfMissing: false,
      scopes: { conversations: true, botConfig: false, items: false, projects: false }
    })

    const pushed = await pushBotSyncFromEnv(env, request, false)
    expect(pushed.stats.sessions).toEqual({ added: 1, skipped: 0 })
    expect(pushed.stats.messages).toEqual({ added: 40, skipped: 0 })
    expect(seenMethods).toContain(BOT_SYNC_PUSH_CHUNK_METHOD)
    expect(seenMethods).not.toContain(BOT_SYNC_PACKAGE_BEGIN_METHOD)
  })

  it('includes the target version when an advertised package method is missing', async () => {
    const root = makeRoot()
    const sourceDir = join(root, 'source')
    mkdirSync(join(sourceDir, 'bots', 'alice'), { recursive: true })
    const sourceStore = createTestSyncStore(sourceDir)
    sourceStore.store.saveBot(
      makeTestBot({ id: 'bot-1', name: 'Alice', folder: 'alice', folderWorkspaceId: 'fw-a' })
    )
    const env = {
      store: sourceStore.store,
      paths: {
        botsRoot: () => join(sourceDir, 'bots'),
        agentSessionDbFile: () => join(sourceDir, 'agent-session-domain.db'),
        botItemsFile: () => join(sourceDir, 'bot-items.sqlite')
      },
      orchestration: {
        listOrchestrationWorkerServers: async () => [{ environmentId: 'env-b', name: 'Other PC' }],
        callOrchestrationWorkerServer: async (
          _selector: string,
          method: string
        ): Promise<unknown> => {
          if (method === 'status.get') {
            return {
              runtimeId: 'runtime-b',
              appVersion: '1.4.317-local.bad',
              capabilities: [BOTS_SYNC_PACKAGE_RUNTIME_CAPABILITY]
            }
          }
          throw Object.assign(new Error(`Unknown method: ${method}`), {
            code: 'method_not_found'
          })
        }
      }
    } satisfies BotSyncSourceEnv
    const request = BotSyncRequestParams.parse({
      sourceBotId: 'bot-1',
      environmentId: 'env-b',
      targetBotId: 'bot-2',
      createIfMissing: true,
      scopes: { conversations: true, botConfig: false, items: false, projects: false }
    })

    const error = await pushBotSyncFromEnv(env, request, true).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'bot_sync_target_unsupported' })
    expect((error as Error).message).toContain('1.4.317-local.bad')
  })
})
