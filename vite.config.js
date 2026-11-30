import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

const localPath = (path) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  root: localPath('./admin/'),
  base: '/admin/',
  publicDir: false,
  plugins: [vue()],
  build: {
    manifest: true,
    outDir: localPath('./dist/admin/'),
    emptyOutDir: true,
  },
})
