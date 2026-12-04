import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function copyCompanionStaticAssets() {
  return {
    name: 'copy-companion-static-assets',
    closeBundle() {
      const rootDir = process.cwd();
      const distDir = path.resolve(rootDir, 'dist');
      const index = path.join(distDir, 'index.html');
      const generatedHtml = fs.readFileSync(index, 'utf8');
      fs.writeFileSync(index, generatedHtml.replace(
        /(<link rel="manifest" href=")\.\/assets\/manifest-[^"]+\.webmanifest(")/,
        '$1./manifest.webmanifest$2'
      ));
      const staticFiles = ['manifest.webmanifest'];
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
      const shell = ['./index.html', './manifest.webmanifest', ...fs.readdirSync(assetsDest).sort()
        .filter((entry) => fs.statSync(path.join(assetsDest, entry)).isFile())
        .map((entry) => `./assets/${entry}`)];
      const worker = fs.readFileSync(path.resolve(rootDir, 'sw.js'), 'utf8');
      const version = createHash('sha256').update(worker);
      for (const file of shell) {
        version.update(file);
        version.update(fs.readFileSync(path.resolve(distDir, file)));
      }
      fs.writeFileSync(path.join(distDir, 'sw.js'), worker
        .replace('__XIAOTAO_SW_VERSION__', version.digest('hex').slice(0, 16))
        .replace('/* __XIAOTAO_PRECACHE__ */ []', JSON.stringify(shell)));
    }
  };
}

const CORE_DOMAIN_MODULES = new Set([
  '/src/config/persona.js',
  '/src/config/scenes.js',
  '/src/core/events.js',
  '/src/core/sensitivePatterns.js',
  '/src/core/safetyGuardrail.js',
  '/src/core/pluginRegistry.js',
  '/src/core/characterStore.js',
  '/src/core/hermesMemory.js',
  '/src/core/deepLinkRouter.js',
  '/src/core/dreamConsolidator.js',
  '/src/core/offlineDemoEngine.js',
  '/src/adapters/modelAdapter.js',
  '/src/adapters/deepseekText.js',
  '/src/adapters/wsBackend.js',
  '/src/adapters/realtimeVoice.js',
  '/src/adapters/mockAdapter.js'
]);

const STAGE_ENGINE_MODULES = new Set([
  '/src/stage/avatarDriver.js',
  '/src/stage/livePhotoDriver.js',
  '/src/stage/chibi25dDriver.js',
  '/src/stage/vrmDriver.js',
  '/src/stage/lipSync.js',
  '/src/stage/avatarBehaviorFSM.js',
  '/src/stage/textCadenceLipSync.js'
]);

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), copyCompanionStaticAssets()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const cleanId = id.split('?')[0].replaceAll('\\', '/');
          if (cleanId.includes('/node_modules/')) {
            const vendor = cleanId.split('/node_modules/').at(-1);
            if (/^(react|react-dom|scheduler)\//.test(vendor)) return 'vendor-react';
            if (/^(motion|motion-dom|motion-utils|framer-motion)\//.test(vendor)) return 'vendor-motion';
            if (vendor.startsWith('lucide-react/')) return 'vendor-icons';
            return 'vendor-ui';
          }
          const srcIdx = cleanId.lastIndexOf('/src/');
          if (srcIdx === -1) return;
          const relSrc = cleanId.slice(srcIdx);
          if (CORE_DOMAIN_MODULES.has(relSrc)) return 'core-domain';
          if (STAGE_ENGINE_MODULES.has(relSrc)) return 'stage-engine';
        }
      }
    }
  }
});
