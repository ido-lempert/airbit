import { fileURLToPath } from 'node:url';
import { build, defineConfig, type Plugin } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { viteSingleFile } from 'vite-plugin-singlefile';

const WORKLET_ID = 'virtual:rx-worklet';
const workletEntry = fileURLToPath(new URL('./src/audio/rx.worklet.ts', import.meta.url));

/**
 * Bundles the AudioWorklet (with @airbit/dsp) into a JS string that the app
 * turns into a Blob URL at runtime. No separate worklet file is fetched, so
 * the release build stays a single index.html.
 */
function inlineWorklet(): Plugin {
  let minify = false;
  return {
    name: 'airbit-inline-worklet',
    configResolved(c) {
      minify = c.command === 'build';
    },
    resolveId(id) {
      return id === WORKLET_ID ? '\0' + WORKLET_ID : null;
    },
    async load(id) {
      if (id !== '\0' + WORKLET_ID) return null;
      this.addWatchFile(workletEntry);
      const out = await build({
        configFile: false,
        logLevel: 'silent',
        build: {
          write: false,
          minify,
          lib: { entry: workletEntry, formats: ['iife'], name: 'airbitRx' },
        },
      });
      const result = Array.isArray(out) ? out[0] : out;
      if (!result || !('output' in result)) throw new Error('worklet bundle failed');
      const chunk = result.output.find((o) => o.type === 'chunk');
      if (!chunk || chunk.type !== 'chunk') throw new Error('worklet bundle has no chunk');
      return `export default ${JSON.stringify(chunk.code)};`;
    },
  };
}

// basicSsl gives a self-signed HTTPS cert so phones on the same Wi-Fi
// can open the dev server (getUserMedia needs a secure context).
// viteSingleFile inlines all JS and CSS into dist/index.html.
export default defineConfig({
  base: './',
  plugins: [basicSsl(), inlineWorklet(), viteSingleFile({ removeViteModuleLoader: true })],
});
