import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { openJournalDomainDatabase } from '../native-chat/agent-session-journal/database/journal-domain-database'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  BOT_SYNC_PUSH_METHOD,
  BotSyncPushParams,
  BotSyncRequestParams,
  type BotSyncPushResult
} from '../../shared/computer-sync/bot-sync-protocol'
import { createTestSyncStore, makeTestBot } from '../computer-sync/computer-sync-test-fixture'
import type { BotSyncSourceEnv } from './bot-sync-runtime'
import { listBotSyncHostsFromRuntime, pushBotSyncFromEnv } from './bot-sync-runtime'
import { applyBotSyncPackage, type BotSyncTargetDeps } from './bot-sync-target'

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
  options: { sessionId: string; workspaceId: string; itemIds: string[] }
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
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: itemId }] }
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
    const pushedParams: BotSyncPushParams[] = []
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
          expect(method).toBe(BOT_SYNC_PUSH_METHOD)
          const parsed = BotSyncPushParams.parse(JSON.parse(JSON.stringify(params)))
          pushedParams.push(parsed)
          const answer = await applyBotSyncPackage(targetDeps, parsed)
          return JSON.parse(JSON.stringify(answer)) as BotSyncPushResult
        }
      }
    } satisfies BotSyncSourceEnv
    const request = BotSyncRequestParams.parse({
      sourceBotId: 'bot-1',
      environmentId: 'env-b',
      targetBotId: 'bot-2',
      createIfMissing: false,
      scopes: { conversations: true, botConfig: true, items: false }
    })

    const hosts = await listBotSyncHostsFromRuntime({
      store: sourceStore.store,
      parts: { orchestration: env.orchestration }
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
    expect(pushedParams[0]?.package.source.botId).toBe('bot-1')
    expect(pushedParams[0]?.package.target.botId).toBe('bot-2')

    const replay = await pushBotSyncFromEnv(env, request, false)
    expect(replay.stats.sessions).toEqual({ added: 0, skipped: 1 })
    expect(replay.stats.messages).toEqual({ added: 0, skipped: 2 })
    expect(replay.stats.files).toEqual({ added: 0, skipped: 1 })
    expect(seenMethods).toContain(`env-b:${BOT_SYNC_PUSH_METHOD}`)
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
      scopes: { conversations: true, botConfig: false, items: false }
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
          scopes: { conversations: true, botConfig: false, items: false }
        },
        true
      )
    ).rejects.toMatchObject({ code: 'target_bot_missing' })
  })
})
