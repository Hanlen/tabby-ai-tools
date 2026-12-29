/** Mark both the whole paste and the first command after any blank lines.
 * Without bracketed paste the shell consumes empty lines separately. Later lines
 * can be literal data (e.g. a here-document), so leave them untouched. */
export function prefixShellCommand (command: string): string {
  const first = command.search(/\S/)
  if (first < 0) return command
  const start = 1 + Math.max(command.lastIndexOf('\n', first), command.lastIndexOf('\r', first))
  const text = command[start] === ' ' ? command : command.slice(0, start) + ' ' + command.slice(start)
  return text.startsWith(' ') ? text : ' ' + text
}

/** Inspect only the editable line at the live xterm cursor, never scrollback
 * or the last non-empty line on screen. Do not retain the pending text. */
export interface ShellLine {
  prompt: string
  dirty: boolean
  clear: string
}

export function shellLine (tab: any, editRow?: number): ShellLine | undefined {
  const xterm = tab.frontend?.xterm
  const buffer = xterm?.buffer?.active
  if (!buffer || tab.alternateScreenActive || buffer.type === 'alternate' ||
      !Number.isInteger(buffer.cursorX) || !Number.isInteger(buffer.cursorY) || !buffer.getLine) return
  const row = (buffer.baseY ?? 0) + buffer.cursorY
  let first = row
  while (first > 0 && buffer.getLine(first)?.isWrapped) first--
  // Zsh can redraw a wrap with explicit cursor moves. Only join full rows
  // back to the observed start of this edit, never a previous command.
  if (editRow !== undefined && editRow >= buffer.baseY && editRow < first) {
    let start = first
    while (start > editRow && buffer.getLine(start - 1)?.getCell?.(xterm.cols - 1)?.getChars()) start--
    // Typeahead can arrive before xterm draws a new prompt. Across a hard
    // line break, inspect only the current logical line for that prompt.
    if (start === editRow) first = start
  }
  let text = '', beforeCursor = ''
  for (let i = first; i <= row || i < buffer.length && buffer.getLine(i)?.isWrapped; i++) {
    const line = buffer.getLine(i)
    if (!line) return
    if (i === row) beforeCursor = text + line.translateToString(false, 0, buffer.cursorX)
    text += line.translateToString(i >= row && !buffer.getLine(i + 1)?.isWrapped)
  }
  // Accept common Unix, cmd.exe and PowerShell prompts. A colon, a bare
  // continuation '>' or text elsewhere in a TUI is not a shell prompt.
  const windows = /^(?:PS )?[a-z]:[\\/][^>]*>/i.exec(text)
  const unix = /^(?!\d+%)(?:\([^)]+\) )?(?:\[[^\]]+\]|[^\s@]+@[^\s#$%❯]+ [^#$%❯]*?|[^\s#$%❯]*)[#$%❯](?=\s|$)/u.exec(text)
  const prompt = windows?.[0] ?? unix?.[0]
  if (!prompt || !beforeCursor.startsWith(prompt)) return
  return { prompt, dirty: !!text.slice(prompt.length).trim(), clear: windows ? '\x1b' : '\x05\x15' }
}
