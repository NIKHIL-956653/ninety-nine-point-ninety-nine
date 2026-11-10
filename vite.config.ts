import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vite';

// This file runs under Node, not the browser lib set the rest of the project targets.
declare const process: { env: Record<string, string | undefined> };

// GitHub Pages serves this repo at /<repo>/, so every asset path needs that prefix in production.
const base = process.env.GITHUB_PAGES ? '/ninety-nine-point-ninety-nine/' : '/';

export default defineConfig({
  base,
  build: {
    target: 'es2022',
    sourcemap: true,
  },
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: '99.99',
        short_name: '99.99',
        description: 'Node-based visual System Design simulator.',
        start_url: base,
        scope: base,
        display: 'standalone',
        background_color: '#070a12',
        theme_color: '#070a12',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico}'],
      },
    }),
  ],
});
