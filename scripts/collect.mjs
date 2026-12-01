#!/usr/bin/env node
/**
 * find-in-GitHub 采集器（Node 版，可打包进 exe，不依赖 Python）
 *
 * 一轮做的事：
 *   ① GitHub Trending（HTML）        → 当日新增 ★（唯一免费的增速口）
 *   ② 15 份 curated 榜单（README）   → 榜单共识 + 仓库简介
 *   ③ Search API 按 topic 批量补元数据 → stars / license / pushed / topics
 *   ④ 翻译（中文）                    → title_zh / desc_zh，带磁盘缓存
 *   ⑤ 产出三个文件：
 *        data/pool_raw.json    原始池（供 --offline）
 *        data/pool_index.json  16k 条检索索引（带中文）
 *        data/today.json       面板直接消费的双榜
 *
 * 用法：
 *   node scripts/collect.mjs            # 自动：curated 缓存 6h 内走 fast
 *   node scripts/collect.mjs --full     # 全部重抓
 *   node scripts/collect.mjs --fast     # 只刷 trending + 2 个 topic，复用 curated
 *   node scripts/collect.mjs --engine scrapling   # 用 scrapling CLI 抓页面
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
// 开发时 glossary 在 electron/，打包后会被复制到 scripts/ 同目录
let glossary
try { glossary = require('./glossary.cjs') } catch { glossary = require('../electron/glossary.cjs') }
const { mask, unmask, applyFixes } = glossary

const ROOT = path.resolve(import.meta.dirname, '..')
const DATA = process.env.FIG_DATA_DIR ? path.resolve(process.env.FIG_DATA_DIR) : path.join(ROOT, 'data')
fs.mkdirSync(DATA, { recursive: true })

const UA = 'Mozilla/5.0 (compatible; find-in-GitHub/0.1; +https://github.com)'
const GH_API = 'https://api.github.com'

const CURATED = [
  ['punkpeye/awesome-mcp-servers', 'mcp', 1.0],
  ['punkpeye/awesome-remote-mcp-servers', 'mcp', 0.8],
  ['appcypher/awesome-mcp-servers', 'mcp', 0.8],
  ['wong2/awesome-mcp-servers', 'mcp', 0.8],
  ['yzfly/Awesome-MCP-ZH', 'mcp', 0.8],
  ['chatmcp/mcpso', 'mcp', 0.6],
  ['Chat2AnyLLM/awesome-claude-skills', 'skills', 1.0],
  ['VoltAgent/awesome-agent-skills', 'skills', 1.0],
  ['travisvn/awesome-claude-skills', 'skills', 0.8],
  ['BehiSecc/awesome-claude-skills', 'skills', 0.6],
  ['sickn33/agentic-awesome-skills', 'skills', 0.8],
  ['hesreallyhim/awesome-claude-code', 'skills', 0.8],
  ['libukai/awesome-agent-skills', 'skills', 0.6],
  ['github/awesome-copilot', 'skills', 0.6],
  ['punkpeye/awesome-mcp-clients', 'mcp', 0.4],
]

const TOPIC_QUERIES = [
  ['mcp', 'topic:mcp-server stars:>30'],
  ['mcp', 'mcp server in:name stars:>200'],
  ['skills', 'topic:agent-skills stars:>20'],
  ['skills', 'topic:claude-skills stars:>20'],
  ['skills', '"claude code" skill in:name stars:>100'],
  ['skills', 'topic:claude-code plugin stars:>50'],
]

const INTEREST = ['mcp', 'skill', 'agent', 'claude', 'codex', 'gemini', 'cursor', 'opencode',
  'llm', 'rag', 'prompt', 'workflow', 'automation', 'desktop', 'widget',
  'tauri', 'electron', 'sidebar', 'trending', 'awesome', 'registry']

const WEIGHTS = {
  quality: { stars: 35, growth: 10, curated: 30, fresh: 10, health: 5, interest: 10 },
  trend: { stars: 15, growth: 40, curated: 15, fresh: 10, health: 5, interest: 15 },
}

const DENY = new Set(['user-attachments', 'sponsors', 'features', 'topics', 'marketplace', 'orgs',
  'apps', 'collections', 'trending', 'settings', 'about', 'login', 'join', 'explore', 'readme', 'site', 'raw'])

const DAY = 86400000
const log = (...a) => console.log(...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x))

// ------------------------------------------------------------------ 引擎
let ENGINE = 'node'
const SCRAPLING = process.env.SCRAPLING_BIN || 'scrapling'

function run(cmd, args, timeout = 90000) {
  return new Promise((resolve) => {
    const c = spawn(cmd, args, { shell: process.platform === 'win32', windowsHide: true })
    let out = ''
    const t = setTimeout(() => { try { c.kill() } catch {} }, timeout)
    c.stdout.on('data', (b) => { out += b })
    c.stderr.on('data', (b) => { out += b })
    c.on('error', () => { clearTimeout(t); resolve({ code: -1, out }) })
    c.on('exit', (code) => { clearTimeout(t); resolve({ code, out }) })
  })
}

async function httpText(url, { timeout = 30000, retries = 2, headers = {} } = {}) {
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', ...headers },
        signal: AbortSignal.timeout(timeout),
      })
      if (res.status === 403 || res.status === 429) {
        if (i < retries) { await sleep(8000 * (i + 1)); continue }
        return null
      }
      if (!res.ok) return null
      return await res.text()
    } catch {
      if (i < retries) await sleep(1500 * (i + 1))
    }
  }
  return null
}

/** 抓一个 HTML 页面：scrapling（TLS 指纹/可绕 Cloudflare）或内置 fetch */
async function fetchPage(url) {
  if (ENGINE === 'scrapling') {
    const tmp = path.join(os.tmpdir(), `fig-${Date.now()}-${Math.random().toString(36).slice(2)}.html`)
    const r = await run(SCRAPLING, ['extract', 'get', url, tmp, '--ai-targeted', '--timeout', '40'])
    try {
      if (r.code === 0 && fs.existsSync(tmp)) return fs.readFileSync(tmp, 'utf8')
    } finally {
      try { fs.rmSync(tmp, { force: true }) } catch {}
    }
    log('  ! scrapling 失败，回退内置 fetch')
  }
  return httpText(url)
}

