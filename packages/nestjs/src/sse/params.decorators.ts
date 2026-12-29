import { createParamDecorator, ExecutionContext } from '@nestjs/common'

/**
 * The `Last-Event-ID` header of a resuming SSE request, or `undefined` on a
 * fresh connection.
 *
 * Pass it to the logic that decides where a resumed stream should pick up.
 * The client sends the header automatically when a dropped stream reconnects;
 * honoring it is what makes resume work rather than replay from zero.
 */
export const SseLastEventId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const request = ctx.switchToHttp().getRequest()
    const raw = request?.headers?.['last-event-id']
    return Array.isArray(raw) ? raw[0] : (raw as string | undefined)
  }
)
