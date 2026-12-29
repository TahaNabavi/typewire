import { SseFrameParser, type RawSseFrame } from '../frames'

function parseChunks(chunks: string[]) {
  const frames: RawSseFrame[] = []
  const comments: string[] = []
  const retries: number[] = []
  const ids: string[] = []
  const parser = new SseFrameParser({
    onFrame: (frame) => frames.push(frame),
    onComment: (comment) => comments.push(comment),
    onRetry: (ms) => retries.push(ms),
    onId: (id) => ids.push(id),
  })
  for (const chunk of chunks) parser.feed(chunk)
  parser.end()
  return { frames, comments, retries, ids }
}

describe('SSE line parser', () => {
  it('parses frames split across chunk boundaries as one event', () => {
    const { frames } = parseChunks([
      'event: tok',
      'en\ndata: {"te',
      'xt":"hi"}\n',
      '\n',
    ])

    expect(frames).toEqual([
      { event: 'token', data: '{"text":"hi"}' },
    ])
  })

  it('handles CRLF and lone CR line endings, including a CRLF split across chunks', () => {
    const { frames } = parseChunks([
      'event: token\r',
      '\ndata: {"a":1}\r\n\r',
      '\nevent: token\rdata: {"b":2}\r\r',
    ])

    expect(frames).toEqual([
      { event: 'token', data: '{"a":1}' },
      { event: 'token', data: '{"b":2}' },
    ])
  })

  it('an event with no name arrives as "message"', () => {
    const { frames } = parseChunks(['data: hello\n\n'])

    expect(frames).toEqual([{ event: 'message', data: 'hello' }])
  })

  it('data over multiple lines is joined with newlines', () => {
    const { frames } = parseChunks([
      'event: notes\ndata: first\ndata: second\ndata: third\n\n',
    ])

    expect(frames).toEqual([
      { event: 'notes', data: 'first\nsecond\nthird' },
    ])
  })

  it('strips one leading space after the colon', () => {
    const { frames } = parseChunks([
      'data:  two spaces\n',
      'data:none\n\n',
    ])

    expect(frames[0]?.data).toBe(' two spaces\nnone')
  })

  it('reports comment lines, retry and id fields', () => {
    const { frames, comments, retries, ids } = parseChunks([
      ': heartbeat\n',
      'retry: 1500\n',
      'id: 42\n',
      'event: token\n',
      'data: {"text":"ok"}\n\n',
    ])

    expect(comments).toEqual([' heartbeat'])
    expect(retries).toEqual([1500])
    expect(ids).toEqual(['42'])
    expect(frames).toEqual([
      { event: 'token', data: '{"text":"ok"}', id: '42' },
    ])
  })

  it('ignores unknown fields, invalid retry values and ids containing NUL', () => {
    const { frames, retries, ids } = parseChunks([
      'event: token\n',
      'data: x\n',
      'unknown: ignored\n',
      'retry: soon\n',
      'retry: -1\n',
      'id: bad\u0000id\n\n',
    ])

    expect(retries).toEqual([])
    expect(ids).toEqual([])
    expect(frames).toEqual([{ event: 'token', data: 'x' }])
  })

  it('does not dispatch an event with no data and strips a leading BOM', () => {
    const { frames } = parseChunks([
      '\ufeffevent: token\ndata: x\n\n',
      'event: token\n\n',
    ])

    expect(frames).toEqual([{ event: 'token', data: 'x' }])
  })
})
