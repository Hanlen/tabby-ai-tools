import { persistInvalidCodexSelector } from './cli-selector-recovery'
import { Injectable } from '@angular/core'
import { ConfigService, PlatformService } from 'tabby-core'
import * as path from 'path'
import { pluginAgentsPath } from './plugin-agents'
import * as os from 'os'
import { promises as fs } from 'fs'
import { AgentBackend, ApiProfile, apiPath, normalizeApiProfile, supportsOutputDiscovery } from './agent-types'
import { CodexService } from './codex.service'
import { AgentSecretsService } from './agent-secrets.service'
import { AgentStore, profileFingerprint } from './agent-store'
import { ApiAgent } from './api-agent'
import { ApiProviderAdapter } from './api-provider'
import { apiUrl, withAbort } from './api-transport'
import { classifyWithPi, PiBackend, probePiModel } from './pi-agent'
import { ClaudeCodeAgent, CLAUDE_CODE_ID, claudeCodeProfile, classifyWithClaudeCode, probeClaudeCodeModel } from './claude-code-agent'
import { AntigravityAgent, ANTIGRAVITY_ID, antigravityProfile } from './antigravity-agent'
import { GrokAgent } from './grok-agent'
import { GROK_ID, grokProfile } from './grok-profile'
import { WorkBuddyAgent, WORKBUDDY_ID, workbuddyProfile } from './workbuddy-agent'
import { TaskMemoryService } from './task-memory.service'
import type { ScheduledTasksService } from './scheduled-tasks.service'
import type { AgentSettings } from './config'
import { ModelProbeResult, probeApiModel, probeCodexModel, runModelProbe } from './model-probe'
import { NativeEngine, NativeSessionSpace, isScopedSessionSpace, isSharedLoginSessionSpace, resolveConfiguredSessionSpace, spaceThreads } from './session-space'
import { CLASSIFICATION_INSTRUCTIONS, TaskRouteTarget, TaskRouteRecord, TaskRouteHandoff } from './task-routing'
import { modelReasoningEfforts } from './model-reasoning'
import { validatePiProfile } from './pi-config'
import { createHash } from 'crypto'

@Injectable()
export class AgentBackendFactory {
  scheduler?: ScheduledTasksService
  constructor (private config: ConfigService, private codex: CodexService, private secrets: AgentSecretsService, private platform: PlatformService, readonly memory?: TaskMemoryService) {}

  get defaultProfileId (): string { return this.config.store.codexAgent.defaultProfileId || '' }

  nativeSpace (engine: NativeEngine): NativeSessionSpace {
    const settings = this.config.store.codexAgent as AgentSettings
    const configPath = this.platform.getConfigPath()
    return resolveConfiguredSessionSpace(configPath ? path.join(path.dirname(configPath), 'tabby-agent-sessions') : undefined, settings, engine)
  }

  /** Selection metadata only: never expose keys, URLs, environment names or session IDs. */
  modelConnections (): { profileId: string; name: string; provider: string; model: string; reasoningEffort: string }[] {
    const settings = this.config.store.codexAgent as AgentSettings
    return [{ profileId: '', name: 'Codex（本机登录）', provider: 'codex', model: settings.model || '', reasoningEffort: settings.reasoningEffort || '' },
      { profileId: CLAUDE_CODE_ID, name: 'Claude Code（本机登录）', provider: 'claude-code', model: settings.claudeModel || 'sonnet', reasoningEffort: settings.claudeReasoningEffort || '' },
      { profileId: ANTIGRAVITY_ID, name: 'Antigravity（本机登录）', provider: 'antigravity', model: settings.antigravityModel || '', reasoningEffort: settings.antigravityReasoningEffort || '' },
      ...(settings.apiProfiles || []).map(profile => ({ profileId: profile.id, name: profile.name, provider: profile.piConnection?.mode === 'native' ? profile.piConnection.providerId : profile.piConnection ? 'pi-custom' : profile.provider, model: profile.model || '', reasoningEffort: profile.reasoningEffort || '' }))]
  }

