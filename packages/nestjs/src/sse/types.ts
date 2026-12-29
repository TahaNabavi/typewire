import type {
  AnyEndpointDefZ,
  AnySchema,
  InferSchemaOutput,
} from '@tahanabavi/typefetch'
import type { SseEndpointFields } from '@tahanabavi/typefetch-sse'
import type { ContractEndpointOptions } from '../types'

/**
 * A contract endpoint declared for the SSE transport.
 *
 * `SseEndpointFields` comes from `@tahanabavi/typefetch-sse`, the same package
 * that augments typefetch's `TransportRegistry` with `transport: "sse"` — so
 * this entry point's peer dependency is not an extra cost: without it the
 * contract could not have been written.
 */
export type SseContractEndpoint = AnyEndpointDefZ & SseEndpointFields

export type SseEndpointOptions = ContractEndpointOptions

/**
 * A frame a handler may push to an SSE contract.
 *
 * Discriminated on `event`: each declared event name carries the output of its
 * own schema in `data`. A comment-only frame is a heartbeat; it resets the
 * client's idle timer without dispatching an event.
 */
export type SseOutFrame<E extends Record<string, AnySchema>> =
  | {
      [K in keyof E & string]: {
        event: K
        data: InferSchemaOutput<E[K]>
        id?: string
        retry?: number
        comment?: string
      }
    }[keyof E & string]
  | {
      event?: undefined
      data?: undefined
      /** A comment line, e.g. `"heartbeat"`. */
      comment: string
      id?: string
      retry?: number
    }

/** Shorthand for the frame union an endpoint's `events` map describes. */
export type InferSseFrames<
  E extends { events: Record<string, AnySchema> },
> = SseOutFrame<E['events']>
