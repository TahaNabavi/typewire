/**
 * SSE line parser
 * ===============
 * A spec-shaped `text/event-stream` parser: `data:`, `event:`, `id:`, `retry:`
 * and comment lines, tolerant of chunk boundaries and all three line endings
 * (LF, CRLF and lone CR).
 *
 * It knows nothing about schemas, retries or fetch; it turns bytes into
 * `{ event, data, id }` dispatches and reports the side-band signals (comments,
 * retry interval, id updates) so the stream can implement idle timing and
 * resume without re-implementing framing.
 */

export type RawSseFrame = {
  /** Event name; `"message"` when the server sent no `event:` line. */
  event: string
  /** The joined `data:` field, with the single trailing newline removed. */
  data: string
  /** Current last event id, when the server has sent one. */
  id?: string
}

export type SseParserHandlers = {
  onFrame: (frame: RawSseFrame) => void
  onComment?: (comment: string) => void
  onRetry?: (ms: number) => void
  onId?: (id: string) => void
}

/**
 * A streaming parser. Feed decoded text chunks with `feed()`; it buffers a
 * partial line until the next chunk completes it.
 */
export class SseFrameParser {
  private buffer = ''
  private data = ''
  private event: string | undefined
  private lastEventId: string | undefined
  private started = false

  constructor(private readonly handlers: SseParserHandlers) {}

  get id(): string | undefined {
    return this.lastEventId
  }

  feed(chunk: string): void {
    if (!chunk) return

    // Strip a leading BOM once, as the spec requires.
    if (!this.started) {
      this.started = true
      if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1)
    }

    this.buffer += chunk
    const text = this.buffer
    let lineStart = 0
    let i = 0

    while (i < text.length) {
      const ch = text[i]

      if (ch === '\n') {
        this.processLine(text.slice(lineStart, i))
        i += 1
        lineStart = i
        continue
      }

      if (ch === '\r') {
        // A CR at the very end of this chunk could be the first half of a
        // CRLF split across chunks; wait for the next chunk before deciding.
        if (i + 1 >= text.length) break
        this.processLine(text.slice(lineStart, i))
        i += text[i + 1] === '\n' ? 2 : 1
        lineStart = i
        continue
      }

      i += 1
    }

    this.buffer = text.slice(lineStart)
  }

  /** Flush a final line at EOF without dispatching an unterminated event. */
  end(): void {
    if (!this.buffer) return
    let remaining = this.buffer
    this.buffer = ''
    // A trailing lone CR is a line terminator; a CR held back at a chunk
    // boundary was never allowed to decide whether a following LF existed.
    if (remaining.endsWith('\r')) remaining = remaining.slice(0, -1)
    this.processLine(remaining)
  }

  private processLine(line: string): void {
    if (line === '') {
      this.dispatch()
      return
    }

    if (line.startsWith(':')) {
      this.handlers.onComment?.(line.slice(1))
      return
    }

    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)

    switch (field) {
      case 'data':
        this.data += `${value}\n`
        return
      case 'event':
        this.event = value
        return
      case 'id':
        // Per spec, an id containing NUL is ignored.
        if (value.includes('\u0000')) return
        this.lastEventId = value
        this.handlers.onId?.(value)
        return
      case 'retry':
        if (/^\d+$/.test(value)) {
          const ms = Number(value)
          if (Number.isFinite(ms)) this.handlers.onRetry?.(ms)
        }
        return
      default:
        // Unknown fields are ignored, as the spec requires.
        return
    }
  }

  private dispatch(): void {
    if (this.data === '') {
      this.event = undefined
      return
    }

    const data = this.data.endsWith('\n')
      ? this.data.slice(0, -1)
      : this.data
    const event = this.event || 'message'

    this.data = ''
    this.event = undefined

    this.handlers.onFrame({
      event,
      data,
      ...(this.lastEventId !== undefined ? { id: this.lastEventId } : {}),
    })
  }
}