  routingRevision (ids: string[]): string {
    const settings = this.config.store.codexAgent as AgentSettings
    const profiles = [...new Set(ids)].map(id => {
      if (!id) return [settings.executable, this.nativeSpace('codex').key, settings.model, settings.reasoningEffort, settings.codexInstructions]
      if (id === CLAUDE_CODE_ID) return [settings.claudeExecutable, this.nativeSpace('claude-code').key, settings.claudeModel, settings.claudeReasoningEffort, settings.claudeInstructions]
      const profile = settings.apiProfiles?.find(profile => profile.id === id)
      return profile && { ...profile, threads: undefined }
    })
    return createHash('sha256').update(JSON.stringify([settings.taskRouting, settings.sandbox, settings.approvalPolicy,
      settings.goalTokenBudget, settings.defaultInstructions, profiles])).digest('hex')
  }

  private routingProfile (target: TaskRouteTarget): ApiProfile {
    const settings = this.config.store.codexAgent as AgentSettings
    const configured = target.profileId === CLAUDE_CODE_ID ? claudeCodeProfile(settings) : settings.apiProfiles?.find(profile => profile.id === target.profileId)
    if (!configured) throw new Error('找不到任务分配使用的连接')
    const profile = normalizeApiProfile({ ...configured, model: target.model, reasoningEffort: target.reasoningEffort })
    if (profile.provider === 'deepseek' && profile.reasoningEffort === 'medium') profile.reasoningEffort = 'high'
    if (profile.thinking === 'disabled' && profile.reasoningEffort && ['deepseek', 'glm', 'kimi', 'kimi-coding', 'bailian-coding'].includes(profile.provider)) throw new Error('该连接已关闭思考，请清空推理强度或修改连接设置')
    if (profile.runtime === 'claude-code' && profile.reasoningEffort && !['low', 'medium', 'high', 'xhigh', 'max'].includes(profile.reasoningEffort)) throw new Error('Claude Code 不支持所选推理强度')
    if (profile.piConnection) validatePiProfile(profile)
    else if (profile.runtime !== 'claude-code') {
      apiUrl(profile, apiPath(profile))
      const levels = modelReasoningEfforts(profile, profile.model)
      if (levels.length && profile.reasoningEffort && !levels.includes(profile.reasoningEffort)) throw new Error('所选模型不支持该推理强度')
    }
    return profile
  }

  resolveRoutingTarget (target: TaskRouteTarget): TaskRouteTarget {
    return target.profileId ? { ...target, reasoningEffort: this.routingProfile(target).reasoningEffort } : target
  }

  checkRouteConnection (profileId: string, backend: AgentBackend): void {
    if (!profileId || profileId === CLAUDE_CODE_ID) {
      if (backend.sessionSpace?.key !== this.routeScope(profileId)) throw new Error('登录空间已变化，请先重连')
      return
    }
    const configured = this.config.store.codexAgent.apiProfiles?.find((profile: ApiProfile) => profile.id === profileId)
    const active = backend.profile
    const fields = ['keySource', 'apiKey', 'apiKeyEnv', 'useVault', 'thinking', 'runtime', 'piNodeExecutable'] as const
    if (!active || !configured) throw new Error('找不到任务分配使用的连接')
    const saved = normalizeApiProfile(configured)
    const fixedOutputChanged = !supportsOutputDiscovery(active) && active.maxOutputTokens !== saved.maxOutputTokens
    if (profileFingerprint(active) !== profileFingerprint(saved) || fixedOutputChanged || fields.some(field => active[field] !== saved[field])) throw new Error('连接配置已变化，请先重连')
  }

