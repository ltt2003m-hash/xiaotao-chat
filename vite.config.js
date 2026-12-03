import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function copyCompanionStaticAssets() {
  return {
    name: 'copy-companion-static-assets',
    closeBundle() {
      const rootDir = process.cwd();
      const distDir = path.resolve(rootDir, 'dist');
      const staticFiles = ['manifest.webmanifest', 'sw.js'];
      for (const file of staticFiles) {
        const src = path.resolve(rootDir, file);
        const dest = path.resolve(distDir, file);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, dest);
        }
      }
      const assetsSrc = path.resolve(rootDir, 'assets');
      const assetsDest = path.resolve(distDir, 'assets');
      if (fs.existsSync(assetsSrc)) {
        fs.mkdirSync(assetsDest, { recursive: true });
        for (const entry of fs.readdirSync(assetsSrc)) {
          const from = path.join(assetsSrc, entry);
          const to = path.join(assetsDest, entry);
          if (fs.statSync(from).isFile()) {
            fs.copyFileSync(from, to);
          }
        }
      }
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), copyCompanionStaticAssets()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false
  }
});
