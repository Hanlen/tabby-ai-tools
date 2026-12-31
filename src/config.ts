import { ConfigProvider } from 'tabby-core'
import type { ApiProfile } from './agent-types'
import type { AgentInstructions } from './agent-instructions'
import type { SessionSpaceConfig } from './session-space'
import { defaultTaskRouting, TaskRouteTarget, TaskRoutingPolicy } from './task-routing'

export interface AgentSettings {
  defaultInstructions?: AgentInstructions
  codexInstructions?: AgentInstructions
  claudeInstructions?: AgentInstructions
  cliSessionSpaces?: Record<string, SessionSpaceConfig>
  /** Optional Tabby scope IDs paired with the corresponding system login mode. */
  codexSystemLoginSpace?: string
  claudeSystemLoginSpace?: string
  spaceThreads?: Record<string, Record<string, string>>
  /** Internal isolated decision sessions have no native or Tabby write tools. */
  decisionOnly?: boolean
  /** A scheduled execution has no interactive sidebar to receive task plans. */
  backgroundTask?: 'run' | 'input'
  /** Transient snapshot for a sidebar turn, including an explicitly resumed goal. */
  sidebarPlan?: { complexity?: import('./task-routing').TaskComplexity; prior?: import('./task-plan').TaskPlan }
  taskRouting?: TaskRoutingPolicy
  /** Per-turn overlay. Never saved as connection configuration. */
  turnSpeed?: { threadId: string; model: string; tier: import('./model-speed').TurnSpeed; apiFast?: import('./model-speed').ApiFast }
  routedModel?: TaskRouteTarget
  routedSignal?: AbortSignal
  checkRoutedDispatch?: () => void
  workflowHelpers?: Record<string, { model: string; reasoningEffort: string; timeoutMs?: number; maxCalls?: number }>
  claudeExecutable?: string
  claudeModel?: string
  claudeReasoningEffort?: string
  claudeThreads?: Record<string, string>
  nativeWeb?: Record<string, import('./web-lookup').WebPreferences>
  antigravityExecutable?: string
  antigravitySkipPermissions?: boolean
  antigravityModel?: string
  antigravityReasoningEffort?: string
  antigravityThreads?: Record<string, string>
  grokExecutable?: string
  grokModel?: string
  grokReasoningEffort?: string
  grokThreads?: Record<string, string>
  grokInstructions?: AgentInstructions
  workbuddyExecutable?: string
  workbuddyModel?: string
  workbuddyReasoningEffort?: string
  workbuddyThreads?: Record<string, string>
  executable: string
  cwd: string
  model: string
  reasoningEffort: string
  approvalPolicy: 'on-request' | 'never' | 'untrusted'
  sandbox: 'workspace-write' | 'read-only' | 'danger-full-access'
  goalTokenBudget: number
  threads: Record<string, string>
  tabToolThreads: Record<string, string>
  tabToolVersions?: Record<string, number>
  defaultProfileId?: string
  apiProfiles?: ApiProfile[]
  terminalLogsEnabled?: boolean
  showTerminalCommands?: boolean
  preferTmux?: boolean
  taskMemoryEnabled?: boolean
  openOnStartup?: boolean
  language?: string
}

export class CodexConfigProvider extends ConfigProvider {
  defaults = {
    codexAgent: {
      executable: '',
      claudeExecutable: 'claude',
      claudeModel: 'sonnet',
      claudeReasoningEffort: '',
      claudeThreads: {},
      nativeWeb: { __nonStructural: true } as unknown as NonNullable<AgentSettings['nativeWeb']>,
      antigravityExecutable: '',
      antigravitySkipPermissions: false,
      antigravityModel: '',
      antigravityReasoningEffort: '',
      antigravityThreads: { __nonStructural: true } as unknown as NonNullable<AgentSettings['antigravityThreads']>,
      grokExecutable: '',
      grokModel: '',
      grokReasoningEffort: '',
      grokThreads: { __nonStructural: true } as unknown as NonNullable<AgentSettings['grokThreads']>,
      workbuddyExecutable: '',
      workbuddyModel: '',
      workbuddyReasoningEffort: '',
      workbuddyThreads: { __nonStructural: true } as unknown as NonNullable<AgentSettings['workbuddyThreads']>,
      cwd: '',
      model: '',
      reasoningEffort: '',
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      goalTokenBudget: 0,
      threads: {},
      tabToolThreads: {},
      tabToolVersions: {},
      defaultProfileId: '',
      apiProfiles: [],
      terminalLogsEnabled: true,
      showTerminalCommands: true,
      preferTmux: true,
      taskMemoryEnabled: true,
      // The settings editor replaces this policy atomically, including omitted tiers.
      taskRouting: { ...defaultTaskRouting(), __nonStructural: true } as TaskRoutingPolicy,
      // Tabby must retain mutations to this dynamic per-connection dictionary.
      workflowHelpers: { __nonStructural: true } as unknown as NonNullable<AgentSettings['workflowHelpers']>,
      openOnStartup: true,
      language: 'auto',
      defaultInstructions: { mode: 'none', __nonStructural: true },
      codexInstructions: { mode: 'inherit', __nonStructural: true },
      claudeInstructions: { mode: 'inherit', __nonStructural: true },
      grokInstructions: { mode: 'inherit', __nonStructural: true },
      cliSessionSpaces: { __nonStructural: true } as unknown as NonNullable<AgentSettings['cliSessionSpaces']>,
      codexSystemLoginSpace: '',
      claudeSystemLoginSpace: '',
      spaceThreads: { __nonStructural: true } as unknown as NonNullable<AgentSettings['spaceThreads']>,
    } as AgentSettings,
  }
}
