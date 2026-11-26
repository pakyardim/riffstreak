/// <reference types='vitest' />
import { alphaTab } from '@coderline/alphatab-vite';
import { nxCopyAssetsPlugin } from '@nx/vite/plugins/nx-copy-assets.plugin';
import { nxViteTsPaths } from '@nx/vite/plugins/nx-tsconfig-paths.plugin';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig(() => ({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/desktop',
  server: {
    port: 4200,
    host: 'localhost',
  },
  preview: {
    port: 4200,
    host: 'localhost',
  },
  // alphaTab(): copies alphaTab's music font + soundfont into publicDir (served in dev, copied
  // into the build output) and bundles alphaTab's own worker / audio worklet entries.
  plugins: [react(), alphaTab(), nxViteTsPaths(), nxCopyAssetsPlugin(['*.md'])],
  resolve: {
    alias: {
      '@riffstreak/ui-shared': path.resolve(import.meta.dirname, '../../libs/ui-shared/src'),
      '@riffstreak/practice-engine': path.resolve(
        import.meta.dirname,
        '../../libs/practice-engine/src'
      ),
    },
  },
  css: {
    postcss: './postcss.config.js',
  },
  // Our analysis worker (src/app/audio/analysis.worker.ts) and alphaTab's worker are ES modules.
  worker: {
    format: 'es' as const,
    plugins: () => [nxViteTsPaths()],
  },
  build: {
    outDir: '../../dist/apps/desktop',
    emptyOutDir: true,
    reportCompressedSize: true,
    // alphaTab is a large single module; the warning is expected and not actionable.
    chunkSizeWarningLimit: 2500,
    commonjsOptions: {
      transformMixedEsModules: true,
    },
  },
  test: {
    name: 'desktop',
    watch: false,
    globals: false,
    environment: 'node',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    reporters: ['default'],
  },
}));
