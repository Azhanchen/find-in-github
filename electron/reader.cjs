'use strict'
/**
 * 内置阅读器 + 页面翻译（沉浸式翻译那套做法）
 *
 * 不是"把 GitHub 简介翻成中文"，而是把仓库页面整页做双语对照：
 *   ① 内嵌 BrowserWindow 加载 github.com/{repo}（不跳外部浏览器）
 *   ② 注入脚本收集正文文本块，给每块打 data-fig 标记
 *   ③ 主进程批量翻译（复用 i18n 磁盘缓存，二次打开秒出）
 *   ④ 注入脚本把译文插到原文下方，右下角浮一个小工具栏可切「双语/原文」
 *
 * 为什么翻译请求在主进程发：网页侧的 CSP 会拦跨域 fetch，主进程不受限。
 */
const { BrowserWindow, shell, ipcMain } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { mask, unmask, applyFixes } = require('./glossary.cjs')

const UA = 'Mozilla/5.0 (compatible; find-in-GitHub/0.1)'

// ------------------------------------------------------------------ 翻译缓存
let cacheFile = null
let cache = {}

function initCache(file) {
  cacheFile = file
  try {
    if (fs.existsSync(file)) cache = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    cache = {}
  }
}

let saveTimer = null
function scheduleSave() {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    if (!cacheFile) return
    try {
      const tmp = cacheFile + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify(cache))
      fs.renameSync(tmp, cacheFile)
    } catch {}
  }, 1500)
}

let rateLimited = false

async function translateOne(text) {
  if (!text) return ''
  if (cache[text] !== undefined) return cache[text]
  const { masked, terms } = mask(text)
  try {
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q='
      + encodeURIComponent(masked)
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(9000) })
    // 被限流时 Google 回 HTML（"We're sorry..."），不是 JSON
    const ct = res.headers.get('content-type') || ''
    if (!res.ok || !ct.includes('json')) { rateLimited = true; return '' }
    const j = await res.json()
    let zh = (j?.[0] || []).map((s) => s?.[0] ?? '').join('').trim()
    if (!zh) return ''
    zh = applyFixes(unmask(zh, terms))
    cache[text] = zh
    scheduleSave()
    return zh
  } catch {
    return ''
  }
}

async function translateAll(texts, concurrency = 8) {
  const out = new Array(texts.length).fill('')
  rateLimited = false
  let i = 0
  const workers = Array.from({ length: Math.min(concurrency, texts.length) }, async () => {
    while (i < texts.length) {
      if (rateLimited) return              // 一旦被限流就收手，别继续撞
      const k = i++
      out[k] = await translateOne(texts[k])
      await new Promise((r) => setTimeout(r, 60))
    }
  })
  await Promise.all(workers)
  return out
}

// ------------------------------------------------------------- 页面注入脚本
const EXTRACT_JS = `(() => {
  // 只翻"人读的内容"：README 正文 + 侧栏 About。
  // 文件列表是 <table>，翻译它会把布局撑乱，所以整块排除。
  const sel = [
    'article.markdown-body h1', 'article.markdown-body h2', 'article.markdown-body h3',
    'article.markdown-body h4', 'article.markdown-body p', 'article.markdown-body li',
    'article.markdown-body blockquote',
    '.BorderGrid-cell > p'
  ].join(',')
  const seen = new Set()
  const blocks = []
  for (const el of Array.from(document.querySelectorAll(sel))) {
    if (el.closest('nav, header, footer, pre, code, table, .fig-toolbar')) continue
    // 只要有子块就跳过，避免父块把子块文字重复翻一遍
    if (el.querySelector('p, li, h1, h2, h3, h4, pre, table')) continue
    const t = (el.textContent || '').replace(/\\s+/g, ' ').trim()
    if (t.length < 12 || t.length > 1200) continue
    if (/^https?:\\/\\//.test(t)) continue
    if (seen.has(t)) continue
    seen.add(t)
    el.setAttribute('data-fig', String(blocks.length))
    blocks.push(t)
    if (blocks.length >= 120) break
  }
  return blocks
})()`

const INJECT_CSS = `(() => {
  if (document.getElementById('fig-style')) return true
  const s = document.createElement('style')
  s.id = 'fig-style'
  s.textContent = \`
    [data-fig-zh] { display:block; margin:.35em 0 .6em; padding-left:.55em;
      border-left:2px solid #5ce1a0; color:#3d4450; font-size:.95em; line-height:1.65;
      font-family: "PingFang SC","Microsoft YaHei",system-ui,sans-serif; }
    html.fig-original [data-fig-zh] { display:none !important; }
    #fig-toolbar { position:fixed; right:18px; bottom:18px; z-index:2147483647;
      display:flex; gap:6px; align-items:center; padding:7px 9px; border-radius:10px;
      background:rgba(16,20,26,.92); box-shadow:0 8px 28px rgba(0,0,0,.35);
      font:12px/1 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif; color:#dfe6ef;
      backdrop-filter:blur(8px); }
    #fig-toolbar button { border:0; border-radius:6px; padding:5px 9px; cursor:pointer;
      background:rgba(255,255,255,.09); color:#dfe6ef; font:inherit; }
    #fig-toolbar button:hover { background:rgba(92,225,160,.22); color:#5ce1a0; }
    #fig-toolbar .on { background:rgba(92,225,160,.22); color:#5ce1a0; }
    #fig-toolbar .st { color:#7f8b9b; font-size:11px; padding:0 4px; }
  \`
  document.documentElement.appendChild(s)
  return true
})()`

