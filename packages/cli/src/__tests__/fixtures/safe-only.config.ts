import { z } from 'zod'

// The same surface as oldContracts' getUser, plus one new response field.
// Diffing against an old snapshot yields a single safe finding.
export default {
  typefetch: {
    contracts: {
      user: {
        getUser: {
          method: 'GET',
          path: '/users/:id',
          request: z.object({ path: z.object({ id: z.string() }) }),
          response: z.object({
            id: z.string(),
            email: z.string(),
            role: z.enum(['admin', 'member']),
            extra: z.string(),
          }),
          errors: {
            404: z.object({ message: z.string() }),
          },
        },
      },
    },
  },
}
