import { copyFile, mkdir, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { rollup } from 'rollup';

// Output minification limited to whitespace and punctuation spacing. String and template
// contents are protected as opaque tokens, so Chinese labels and regexes are never altered.
function tokenize(code) {
  const parts = [];
  let codePart = '';
  let index = 0;
  const flush = () => {
    if (codePart) {
      parts.push({ code: codePart });
      codePart = '';
    }
  };
  while (index < code.length) {
    const char = code[index];
    const next = code[index + 1];
    if (char === '/' && next === '/') {
      const end = code.indexOf('\n', index);
      const stop = end === -1 ? code.length : end;
      flush();
      parts.push({ text: code.slice(index, stop) });
      index = stop;
    } else if (char === '/' && next === '*') {
      const end = code.indexOf('*/', index + 2);
      const stop = end === -1 ? code.length : end + 2;
      flush();
      parts.push({ text: code.slice(index, stop) });
      index = stop;
    } else if (char === '"' || char === "'" || char === '`') {
      let cursor = index + 1;
      while (cursor < code.length) {
        if (code[cursor] === '\\') cursor += 2;
        else if (code[cursor] === char) { cursor += 1; break; }
        else cursor += 1;
      }
      flush();
      parts.push({ text: code.slice(index, cursor) });
      index = cursor;
    } else {
      codePart += char;
      index += 1;
    }
  }
  flush();
  return parts;
}

function compact(code) {
  const minified = tokenize(code).map(part => {
    if (part.text) return part.text;
    return part.code
      .replace(/^[ \t\r\n]+/gm, '')
      .replace(/[ \t]*([{}();,:=>+\-*&|!?[\]])[ \t]*/g, '$1')
      .replace(/\n{2,}/g, '\n')
      .replace(/;\n/g, ';');
  }).join('');
  return minified;
}

const minify = {
  name: 'station-minify',
  renderChunk(code) {
    return { code: compact(code), map: null };
  }
};

export async function build(destination = resolve('dist')) {
  const staging = destination + '.build-' + process.pid;
  await mkdir(staging, { recursive: true });
  const bundle = await rollup({ input: 'web/desk.js' });

  try {
    for (const mode of ['split', 'single']) {
      const dir = join(staging, mode);
      await mkdir(dir);
      await bundle.write({
        dir,
        format: 'esm',
        entryFileNames: 'desk.js',
        chunkFileNames: '[name]-[hash].js',
        inlineDynamicImports: mode === 'single',
        plugins: [minify],
        manualChunks: mode === 'single' ? undefined : (id =>
          id.includes('/web/components.js') ? 'components' : undefined)
      });
      await Promise.all(['index.html', 'station.css'].map(file =>
        copyFile(join('web', file), join(dir, file))));
    }
    await rm(destination, { recursive: true, force: true });
    await rename(staging, destination);
  } finally {
    await bundle.close();
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve('bench/build.js')) {
  await build();
}
