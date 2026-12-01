'use strict'
/**
 * find-in-GitHub —— 桌面侧栏面板的主进程。
 *
 * Sprint 1 的验收点全在这里：
 *   ① 无边框 / 透明 / 置顶 / 不进任务栏
 *   ② 贴屏幕右缘吸附，位置记忆（多屏按当前显示器 workArea 算）
 *   ③ 托盘常驻 + 全局快捷键唤起
 *   ④ 失焦半透明，聚焦恢复
 *   ⑤ 数据只读本地 data/today.json（不联网、不阻塞）
 */
const {
  app, BrowserWindow, Tray, Menu, ipcMain, shell, clipboard,
  globalShortcut, nativeImage, screen,
} = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

// 打包后没有控制台，启动期的崩溃只能靠这个文件查（%TEMP%\fig-boot.log）
const BOOT_LOG = path.join(os.tmpdir(), 'fig-boot.log')
const bootLog = (m) => {
  try { fs.appendFileSync(BOOT_LOG, `${new Date().toISOString()} ${m}\n`) } catch {}
}
process.on('uncaughtException', (e) => bootLog(`uncaught: ${e && e.stack || e}`))
bootLog(`--- boot pid=${process.pid} packaged=${require('electron').app?.isPackaged} ---`)

const { search: runSearch, initCache: initSearchCache } = require('./search.cjs')
const { checkForUpdate } = require('./update.cjs')
const reader = require('./reader.cjs')

const ROOT = path.join(__dirname, '..')
const ICON_FILE = path.join(ROOT, 'assets', 'tray.png')

const WIN_W = 380
const WIN_H = 900
const GAP = 8          // 与屏幕边缘留的空隙
const SNAP = 28        // 吸附判定阈值（像素）
const HOTKEY = 'Alt+Shift+G'
const REFRESH_MINUTES = 30   // 定时刷新间隔
const HOT_ZONE_PX = 6        // 右缘热区宽度

/** 打包后数据写 userData，开发时用仓库里的 data/ */
function dataDir() {
  return app.isPackaged ? path.join(app.getPath('userData'), 'data') : path.join(ROOT, 'data')
}
const dataFile = () => path.join(dataDir(), 'today.json')

/** 打包首启：把随包的数据种子复制到 userData */
function ensureSeed() {
  if (!app.isPackaged) return
  const dir = dataDir()
  fs.mkdirSync(dir, { recursive: true })
  const seedDir = path.join(process.resourcesPath, 'data')
  for (const f of ['today.json', 'pool_index.json', 'i18n.json']) {
    const dst = path.join(dir, f)
    if (fs.existsSync(dst)) continue
    try {
      fs.copyFileSync(path.join(seedDir, f), dst)
      console.log('[seed] 已初始化', f)
    } catch (e) {
      console.warn('[seed] 复制失败', f, e.message)
    }
  }
}

let win = null
let tray = null
let snapping = false
let saveTimer = null
let prefs = { alwaysOnTop: true, autoHide: true, theme: 'auto' }
let trayRebuild = null


const settingsFile = () => path.join(app.getPath('userData'), 'window.json')

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), 'utf8'))
  } catch {
    return {}
  }
}

function writeSettings(patch) {
  try {
    const next = { ...readSettings(), ...patch }
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true })
    fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2))
  } catch {
    /* 位置记不住不影响使用 */
  }
}

function defaultBounds() {
  const area = screen.getPrimaryDisplay().workArea
  return {
    x: Math.round(area.x + area.width - WIN_W - GAP),
    y: Math.round(area.y + Math.max(0, (area.height - WIN_H) / 2)),
  }
}