// ------------------------------------------------------------- trending
const RE_REPO = /<h2 class="h3 lh-condensed">\s*<a[^>]*?href="\/([^"/]+)\/([^"/]+)"/s
// class 串不能写死：GitHub 给不同仓库的 <p> 加了不同后缀，写死会整块漏解析
const RE_DESC = /<p class="col-9[^"]*">\s*([\s\S]*?)\s*<\/p>/
const RE_LANG = /itemprop="programmingLanguage">([^<]+)</
const RE_TODAY = /([\d,]+)\s+stars\s+today/

const toNum = (s) => (s ? Number(String(s).replace(/,/g, '')) || 0 : null)

async function parseTrending(since) {
  const html = await fetchPage(`https://github.com/trending?since=${since}`)
  if (!html) return []
  const rows = []
  for (const block of html.split('<article class="Box-row">').slice(1)) {
    const seg = block.split('</article>')[0]
    const m = seg.match(RE_REPO)
    if (!m) continue
    const [, owner, name] = m
    const repo = `${owner}/${name}`
    const d = seg.match(RE_DESC)
    const lang = seg.match(RE_LANG)
    const t = seg.match(RE_TODAY)
    const starRe = new RegExp(`href="/${owner}/${name}/stargazers"[^>]*>([\\s\\S]*?)</a>`)
    const sm = seg.match(starRe)
    const stars = sm ? toNum(sm[1].replace(/<[^>]+>/g, '').trim()) : null
    rows.push({
      repo,
      url: `https://github.com/${repo}`,
      desc: d
        ? d[1].replace(/<[^>]+>/g, '')
            .replace(/&amp;/g, '&').replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
            .trim()
        : '',
      lang: lang ? lang[1].trim() : null,
      stars,
      stars_today: t ? toNum(t[1]) : null,
      since,
      source: 'trending',
      desc_rank: 2,
    })
  }
  return rows
}

// -------------------------------------------------------------- curated
const RE_LINK = /github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/g
const RE_TABLE = /^\|\s*\[([^\]]+)\]\((?:https?:\/\/)?github\.com\/([^)/]+)\/([^)/]+)\/?\)/
const BLACK = new Set(['main', 'master', 'dev', 'skills', 'skill', 'ok', 'mcp', 'active', 'yes', 'no', 'n/a'])

