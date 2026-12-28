import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {transform as esbuildTransform} from 'esbuild';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/',
          name: 'Zupli Colour Puzzle',
          short_name: 'Zupli',
          description: 'Pour. Play. Repeat. A colourful, relaxing puzzle game with smooth liquid pours.',
          theme_color: '#1a4ea8',
          background_color: '#1a4ea8',
          display: 'standalone',
          orientation: 'any',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,svg,woff,woff2}'],
          globIgnores: [
            'assets/aistudio/**',
            'assets/firebase-sdk-*.js',
            'src/assets/**',
          ],
          maximumFileSizeToCacheInBytes: 2 * 1024 * 1024,
          runtimeCaching: [
            {
              urlPattern: /\/assets\/.*\.(?:png|jpe?g|webp|svg)$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'zupli-images-cache',
                expiration: {
                  maxEntries: 40,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
          type: 'module',
        },
      }),
      // Minifies inline <style> and classic <script> blocks inside dist/index.html
      // so production HTML stays fast to download and parse without hurting source readability.
      {
        name: 'minify-inline-html-assets',
        apply: 'build',
        transformIndexHtml: {
          order: 'post',
          async handler(html: string): Promise<string> {
            const minifyBlocks = async (
              input: string,
              regex: RegExp,
              loader: 'css' | 'js',
            ): Promise<string> => {
              const matches = [...input.matchAll(regex)];
              if (matches.length === 0) return input;
              let out = '';
              let lastIndex = 0;
              for (const m of matches) {
                const start = m.index ?? 0;
                const openTag = m[1];
                const body = m[2];
                const closeTag = m[3];
                out += input.slice(lastIndex, start);
                if (body.trim().length > 0) {
                  try {
                    const result = await esbuildTransform(body, {
                      loader,
                      minify: true,
                      target: loader === 'js' ? 'es2020' : undefined,
                      legalComments: 'none',
                    });
                    out += `${openTag}${result.code.trim()}${closeTag}`;
                  } catch {
                    out += m[0];
                  }
                } else {
                  out += m[0];
                }
                lastIndex = start + m[0].length;
              }
              out += input.slice(lastIndex);
              return out;
            };

            let optimized = await minifyBlocks(
              html,
              /(<style[^>]*>)([\s\S]*?)(<\/style>)/gi,
              'css',
            );
            optimized = await minifyBlocks(
              optimized,
              /(<script(?![^>]*\bsrc=)(?![^>]*\btype=["'](?:application\/ld\+json|module)["'])[^>]*>)([\s\S]*?)(<\/script>)/gi,
              'js',
            );
            // Collapse inter-tag whitespace slightly outside scripts/styles
            return optimized;
          },
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
