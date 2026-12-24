export interface ReaderFrame { x: number; y: number; width: number; height: number }
export interface ReaderSpace { width: number; height: number }

function clamp (value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)))
}

function margin (space: ReaderSpace): number {
  return Math.min(space.width < 600 ? 8 : 16, Math.floor(Math.min(space.width, space.height) / 8))
}

/** The containing block spans both the AI sidebar and Tabby's tab area. */
export function fitReader (space: ReaderSpace, rect: ReaderFrame, collapsed = false): ReaderFrame {
  const pad = margin(space)
  const width = clamp(rect.width, 320, space.width - 2 * pad)
  const height = collapsed ? Math.min(44, space.height - 2 * pad) : clamp(rect.height, 160, space.height - 2 * pad)
  return { width, height,
    x: clamp(rect.x, pad, space.width - width - pad),
    y: clamp(rect.y, pad, space.height - height - pad) }
}

export function initialReader (space: ReaderSpace, contentHeight: number, short = false): ReaderFrame {
  const width = short ? 520 : clamp(space.width * 0.46, 520, 820)
  const height = Math.min(contentHeight, clamp(space.height * 0.8, 480, 780))
  const inset = space.width >= 1050 ? space.width * 0.038 : margin(space)
  return fitReader(space, { x: space.width - width - inset, y: space.height * 0.074, width, height })
}

export function wideReader (space: ReaderSpace, normal: ReaderFrame): ReaderFrame {
  const width = Math.max(normal.width, space.width * 0.82)
  const height = Math.max(normal.height, space.height * 0.82)
  return fitReader(space, { x: (space.width - width) / 2, y: (space.height - height) / 2, width, height })
}

export function resizeReader (space: ReaderSpace, rect: ReaderFrame, dx: number, dy: number): ReaderFrame {
  const pad = margin(space)
  return fitReader(space, { ...rect,
    width: Math.min(rect.width + dx, space.width - rect.x - pad),
    height: Math.min(rect.height + dy, space.height - rect.y - pad) })
}