  async classifyTaskInput (target: TaskRouteTarget, input: string, signal: AbortSignal, reportUsage: (tokens: number) => void, onText?: (text: string) => void): Promise<string> {
    if (!target.profileId) throw new Error('请选择支持独立无工具判定的连接')
    const profile = this.routingProfile(target)
    if (profile.runtime === 'claude-code') return classifyWithClaudeCode(profile, this.config.store.codexAgent.claudeExecutable || 'claude',
      CLASSIFICATION_INSTRUCTIONS, input, signal, reportUsage, this.nativeSpace('claude-code'))
    if (profile.runtime === 'pi') return classifyWithPi(profile, () => this.secrets.read(profile), CLASSIFICATION_INSTRUCTIONS, input, signal, reportUsage, onText)
    const adapter = new ApiProviderAdapter({ ...profile, maxOutputTokens: Math.min(profile.maxOutputTokens, 4096) }, await withAbort(this.secrets.read(profile), signal))
    const result = await adapter.generate([adapter.user(input)], CLASSIFICATION_INSTRUCTIONS, [], signal, onText || (() => {}), undefined, reportUsage)
    if (result.tools.length || (Array.isArray(result.messages) && result.messages.some(item => item.content?.some?.((part: any) => part.type === 'refusal')))) throw new Error('判定模型拒绝请求或返回了工具调用')
    return result.text
  }

  private routingStore (): AgentStore {
    const configPath = this.platform.getConfigPath()
    if (!configPath) throw new Error('无法保存任务分配记录，请检查配置目录')
    return new AgentStore(path.join(path.dirname(configPath), 'tabby-agent-sessions'))
  }

  saveTaskRoute (record: TaskRouteRecord): Promise<void> { return this.routingStore().saveTaskRoute(record) }
  lockTaskRoute (threadId: string): Promise<() => Promise<void>> { return this.routingStore().lockNativeSession('task-route:' + threadId) }
  loadTaskRoute (threadId: string): Promise<TaskRouteRecord | undefined> { return this.routingStore().loadTaskRoute(threadId) }
  loadTaskRouteHandoff (source: string): Promise<TaskRouteHandoff | undefined> { return this.routingStore().loadTaskRouteHandoff(source) }

  routeScope (id: string): string {
    if (!id || id === CLAUDE_CODE_ID) return this.nativeSpace(id ? 'claude-code' : 'codex').key
    const profile = (this.config.store.codexAgent as AgentSettings).apiProfiles?.find(profile => profile.id === id)
    if (!profile) throw new Error('找不到任务分配使用的连接')
    return profileFingerprint(normalizeApiProfile(profile))
  }

  saveTaskRouteHandoff (source: string, threadId: string, profileId: string): Promise<void> {
    return this.routingStore().saveTaskRouteHandoff(source, { threadId, profileId, scope: this.routeScope(profileId) })
  }

  async probeModel (profileId: string, settings: AgentSettings, signal?: AbortSignal): Promise<ModelProbeResult> {
    return runModelProbe(settings, async (testSignal, reportUsage) => {
      if (!profileId) return probeCodexModel(settings, testSignal, undefined, reportUsage, this.nativeSpace('codex'))
      if (profileId === CLAUDE_CODE_ID) return probeClaudeCodeModel(
        { ...claudeCodeProfile(this.config.store.codexAgent), model: settings.model, reasoningEffort: settings.reasoningEffort },
        settings.claudeExecutable || this.config.store.codexAgent.claudeExecutable || 'claude', testSignal, reportUsage, this.nativeSpace('claude-code'))
      if (profileId === GROK_ID) throw new Error('Grok 暂不支持定时任务模型探针')
      if (profileId === WORKBUDDY_ID) throw new Error('WorkBuddy 暂不支持定时任务模型探针')
      const configured = (this.config.store.codexAgent.apiProfiles as ApiProfile[] || []).find(profile => profile.id === profileId)
      if (!configured) throw new Error('找不到所选 API 连接')
      const profile = normalizeApiProfile({ ...configured, model: settings.model, reasoningEffort: settings.reasoningEffort })
      if (profile.runtime === 'pi') return probePiModel(profile, () => this.secrets.read(profile), testSignal, reportUsage)
      return probeApiModel(profile, () => this.secrets.read(profile), testSignal, reportUsage)
    }, signal)
  }

