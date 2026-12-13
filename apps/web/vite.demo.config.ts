import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import base from './vite.config'

export default defineConfig({
  ...base,
  define: { 'import.meta.env.VITE_PUBLIC_DEMO': JSON.stringify('true') },
  build: {
    outDir: '../demo/dist',
    emptyOutDir: true,
    rolldownOptions: {
      ...base.build?.rolldownOptions,
      input: fileURLToPath(new URL('./demo.html', import.meta.url)),
    },
  },
})
