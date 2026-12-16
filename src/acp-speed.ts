import { AcpClient, AcpSessionResult, acpSelectOption, acpSelectValues } from './acp-client'
import type { AgentSettings } from './config'
import type { CodexModel } from './codex.service'
import { turnSpeed } from './model-speed'

// ACP config options describe the current model only. Never interpret a permission
// mode, a thought level or a translated display name as a speed choice.
function speedOption (session: AcpSessionResult) {
  for (const option of session.configOptions || []) {
    if (option.type !== 'select' || option.category === 'mode' || !['speed', 'service_tier', 'serviceTier', 'fast_mode', 'fastMode'].includes(option.id)) continue
    const toggle = option.id === 'fast_mode' || option.id === 'fastMode'
    const values = acpSelectValues(option).map(entry => entry.value)
    const fast = values.find(value => toggle ? value === 'on' : value === 'fast' || value === 'priority')
    const standard = values.find(value => toggle ? value === 'off' : value === 'standard' || value === 'default')
    if (fast && standard && [fast, standard].includes(option.currentValue)) {
      return { id: option.id, current: option.currentValue, fast, standard }
    }
  }
  return undefined
}

export function acpSpeedCatalog (session: AcpSessionResult): Partial<CodexModel> {
  const speed = speedOption(session)
  return speed ? { serviceTiers: [{ id: 'fast' }], defaultServiceTier: speed.current === speed.fast ? 'fast' : 'default' } : {}
}

export function acpTurnSpeed (settings: AgentSettings, thread: string, model: string): AgentSettings['turnSpeed'] {
  return turnSpeed(settings, thread, model || settings.turnSpeed?.model) ? settings.turnSpeed : undefined
}

export async function withAcpSpeed<T> (client: AcpClient, sessionId: string, session: AcpSessionResult,
  choice: AgentSettings['turnSpeed'], prompt: () => Promise<T>, detach: () => void): Promise<T> {
  if (!choice) return prompt()
  const speed = speedOption(session)
  const effort = acpSelectOption(session, 'thought_level')?.currentValue
  if (!speed || acpSelectOption(session, 'model')?.currentValue !== choice.model) throw new Error('当前连接或模型未提供 Fast 提速')
  const requested = choice.tier === 'default' ? speed.standard : speed.fast
  if (requested === speed.current) return prompt()
  const set = async (value: string) => {
    const updated = await client.request<AcpSessionResult>('session/set_config_option', { sessionId, configId: speed.id, value }, 15000)
    const actual = speedOption(updated)
    if ((updated.sessionId !== undefined && updated.sessionId !== sessionId) || actual?.id !== speed.id || actual.current !== value ||
        acpSelectOption(updated, 'model')?.currentValue !== choice.model ||
        acpSelectOption(updated, 'thought_level')?.currentValue !== effort) throw new Error('当前连接或模型未提供 Fast 提速')
  }
  try {
    await set(requested)
    return await prompt()
  } finally {
    // A native session can survive the CLI. Never resume an unconfirmed override.
    try { await set(speed.current) } catch (error) { detach(); throw error }
  }
}