  async createDecision (id: string, settings: AgentSettings): Promise<{ backend: AgentBackend; dispose: () => Promise<void> }> {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tabby-workflow-decision-'))
    try {
      const backend = this.create(id, true, { model: settings.model, reasoningEffort: settings.reasoningEffort }, new AgentStore(directory))
      return { backend, dispose: async () => { backend.client.close(); await fs.rm(directory, { recursive: true, force: true }) } }
    } catch (error) { await fs.rm(directory, { recursive: true, force: true }); throw error }
  }

  create (id = '', isolated = false, override?: Pick<ApiProfile, 'model' | 'reasoningEffort'>, storeOverride?: AgentStore): AgentBackend {
    const backend = this.createBackend(id, isolated, override, storeOverride)
    backend.pluginAgentsFile = pluginAgentsPath(this.platform.getConfigPath())
    return backend
  }

  private createBackend (id: string, isolated: boolean, override?: Pick<ApiProfile, 'model' | 'reasoningEffort'>, storeOverride?: AgentStore): ApiAgent | CodexService {
    const configPath = this.platform.getConfigPath()
    const store = storeOverride || (configPath ? new AgentStore(path.join(path.dirname(configPath), 'tabby-agent-sessions')) : undefined)
    if (!id) {
      const space = this.nativeSpace('codex')
      const backend = isolated || isScopedSessionSpace(space) ? new CodexService() : this.codex
      persistInvalidCodexSelector(backend.client, this.config)
      backend.sessionSpace = space
      backend.sessionThreads = spaceThreads(this.config.store.codexAgent, 'codex', space)
      const scoped = !storeOverride && space.root ? new AgentStore(path.join(space.root, 'index')) : store
      if (scoped) backend.setContextStore?.(scoped)
      if (!storeOverride && store && isSharedLoginSessionSpace(space)) backend.setOwnershipStore?.(store)
      return backend
    }
    if (id === CLAUDE_CODE_ID) {
      if (!store) throw new Error('无法定位 Tabby 配置目录，Claude Code 会话需要持久化存储')
      const space = this.nativeSpace('claude-code')
      const scoped = !storeOverride && space.root ? new AgentStore(path.join(space.root, 'index')) : store
      const backend = new ClaudeCodeAgent({ ...claudeCodeProfile(this.config.store.codexAgent), ...override }, scoped, this.config.store.codexAgent.claudeExecutable || 'claude', space)
      backend.sessionThreads = spaceThreads(this.config.store.codexAgent, 'claude-code', space)
      return backend
    }
    if (id === ANTIGRAVITY_ID) {
      if (!store) throw new Error('无法定位 Tabby 配置目录，Antigravity 会话需要持久化存储')
      return new AntigravityAgent({ ...antigravityProfile(this.config.store.codexAgent), ...override }, store, this.config.store.codexAgent.antigravityExecutable || 'agy')
    }
    if (id === GROK_ID) {
      if (!store) throw new Error('无法定位 Tabby 配置目录，Grok 会话需要持久化存储')
      const settings = this.config.store.codexAgent
      return new GrokAgent({ ...grokProfile(settings), ...override }, store, settings.grokExecutable)
    }
    if (id === WORKBUDDY_ID) {
      if (!store) throw new Error('无法定位 Tabby 配置目录，WorkBuddy 会话需要持久化存储')
      return new WorkBuddyAgent({ ...workbuddyProfile(this.config.store.codexAgent), ...override }, store, this.config.store.codexAgent.workbuddyExecutable || '')
    }
    const configured = (this.config.store.codexAgent.apiProfiles as ApiProfile[] || []).find(profile => profile.id === id)
    if (!configured) throw new Error('找不到所选 API 连接，请重新选择')
    const profile = normalizeApiProfile({ ...configured, ...override })
    if (!store) throw new Error('无法定位 Tabby 配置目录，API 会话需要持久化存储')
    return profile.runtime === 'pi' ? new PiBackend(profile, store, () => this.secrets.read(profile)) : new ApiAgent(profile, store, () => this.secrets.read(profile))
  }
}
