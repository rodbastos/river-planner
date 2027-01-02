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
        // Tiles do Esri/OSM: cache de runtime que também recebe o
        // pré-download do corredor feito pelo pacote offline (mesmo cacheName).
        runtimeCaching: [{
          urlPattern: /^https:\/\/(demotiles\.maplibre\.org|ibasemaps-api\.arcgis\.com|.*\.tile\.openstreetmap\.org|.*\.tile\.opentopomap\.org)\//,
          handler: 'CacheFirst',
          options: {
            cacheName: 'ygara-basemap',
            expiration: { maxEntries: 4000, maxAgeSeconds: 60 * 24 * 3600 },
          },
        }, {
          // Fotos do painel de imagens (Commons, iNat, Flickr, usuários) —
          // o pacote offline pré-grava neste cache; vistas online ficam de quebra.
          urlPattern: /^https:\/\/(upload\.wikimedia\.org|live\.staticflickr\.com|static\.inaturalist\.org|inaturalist-open-data\.s3\.amazonaws\.com|firebasestorage\.googleapis\.com)\//,
          handler: 'CacheFirst',
          options: {
            cacheName: 'ygara-photos',
            expiration: { maxEntries: 1500, maxAgeSeconds: 90 * 24 * 3600 },
          },
        }],
      },
    }),
  ],
});
