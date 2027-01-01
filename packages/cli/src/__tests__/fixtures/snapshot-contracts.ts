import { z } from 'zod'
import type { Contracts } from '@tahanabavi/typefetch'

const getUserOld = {
  method: 'GET',
  path: '/users/:id',
  request: z.object({ path: z.object({ id: z.string() }) }),
  response: z.object({
    id: z.string(),
    email: z.string(),
    role: z.enum(['admin', 'member']),
  }),
  errors: {
    404: z.object({ message: z.string() }),
  },
} as const

const getUserNew = {
  method: 'GET',
  path: '/users/:id',
  request: z.object({ path: z.object({ id: z.string() }) }),
  response: z.object({
    id: z.string(),
    displayName: z.string(),
    role: z.enum(['admin', 'member', 'guest']),
  }),
  errors: {
    404: z.object({ message: z.string() }),
    429: z.object({ retryAfter: z.number() }),
  },
} as const

const deleteUser = {
  method: 'DELETE',
  path: '/users/:id',
  auth: true,
  request: z.object({ path: z.object({ id: z.string() }) }),
  response: z.object({ ok: z.boolean() }),
} as const

const listUsers = {
  method: 'GET',
  path: '/users',
  request: z.object({ query: z.object({ page: z.number() }) }),
  response: z.object({ items: z.array(z.object({ id: z.string() })) }),
} as const

export const oldContracts = {
  user: {
    getUser: getUserOld,
    deleteUser,
  },
} as unknown as Contracts

export const newContracts = {
  user: {
    getUser: getUserNew,
    listUsers,
  },
} as unknown as Contracts

export const contractsByMode: Record<string, Contracts> = {
  old: oldContracts,
  new: newContracts,
}
