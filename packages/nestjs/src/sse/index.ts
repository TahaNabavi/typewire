/**
 * `@tahanabavi/typewire-nestjs/sse`
 * =================================
 * Serve `transport: "sse"` contracts from NestJS: the route comes from the
 * contract, requests are validated like HTTP, and frames are validated against
 * the schema for each event before they reach the wire.
 *
 * A separate entry point for the same reason every transport is: the main entry
 * stays free of a peer dependency an HTTP-only app would never install.
 * `@tahanabavi/typefetch-sse` is what augments typefetch's `TransportRegistry`
 * with `transport: "sse"`, so any app with an SSE contract already has it.
 */

export { SseEndpoint } from './sse-endpoint.decorator'
export { SseTransformInterceptor } from './sse-transform.interceptor'
export { SseLastEventId } from './params.decorators'
export type {
  InferSseFrames,
  SseContractEndpoint,
  SseEndpointOptions,
  SseOutFrame,
} from './types'
