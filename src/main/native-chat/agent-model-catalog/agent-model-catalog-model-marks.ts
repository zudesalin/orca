import type { AgentModelUnavailable } from '../../../shared/agent-session/options/model-catalog/agent-model-unavailable'

export const AGENT_MODEL_CATALOG_MODEL_UNAVAILABLE_TTL_MS = 10 * 60_000

/** Per-model provider refusals, kept until a manual relist, agent expiry, or their TTL passes. */
export class AgentModelCatalogModelMarks {
  private readonly marks = new Map<
    string,
    Map<string, { unavailable: AgentModelUnavailable; expiresAt: number }>
  >()

  constructor(private readonly now: () => number) {}

  mark(
    agent: string,
    modelId: string,
    unavailable: AgentModelUnavailable,
    ttlMs = AGENT_MODEL_CATALOG_MODEL_UNAVAILABLE_TTL_MS
  ): void {
    if (ttlMs <= 0) {
      return
    }
    const scoped = this.marks.get(agent) ?? new Map()
    scoped.set(modelId, { unavailable, expiresAt: this.now() + ttlMs })
    this.marks.set(agent, scoped)
  }

  unavailableFor(agent: string, modelId: string): AgentModelUnavailable | undefined {
    const scoped = this.marks.get(agent)
    const mark = scoped?.get(modelId)
    if (!scoped || !mark) {
      return undefined
    }
    if (mark.expiresAt <= this.now()) {
      scoped.delete(modelId)
      if (scoped.size === 0) {
        this.marks.delete(agent)
      }
      return undefined
    }
    return mark.unavailable
  }

  clear(agent: string, modelId?: string): void {
    if (modelId === undefined) {
      this.marks.delete(agent)
      return
    }
    const scoped = this.marks.get(agent)
    if (!scoped) {
      return
    }
    scoped.delete(modelId)
    if (scoped.size === 0) {
      this.marks.delete(agent)
    }
  }
}