const cleanMd = (s) => s
  .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/<[^>]+>/g, '')
  .replace(/[*_`>]/g, '')
  .replace(/\s+/g, ' ')
  .trim()

function descScore(d) {
  const s = (d || '').trim()
  if (s.length < 12 || s.includes('|') || s.includes('✅') || s.includes('❌')) return 0
  if (BLACK.has(s.toLowerCase()) || /^[\d.\s/%-]+$/.test(s)) return 0
  if (s.startsWith('/') || s.toLowerCase().includes('.md') || s.toLowerCase().includes('blob/')) return 0
  const words = (s.match(/[A-Za-z]{2,}/g) || []).length
  return words < 3 ? 0 : Math.min(words, 14) + Math.min(s.length, 200) / 200
}

function inlineDesc(line, endIdx, isTable) {
  const tail = line.slice(endIdx)
  if (isTable) {
    const first = tail.replace(/^\|/, '').split('|')[0]
    const c = cleanMd(first)
    return descScore(c) > 0 ? c.slice(0, 200) : ''
  }
  let t = cleanMd(tail)
  t = t.replace(/^[)\s]*[-–—:|·]+\s*/, '')
  t = t.replace(/^[^\w\u4e00-\u9fff]+/, '').trim()
  if (t.startsWith('/') || t.slice(0, 40).includes('blob/') || t.slice(0, 40).toLowerCase().includes('.md')) return ''
  return t.slice(0, 200)
}

async function fetchReadme(slug) {
  const main = await httpText(`https://raw.githubusercontent.com/${slug}/main/README.md`)
  if (main) return main
  return httpText(`https://raw.githubusercontent.com/${slug}/master/README.md`)
}

async function parseCuratedOne(slug, category, weight) {
  const text = await fetchReadme(slug)
  if (!text) { log(`  - ${slug}: README 拿不到，跳过`); return [] }
  const rows = []
  for (const line of text.split('\n')) {
    if (!line.includes('github.com/')) continue
    const isTable = RE_TABLE.test(line)
    const links = [...line.matchAll(RE_LINK)]
    if (!links.length) continue
    const desc = inlineDesc(line, links[0].index + links[0][0].length, isTable)
    for (const m of links) {
      const owner = m[1]
      const name = m[2].replace(/\.$/, '')
      if (DENY.has(owner.toLowerCase())) continue
      if (!name || ['blob', 'tree', 'issues', 'pulls', 'releases'].includes(name)) continue
      const repo = `${owner}/${name}`
      if (repo.toLowerCase() === slug.toLowerCase()) continue
      rows.push({ repo, slug, category, weight, desc })
    }
  }
  log(`  - ${slug}: +${rows.length}`)
  return rows
}

// --------------------------------------------------------------- search
async function enrichTopics(queries) {
  const rows = []
  for (const [category, q] of queries) {
    const data = await httpText(`${GH_API}/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=50`, {
      headers: { Accept: 'application/vnd.github+json' },
    })
    if (!data) { log(`  ! 搜索失败 ${q}`); await sleep(7000); continue }
    try {
      const j = JSON.parse(data)
      for (const it of j.items || []) {
        rows.push({
          repo: it.full_name,
          url: it.html_url,
          desc: it.description || '',
          lang: it.language,
          stars: it.stargazers_count,
          stars_today: null,
          topics: it.topics || [],
          archived: it.archived,
          license: it.license?.spdx_id || null,
          pushed: it.pushed_at,
          homepage: it.homepage || '',
          category,
          source: 'search',
          desc_rank: 2,
        })
      }
      log(`  - [${category}] ${q} → ${(j.items || []).length}`)
    } catch {}
    await sleep(7000) // 10 次/分钟硬限流
  }
  return rows
}

// ------------------------------------------------------------- 合并/评分
function mergeInto(pool, rows) {
  for (const r of rows) {
    const cur = pool[r.repo] || (pool[r.repo] = { repo: r.repo, curated_count: 0, curated_in: [], categories: new Set(), sources: [] })
    for (const [k, v] of Object.entries(r)) {
      if (k === 'categories') { (v || []).forEach((x) => cur.categories.add(x)); continue }
      if (k === 'desc_rank') continue
      if (k === 'desc') {
        const rank = r.desc_rank || 0
        if (v && (!cur.desc || rank > (cur.desc_rank || 0))) { cur.desc = v; cur.desc_rank = rank }
        continue
      }
      if (k === 'curated_count') { cur.curated_count = (cur.curated_count || 0) + (v || 0); continue }
      if (k === 'curated_in') { cur.curated_in.push(...(v || [])); continue }
      if (v === null || v === '' || v === undefined) { if (cur[k] !== undefined && cur[k] !== null) continue }
      cur[k] = v
    }
    if (r.source && !cur.sources.includes(r.source)) cur.sources.push(r.source)
    if (r.category) cur.categories.add(r.category)
  }
}

const daysSince = (iso) => (iso ? (Date.now() - Date.parse(iso)) / DAY : null)

// ------------------------------------------------------------ 7 日 star 增速
// 每天采样一次 star，攒够 7 天就能算出"日均增速"——比 trending 的当日值稳得多，
// 也能覆盖那些没上 trending 首页的仓库。
const HIST_FILE = path.join(DATA, 'star_history.json')
let history = {}
try { if (fs.existsSync(HIST_FILE)) history = JSON.parse(fs.readFileSync(HIST_FILE, 'utf8')) } catch { history = {} }

const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10)
const TODAY = dayKey(Date.now())

