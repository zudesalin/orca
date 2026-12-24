import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  getOrcaProfileDataFile,
  getOrcaProfileStateDatabaseFile
} from '../../shared/orca-profiles/profile-state-storage-paths'
import SyncDatabase from '../sqlite/sync-database'
import type { BackupRestoreEnvironment } from './backup-restore-paths'
import { hashProfileStatePayload } from './backup-sqlite'
export const FIXED_NOW = Date.UTC(2026, 11, 23, 10, 30, 0)
export const PROFILE_ID = 'local-default'

const roots: string[] = []

export function cleanupTestRoots(): void {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
}

export function createEnv(
  label: string,
  overrides: Partial<BackupRestoreEnvironment> = {}
): {
  root: string
  userDataPath: string
  botsRootPath: string
  env: BackupRestoreEnvironment
} {
  const root = mkdtempSync(join(tmpdir(), `orca-backup-${label}-`))
  roots.push(root)
  const userDataPath = join(root, 'userData')
  const botsRootPath = join(root, 'bots')
  mkdirSync(userDataPath, { recursive: true })
  mkdirSync(botsRootPath, { recursive: true })
  return {
    root,
    userDataPath,
    botsRootPath,
    env: {
      userDataPath,
      botsRootPath,
      appVersion: '1.2.3',
      platform: 'linux',
      now: () => FIXED_NOW,
      ...overrides
    }
  }
}

export function writeLegacyData(
  userDataPath: string,
  profileId: string,
  value: Record<string, unknown>
): string {
  const path = getOrcaProfileDataFile(profileId, userDataPath)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf-8')
  return path
}

export const SECRET_LEGACY_DATA = {
  settings: {
    theme: 'dark',
    opencodeSessionCookie: 'secret-cookie',
    httpProxyUrl: 'http://user:pass@proxy.test:8080',
    opencodeGoApiKey: 'go-secret'
  },
  ui: {
    browserKagiSessionLink: 'https://kagi.com/session/abc',
    sidebarWidth: 280
  },
  sshPtyConsumerRecoveries: [
    { id: 'recovery-1', ownerLease: 'lease-secret' },
    { id: 'recovery-2' }
  ],
  bots: [{ id: 'legacy-bot' }],
  projects: [{ id: 'p1', path: '/home/alice/projects/app' }],
  worktreeMeta: [{ id: 'w1', path: '/home/alice/projects/app' }]
}

