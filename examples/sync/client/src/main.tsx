import { TypeDevtools } from '@tahanabavi/type-devtools'
import { TypeFetchProvider } from '@tahanabavi/typefetch-react'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createStack } from '../../shared/stack.js'
import { App } from './App.js'
import './styles.css'

// The same `createStack()` the headless run uses. With no adapters passed,
// `createTabSync` picks BroadcastChannel + Web Locks in the browser, so two
// copies of this page are genuinely two tabs on one channel.
const stack = createStack({ baseUrl: window.location.origin })

const container = document.getElementById('root')
if (!container) throw new Error('missing #root')

createRoot(container).render(
  <StrictMode>
    <TypeFetchProvider client={stack.client}>
      <App stack={stack} />
      <TypeDevtools bridge={stack.bridge} queries={stack.queries} />
    </TypeFetchProvider>
  </StrictMode>
)
