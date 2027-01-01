import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      // Manifesto fica em public/manifest.webmanifest (link no index.html).
      manifest: false,
      workbox: {
        // Navegações diretas (/app, /e/:id) recebem o app mesmo offline.
        navigateFallback: '/index.html',
        // As bases nacionais (BHO6/OSM) são grandes demais para pré-cache —
        // o pacote offline baixa só o corredor da expedição.
        globIgnores: ['**/bho6/**', '**/osm/**'],
        // Inclui os .pbf de glifos locais (rótulos offline) e o manifesto.
        globPatterns: ['**/*.{js,css,html,svg,png,ico,txt,woff,woff2,pbf,webmanifest,json}'],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        // Tiles do Esri/OSM ficam em cache de runtime leve (só o que foi visto).
        runtimeCaching: [{
          urlPattern: /^https:\/\/(demotiles\.maplibre\.org|ibasemaps-api\.arcgis\.com|.*\.tile\.openstreetmap\.org|.*\.tile\.opentopomap\.org)\//,
          handler: 'CacheFirst',
          options: {
            cacheName: 'ygara-basemap',
            expiration: { maxEntries: 400, maxAgeSeconds: 7 * 24 * 3600 },
          },
        }],
      },
    }),
  ],
});
