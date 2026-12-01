#!/usr/bin/env node
/**
 * 后台增量翻译：把全库 16k 条英文简介慢慢翻成中文，并就地更新检索索引。
 *
 * 为什么单独一个脚本：
 *   collect.mjs 每轮只翻 900 条（要控制单轮时长），剩下的一直补不上；
 *   中文搜索就永远只覆盖头部 8%。这里做成"每次跑 90 秒、跑完就退"的增量任务，
 *   主进程每小时叫一次，i18n.json 天然就是断点，随时可以停。
 *
 * 用法：
 *   node scripts/translate-batch.mjs              # 默认 90 秒
 *   node scripts/translate-batch.mjs --seconds 20 # 短一点，用于测试
 *   node scripts/translate-batch.mjs --rebuild-only  # 只按现有缓存重建索引
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
let glossary
try { glossary = require('./glossary.cjs') } catch { glossary = require('../electron/glossary.cjs') }
const { mask, unmask, applyFixes } = glossary

const ROOT = path.resolve(import.meta.dirname, '..')
const DATA = process.env.FIG_DATA_DIR ? path.resolve(process.env.FIG_DATA_DIR) : path.join(ROOT, 'data')
const UA = 'Mozilla/5.0 (compatible; find-in-GitHub/0.1)'
const CN = /[\u4e00-\u9fff]/

const args = process.argv.slice(2)
const limitSec = Number(args[args.indexOf('--seconds') + 1]) || 90
const rebuildOnly = args.includes('--rebuild-only')

const I18N = path.join(DATA, 'i18n.json')
const RAW = path.join(DATA, 'pool_raw.json')
const INDEX = path.join(DATA, 'pool_index.json')

let i18n = {}
try { if (fs.existsSync(I18N)) i18n = JSON.parse(fs.readFileSync(I18N, 'utf8')) } catch { i18n = {} }

const log = (...a) => console.log(...a)

/** 已经是中文的、太短的、纯符号的都不值得翻 */
function worthTranslating(desc) {
  const d = (desc || '').trim()
  if (d.length < 12) return false
  const cn = (d.match(/[\u4e00-\u9fff]/g) || []).length
  return cn / d.length < 0.15          // 中文字符超过 15% 就认为是中文原文
}

function collectPending() {
  if (!fs.existsSync(RAW)) return []
  const pool = JSON.parse(fs.readFileSync(RAW, 'utf8'))
  const seen = new Set()
  const pending = []
  for (const r of Object.values(pool)) {
    const d = (r.desc || '').trim()
    if (!d || seen.has(d)) continue
    seen.add(d)
    if (i18n[d] !== undefined) continue
    if (!worthTranslating(d)) continue
    pending.push(d)
  }
  // 高星的先翻：先翻出来的是用户最可能看到的
  pending.sort((a, b) => 0)
  return pending
}

async function translateOne(text) {
  const { masked, terms } = mask(text)
  try {
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q='
      + encodeURIComponent(masked)
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(9000) })
    const ct = res.headers.get('content-type') || ''
    if (res.status === 429 || !ct.includes('json')) return { zh: '', rate: true }
    if (!res.ok) return { zh: '' }
    const j = await res.json()
    const raw = (j?.[0] || []).map((s) => s?.[0] ?? '').join('').trim()
    return { zh: raw ? applyFixes(unmask(raw, terms)) : '' }
  } catch {
    return { zh: '' }
  }
}

function save() {
  try {
    const tmp = I18N + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(i18n))
    fs.renameSync(tmp, I18N)
  } catch {}
}

/** 把 i18n 里的中文写回检索索引的 z 字段（搜索靠它命中中文） */
function rebuildIndex() {
  if (!fs.existsSync(INDEX)) return { updated: 0 }
  const idx = JSON.parse(fs.readFileSync(INDEX, 'utf8'))
  let updated = 0
  for (const item of idx) {
    const zh = i18n[item.d] || ''
    if (zh && item.z !== zh) { item.z = zh; updated++ }
  }
  if (updated) fs.writeFileSync(INDEX, JSON.stringify(idx))
  return { updated, total: idx.length, withZh: idx.filter((x) => x.z).length }
}

async function main() {
  const t0 = Date.now()
  if (rebuildOnly) {
    const r = rebuildIndex()
    log(`[i18n] 重建索引：${r.withZh}/${r.total} 条有中文`)
    return
  }

  const pending = collectPending()
  log(`[i18n] 待翻译 ${pending.length} 条，本轮预算 ${limitSec}s`)

  let done = 0
  let rate = 0
  const CONCURRENCY = 6
  let cursor = 0

  const worker = async () => {
    while (cursor < pending.length) {
      if (Date.now() - t0 > limitSec * 1000) return
      if (rate > 3) return                     // 连续限流就收手，下一轮再来
      const text = pending[cursor++]
      const { zh, rate: hit } = await translateOne(text)
      if (hit) { rate++; await new Promise((r) => setTimeout(r, 2000)); continue }
      if (zh) {
        i18n[text] = zh
        done++
        rate = 0
        if (done % 50 === 0) { save(); log(`   ...${done} 条`) }
      }
      await new Promise((r) => setTimeout(r, 40))   // 温和限速
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  save()

  const r = rebuildIndex()
  const left = pending.length - done
  const secs = ((Date.now() - t0) / 1000).toFixed(0)
  log(`[i18n] 完成 ${done} 条 / ${secs}s${rate > 3 ? '（触发限流，已停）' : ''} · 索引中文 ${r.withZh}/${r.total} · 剩余 ${Math.max(0, left)}`)
  // 给主进程解析的一行
  log(JSON.stringify({ ok: true, translated: done, pendingLeft: Math.max(0, left), withZh: r.withZh, total: r.total, rateLimited: rate > 3 }))
}

main().catch((e) => { console.error('[i18n] 失败:', e); process.exit(1) })
