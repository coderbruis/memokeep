const fs = require('node:fs');
const path = require('node:path');

const requiredFiles = [
  'package.json', 'apps/desktop/tauri-desktop.js', 'apps/desktop/src-tauri/src/main.rs', 'web/index.html',
  'modules/core/plugins.js', 'crates/memokeep-storage/src/backup.rs', 'modules/editions/current/plugins.js',
  'modules/content/editor/image-format.js', 'modules/content/editor/table-format.js',
  'modules/content/editor/code-format.js', 'modules/content/diagrams/canvas-model.js',
  'modules/content/diagrams/sequence-model.js', 'web/vendor/mermaid/mermaid.min.js'
];

const publicDirectories = {
  apps: ['desktop'],
  crates: ['memokeep-canvas-ffi', 'memokeep-desktop-services', 'memokeep-ink', 'memokeep-ink-wasm', 'memokeep-storage', 'memokeep-tauri'],
  modules: ['core', 'content', 'editions'],
  'modules/editions': ['community', 'current'],
  native: ['speech']
};

function assertPublicFile(relative, source = '') {
  for (const [directory, allowed] of Object.entries(publicDirectories)) {
    if (relative.startsWith(directory + '/') && !allowed.includes(relative.slice(directory.length + 1).split('/')[0])) {
      throw new Error('Unsupported public directory: ' + relative);
    }
  }
  if (relative.startsWith('native/speech/')
      && /--(?!(?:check|locale|terms|allow-server)(?![\w-]))[a-z]/i.test(source)) {
    throw new Error('Unsupported speech option: ' + relative);
  }
  if (/^modules\/.*\.cjs$/.test(relative)) throw new Error(`Retired Node host in browser source: ${relative}`);
  const browserSource = /^(?:web|modules)\//.test(relative) || /^apps\/desktop\/[^/]+\.js$/.test(relative);
  if (browserSource && /scripts\/(?:legacy-import\/|fixtures\/host-adapter\.cjs)/.test(source)) {
    throw new Error(`Development compatibility tool in runtime source: ${relative}`);
  }
  if (/(?:^|\/)(?:yes(?:\.pub)?|id_(?:rsa|ed25519)(?:\.pub)?|\.env(?:\.local|\.production)?|[^/]+\.(?:p12|pfx))$/.test(relative)) {
    throw new Error(`Credential file in public source: ${relative}`);
  }
}

function sourceFiles(root) {
  const files = [];
  function visit(directory, prefix = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (['.git', 'node_modules', 'dist', 'target'].includes(entry.name)) continue;
      const relative = prefix + entry.name;
      if (relative === 'build/speech') continue;
      assertPublicFile(relative);
      if (entry.isSymbolicLink()) throw new Error(`Unexpected source symlink: ${relative}`);
      if (entry.isDirectory()) visit(path.join(directory, entry.name), relative + '/');
      else files.push(relative);
    }
  }
  visit(root);
  return files;
}

function verifySource(root = path.resolve(__dirname, '..'), inspect) {
  root = path.resolve(root);
  const files = sourceFiles(root);
  for (const file of requiredFiles) if (!files.includes(file)) throw new Error(`Missing public source: ${file}`);
  for (const file of files) {
    const check = /\.(?:js|cjs|html|css|json|swift|rs|toml|mjs|ts)$/.test(file);
    if (!check && !inspect) continue;
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    if (check) assertPublicFile(file, source);
    inspect?.(file, source);
  }
  return { root, files: files.length };
}

if (require.main === module) {
  try { console.log(verifySource(process.argv[2])); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { verifySource, assertPublicFile, requiredFiles };
