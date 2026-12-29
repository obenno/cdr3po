import { defineConfig } from 'vite';

const cdr3poImports = Object.freeze({
  '@axonflux/cdr3po-wasm': './vendor/cdr3po/npm/dist/index.js',
  '@axonflux/cdr3po-wasm/direct': './vendor/cdr3po/npm/dist/direct.js',
  '@axonflux/cdr3po-wasm/worker': './vendor/cdr3po/npm/dist/worker.js',
});

export default defineConfig({
  base: './',
  build: {
    modulePreload: false,
    rollupOptions: {
      external: Object.keys(cdr3poImports),
    },
  },
  plugins: [
    {
      name: 'cdr3po-browser-import-map',
      transformIndexHtml(html) {
        return {
          html,
          tags: [
            {
              tag: 'script',
              attrs: { type: 'importmap' },
              children: JSON.stringify({ imports: cdr3poImports }),
              injectTo: 'head-prepend',
            },
          ],
        };
      },
    },
  ],
});
