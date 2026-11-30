<div align="center">
  <img src="web/assets/app-icon.png" alt="MemoKeep" width="104" />
  <h1>MemoKeep</h1>
  <p><strong>本地优先的笔记与记忆复习桌面应用</strong></p>
  <p>
    <strong>知识库笔记 · 记忆卡片 · FSRS 间隔复习 · 学习计划 · 备忘与番茄钟</strong><br />
    在哪里记笔记，就在哪里制卡复习；数据保存在你自己的电脑上
  </p>
  <p>
    <a href="#为什么选择-memokeep">为什么选择</a> ·
    <a href="#功能一览">功能一览</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#数据与隐私">数据与隐私</a> ·
    <a href="#参与贡献">参与贡献</a>
  </p>
</div>

<div align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-007ec6" alt="License MIT" /></a>
  <img src="https://img.shields.io/github/package-json/v/coderbruis/memokeep?label=version&color=007ec6" alt="Version" />
  <img src="https://img.shields.io/badge/platform-macOS-24292f?logo=apple" alt="Platform macOS" />
  <img src="https://img.shields.io/badge/Tauri-2-24c8db?logo=tauri" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/Rust-stable-dea584?logo=rust" alt="Rust stable" />
  <img src="https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs" alt="Node.js 24" />
</div>

<br />

> **一句话定位**：MemoKeep 把「记下来」和「记得住」放进同一个应用——**知识库里的笔记**可以直接整理成**记忆卡片**，由 **FSRS** 安排每天该复习什么，复习时一键回到来源笔记；数据以 **SQLite** 保存在本机，支持备份、导入导出和 **Markdown 持续发布**，断网照常使用。

---

## 为什么选择 MemoKeep

| 常见的困扰 | MemoKeep 的做法 |
| --- | --- |
| **笔记记了不看，看了记不住** | **笔记与卡片同源**：在笔记里选中内容即可制卡，卡片保留来源笔记，复习时随时跳回原文对照。 |
| **不知道今天该复习什么** | **FSRS 间隔复习**：首页「今日复习」按记忆状态列出到期卡片；学习计划、备忘提醒和番茄钟管住每天的节奏。 |
| **数据锁在云端，换工具就丢** | **本地优先**：SQLite 正本保存在本机，可选择存储位置；便携备份、导入导出，并把笔记持续发布为 Markdown 副本。 |
| **想按自己的习惯扩展** | **MIT 开源 + 插件接口**：Community 版可独立安装、开发和测试，不需要任何账号。 |

## 功能一览

| 模块 | 能力 |
| --- | --- |
| **知识整理** | 知识库、目录、标签、收藏与搜索；多个笔记以标签页同时打开。 |
| **笔记编辑** | 富文本、图片、表格、代码块；Mermaid 图表源码编辑与预览；大纲导航。 |
| **记忆复习** | 从笔记整理问答卡片，FSRS 排程，复习时查看来源笔记；支持语音作答，转写后与答案匹配（识别能力取决于宿主提供的语音服务）。 |
| **日常学习** | 学习计划、备忘录与本机提醒、番茄钟；桌宠「小久」陪你计时。 |
| **链接卡片** | 粘贴链接后由 Rust 抓取标题、描述和封面，可在链接、标题、卡片三种样式间切换。 |
| **数据管理** | SQLite 本地存储、选择存储位置、便携备份与恢复、导入导出、Markdown 持续发布；macOS 系统文件打开与拖入预览。 |

### Community 与 Pro

| 能力 | Community（本仓库） | Pro（可选付费扩展） |
| --- | :---: | :---: |
| 以上全部基础功能 | ✓ | ✓ |
| 自由复习（词级识别、录音回放） | — | ✓ |
| 进阶统计与易忘分析 | — | ✓ |
| AI 学习助手 | — | 开发中 |
| 多设备数据同步 | — | 开发中 |

Community 可以独立安装、使用、开发和测试，无需 Pro 账号。

## 快速开始

