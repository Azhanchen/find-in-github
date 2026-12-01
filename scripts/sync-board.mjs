/**
 * 把采集结果同步成前端可直接 fetch 的静态资源，
 * 这样同一份前端既能跑在 Electron 里（走 IPC 读文件），
 * 也能直接当网页 / Edge 侧栏打开（走 fetch）。
 */
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const src = path.join(root, 'data', 'today.json')
const pubDir = path.join(root, 'app', 'public')
const dst = path.join(pubDir, 'board.json')

if (!fs.existsSync(src)) {
  console.error(`[sync] 缺少 ${path.relative(root, src)}，先跑 python scripts/collect.py`)
  process.exit(0) // 不阻断构建：前端会显示"无数据"提示
}

fs.mkdirSync(pubDir, { recursive: true })
fs.copyFileSync(src, dst)
const kb = (fs.statSync(dst).size / 1024).toFixed(1)
console.log(`[sync] data/today.json -> app/public/board.json (${kb} KB)`)