function velocity7(repo, stars) {
  if (!stars) return 0
  const cutoff = dayKey(Date.now() - 7 * DAY)
  const keys = Object.keys(history).filter((k) => k <= cutoff).sort()
  if (!keys.length) return 0
  const k = keys[keys.length - 1]
  const past = history[k]?.[repo]
  if (!past || stars <= past) return 0
  const days = Math.max(1, (Date.parse(TODAY) - Date.parse(k)) / DAY)
  return (stars - past) / days
}

function saveHistory(pool) {
  const snap = {}
  for (const r of Object.values(pool)) if (r.stars) snap[r.repo] = r.stars
  history[TODAY] = snap
  // 只留 14 天
  const keep = Object.keys(history).sort().slice(-14)
  const trimmed = {}
  for (const k of keep) trimmed[k] = history[k]
  history = trimmed
  try { fs.writeFileSync(HIST_FILE, JSON.stringify(history)) } catch {}
}

function scoreRepo(r, mode) {
  const stars = r.stars || 0
  const today = r.stars_today || 0
  // 当日值优先（trending 真实数据），没有就用 7 日均速兜底；两者量纲都是"每天新增"
  const vel = r.velocity7 || 0
  const growthBasis = Math.max(today, vel)
  const curated = r.curated_count || 0
  const d = daysSince(r.pushed)
  const raw = {
    stars: stars ? clamp(Math.log10(stars) / 5) : 0,
    growth: clamp(Math.log10(1 + growthBasis) / 2.3),
    curated: clamp(curated / 4),
    fresh: d == null ? 0 : d <= 7 ? 1 : d <= 30 ? 0.7 : d <= 90 ? 0.4 : d <= 365 ? 0.1 : 0,
    health: 0,
    interest: 0,
  }
  if (r.license && r.license !== 'NOASSERTION') raw.health += 0.5
  if (r.homepage) raw.health += 0.25
  if (!r.archived) raw.health += 0.25
  const text = `${r.repo} ${r.desc || ''} ${(r.topics || []).join(' ')}`.toLowerCase()
  raw.interest = clamp(INTEREST.filter((k) => text.includes(k)).length / 4)

  const W = WEIGHTS[mode]
  const parts = {}
  let total = 0
  for (const k of Object.keys(W)) { parts[k] = Math.round(raw[k] * W[k] * 10) / 10; total += parts[k] }
  return { score: Math.round(Math.min(total, 100) * 10) / 10, parts }
}

function classify(r) {
  const cats = new Set(r.categories || [])
  const text = `${r.repo} ${r.desc || ''} ${(r.topics || []).join(' ')}`.toLowerCase()
  if (text.includes('mcp') || text.includes('model context protocol')) cats.add('mcp')
  if (/\bskills?\b|claude-code|subagent|\bagents?\b/.test(text)) cats.add('skills')
  cats.add('general')
  return [...cats]
}

