import { ApiProfile, automaticOutput, normalizeApiProfile, supportsOutputDiscovery } from './agent-types'
import type { CodexModel } from './codex.service'
import { apiUrl, getApiJson, withAbort } from './api-transport'
import { modelReasoningEfforts } from './model-reasoning'
import { apiFastMode, ApiModelSpeedMetadata } from './model-speed'
import { apiHeaders } from './api-provider'

function firstLimit (...values: unknown[]): number | undefined {
  return values.find((n): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 256)
}

/** Context length includes input. Only explicit generation limits can set output. */
function modelLimits (item: any): Pick<CodexModel, 'contextWindow' | 'maxOutputTokens'> {
  const contextWindow = firstLimit(item.limit?.context, item.context_length, item.max_model_len, item.max_context_length, item.context_window, item.meta?.n_ctx)
  const maxOutputTokens = firstLimit(item.limit?.output, item.max_output_tokens, item.max_completion_tokens,
    item.meta?.llamaswap?.max_output_tokens, item.top_provider?.max_completion_tokens)
  return { ...(contextWindow ? { contextWindow } : {}), ...(maxOutputTokens ? { maxOutputTokens } : {}) }
}

/** Resolve once per turn, after routing. A missing or slow model listing must
 * not prevent a manual ID from working or replay a generation request. */
export async function resolveModelOutput (profile: ApiProfile, getKey: () => Promise<string>, signal: AbortSignal): Promise<ApiProfile> {
  if (!automaticOutput(profile)) return profile
  const fallback = normalizeApiProfile(profile)
  try {
    const models = await discoverApiModels(fallback, getKey, signal, 3000)
    const selected = models.find(model => model.model === fallback.model)
    if (!selected) return fallback
    const maxOutputTokens = selected.maxOutputTokens || fallback.maxOutputTokens
    const contextWindow = selected.contextWindow ? Math.min(selected.contextWindow, fallback.contextWindow || selected.contextWindow) : fallback.contextWindow
    return { ...fallback, contextWindow, maxOutputTokens,
      ...(fallback.piConnection ? { piConnection: { ...fallback.piConnection, maxTokens: maxOutputTokens } } : {}) }
  } catch (error) {
    if (signal.aborted) throw error
    return fallback
  }
}

/** Discover account models without inference, with one deadline including credential lookup and pagination. */
export async function discoverApiModels (configured: ApiProfile, getKey: () => Promise<string>, signal?: AbortSignal, timeoutMs = 30000): Promise<CodexModel[]> {
  const profile = normalizeApiProfile(configured)
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
  const timeout = setTimeout(abort, timeoutMs)
  try {
    const url = apiUrl(profile, 'models')
    const key = await withAbort(getKey(), controller.signal)
    const headers = apiHeaders(profile, key)
    const models = new Map<string, { item: ApiModelSpeedMetadata; model: CodexModel }>()
    const cursors = new Set<string>()
    for (let page = 0; page < 100; page++) {
      const result = await getApiJson(url, headers, controller.signal)
      if (!Array.isArray(result?.data)) throw new Error('API 模型列表格式不兼容，请手动填写模型 ID')
      for (const item of result.data) {
        if (typeof item?.id !== 'string' || !item.id.trim() || models.has(item.id)) continue
        const levels: string[] = Array.isArray(item.effort?.supported_levels)
          ? item.effort.supported_levels.filter((value: unknown) => typeof value === 'string' && value)
          : modelReasoningEfforts(profile, item.id)
        models.set(item.id, { item, model: { model: item.id, displayName: item.display_name || item.name || item.id,
          ...(supportsOutputDiscovery(profile) ? modelLimits(item) : {}),
          description: typeof item.description === 'string' ? item.description.slice(0, 2000) : '',
          isDefault: item.id === profile.model,
          defaultReasoningEffort: levels.includes(item.effort?.default_level) ? item.effort.default_level : '',
          supportedReasoningEfforts: levels.map(reasoningEffort => ({ reasoningEffort, description: reasoningEffort })) } })
      }
      if (!result.has_more) {
        // A high-speed variant can be listed on a later page than its base model.
        return Array.from(models.values(), ({ item, model }) => {
          const fast = apiFastMode(profile, item, id => models.has(id))
          return fast ? { ...model, apiFast: fast } : model
        })
      }
      const cursor = result.last_id || result.data[result.data.length - 1]?.id
      if (typeof cursor !== 'string' || !cursor || cursors.has(cursor)) throw new Error('模型列表分页无效，请重试或手动填写模型 ID')
      cursors.add(cursor)
      url.searchParams.set('after_id', cursor)
    }
    throw new Error('模型列表分页超过上限，请手动填写模型 ID')
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
  }
}
