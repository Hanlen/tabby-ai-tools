import type { ApiProfile } from './agent-types'
import type { AgentSettings } from './config'

export const WORKBUDDY_ID = 'workbuddy'
export const workBuddyLoginTerminal = Symbol('WorkBuddy login terminal')

export function isWorkBuddyLoginTerminal (tab: object): boolean {
  return workBuddyLoginTerminal in tab
}

export function workbuddyProfile (settings: AgentSettings): ApiProfile {
  if (!settings.workbuddyThreads) settings.workbuddyThreads = {}
  return {
    id: WORKBUDDY_ID,
    runtime: 'workbuddy',
    name: 'WorkBuddy（本机登录）',
    provider: 'custom',
    baseUrl: 'local://workbuddy',
    model: settings.workbuddyModel?.trim() || '',
    reasoningEffort: settings.workbuddyReasoningEffort || '',
    apiKeyEnv: '',
    useVault: false,
    thinking: 'default',
    contextWindow: 0,
    maxOutputTokens: 4096,
    maxIterations: 0,
    threads: settings.workbuddyThreads,
  }
}
