#!/usr/bin/env node
/**
 * 打包成免安装 exe：release/FindInGitHub-win32-x64/FindInGitHub.exe
 *
 * 关键点：
 *  ① 运行时不需要 node_modules（前端已 bundle 进 dist，主进程只用 electron 内置模块），
 *     所以整包忽略，体积只留 electron 运行时 + dist + 图标。
 *  ② data/ 和 scripts/ 走 extraResource，落在 resources/ 下，
 *     首启由主进程复制 today.json / pool_index.json 到 userData。
 *  ③ 采集器是 collect.mjs（Node），打包后用 exe 自己当 Node 跑（ELECTRON_RUN_AS_NODE=1），
 *     所以目标机器不需要装 Python。
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')

// ---------------------------------------------------------------- 1. 资源
const res = path.join(ROOT, 'build-resources')
fs.rmSync(res, { recursive: true, force: true })
fs.mkdirSync(path.join(res, 'data'), { recursive: true })
fs.mkdirSync(path.join(res, 'scripts'), { recursive: true })

const need = ['today.json', 'pool_index.json', 'i18n.json']
for (const f of need) {
  const src = path.join(ROOT, 'data', f)
  if (!fs.existsSync(src)) {
    console.error(`[pack] 缺少 data/${f}，先跑 node scripts/collect.mjs`)
    process.exit(1)
  }
  fs.copyFileSync(src, path.join(res, 'data', f))
}
fs.copyFileSync(path.join(ROOT, 'scripts', 'collect.mjs'), path.join(res, 'scripts', 'collect.mjs'))
fs.copyFileSync(path.join(ROOT, 'scripts', 'translate-batch.mjs'), path.join(res, 'scripts', 'translate-batch.mjs'))
// 术语保护：collect / translate-batch 用「先找同目录」的方式引它
fs.copyFileSync(path.join(ROOT, 'electron', 'glossary.cjs'), path.join(res, 'scripts', 'glossary.cjs'))
console.log('[pack] build-resources 就绪')

// ------------------------------------------------------------ 2. ICO 图标
/** 把 256×256 PNG 包成 ICO（Vista+ 支持 PNG 压缩帧，不需要 BMP 编码） */
function writeIco(pngPath, icoPath) {
  if (!fs.existsSync(pngPath)) return false
  const png = fs.readFileSync(pngPath)
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)   // reserved
  header.writeUInt16LE(1, 2)   // type=icon
  header.writeUInt16LE(1, 4)   // count
  const entry = Buffer.alloc(16)
  entry.writeUInt8(0, 0)       // width 256 -> 0
  entry.writeUInt8(0, 1)       // height 256 -> 0
  entry.writeUInt8(0, 2)       // palette
  entry.writeUInt8(0, 3)       // reserved
  entry.writeUInt16LE(1, 4)    // planes
  entry.writeUInt16LE(32, 6)   // bpp
  entry.writeUInt32LE(png.length, 8)
  entry.writeUInt32LE(22, 12)  // offset
  fs.writeFileSync(icoPath, Buffer.concat([header, entry, png]))
  return true
}

const ico = path.join(ROOT, 'assets', 'icon.ico')
if (writeIco(path.join(ROOT, 'assets', 'icon.png'), ico)) console.log('[pack] icon.ico 生成')

// ------------------------------------------------------------- 3. 调打包器
const mod = await import('@electron/packager')
const packager = mod.packager || mod.default?.packager || mod.default
if (typeof packager !== 'function') {
  console.error('[pack] @electron/packager 导出异常：', Object.keys(mod), typeof mod.default)
  process.exit(1)
}
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

const out = await packager({
  dir: ROOT,
  name: 'FindInGitHub',
  appVersion: pkg.version,
  platform: 'win32',
  arch: 'x64',
  out: path.join(ROOT, 'release'),
  overwrite: true,
  asar: !process.env.FIG_NO_ASAR,
  icon: fs.existsSync(ico) ? ico : undefined,
  extraResource: [path.join(res, 'data'), path.join(res, 'scripts')],
  ignore: [
    /^\/node_modules/,
    /^\/release/,
    /^\/build-resources/,
    /^\/data/,
    /^\/scripts/,
    /^\/app\//,
    /^\/docs/,
    /^\/assets\/shot/,
    /^\/assets\/icon\.png$/,
    /^\/vite\.config/,
    /^\/tsconfig\.json$/,
    /^\/pnpm-lock\.yaml$/,
    /^\/README\.md$/,
    /^\/\.gitignore$/,
  ],
})

console.log('\n[pack] 完成:')
for (const p of out) {
  const exe = path.join(p, 'FindInGitHub.exe')
  const mb = fs.existsSync(exe) ? (fs.statSync(exe).size / 1048576).toFixed(1) : '?'
  console.log(`  ${p}`)
  console.log(`  exe ${mb} MB（含 electron 运行时；dist 与 resources 同目录）`)
}
