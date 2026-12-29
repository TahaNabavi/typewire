import http from 'node:http'
import type { AddressInfo } from 'node:net'

export const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache',
  connection: 'keep-alive',
}

export function sseEvent(
  event: string,
  data: unknown,
  id?: string
): string {
  const payload = typeof data === 'string' ? data : JSON.stringify(data)
  return (
    (id !== undefined ? `id: ${id}\n` : '') +
    `event: ${event}\n` +
    payload
      .split('\n')
      .map((line) => `data: ${line}\n`)
      .join('') +
    '\n'
  )
}

export function startSseServer(
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse
  ) => void | Promise<void>
) {
  const server = http.createServer((req, res) => {
    void handler(req, res)
  })

  return new Promise<{
    baseUrl: string
    server: http.Server
    close: () => Promise<void>
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        server,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections?.()
            server.close(() => done())
          }),
      })
    })
  })
}

export function openSse(
  res: http.ServerResponse,
  status = 200
): void {
  res.writeHead(status, SSE_HEADERS)
  res.flushHeaders()
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
