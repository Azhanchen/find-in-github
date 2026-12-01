'use strict'
/**
 * 中文查询 → 中英双语检索。
 *
 * 链路：
 *   输入 "幻灯片"
 *     ├─ 本地同义词表命中 → ['slide','presentation','ppt','deck','powerpoint']
 *     └─ 整句丢给翻译接口 → 'slides'   （兜底，覆盖表里没有的词）
 *   两组英文词 + 原始中文词 → 在 16k 索引上做加权匹配
 *   命中后按 综合 / 星标 / 趋势 / 维护 四种维度排序
 *
 * 翻译结果落盘缓存，热词（PPT/爬虫/翻译…）第二次就是 0 请求。
 */
const fs = require('node:fs')

const UA = 'Mozilla/5.0 (compatible; find-in-GitHub/0.1)'

/** 中文 → 英文候选词。key 用子串匹配，所以"做个幻灯片"也能命中"幻灯片"。 */
const CN_ALIASES = {
  幻灯片: ['slide', 'presentation', 'ppt', 'deck', 'powerpoint'],
  演示: ['presentation', 'slide', 'deck'],
  表格: ['excel', 'spreadsheet', 'sheet', 'csv', 'xlsx'],
  数据库: ['database', 'sql', 'postgres', 'sqlite', 'mysql'],
  爬虫: ['scrap', 'crawler', 'spider', 'crawl'],
  抓取: ['scrap', 'fetch', 'crawl', 'harvest'],
  翻译: ['translat', 'i18n', 'localiz'],
  图片: ['image', 'photo', 'picture', 'img'],
  图像: ['image', 'vision', 'img', 'diffusion'],
  视频: ['video', 'ffmpeg', 'movie', 'stream'],
  音频: ['audio', 'sound', 'mp3', 'speech'],
  语音: ['speech', 'voice', 'tts', 'asr'],
  文档: ['document', 'doc', 'pdf', 'markdown'],
  论文: ['paper', 'research', 'arxiv', 'academic'],
  笔记: ['note', 'notion', 'obsidian', 'markdown'],
  搜索: ['search', 'query', 'retrieval'],
  检索: ['retrieval', 'search', 'rag', 'embedding'],
  知识库: ['knowledge', 'rag', 'vector', 'embedding'],
  向量: ['vector', 'embedding', 'similarity'],
  模型: ['model', 'llm', 'ai'],
  智能体: ['agent', 'agentic'],
  工作流: ['workflow', 'pipeline', 'automation', 'flow'],
  自动化: ['automat', 'workflow', 'script'],
  测试: ['test', 'testing', 'spec', 'pytest'],
  调试: ['debug', 'debugger', 'inspect', 'trace'],
  重构: ['refactor', 'lint', 'format'],
  审查: ['review', 'lint', 'audit'],
  安全: ['security', 'pentest', 'vuln', 'audit'],
  逆向: ['reverse', 'disassembl', 'decompil', 'binary'],
  前端: ['frontend', 'react', 'vue', 'css', 'ui'],
  后端: ['backend', 'server', 'api', 'service'],
  设计: ['design', 'ui', 'figma', 'css'],
  图标: ['icon', 'svg', 'lucide'],
  动画: ['animat', 'motion', 'transition'],
  图表: ['chart', 'graph', 'plot', 'visualiz'],
  可视化: ['visualiz', 'chart', 'graph', 'diagram'],
  思维导图: ['mindmap', 'diagram', 'graph'],
  流程图: ['diagram', 'flowchart', 'mermaid'],
  压缩: ['compress', 'zip', 'gzip', 'archive'],
  加密: ['encrypt', 'crypto', 'cipher'],
  监控: ['monitor', 'observab', 'metric', 'log'],
  日志: ['log', 'logging', 'trace'],
  部署: ['deploy', 'docker', 'k8s', 'ci'],
  容器: ['docker', 'container', 'kubernetes'],
  命令行: ['cli', 'terminal', 'shell', 'command'],
  终端: ['terminal', 'shell', 'tty'],
  编辑器: ['editor', 'vim', 'ide', 'code'],
  浏览器: ['browser', 'chrome', 'playwright', 'puppeteer'],
  游戏: ['game', 'gamedev', 'unity'],
  金融: ['finance', 'trading', 'stock'],
  医疗: ['medical', 'health', 'clinic'],
  教育: ['education', 'learn', 'course', 'tutorial'],
  营销: ['marketing', 'seo', 'growth', 'ads'],
  写作: ['writing', 'copywrit', 'content', 'blog'],
  简历: ['resume', 'cv', 'career'],
  招聘: ['hiring', 'job', 'recruit'],
  日历: ['calendar', 'schedule', 'event'],
  邮件: ['email', 'mail', 'smtp'],
  通知: ['notif', 'alert', 'webhook'],
  地图: ['map', 'geo', 'location', 'gis'],
  硬件: ['hardware', 'iot', 'arduino', 'esp32'],
  固件: ['firmware', 'embedded', 'flash'],
  技能: ['skill', 'skills'],
  插件: ['plugin', 'extension', 'addon'],
  主题: ['theme', 'color', 'style'],
  字体: ['font', 'typeface', 'typography'],
  性能: ['performance', 'benchmark', 'optimi'],
  翻译字幕: ['subtitle', 'srt', 'caption'],
  图像识别: ['ocr', 'vision', 'detect'],
  语音识别: ['asr', 'speech', 'whisper', 'transcri'],
}

