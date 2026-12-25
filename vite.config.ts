import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'
import renderer from 'vite-plugin-electron-renderer'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    electron([
      {
        entry: 'electron/main.ts',
        vite: {
          build: {
            rollupOptions: {
              external: [
                'dotenv',
                'bufferutil',
                'utf-8-validate',
                'ws',
                '@nut-tree-fork/nut-js',
                'pdfkit',
                'node-pty',
                'googleapis',
                'google-auth-library',
                'wwebjs-electron',
              ],
            },
          },
        },
      },
    ]),
    renderer(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  optimizeDeps: {
    exclude: [
      'onnxruntime-web',
      'openwakeword-wasm-browser',
      '@huggingface/transformers',   // ✅ Naya package
    ],
  },
  assetsInclude: ['**/*.onnx', '**/*.wasm'],
})