function injectToolbar(translated, total) {
  return `(() => {
    document.getElementById('fig-toolbar')?.remove()
    const bar = document.createElement('div')
    bar.id = 'fig-toolbar'
    bar.innerHTML = '<span class="st">译 ' + ${translated} + '/' + ${total} + '</span>'
      + '<button id="fig-toggle" class="on">双语</button>'
      + '<button id="fig-again">重译</button>'
    document.documentElement.appendChild(bar)
    const toggle = bar.querySelector('#fig-toggle')
    toggle.onclick = () => {
      const on = document.documentElement.classList.toggle('fig-original')
      toggle.textContent = on ? '原文' : '双语'
      toggle.classList.toggle('on', !on)
    }
    bar.querySelector('#fig-again').onclick = () => location.reload()
    return true
  })()`
}

function fillTranslations(texts, zhList) {
  const payload = JSON.stringify({ texts, zh: zhList })
  // 用「文本内容」而不是 data 属性定位：GitHub 的 README 是 React 渲染，
  // 我们打上去的 data-fig 会被重渲染冲掉，但文本还在。
  return `(() => {
    const { texts, zh } = ${payload}
    const SEL = ['article.markdown-body h1','article.markdown-body h2','article.markdown-body h3',
      'article.markdown-body h4','article.markdown-body p','article.markdown-body li',
      'article.markdown-body blockquote','.BorderGrid-cell > p'].join(',')
    const map = new Map()
    for (let i = 0; i < texts.length; i++) if (zh[i]) map.set(texts[i], zh[i])
    let n = 0
    for (const el of Array.from(document.querySelectorAll(SEL))) {
      if (el.closest('nav, header, footer, pre, code, table, .fig-toolbar')) continue
      if (el.querySelector('p, li, h1, h2, h3, h4, pre, table')) continue
      const t = (el.textContent || '').replace(/\\s+/g, ' ').trim()
      const z = map.get(t)
      if (!z) continue
      if (el.nextElementSibling && el.nextElementSibling.hasAttribute('data-fig-zh')) continue
      const d = document.createElement('div')
      d.setAttribute('data-fig-zh', '')
      d.textContent = z
      el.insertAdjacentElement('afterend', d)
      n++
    }
    return n
  })()`
}

// ------------------------------------------------------------------ 阅读窗口
let readerWin = null
let translating = false

