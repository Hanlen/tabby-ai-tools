import { EventEmitter } from 'events'
import { isIPv4 } from 'net'
import type { AgentSettings } from './config'
import type { CodexModel, SavedSession, SessionPage, ThreadConfiguration } from './codex.service'
import type { AgentInstructions } from './agent-instructions'
import type { NativeSessionSpace } from './session-space'
import type { ModelAttachment } from './model-attachments'
import type { CodexCliStatus } from './codex-client'

export type ApiProvider = 'openai' | 'deepseek' | 'glm' | 'kimi' | 'kimi-coding' | 'bailian-coding' | 'claude' | 'custom'
export type ApiKeySource = 'direct' | 'environment' | 'vault' | 'none'
export type ApiFormat = 'chat-completions' | 'responses'
export type PiProtocol = 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai'
export type PiConnection = { version: 1; maxTokens?: number; reasoning?: boolean } & (
  { mode: 'native'; providerId: string; api?: PiProtocol } |
  { mode: 'custom'; api: PiProtocol }
)
export interface ApiProfile {
  instructions?: AgentInstructions
  /** Absent for legacy connections; never migrate their protocol implicitly. */
  piConnection?: PiConnection
  id: string
  /** Local CLI engine; never send this profile to an HTTP API adapter. */
  runtime?: 'claude-code' | 'antigravity' | 'grok' | 'workbuddy' | 'pi'
  /** External Node >=22.19 executable, never the Electron executable. */
  piNodeExecutable?: string
  autoCompact?: boolean
  webEnabled?: boolean
  webAutoApprove?: boolean
  name: string
  provider: ApiProvider
  /** Custom OpenAI-compatible connections default to Chat Completions. */
  apiFormat?: ApiFormat
  baseUrl: string
  model: string
  apiKeyEnv: string
  useVault: boolean
  keySource?: ApiKeySource
  apiKey?: string
  thinking: 'default' | 'enabled' | 'disabled'
  reasoningEffort: string
  contextWindow: number
  maxOutputTokens: number
  /** Resolve the selected model's output ceiling at the start of each task. */
  autoOutputTokens?: boolean
  /** Maximum tool rounds per turn; 0 means no fixed limit. */
  maxIterations: number
  /** Distinguishes a user-selected limit from the historical default of 20. */
  toolRoundLimitConfigured?: boolean
  threads: Record<string, string>
}

export function apiKeySource (profile: ApiProfile): ApiKeySource {
  return profile.keySource || (profile.useVault ? 'vault' : 'environment')
}