function createWindow() {
  const saved = readSettings()
  const fallback = defaultBounds()
  const x = Number.isFinite(saved.x) ? saved.x : fallback.x
  const y = Number.isFinite(saved.y) ? saved.y : fallback.y

  win = new BrowserWindow({
    x, y, width: WIN_W, height: WIN_H,
    minWidth: 360, maxWidth: 640, minHeight: 420,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    roundedCorners: true,
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  })

  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

  // 偏好：是否置顶、是否鼠标离开自动缩回
  prefs = {
    alwaysOnTop: saved.alwaysOnTop !== false,
    autoHide: saved.autoHide !== false,
    theme: saved.theme || 'auto',
  }
  win.setAlwaysOnTop(prefs.alwaysOnTop, 'floating')

  const devUrl = process.env.VITE_DEV_SERVER_URL
  if (devUrl) win.loadURL(devUrl)
  else win.loadFile(path.join(ROOT, 'dist', 'index.html'))

  win.once('ready-to-show', () => {
    if (!process.argv.includes('--hidden')) win.show()
  })

  // ④ 失焦半透明
  win.on('blur', () => !win.isDestroyed() && win.setOpacity(0.9))
  win.on('focus', () => !win.isDestroyed() && win.setOpacity(1))

  // ② 移动后吸附 + 记忆
  win.on('move', () => {
    if (snapping) return
    clearTimeout(saveTimer)
    saveTimer = setTimeout(snapAndRemember, 110)
  })

  win.on('closed', () => { win = null })

  // 渲染进程的报错要能在控制台看见，否则出问题只能看到一片空白
  win.webContents.on('console-message', (...args) => {
    const d = args[0] && typeof args[0] === 'object' && 'message' in args[0]
      ? args[0]                                  // 新版 Electron 传 details 对象
      : { level: args[1], message: args[2], lineNumber: args[3], sourceId: args[4] }
    console.log(`[renderer:${d.level}] ${d.message}  (${d.sourceId ?? ''}:${d.lineNumber ?? ''})`)
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('[renderer] crashed:', details)
  })

  // 自检钩子：FIG_SHOT=路径 截一张再退出；FIG_HOLD=毫秒 则保持窗口存活（用于外部截屏）
  // 可选 FIG_SHOT_JS 先执行一段页面脚本（切榜、展开评分、缩回…）再截图。
  if (process.env.FIG_SHOT || process.env.FIG_HOLD) {
    win.webContents.once('did-finish-load', () => {
      const delay = process.env.FIG_SHOT_JS ? 2400 : 1600
      setTimeout(async () => {
        try {
          if (process.env.FIG_SHOT_JS) {
            await win.webContents.executeJavaScript(process.env.FIG_SHOT_JS)
            await new Promise((r) => setTimeout(r, 500))
          }
          if (process.env.FIG_SHOT) {
            const img = await win.webContents.capturePage()
            fs.writeFileSync(process.env.FIG_SHOT, img.toPNG())
            console.log('[shot] saved', process.env.FIG_SHOT)
          }
        } catch (e) {
          console.error('[shot] failed', e)
        } finally {
          if (process.env.FIG_HOLD) {
            setTimeout(() => app.quit(), Number(process.env.FIG_HOLD) || 6000)
          } else {
            app.quit()
          }
        }
      }, delay)
    })
  }
}

function snapAndRemember() {
  if (!win || win.isDestroyed()) return
  const b = win.getBounds()
  if (b.width <= 0) return
  const area = screen.getDisplayMatching(b).workArea
  let x = b.x
  const rightGap = Math.abs(b.x + b.width - (area.x + area.width))
  const leftGap = Math.abs(b.x - area.x)
  if (rightGap <= SNAP) x = area.x + area.width - b.width
  else if (leftGap <= SNAP) x = area.x

  if (x !== b.x) {
    snapping = true
    win.setBounds({ ...b, x })
    setTimeout(() => { snapping = false }, 160)
  }
  writeSettings({ x, y: b.y })
}

/**
 * 缩回：把面板藏起来，只留"鼠标碰到屏幕右缘就回来"的热区。
 *
 * 为什么不缩成一条 12px 的窄条：Windows 上 Chromium 的窗口最小宽度是 32px
 * （setResizable(false) 也压不下去），一条 32px 的透明挡板会挡住屏幕右缘的点击，
 * 比藏起来更烦。所以这里走 hide + 热区轮询。
 */
function collapse() {
  if (!win || win.isDestroyed() || !win.isVisible()) return
  win.webContents.send('win:collapsed', true)      // 先让前端播 110ms 的滑出
  snapping = true
  setTimeout(() => {
    if (!win || win.isDestroyed()) return
    if (prefs.autoHide) win.hide()
    snapping = false
    // 必须等真的隐藏之后再监听：否则第一拍会撞上"窗口还可见"→ 直接停表
    startHotWatch()
  }, 110)
}

