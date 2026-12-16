import type { AgentSettings } from './config'
import type { ApiProfile, PiProtocol } from './agent-types'
import type { CodexModel } from './codex.service'

export type FastTier = 'fast' | 'priority'
export type TurnSpeed = FastTier | 'default'

export function turnSpeed (settings: AgentSettings, threadId: string, model?: string | null): TurnSpeed | undefined {
  const speed = settings.turnSpeed
  if (settings.decisionOnly || !speed || speed.threadId !== threadId || speed.model !== model) return undefined
  return isFastTier(speed.tier) || speed.tier === 'default' ? speed.tier : undefined
}

export function isFastTier (tier: unknown): tier is FastTier {
  return tier === 'fast' || tier === 'priority'
}

export function fastTier (model?: CodexModel): FastTier | undefined {
  if (!model) return undefined
  const fast = model.apiFast
  if (fast) return fast.kind === 'google' || (fast.kind === 'tier' && fast.value === 'priority') ? 'priority' : 'fast'
  // A structured catalog takes precedence over the deprecated list of speed names.
  if (Array.isArray(model.serviceTiers) && model.serviceTiers.length) {
    return model.serviceTiers.map(tier => tier?.id).find(isFastTier)
  }
  if (Array.isArray(model.additionalSpeedTiers) && model.additionalSpeedTiers.includes('fast')) return 'fast'
  return undefined
}

/** The same sidebar choice has different wire formats. Never forward arbitrary catalog fields. */
export type ApiFast =
  | { kind: 'tier'; value: FastTier | 'performance'; standard?: 'default' | 'on_demand' | 'standard' }
  | { kind: 'speed' }
  | { kind: 'google' }
  | { kind: 'model'; model: string }

export type ApiSpeedRequest = { service_tier: FastTier | 'performance' | 'default' | 'on_demand' | 'standard' }
  | { speed: 'fast' } | { serviceTier: 'priority' } | { model: string }

export function apiSpeedForTurn (settings: AgentSettings, threadId: string, model: string): ApiSpeedRequest | undefined {
  const tier = turnSpeed(settings, threadId, model)
  const fast = settings.turnSpeed?.apiFast
  if (!tier || !fast) return undefined
  if (tier === 'default') return fast.kind === 'tier' && fast.standard ? { service_tier: fast.standard } : undefined
  switch (fast.kind) {
    case 'tier': return { service_tier: fast.value }
    case 'speed': return { speed: 'fast' }
    case 'google': return { serviceTier: 'priority' }
    case 'model': return { model: fast.model }
  }
}

export interface ApiModelSpeedMetadata {
  id: string
  supported_speeds?: unknown
  service_tiers?: unknown
  serviceTiers?: unknown
  supported_service_tiers?: unknown
}

function ids (values: unknown): string[] {
  if (!Array.isArray(values)) return []
  return values.map(value => typeof value === 'string' ? value : value?.id).filter(id => typeof id === 'string')
}

function variantId (endpoint: string, id: string): string | undefined {
  if (/-(highspeed|fast)$/.test(id) || id.includes(':')) return undefined
  if (/^https:\/\/ai-gateway\.vercel\.sh(?:\/v1)?$/.test(endpoint)) return id + '-fast'
  if (/^https:\/\/api\.fireworks\.ai\/inference(?:\/v1)?$/.test(endpoint)) {
    if (/^accounts\/fireworks\/models\/(glm-5p3|kimi-k3)$/.test(id)) return id.replace('/models/', '/routers/') + '-fast'
    if (/^accounts\/fireworks\/routers\/(glm|kimi)-latest$/.test(id)) return id.replace(/-latest$/, '-fast-latest')
  }
  return id + '-highspeed'
}

/** Explicit metadata wins, including negative answers. Only infer protocol-specific options at official endpoints. */
export function apiFastMode (profile: ApiProfile, item: ApiModelSpeedMetadata, hasVariant: (id: string) => boolean, protocol?: PiProtocol): ApiFast | undefined {
  const endpoint = profile.baseUrl.replace(/\/+$/, '')
  const id = item.id
  const api = protocol || (profile.provider === 'claude' ? 'anthropic-messages'
    : profile.provider === 'openai' || profile.apiFormat === 'responses' ? 'openai-responses' : 'openai-completions')
  if (api === 'google-generative-ai') {
    if (/^https:\/\/generativelanguage\.googleapis\.com(?:\/v1beta)?$/.test(endpoint) &&
      /^gemini-(?:4-(?:carbon|neon|hydrogen|argon)|3\.[68]-flash|3\.[15]-flash-lite|3\.1-pro-preview|3-flash-preview|2\.5-flash-lite)$/.test(id)) return { kind: 'google' }
    return undefined
  }
  if (ids(item.supported_speeds).includes('fast')) return { kind: 'speed' }
  const tiers = ids(item.service_tiers ?? item.serviceTiers ?? item.supported_service_tiers)
  const value = tiers.find((tier): tier is FastTier | 'performance' => isFastTier(tier) || tier === 'performance')
  if (value) {
    const standard = tiers.find((tier): tier is 'default' | 'on_demand' | 'standard' => tier === 'default' || tier === 'on_demand' || tier === 'standard')
    return { kind: 'tier', value, standard: standard || (profile.provider === 'openai' ? 'default' : undefined) }
  }
  if (['supported_speeds', 'service_tiers', 'serviceTiers', 'supported_service_tiers'].some(key => key in item)) return undefined
  if (api === 'anthropic-messages' && /^https:\/\/api\.anthropic\.com(?:\/v1)?$/.test(endpoint) &&
    /^claude-(?:opus-5(?:-5)?|fable-5-2|mythos-5-2)$/.test(id)) return { kind: 'speed' }
  if (api !== 'anthropic-messages' && endpoint === 'https://api.openai.com/v1' &&
    /^gpt-(?:6\.3-astra|6\.2-(?:astra|sol)|6\.1-(?:sol|terra)|6-(?:astra|sol|luna)|5\.6-sol)(?:-\d{4}-\d{2}-\d{2})?$/.test(id)) {
    return { kind: 'tier', value: 'fast', standard: 'default' }
  }
  if (api === 'openai-completions' && endpoint === 'https://api.groq.com/openai/v1') {
    return { kind: 'tier', value: 'performance', standard: 'on_demand' }
  }
  if (/^https:\/\/openrouter\.ai\/api(?:\/v1)?$/.test(endpoint) && /^[\w.-]+\/[\w.-]+$/.test(id) && !id.startsWith('openrouter/')) {
    return { kind: 'model', model: id + ':nitro' }
  }
  const variant = variantId(endpoint, id)
  return variant && hasVariant(variant) ? { kind: 'model', model: variant } : undefined
}
