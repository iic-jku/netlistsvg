// Bundles the TypeScript sources into built/
'use strict';
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const common = {
    absWorkingDir: root,
    bundle: true,
    logLevel: 'warning',
    // elkjs loads it only when it is asked for a worker
    external: ['web-worker'],
};
fs.mkdirSync(path.join(root, 'built'), { recursive: true });
Promise.all([
    esbuild.build({ ...common, entryPoints: ['lib/cli.ts'], platform: 'node', target: 'node18', outfile: 'built/cli.js' }),
    esbuild.build({ ...common, entryPoints: ['lib/index.ts'], platform: 'node', target: 'node18', outfile: 'built/index.js' }),
    // The web bundle has the skins inside and defines the global netlistsvg
    esbuild.build({ ...common, entryPoints: ['jsmodule/index.js'], platform: 'browser', target: 'es2018',
        globalName: 'netlistsvg', minify: true, outfile: 'built/netlistsvg.bundle.js',
        loader: { '.svg': 'text', '.json5': 'text' }, define: { global: 'globalThis' } }),
]).catch(() => process.exit(1));
