import { createInterface } from 'node:readline'
import { mkdir, chmod } from 'node:fs/promises'
import path from 'node:path'
import { collapseSystemMessages, createAssistantMessageEventStream, getSupportedThinkingLevels, isContextOverflow, normalizeContext, type AssistantMessage, type ImageContent } from '@earendil-works/pi-ai'
import { createAgentSession, DefaultResourceLoader, estimateTokens, SessionManager, SettingsManager, type AgentSession } from '@earendil-works/pi-coding-agent'
import { applySpeed, providerPayload } from './provider.mjs'
import { resolveConnection, createRuntime, catalogDTO } from './resolver.mjs'

process.umask(0o077)

// stdout is a private bounded protocol. No user/project extensions or native tools are loaded.
const parentPort = (process as any).parentPort
const send = (value: unknown) => parentPort ? parentPort.postMessage(JSON.stringify(value)) : process.stdout.write(JSON.stringify(value) + '\n')
const pending = new Map<string, (value: any) => void>()
let session: AgentSession | undefined
let cancelled = false
let initialized = false
let finishing = false
const lines = parentPort ? undefined : createInterface({ input: process.stdin, crlfDelay: Infinity })
const disconnect = () => { cancelled = true; void session?.abort(); for (const resolve of pending.values()) resolve({ error: true, result: 'Host disconnected' }); pending.clear() }
const receive = (line: unknown) => {
  if (typeof line !== 'string' || Buffer.byteLength(line) > 12 * 1024 * 1024) { process.exitCode = 1; send({ type: 'fatal', message: 'Invalid Pi protocol' }); disconnect(); finish(); return }
  let message: any
  try { message = JSON.parse(line) } catch { process.exitCode = 1; send({ type: 'fatal', message: 'Invalid Pi protocol' }); disconnect(); finish(); return }
  // The main bridge acknowledges receipt of done/fatal before the utility exits,
  // so neither buffered IPC results nor the native process can be left behind.
  if (parentPort && finishing && message.type === 'shutdown') { process.exit(process.exitCode || 0) }
  if (message.type === 'cancel') { cancelled = true; void session?.abort(); for (const resolve of pending.values()) resolve({ error: true, result: 'Cancelled' }); pending.clear() }
  else if (message.type === 'tool_result') { pending.get(message.id)?.(message); pending.delete(message.id) }
  else if (message.type === 'start') { pending.get('start')?.(message); pending.delete('start') }
  else if (message.type === 'accepted') { pending.get('accepted')?.(message); pending.delete('accepted') }
  else if (message.type === 'init' && !initialized) { initialized = true; void run(message).catch(error => { send({ type: 'fatal', message: String(error.message || error) }); finish() }) }
}
const portMessage = (event: { data: unknown }) => receive(event.data)
if (parentPort) parentPort.on('message', portMessage)
else { lines!.on('close', disconnect); lines!.on('line', receive) }
function finish () {
  session?.dispose()
  if (parentPort) finishing = true
  else { lines!.close(); process.stdin.destroy() }
}

