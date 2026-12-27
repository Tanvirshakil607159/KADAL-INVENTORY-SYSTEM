import path from 'path';
import { build } from 'esbuild';

// Vite plugin behind `import('virtual:desktop-core')` in src/renderer/web/web-bridge.js.
// It bundles the desktop services in src/main for the browser and swaps the few files that need
// Electron or the local database for the versions in src/renderer/web/desktop-core.
const VIRTUAL_ID = 'virtual:desktop-core';
const RESOLVED_ID = 'desktop-core-for-web'; // becomes the name of the built file

export default function webCorePlugin(rootDir) {
  const main = path.resolve(rootDir, 'src/main');
  const core = path.resolve(rootDir, 'src/renderer/web/desktop-core');
  const swap = new Map([
    ['database/connection', 'connection.js'],
    ['database/repositories/settings', 'settings.js'],
    ['services/auth-service', 'auth-service.js'],
    ['services/user-account-service', 'desktop-only.js'],
    ['services/backup-service', 'desktop-only.js'],
    ['services/import-service', 'desktop-only.js'],
    ['services/update-service', 'desktop-only.js'],
    ['services/cloud-sync-service', 'desktop-only.js'],
    ['utils/pdf-generator', 'desktop-only.js'],
    ['utils/excel-generator', 'desktop-only.js'],
  ].map(([from, to]) => [path.join(main, from), path.join(core, to)]));

  const swapFiles = {
    name: 'swap-desktop-files',
    setup(b) {
      b.onResolve({ filter: /^electron$/ }, () => ({ path: path.join(core, 'electron.js') }));
      b.onResolve({ filter: /^bcryptjs$/ }, () => ({ path: path.join(core, 'desktop-only.js') }));
      b.onResolve({ filter: /^\./ }, (args) => {
        const target = path.resolve(args.resolveDir, args.path).replace(/\.js$/, '');
        return swap.has(target) ? { path: swap.get(target) } : undefined;
      });
    },
  };

  return {
    name: 'kadal-web-core',
    resolveId: (id) => (id === VIRTUAL_ID ? RESOLVED_ID : undefined),
    async load(id) {
      if (id !== RESOLVED_ID) return undefined;
      const result = await build({
        entryPoints: [path.join(core, 'entry.js')],
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'browser',
        target: 'es2020',
        metafile: true,
        logLevel: 'warning',
        absWorkingDir: rootDir,
        plugins: [swapFiles],
      });
      for (const file of Object.keys(result.metafile.inputs)) this.addWatchFile(path.resolve(rootDir, file));
      return result.outputFiles[0].text;
    },
  };
}