const CN_RE = /[\u4e00-\u9fff]/
const SORT_KEYS = ['relevance', 'stars', 'trend', 'maint']

// ------------------------------------------------------------------ 翻译缓存
let cacheFile = null
let cache = {}

function initCache(file) {
  cacheFile = file
  try {
    if (fs.existsSync(file)) cache = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    cache = {}
  }
}

function saveCache() {
  if (!cacheFile) return
  try {
    const tmp = cacheFile + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(cache))
    fs.renameSync(tmp, cacheFile)
  } catch {
    /* 缓存写不进去不影响搜索 */
  }
}

async function translateToEn(text) {
  const key = 'zh:' + text
  if (cache[key] !== undefined) return cache[key]
  try {
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=t&q='
      + encodeURIComponent(text)
    const ctl = AbortSignal.timeout(6000)
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctl })
    if (!res.ok) return ''
    const j = await res.json()
    const out = (j?.[0] || []).map((s) => s?.[0] ?? '').join('').trim()
    cache[key] = out
    saveCache()
    return out
  } catch {
    return ''
  }
}

// ------------------------------------------------------------------ 查询解析
function normalize(q) {
  return (q || '').toLowerCase().replace(/[，。！？、；：""''（）]/g, ' ').replace(/\s+/g, ' ').trim()
}

