import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { openJournalDomainDatabase } from '../native-chat/agent-session-journal/database/journal-domain-database'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  BOT_SYNC_PACKAGE_BEGIN_METHOD,
  BOT_SYNC_PACKAGE_CHUNK_BASE64_MAX,
  BOT_SYNC_PACKAGE_CHUNK_BYTES,
  BOT_SYNC_PACKAGE_CHUNK_METHOD,
  BotSyncPackageBeginParams,
  BotSyncPackageChunkParams,
  BotSyncRequestParams
} from '../../shared/computer-sync/bot-sync-protocol'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '../../shared/remote-runtime/paired-request-budget'
import { REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES } from '../../shared/remote-runtime/remote-runtime-memory-limits'
import { createTestSyncStore, makeTestBot } from '../computer-sync/computer-sync-test-fixture'
import type { BotSyncSourceEnv } from './bot-sync-runtime'
import {
  listBotSyncHostsFromRuntime,
  pushBotSync,
  pushBotSyncFromEnv,
  runtimeBotSyncSourceEnv,
  runtimeBotSyncTargetDeps
} from './bot-sync-runtime'
import { beginBotSyncPackage, receiveBotSyncPackageChunk } from './bot-sync-package-target'
import type { BotSyncTargetDeps } from './bot-sync-target'

const appPaths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => appPaths.userData
}))

const tempDirs: string[] = []

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-sync-wire-'))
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

function makeEnv() {
  const root = makeRoot()
  const sourceDir = join(root, 'source')
  const targetDir = join(root, 'target')
  mkdirSync(sourceDir, { recursive: true })
  mkdirSync(targetDir, { recursive: true })
  const sourceStore = createTestSyncStore(sourceDir)
  const targetStore = createTestSyncStore(targetDir)
  sourceStore.store.saveBot(
    makeTestBot({ id: 'bot-1', name: 'Alice', folder: 'alice', folderWorkspaceId: 'fw-a' })
  )
  return { root, sourceDir, targetDir, sourceStore, targetStore }
}

type RecordedPushChunk = { params: BotSyncPackageChunkParams; raw: string }

function expectChunksBelowLimit(chunks: readonly RecordedPushChunk[]): void {
  expect(chunks.length).toBeGreaterThan(1)
  chunks.forEach((chunk, index) => {
    const bytes = Buffer.byteLength(chunk.raw, 'utf8')
    expect(bytes).toBeLessThanOrEqual(PAIRED_REQUEST_PARAMS_MAX_BYTES)
    expect(bytes).toBeLessThan(REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES)
    expect(chunk.params.chunkIndex).toBe(index)
    expect(chunk.params.offset).toBe(index * BOT_SYNC_PACKAGE_CHUNK_BYTES)
    expect(chunk.params.data.length).toBeLessThanOrEqual(BOT_SYNC_PACKAGE_CHUNK_BASE64_MAX)
    expect(chunk.params.final).toBe(index === chunks.length - 1)
  })
}

async function handlePackageCall(
  targetDeps: BotSyncTargetDeps,
  method: string,
  params: unknown
): Promise<unknown> {
  if (method === 'status.get') {
    return { capabilities: ['bots.sync-package.v1'] }
  }
  if (method === BOT_SYNC_PACKAGE_BEGIN_METHOD) {
    const parsed = BotSyncPackageBeginParams.parse(JSON.parse(JSON.stringify(params)))
    return JSON.parse(JSON.stringify(await beginBotSyncPackage(targetDeps, parsed)))
  }
  if (method === BOT_SYNC_PACKAGE_CHUNK_METHOD) {
    const parsed = BotSyncPackageChunkParams.parse(JSON.parse(JSON.stringify(params)))
    return JSON.parse(JSON.stringify(await receiveBotSyncPackageChunk(targetDeps, parsed)))
  }
  throw new Error(`Unexpected method ${method}`)
}

