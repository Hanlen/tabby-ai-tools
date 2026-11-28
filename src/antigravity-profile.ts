import type { ApiProfile } from './agent-types'
import type { AgentSettings } from './config'

export const ANTIGRAVITY_ID = 'antigravity'

export function antigravityProfile (settings: AgentSettings): ApiProfile {
  if (!settings.antigravityThreads) settings.antigravityThreads = {}
  return {
    id: ANTIGRAVITY_ID,
    runtime: 'antigravity',
    name: 'Antigravity（本机登录）',
    provider: 'custom',
    baseUrl: 'local://antigravity',
    model: settings.antigravityModel?.trim() || '',
    reasoningEffort: settings.antigravityReasoningEffort || '',
    apiKeyEnv: '',
    useVault: false,
    thinking: 'default',
    contextWindow: 0,
    maxOutputTokens: 4096,
    maxIterations: 0,
    threads: settings.antigravityThreads,
  }
}