const explain = (r) => {
  const bits = []
  if (r.stars_today) bits.push(`今日 +${r.stars_today.toLocaleString('en-US')}★`)
  if (r.curated_count) bits.push(`被 ${new Set(r.curated_in || []).size} 份榜单收录`)
  if (r.stars) bits.push(`共 ${r.stars.toLocaleString('en-US')}★`)
  if (r.pushed) {
    const d = daysSince(r.pushed)
    if (d != null) bits.push(d >= 1 ? `${Math.floor(d)} 天前更新` : '今天更新')
  }
  if (r.license && r.license !== 'NOASSERTION') bits.push(r.license)
  return bits.slice(0, 4).join(' · ')
}

// ------------------------------------------------------------------ 翻译
const I18N_FILE = path.join(DATA, 'i18n.json')
let i18n = {}
try { if (fs.existsSync(I18N_FILE)) i18n = JSON.parse(fs.readFileSync(I18N_FILE, 'utf8')) } catch { i18n = {} }

function saveI18n() {
  try {
    const tmp = I18N_FILE + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(i18n))
    fs.renameSync(tmp, I18N_FILE)
  } catch {}
}

async function translateOne(text) {
  if (!text || text.length < 4) return ''
  if (i18n[text] !== undefined) return i18n[text]
  const { masked, terms } = mask(text)
  try {
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q=' + encodeURIComponent(masked)
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) })
    const ct = res.headers.get('content-type') || ''
    if (!res.ok || !ct.includes('json')) return ''
    const j = await res.json()
    let zh = (j?.[0] || []).map((s) => s?.[0] ?? '').join('').trim()
    if (!zh) return ''
    zh = applyFixes(unmask(zh, terms))
    i18n[text] = zh
    return zh
  } catch {
    return ''
  }
}

/**
 * 中文标题 + 正文严格互补切分。
 * 按字符硬截会把词劈开（"在申…" / "请前根据简历"），所以优先在冒号、句号处切。
 */
function splitZh(zh) {
  const s = (zh || '').trim()
  if (!s) return { title: '', body: '' }
  let m = s.match(/^(.{4,30}?)[：:]/)            // 「PM 技能市场：100 多种…」
  if (m) return { title: m[1].trim(), body: s.slice(m[0].length).trim() }
  m = s.match(/^(.{4,30}?)[。！？!?]/)
  if (m) return { title: m[1].trim(), body: s.slice(m[0].length).trim() }
  m = s.match(/^(.{10,30}?)[，,]/)               // 退一步：逗号
  if (m) return { title: m[1].trim(), body: s.slice(m[0].length).trim() }
  if (s.length <= 28) return { title: s, body: '' }
  // 兜底仍要切时，别把英文单词（PDF / MCP）劈成两半
  let cut = 28
  if (/[A-Za-z0-9]/.test(s[cut] || '')) {
    const tail = s.slice(0, cut).match(/[A-Za-z0-9]+$/)
    if (tail) cut -= tail[0].length
  }
  return { title: s.slice(0, cut) + '…', body: s.slice(cut).trim() }
}

async function withLimit(items, limit, fn) {
  const out = new Array(items.length)
  let i = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const k = i++
      out[k] = await fn(items[k], k)
    }
  })
  await Promise.all(workers)
  return out
}

async function translateBatch(texts, limit = 6) {
  const uniq = [...new Set(texts.filter((t) => t && t.length >= 4))]
  const todo = uniq.filter((t) => i18n[t] === undefined)
  if (!todo.length) return 0
  let ok = 0
  await withLimit(todo, limit, async (t) => {
    const zh = await translateOne(t)
    if (zh) ok++
  })
  saveI18n()
  return ok
}

// -------------------------------------------------------------------- 主流程
function parseArgs() {
  const a = process.argv.slice(2)
  const mode = a.includes('--full') ? 'full' : a.includes('--fast') ? 'fast' : 'auto'
  const engine = a.find((x) => x.startsWith('--engine='))?.split('=')[1]
    || (a.includes('--engine') ? a[a.indexOf('--engine') + 1] : null)
  return {
    mode,
    engine,
    offline: a.includes('--offline'),
    // --reindex：不抓网络，只用 pool_raw + 翻译缓存重建 today.json / pool_index.json
    reindex: a.includes('--reindex'),
  }
}

