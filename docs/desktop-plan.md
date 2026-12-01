# 桌面侧栏小组件 · 设计与落地

目标形态：**常驻屏幕右缘的一条窄面板**，每天给你 10 条"该看的"GitHub 项目 / skill / MCP，点开能看为什么推荐。

```
┌─ 屏幕右缘，380 × 900，无边框，置顶 ─┐
│  ⚡ find-in-GitHub      12·01 08:00 │  ← 顶栏：拖拽区 + 刷新 + 设置
│  [今日推荐][趋势][MCP][Skills]  🔍  │  ← 四个分区，横向滚动切换
├────────────────────────────────────┤
│ 1  coreyhaines31/marketingskills 88 │  ← 序号 + 分数
│    Marketing skills for Claude…     │
│    5 榜单 · 63.6k★ · 4天前 · MIT    │  ← why 行（可解释性的核心）
│                        [⌘ 复制][☆] │  ← hover 才出现的动作
├────────────────────────────────────┤
│ 2  …                                │
└────────────────────────────────────┘
```

一屏正好 10 条 × 90px，不滚动 —— "每日十荐"的产品约束应该体现在尺寸上。

> **落地状态（更新于 2026-12-01）**
>
> 本文最初写的是 Tauri v2 方案。实际 Sprint 1 用的是 **Electron**，原因很简单：开发机没有 `cargo`，也没有 MSVC C++ 工具链（`link.exe` 只有 SQL Server 那份），装 rustup + VS Build Tools 要 2–3GB 且需重启；Electron 用现成 node 一次装成。
>
> 已经跑起来的：无边框/透明/置顶/不进任务栏、贴右缘吸附、位置记忆、托盘菜单、`Alt+Shift+G` 热键、失焦半透明、可切换置顶、鼠标离开自动缩回 + 右缘热区唤出、每条带简介与可展开的评分构成、↻ 一键采集（走 `board:collect` IPC 跑 `collect.py`）。
>
> 仍是 Tauri 方案更优的部分：常驻内存（Electron 实测 ~120MB vs Tauri 预计 ~40MB）、安装包体积、开机自启的可靠性。前端与壳层只通过 `preload` 的 8 个 IPC 通信，迁 Tauri 只需换壳。

---

## 1. 技术选型

| 方案 | 常驻内存 | 安装包 | 开发速度 | 结论 |
|---|---:|---:|---|---|
| **Tauri v2** | ~40–60 MB | ~6 MB | 中 | 长期最优（省内存/体积）；本轮因缺 Rust+MSVC 工具链未采用 |
| **Electron（已落地）** | ~120 MB | ~80 MB | 快 | 本轮实际选择：node 现成，一天跑通全部交互；前端零改动可迁 Tauri |
| WinUI 3 / WPF | ~30 MB | ~10 MB | 中 | 最省内存，但只能 Windows，且前端生态换一套 |
| PWA + 浏览器侧栏 | 0 | 0 | 最快 | **验证需求阶段用它**，Edge 侧栏可以直接装 `data/today.json` 渲染的静态页 |

推荐路径：**先用 PWA 花半天验证"每日十荐"的排版和取舍，再上 Tauri 补常驻/贴边/托盘**。

---

## 2. 窗口行为清单（这类产品 80% 的手感在这里）

**已落地实现**（`electron/main.cjs`）：

```js
const win = new BrowserWindow({
  width: 380, height: 900,
  frame: false, transparent: true, backgroundColor: '#00000000',
  alwaysOnTop: true, skipTaskbar: true, hasShadow: false,
  resizable: true, minWidth: 360, maxWidth: 640,
  webPreferences: { preload, contextIsolation: true, nodeIntegration: false },
})
win.setAlwaysOnTop(prefs.alwaysOnTop, 'floating')
win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
```

要点与坑：