function asciiWords(q) {
  return q.split(/[^a-z0-9+#._-]+/).map((w) => w.trim()).filter((w) => w.length >= 2 && /^[a-z0-9]/.test(w))
}

/** 中文词 → 英文候选（本地表，同步，零延迟） */
function aliasWords(rawQuery) {
  const out = []
  for (const [cn, ens] of Object.entries(CN_ALIASES)) {
    if (rawQuery.includes(cn)) out.push(...ens)
  }
  return out
}

/**
 * @returns {{tokens:string[], cnTokens:string[], translated:string, fromAlias:boolean}}
 */
async function expandQuery(rawQuery) {
  const norm = normalize(rawQuery)
  const cn = CN_RE.test(rawQuery)
  const tokens = new Set()
  let fromAlias = false

  for (const w of asciiWords(norm)) tokens.add(w)
  if (cn) {
    const a = aliasWords(rawQuery)
    if (a.length) {
      fromAlias = true
      a.forEach((w) => tokens.add(w))
    }
  }

  let translated = ''
  // 纯中文且同义词表没命中 → 兜底走翻译
  if (cn && !fromAlias && tokens.size === 0) {
    translated = await translateToEn(rawQuery)
    for (const w of asciiWords(normalize(translated))) tokens.add(w)
  }

  const cnTokens = cn ? (rawQuery.match(/[\u4e00-\u9fff]{2,}/g) || []) : []
  return { tokens: [...tokens].slice(0, 14), cnTokens, translated, fromAlias }
}

// -------------------------------------------------------------------- 匹配
function scoreItem(item, tokens, cnTokens) {
  const name = item.n.toLowerCase()
  const desc = (item.d || '').toLowerCase()
  const topics = (item.k || '').toLowerCase()
  const cats = (item.g || '').toLowerCase()
  const zh = (item.z || '').toLowerCase()

  let hits = 0
  let pts = 0
  for (const t of tokens) {
    if (name.includes(t)) { hits++; pts += 6 }
    else if (topics.includes(t)) { hits++; pts += 4 }
    else if (desc.includes(t)) { hits++; pts += 3 }
    else if (cats.includes(t)) { hits++; pts += 2 }
  }
  for (const t of cnTokens) {
    if (zh.includes(t)) { hits++; pts += 5 }
    if (name.includes(t)) { hits++; pts += 8 }
  }
  return { hits, pts }
}

const DAY = 86400000

/**
 * 综合分：把"相关度 / 星标 / 榜单共识 / 维护"摊到 0–100。
 * 只按相关度排会把 0★ 但名字里带 ppt 的压过高星项目，所以星标权重给足。
 */
function composite(item, now) {
  const hits = Math.min(item._hits || 0, 4) / 4 * 55
  const stars = Math.log10(1 + (item.s || 0)) / 5 * 25
  const curated = Math.min(item.c || 0, 4) / 4 * 10
  const days = item.p ? (now - item.p) / DAY : 9999
  const fresh = days <= 7 ? 10 : days <= 30 ? 7 : days <= 90 ? 4 : days <= 365 ? 1 : 0
  return hits + stars + curated + fresh
}

function sortHits(items, sort, now) {
  if (sort === 'relevance') {
    items.forEach((it) => { it._rank = composite(it, now) })
  }
  const by = {
    relevance: (a, b) => b._rank - a._rank || b.s - a.s,
    stars: (a, b) => b.s - a.s || b._rank - a._rank,
    trend: (a, b) => b.t - a.t || b.s - a.s,
    maint: (a, b) => b.p - a.p || b.s - a.s,
  }[sort] || ((a, b) => b._rank - a._rank || b.s - a.s)
  items.sort(by)
  return items
}

function shape(item, now) {
  const days = item.p ? Math.floor((now - item.p) / DAY) : null
  return {
    repo: item.n,
    url: `https://github.com/${item.n}`,
    desc: item.d || '',
    desc_zh: item.z || '',
    stars: item.s || 0,
    stars_today: item.t || 0,
    velocity7: item.v || 0,
    license: item.l || '',
    pushed: item.p ? new Date(item.p).toISOString() : '',
    days_old: days,
    curated_count: item.c || 0,
    topics: item.k ? item.k.split(',') : [],
    categories: item.g ? item.g.split(',') : [],
  }
}

/**
 * 主检索入口。index 为 pool_index.json 解析后的数组。
 */
async function search(index, { text, sort = 'relevance', limit = 60 } = {}) {
  const t0 = Date.now()
  const raw = (text || '').trim()
  if (!raw) return { items: [], meta: { tokens: [], translated: '', took: 0 } }

  const { tokens, cnTokens, translated, fromAlias } = await expandQuery(raw)
  if (tokens.length === 0 && cnTokens.length === 0) {
    return { items: [], meta: { tokens, translated, fromAlias, took: Date.now() - t0 } }
  }

  const now = Date.now()
  const hits = []
  for (const item of index) {
    const { hits: h, pts } = scoreItem(item, tokens, cnTokens)
    if (h > 0) {
      item._pts = pts
      item._hits = h
      hits.push(item)
    }
  }

  // 多词查询时，命中太少的先剔掉，避免只中一个泛词就把结果冲满
  const need = tokens.length >= 3 ? 2 : 1
  const filtered = hits.filter((h) => h._hits >= need)
  const pool = filtered.length >= 5 ? filtered : hits

  const top = sortHits(pool, sort, now).slice(0, limit).map((it) => {
    const o = shape(it, now)
    o.rank = Math.round((it._rank ?? composite(it, now)) * 10) / 10
    o.hits = it._hits
    return o
  })
  return {
    items: top,
    meta: {
      tokens,
      cnTokens,
      translated,
      fromAlias,
      matched: pool.length,
      took: Date.now() - t0,
    },
  }
}

module.exports = { search, expandQuery, CN_ALIASES, SORT_KEYS, initCache }