describe('botSync wire protocol', () => {
  it('previews and pushes over the paired transport with an append-only replay', async () => {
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
    const sourceDb = join(sourceDir, 'agent-session-domain.db')
    seedSession(sourceDb, {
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
    const beginParams: BotSyncPackageBeginParams[] = []
    const servers = [{ environmentId: 'env-b', name: 'Other Mac' }]
    const env = {
      store: sourceStore.store,
      paths: {
        botsRoot: () => join(sourceDir, 'bots'),
        agentSessionDbFile: () => join(sourceDir, 'agent-session-domain.db'),
        botItemsFile: () => join(sourceDir, 'bot-items.sqlite')
      },
      orchestration: {
        listOrchestrationWorkerServers: async () => servers,
        callOrchestrationWorkerServer: async (
          selector: string,
          method: string,
          params: unknown
        ): Promise<unknown> => {
          seenMethods.push(`${selector}:${method}`)
          if (method === 'bots.roster') {
            return {
              bots: [
                {
                  id: 'bot-2',
                  name: 'Bob',
                  agent: 'claude',
                  paused: false,
                  specialty: null,
                  linked: []
                }
              ]
            }
          }
          if (method === BOT_SYNC_PACKAGE_BEGIN_METHOD) {
            const parsed = BotSyncPackageBeginParams.parse(JSON.parse(JSON.stringify(params)))
            beginParams.push(parsed)
            return JSON.parse(JSON.stringify(await beginBotSyncPackage(targetDeps, parsed)))
          }
          return handlePackageCall(targetDeps, method, params)
        }
      }
    } satisfies BotSyncSourceEnv
    const request = BotSyncRequestParams.parse({
      sourceBotId: 'bot-1',
      environmentId: 'env-b',
      targetBotId: 'bot-2',
      createIfMissing: false,
      scopes: { conversations: true, botConfig: true, items: false, projects: false }
    })

    const hosts = await listBotSyncHostsFromRuntime({
      parts: { host: { store: sourceStore.store }, orchestration: env.orchestration }
    })
    expect(hosts.hosts).toEqual([
      {
        environmentId: 'env-b',
        name: 'Other Mac',
        online: true,
        bots: [{ id: 'bot-2', name: 'Bob', agent: 'claude', paused: false }]
      }
    ])

    const preview = await pushBotSyncFromEnv(env, request, true)
    expect(preview.dryRun).toBe(true)
    expect(preview.target).toEqual({ botId: 'bot-2', botName: 'Bob', created: false })
    expect(preview.stats.sessions).toEqual({ added: 1, skipped: 0 })
    expect(preview.stats.messages).toEqual({ added: 2, skipped: 0 })
    expect(preview.stats.files).toEqual({ added: 1, skipped: 0 })

    const pushed = await pushBotSyncFromEnv(env, request, false)
    expect(pushed.dryRun).toBe(false)
    expect(pushed.stats).toEqual(preview.stats)
    expect(beginParams[0]?.target.botId).toBe('bot-2')
    expect(beginParams[0]?.target.createIfMissing).toBe(false)
    expect(beginParams[0]?.totalBytes).toBeGreaterThan(0)

    const replay = await pushBotSyncFromEnv(env, request, false)
    expect(replay.stats.sessions).toEqual({ added: 0, skipped: 1 })
    expect(replay.stats.messages).toEqual({ added: 0, skipped: 2 })
    expect(replay.stats.files).toEqual({ added: 0, skipped: 1 })
    expect(seenMethods).toContain(`env-b:${BOT_SYNC_PACKAGE_BEGIN_METHOD}`)
    expect(seenMethods).toContain(`env-b:${BOT_SYNC_PACKAGE_CHUNK_METHOD}`)
  })

  it('creates a new bot with a generated id from the real runtime parts shape and stays idempotent', async () => {
    const root = makeRoot()
    const sourceDir = join(root, 'source')
    const targetDir = join(root, 'target')
    mkdirSync(join(sourceDir, 'bots', 'celue'), { recursive: true })
    mkdirSync(join(targetDir, 'bots', 'other'), { recursive: true })
    const sourceStore = createTestSyncStore(sourceDir)
    const targetStore = createTestSyncStore(targetDir)
    sourceStore.store.saveBot(
      makeTestBot({
        id: 'source-bot',
        name: '绛栫暐ing',
        folder: 'celue',
        folderWorkspaceId: 'fw-src',
        permissionMode: 'accept-edits',
        sidebarOrder: 7
      })
    )
    targetStore.store.saveBot(
      makeTestBot({
        id: 'other-bot',
        name: 'Other',
        folder: 'other',
        folderWorkspaceId: 'fw-other'
      })
    )
    seedSession(join(sourceDir, 'agent-session-domain.db'), {
      sessionId: 's1',
      workspaceId: folderWorkspaceKey('fw-src'),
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
    const targetRuntime = { parts: { host: { store: targetStore.store } } }
    expect(runtimeBotSyncTargetDeps(targetRuntime).store).toBe(targetStore.store)
    const orchestration = {
      listOrchestrationWorkerServers: async () => [{ environmentId: 'env-b', name: 'Other PC' }],
      callOrchestrationWorkerServer: async (
        _selector: string,
        method: string,
        params: unknown
      ): Promise<unknown> => handlePackageCall(targetDeps, method, params)
    }
    const sourceRuntime = {
      parts: { host: { store: sourceStore.store }, orchestration }
    }
    appPaths.userData = sourceDir
    const newBotId = '11111111-2222-4333-8444-555555555555'
    const request = BotSyncRequestParams.parse({
      sourceBotId: 'source-bot',
      environmentId: 'env-b',
      targetBotId: newBotId,
      createIfMissing: true,
      scopes: { conversations: true, botConfig: true, items: false, projects: false }
    })

    const preview = await pushBotSync(sourceRuntime, request, true)
    expect(preview.dryRun).toBe(true)
    expect(preview.target).toEqual({ botId: newBotId, botName: '绛栫暐ing', created: true })
    expect(preview.stats.sessions).toEqual({ added: 1, skipped: 0 })
    expect(preview.stats.messages).toEqual({ added: 2, skipped: 0 })
    expect(preview.stats.files).toEqual({ added: 0, skipped: 0 })
    expect(targetStore.store.getBots().map((bot) => bot.id)).toEqual(['other-bot'])

    const pushed = await pushBotSync(sourceRuntime, request, false)
    expect(pushed.dryRun).toBe(false)
    expect(pushed.target).toEqual({ botId: newBotId, botName: '绛栫暐ing', created: true })
    const created = targetStore.store.getBots().find((bot) => bot.id === newBotId)
    expect(created).toMatchObject({
      name: '绛栫暐ing',
      folder: 'ing',
      permissionMode: 'accept-edits',
      sidebarOrder: 7
    })
    expect(created?.folderWorkspaceId).not.toBe('pending')
    const targetHome = join(targetDir, 'bots', created!.folder)
    expect(JSON.parse(readFileSync(join(targetHome, 'bot.json'), 'utf8'))).toMatchObject({
      id: newBotId,
      name: '绛栫暐ing'
    })
    expect(targetStore.folderWorkspaces.some((ws) => ws.folderPath === targetHome)).toBe(true)
    const { db } = openJournalDomainDatabase(join(targetDir, 'agent-session-domain.db'))
    try {
      expect(db.prepare('SELECT session_id FROM agent_session_records').all()).toEqual([
        { session_id: 's1' }
      ])
      expect(
        db.prepare('SELECT workspace_id FROM journal_chat_state WHERE session_id = ?').get('s1')
      ).toEqual({ workspace_id: folderWorkspaceKey(created!.folderWorkspaceId) })
    } finally {
      db.close()
    }

    const replayPreview = await pushBotSync(sourceRuntime, request, true)
    expect(replayPreview.target.created).toBe(false)
    expect(replayPreview.stats.sessions).toEqual({ added: 0, skipped: 1 })
    expect(replayPreview.stats.files).toEqual({ added: 0, skipped: 0 })
    const replayPush = await pushBotSync(sourceRuntime, request, false)
    expect(replayPush.target.created).toBe(false)
    expect(replayPush.stats.messages).toEqual({ added: 0, skipped: 2 })
    expect(
      targetStore.store
        .getBots()
        .map((bot) => bot.id)
        .sort()
    ).toEqual([newBotId, 'other-bot'])
    expect(existsSync(join(targetDir, 'bots', 'ing-2'))).toBe(false)
    await expect(
      pushBotSync(
        sourceRuntime,
        { ...request, targetBotId: 'ghost-bot', createIfMissing: false },
        true
      )
    ).rejects.toMatchObject({ code: 'target_bot_missing' })
  })

  it('finds sessions beside the profile folder in the shared userData root and appends new messages', async () => {
    const root = makeRoot()
    const sourceUserData = join(root, 'source')
    const targetUserData = join(root, 'target')
    const sourceProfile = join(sourceUserData, 'profiles', 'local-default')
    const targetProfile = join(targetUserData, 'profiles', 'local-default')
    mkdirSync(join(sourceUserData, 'bots', 'celue'), { recursive: true })
    mkdirSync(join(targetUserData, 'bots', 'other'), { recursive: true })
    const sourceStore = createTestSyncStore(sourceProfile)
    const targetStore = createTestSyncStore(targetProfile)
    sourceStore.store.saveBot(
      makeTestBot({
        id: 'source-bot',
        name: 'celue',
        folder: 'celue',
        folderWorkspaceId: 'fw-src'
      })
    )
    targetStore.store.saveBot(
      makeTestBot({
        id: 'other-bot',
        name: 'Other',
        folder: 'other',
        folderWorkspaceId: 'fw-other'
      })
    )
    const sourceDb = join(sourceUserData, 'agent-session-domain.db')
    seedSession(sourceDb, {
      sessionId: 's1',
      workspaceId: folderWorkspaceKey('fw-src'),
      itemIds: ['m1', 'm2']
    })
    appPaths.userData = sourceUserData
    const targetDeps: BotSyncTargetDeps = {
      store: targetStore.store,
      paths: {
        botsRoot: () => join(targetUserData, 'bots'),
        agentSessionDbFile: () => join(targetUserData, 'agent-session-domain.db'),
        botItemsFile: () => join(targetUserData, 'bot-items.sqlite')
      }
    }
    const orchestration = {
      listOrchestrationWorkerServers: async () => [{ environmentId: 'env-b', name: 'Other PC' }],
      callOrchestrationWorkerServer: async (
        _selector: string,
        method: string,
        params: unknown
      ): Promise<unknown> => handlePackageCall(targetDeps, method, params)
    }
    const sourceRuntime = { parts: { host: { store: sourceStore.store }, orchestration } }
    const env = runtimeBotSyncSourceEnv(sourceRuntime)
    expect(env.paths.agentSessionDbFile()).toBe(sourceDb)

    appPaths.userData = targetUserData
    expect(
      runtimeBotSyncTargetDeps({
        parts: { host: { store: targetStore.store } }
      }).paths.agentSessionDbFile()
    ).toBe(join(targetUserData, 'agent-session-domain.db'))
    appPaths.userData = sourceUserData

    const newBotId = '22222222-3333-4444-8555-666666666666'
    const request = BotSyncRequestParams.parse({
      sourceBotId: 'source-bot',
      environmentId: 'env-b',
      targetBotId: newBotId,
      createIfMissing: true,
      scopes: { conversations: true, botConfig: true, items: false, projects: false }
    })

    const preview = await pushBotSyncFromEnv(env, request, true)
    expect(preview.stats.sessions).toEqual({ added: 1, skipped: 0 })
    expect(preview.stats.messages).toEqual({ added: 2, skipped: 0 })

    const pushed = await pushBotSyncFromEnv(env, request, false)
    expect(pushed.stats.sessions).toEqual({ added: 1, skipped: 0 })
    expect(pushed.stats.messages).toEqual({ added: 2, skipped: 0 })

    const created = targetStore.store.getBots().find((bot) => bot.id === newBotId)
    expect(created).toBeTruthy()
    const targetDbFile = join(targetUserData, 'agent-session-domain.db')
    const targetEpoch = 'epoch-a'
    {
      const { db } = openJournalDomainDatabase(targetDbFile)
      try {
        expect(db.prepare('SELECT session_id FROM agent_session_records').all()).toEqual([
          { session_id: 's1' }
        ])
        expect(
          db.prepare('SELECT workspace_id FROM journal_chat_state WHERE session_id = ?').get('s1')
        ).toEqual({ workspace_id: folderWorkspaceKey(created!.folderWorkspaceId) })
        expect(
          db
            .prepare('SELECT item_id FROM journal_items WHERE session_id = ? ORDER BY sequence')
            .all('s1')
        ).toEqual([{ item_id: 'm1' }, { item_id: 'm2' }])
      } finally {
        db.close()
      }
    }

    {
      const { db } = openJournalDomainDatabase(sourceDb)
      try {
        db.prepare(
          `INSERT INTO journal_items
             (session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
              kind, message_role, hidden, root, payload_json)
           VALUES ('s1', ?, 'm3', 3, 1, 3, 0, 1, 'message', 'user', 0, 1, ?)`
        ).run(
          targetEpoch,
          JSON.stringify({
            itemId: 'm3',
            sequence: 3,
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'm3' }] }
          })
        )
      } finally {
        db.close()
      }
    }

    const appendedPreview = await pushBotSyncFromEnv(env, request, true)
    expect(appendedPreview.stats.sessions).toEqual({ added: 0, skipped: 1 })
    expect(appendedPreview.stats.messages).toEqual({ added: 1, skipped: 2 })

    const appended = await pushBotSyncFromEnv(env, request, false)
    expect(appended.stats.sessions).toEqual({ added: 0, skipped: 1 })
    expect(appended.stats.messages).toEqual({ added: 1, skipped: 2 })
    {
      const { db } = openJournalDomainDatabase(targetDbFile)
      try {
        expect(
          db
            .prepare('SELECT item_id FROM journal_items WHERE session_id = ? ORDER BY sequence')
            .all('s1')
        ).toEqual([{ item_id: 'm1' }, { item_id: 'm2' }, { item_id: 'm3' }])
      } finally {
        db.close()
      }
    }

    const replay = await pushBotSyncFromEnv(env, request, false)
    expect(replay.target.created).toBe(false)
    expect(replay.stats.sessions).toEqual({ added: 0, skipped: 1 })
    expect(replay.stats.messages).toEqual({ added: 0, skipped: 3 })
  })

  it('reports unpaired hosts and offline targets with clear errors', async () => {
    const fixture = makeEnv()
    const servers = [{ environmentId: 'env-b', name: 'Other Mac' }]
    let calls = 0
    const baseEnv: BotSyncSourceEnv = {
      store: fixture.sourceStore.store,
      paths: {
        botsRoot: () => join(fixture.sourceDir, 'bots'),
        agentSessionDbFile: () => join(fixture.sourceDir, 'agent-session-domain.db'),
        botItemsFile: () => join(fixture.sourceDir, 'bot-items.sqlite')
      },
      orchestration: {
        listOrchestrationWorkerServers: async () => servers,
        callOrchestrationWorkerServer: async () => {
          calls += 1
          throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'offline' })
        }
      }
    }
    const request = BotSyncRequestParams.parse({
      sourceBotId: 'bot-1',
      environmentId: 'env-missing',
      targetBotId: 'bot-1',
      createIfMissing: true,
      scopes: { conversations: true, botConfig: false, items: false, projects: false }
    })
    await expect(pushBotSyncFromEnv(baseEnv, request, true)).rejects.toMatchObject({
      code: 'bot_sync_target_unpaired'
    })
    expect(calls).toBe(0)

    const offline = await pushBotSyncFromEnv(
      baseEnv,
      { ...request, environmentId: 'env-b' },
      true
    ).catch((error: unknown) => error)
    expect(offline).toMatchObject({ code: 'bot_sync_target_offline' })
    expect((offline as Error).message).toMatch(/offline|unreachable/iu)
    expect(calls).toBe(1)

    servers.length = 0
    await expect(
      pushBotSyncFromEnv(baseEnv, { ...request, environmentId: 'env-b' }, true)
    ).rejects.toMatchObject({ code: 'bot_sync_target_unpaired' })
  })

  it('surfaces target bot errors instead of treating them as offline', async () => {
    const fixture = makeEnv()
    const env: BotSyncSourceEnv = {
      store: fixture.sourceStore.store,
      paths: {
        botsRoot: () => join(fixture.sourceDir, 'bots'),
        agentSessionDbFile: () => join(fixture.sourceDir, 'agent-session-domain.db'),
        botItemsFile: () => join(fixture.sourceDir, 'bot-items.sqlite')
      },
      orchestration: {
        listOrchestrationWorkerServers: async () => [{ environmentId: 'env-b', name: 'Other Mac' }],
        callOrchestrationWorkerServer: async () => {
          throw Object.assign(new Error('The target bot does not exist on the target computer.'), {
            code: 'target_bot_missing'
          })
        }
      }
    }
    await expect(
      pushBotSyncFromEnv(
        env,
        {
          sourceBotId: 'bot-1',
          environmentId: 'env-b',
          targetBotId: 'missing',
          createIfMissing: false,
          scopes: { conversations: true, botConfig: false, items: false, projects: false }
        },
        true
      )
    ).rejects.toMatchObject({ code: 'target_bot_missing' })
  })

  it('streams oversized bot payloads and previews in chunks and stays append-only', async () => {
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
    const longText = 'x'.repeat(30_000)
    const itemIds = Array.from({ length: 40 }, (_, index) => `m${index + 1}`)
    seedSession(join(sourceDir, 'agent-session-domain.db'), {
      sessionId: 's1',
      workspaceId: folderWorkspaceKey('fw-a'),
      itemIds,
      itemText: longText
    })
    const targetDeps: BotSyncTargetDeps = {
      store: targetStore.store,
      paths: {
        botsRoot: () => join(targetDir, 'bots'),
        agentSessionDbFile: () => join(targetDir, 'agent-session-domain.db'),
        botItemsFile: () => join(targetDir, 'bot-items.sqlite')
      }
    }
    const chunks: RecordedPushChunk[] = []
    const env = {
      store: sourceStore.store,
      paths: {
        botsRoot: () => join(sourceDir, 'bots'),
        agentSessionDbFile: () => join(sourceDir, 'agent-session-domain.db'),
        botItemsFile: () => join(sourceDir, 'bot-items.sqlite')
      },
      orchestration: {
        listOrchestrationWorkerServers: async () => [{ environmentId: 'env-b', name: 'Other Mac' }],
        callOrchestrationWorkerServer: async (
          _selector: string,
          method: string,
          params: unknown
        ): Promise<unknown> => {
          if (method === BOT_SYNC_PACKAGE_CHUNK_METHOD) {
            const raw = JSON.stringify(params)
            const parsed = BotSyncPackageChunkParams.parse(JSON.parse(raw))
            chunks.push({ params: parsed, raw })
            return JSON.parse(JSON.stringify(await receiveBotSyncPackageChunk(targetDeps, parsed)))
          }
          return handlePackageCall(targetDeps, method, params)
        }
      }
    } satisfies BotSyncSourceEnv
    const request = BotSyncRequestParams.parse({
      sourceBotId: 'bot-1',
      environmentId: 'env-b',
      targetBotId: 'bot-2',
      createIfMissing: false,
      scopes: { conversations: true, botConfig: true, items: false, projects: false }
    })
    const targetDb = join(targetDir, 'agent-session-domain.db')

    const preview = await pushBotSyncFromEnv(env, request, true)
    expect(preview.dryRun).toBe(true)
    expect(preview.stats.sessions).toEqual({ added: 1, skipped: 0 })
    expect(preview.stats.messages).toEqual({ added: 40, skipped: 0 })
    expectChunksBelowLimit(chunks)
    expect(chunks[0]!.params.totalBytes).toBeGreaterThan(
      REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES
    )
    expect(existsSync(targetDb)).toBe(false)
    const previewChunkCount = chunks.length

    chunks.length = 0
    const pushed = await pushBotSyncFromEnv(env, request, false)
    expect(pushed.dryRun).toBe(false)
    expect(pushed.target).toEqual(preview.target)
    expect(pushed.stats.sessions).toEqual(preview.stats.sessions)
    expect(pushed.stats.messages).toEqual(preview.stats.messages)
    expectChunksBelowLimit(chunks)
    expect(chunks.length).toBe(previewChunkCount)

    const { db } = openJournalDomainDatabase(targetDb)
    try {
      expect(
        db.prepare('SELECT COUNT(*) AS count FROM journal_items WHERE session_id = ?').get('s1')
      ).toEqual({ count: 40 })
      const row = db
        .prepare('SELECT payload_json FROM journal_items WHERE session_id = ? LIMIT 1')
        .get('s1')
      const payloadJson =
        row && typeof row === 'object' && 'payload_json' in row ? String(row.payload_json) : ''
      expect(JSON.parse(payloadJson).body.blocks[0].text).toBe(longText)
    } finally {
      db.close()
    }

    chunks.length = 0
    const replayPreview = await pushBotSyncFromEnv(env, request, true)
    expect(replayPreview.stats.sessions).toEqual({ added: 0, skipped: 1 })
    expect(replayPreview.stats.messages).toEqual({ added: 0, skipped: 40 })
    expect(replayPreview.conflicts).toContain('session:s1 (kept existing)')
    expectChunksBelowLimit(chunks)

    chunks.length = 0
    const replay = await pushBotSyncFromEnv(env, request, false)
    expect(replay.stats.sessions).toEqual({ added: 0, skipped: 1 })
    expect(replay.stats.messages).toEqual({ added: 0, skipped: 40 })
    expect(replay.conflicts).toContain('session:s1 (kept existing)')
    expectChunksBelowLimit(chunks)
    const { db: replayDb } = openJournalDomainDatabase(targetDb)
    try {
      expect(
        replayDb
          .prepare('SELECT COUNT(*) AS count FROM journal_items WHERE session_id = ?')
          .get('s1')
      ).toEqual({ count: 40 })
    } finally {
      replayDb.close()
    }
  })

  it('retries transient chunk failures and reuses the final result without applying twice', async () => {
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
    const itemIds = Array.from({ length: 30 }, (_, index) => `m${index + 1}`)
    seedSession(join(sourceDir, 'agent-session-domain.db'), {
      sessionId: 's1',
      workspaceId: folderWorkspaceKey('fw-a'),
      itemIds,
      itemText: 'y'.repeat(30_000)
    })
    const targetDeps: BotSyncTargetDeps = {
      store: targetStore.store,
      paths: {
        botsRoot: () => join(targetDir, 'bots'),
        agentSessionDbFile: () => join(targetDir, 'agent-session-domain.db'),
        botItemsFile: () => join(targetDir, 'bot-items.sqlite')
      }
    }
    const chunks: BotSyncPackageChunkParams[] = []
    let chunkOneFailures = 0
    let finalResponseDropped = false
    const env = {
      store: sourceStore.store,
      paths: {
        botsRoot: () => join(sourceDir, 'bots'),
        agentSessionDbFile: () => join(sourceDir, 'agent-session-domain.db'),
        botItemsFile: () => join(sourceDir, 'bot-items.sqlite')
      },
      orchestration: {
        listOrchestrationWorkerServers: async () => [{ environmentId: 'env-b', name: 'Other Mac' }],
        callOrchestrationWorkerServer: async (
          _selector: string,
          method: string,
          params: unknown
        ): Promise<unknown> => {
          if (method !== BOT_SYNC_PACKAGE_CHUNK_METHOD) {
            return handlePackageCall(targetDeps, method, params)
          }
          const parsed = BotSyncPackageChunkParams.parse(JSON.parse(JSON.stringify(params)))
          chunks.push(parsed)
          if (parsed.chunkIndex === 1 && chunkOneFailures === 0) {
            chunkOneFailures += 1
            throw Object.assign(new Error('connect ECONNRESET'), { code: 'offline' })
          }
          const result = await receiveBotSyncPackageChunk(targetDeps, parsed)
          if (parsed.final && !finalResponseDropped) {
            finalResponseDropped = true
            throw Object.assign(new Error('connect ECONNRESET'), { code: 'offline' })
          }
          return JSON.parse(JSON.stringify(result))
        }
      }
    } satisfies BotSyncSourceEnv
    const request = BotSyncRequestParams.parse({
      sourceBotId: 'bot-1',
      environmentId: 'env-b',
      targetBotId: 'bot-2',
      createIfMissing: false,
      scopes: { conversations: true, botConfig: false, items: false, projects: false }
    })

    const pushed = await pushBotSyncFromEnv(env, request, false)
    expect(pushed.stats.sessions).toEqual({ added: 1, skipped: 0 })
    expect(pushed.stats.messages).toEqual({ added: 30, skipped: 0 })
    const totalBytes = chunks[0]!.totalBytes
    const expectedChunks = Math.ceil(totalBytes / BOT_SYNC_PACKAGE_CHUNK_BYTES)
    expect(totalBytes).toBeGreaterThan(REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES)
    expect(chunks).toHaveLength(expectedChunks + 2)
    expect(chunks.filter((chunk) => chunk.chunkIndex === 1)).toHaveLength(2)
    expect(chunks.filter((chunk) => chunk.final)).toHaveLength(2)
    const { db } = openJournalDomainDatabase(join(targetDir, 'agent-session-domain.db'))
    try {
      expect(
        db.prepare('SELECT COUNT(*) AS count FROM journal_items WHERE session_id = ?').get('s1')
      ).toEqual({ count: 30 })
    } finally {
      db.close()
    }
  })
})