> [!NOTE]
> 目前提供 macOS 版本，安装包将在 [Releases](https://github.com/coderbruis/memokeep/releases) 页面发布；在此之前可以从源码运行。

需要 macOS、Node.js 24、Rust stable 与 Xcode Command Line Tools。

```sh
git clone https://github.com/coderbruis/memokeep.git
cd memokeep
npm ci
npm --prefix apps/desktop ci
npm start             # 以 Tauri 启动，数据保存在本机 SQLite 工作区
```

旧工作区可通过 `apps/desktop/export-legacy-workspace.cjs` 转换为便携备份，再从「设置 → 数据与备份」预览和恢复。

### 检查与测试

```sh
npm run check         # 源码语法检查
npm test              # JavaScript 测试 + Rust 存储库 Clippy 与测试
npm run verify:source # Community 源码边界检查
npm run test:desktop  # 隔离的 Tauri WebView 验收
npm run pack:mac      # 生成 .app
npm run dist:mac      # 生成 DMG
```

仅调试前端时可用 `npm run test:js`，提交前仍需运行完整检查。macOS CI 另外运行桌面宿主 Rust 检查及隔离的 Tauri WebView 迁移、保存和回退验收。

旧工作空间导出的 Node.js 兼容代码集中在 `scripts/legacy-import/`，只供开发命令和合成数据测试使用，不进入安装包。运行时的备份恢复、图片、Markdown 发布、链接抓取与文件打开由 Rust 实现，服务边界和隔离测试见[桌面服务](docs/desktop-services.md)。

## 数据与隐私

- **默认全部在本机。** 笔记、卡片和学习记录保存在本机 SQLite，不需要注册账号。
- **可随时带走。** 便携备份、导入导出，以及 Markdown 持续发布到你选择的目录。
- **网络请求很少。** 只有在线语音识别和你主动访问的外部链接会产生网络请求。

建议定期备份，并在导入或批量修改前保留一份副本。

## 技术架构

| 层 | 主要技术 |
| --- | --- |
| **桌面宿主** | Tauri 2（macOS） |
| **界面** | 原生 JavaScript、Quill 2 富文本编辑器 |
| **复习排程** | ts-fsrs（FSRS 算法） |
| **存储与服务** | Rust + SQLite：事务保存、备份恢复、Markdown 发布、链接抓取、系统文件打开 |
| **开发与测试** | Node.js 24、Clippy、隔离的 Tauri WebView 验收 |

### AI 学习助手（Pro，开发中）

AI 学习助手是 Pro 的可选扩展，本仓库不包含它的代码。它建立在 Community 的本地数据和排程之上，整体结构如下：

```mermaid
flowchart LR
  subgraph Local["MemoKeep 桌面应用（本机）"]
    UI["界面<br/>提问 · 显示回答 · 确认改动"]
    RT["AI 运行时（Rust）<br/>上下文组装 · 权限检查 · 用量预算"]
    DB[("SQLite 正本<br/>笔记 · 卡片 · 计划")]
    FTS["全文检索"]
    FSRS["FSRS 排程<br/>到期 · 遗忘概率"]
    OCR["本机图片文字识别"]
  end
  Model["大模型服务"]

  FSRS -- "学习数据快照" --> UI
  OCR -- "图中文字" --> UI
  UI -- "问题、范围、图片" --> RT
  RT -- "只读" --> DB
  RT -- "只读检索" --> FTS
  RT -- "提示词与相关片段" --> Model
  Model -- "流式回答" --> RT
  RT -- "回答与改动提案" --> UI
  UI -- "用户确认后，走现有事务写入" --> DB
```

- **数字由代码算**：到期数量、遗忘概率、记住率由 FSRS 排程器算好后交给模型，模型只负责解释和安排，不编数字、不改排期。
- **写入必须确认**：AI 只能读数据和生成改动提案；用户确认后，才和手动编辑走同一条事务写入，正常进入备份、导出和同步。
- **Community 保持独立**：Community 不含任何 AI 代码、模型依赖或 Pro 逻辑，可以独立构建和使用。

## 参与贡献

欢迎通过 [Issues](https://github.com/coderbruis/memokeep/issues) 报告问题或提出建议，也欢迎提交 Pull Request。提交前请运行上述检查；涉及界面的改动请附上复现步骤或效果截图。

## License

MemoKeep Community 基于 [MIT 许可证](LICENSE) 开源；第三方组件适用各自的许可证，见[第三方声明](THIRD_PARTY_NOTICES.md)。
