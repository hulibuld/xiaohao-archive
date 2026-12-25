import { defineConfig } from 'vite';
import { cpSync, existsSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(rootDir, 'web');
const distDir = resolve(rootDir, 'dist');

function copyStaticData() {
  return {
    name: 'copy-static-data',
    closeBundle() {
      const src = resolve(webDir, 'data');
      const dst = resolve(distDir, 'data');
      if (!existsSync(src)) return;
      rmSync(dst, { recursive: true, force: true });
      cpSync(src, dst, {
        recursive: true,
        filter: (p) => !p.endsWith('.DS_Store') && !p.endsWith('/fallback-count.webp'),
      });
    },
  };
}

export default defineConfig({
  root: webDir,
  base: './',
  publicDir: false,
  build: {
    outDir: distDir,
    emptyOutDir: true,
    target: 'es2020',
    assetsInlineLimit: 4096,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      input: {
        index: resolve(webDir, 'index.html'),
        archive: resolve(webDir, 'archive.html'),
        sources: resolve(webDir, 'sources.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'three';
        },
      },
    },
  },
  plugins: [copyStaticData()],
});
