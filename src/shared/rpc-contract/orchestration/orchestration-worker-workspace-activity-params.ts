import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_MAX } from '../../orchestration/workers/worker-workspace-activity'

export const WorkerWorkspaceActivityParams = lazyZodSchema(() =>
  z.object({
    workspaces: z
      .array(z.string().min(1).max(2_048))
      .min(1)
      .max(ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_MAX)
  })
)