1. **启动不显形**：`show: false` + `ready-to-show`，由托盘或热键唤起 —— 开机自启的常驻应用一开机就弹窗是最讨人厌的行为。
2. **贴边吸附**：`move` 事件防抖 110ms，右/左边缘进 24px 阈值就 `setBounds` 对齐，位置写 `userData/window.json`。多屏用 `screen.getDisplayMatching(bounds).workArea`，不要用 CSS 像素存坐标。
3. **失焦半透明**：`blur` → `setOpacity(0.9)`，`focus` → `1.0`，这样它不挡底下的内容。
4. **不进任务栏** + 托盘菜单（显示/收起、立即采集、重载、打开数据文件、窗口置顶、自动收起、开机自启、退出），左键 toggle、右键弹菜单。
5. **全局快捷键 `Alt+Shift+G`**：注册失败只打日志、不弹框（`Super+G` 容易和系统/其他工具冲突）。
6. **开机自启**：`app.setLoginItemSettings({ openAtLogin, args: ['--hidden'] })`，带 `--hidden` 时启动后保持隐藏。
7. **鼠标离开缩回**：渲染进程 `mouseleave` → 900ms 防抖（按住鼠标时不缩，避免拖窗口/选字误触发）→ IPC `win:collapse` → 主进程先发 `win:collapsed` 让前端播 110ms 滑出动画，再 `win.hide()`。
8. **右缘热区唤出**：隐藏后 `setInterval(110ms)` 轮询 `screen.getCursorScreenPoint()`，光标进屏幕右侧 3px 即 `show()`。
9. **⚠️ 不要试图"缩成 12px 窄条"**：Windows/Chromium 的窗口最小宽度是 **32px**，`setResizable(false)` 也压不下去。那条 32px 的透明挡板会吃掉屏幕右缘一整条点击，比藏起来更烦 —— 必须走 `hide()` + 热区。
10. **⚠️ CSS 陷阱**：`.body` 一旦 `position: absolute`，就不再参与父元素 `shrink-to-fit`，外层 `.app` 的自动宽度会塌成 0，整窗一片空白（截图只有 3KB，很容易误判成渲染崩了）。补 `min-width: 380px`。
11. **⚠️ 环境陷阱**：某些机器全局设了 `ELECTRON_RUN_AS_NODE=1`，`electron .` 会退化成纯 node，报 `Cannot read properties of undefined (reading 'requestSingleInstanceLock')`。`scripts/run-electron.mjs` 会清掉这个变量并直接调真二进制。

Tauri 等价配置（留作迁移参考）：

```json
{
  "app": {
    "windows": [{
      "label": "panel", "width": 380, "height": 900,
      "decorations": false, "transparent": true, "alwaysOnTop": true,
      "skipTaskbar": true, "visible": false, "shadow": false
    }]
  }
}
```

---

## 3. 数据管线

```
[每天 08:00 / 手动刷新]
        │
        ├─ ① trending HTML        →  stars_today（唯一免费增速口）
        ├─ ② 15 份 curated README →  curated_count（质量先验）
        └─ ③ topic 批量搜索       →  stars / license / pushed / topics
        │
        ▼
   SQLite（本地，~16k 行，几 MB）
        │
        ▼
   打分 → 写 board 表（当日榜单快照）→ 前端只读 board
```

**为什么一定要落库而不是实时请求**：趋势榜要算"过去 7 天增速"，需要有历史；离线要能看；而且每次刷新都打 6 次 Search API 会被限流。

### SQLite schema

```sql
CREATE TABLE repo (
  full_name     TEXT PRIMARY KEY,
  url TEXT, desc TEXT, lang TEXT, license TEXT, topics TEXT,
  stars INTEGER, stars_today INTEGER,
  curated_count REAL, curated_in TEXT,
  pushed_at TEXT, homepage TEXT, archived INTEGER,
  first_seen TEXT, last_seen TEXT
);

-- 每日一采样：velocity 靠它算，比 trending 的粗颗粒更可靠
CREATE TABLE star_snapshot (
  full_name TEXT, taken_on TEXT, stars INTEGER,
  PRIMARY KEY (full_name, taken_on)
);

-- 当日榜单成品：前端只查这张表，零计算
CREATE TABLE board (
  day TEXT, mode TEXT, section TEXT, rank INTEGER,
  full_name TEXT, score REAL, why TEXT,
  PRIMARY KEY (day, mode, section, rank)
);
```

`velocity(7d) = (stars_today - stars_7d_ago) / 7`。有了它，即使一个仓库没上 trending 首页，只要在池子里也能被算出增速 —— 这是自己攒历史数据的最大收益。

### 评分（双榜两套权重，和为 100）

```python
quality = 35*log10(stars)/5 + 30*curated/4 + 10*fresh + 10*growth + 5*health + 10*interest
trend   = 15*log10(stars)/5 + 15*curated/4 + 10*fresh + 40*growth + 5*health + 15*interest
```

