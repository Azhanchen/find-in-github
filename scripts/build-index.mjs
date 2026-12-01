#!/usr/bin/env node
/**
 * 把采集出来的 16k 池子压成前端/主进程能秒搜的索引。
 *
 *   data/pool_raw.json  (2–5 MB，字段冗余)
 *        ↓ 精简字段名 + 丢掉空字段 + 预计算排序键
 *   data/pool_index.json (~2 MB)
 *
 * 字段约定（短名是为了压体积，2MB → 1.3MB）：
 *   n  repo 全名        d  英文简介        s  stars      t  当日新增★
 *   p  pushed_at        l  license         c  榜单共识权重  k  topics
 *   g  categories       h  homepage        a  archived
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const DATA = process.env.FIG_DATA_DIR ? path.resolve(process.env.FIG_DATA_DIR) : path.join(ROOT, 'data')

const rawPath = path.join(DATA, 'pool_raw.json')
if (!fs.existsSync(rawPath)) {
  console.error(`[index] 缺少 ${path.relative(ROOT, rawPath)}，先跑采集`)
  process.exit(1)
}

const raw = JSON.parse(fs.readFileSync(rawPath, 'utf8'))
const out = []
let withDesc = 0

for (const [repo, r] of Object.entries(raw)) {
  const desc = (r.desc || '').replace(/\s+/g, ' ').trim().slice(0, 220)
  if (desc) withDesc++
  const pushed = r.pushed ? Date.parse(r.pushed) : 0
  const topics = Array.isArray(r.topics) ? r.topics.slice(0, 12).join(',') : ''
  const cats = Array.isArray(r.categories) ? r.categories.join(',') : (r.categories || '')

  out.push({
    n: repo,
    d: desc,
    s: r.stars || 0,
    t: r.stars_today || 0,
    p: Number.isFinite(pushed) ? pushed : 0,
    l: r.license && r.license !== 'NOASSERTION' ? r.license : '',
    c: Math.round((r.curated_count || 0) * 10) / 10,
    k: topics,
    g: cats,
    h: r.homepage || '',
    a: r.archived ? 1 : 0,
  })
}

// 默认按 star 排，前端多数场景直接切片
out.sort((a, b) => b.s - a.s || b.c - a.c)

fs.writeFileSync(path.join(DATA, 'pool_index.json'), JSON.stringify(out))
const kb = (fs.statSync(path.join(DATA, 'pool_index.json')).size / 1024).toFixed(0)
console.log(`[index] ${out.length} 条（${withDesc} 条带描述）→ data/pool_index.json ${kb} KB`)