function expand() {
  stopHotWatch()
  if (!win || win.isDestroyed()) return
  if (!win.isVisible()) win.show()
  win.webContents.send('win:collapsed', false)
  if (prefs.alwaysOnTop) win.setAlwaysOnTop(true, 'floating')
}

/**
 * 热区唤出：光标贴到面板右缘（或屏幕右缘）就放出来。
 *
 * 两处修正：
 *  ① 之前一进循环就 `if (isVisible) return stopHotWatch()`，而 collapse 时窗口还没隐藏，
 *     第一拍必然命中 → 监听直接停掉，鼠标移到边上毫无反应（用户报的就是这个）。
 *  ② 只认"屏幕右缘 3px"太窄，而且窗口被拖到别处时完全不匹配。现在按窗口右缘算，
 *     垂直也要落在窗口高度范围内。
 */
let hotTimer = null
function startHotWatch() {
  stopHotWatch()
  hotTimer = setInterval(() => {
    if (!win || win.isDestroyed()) return stopHotWatch()
    if (win.isVisible()) return                     // 已经展开：这一拍跳过，但别停表
    const p = screen.getCursorScreenPoint()
    const b = win.getBounds()
    const area = screen.getDisplayNearestPoint(p).workArea
    const screenRight = area.x + area.width
    const hotLeft = Math.min(b.x + b.width, screenRight) - HOT_ZONE_PX
    const inX = p.x >= hotLeft && p.x <= screenRight
    const inY = p.y >= b.y - 10 && p.y <= b.y + b.height + 10
    if (inX && inY) {
      bootLog(`hotzone hit (${p.x},${p.y})`)
      expand()
      win.focus()
    }
  }, 100)
}

function stopHotWatch() {
  if (hotTimer) {
    clearInterval(hotTimer)
    hotTimer = null
  }
}

function setPrefs(patch) {
  prefs = { ...prefs, ...patch }
  writeSettings(prefs)
  if (win && !win.isDestroyed() && 'alwaysOnTop' in patch) {
    win.setAlwaysOnTop(!!prefs.alwaysOnTop, 'floating')
  }
  if (trayRebuild) trayRebuild()
  if (win && !win.isDestroyed()) win.webContents.send('prefs:changed', prefs)
  return prefs
}

function toggleWindow() {
  if (!win || win.isDestroyed()) return createWindow()
  if (win.isVisible() && !win.isMinimized()) win.hide()
  else expand()
}

function readBoard() {
  try {
    return JSON.parse(fs.readFileSync(dataFile(), 'utf8'))
  } catch (e) {
    console.error('[board] 读取失败:', e.message)
    return null
  }
}

// ---------------------------------------------------------------- 全库搜索
// 16k 条的索引只读一次，之后每次查询都是内存扫描（实测 4–16ms）
let poolIndex = null
function getIndex() {
  if (poolIndex) return poolIndex
  const p = path.join(dataDir(), 'pool_index.json')
  try {
    poolIndex = JSON.parse(fs.readFileSync(p, 'utf8'))
    console.log(`[search] 索引载入 ${poolIndex.length} 条`)
  } catch (e) {
    console.error('[search] 索引缺失（先跑 node scripts/collect.mjs）:', e.message)
    poolIndex = []
  }
  return poolIndex
}

function reloadIndex() {
  poolIndex = null
  return getIndex()
}

/**
 * 真·刷新：跑一次采集脚本，跑完再读新数据。
 *
 * 用 Electron 自己的二进制 + ELECTRON_RUN_AS_NODE=1 当 Node 跑，
 * 这样打包后不依赖外部 Python/node —— 双击 exe 就能采集。
 * fast 模式只刷 trending（~20s），元数据继承上一轮。
 */
let collecting = false
let lastCollectAt = 0
let nextCollectAt = 0

