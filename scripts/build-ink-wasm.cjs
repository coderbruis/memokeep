// 把笔迹核心 memokeep-ink 编译成 WASM，输出到 web/vendor/memokeep-ink/（随源码提交，构建社区版不需要 WASM 工具链）。
// 需要：rustup target add wasm32-unknown-unknown；cargo install wasm-bindgen-cli --version <与 Cargo.lock 一致> --locked。
// 用法：node scripts/build-ink-wasm.cjs [输出目录]
// 输出目录里的 source.json 记录生成时的源码哈希；scripts/ink-wasm.test.cjs 据此发现「改了 Rust 却没重新生成」。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const vendorDir = path.join(root, 'web/vendor/memokeep-ink');
const sourceDirs = ['crates/memokeep-ink', 'crates/memokeep-ink-wasm'];

function lockedBindgenVersion() {
  const lock = fs.readFileSync(path.join(root, 'Cargo.lock'), 'utf8');
  return lock.match(/name = "wasm-bindgen"\nversion = "([^"]+)"/)?.[1] || null;
}

// 参与生成 WASM 的源码：两个 crate 的 Cargo.toml 和 src/ 下所有文件，以及锁定的 wasm-bindgen 版本。
function sourceHash() {
  const hash = crypto.createHash('sha256');
  const files = [];
  for (const dir of sourceDirs) {
    files.push(`${dir}/Cargo.toml`);
    const visit = relative => {
      for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
        const child = `${relative}/${entry.name}`;
        if (entry.isDirectory()) visit(child); else files.push(child);
      }
    };
    visit(`${dir}/src`);
  }
  for (const file of files.sort()) {
    hash.update(file + '\0');
    hash.update(fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n'));
    hash.update('\0');
  }
  hash.update(`wasm-bindgen ${lockedBindgenVersion()}`);
  return hash.digest('hex');
}

// 返回缺少的工具说明；都齐全时返回 null。
function missingToolchain() {
  const targets = spawnSync('rustup', ['target', 'list', '--installed'], { encoding: 'utf8' });
  if (targets.error || !targets.stdout.split('\n').includes('wasm32-unknown-unknown')) return '缺少 wasm32-unknown-unknown：rustup target add wasm32-unknown-unknown';
  const expected = lockedBindgenVersion();
  const cli = spawnSync('wasm-bindgen', ['--version'], { encoding: 'utf8' });
  const actual = cli.stdout?.trim().split(' ')[1];
  if (cli.error || actual !== expected) return `需要 wasm-bindgen-cli ${expected}（当前 ${actual || '未安装'}）：cargo install wasm-bindgen-cli --version ${expected} --locked`;
  return null;
}

function build(outDir = vendorDir) {
  const missing = missingToolchain();
  if (missing) throw new Error(missing);
  const run = (cmd, args) => {
    const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit' });
    if (r.error || r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} 失败`);
  };
  run('cargo', ['build', '--locked', '-p', 'memokeep-ink-wasm', '--target', 'wasm32-unknown-unknown', '--release']);
  fs.mkdirSync(outDir, { recursive: true });
  run('wasm-bindgen', ['--target', 'web', '--no-typescript', '--out-dir', outDir,
    path.join(root, 'target/wasm32-unknown-unknown/release/memokeep_ink_wasm.wasm')]);
  fs.writeFileSync(path.join(outDir, 'source.json'), JSON.stringify({ sourceHash: sourceHash(), wasmBindgen: lockedBindgenVersion() }, null, 2) + '\n');
  return outDir;
}

module.exports = { build, missingToolchain, sourceHash, vendorDir };

if (require.main === module) {
  try { console.log(`已输出到 ${build(process.argv[2] ? path.resolve(root, process.argv[2]) : vendorDir)}`); } catch (error) { console.error(error.message); process.exit(1); }
}
