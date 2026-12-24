import { ApiProfile, PiProtocol } from './agent-types'
import { apiFastMode } from './model-speed'
import { apiUrl } from './api-transport'
import type { CodexModel } from './codex.service'
import * as bundled from './pi-catalog.json'

export interface PiCatalogModel {
  id: string; name: string; api: string; baseUrl: string; contextWindow: number; maxTokens: number
  reasoning: boolean; thinkingLevels: string[]; input: string[]
}
export interface PiCatalogProvider {
  id: string; name: string; baseUrl: string; unavailableReason: string; apiKey: boolean; oauth: boolean; models: PiCatalogModel[]
}
export const piCatalog = bundled as { sdkVersion: string; source: string; providers: PiCatalogProvider[] }
export const piProtocols: PiProtocol[] = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai']
export function piProvider (profile: ApiProfile): PiCatalogProvider | undefined {
  const config = profile.piConnection
  return config?.mode === 'native' ? piCatalog.providers.find(p => p.id === config.providerId) : undefined
}
export function piModel (profile: ApiProfile): PiCatalogModel | undefined { return piProvider(profile)?.models.find(m => m.id === profile.model) }
export function piModels (profile: ApiProfile): CodexModel[] {
  const provider = piProvider(profile)
  const catalog = new Map(provider?.models.map(model => [model.id, model]))
  const models: (CodexModel & { id?: string })[] = []
  for (const model of catalog.values()) {
    const endpoint = profile.baseUrl || model.baseUrl
    // The bundled catalog describes the SDK endpoint, not an arbitrary override.
    const hasVariant = (id: string) => {
      const variant = catalog.get(id)
      return !!variant && variant.api === model.api && variant.baseUrl === model.baseUrl &&
        variant.maxTokens >= profile.maxOutputTokens && model.input.every(input => variant.input.includes(input)) &&
        (profile.thinking !== 'disabled' || variant.thinkingLevels.includes('off')) &&
        (!profile.reasoningEffort || variant.thinkingLevels.includes(profile.reasoningEffort))
    }
    const fast = endpoint.replace(/\/+$/, '') === model.baseUrl.replace(/\/+$/, '') && piProtocols.includes(model.api as PiProtocol)
      ? apiFastMode({ ...profile, baseUrl: endpoint }, model, hasVariant, model.api as PiProtocol) : undefined
    models.push({ id: model.id, model: model.id, displayName: model.name, ...(fast ? { apiFast: fast } : {}),
      supportedReasoningEfforts: model.thinkingLevels.map(reasoningEffort => ({ reasoningEffort, description: reasoningEffort })) })
  }
  const api = profile.piConnection?.api
  if (api && profile.model && !catalog.has(profile.model)) {
    const fast = apiFastMode({ ...profile, baseUrl: profile.baseUrl || provider?.baseUrl || '' }, { id: profile.model }, () => false, api)
    if (fast) models.push({ model: profile.model, displayName: profile.model, apiFast: fast })
  }
  return models
}
export function validatePiProfile (profile: ApiProfile): void {
  const config = profile.piConnection
  if (!config) { apiUrl(profile, ''); return }
  if (profile.runtime !== 'pi' || config.version !== 1 || !['native', 'custom'].includes(config.mode)) throw new Error('Invalid Pi connection schema')
  if (!profile.model.trim()) throw new Error('Model ID is required')
  let model: PiCatalogModel | undefined
  if (config.mode === 'native') {
    const provider = piProvider(profile)
    if (!provider) throw new Error('Unknown SDK provider')
    if (provider.unavailableReason) throw new Error(provider.unavailableReason)
    model = piModel(profile)
    if (profile.keySource === 'none') throw new Error('Native providers require an explicit credential source')
    apiUrl({ ...profile, baseUrl: profile.baseUrl || model?.baseUrl || provider.baseUrl }, '')
  } else apiUrl(profile, '')
  if (!model) {
    if (!config.api || !piProtocols.includes(config.api)) throw new Error('Manual model: choose its protocol')
    if (!Number.isInteger(profile.contextWindow) || profile.contextWindow < 256) throw new Error('Manual model: set context window (at least 256 tokens)')
    if (!Number.isInteger(config.maxTokens) || config.maxTokens! < 256) throw new Error('Manual model: set maximum output capability (at least 256 tokens)')
  }
  const maximum = model?.maxTokens || config.maxTokens!
  if (!Number.isInteger(profile.maxOutputTokens) || profile.maxOutputTokens < 256 || profile.maxOutputTokens > maximum) throw new Error(`Output budget must be 256–${maximum} tokens`)
  if (model && profile.reasoningEffort && !model.thinkingLevels.includes(profile.reasoningEffort)) throw new Error('Unsupported thinking level for selected SDK model')
}
