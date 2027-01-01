import { newContracts, oldContracts } from './snapshot-contracts'

export default {
  projects: {
    admin: {
      typefetch: { contracts: oldContracts },
      diff: { baseline: 'admin.lock.json' },
    },
    dashboard: {
      typefetch: { contracts: newContracts },
      diff: { baseline: 'dashboard.lock.json', failOn: 'any' },
    },
    landing: {
      typefetch: { contracts: oldContracts },
    },
  },
}
