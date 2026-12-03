import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  base: '/yyx-christmas-tree/',
  plugins: [react()],
  server: {
    allowedHosts: ['.trycloudflare.com'],
  },
})
