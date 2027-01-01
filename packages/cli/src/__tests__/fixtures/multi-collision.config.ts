import { oldContracts } from './snapshot-contracts'

export default {
  projects: {
    admin: {
      typefetch: { contracts: oldContracts },
      diff: { baseline: 'shared.lock.json' },
    },
    dashboard: {
      typefetch: { contracts: oldContracts },
      diff: { baseline: 'shared.lock.json' },
    },
  },
}
