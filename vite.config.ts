import { fileURLToPath, URL } from 'node:url'
import { defineConfig, type PluginOption } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { VitePWA } from 'vite-plugin-pwa'

// `--mode lan` (npm run dev:lan / preview:lan) serves HTTPS with a self-signed
// cert so phones on the same Wi-Fi get a secure context (WebCrypto, camera,
// clipboard all require one).
export default defineConfig(({ mode, command }) => {
  const plugins: PluginOption[] = [
    react(),
    tailwindcss(),
    VitePWA({
      // the new version waits; src/lib/util/appUpdate.ts switches to it when nothing is lost
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Connect: device bridge',
        short_name: 'Connect',
        description:
          'Ephemeral, end-to-end encrypted clipboard and file bridge between your own devices. No accounts, no cloud.',
        theme_color: '#f4f7fb',
        background_color: '#f4f7fb',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        scope: '/',
        // Android share sheet: "Share → Connect" (answered by public/share-sw.js, no server)
        share_target: {
          action: '/share-target',
          method: 'POST',
          enctype: 'multipart/form-data',
          params: {
            title: 'title',
            text: 'text',
            url: 'url',
            files: [{ name: 'files', accept: ['*/*', 'image/*', 'video/*', 'audio/*', 'text/*', 'application/*'] }],
          },
        },
        // Windows / ChromeOS: "Open with → Connect" on files in the file manager (installed app only);
        // the files arrive through window.launchQueue and land in the same "send these?" flow as a share
        file_handlers: [
          {
            action: '/',
            accept: {
              'image/*': ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.bmp', '.svg'],
              'video/*': ['.mp4', '.mov', '.webm', '.mkv'],
              'audio/*': ['.mp3', '.wav', '.m4a', '.ogg', '.flac'],
              'application/pdf': ['.pdf'],
              'application/zip': ['.zip', '.7z', '.rar'],
              'text/plain': ['.txt', '.md', '.csv', '.log', '.json'],
              'application/octet-stream': ['.apk', '.exe', '.msi', '.docx', '.xlsx', '.pptx'],
            },
          },
        ],
        launch_handler: { client_mode: 'focus-existing' },
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // App shell only. Session content never lives in Cache Storage.
        globPatterns: ['**/*.{js,css,html,svg,png,webp,woff2,webmanifest}'],
        navigateFallback: '/index.html',
        // streamed downloads of large received files are answered by stream-sw.js, never the shell
        navigateFallbackDenylist: [/^\/__connect-dl\//, /^\/share-target/],
        // both register fetch handlers before Workbox's: streams and the share sheet, nothing cached
        importScripts: ['stream-sw.js', 'share-sw.js', 'update-sw.js'],
        runtimeCaching: [],
        cleanupOutdatedCaches: true,
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
      },
      devOptions: { enabled: false },
    }),
  ]
  if (mode === 'lan') plugins.push(basicSsl())

  return {
    plugins,
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    define: { __BUILD__: command === 'build' ? Date.now() : 0 },
    worker: { format: 'es' },
    build: {
      target: 'es2022',
      sourcemap: false,
      chunkSizeWarningLimit: 600,
    },
    server: { host: mode === 'lan' ? true : undefined },
    preview: { host: mode === 'lan' ? true : undefined },
  }
})
