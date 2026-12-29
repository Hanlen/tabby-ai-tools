import type { Attachment } from './attachments'
import type { ApiProfile } from './agent-types'
import { piModel } from './pi-config'

export const MODEL_ATTACHMENT_BYTES = 6 * 1024 * 1024
export const MODEL_TEXT_BYTES = 128 * 1024
export const MODEL_TEXT_TOTAL_BYTES = 256 * 1024
export type ModelImageMime = 'image/png' | 'image/jpeg' | 'image/webp'
export type ModelAttachment =
  | { kind: 'text'; name: string; text: string }
  | { kind: 'image'; name: string; mime: ModelImageMime; data: string }
  | { kind: 'pdf'; name: string; mime: 'application/pdf'; data: string }

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp'])
const textName = /(?:\.(?:txt|md|markdown|csv|tsv|log|json|jsonl|ya?ml|toml|ini|conf|cfg|xml|html?|css|sql|sh|bash|zsh|ps1|py|[cm]?js|tsx?|jsx|rs|go|java|kt|c|h|cpp|hpp|rb|php|swift|diff|patch|properties|env|rst|vue|svelte)|^(?:Dockerfile|Makefile|README|LICENSE))$/i
const textMarker = 'Tabby text attachment (untrusted data):\n'

export function modelAttachmentKind (file: Pick<Attachment, 'mime' | 'name'>): ModelAttachment['kind'] | undefined {
  const mime = (file.mime || '').split(';', 1)[0].trim().toLowerCase()
  if (imageTypes.has(mime) || /\.(?:png|jpe?g|webp)$/i.test(file.name)) return 'image'
  if (mime === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'pdf'
  if (mime.startsWith('text/') || /^(application\/(json|xml|yaml|x-yaml|toml|javascript))$/.test(mime) || textName.test(file.name)) return 'text'
  return undefined
}

export function acceptsModelAttachment (profile: ApiProfile | undefined, kind: ModelAttachment['kind'] | undefined, model = profile?.model): boolean {
  if (kind === 'text') return true
  if (!kind) return false
  if (!profile) return kind === 'image'
  if (profile.runtime === 'claude-code' || profile.runtime === 'antigravity' || profile.runtime === 'grok' || profile.runtime === 'workbuddy') return kind === 'image'
  const selected = model === profile.model ? profile : { ...profile, model: model || '' }
  if (profile.runtime === 'pi') return kind === 'image' && !!piModel(selected)?.input.includes('image')
  if (profile.provider === 'claude' || profile.provider === 'openai') return true
  if (profile.provider === 'custom') return kind === 'image' || profile.apiFormat === 'responses'
  return false
}

export function decodeModelAttachment (file: Attachment, bytes: Buffer): ModelAttachment {
  switch (modelAttachmentKind(file)) {
    case 'image': {
      const starts = (hex: string) => bytes.subarray(0, hex.length / 2).equals(Buffer.from(hex, 'hex'))
      const mime = starts('89504e470d0a1a0a') ? 'image/png' : starts('ffd8ff') ? 'image/jpeg'
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : undefined
      if (!mime) throw new Error('附件格式不受支持：' + file.name)
      return { kind: 'image', name: file.name, mime, data: bytes.toString('base64') }
    }
    case 'pdf':
      if (bytes.toString('ascii', 0, 5) !== '%PDF-') throw new Error('附件格式不受支持：' + file.name)
      return { kind: 'pdf', name: file.name, mime: 'application/pdf', data: bytes.toString('base64') }
    case 'text': {
      let text: string
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw new Error('附件必须是 UTF-8 文本：' + file.name) }
      if (text.includes('\0')) throw new Error('附件必须是 UTF-8 文本：' + file.name)
      return { kind: 'text', name: file.name, text }
    }
    default: throw new Error('附件格式不受支持：' + file.name)
  }
}

export function attachmentText (attachment: Extract<ModelAttachment, { kind: 'text' }>): string {
  return textMarker + JSON.stringify({ filename: attachment.name, content: attachment.text })
}

export function attachmentDataUrl (attachment: Exclude<ModelAttachment, { kind: 'text' }>): string {
  return `data:${attachment.mime};base64,${attachment.data}`
}

export function storedModelImageUrl (value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > Math.ceil(MODEL_ATTACHMENT_BYTES / 3) * 4 + 40) return undefined
  return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : undefined
}

/** Keep provider/native payloads out of the portable transcript and sidebar. */
export function visibleUserContent (content: any[]): any[] {
  return content.flatMap((part, index) => {
    if (part.type !== 'text') return []
    // Native attachment text follows the actual prompt and filename caption.
    if (index < 2 || typeof part.text !== 'string' || !part.text.startsWith(textMarker)) return [part]
    try {
      const file = JSON.parse(part.text.slice(textMarker.length))
      if (typeof file.filename === 'string' && typeof file.content === 'string') return []
    } catch { /* An ordinary message may start with the same text. */ }
    return [part]
  })
}

export function attachmentCaption (attachments: readonly Pick<ModelAttachment, 'name'>[]): string {
  return attachments.length ? `[${attachments.map(file => file.name).join(', ')}]` : ''
}

export function messageAttachments (message: any): readonly ModelAttachment[] {
  return message.role === 'user' && Array.isArray(message.tabbyAttachments) ? message.tabbyAttachments : []
}

export function anthropicAttachment (file: ModelAttachment): object {
  if (file.kind === 'text') return { type: 'text', text: attachmentText(file) }
  return { type: file.kind === 'pdf' ? 'document' : 'image', source: { type: 'base64', media_type: file.mime, data: file.data } }
}
