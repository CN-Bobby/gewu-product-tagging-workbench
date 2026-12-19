import { readFileSync, readdirSync } from 'node:fs';

// UI contract checks span the archive's components and hooks.
export function archiveSources() {
  const directory = new URL('../src/archive/', import.meta.url);
  return [
    readFileSync(new URL('../src/productArchive.jsx', import.meta.url), 'utf8'),
    ...readdirSync(directory)
      .filter((name) => /\.(js|jsx)$/.test(name))
      .map((name) => readFileSync(new URL(name, directory), 'utf8')),
  ].join('\n');
}

export function matchesSource(source, pattern) {
  return new RegExp(pattern.source.replace(/\s/g, ''), pattern.flags).test(source.replace(/\s/g, ''));
}
