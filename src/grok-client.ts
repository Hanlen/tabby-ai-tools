import { AcpClient, AcpClientOptions, AcpInitializeResult, AcpSessionResult, acpSelectOption, acpSelectValues } from './acp-client'
import { resolveAcpExecutable, startLocalAcp } from './acp-local'
import { acpSpeedCatalog } from './acp-speed'
import { ExecutableContext, normalizeExecutable } from './codex-executable'
import type { CodexModel } from './codex.service'
import { isNativeAuthenticationError } from './cli-auth'

export function resolveGrokExecutable (configured = '', context: ExecutableContext = {}): string {
  return resolveAcpExecutable('Grok', ['grok'], configured, context)
}

export interface GrokSession extends AcpSessionResult {
  _meta?: { 'x.ai/sessionDetail'?: { sessionId?: string; cwd?: string } }
}

export function grokModels (session: GrokSession): CodexModel[] {
  const selector = acpSelectOption(session, 'model')
  const thinking = acpSelectOption(session, 'thought_level')
  const available = session.models?.availableModels || []
  const models = selector ? acpSelectValues(selector) : available.map(m => ({ value: m.modelId, name: m.name, description: m.description }))
  return models.map(option => {
    const isDefault = option.value === (selector?.currentValue ?? session.models?.currentModelId)
    const model = available.find(m => m.modelId === option.value)
    const meta = (model as { _meta?: {
      reasoningEffort?: string
      reasoningEfforts?: { id: string; description?: string; label?: string }[]
    } } | undefined)?._meta
    const levels = isDefault && thinking ? acpSelectValues(thinking).map(level => ({
      reasoningEffort: level.value, description: level.description || level.name,
    })) : (meta?.reasoningEfforts || []).map(level => ({
      reasoningEffort: level.id, description: level.description || level.label || level.id,
    }))
    return {
      model: option.value, displayName: option.name || option.value, description: option.description || model?.description, isDefault,
      ...(isDefault ? acpSpeedCatalog(session) : {}),
      defaultReasoningEffort: isDefault && thinking ? thinking.currentValue : meta?.reasoningEffort,
      supportedReasoningEfforts: levels,
    }
  })
}

// Grok dispatches MCP via search_tool and use_tool. The profile replaces its
// native shell, file and subagent tools without changing the user's CLI config.
export function grokMeta (rules: string) {
  return {
    rules,
    agentProfile: {
      name: 'tabby', description: 'Tabby terminal assistant',
      injectDefaultTools: false,
      toolConfig: { tools: [{ id: 'GrokBuild:search_tool' }, { id: 'GrokBuild:use_tool' }] },
    },
  }
}

export function grokVersion (info: AcpInitializeResult): string {
  return info.agentInfo?.version || (info as { _meta?: { agentVersion?: string } })._meta?.agentVersion || ''
}

export function grokPermission (params: any, sessionId: string, tools: ReadonlySet<string>, version = ''): string | undefined {
  const call = params?.toolCall
  const identity = call?._meta?.['x.ai/tool']
  if (!sessionId || params?.sessionId !== sessionId || call?.kind !== 'other' ||
      call.rawInput?.variant !== 'UseTool' || typeof call.rawInput.tool_name !== 'string') return undefined
  // 0.1.218 sends the typed UseTool input without x.ai metadata. Never
  // fall back to a free-form title or ignore conflicting identity fields.
  const legacy = /^0\.1\.\d+/.test(version) && call._meta === undefined
  if (!legacy && (call._meta?.['x.ai/requestingSessionId'] !== sessionId || identity?.namespace !== 'grok_build' ||
      identity.kind !== 'use_tool' || identity.name !== 'use_tool')) return undefined
  const tool = /^tabby__([a-zA-Z0-9_-]+)$/.exec(call.rawInput.tool_name)?.[1]
  if (!tool || !tools.has(tool) || !Array.isArray(params.options)) return undefined
  return params.options.find((o: any) => o?.kind === 'allow_once' && typeof o.optionId === 'string' && o.optionId)?.optionId
}

export function startGrokClient (configured: string, cwd: string, signal: AbortSignal,
  handlers: Pick<AcpClientOptions, 'onNotification' | 'onPermissionRequest'> = {}) {
  const selector = normalizeExecutable(configured) || 'grok'
  return startLocalAcp(() => resolveGrokExecutable(selector, { cwd }), executable => new AcpClient({
    ...handlers, executable, cwd, name: 'Grok', args: ['agent', '--no-leader', 'stdio'],
    formatRpcError: error => isNativeAuthenticationError(error)
      ? new Error('Grok authentication required. Run grok login.') : error,
  }), selector === 'grok', signal)
}

export async function inspectGrok (configured: string, cwd: string, signal: AbortSignal) {
  const { client, info } = await startGrokClient(configured, cwd, signal)
  const abort = () => { void client.close().catch(() => undefined) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    if (signal.aborted) throw new Error('请求已停止')
    if (!info.agentCapabilities?.mcpCapabilities?.http) throw new Error('Grok ACP 未声明 HTTP MCP 能力，无法注册 Tabby 工具')
    // initialize and session/list can both work before login. Do not list
    // the user's external sessions or issue a model prompt to test login.
    const session = await client.request<GrokSession>('session/new', { cwd, mcpServers: [], _meta: grokMeta('') }, 30000)
    if (typeof session?.sessionId !== 'string' || !session.sessionId.trim()) throw new Error('Grok ACP 未返回有效的会话 ID')
    if (info.agentCapabilities.sessionCapabilities?.close) {
      await client.request('session/close', { sessionId: session.sessionId }, 3000).catch(() => undefined)
    }
    return { models: grokModels(session), version: grokVersion(info) }
  } finally {
    signal.removeEventListener('abort', abort)
    await client.close()
  }
}
