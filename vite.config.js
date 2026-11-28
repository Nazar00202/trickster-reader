import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// Для GitHub Pages збірка йде з base = /trickster-reader/
const base = process.env.GITHUB_PAGES ? '/trickster-reader/' : '/'

export default defineConfig({
  base,
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Trickster Reader',
        short_name: 'Trickster',
        description: 'Читалка FB2, EPUB, MOBI/AZW3 і PDF з поличками, маркером і нотатками',
        lang: 'uk',
        theme_color: '#14161c',
        background_color: '#14161c',
        display: 'standalone',
        start_url: base,
        scope: base,
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' }
        ],
        // Android: "Поділитись" → Trickster (з Telegram, файлового менеджера, пошти)
        share_target: {
          action: `${base}share-target`,
          method: 'POST',
          enctype: 'multipart/form-data',
          params: {
            title: 'title',
            text: 'text',
            files: [{
              name: 'books',
              accept: [
                '.fb2', '.epub', '.pdf', '.mobi', '.azw', '.azw3', '.prc', '.zip',
                'application/pdf', 'application/epub+zip', 'application/x-mobipocket-ebook',
                'application/vnd.amazon.ebook', 'application/x-fictionbook+xml', 'application/zip',
                'application/octet-stream', 'text/xml', 'application/xml'
              ]
            }]
          }
        },
        // ПК: "Відкрити за допомогою → Trickster Reader" (коли застосунок встановлений)
        file_handlers: [{
          action: base,
          accept: {
            'application/x-fictionbook+xml': ['.fb2'],
            'application/epub+zip': ['.epub'],
            'application/pdf': ['.pdf'],
            'application/x-mobipocket-ebook': ['.mobi', '.azw', '.azw3', '.prc'],
            'application/zip': ['.zip']
          }
        }],
        launch_handler: { client_mode: 'focus-existing' }
      },
      workbox: {
        globPatterns: ['**/*.{js,mjs,css,html,svg,png,woff2}'],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        importScripts: ['share-target.js']
      }
    })
  ]
})
