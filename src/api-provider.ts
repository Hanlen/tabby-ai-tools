import { randomUUID } from 'crypto'
import { translate } from './i18n'
import { ApiProfile, ModelContextUsage, limitOutputToContext, apiKeySource, apiPath, usesResponsesApi, isKimiProvider, kimiAlwaysThinks } from './agent-types'
import { estimatedApiInput } from './api-context'
import { ApiContextOverflow, apiUrl, contextOverflow, streamApi } from './api-transport'
import type { ApiSpeedRequest } from './model-speed'
import { modelReasoningEfforts } from './model-reasoning'
import { anthropicAttachment, attachmentCaption, attachmentDataUrl, attachmentText, messageAttachments, ModelAttachment } from './model-attachments'

/** Identify this client honestly, including when using Kimi membership endpoints. */
export function apiHeaders (profile: ApiProfile, key: string): Record<string, string> {
  if (profile.provider === 'custom' && apiKeySource(profile) === 'none') return {}
  return profile.provider === 'claude' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
    : { authorization: `Bearer ${key}`, ...(isKimiProvider(profile.provider) || profile.provider === 'bailian-coding' ? { 'user-agent': 'tabby-ai-tools' } : {}) }
}

export interface ToolDefinition { name: string; description: string; inputSchema: any }
export interface ModelToolCall { id: string; name: string; arguments: string }
export interface ToolResult { id: string; result: string; error?: boolean }
export type StreamProgress =
  | { phase: 'thinking' | 'tools'; receivedChars: number; delta?: string }
  | { phase: 'assistant_message'; text: string; status: 'completed' | 'incomplete' }

export function outputLimitError (maxTokens: number, noText = false): Error {
  const message = noText
    ? translate('模型在生成正文前已达到本次 {0} tokens 的输出上限。思考也计入额度。', [maxTokens])
    : translate('回复已截断，当前输出上限为 {0} tokens。请调高连接的最大输出或要求模型简短回复。', [maxTokens])
  return Object.assign(new Error(message), { terminationReason: 'execution_limit' })
}

export interface ModelResult {
  text: string
  needsTaskReport?: boolean
  goalUpdateDenied?: boolean
  toolCompleted?: boolean
  messages: any[]
  tools: ModelToolCall[]
  inputTokens: number
  outputTokens: number
  totalTokens: number
  usageReported: boolean
  stop: 'end' | 'tools'
}

export class ApiProviderAdapter {
  constructor (readonly profile: ApiProfile, private key: string, private cacheKey: string = randomUUID(), private speedRequest?: ApiSpeedRequest) {}

  user (text: string, attachments: readonly ModelAttachment[] = []): any {
    return { role: 'user', content: text, ...(attachments.length ? { tabbyAttachments: attachments } : {}) }
  }

  private wireMessage (message: any): any {
    const files = messageAttachments(message)
    if (!files.length) return message
    const content = [message.content, attachmentCaption(files)].join('\n')
    if (usesResponsesApi(this.profile)) return { role: 'user', content: [{ type: 'input_text', text: content }, ...files.map(file => {
      if (file.kind === 'text') return { type: 'input_text', text: attachmentText(file) }
      if (file.kind === 'pdf') return { type: 'input_file', filename: file.name, file_data: attachmentDataUrl(file) }
      return { type: 'input_image', image_url: attachmentDataUrl(file), detail: 'auto' }
    })] }
    if (this.profile.provider === 'claude') return { role: 'user', content: [{ type: 'text', text: content }, ...files.map(anthropicAttachment)] }
    return { role: 'user', content: [{ type: 'text', text: content }, ...files.map(file => {
      if (file.kind === 'text') return { type: 'text', text: attachmentText(file) }
      if (file.kind === 'pdf') return { type: 'file', file: { filename: file.name, file_data: attachmentDataUrl(file) } }
      return { type: 'image_url', image_url: { url: attachmentDataUrl(file) } }
    })] }
  }

