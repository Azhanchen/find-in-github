# find-in-GitHub

> 「每日推荐 10 个优质 skill / 项目 / MCP」桌面侧栏小组件 —— 数据源调研 + 已跑通的采集原型。

[![License: MIT](https://img.shields.io/badge/License-MIT-2ea44f.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)](package.json)
[![Platform](https://img.shields.io/badge/platform-Windows-0078D6)](https://github.com/Azhanchen/find-in-github)

## 下载

**[v0.1.1 · Windows x64 免安装版](https://github.com/Azhanchen/find-in-github/releases/latest)**（152 MB）

解压到任意目录 → 双击 `FindInGitHub.exe`。无安装程序，不写注册表；首次启动会把数据种子放到 `%APPDATA%\find-in-github\data`，6 秒后自动补一轮采集。

**不依赖 Python / Node** —— 采集器打包后用 exe 自己当 Node 运行。

> 必须解压整个文件夹再运行，单独的 exe 缺 `resources/` 和 dll 起不来。

**结论先说：有，而且不止一个，但要分三层取用。**

1. **MCP 目录层** —— 几千个 MCP server 的机器可读索引（`punkpeye/awesome-mcp-servers` 5000+ 条、`chatmcp/mcpso` 是可 fork 的目录站源码）。
2. **Skills 榜单层** —— 人工筛选的 skills 共识（`hesreallyhim/awesome-claude-code` 是 hand-picked；`Chat2AnyLLM/awesome-claude-skills` 有 9,244 条 repo 索引 + SKILL.md 计数，机器可读性最好）。
3. **趋势基础设施层** —— GitHub Trending 本身没有 API，但有人替你做了每日快照、RSS、Actions 定时任务和 menubar 客户端（`yangwenmai/github-trending-backup`、`mshibanami/GitHubTrendingRSS`、`sansan0/TrendRadar` 64k★ 的每日简报）。

**关键判断：桌面端小组件的难点不在 UI，在"数据 + 排序"。** 纯 GitHub Trending 只有当日增量、噪声极大且无历史；纯 awesome 列表是滞后但高信噪的质量先验。两者相乘（趋势 × 榜单共识）才是"优质且正在起量"，这也是 `scripts/collect.py` 已经实现的排序。

---

## 1. 现成的轮子（32 个，按用途分组）

★ 数为本次查询时的快照（2026-12-01）。

### 1.1 MCP 目录 / 榜单 —— 直接当数据源

| 仓库 | ★ | 语言 | 更新 | 能给你什么 | 怎么接 |
|---|---:|---|---|---|---|
| [punkpeye/awesome-mcp-servers](https://github.com/punkpeye/awesome-mcp-servers) | 98,672 | — | 2026-11-30 | 最大的 MCP server 索引，实测解析出 **5,059** 条仓库链接 | 抓 `README.md` 正则提仓库（一行一个 `- [名](url) - 描述`） |
| [yzfly/Awesome-MCP-ZH](https://github.com/yzfly/Awesome-MCP-ZH) | 7,877 | — | 2026-11-14 | 中文 MCP 生态，**1,034** 条，补中文项目召回 | 同上 |
| [punkpeye/awesome-mcp-clients](https://github.com/punkpeye/awesome-mcp-clients) | 6,647 | — | 2026-06-07 | 80 个 MCP 客户端 | 同上 |
| [appcypher/awesome-mcp-servers](https://github.com/appcypher/awesome-mcp-servers) | 5,850 | — | 2026-05-06 | 早期精选 **176** 条，质量高但停更 | 同上 |
| [punkpeye/awesome-remote-mcp-servers](https://github.com/punkpeye/awesome-remote-mcp-servers) | 4,552 | — | 2026-11-30 | 托管型 remote MCP（填 URL 即用），10 条 | 同上，适合做"免安装"分区 |
| [wong2/awesome-mcp-servers](https://github.com/wong2/awesome-mcp-servers) | 4,422 | — | 2026-07-13 | **487** 条，社区投票式收录 | 同上 |
| [chatmcp/mcpso](https://github.com/chatmcp/mcpso) | 2,125 | TypeScript | 2026-10-25 | **mcp.so 整站源码**（Next.js + 搜索 + 分类） | 想自建目录站直接 fork，别去爬 mcp.so |
| [toolsdk-ai/toolsdk-mcp-registry](https://github.com/toolsdk-ai/toolsdk-mcp-registry) | 394 | TypeScript | 2026-11-27 | registry + npm 包元数据，带安装方式 | 拿 `install` 命令做一键复制 |

### 1.2 Skills 榜单 —— 质量共识来源

| 仓库 | ★ | 语言 | 更新 | 能给你什么 | 备注 |
|---|---:|---|---|---|---|
| [ComposioHQ/awesome-claude-skills](https://github.com/ComposioHQ/awesome-claude-skills) | 80,733 | Python | 2026-09-18 | 最热的 skills 合集，分类清晰 | 榜单共识权重给满 |
| [hesreallyhim/awesome-claude-code](https://github.com/hesreallyhim/awesome-claude-code) | 59,129 | Python | 2026-12-01 | **hand-picked**，人工筛选质量最高；**240** 条 | 质量先验最可信的一票 |
| [sickn33/agentic-awesome-skills](https://github.com/sickn33/agentic-awesome-skills) | 50,622 | Python | 2026-11-30 | 3,000+ skills，**489** 条源仓库 | 量大，噪声也大 |
| [github/awesome-copilot](https://github.com/github/awesome-copilot) | 41,712 | JavaScript | 2026-12-01 | 官方 Copilot 生态（instructions / agents / skills） | **不是 README 列表型**，实测只解析出 1 条链接，要按目录结构抓 |
| [VoltAgent/awesome-agent-skills](https://github.com/VoltAgent/awesome-agent-skills) | 37,672 | — | 2026-11-29 | 1,000+ skills，**413** 条源仓库 | 结构化较好 |
| [davila7/claude-code-templates](https://github.com/davila7/claude-code-templates) | 34,550 | Python | 2026-12-01 | registry + CLI（aitmpl.com），带 `npx` 安装命令 | **最适合做"一键装"** |
| [travisvn/awesome-claude-skills](https://github.com/travisvn/awesome-claude-skills) | 15,983 | — | 2026-04-28 | 精选 18 条 | 少而精 |
| [BehiSecc/awesome-claude-skills](https://github.com/BehiSecc/awesome-claude-skills) | 10,508 | — | 2026-11-02 | **217** 条 | 中等体量 |
| [heilcheng/awesome-agent-skills](https://github.com/heilcheng/awesome-agent-skills) | 6,447 | TypeScript | 2026-11-30 | "Skills Directories" —— 目录的目录 | 适合作为 source-of-sources |
| [0xNyk/awesome-hermes-agent](https://github.com/0xNyk/awesome-hermes-agent) | 6,095 | — | 2026-10-27 | 独立目录（skills / plugins / memory） | 垂直参考 |
| [libukai/awesome-agent-skills](https://github.com/libukai/awesome-agent-skills) | 5,239 | — | 2026-10-25 | 中文终极指南，**71** 条 | 中文分区 |
| [Chat2AnyLLM/awesome-claude-skills](https://github.com/Chat2AnyLLM/awesome-claude-skills) | 154 | — | 2026-11-30 | **9,244 条 repo 索引** + 每个仓库的 SKILL.md 数量 + 8,752 个已启用源 | ★ 低但**数据量最大、机器可读最好**，别被 star 骗了 |

### 1.3 趋势数据 + 桌面/推送先例 —— 抄它们省一半工

| 仓库 | ★ | 语言 | 更新 | 能给你什么 |
|---|---:|---|---|---|
| [sansan0/TrendRadar](https://github.com/sansan0/TrendRadar) | 63,985 | TypeScript | 2026-11-29 | **每日简报 + 多渠道推送**的完整产品形态（舆情向），推送/去重/摘要链路最值得抄 |
| [vitalets/github-trending-repos](https://github.com/vitalets/github-trending-repos) | 3,055 | HTML | 2026-10-11 | 用 badge + GitHub 通知订阅 trending，**零服务器**方案 |
| [bonfy/github-trending](https://github.com/bonfy/github-trending) | 1,311 | Python | 2026-11-30 | 每日抓取 + 归档，Python，逻辑最干净 |
| [huchenme/github-trending-api](https://github.com/huchenme/github-trending-api) | 840 | JavaScript | 2023-01-06 | 现成 REST API 设计（已停更，只当接口规范看） |
| [yangwenmai/github-trending-backup](https://github.com/yangwenmai/github-trending-backup) | 469 | Go | 2026-03-19 | **每日 trending 备份成 git 仓库** → 天然历史序列，做趋势曲线最省事 |
| [karakanb/devo](https://github.com/karakanb/devo) | 437 | Vue | 2026-02-07 | 浏览器扩展 + 新项目通知，交互参考 |
| [mshibanami/GitHubTrendingRSS](https://github.com/mshibanami/GitHubTrendingRSS) | 373 | HTML | 2026-11-30 | trending → **RSS**，MVP 阶段直接喂 reader |
| [discus0434/nook](https://github.com/discus0434/nook) | 289 | Python | 2026-04-12 | 每日 digest web app + AI 摘要流水线 |
| [hanishrao/collective-ai-tools](https://github.com/hanishrao/collective-ai-tools) | 263 | TypeScript | 2026-12-01 | 跨 curated 工具 / MCP 的**聚合搜索**，正是"聚合器"思路 |
| [aneasystone/github-trending](https://github.com/aneasystone/github-trending) | 213 | Python | 2026-11-30 | GitHub Actions 定时抓取，白嫖 CI 当调度器 |
| [poozhu/crawler-for-github-trending](https://github.com/poozhu/crawler-for-github-trending) | 185 | JavaScript | 2026-06-09 | Node 版 trending 解析，HTML 结构变化时对照改正则 |
| [rhysd/Trendy](https://github.com/rhysd/Trendy) | 167 | TypeScript | 2018-01-07 | **menubar 常驻小窗**先例（已停更，只抄窗口/托盘形态） |

---

## 2. 已经跑通的东西（不是清单，是能执行的代码）

`scripts/collect.py` —— 纯标准库，零依赖，三步产出一份小组件可直接渲染的 JSON。

```
① GitHub Trending HTML      daily + weekly  →  当日新增★（唯一能拿到"增速"的免费口子）
② curated 榜单共识          15 份 awesome  →  同一仓库被几份榜单收录 → 质量先验
③ Search API 批量补元数据   6 条 topic 查询 →  stars / license / pushed / topics（一次拿 50 条）
        ↓
   data/today.json   { overall, mcp, skills, trending_pool }  ×  { quality, trend }
```

实跑结果：池子 **16,112** 个仓库（其中 15,987 个来自榜单共识，273 个带完整元数据），单次全量约 90 秒。

```powershell
python scripts/collect.py              # 全量采集 + 双榜
python scripts/collect.py --offline    # 只用 data/pool_raw.json，秒出
python scripts/collect.py --mode trend # 只出趋势榜
```

### 今日实跑 · 质量榜（长期口碑：star 存量 35 + 榜单共识 30 + 新鲜 10 + 增长 10 + 健康 5 + 兴趣 10）

| # | 仓库 | 分 | 推荐理由（就是小组件里那行小字） |
|---:|---|---:|---|
| 1 | coreyhaines31/marketingskills | 88.6 | 被 5 份榜单收录 · 共 63,625★ · 4 天前更新 · MIT |
| 2 | tt-a1i/archify | 85.5 | 被 4 份榜单收录 · 共 101,842★ · 今天更新 · Apache-2.0 |
| 3 | yusufkaraaslan/Skill_Seekers | 82.8 | 被 4 份榜单收录 · 共 15,398★ · 3 天前更新 · MIT |
| 4 | sergebulaev/linkedin-skills | 81.6 | 被 5 份榜单收录 · 共 6,313★ · 今天更新 · MIT |
| 5 | obra/superpowers | 81.2 | 今日 +911★ · 被 7 份榜单收录 · 共 330,916★ |
| 6 | career-ops-hq/career-ops | 80.5 | 被 3 份榜单收录 · 共 85,797★ · 今天更新 · MIT |
| 7 | K-Dense-AI/scientific-agent-skills | 79.4 | 被 3 份榜单收录 · 共 59,081★ · 今天更新 · MIT |
| 8 | anthropics/skills | 78.2 | 被 6 份榜单收录 · 共 202,855★ · 14 天前更新 |
| 9 | morluto/rea | 78.0 | 被 3 份榜单收录 · 共 484,940★ · 今天更新 · MIT |
| 10 | haris-musa/excel-mcp-server | 76.0 | 被 4 份榜单收录 · 共 4,390★ · 今天更新 · MIT |

### 今日实跑 · 趋势榜（当日热度：增长 40 + star 存量 15 + 榜单共识 15 + 新鲜 10 + 健康 5 + 兴趣 15）

| # | 仓库 | 分 | 推荐理由 |
|---:|---|---:|---|
| 1 | cathrynlavery/diagram-design | 87.6 | 今日 +683★ · 被 1 份榜单收录 · 共 76,288★ · 今天更新 |
| 2 | mvanhorn/last30days-skill | 87.3 | 今日 +763★ · 被 1 份榜单收录 · 共 78,289★ · 今天更新 |
| 3 | zhouxiaoka/autoclip | 82.9 | 今日 +741★ · 共 19,515★ · 今天更新 · MIT |
| 4 | elementalsouls/Claude-BugHunter | 82.7 | 今日 +1,516★ · 被 2 份榜单收录 · 共 30,330★ · 今天更新 |
| 5 | obra/superpowers | 78.7 | 今日 +911★ · 被 7 份榜单收录 · 共 330,916★ |
| 6 | coreyhaines31/marketingskills | 59.4 | 被 5 份榜单收录 · 共 63,625★ · 4 天前更新 · MIT |
| 7 | cursor/plugins | 57.9 | 今日 +247★ · 共 20,652★ |
| 8 | tt-a1i/archify | 57.8 | 被 4 份榜单收录 · 共 101,842★ · 今天更新 · Apache-2.0 |
| 9 | google-labs-code/stitch-skills | 57.5 | 今日 +571★ · 共 14,908★ |
| 10 | yusufkaraaslan/Skill_Seekers | 56.8 | 被 4 份榜单收录 · 共 15,398★ · 3 天前更新 · MIT |

两榜差异就是产品价值：**质量榜**第 4 名 `linkedin-skills` 只有 6,313★，靠"被 5 份榜单收录"挤进前十；**趋势榜**第 4 名 `Claude-BugHunter` 单日 +1,516★ 但只有 2 份榜单认可 —— 一个"被低估的精品"，一个"正在爆炸但还没沉淀"。小组件把这两类分开显示，才有意义。

---

## 3. 桌面侧栏面板（已经跑起来了）

| 口碑榜（暗色） | 分数拆解（点分数展开） | 趋势榜 |
|---|---|---|
| <img src="assets/shot-quality.png" width="230" /> | <img src="assets/shot-expanded.png" width="230" /> | <img src="assets/shot-trend.png" width="230" /> |

| 亮色主题（白天用） | 中文查询全库 | README 双语翻译 |
|---|---|---|
| <img src="assets/shot-light.png" width="230" /> | <img src="assets/shot-search-cn.png" width="230" /> | <img src="assets/shot-readme-zh.png" width="230" /> |

380×900 无边框、贴屏幕右缘、不进任务栏、托盘常驻。三条链路都实测过：

| 交互 | 行为 | 怎么验证的 |
|---|---|---|
| **窗口置顶** | 顶栏图钉按钮 / 托盘菜单勾选，状态落盘，重启保留 | `setAlwaysOnTop(v,'floating')`，关掉后窗口会被正常窗口盖住 |
| **鼠标离开缩回** | 指针离开面板 → 停顿 900ms（按住鼠标时不缩，避免拖窗口误触发）→ 面板滑出并隐藏 | 渲染进程日志 `VIS hidden` |
| **碰右缘唤出** | 隐藏后每 110ms 探一次光标，进入屏幕右侧 3px 即放出来 | 把光标移到 `1827px`（右缘 2px）→ 日志 `VIS visible` |
| 全局热键 | `Alt+Shift+G` 显示/隐藏 | 注册失败会打日志并降级，不弹错误框 |
| 每条简介 | 卡片第三行两行截断，鼠标悬停给全文 | 80 条里有 83.8% 有简介，其余走"仅显示 why 行"降级 |
| 搜 / 收藏 | 搜仓库·简介·榜单名；★ 只看收藏 | 收藏落 `localStorage` |

**为什么这轮是 Electron 不是 Tauri**：这台机器没有 `cargo`，也没有 MSVC C++ 工具链（`link.exe` 只有 SQL Server 那份），装 rustup + VS Build Tools 要下 2–3GB 还得重启。Electron 用现成的 node 一次装成功，先把交互跑通。前端是纯 React + Vite，和壳层只通过 `preload` 的 8 个 IPC 通信，迁 Tauri 只需换壳（约 200 行 Rust），页面一行不用改。

窗口行为的关键实现：

```js
// 缩回：先发事件让前端播 110ms 滑出，再真正隐藏
win.webContents.send('win:collapsed', true)
setTimeout(() => win.hide(), 110)

// 唤出：右缘热区轮询（比 32px 挡住屏幕边缘的"抽屉把手"干净得多）
hotTimer = setInterval(() => {
  const p = screen.getCursorScreenPoint()
  const area = screen.getDisplayNearestPoint(p).workArea
  if (p.x >= area.x + area.width - 3) { expand(); win.focus() }
}, 110)
```

---

## 4. 踩过的坑（省你三天）

**数据侧**

1. **`github.com/trending` 的 HTML 正则不能假设 `<a href=` 紧跟 `<h2>`** —— 中间塞了一坨 `data-hydro-click` 的 JSON payload。正确写法见 `collect.py` 的 `_REPO_H2`。
2. **未登录 API 是两套限流**：核心 60 次/小时、Search 10 次/分钟。逐仓库 `GET /repos/{full}` 会在第 60 个仓库死掉 —— 必须改成 `topic:` 批量搜索，一次换 50~100 条带 stars/license/pushed 的完整元数据。
3. **awesome 列表 README 最大 1.8MB**（punkpeye 那份），且混着 badge、锚点、sponsor 链接 —— 必须先白名单 owner、再排除 `blob/tree/issues`，否则统计出来的"上榜次数"全是噪声。
4. **`github/awesome-copilot` 不是列表型仓库**，按 README 正则只解析出 1 条 —— 这类内容型仓库要按目录结构（`.md` 文件数）来抓。
5. **`Chat2AnyLLM/awesome-claude-skills` 只有 154★ 但含 9,244 条索引** —— 别用 star 筛数据源，用"解析出的有效条目数"筛。
6. **别爬 mcp.so 站点**，`chatmcp/mcpso` 就是它的源码，fork 比爬稳定。
7. **简介别指望 Search API**：1.6 万个仓库里只有 273 个拿得到元数据。真正的简介来源是榜单行本身，但要做打分过滤 —— 目录表的列里混着 `15 | main | skills | ✅ ok`、`not rechecked this run, GitHub hourly quota spent`，还有 `.../blob/main/xxx.md) - ` 这种深链尾巴。三版迭代才把"像不像一句话"判干净（`_desc_score()`）。

**窗口侧**

8. **Windows/Chromium 的窗口最小宽度是 32px**，`setResizable(false)` 也压不下去。所以"缩成 12px 把手"这条路走不通 —— 那条 32px 的透明挡板会吃掉屏幕右缘一整条点击。改成 `hide()` + 右缘热区。
9. **`position:absolute` 的子元素不参与父元素的 shrink-to-fit**：`.body` 一旦绝对定位，`.app` 的自动宽度会塌成 0，表现是整窗一片空白（截图只有 3KB）。给 `.app` 补 `min-width: 380px` 才行。
10. **别用 PowerShell 的 `Get-Content -Raw` + `Set-Content` 改 UTF-8 源码**：默认按 GBK 解码，中文注释会变成 `姒滃崟` 这种不可逆乱码（我因此重写了一次 `collect.py`）。要改源码用编辑器/`[System.IO.File]::ReadAllText(..., UTF8)`。

---

## 5. 目录结构

```
find-in-GitHub/
├─ README.md                  ← 你在这
├─ electron/
│  ├─ main.cjs                ← 窗口/托盘/热键/贴边/置顶/缩回/定时/采集 IPC
│  ├─ preload.cjs             ← IPC 桥（改了要同步 app/src/types.ts）
│  └─ search.cjs              ← 中文查询：同义词表 + 翻译 + 加权检索
├─ app/                       ← 前端（Vite + React，纯 CSS 无 UI 库）
│  └─ src/{main.tsx,App.tsx,styles.css,types.ts}
├─ scripts/
│  ├─ collect.mjs             ← 采集+评分+翻译（Node 版，可打包，不依赖 Python）
│  ├─ collect.py              ← 同一套逻辑的 Python 原型（保留对照用）
│  ├─ package.mjs             ← 打包免安装 exe（含 ico 生成、资源裁剪）
│  ├─ make-icon.py            ← 手写 PNG 生成托盘/窗口图标（不用 Pillow）
│  ├─ run-electron.mjs        ← 清掉 ELECTRON_RUN_AS_NODE 再起真二进制
│  └─ sync-board.mjs          ← data/today.json → app/public/board.json
├─ docs/desktop-plan.md       ← 排序权重 / 定时策略 / 路线图 / 风险
├─ assets/                    ← 图标 + 实拍截图
├─ release/                   ← 打包产物 FindInGitHub.exe（不入库）
└─ data/
   ├─ today.json              ← 面板直接消费的双榜（含中文标题/简介）
   ├─ pool_index.json         ← 16k 条检索索引（含中文 z 字段）
   ├─ pool_raw.json           ← 原始池缓存（用于 --fast / --reindex）
   ├─ i18n.json               ← 翻译缓存（英文简介 → 中文，命中即零请求）
   └─ curated_cache.json      ← 15 份榜单的 6 小时缓存
```

---

## 6. 命令速查

```powershell
pnpm install                 # 首次；若 Electron 二进制没下下来，先设 ELECTRON_MIRROR
pnpm icon                    # 生成 assets/tray.png + icon.png

# 采集（三档，按耗时选）
node scripts/collect.mjs --full       # 全量：trending + 15 份榜单 + 6 次 API + 翻译 ≈ 80–110s
node scripts/collect.mjs --fast       # 只刷 trending，元数据继承上一轮 ≈ 20–40s
node scripts/collect.mjs --reindex    # 不联网，只补翻译 + 重建 today.json / 索引 ≈ 3–25s

# 跑起来
pnpm start                   # 同步数据 + 构建前端 + 打开面板
pnpm dev                     # 只跑 vite（浏览器里看排版，读 app/public/board.json）

# 打包
node scripts/package.mjs     # → release/FindInGitHub-win32-x64/FindInGitHub.exe
```

---

## 7. 现在能做到什么

| 能力 | 实现 | 实测 |
|---|---|---|
| **每日十荐** | 双榜（口碑/趋势）× 四分区（今日/MCP/Skills/星标飙升） | 16,114 池子里选 10 |
| **中文查询全库** | 70+ 组同义词表 + 翻译兜底，检索 16k 条 | 「爬虫」38 命中 16ms |
| **按四维排序** | 综合（相关度55+星标25+共识10+维护10）/ 星标 / 趋势 / 维护 | 可即时切换 |
| **中文标题+简介** | 按冒号/句号切出互补的标题与正文，英文原名保留在第一行 | 1,300+ 条已译，命中缓存零请求 |
| **30 分钟自动刷新** | 主进程 `setInterval`，fast 模式继承元数据避免榜单抖动 | 托盘显示「下次 11:59 刷新」 |
| **免安装 exe** | `@electron/packager`，数据/脚本走 `extraResource` | 双击即用，238 MB |
| **主题切换** | 亮色 / 暗色 / 跟随系统，顶栏 ◐/☀/☾ 一键切，状态落盘 | 颜色全走语义变量，换肤不动一行结构 |
| **托盘常驻** | 置顶 / 自动缩回 / 开机自启 / 立即刷新 / 强制全量 | 右键菜单 |
| **点卡片展开** | 点任意位置展开评分构成（结果页展开英文原文+topics），**不再是点一下就跳浏览器** | ↗ 按钮才打开网页 |
| **一键复制 AI 指令** | 标题后的 ⧉ 按仓库类型生成安装指令（MCP / skill / 项目三种措辞），粘给 AI 即可 | 按钮 1.4 秒内变 ✓ |
| **面板内看 README** | 抓 raw README（中文版优先），`marked` 渲染成可读排版，不跳浏览器 | 中文只占 1/8，所以配了「译」按钮 |
| **README 逐段翻译** | 点「译」把正文段落翻成中文，双语对照，复用同一份翻译缓存 | 实测一篇 109 段 |
| **术语保护** | 翻译前把 `MIT / Apache License 2.0 / npm / MCP` 等换成 `⟦n⟧` 占位符，译完还原 | 修掉了「MIT→麻省理工学院」 |
| **后台增量翻译** | 启动 90s 后跑一轮 60s，之后每小时一次，把中文覆盖慢慢补到 100% | 打包版实测单轮 111 条 |
| **开机自启** | 写 `HKCU\...\Run\electron.app.FindInGitHub`，路径指向 exe + `--hidden` | 已实测写入/清除往返 |
| **7 日 star 增速** | 每天采样 `star_history.json`，算日均 velocity 兜底 trending 的当日值 | 有 7 天历史后自动生效 |
| **更新检查** | 读 `userData/update.json` 的 `{"repo":"owner/name"}` 比对 Release 版本 | 已实测解析 Releases API |
| **离线可用** | 随包 seed → 首启复制到 `%APPDATA%\find-in-github\data` | 断网也有内容 |

### exe 说明

```
release/FindInGitHub-win32-x64/FindInGitHub.exe   ← 双击这个
```

- **238 MB 是 Electron 运行时的体积**，不是数据；数据只有 `resources/data` 里的 3 MB。
- **不依赖 Python / Node**：打包后用 exe 自己当 Node 跑 `resources/scripts/collect.mjs`（`ELECTRON_RUN_AS_NODE=1`），所以目标机器什么都不用装。
- **首启行为**：把随包的 `today.json / pool_index.json / i18n.json` 复制到 `%APPDATA%\find-in-github\data`，6 秒后自动补一轮采集（首次 full，之后 fast）。
- **如果双击没反应**：检查系统里有没有 `ELECTRON_RUN_AS_NODE` 环境变量——它会让 Electron 退化成纯 Node 并静默退出（`FindInGitHub.exe --version` 若输出 `v24.x` 就是这个问题）。终端里 `set ELECTRON_RUN_AS_NODE=` 再启动即可。

**还没做的**：开机自启的注册表校验、7 日 star velocity（需要 SQLite 采样）、自动更新（`autoUpdater` 走 GitHub Release）、全量翻译 16k 条（当前按"有星标或多次上榜"挑了 1,300+ 条，其余靠查询侧翻译兜底）。

---

## 许可证

[MIT](LICENSE) © 2026 [Azhanchen](https://github.com/Azhanchen)

采集的是 GitHub 的公开数据（trending 页面、公开仓库的 README 与元数据），遵守各来源仓库自身的协议；本项目只做聚合与排序，不镜像第三方内容。
