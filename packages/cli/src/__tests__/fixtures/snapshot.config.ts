import { newContracts, oldContracts } from './snapshot-contracts'

export default (env: { mode?: string }) => ({
  typefetch: {
    contracts: env.mode === 'new' ? newContracts : oldContracts,
  },
})
