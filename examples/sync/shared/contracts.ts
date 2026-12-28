import { z } from 'zod'

/**
 * The contracts say nothing about tabs, locks or caching — the first design
 * law. Sync attaches at the setup site through query-core's gate seam; these
 * endpoints are ordinary TypeWire contracts.
 */
export const httpContracts = {
  invoice: {
    getInvoice: {
      method: 'GET',
      path: '/invoices/:id',
      request: z.object({ path: z.object({ id: z.string() }) }),
      response: z.object({
        id: z.string(),
        customer: z.string(),
        total: z.number(),
        version: z.number(),
        updatedBy: z.string(),
      }),
    },
    updateInvoice: {
      method: 'POST',
      path: '/invoices/:id',
      request: z.object({
        path: z.object({ id: z.string() }),
        body: z.object({ total: z.number() }),
      }),
      response: z.object({ ok: z.boolean(), version: z.number() }),
    },
  },

  cart: {
    checkout: {
      method: 'POST',
      path: '/cart/checkout',
      request: z.object({ body: z.object({ total: z.number() }) }),
      response: z.object({ orderId: z.string(), total: z.number() }),
    },
  },

  report: {
    generate: {
      method: 'GET',
      path: '/reports/:id',
      request: z.object({ path: z.object({ id: z.string() }) }),
      response: z.object({
        id: z.string(),
        rows: z.number(),
        generatedAt: z.string(),
      }),
    },
  },
} as const