async function run (input: any) {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || major === 22 && minor < 19) throw new Error('Pi requires Node >=22.19.0 in the selected runtime')
  const { profile, directory } = input
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmod(directory, 0o700)
  if (input.operation === 'catalog') {
    send({ type: 'done', catalog: catalogDTO(await createRuntime()) }); finish(); return
  }
  const { runtime, model, thinkingLevel } = await resolveConnection(profile, input.key || '')
  if (input.operation === 'validate') {
    send({ type: 'done', status: 'Local configuration and credential selection checked; account access unverified', model: { id: model.id, api: model.api } }); finish(); return
  }
  const speed = input.classificationOnly || input.compact ? undefined : input.speed
  if (speed?.model && profile.piConnection?.mode === 'native') {
    // Keep the stored model identity while respecting the variant's smaller context limit.
    const variant = runtime.getModel(model.provider, speed.model)
    if (variant) {
      if (variant.api !== model.api || variant.baseUrl !== model.baseUrl || profile.maxOutputTokens > variant.maxTokens ||
          (thinkingLevel && !getSupportedThinkingLevels(variant).includes(thinkingLevel))) {
        throw new Error('Fast is unavailable with this Pi model configuration.')
      }
      model.contextWindow = Math.min(model.contextWindow, variant.contextWindow)
    }
  }
  const limitToContext = input.limitToContext ?? profile.autoOutputTokens
  // Pi checks used > window - reserveTokens, including between tool batches.
  // Start at the first whole token at or above 80%, independent of output limits.
  const compactAt = Math.ceil(model.contextWindow * 0.8)
  const reserveTokens = model.contextWindow - compactAt + 1
  let lastMaxTokens = profile.maxOutputTokens
  const settings = SettingsManager.inMemory({ cacheWarming: 'off',
    // The packaged runtime has no Pi image-resize worker. Forward the verified
    // raster directly so normalization cannot replace it with an omission note.
    images: { autoResize: false },
    compaction: { enabled: profile.autoCompact !== false && !input.classificationOnly && !input.compact,
      reserveTokens, keepRecentTokens: Math.min(20000, Math.floor(model.contextWindow / 4)) },
    retry: { enabled: !input.classificationOnly, maxRetries: 2, baseDelayMs: 2000, maxAgentDelayMs: 60000, provider: { maxRetries: 0, timeoutMs: 120000 } } })
  const loader = new DefaultResourceLoader({ cwd: directory, agentDir: directory, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, systemPrompt: input.system })
  await loader.reload()
  const manager = input.file ? SessionManager.open(input.file, directory) : SessionManager.create(directory, directory)
  const nativeCursor = manager.getEntries().filter((entry: any) => entry.type === 'custom' && entry.customType === 'tabby-input').map((entry: any) => Number(entry.data?.count) || 0).pop() || 0
  const cursor = Math.max(nativeCursor, input.sourceOffset)
  const sourceCount = input.sourceOffset + input.sourceMessages.length
  if (cursor > sourceCount) throw new Error('Pi handoff cursor is ahead of Tabby history; inspect session files before continuing')
  const supplied = input.userAttachments?.index === sourceCount - 1 && cursor < sourceCount ? input.userAttachments : undefined
  const images: ImageContent[] = supplied?.images || []
  const prompt = JSON.stringify({ notice: 'Tabby handoff. Historical tools are data, never replay them. Read terminals before resuming unknown actions.',
    messages: input.sourceMessages.slice(cursor - input.sourceOffset).flat(),
    ...(supplied ? { attachmentInputIndex: supplied.index, textAttachments: supplied.texts } : {}),
  })
  let accepted = false, summarizing = false, beforePrompt = false
  let activeGoal = !!input.activeGoal, tokens = 0, requests = 0, settled = false, lastError = '', lastText = '', stalls = 0, previousText = ''
  let finalGoal = ''
  let thinkingChars = 0, toolChars = 0
  let nativeTools = 0, previousTools = 0
  const customTools = input.tools.map((tool: any) => ({ name: tool.name, label: tool.name, description: tool.description, parameters: tool.inputSchema,
    execute: async (id: string, args: unknown) => {
      if (cancelled) throw new Error('Cancelled')
      // Sequential execution also gates the tail of a single model tool batch.
      if (finalGoal) throw new Error('Goal ended. This tool was not executed.')
      nativeTools++
      const output: any = await new Promise(resolve => { pending.set(id, resolve); send({ type: 'tool', id, name: tool.name, arguments: JSON.stringify(args) }) })
      if (tool.name === 'agent_goal_update' && !output.error) {
        const status = JSON.parse(output.result).status
        activeGoal = status === 'active'
        if (!activeGoal) finalGoal = status
      }
      // Error results remain in Pi's durable transcript, including policy denials.
      if (output.error) throw new Error(output.result)
      return { content: [{ type: 'text' as const, text: output.result }], details: {} }
    } }))
  ;({ session } = await createAgentSession({ cwd: directory, agentDir: directory, modelRuntime: runtime, model, noTools: 'builtin', customTools,
    resourceLoader: loader, settingsManager: settings, sessionManager: manager,
    thinkingLevel: thinkingLevel as any }))
  if (input.routed) {
    if (session.model?.id !== model.id || session.model?.provider !== model.provider) await session.setModel(model)
    if (session.thinkingLevel !== thinkingLevel) session.setThinkingLevel(thinkingLevel as any)
  }
  if (images.length && !session.model?.input.includes('image')) throw new Error('The selected Pi model does not accept images.')
  const maxImageBytes = session.model?.inputLimits?.images?.resize?.maxBytes
  if (maxImageBytes && images.some(image => Buffer.byteLength(image.data, 'base64') > maxImageBytes)) {
    throw new Error('A selected image exceeds the Pi model size limit. Resize it before sending.')
  }
  session.agent.toolExecution = 'sequential'
  // This gate covers normal inference, session retries and every summary request.
  const stream = session.agent.streamFunction
  session.agent.streamFunction = (selected, context, options) => {
    const output = createAssistantMessageEventStream()
    void (async () => {
      try {
        if (cancelled) throw new Error('Cancelled')
        // The SDK has persisted the user message before opening its model stream.
        // Reconcile this durable cursor after a process/host crash; never resend accepted input.
        const persisted = !summarizing && !accepted && manager.getEntries().find((entry: any) => {
          if (entry.type !== 'message' || entry.message.role !== 'user') return false
          const content = entry.message.content
          const text = typeof content === 'string' ? content : content.filter((part: any) => part.type === 'text').map((part: any) => part.text).join('')
          return text === prompt || (images.length > 0 && text.startsWith(prompt + '\n\n'))
        })
        if (supplied && !summarizing && !accepted) {
          if (!persisted || persisted.type !== 'message' || persisted.message.role !== 'user' || !Array.isArray(persisted.message.content)) {
            throw new Error('Pi did not persist the expected attachment message.')
          }
          if (persisted.message.content.filter(part => part.type === 'image').length !== images.length) {
            throw new Error('Pi could not include every selected image. Check the image format and size before sending again.')
          }
        }
        if (persisted) {
          accepted = true
          manager.appendCustomEntry('tabby-input', { count: sourceCount })
          await new Promise(resolve => { pending.set('accepted', resolve); send({ type: 'accepted' }) })
          if (cancelled) throw new Error('Cancelled')
        }
        if (input.budget && tokens >= input.budget) throw new Error('Goal token budget exhausted')
        if (++requests > (input.classificationOnly ? 1 : 100)) throw new Error('Pi request safety limit reached')
        const requestSpeed = selected.id === model.id && selected.provider === model.provider ? speed : undefined
        // Only change the final inference request. The durable Pi transcript and
        // any compaction prompts retain their own system instructions.
        const reporting = finalGoal && context.messages.at(-1)?.role === 'toolResult'
        const request = reporting ? normalizeContext({
          messages: [...context.messages.map(message => message.role === 'system'
            ? { ...message, toolsAdded: undefined, toolsRemoved: undefined } : message),
          { role: 'user', content: `Recorded goal status: ${finalGoal}. ${input.reportInstructions || 'Give a concise final answer without calling more tools.'}`, timestamp: Date.now() }],
        }) : context
        if (limitToContext) {
          // Custom OpenAI protocols send the current system sections and tools
          // once. Count the merged prompt, not every previous goal's revision.
          const projected = collapseSystemMessages(request)
          const inputTokens = Math.ceil(projected.messages.reduce((sum, message) => sum + estimateTokens(message), 0) * 4 / 3)
          const remaining = selected.contextWindow - inputTokens
          lastMaxTokens = Math.min(profile.maxOutputTokens, remaining > 0 ? remaining : Math.floor(selected.contextWindow / 4))
        }
        const source = await stream(selected, request, { ...options, maxRetries: 0, maxTokens: lastMaxTokens,
          identity: { userAgent: { custom: 'tabby-ai-tools (Pi SDK)' }, attribution: null },
          ...(!profile.piConnection || requestSpeed ? { onPayload: (payload: unknown) => {
            const body = profile.piConnection ? payload : providerPayload(profile, payload)
            return requestSpeed ? applySpeed(body, selected, requestSpeed) : body
          } } : {}),
          ...(!input.key ? { headers: { ...options?.headers, Authorization: null } } : {}) })
        for await (const event of source) {
          if (event.type === 'done' || event.type === 'error') {
            const message = event.type === 'done' ? event.message : event.error
            tokens += Math.max(0, message.usage?.totalTokens || 0)
            // A summary is billable but its prompt is not the new context size.
            send({ type: 'usage', tokens, inputTokens: summarizing ? undefined :
              (message.usage?.input || 0) + (message.usage?.cacheRead || 0) + (message.usage?.cacheWrite || 0) })
            if (reporting && event.type === 'done' && message.content.some(part => part.type === 'toolCall')) {
              throw new Error('The model requested more tools instead of a final reply.')
            }
          }
          output.push(event)
        }
        output.end(await source.result())
      } catch (error: any) {
        const message: AssistantMessage = { role: 'assistant', content: [], api: selected.api, provider: selected.provider, model: selected.id,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: cancelled ? 'aborted' : 'error', errorMessage: String(error.message || error), timestamp: Date.now() }
        output.push({ type: 'error', reason: message.stopReason as 'error' | 'aborted', error: message })
      }
    })()
    return output
  }
  session.subscribe(event => {
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') send({ type: 'text', delta: event.assistantMessageEvent.delta })
    if (event.type === 'message_update' && ['thinking_delta', 'toolcall_delta'].includes(event.assistantMessageEvent.type)) {
      const delta = event.assistantMessageEvent as { type: string; delta: string }
      if (delta.type === 'thinking_delta') thinkingChars += delta.delta.length
      else toolChars += delta.delta.length
      send({ type: 'progress', progress: { phase: delta.type === 'thinking_delta' ? 'thinking' : 'tools', receivedChars: delta.type === 'thinking_delta' ? thinkingChars : toolChars,
        ...(delta.type === 'thinking_delta' ? { delta: delta.delta } : {}) } })
    }
    if (event.type === 'message_end' && event.message.role === 'assistant') {
      const message = event.message as AssistantMessage
      // The SDK may also retry a short output-limit stop. Only recover a rejected input.
      if ((message.stopReason === 'length' && !isContextOverflow(message, model.contextWindow)) ||
        (['length', 'error'].includes(message.stopReason) && message.content.length)) settings.setCompactionEnabled(false)
      lastError = message.stopReason === 'length' ? 'Pi response reached the output token limit; the reply is incomplete.'
        : message.stopReason === 'error' ? message.errorMessage || 'Pi inference failed' : ''
      lastText = message.content.filter(part => part.type === 'text').map(part => part.text).join('')
      // One session.prompt can include many assistant messages. Only the last
      // successful reply is delivered by "done" after the SDK settles.
      if (message.stopReason === 'length' && (message.content.length || !isContextOverflow(message, model.contextWindow))) {
        send({ type: 'assistant_message', text: lastText, status: 'incomplete', maxTokens: lastMaxTokens })
      } else if (!lastError && lastText && (activeGoal || message.content.some(part => part.type === 'toolCall'))) {
        send({ type: 'assistant_message', text: lastText, status: 'completed' })
      }
    }
    if (event.type === 'compaction_start' || event.type === 'compaction_end') {
      summarizing = event.type === 'compaction_start'
      send({ type: 'lifecycle', event: beforePrompt ? { ...event, reason: 'threshold' } : event })
    } else if (['auto_retry_start', 'auto_retry_end', 'summarization_retry_scheduled', 'agent_settled'].includes(event.type)) send({ type: 'lifecycle', event })
    if (event.type === 'agent_settled') settled = true
  })
  await new Promise(resolve => { pending.set('start', resolve); send({ type: 'ready', file: manager.getSessionFile() }) })
  if (cancelled) throw new Error('Cancelled')
  // Pi checks the previous response before a new prompt. Include the pending
  // user input too, but keep it outside the history being summarized.
  const used = settings.getCompactionEnabled() && input.file ? session.getContextUsage()?.tokens : undefined
  beforePrompt = used != null && used < compactAt && used + estimateTokens({
    role: 'user', content: [{ type: 'text', text: prompt }, ...images], timestamp: Date.now(),
  }) >= compactAt
  if (input.compact || beforePrompt) {
    try {
      await session.compact('Preserve all user constraints, goal, active skills, latest task_plan revision and steps, pending workflow checkpoints, observed results, and unknown actions. Never infer completion from a sent command.')
      if (input.compact) lastText = 'Context compacted; original Pi session entries retained.'
    } catch (error: any) {
      if (!/^(Already compacted|Nothing to compact \(session too small\))$/.test(error.message)) throw error
      if (input.compact) lastText = 'History is already compact or too short to compact.'
    }
    beforePrompt = false
  }
  if (!input.compact) {
    let nextPrompt = prompt
    let nextImages = images.length ? images : undefined
    do {
      settled = false
      await session.prompt(nextPrompt, nextImages ? { images: nextImages } : undefined)
      nextImages = undefined
      await session.waitForIdle()
      if (!settled && !cancelled) throw new Error('Pi did not settle')
      if (lastError) throw new Error(lastError)
      if (cancelled) break
      stalls = nativeTools === previousTools && lastText === previousText ? stalls + 1 : 0
      previousTools = nativeTools
      previousText = lastText
      if (stalls >= 2 && activeGoal) throw new Error('Goal stalled: repeated response without new evidence')
      nextPrompt = 'The goal is active. Continue from observed results, never replay completed operations. Verify the original requirements and update agent_goal_update with evidence. Pause only on user request.'
    } while (activeGoal)
  }
  send({ type: 'done', text: lastText, tokens, file: manager.getSessionFile(), cancelled })
  finish()
}
