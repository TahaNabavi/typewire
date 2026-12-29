import {
  CallHandler,
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
  NestInterceptor,
  Optional,
  type MessageEvent,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { AnyEndpointDefZ, AnySchema } from '@tahanabavi/typefetch'
import { from, of, type Observable } from 'rxjs'
import { map, mergeMap } from 'rxjs/operators'
import {
  TYPEFETCH_ENDPOINT_METADATA,
  TYPEFETCH_MODULE_OPTIONS,
} from '../constants'
import {
  ContractResponseViolationException,
  formatZodIssues,
} from '../exceptions'
import { describeContractRoute } from '../transport'
import type { TypeFetchModuleOptions } from '../types'
import { safeValidate } from '../validation/validate'
import type { SseContractEndpoint } from './types'

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as AsyncIterable<unknown>)[Symbol.asyncIterator] ===
      'function'
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key)
}

/**
 * Turns a handler's frames into Nest's SSE wire messages, validating each
 * frame against the event schema it declares.
 *
 * Handlers may return an `Observable`, an `AsyncIterable` (including an async
 * generator) or a promise of either. Every emitted event is validated against
 * `endpoint.events[event]` — stripping undeclared fields, like HTTP response
 * validation — and an unknown event name or malformed frame is a contract
 * violation rather than silently written to the stream.
 */
@Injectable()
export class SseTransformInterceptor implements NestInterceptor {
  private readonly logger = new Logger('TypeWireSse')

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Optional()
    @Inject(TYPEFETCH_MODULE_OPTIONS)
    private readonly moduleOptions?: TypeFetchModuleOptions
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const endpoint = this.reflector.get<AnyEndpointDefZ | undefined>(
      TYPEFETCH_ENDPOINT_METADATA,
      context.getHandler()
    )
    if (!endpoint) return next.handle()

    const sse = endpoint as SseContractEndpoint

    return next.handle().pipe(
      mergeMap((value) => {
        if (isAsyncIterable(value)) return from(value)
        if (Array.isArray(value)) return from(value)
        return of(value)
      }),
      map((frame) => this.toMessageEvent(sse, frame))
    )
  }

  private toMessageEvent(
    endpoint: SseContractEndpoint,
    raw: unknown
  ): MessageEvent {
    if (!isRecord(raw)) {
      throw this.violation(endpoint, {
        frame: ['An SSE frame must be an object'],
      })
    }

    const eventName = raw.event
    if (eventName === undefined) {
      return this.controlMessage(endpoint, raw)
    }

    if (typeof eventName !== 'string') {
      throw this.violation(endpoint, {
        event: ['An SSE event name must be a string'],
      })
    }

    const events = endpoint.events as Record<string, AnySchema>
    if (!hasOwn(events, eventName)) {
      throw this.violation(endpoint, {
        event: [`Unknown SSE event "${eventName}"`],
      })
    }

    const schema = events[eventName]!
    const parsed = safeValidate(schema, raw.data)
    if (!parsed.success) {
      throw this.violation(
        endpoint,
        formatZodIssues(parsed.error, `event.${eventName}`)
      )
    }

    // Always JSON-encode the validated value. The client's SSE parser parses
    // `data:` as JSON (falling back to text), so encoding strings with quotes
    // too keeps a string that looks like `"42"` a string on the other end.
    const message: MessageEvent = { type: eventName }
    if (parsed.data !== undefined) {
      message.data = JSON.stringify(parsed.data)
    }
    this.copyMetadata(endpoint, raw, message)
    return message
  }

  private controlMessage(
    endpoint: SseContractEndpoint,
    raw: Record<string, unknown>
  ): MessageEvent {
    if (typeof raw.comment !== 'string') {
      throw this.violation(endpoint, {
        comment: [
          'An SSE control frame needs a "comment" (use an event frame for data)',
        ],
      })
    }

    const message: MessageEvent = { comment: raw.comment }
    this.copyMetadata(endpoint, raw, message)
    return message
  }

  private copyMetadata(
    endpoint: SseContractEndpoint,
    raw: Record<string, unknown>,
    message: MessageEvent
  ): void {
    const errors: Record<string, string[]> = {}

    if (raw.id !== undefined) {
      if (typeof raw.id !== 'string') {
        errors.id = ['An SSE frame id must be a string']
      } else {
        message.id = raw.id
      }
    }

    if (raw.retry !== undefined) {
      if (
        typeof raw.retry !== 'number' ||
        !Number.isFinite(raw.retry) ||
        raw.retry < 0
      ) {
        errors.retry = ['An SSE retry interval must be a non-negative number']
      } else {
        message.retry = raw.retry
      }
    }

    if (raw.comment !== undefined) {
      if (typeof raw.comment !== 'string') {
        errors.comment = ['An SSE comment must be a string']
      } else if (message.comment === undefined) {
        message.comment = raw.comment
      }
    }

    if (Object.keys(errors).length > 0) {
      throw this.violation(endpoint, errors)
    }
  }

  private violation(
    endpoint: SseContractEndpoint,
    errors: Record<string, string[]>
  ): ContractResponseViolationException {
    this.logger.error(
      `SSE contract violation on ${describeContractRoute(endpoint)}: ${JSON.stringify(errors)}`
    )
    return new ContractResponseViolationException(
      errors,
      this.moduleOptions?.exposeResponseErrors ?? false
    )
  }
}
