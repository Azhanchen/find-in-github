import type { RepoRow } from './types'

/** 榜单条目和搜索结果都能用（字段取交集，不强制完整 RepoRow） */
export interface PromptInput {
  repo: string
  url?: string
  desc?: string
  desc_zh?: string
  stars?: number | null
  categories?: string[]
}

/** 从仓库信息推断该怎么称呼它：MCP server / skill / 普通项目 */
export function kindOf(row: Pick<PromptInput, 'categories' | 'repo' | 'desc'>): 'mcp' | 'skill' | 'project' {
  const cats = row.categories || []
  if (cats.includes('mcp')) return 'mcp'
  if (cats.includes('skills')) return 'skill'
  const text = `${row.repo} ${row.desc || ''}`.toLowerCase()
  if (/\bmcp\b|model context protocol/.test(text)) return 'mcp'
  if (/\bskills?\b/.test(text)) return 'skill'
  return 'project'
}

const LABEL = {
  mcp: 'MCP server',
  skill: 'skill',
  project: '项目',
}

const ASK = {
  mcp: '请帮我把它配置到我在用的 MCP 客户端（Claude Desktop / Cursor / 其他都行），告诉我需要哪些环境变量、装哪个包、配置文件怎么写。',
  skill: '请帮我把它装到我的 Agent Skills 目录（或者告诉我更合适的安装方式），装完说明它会在什么时候被触发、怎么用。',
  project: '请帮我把它装到本地并跑起来，告诉我需要的前置依赖和启动命令。',
}

/**
 * 生成一段可以直接粘给 AI 的安装指令。
 * 带上仓库名 + 地址 + 简介，AI 不用再问"哪个仓库"。
 */
export function buildPrompt(row: PromptInput): string {
  const kind = kindOf(row)
  const desc = (row.desc_zh || row.desc || '').trim()
  const url = row.url || `https://github.com/${row.repo}`

  const lines = [
    `帮我安装这个 ${LABEL[kind]}：`,
    '',
    `仓库：${row.repo}`,
    `地址：${url}`,
  ]
  if (desc) lines.push(`简介：${desc}`)
  if (row.stars) lines.push(`星标：${row.stars.toLocaleString('en-US')}`)
  lines.push('', ASK[kind])

  return lines.join('\n')
}