export function writeProfileStateDatabase(
  userDataPath: string,
  profileId: string,
  documents: Record<string, unknown>
): string {
  const path = getOrcaProfileStateDatabaseFile(profileId, userDataPath)
  mkdirSync(dirname(path), { recursive: true })
  const db = new SyncDatabase(path)
  try {
    db.exec(`CREATE TABLE profile_state_meta (
      key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL
    );
    CREATE TABLE profile_state_documents (
      domain TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL,
      domain_version INTEGER NOT NULL, revision INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, content_hash TEXT NOT NULL
    );`)
    db.prepare('INSERT INTO profile_state_meta (key, value) VALUES (?, ?)').run(
      'profile_id',
      profileId
    )
    db.prepare('INSERT INTO profile_state_meta (key, value) VALUES (?, ?)').run('revision', '1')
    for (const [domain, value] of Object.entries(documents)) {
      const payload = JSON.stringify(value)
      db.prepare(
        'INSERT INTO profile_state_documents (domain, payload, domain_version, revision, updated_at, content_hash) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(domain, payload, 1, 1, FIXED_NOW, hashProfileStatePayload(payload))
    }
  } finally {
    db.close()
  }
  return path
}

export function createSimpleDatabase(path: string, table: string, rows: readonly string[]): void {
  const db = new SyncDatabase(path)
  try {
    db.exec(`CREATE TABLE ${table} (id TEXT PRIMARY KEY NOT NULL, name TEXT)`)
    const insert = db.prepare(`INSERT INTO ${table} (id, name) VALUES (?, ?)`)
    for (const row of rows) {
      insert.run(row, `name-${row}`)
    }
  } finally {
    db.close()
  }
}

export function queryRows(path: string, table: string): string[] {
  const db = new SyncDatabase(path, { readonly: true })
  try {
    const rows = db.prepare(`SELECT id FROM ${table} ORDER BY id`).all()
    return rows.map((row) => String(row.id))
  } finally {
    db.close()
  }
}

export function populateSource(source: ReturnType<typeof createEnv>): { writer: SyncDatabase } {
  const { userDataPath, botsRootPath } = source
  createSimpleDatabase(join(userDataPath, 'orchestration.db'), 'runs', ['run-wal'])
  createSimpleDatabase(join(userDataPath, 'agent-session-domain.db'), 'agent_session_records', [
    'chat-1',
    'chat-2'
  ])
  createSimpleDatabase(join(userDataPath, 'bot-items.sqlite'), 'items', [
    'item-1',
    'item-2',
    'item-3'
  ])
  createSimpleDatabase(join(userDataPath, 'bot-work.sqlite'), 'work', ['work-1'])

  writeLegacyData(userDataPath, PROFILE_ID, SECRET_LEGACY_DATA)
  writeProfileStateDatabase(userDataPath, PROFILE_ID, {
    bots: [{ id: 'bot-1' }, { id: 'bot-2' }],
    projects: [{ id: 'p1', path: '/home/alice/projects/app' }],
    worktreeMeta: [{ id: 'w1', path: '/home/alice/projects/app' }],
    settings: {
      theme: 'dark',
      opencodeSessionCookie: 'db-cookie',
      httpProxyUrl: 'http://user:pass@proxy.test:8080',
      opencodeGoApiKey: 'db-go-secret'
    },
    ui: { browserKagiSessionLink: 'https://kagi.com/session/db' },
    sshPtyConsumerRecoveries: [{ id: 'recovery-1', ownerLease: 'db-lease-secret' }]
  })

  mkdirSync(join(userDataPath, 'agent-session-attachments'), { recursive: true })
  writeFileSync(join(userDataPath, 'agent-session-attachments', 'shot.png'), 'png-bytes')
  mkdirSync(join(userDataPath, 'bot-memory-history'), { recursive: true })
  writeFileSync(join(userDataPath, 'bot-memory-history', 'day.md'), '# Day')

  mkdirSync(join(botsRootPath, 'bot-a', 'memory'), { recursive: true })
  writeFileSync(join(botsRootPath, 'bot-a', 'SOUL.md'), 'backup soul')
  writeFileSync(join(botsRootPath, 'bot-a', 'MEMORY.md'), 'backup memory')
  writeFileSync(join(botsRootPath, 'bot-a', 'bot.json'), '{"id":"bot-a"}')
  writeFileSync(join(botsRootPath, 'bot-a', 'avatar.png'), 'avatar')
  writeFileSync(join(botsRootPath, 'bot-a', 'memory', 'notes.md'), 'backup note')
  writeFileSync(join(botsRootPath, 'bot-a', 'memory', 'payload.exe'), 'not backed up')
  writeFileSync(join(botsRootPath, 'bot-a', 'secrets.txt'), 'bot secret')

  for (const directory of ['logs', 'Cache', 'Local Storage', 'Crashpad']) {
    mkdirSync(join(userDataPath, directory), { recursive: true })
    writeFileSync(join(userDataPath, directory, 'artifact.bin'), 'runtime')
  }
  for (const file of [
    'orca-e2ee-keypair.json',
    'agent-session-authority.key',
    'orca-devices.json',
    'orca-secret-protection.json',
    'account-session.json.enc',
    '.profile-state-access',
    'SingletonLock',
    'daemon.pid'
  ]) {
    writeFileSync(join(userDataPath, file), 'excluded')
  }
  mkdirSync(join(userDataPath, 'lark'), { recursive: true })
  writeFileSync(join(userDataPath, 'lark', 'apps.enc'), 'excluded')

  const writer = new SyncDatabase(join(userDataPath, 'orchestration.db'))
  writer.exec('PRAGMA journal_mode = WAL')
  writer.exec('PRAGMA wal_autocheckpoint = 0')
  writer.prepare('INSERT INTO runs (id, name) VALUES (?, ?)').run('run-wal-2', 'wal only')
  return { writer }
}

export function populateDestination(dest: ReturnType<typeof createEnv>): void {
  const { userDataPath, botsRootPath } = dest
  createSimpleDatabase(join(userDataPath, 'orchestration.db'), 'runs', ['run-current'])
  createSimpleDatabase(join(userDataPath, 'agent-session-domain.db'), 'agent_session_records', [
    'current-chat'
  ])
  writeFileSync(join(userDataPath, 'orchestration.db-wal'), 'stale wal')
  writeFileSync(join(userDataPath, 'orchestration.db-shm'), 'stale shm')
  const legacyPath = writeLegacyData(userDataPath, 'work', {
    settings: { theme: 'light' },
    bots: [{ id: 'current-bot' }],
    projects: [],
    worktreeMeta: []
  })
  writeFileSync(`${legacyPath}.bak.1`, '{"old":true}')
  const profileDb = writeProfileStateDatabase(userDataPath, 'work', {
    settings: { theme: 'light' },
    bots: [{ id: 'current-bot' }],
    projects: [],
    worktreeMeta: []
  })
  writeFileSync(`${profileDb}-wal`, 'stale profile wal')
  writeFileSync(`${profileDb}-shm`, 'stale profile shm')
  writeFileSync(`${profileDb}.pre-migration.db`, 'old profile backup')

  writeFileSync(
    join(userDataPath, 'orca-profile-index.json'),
    JSON.stringify({
      schemaVersion: 1,
      activeProfileId: 'work',
      profiles: [{ id: 'work', name: 'Work' }]
    })
  )

  mkdirSync(join(botsRootPath, 'bot-a', 'memory'), { recursive: true })
  writeFileSync(join(botsRootPath, 'bot-a', 'SOUL.md'), 'current soul')
  writeFileSync(join(botsRootPath, 'bot-a', 'MEMORY.md'), 'current memory')
  writeFileSync(join(botsRootPath, 'bot-a', 'notes.txt'), 'keep this local file')
  writeFileSync(join(botsRootPath, 'bot-a', 'memory', 'old.md'), 'current note')
}