function runCollect(opts = {}) {
  if (collecting) return Promise.resolve({ ok: false, reason: 'busy' })
  collecting = true
  const script = app.isPackaged
    ? path.join(process.resourcesPath, 'scripts', 'collect.mjs')
    : path.join(ROOT, 'scripts', 'collect.mjs')
  const argv = [script, opts.full ? '--full' : '--fast']
  if (opts.engine) argv.push('--engine', opts.engine)

  return new Promise((resolve) => {
    let log = ''
    let child
    try {
      child = require('node:child_process').spawn(process.execPath, argv, {
        cwd: app.isPackaged ? process.resourcesPath : ROOT,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          FIG_DATA_DIR: dataDir(),
        },
        windowsHide: true,
      })
    } catch (e) {
      collecting = false
      return resolve({ ok: false, reason: e.message })
    }
    child.stdout.on('data', (b) => { log = (log + b.toString()).slice(-4000) })
    child.stderr.on('data', (b) => { log = (log + b.toString()).slice(-4000) })
    child.on('error', (e) => {
      collecting = false
      resolve({ ok: false, reason: e.message, log })
    })
    child.on('exit', (code) => {
      collecting = false
      lastCollectAt = Date.now()
      nextCollectAt = lastCollectAt + REFRESH_MINUTES * 60000
      writeSettings({ lastCollectAt })
      bootLog(`collect exit=${code} ${log.split('\n').filter(Boolean).slice(-3).join(' | ')}`)
      if (code === 0) {
        reloadIndex()
        if (win && !win.isDestroyed()) win.webContents.send('board:changed')
        resolve({ ok: true, log })
      } else {
        resolve({ ok: false, reason: `exit ${code}`, log })
      }
    })
  })
}

/** 定时器：每 REFRESH_MINUTES 分钟一轮；启动时若数据太旧立刻补一轮 */
let refreshTimer = null
function startScheduler() {
  if (process.env.FIG_NO_SCHED) { bootLog('scheduler 被 FIG_NO_SCHED 禁用'); return }
  nextCollectAt = (readSettings().lastCollectAt || 0) + REFRESH_MINUTES * 60000
  const overdue = Date.now() - (readSettings().lastCollectAt || 0) > REFRESH_MINUTES * 60000
  if (overdue) {
    // 没有 pool_raw 说明从没抓过，才需要全量；否则 fast 就够（20–40s）
    const neverFetched = !fs.existsSync(path.join(dataDir(), 'pool_raw.json'))
    console.log(`[sched] 数据过期，启动后补一轮（${neverFetched ? 'full' : 'fast'}）`)
    setTimeout(() => {
      runCollect({ full: neverFetched }).then(() => trayRebuild?.())
    }, 6000)
  }
  refreshTimer = setInterval(() => {
    if (collecting) return
    runCollect({ full: false }).then(() => trayRebuild?.())
  }, REFRESH_MINUTES * 60000)
}

