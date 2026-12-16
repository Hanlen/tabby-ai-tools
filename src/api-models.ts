import { ApiProfile, normalizeApiProfile } from './agent-types'
import type { CodexModel } from './codex.service'
import { apiUrl, getApiJson, withAbort } from './api-transport'
import { modelReasoningEfforts } from './model-reasoning'
import { apiFastMode, ApiModelSpeedMetadata } from './model-speed'
import { apiHeaders } from './api-provider'

/** Discover account models without inference, with one deadline including credential lookup and pagination. */
export async function discoverApiModels (configured: ApiProfile, getKey: () => Promise<string>, signal?: AbortSignal): Promise<CodexModel[]> {
  const profile = normalizeApiProfile(configured)
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
  const timeout = setTimeout(abort, 30000)
  try {
    const url = apiUrl(profile.baseUrl, 'models')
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
