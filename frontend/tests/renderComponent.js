import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Keep module preferences isolated from the host's browser storage.
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => 'false' } });
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: () => null } });

// Compile the actual JSX without opening a network listener or running effects.
const server = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());
export const load = (name) => server.ssrLoadModule('/src/' + name + '.jsx');
export function render(component, props = {}) {
  return renderToStaticMarkup(createElement(component, props));
}