/** Match local custom inference endpoints without resolving a user-configured hostname. */
export function isLocalModelEndpoint (profile: Pick<ApiProfile, 'provider' | 'baseUrl' | 'piConnection' | 'runtime'>): boolean {
  if ((profile.runtime && profile.runtime !== 'pi') || (profile.piConnection?.mode ?? profile.provider) !== 'custom') return false
  let url: URL
  try { url = new URL(profile.baseUrl) } catch { return false }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const host = url.hostname.replace(/\.$/, '')
  if (isIPv4(host)) return /^(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(host) || host === '0.0.0.0'
  return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
    host === '[::1]' || /^\[f[cd][a-f0-9]{2}:/.test(host)
}

export interface ModelContextUsage {
  usedTokens: number
  windowTokens: number | null
}

export function tokenCount (value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

export interface AgentContext {
  sourceSpace?: string
  sourceThreadId: string
  sourceFingerprint: string
  cwd: string
  messages: { role: 'user' | 'assistant'; content: string }[]
  turns: { id: string; sourceThreadId?: string; status: 'completed' | 'interrupted' | 'failed'; items: any[] }[]
  totalTokens: number
  goal?: { objective: string; status: string; tokenBudget: number; usedTokens: number }
}

/** Transitional UI port. Provider HTTP adapters never depend on this event shape. */
export interface AgentClient extends EventEmitter {
  readonly isConnected: boolean
  readonly codexCliStatus?: CodexCliStatus
  addUpgradeGuard?(isIdle: () => boolean): () => void
  holdConnection?(): () => void
  request(method: string, params?: any): Promise<any>
  respond(id: number, result: any): void
  respondError(id: number, message: string): void
  close(): void
}

export type SessionRecoveryNotice = 'interrupted' | 'new-session'

export interface AgentBackend {
  readonly sessionSpace?: NativeSessionSpace
  readonly sessionThreads?: Record<string, string>
  readonly client: AgentClient
  readonly profile?: ApiProfile
  readonly runtimeInfo?: string
  getThreadConfiguration(threadId: string): ThreadConfiguration | undefined
  connect(settings: AgentSettings): Promise<void>
  refreshAuthentication?(settings: AgentSettings, automatic?: boolean): Promise<void>
  authenticationCommand?(settings: AgentSettings): Promise<string>
  signIn?(settings: AgentSettings, openBrowser: (url: string) => void, signal: AbortSignal): Promise<void>
  signOut?(): Promise<void>
  openThread(cwd: string, settings: AgentSettings, savedId?: string, onRecovery?: (notice: SessionRecoveryNotice) => void): Promise<string>
  resumeThread(threadId: string, cwd: string, settings: AgentSettings): Promise<string>
  resumeExistingThread?(threadId: string, cwd: string, settings: AgentSettings, replaceEmptyAfterUpgrade?: boolean): Promise<string>
  isUnsubmittedThread?(threadId: string): boolean
  listSessions(cwd: string, cursor?: string | null): Promise<SessionPage>
  listModels(): Promise<CodexModel[]>
  exportContext?(threadId: string): Promise<AgentContext>
  importContext?(context: AgentContext, cwd: string, settings: AgentSettings): Promise<string>
  inheritedTurns?(threadId: string): Promise<AgentContext['turns']>
  setGoal(threadId: string, objective: string, budget: number): Promise<void>
  getGoal(threadId: string): Promise<any>
  accountUsage?(threadId: string, tokens: number): Promise<void>
  startTurn(threadId: string, text: string, cwd: string, settings: AgentSettings, terminalOutput?: string, attachments?: readonly ModelAttachment[]): Promise<string>
  steer(threadId: string, turnId: string, text: string): Promise<void>
  interrupt(threadId: string, turnId: string): Promise<void>
}

export const PROVIDER_URLS: Record<ApiProvider, string> = {
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com',
  glm: 'https://open.bigmodel.cn/api/paas/v4',
  kimi: 'https://api.moonshot.cn/v1',
  'kimi-coding': 'https://api.kimi.com/coding/v1',
  'bailian-coding': 'https://coding.dashscope.aliyuncs.com/v1',
  claude: 'https://api.anthropic.com/v1',
  custom: '',
}
export const PROVIDER_ENV: Record<ApiProvider, string> = {
  openai: 'OPENAI_API_KEY', deepseek: 'DEEPSEEK_API_KEY', glm: 'ZAI_API_KEY', claude: 'ANTHROPIC_API_KEY',
  kimi: 'MOONSHOT_API_KEY', 'kimi-coding': 'KIMI_API_KEY',
  'bailian-coding': 'BAILIAN_CODING_PLAN_API_KEY',
  custom: 'CUSTOM_API_KEY',
}

export function usesResponsesApi (profile: ApiProfile): boolean {
  if (profile.provider === 'custom' && profile.apiFormat && !['chat-completions', 'responses'].includes(profile.apiFormat)) {
    throw new Error('不支持的自定义 API 协议')
  }
  return profile.provider === 'openai' || profile.provider === 'custom' && profile.apiFormat === 'responses'
}

export function supportsOutputDiscovery (profile: ApiProfile): boolean {
  if (profile.provider !== 'custom' || (profile.runtime && profile.runtime !== 'pi')) return false
  const config = profile.piConnection
  return !config || (config.mode === 'custom' && (config.api === 'openai-completions' || config.api === 'openai-responses'))
}

export function automaticOutput (profile: ApiProfile): boolean {
  return supportsOutputDiscovery(profile) && (profile.autoOutputTokens ?? !profile.maxOutputTokens)
}

/** Large manual ceilings also need room for the input and tool history. */
export function limitOutputToContext (profile: ApiProfile): boolean {
  return automaticOutput(profile) || (supportsOutputDiscovery(profile) && profile.contextWindow > 0 && profile.maxOutputTokens > profile.contextWindow / 2)
}

export function apiPath (profile: ApiProfile): string {
  return usesResponsesApi(profile) ? 'responses' : profile.provider === 'claude' ? 'messages' : 'chat/completions'
}

export const PROVIDER_REGIONS: Partial<Record<ApiProvider, { china: string; international: string }>> = {
  kimi: { china: PROVIDER_URLS.kimi, international: 'https://api.moonshot.ai/v1' },
  'kimi-coding': { china: PROVIDER_URLS['kimi-coding'], international: 'https://api.kimi.ai/coding/v1' },
  'bailian-coding': { china: PROVIDER_URLS['bailian-coding'], international: 'https://coding-intl.dashscope.aliyuncs.com/v1' },
}

export function isKimiProvider (provider: ApiProvider): boolean { return provider === 'kimi' || provider === 'kimi-coding' }

/** These Moonshot models always reason and reject the K2.x thinking parameter. */
export function kimiAlwaysThinks (profile: ApiProfile): boolean {
  return profile.provider === 'kimi' && /^kimi-(k3(?:\.1-pro)?|k2\.7-code)(?:-highspeed)?$/i.test(profile.model)
}

/** Zero disables the fixed tool-round limit; token budgets and cancellation still apply. */
export function apiToolRoundLimit (value: unknown): number {
  const limit = Number(value)
  return Number.isFinite(limit) ? Math.floor(Math.max(0, Math.min(100, limit))) : 0
}

export function configuredToolRoundLimit (profile: ApiProfile): number {
  return Number(profile.maxIterations) === 20 && !profile.toolRoundLimitConfigured ? 0 : apiToolRoundLimit(profile.maxIterations)
}

export function normalizeApiProfile (configured: ApiProfile): ApiProfile {
  if (configured.runtime && !['claude-code', 'pi'].includes(configured.runtime)) throw new Error('不支持的 Agent 运行时')
  const auto = automaticOutput(configured)
  const output = auto ? configured.piConnection?.maxTokens || configured.maxOutputTokens || 4096 : configured.maxOutputTokens
  return { ...configured, threads: configured.threads || {}, baseUrl: configured.baseUrl?.trim() || (configured.piConnection ? '' : PROVIDER_URLS[configured.provider]),
    model: configured.model?.trim() || '', thinking: configured.thinking || 'default', reasoningEffort: configured.reasoningEffort || '',
    ...(auto ? { autoOutputTokens: true } : {}),
    maxOutputTokens: configured.piConnection ? Math.floor(Number(output))
      : Math.floor(Math.max(256, Math.min(131072, Number(output) || 4096))),
    maxIterations: configuredToolRoundLimit(configured) }
}
export type { SavedSession }
