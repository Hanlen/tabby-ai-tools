import type { ApiProfile } from './agent-types'
import type { AgentSettings } from './config'

export const GROK_ID = 'grok'

export function grokProfile (settings: AgentSettings): ApiProfile {
  if (!settings.grokThreads) settings.grokThreads = {}
  return {
    id: GROK_ID,
    runtime: 'grok',
    name: 'Grok（本机登录）',
    provider: 'custom',
    baseUrl: 'local://grok',
    model: settings.grokModel?.trim() || '',
    reasoningEffort: settings.grokReasoningEffort?.trim() || '',
    instructions: settings.grokInstructions,
    apiKeyEnv: '',
    useVault: false,
    thinking: 'default',
    contextWindow: 0,
    maxOutputTokens: 4096,
    maxIterations: 0,
    threads: settings.grokThreads,
  }
}