async function main() {
  const t0 = Date.now()
  const args = parseArgs()
  if (args.engine) ENGINE = args.engine
  log(`[collect] engine=${ENGINE} mode=${args.mode}`)

  const pool = {}
  const curatedCache = path.join(DATA, 'curated_cache.json')
  let curatedRows = null
  let curatedFresh = false
  try {
    if (fs.existsSync(curatedCache)) {
      const c = JSON.parse(fs.readFileSync(curatedCache, 'utf8'))
      curatedRows = c.rows
      curatedFresh = Date.now() - c.ts < 6 * 3600 * 1000
    }
  } catch {}

  const fast = args.mode === 'fast' || (args.mode === 'auto' && curatedFresh)

  // fast / reindex 以上一轮的池子为基底：
  // 只刷新 trending 的当日增速，保住 stars/license/pushed 这些慢变量，
  // 否则每轮丢掉 Search API 的元数据会让榜单分数剧烈跳动。
  const rawPath = path.join(DATA, 'pool_raw.json')
  if ((fast || args.reindex) && fs.existsSync(rawPath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(rawPath, 'utf8'))
      for (const [k, v] of Object.entries(prev)) {
        pool[k] = { ...v, categories: new Set(v.categories || []), curated_in: v.curated_in || [], sources: v.sources || [] }
      }
      log(`   继承上一轮池子 ${Object.keys(pool).length} 条`)
    } catch {}
  }
  if (args.reindex) {
    log('⏭  跳过抓取，只重建输出')
    return finish(pool, args, t0)
  }

  // ① trending
  log('① Trending')
  const tDaily = await parseTrending('daily')
  log(`   daily ${tDaily.length}`)
  mergeInto(pool, tDaily)
  if (!fast) {
    const tWeek = await parseTrending('weekly')
    log(`   weekly ${tWeek.length}`)
    mergeInto(pool, tWeek)
  }

  // ② curated（6 小时缓存）
  log('② curated 榜单')
  if (fast && curatedFresh && curatedRows && curatedRows[0]?.slug) {
    log(`   复用缓存（${Math.round((Date.now() - JSON.parse(fs.readFileSync(curatedCache, 'utf8')).ts) / 60000)} 分钟前）`)
  } else {
    curatedRows = []
    for (const [slug, cat, w] of CURATED) {
      const rows = await parseCuratedOne(slug, cat, w)
      curatedRows.push(...rows)
    }
    try { fs.writeFileSync(curatedCache, JSON.stringify({ ts: Date.now(), rows: curatedRows })) } catch {}
  }
  // 聚合到 repo → 榜单共识
  const agg = new Map()
  for (const r of curatedRows) {
    const e = agg.get(r.repo) || { count: 0, lists: [], desc: '', cats: new Set() }
    e.count += r.weight
    const tag = r.slug || r.category || 'list'
    if (!e.lists.includes(tag)) e.lists.push(tag)
    e.cats.add(r.category)
    if (r.desc && descScore(r.desc) > descScore(e.desc)) e.desc = r.desc
    agg.set(r.repo, e)
  }
  mergeInto(pool, [...agg.entries()].map(([repo, e]) => ({
    repo,
    curated_count: e.count,
    curated_in: e.lists,
    categories: [...e.cats],
    desc: e.desc,
    desc_rank: 1,
  })))
  log(`   汇总 ${agg.size} 个被收录仓库`)

  // ③ search 补元数据（只在 full 跑：6 次请求 + 限流间隔，~45s）
  if (!fast) {
    log('③ Search API')
    mergeInto(pool, await enrichTopics(TOPIC_QUERIES))
  } else {
    log('③ Search API 跳过（fast 模式继承上一轮元数据）')
  }

  const total = Object.keys(pool).length
  log(`   池子 ${total}`)
  return finish(pool, args, t0)
}