function nextRunLabel() {
  if (!nextCollectAt || nextCollectAt < Date.now()) return '即将刷新'
  const d = new Date(nextCollectAt)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} 刷新`
}

/** 开机自启：只在打包版可用（dev 下写进去的是 electron.exe 路径，没意义） */
const AUTOSTART_ARGS = ['--hidden']
function autostartState() {
  if (!app.isPackaged) return { supported: false, enabled: false }
  try {
    const s = app.getLoginItemSettings({ args: AUTOSTART_ARGS })
    return { supported: true, enabled: !!s.openAtLogin }
  } catch {
    return { supported: true, enabled: false, error: true }
  }
}
function setAutostart(on) {
  if (!app.isPackaged) return autostartState()
  app.setLoginItemSettings({ openAtLogin: !!on, args: AUTOSTART_ARGS })
  return autostartState()
}

/** 后台增量翻译：启动 90 秒后跑一轮 60 秒，之后每小时一次，把中文覆盖慢慢补到 100% */
let i18nRunning = false
let i18nTimer = null

function runI18nBatch(seconds = Number(process.env.FIG_I18N_SECONDS) || 60) {
  if (i18nRunning || collecting) {
    bootLog(`i18n skipped (${i18nRunning ? 'already-running' : 'collecting'})`)
    return Promise.resolve({ skipped: true })
  }
  i18nRunning = true
  const script = app.isPackaged
    ? path.join(process.resourcesPath, 'scripts', 'translate-batch.mjs')
    : path.join(ROOT, 'scripts', 'translate-batch.mjs')
  return new Promise((resolve) => {
    let out = ''
    let child
    try {
      child = require('node:child_process').spawn(process.execPath, [script, '--seconds', String(seconds)], {
        cwd: app.isPackaged ? process.resourcesPath : ROOT,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', FIG_DATA_DIR: dataDir() },
        windowsHide: true,
      })
    } catch {
      i18nRunning = false
      return resolve({ ok: false })
    }
    child.stdout.on('data', (b) => { out += b })
    child.stderr.on('data', (b) => { out += b })
    child.on('error', () => { i18nRunning = false; resolve({ ok: false }) })
    child.on('exit', (code) => {
      i18nRunning = false
      const last = out.trim().split('\n').pop() || ''
      bootLog(`i18n exit=${code} ${last.slice(0, 200)}`)
      if (code === 0) reloadIndex()
      resolve({ ok: code === 0, out })
    })
  })
}

function startI18nWatch() {
  const delay = Number(process.env.FIG_I18N_DELAY) || 90 * 1000
  setTimeout(() => { runI18nBatch() }, delay)
  i18nTimer = setInterval(() => { runI18nBatch() }, 60 * 60 * 1000)
}

/** 更新检查：启动 20s 后一次，之后每 12 小时 */
let updateState = { ok: false, reason: 'pending' }
let updateTimer = null

function readRepoSlug() {
  // 优先读 userData/update.json，用户改这一行就能用，不用重新打包
  try {
    const txt = fs.readFileSync(path.join(app.getPath('userData'), 'update.json'), 'utf8').replace(/^\uFEFF/, '')
    const cfg = JSON.parse(txt)
    if (cfg && typeof cfg.repo === 'string' && cfg.repo.includes('/')) return cfg.repo.trim()
  } catch {}
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'))
    const r = pkg.repository
    const raw = typeof r === 'string' ? r : (r?.url || '')
    return String(raw).replace(/^github:/, '').replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '')
  } catch {
    return ''
  }
}

async function runUpdateCheck() {
  updateState = await checkForUpdate(app.getVersion(), readRepoSlug())
  bootLog(`update: ${JSON.stringify(updateState).slice(0, 200)}`)
  trayRebuild?.()
  return updateState
}

function startUpdateWatch() {
  setTimeout(() => { runUpdateCheck() }, 20000)
  updateTimer = setInterval(() => { runUpdateCheck() }, 12 * 3600 * 1000)
}

function createTray() {
  const img = fs.existsSync(ICON_FILE) ? nativeImage.createFromPath(ICON_FILE) : null
  if (!img || img.isEmpty()) {
    console.warn('[tray] 缺少 assets/tray.png —— 先跑 pnpm icon，托盘已跳过')
    return () => {}
  }
  tray = new Tray(img)
  tray.setToolTip('find-in-GitHub · 今日十荐')

  const rebuild = () => {
    const auto = autostartState()
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: win?.isVisible() ? '收起面板' : '显示面板', click: toggleWindow },
      { label: `${HOTKEY} 唤起`, enabled: false },
      { type: 'separator' },
      {
        label: collecting ? '采集中…' : `立即刷新（每 ${REFRESH_MINUTES} 分钟自动）`,
        enabled: !collecting,
        click: () => { runCollect({ full: false }).finally(rebuild) },
      },
      { label: `下次：${nextRunLabel()}`, enabled: false },
      {
        label: '强制全量重抓',
        enabled: !collecting,
        click: () => { runCollect({ full: true }).finally(rebuild) },
      },
      { label: '打开数据文件夹', click: () => shell.openPath(dataDir()) },
      { type: 'separator' },
      updateState.newer
        ? { label: `有新版本 v${updateState.latest}，去下载`, click: () => shell.openExternal(updateState.url) }
        : {
            label: updateState.ok
              ? `已是最新（v${app.getVersion()}）`
              : updateState.reason === 'not-configured'
                ? '检查更新（未配置更新源）'
                : '检查更新',
            enabled: updateState.reason === 'not-configured' ? false : true,
            click: () => { runUpdateCheck().catch(() => {}) },
          },
      { type: 'separator' },
      {
        label: '窗口置顶',
        type: 'checkbox',
        checked: !!prefs.alwaysOnTop,
        click: (item) => setPrefs({ alwaysOnTop: item.checked }),
      },
      {
        label: '鼠标离开自动收起',
        type: 'checkbox',
        checked: !!prefs.autoHide,
        click: (item) => setPrefs({ autoHide: item.checked }),
      },
      { type: 'separator' },
      {
        label: auto.supported
          ? `开机自启${auto.enabled ? '（已启用）' : ''}`
          : '开机自启（打包版可用）',
        type: 'checkbox',
        checked: auto.enabled,
        enabled: auto.supported,
        click: (item) => {
          setAutostart(item.checked)
          bootLog(`autostart -> ${item.checked} ${JSON.stringify(autostartState())}`)
          rebuild()
        },
      },
      { label: '退出', click: () => { app.isQuitting = true; app.quit() } },
    ]))
  }
  rebuild()

  tray.on('click', toggleWindow)
  tray.on('right-click', () => tray.popUpContextMenu())
  trayRebuild = rebuild
  return rebuild
}

function registerIpc() {
  ipcMain.handle('board:load', () => readBoard())
  ipcMain.handle('board:refresh', () => readBoard())
  ipcMain.handle('board:collect', async () => {
    const res = await runCollect()
    return { ...res, board: res.ok ? readBoard() : null }
  })
  ipcMain.handle('prefs:get', () => prefs)
  ipcMain.handle('prefs:set', (_e, patch) => setPrefs(patch || {}))
  ipcMain.handle('search:query', async (_e, { text, sort, limit } = {}) => {
    const t0 = Date.now()
    try {
      const res = await runSearch(getIndex(), { text, sort, limit: limit || 60 })
      return { ...res, elapsed: Date.now() - t0 }
    } catch (e) {
      console.error('[search] 失败:', e)
      return { items: [], meta: { error: String(e.message || e) }, elapsed: Date.now() - t0 }
    }
  })
  ipcMain.handle('win:collapse', () => collapse())
  ipcMain.handle('win:expand', () => expand())
  ipcMain.handle('shell:open', (_e, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url)
  })
  ipcMain.handle('clip:write', (_e, text) => {
    if (typeof text === 'string') clipboard.writeText(text)
  })
  ipcMain.handle('win:hide', () => win && !win.isDestroyed() && win.hide())
}

if (!app.requestSingleInstanceLock()) {
  bootLog('单实例锁失败，退出')
  app.quit()
} else {
  bootLog('单实例锁 OK')
  app.on('second-instance', () => { if (win) { win.show(); win.focus() } })

  app.whenReady().then(() => {
    // 自检：只验证"写注册表 → 读回 → 恢复"这条链，跑完立刻退出
    if (process.argv.includes('--test-autostart')) {
      const before = autostartState()
      setAutostart(true)
      const after = autostartState()
      if (process.env.FIG_AUTOSTART_RESET) setAutostart(false)
      const line = `autostart: packed=${app.isPackaged} before=${JSON.stringify(before)} after=${JSON.stringify(after)}`
      bootLog(line)
      console.log(line)
      app.quit()
      return
    }
    bootLog(`ready packaged=${app.isPackaged} resources=${process.resourcesPath}`)
    try {
      ensureSeed()
      bootLog('seed ok')
      registerIpc()
      initSearchCache(path.join(dataDir(), 'search_i18n.json'))
      bootLog('ipc+search ok')
      // 阅读窗口复用同一份翻译缓存：这里翻过的段落，采集侧也不会再请求
      reader.initCache(path.join(dataDir(), 'i18n.json'))
      reader.registerReaderIpc()
      bootLog('reader ok')
      createWindow()
      bootLog('window ok')
      createTray()
      bootLog('tray ok')
      startScheduler()
      bootLog('scheduler ok')
      startUpdateWatch()
      bootLog('update watch ok')
      startI18nWatch()
      bootLog('i18n watch ok')
    } catch (e) {
      bootLog(`ready 阶段异常: ${e && e.stack || e}`)
    }

    const ok = globalShortcut.register(HOTKEY, toggleWindow)
    if (!ok) console.warn(`[hotkey] ${HOTKEY} 注册失败（可能被别的应用占用）`)

    app.on('activate', () => { if (!win) createWindow() })
  })

  // 常驻应用：关掉面板不等于退出，托盘还在（订阅了但不 quit 就不会退）
  app.on('window-all-closed', () => {})

  app.on('will-quit', () => globalShortcut.unregisterAll())
}
