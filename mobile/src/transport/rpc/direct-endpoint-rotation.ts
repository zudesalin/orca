import { isTailscaleEndpoint } from '../../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import type { MobileConnectionPath } from '../connection/stable-logical-rpc-client'
import { orderDirectEndpoints } from './direct-endpoint-timeouts'

export class DirectEndpointRotation {
  private readonly endpoints: string[]
  private readonly allCandidatesTailnet: boolean
  private activeEndpoint: string
  private nextCandidateIndex = 0

  constructor(endpoint: string, extraEndpoints: readonly string[] = []) {
    const endpoints = orderDirectEndpoints([endpoint, ...extraEndpoints], endpoint)
    this.endpoints = endpoints.length > 0 ? endpoints : [endpoint]
    this.activeEndpoint = this.endpoints[0]!
    // Only an all-Tailnet host may park in cold dormancy; a mixed list must keep reaching LAN.
    this.allCandidatesTailnet = this.endpoints.every(isTailscaleEndpoint)
  }

  get active(): string {
    return this.activeEndpoint
  }

  get allTailnet(): boolean {
    return this.allCandidatesTailnet
  }

  get path(): MobileConnectionPath {
    return this.isTailnetActive() ? 'tailscale' : 'lan'
  }

  isTailnetActive(): boolean {
    return isTailscaleEndpoint(this.activeEndpoint)
  }

  selectEndpoint(resetPreferred = false): void {
    if (resetPreferred) {
      this.nextCandidateIndex = 0
    }
    this.activeEndpoint = this.endpoints[this.nextCandidateIndex] ?? this.endpoints[0]!
  }

  advanceForRetry(): string | null {
    if (this.nextCandidateIndex + 1 >= this.endpoints.length) {
      this.nextCandidateIndex = 0
      return null
    }
    this.nextCandidateIndex += 1
    return this.endpoints[this.nextCandidateIndex]!
  }

  promoteActive(): void {
    const index = this.endpoints.indexOf(this.activeEndpoint)
    if (index > 0) {
      this.endpoints.splice(index, 1)
      this.endpoints.unshift(this.activeEndpoint)
    }
    this.nextCandidateIndex = 0
  }
}