/** ④翻译 ⑤榜单 ⑥索引 —— 抓取之后的公共收尾，--reindex 也走这里 */
async function finish(pool, args, t0) {
  // ④ 翻译：高星优先，保证入榜的条目一定先被译到
  const preliminary = Object.values(pool)
    .filter((r) => r.desc && ((r.stars || 0) > 100 || (r.curated_count || 0) >= 1.0))
    .sort((a, b) => (b.stars || 0) - (a.stars || 0))
  const targets = [...new Set(preliminary.map((r) => r.desc))]
  log(`④ 翻译候选 ${targets.length} 条（缓存 ${Object.keys(i18n).length}）`)
  const translated = await translateBatch(targets.slice(0, 900), 8)
  log(`   新译 ${translated} 条`)

  const total = Object.keys(pool).length

  // ⑤ 产出
  // 先把 7 日均速注进池子（需要旧 history，所以在 saveHistory 之前算）
  for (const r of Object.values(pool)) r.velocity7 = Math.round(velocity7(r.repo, r.stars) * 10) / 10
  const today = { generated_at: new Date().toISOString(), pool_size: total, boards: {}, sources: CURATED.map((c) => c[0]), engine: ENGINE }
  for (const mode of ['quality', 'trend']) {
    const scored = Object.values(pool).map((r) => {
      const { score, parts } = scoreRepo(r, mode)
      return { ...r, categories: classify(r), score, score_parts: parts, why: explain(r) }
    })
    scored.sort((a, b) => b.score - a.score || (b.stars || 0) - (a.stars || 0))

    const compact = (r) => {
      const zh = i18n[r.desc] || ''
      const { title, body } = splitZh(zh)
      return {
        repo: r.repo,
        url: r.url || `https://github.com/${r.repo}`,
        desc: (r.desc || '').slice(0, 320),
        desc_zh: zh,
        desc_body: body,
        title_zh: title,
        lang: r.lang || null,
        stars: r.stars || 0,
        stars_today: r.stars_today || 0,
        velocity7: r.velocity7 || 0,
        license: r.license || null,
        pushed: r.pushed || null,
        curated_in: [...new Set(r.curated_in || [])],
        categories: r.categories,
        score: r.score,
        score_parts: r.score_parts,
        why: r.why,
        sources: r.sources || [],
      }
    }
    const pick = (pred) => scored.filter(pred).slice(0, 10).map(compact)
    today.boards[mode] = {
      mode,
      overall: pick(() => true),
      mcp: pick((r) => r.categories.includes('mcp')),
      skills: pick((r) => r.categories.includes('skills')),
      trending_pool: pick((r) => (r.stars_today || 0) > 0),
    }
  }

  fs.writeFileSync(path.join(DATA, 'today.json'), JSON.stringify(today, null, 2))

  // ⑥ 检索索引（含中文）
  const index = []
  for (const r of Object.values(pool)) {
    index.push({
      n: r.repo,
      d: (r.desc || '').slice(0, 320),
      z: i18n[r.desc] || '',
      s: r.stars || 0,
      t: r.stars_today || 0,
      v: r.velocity7 || 0,
      p: r.pushed ? Date.parse(r.pushed) : 0,
      l: r.license && r.license !== 'NOASSERTION' ? r.license : '',
      c: Math.round((r.curated_count || 0) * 10) / 10,
      k: (r.topics || []).slice(0, 12).join(','),
      g: classify(r).join(','),
      h: r.homepage || '',
      a: r.archived ? 1 : 0,
    })
  }
  index.sort((a, b) => b.s - a.s || b.c - a.c)
  fs.writeFileSync(path.join(DATA, 'pool_index.json'), JSON.stringify(index))

  // 采样今天，给未来 7 天的 velocity 攒历史
  saveHistory(pool)
  const histDays = Object.keys(history).length

  // 原始池（去 Set，供 --offline）
  const rawOut = {}
  for (const [k, v] of Object.entries(pool)) rawOut[k] = { ...v, categories: [...(v.categories || [])] }
  fs.writeFileSync(path.join(DATA, 'pool_raw.json'), JSON.stringify(rawOut))

  const zhCount = index.filter((x) => x.z).length
  log(`\n✅ 完成 ${((Date.now() - t0) / 1000).toFixed(0)}s · 池子 ${total} · 中文简介 ${zhCount}/${index.length} · star 历史 ${histDays} 天`)
  for (const r of today.boards.quality.overall.slice(0, 3)) log(`   ${r.score} ${r.repo} ${r.title_zh || ''}`)
}

main().catch((e) => { console.error('[collect] 失败:', e); process.exit(1) })
