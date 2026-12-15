# memokeep-ink（生成文件）

本目录由 `node scripts/build-ink-wasm.cjs` 从 `crates/memokeep-ink` 与 `crates/memokeep-ink-wasm` 生成，不要手工修改：

- `memokeep_ink_wasm_bg.wasm`：笔迹核心（MIT，见仓库 LICENSE）。
- `memokeep_ink_wasm.js`：wasm-bindgen 生成的 JS 胶水代码（wasm-bindgen 为 MIT 或 Apache-2.0）。
- `source.json`：生成时的源码哈希。`scripts/ink-wasm.test.cjs` 会核对它，改了 Rust 源码却没重新生成时测试失败。

随源码提交，构建社区版时不需要安装 WASM 工具链。
