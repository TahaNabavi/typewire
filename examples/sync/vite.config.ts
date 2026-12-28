import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'client',
  plugins: [react()],
  server: {
    // One port above the query example's 5274, so both can run at once.
    port: 5275,
    // Pinned to IPv4 loopback for the same reason as the other examples: on
    // Windows `localhost` can bind ::1 only while the browser tries 127.0.0.1.
    host: '127.0.0.1',
    // The README names this port; Vite must fail rather than silently move.
    strictPort: true,
  },
})