`growth = log10(1 + stars_today)/2.3`（200★/天 打满），`curated` 是加权上榜次数，`health` = 有 license + 有 homepage + 未归档。

**权重必须做成可拖的滑块**，并实时重排 —— 这是把"算法"变成"我的算法"的最便宜手段，也是留存点。

---

## 4. 定时与降级

| 层 | 触发 | 失败降级 |
|---|---|---|
| 主 | 每天 08:00（Rust `tokio::time` + `chrono` 本地时区，可配） | 错过就开机后补跑一次 |
| 备 | 应用启动 + 每 6 小时检查 `last_run` | — |
| 三 | 用户点刷新（带 30s 冷却） | 直接读旧 `board` 表并标灰"数据可能过期" |

**采集源也要三层降级**（GitHub 随时改 HTML）：

1. `github.com/trending` HTML 直抓；
2. 失败 → `mshibanami/GitHubTrendingRSS` 或 `yangwenmai/github-trending-backup` 的现成数据；
3. 再失败 → 只用 Search API（`sort=stars&created:>7d`）近似"新星榜"。

首启内置一份 `seed.json`（就是仓库里的 `data/today.json`），断网也有内容。

---

## 5. Sprint 拆解

**S1 · 能看 — ✅ 已完成（Electron 版，1 天）**
无边框透明贴边窗 + 托盘 + `Alt+Shift+G` + 位置记忆 + 失焦半透明；前端读 `today.json` 渲染双榜 × 四分区。验收：托盘左键出现/消失，重开位置不丢。

**S1.5 · 手感 — ✅ 已完成**
可切换**窗口置顶**（顶栏图钉 / 托盘勾选，状态落 `window.json`）、**鼠标离开 380ms 自动缩回**、右缘 3px 热区唤出、每条两行**简介**、点分数展开六项**评分构成**。

**S2 · 能更新 — 🚧 部分完成**
`board:collect` IPC 已经能在面板里一键跑完 `collect.py`（采集中转圈 + 底栏进度 + 完成自动刷新，实测 77 秒）。
待补：每天 08:00 定时、系统通知、把采集从 Python 换成主进程内实现（免装 Python）、`star_snapshot` 表算 7 日 velocity。

**S3 · 好用 — 🚧 部分完成**
已完成：双榜切换、四分区、搜索（仓库/简介/榜单名）、本地收藏、`why` + `score_parts` 拆解、一键复制 clone。
待补：首页"今日已看完"折叠、点击即安装（`npx` 命令来自 `davila7/claude-code-templates` 式数据）、"稍后再说"队列。

**S4 · 能发 — ⬜ 未开始**
`electron-builder` 出安装包（Electron 约 80MB；迁 Tauri 可压到 ~6MB）、`autoUpdater` 走 GitHub Release、首启引导（选关注方向 → 生成 interest 权重）、多屏与 150% DPI 回归。

---

## 6. 差异化（不做这些就只是个 trending 阅读器）

1. **双榜并列** —— "已经被认可"和"正在起量"分开看，绝大多数 trending 类工具只做后者。
2. **可解释分数** —— 每条都能展开六项权重，用户能质疑、能调。
3. **榜单共识作为质量先验** —— 15 份 awesome 的交叉命中，别人没做（它们要么只爬 trending，要么只抄一份 awesome）。
4. **一键落地** —— 从"看到"到"装上"不超过一次点击（`davila7/claude-code-templates` 提供了 `npx` 安装命令的数据）。
5. **本地优先** —— 无账号、无上报、SQLite 单文件，可整目录拷走。

---

## 7. 已知风险

| 风险 | 影响 | 应对 |
|---|---|---|
| GitHub 改 trending HTML | 增速数据全断 | 三层降级（见 §4），并且把解析器写成"字段缺失不抛异常、只标记 unknown" |
| Search API 未登录限流 | 刷新失败 | 每日只跑一次；`GITHUB_TOKEN` 可选填，填了配额 ×30 |
| awesome 列表被删/改名 | 质量先验变弱 | 15 个源允许任意 5 个失效仍可用；权重按"有效源数"归一化 |
| 刷 star 的项目 | 榜单被污染 | `stars_today / stars` 突增 > 5% 且 curated < 1 时降权；无 license 扣分 |
| 国内网络 | 拉不到 GitHub | 内置 seed + 可配镜像/代理前缀 |
