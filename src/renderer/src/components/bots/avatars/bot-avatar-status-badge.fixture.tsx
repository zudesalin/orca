import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  BotAvatarStatusBadge,
  botAvatarBadgeCutout,
  type BotAvatarBadgeState
} from './bot-avatar-status-badge'

const states: [string, BotAvatarBadgeState][] = [
  ['Available', { status: 'active', sleeping: false }],
  ['Completed', { status: 'active', sleeping: false, unread: true }],
  ['Completed · no status', { status: null, sleeping: false, unread: true }],
  ['Completed · paused', { status: 'inactive', sleeping: false, unread: true }],
  ['Completed · sleeping', { status: 'active', sleeping: true, unread: true }],
  ['Working hides completion', { status: 'working', sleeping: false, unread: true }],
  ['Working · 1 in progress', { status: 'working', sleeping: false, working: 1 }],
  ['Working · 3 in progress', { status: 'working', sleeping: false, working: 3 }],
  [
    'Working · 3 in progress + unread',
    { status: 'working', sleeping: false, working: 3, unread: true }
  ],
  ['Active · 2 in progress', { status: 'active', sleeping: false, working: 2 }],
  ['Monitoring · 12 in progress', { status: 'monitoring', sleeping: false, working: 12 }],
  ['Needs permission · 2 in progress', { status: 'permission', sleeping: false, working: 2 }],
  ['Done', { status: 'done', sleeping: false }],
  ['Sleeping', { status: 'active', sleeping: true }],
  ['Working', { status: 'working', sleeping: false }],
  ['Monitoring', { status: 'monitoring', sleeping: false }],
  ['Needs permission', { status: 'permission', sleeping: false }],
  ['Failed', { status: 'failed', sleeping: false }],
  ['Interrupted', { status: 'interrupted', sleeping: false }],
  ['Couldn’t confirm', { status: 'unconfirmed', sleeping: false }],
  ['Paused', { status: 'inactive', sleeping: false }],
  [
    'Usage limit',
    {
      status: 'active',
      sleeping: false,
      stopTip: { title: 'Usage limit reached', detail: 'Resumes Mon, Nov 30, 8:13 PM' }
    }
  ],
  ['No status', { status: null, sleeping: false }]
]

export const statesOverview = defineFixture({
  width: 640,
  render: () => (
    <div className="grid grid-cols-2 gap-4 bg-worktree-sidebar p-4 text-worktree-sidebar-foreground">
      {states.map(([name, state]) => (
        <div key={name} className="flex items-center gap-2">
          <span className="relative shrink-0">
            <span
              className="flex size-8 items-center justify-center rounded-md bg-muted text-sm text-muted-foreground"
              style={botAvatarBadgeCutout(state)}
            >
              A
            </span>
            <BotAvatarStatusBadge {...state} />
          </span>
          <span className="text-sm">{name}</span>
        </div>
      ))}
    </div>
  )
})