function openReader(url, opts = {}) {
  if (readerWin && !readerWin.isDestroyed()) {
    readerWin.loadURL(url)
    readerWin.show()
    readerWin.focus()
    return
  }
  readerWin = new BrowserWindow({
    width: 980,
    height: 840,
    minWidth: 640,
    minHeight: 480,
    show: false,
    backgroundColor: '#ffffff',
    title: '阅读 · find-in-GitHub',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  readerWin.once('ready-to-show', () => readerWin.show())
  readerWin.on('closed', () => { readerWin = null })

  // 外链还是走系统浏览器，避免在阅读窗口里无限跳
  readerWin.webContents.setWindowOpenHandler(({ url: u }) => {
    if (!u.startsWith('https://github.com/')) shell.openExternal(u)
    return { action: 'deny' }
  })

  readerWin.loadURL(url)
  if (opts.translate !== false) {
    readerWin.webContents.once('did-finish-load', () => {
      translatePage(readerWin).catch((e) => console.error('[reader] 翻译失败', e))
    })
  }
  return readerWin
}

async function translatePage(win) {
  if (!win || win.isDestroyed() || translating) return { ok: false, reason: 'busy' }
  translating = true
  const t0 = Date.now()
  try {
    // GitHub 的 README 是客户端渲染的：did-finish-load 时正文往往还是骨架，
    // 直接提取会翻到一屏"文件列表 + 侧栏"。等正文稳定再动手。
    let ready = false
    for (let i = 0; i < 40; i++) {
      ready = await win.webContents
        .executeJavaScript(`!!document.querySelector('article.markdown-body')`)
        .catch(() => false)
      if (ready) break
      await new Promise((r) => setTimeout(r, 250))
    }
    if (ready) await new Promise((r) => setTimeout(r, 1000))   // 让正文把首屏块渲染完

    await win.webContents.executeJavaScript(INJECT_CSS)
    const texts = await win.webContents.executeJavaScript(EXTRACT_JS)
    if (!Array.isArray(texts) || !texts.length) {
      translating = false
      return { ok: false, reason: 'no-blocks' }
    }
    const zh = await translateAll(texts, 8)
    const inserted = await win.webContents.executeJavaScript(fillTranslations(texts, zh))
    const filled = zh.filter(Boolean).length
    await win.webContents.executeJavaScript(injectToolbar(inserted || 0, texts.length))
    const ms = Date.now() - t0
    console.log(`[reader] 提取 ${texts.length} 块 · 译成 ${filled} · 插入 ${inserted} · ${ms}ms`)
    // 自检钩子：翻译完截一张图再退出（用于验证/文档）
    if (process.env.FIG_READER_SHOT) {
      setTimeout(async () => {
        try {
          // 锚点滚动比 window.scrollTo 可靠（GitHub 的滚动容器不是 window）
          if (process.env.FIG_READER_ANCHOR) {
            await win.webContents.executeJavaScript(
              `(() => { const el = document.getElementById('readme') || document.querySelector('.markdown-body'); el && el.scrollIntoView(); return true })()`,
            )
            await new Promise((r) => setTimeout(r, 900))
          }
          const img = await win.webContents.capturePage()
          fs.writeFileSync(process.env.FIG_READER_SHOT, img.toPNG())
          console.log('[reader] shot saved')
        } catch (e) {
          console.error('[reader] shot failed', e.message)
        } finally {
          require('electron').app.quit()
        }
      }, 1200)
    }
    return { ok: true, translated: filled, total: texts.length, ms }
  } catch (e) {
    console.error('[reader] 异常', e)
    return { ok: false, reason: String(e.message || e) }
  } finally {
    translating = false
  }
}

// ------------------------------------------------------------- README 抓取
/** 常见的中文 README 文件名，按优先级探测 */
const ZH_NAMES = [
  'README.zh-CN.md', 'README.zh_CN.md', 'README.zh-cn.md', 'README_zh.md',
  'README.zh.md', 'README-cn.md', 'README_CN.md', 'README.zh-Hans.md', 'readme.zh-CN.md',
]
const EN_NAMES = ['README.md', 'readme.md', 'Readme.md', 'README.MD', 'README.rst']

const readmeCache = new Map()   // repo -> { markdown, lang, path, ts }

async function headOk(url) {
  try {
    const r = await fetch(url, {
      method: 'HEAD',
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(7000),
    })
    return r.ok
  } catch {
    return false
  }
}

async function getRaw(repo, file) {
  try {
    const r = await fetch(`https://raw.githubusercontent.com/${repo}/HEAD/${file}`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(12000),
    })
    if (!r.ok) return ''
    return await r.text()
  } catch {
    return ''
  }
}

/**
 * 取 README：中文版优先，但没有就退英文。
 *
 * 串行探测 14 个文件名要 3–5 秒（每次 HEAD 几百毫秒），所以并行：
 * 一边拉 README.md（最常见），一边探测几个中文名，谁先有用谁。
 */
async function fetchReadme(repo, { force = false } = {}) {
  const hit = readmeCache.get(repo)
  if (!force && hit && Date.now() - hit.ts < 10 * 60 * 1000) return hit

  const zhCandidates = ZH_NAMES.slice(0, 5)
  const [zhFound, enText] = await Promise.all([
    Promise.all(
      zhCandidates.map((f) =>
        headOk(`https://raw.githubusercontent.com/${repo}/HEAD/${f}`).then((ok) => (ok ? f : '')),
      ),
    ),
    getRaw(repo, 'README.md'),
  ])

  let markdown = ''
  let path = ''
  let lang = 'en'

  const zhFile = zhFound.find(Boolean)
  if (zhFile) {
    const t = await getRaw(repo, zhFile)
    if (t) { markdown = t; path = zhFile; lang = 'zh' }
  }
  if (!markdown && enText) { markdown = enText; path = 'README.md' }
  // 兜底：README.md 也没有时，逐个试其它大小写/后缀
  if (!markdown) {
    for (const f of EN_NAMES.slice(1)) {
      const t = await getRaw(repo, f)
      if (t) { markdown = t; path = f; break }
    }
  }

  const out = { repo, ok: !!markdown, markdown, path, lang, ts: Date.now(), bytes: markdown.length }
  if (out.ok) readmeCache.set(repo, out)
  return out
}

/**
 * 批量翻译（面板内的 README 预览也用这个）。
 * 复用同一份 i18n 磁盘缓存：同一个段落只翻一次。
 */
async function translateTexts(texts) {
  const list = Array.isArray(texts) ? texts.filter((t) => typeof t === 'string' && t.trim()) : []
  if (!list.length) return []
  return translateAll(list, 8)
}

function registerReaderIpc() {
  ipcMain.handle('reader:open', (_e, url, opts) => {
    if (typeof url !== 'string' || !/^https?:\/\/github\.com\//i.test(url)) return { ok: false }
    openReader(url, opts || {})
    return { ok: true }
  })
  ipcMain.handle('reader:translate', () => {
    if (!readerWin || readerWin.isDestroyed()) return { ok: false, reason: 'no-window' }
    return translatePage(readerWin)
  })
  ipcMain.handle('readme:get', async (_e, repo, opts) => {
    if (typeof repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return { ok: false, reason: 'bad-repo' }
    return fetchReadme(repo, opts || {})
  })
  ipcMain.handle('translate:texts', (_e, texts) => translateTexts(texts))
}

module.exports = { registerReaderIpc, initCache, openReader, translatePage, fetchReadme, translateTexts }
