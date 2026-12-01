/**
 * 启动器：直接调用 electron 真二进制。
 *
 * 为什么需要它：某些环境（含本机）全局设置了 ELECTRON_RUN_AS_NODE=1，
 * 这会让 `electron .` 退化成纯 Node 进程 —— 表现是 require('electron').app 为 undefined。
 * 这里显式清掉该变量，并绕过 pnpm 的 bin shim。
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'

const root = path.resolve(import.meta.dirname, '..')
const dist = path.join(root, 'node_modules', 'electron', 'dist')
const bin = path.join(dist, process.platform === 'win32' ? 'electron.exe' : 'electron')

if (!fs.existsSync(bin)) {
  console.error(`[run] 找不到 Electron 二进制：${bin}\n    先跑 pnpm install（或设置 ELECTRON_MIRROR 后重试）`)
  process.exit(1)
}

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(bin, [root, ...process.argv.slice(2)], { stdio: 'inherit', env })
child.on('exit', (code) => process.exit(code ?? 0))
child.on('error', (err) => {
  console.error('[run] 启动失败:', err.message)
  process.exit(1)
})