  toolResults (results: ToolResult[]): any[] {
    if (usesResponsesApi(this.profile)) return results.map(result => ({ type: 'function_call_output', call_id: result.id, output: result.result }))
    if (this.profile.provider === 'claude') return [{ role: 'user', content: results.map(result => ({ type: 'tool_result', tool_use_id: result.id, content: result.result, is_error: !!result.error })) }]
    return results.map(result => ({ role: 'tool', tool_call_id: result.id, content: result.result }))
  }

  async generate (messages: any[], system: string, tools: ToolDefinition[], signal: AbortSignal, onText: (text: string) => void, onProgress?: (progress: StreamProgress) => void, onUsage?: (totalTokens: number) => void, _onContext?: (usage: ModelContextUsage) => void): Promise<ModelResult> {
    const p = this.profile
    let maxOutputTokens = p.maxOutputTokens
    if (limitOutputToContext(p) && p.contextWindow) {
      const input = Math.ceil(estimatedApiInput(messages) + (system.length + JSON.stringify(tools).length) / 3)
      // A character estimate can exceed the entire window on a small model.
      // Keep the planned reserve in that case and let real overflow trigger recovery.
      const remaining = p.contextWindow - input
      maxOutputTokens = Math.min(maxOutputTokens, remaining > 0 ? remaining : Math.floor(p.contextWindow / 4))
    }
    messages = messages.map(message => this.wireMessage(message))
    const openai = usesResponsesApi(p)
    const claude = p.provider === 'claude'
    const path = apiPath(p)
    const headers = apiHeaders(p, this.key)
    const body: any = { model: p.model, stream: true }
    if (this.speedRequest && !p.runtime) {
      Object.assign(body, this.speedRequest)
      if (claude && body.speed === 'fast' && p.model === 'claude-opus-5') headers['anthropic-beta'] = 'fast-mode-2026-02-01'
    }
    if (openai) {
      Object.assign(body, { instructions: system, input: messages, store: false, include: ['reasoning.encrypted_content'], max_output_tokens: maxOutputTokens,
        ...(tools.length ? { tools: tools.map(tool => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.inputSchema, strict: false })) } : {}) })
      if (p.reasoningEffort) body.reasoning = { effort: p.reasoningEffort }
      if (p.provider === 'openai' && p.reasoningEffort !== 'none' &&
        (p.reasoningEffort || modelReasoningEfforts(p, p.model).length)) {
        body.reasoning = { ...body.reasoning, summary: 'auto' }
      }
    } else if (claude) {
      Object.assign(body, { system, messages, max_tokens: maxOutputTokens,
        ...(tools.length ? { tools: tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema })) } : {}) })
      if (p.thinking === 'enabled') body.thinking = { type: 'adaptive' }
      if (p.thinking === 'disabled') body.thinking = { type: 'disabled' }
      if (p.reasoningEffort) body.output_config = { effort: p.reasoningEffort }
    } else {
      const history = p.provider === 'deepseek' ? messages.map(message => message.role === 'assistant'
        ? { ...message, content: message.content || '', reasoning_content: message.reasoning_content || '' } : message) : messages
      Object.assign(body, { messages: [{ role: 'system', content: system }, ...history], max_tokens: maxOutputTokens,
        ...(p.provider === 'deepseek' || isKimiProvider(p.provider) || p.provider === 'bailian-coding' ? { stream_options: { include_usage: true } } : {}),
        ...(isKimiProvider(p.provider) ? { prompt_cache_key: this.cacheKey } : {}),
        ...(tools.length ? { tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } })) } : {}) })
      const alwaysThinks = kimiAlwaysThinks(p)
      if ((alwaysThinks || p.provider === 'kimi-coding' && /^k3\.1-pro(?:-highspeed)?$/i.test(p.model)) && p.thinking === 'disabled') {
        throw new Error('此 Kimi 模型仅支持思考模式，请选择服务商默认或开启')
      }
      if (p.provider !== 'custom' && p.thinking !== 'default' && !alwaysThinks) {
        if (p.provider === 'bailian-coding') body.enable_thinking = p.thinking === 'enabled'
        else body.thinking = { type: p.thinking }
      }
      if (p.reasoningEffort && (p.provider === 'custom' || p.thinking !== 'disabled')) body.reasoning_effort = p.reasoningEffort
    }
    let inputTokens = 0, outputTokens = 0, totalTokens = 0
    let usageReported = false
    let inputFilledWindow = false
    let stop = ''
    let text = '', reasoning = ''
    const calls = new Map<number, any>()
    const blocks: any[] = []
    let responseOutput: any[] | undefined
    let claudeStopped = false
    let reasoningChars = 0, toolChars = 0
    const progress = (phase: 'thinking' | 'tools', delta: string) => {
      if (!delta) return
      if (phase === 'thinking') reasoningChars += delta.length
      else toolChars += delta.length
      onProgress?.({ phase, receivedChars: phase === 'thinking' ? reasoningChars : toolChars, ...(phase === 'thinking' ? { delta } : {}) })
    }
    for await (const event of streamApi(apiUrl(p, path), headers, body, signal)) {
      if (openai) {
        if (event.type === 'response.output_text.delta') onText(event.delta || '')
        if (event.type === 'response.reasoning_summary_text.delta') progress('thinking', event.delta || '')
        if (event.type === 'response.function_call_arguments.delta') progress('tools', event.delta || '')
        if (['response.completed', 'response.failed', 'response.incomplete'].includes(event.type)) {
          const usage = event.response?.usage
          if (usage) {
            usageReported = true
            inputTokens = usage.input_tokens || 0; outputTokens = usage.output_tokens || 0
            totalTokens = usage.total_tokens ?? inputTokens + outputTokens
            onUsage?.(totalTokens)
          }
        }
        if (event.type === 'response.completed') {
          responseOutput = event.response?.output
          stop = 'end'
        }
        if (['response.failed', 'response.incomplete'].includes(event.type)) {
          if (contextOverflow(event.response?.error ?? event.response?.incomplete_details)) throw new ApiContextOverflow()
          if (p.provider === 'custom' && event.response?.incomplete_details?.reason === 'max_output_tokens') {
            onProgress?.({ phase: 'assistant_message', text: '', status: 'incomplete' })
            throw outputLimitError(maxOutputTokens)
          }
          throw new Error('模型输出失败或达到输出上限；本轮未完成')
        }
      } else if (claude) {
        if (event.type === 'message_start') {
          const usage = event.message?.usage
          usageReported = !!usage
          inputTokens = (usage?.input_tokens || 0) + (usage?.cache_read_input_tokens || 0) + (usage?.cache_creation_input_tokens || 0)
          onUsage?.(inputTokens + outputTokens)
        }
        if (event.type === 'content_block_start') blocks[event.index] = { ...event.content_block }
        if (event.type === 'content_block_delta') {
          const block = blocks[event.index]
          if (!block) throw new Error('Claude 流缺少 content_block_start')
          const delta = event.delta
          if (delta.type === 'text_delta') { block.text = (block.text || '') + delta.text; onText(delta.text) }
          if (delta.type === 'thinking_delta') { block.thinking = (block.thinking || '') + delta.thinking; progress('thinking', delta.thinking) }
          if (delta.type === 'signature_delta') block.signature = (block.signature || '') + delta.signature
          if (delta.type === 'input_json_delta') { block.partial = (block.partial || '') + delta.partial_json; progress('tools', delta.partial_json) }
        }
        if (event.type === 'message_delta') {
          stop = event.delta?.stop_reason || stop
          outputTokens = event.usage?.output_tokens || 0
          onUsage?.(inputTokens + outputTokens)
        }
        if (event.type === 'message_stop') {
          claudeStopped = true
          totalTokens = inputTokens + outputTokens
          if (!stop) throw new Error('Claude 流缺少 stop_reason')
        }
      } else {
        if (event.usage) {
          usageReported = true
          inputTokens = event.usage.prompt_tokens || 0; outputTokens = event.usage.completion_tokens || 0
          inputFilledWindow = p.contextWindow > 0 && inputTokens >= p.contextWindow && event.usage.completion_tokens === 0
          totalTokens = event.usage.total_tokens ?? inputTokens + outputTokens
          onUsage?.(totalTokens)
        }
        const choice = event.choices?.[0]
        const delta = choice?.delta
        if (delta?.content) { text += delta.content; onText(delta.content) }
        if (delta?.reasoning_content) { reasoning += delta.reasoning_content; progress('thinking', delta.reasoning_content) }
        for (const part of delta?.tool_calls || []) {
          const call = calls.get(part.index) || { id: '', name: '', arguments: '' }
          if (part.id) call.id = part.id
          if (part.function?.name) call.name += part.function.name
          if (part.function?.arguments) call.arguments += part.function.arguments
          progress('tools', part.function?.arguments || part.function?.name || '')
          if (call.arguments.length > 1024 * 1024) throw new Error('工具参数过大')
          calls.set(part.index, call)
        }
        if (choice?.finish_reason) stop = choice.finish_reason
      }
    }
    if (signal.aborted) throw new Error('请求已停止')
    if (claude && !claudeStopped) throw new Error('Claude 流意外中断')
    // Some compatible endpoints truncate the input to the entire window and return an empty length stop.
    if (contextOverflow({ code: stop }) || (stop === 'length' && inputFilledWindow && !text && !reasoning && !calls.size)) throw new ApiContextOverflow()
    if (p.provider === 'custom' && stop === 'length') {
      onProgress?.({ phase: 'assistant_message', text, status: 'incomplete' })
      throw outputLimitError(maxOutputTokens, !text.trim())
    }
    if (!['end', 'stop', 'tool_calls', 'end_turn', 'tool_use', 'stop_sequence'].includes(stop)) throw new Error(`模型回复未正常完成（${stop || '流中断'}）`)
    let output: any[], toolCalls: ModelToolCall[]
    if (openai) {
      if (!Array.isArray(responseOutput)) throw new Error('OpenAI 流缺少完整 output')
      output = responseOutput
      toolCalls = output.filter(item => item.type === 'function_call').map(item => ({ id: item.call_id, name: item.name, arguments: item.arguments }))
    } else if (claude) {
      for (const block of blocks) {
        if (!block) throw new Error('Claude 流内容块不连续')
        if (block.type === 'tool_use' && block.partial !== undefined) { block.input = JSON.parse(block.partial); delete block.partial }
      }
      output = [{ role: 'assistant', content: blocks }]
      toolCalls = blocks.filter(block => block.type === 'tool_use').map(block => ({ id: block.id, name: block.name, arguments: JSON.stringify(block.input) }))
    } else {
      toolCalls = [...calls.values()]
      output = [{ role: 'assistant', content: text || null, ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(toolCalls.length ? { tool_calls: toolCalls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })) } : {}) }]
    }
    if (toolCalls.some(call => !call.id || !call.name || typeof call.arguments !== 'string') || new Set(toolCalls.map(call => call.id)).size !== toolCalls.length) throw new Error('API 返回了无效或重复的工具调用')
    const finalText = openai ? output.filter(item => item.type === 'message').flatMap(item => item.content || []).filter(part => ['output_text', 'refusal'].includes(part.type)).map(part => part.text || part.refusal || '').join('')
      : claude ? blocks.filter(block => block.type === 'text').map(block => block.text).join('') : text
    return { text: finalText, messages: output, tools: toolCalls, inputTokens, outputTokens, totalTokens, usageReported, stop: toolCalls.length ? 'tools' : 'end' }
  }
}
