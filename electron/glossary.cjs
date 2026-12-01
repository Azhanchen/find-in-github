'use strict'
/**
 * 术语保护：翻译前把专有名词换成 ⟦n⟧ 占位符，译完再还原。
 *
 * 不加这层会出现这些翻译事故（实测）：
 *   "MIT - Use these however you want."  →  "麻省理工学院-随心所欲地使用它们。"
 *   "Licensed under the Apache License 2.0"  →  "Apache 执照 2.0 许可"
 *
 * ⟦n⟧ 这个符号实测能被 Google 翻译原样保留（U+27E6/U+27E7 数学括号）。
 */

// 长的写在前面：'Apache License 2.0' 必须先于 'Apache' 匹配
const TERMS = [
  'Apache License 2\\.0', 'Apache-2\\.0', 'Apache License', 'Apache',
  'GNU General Public License', 'GPL-3\\.0', 'GPLv3', 'GPL-2\\.0', 'GPLv2', 'GPL', 'AGPL-3\\.0', 'AGPL', 'LGPL',
  'BSD-3-Clause', 'BSD-2-Clause', 'BSD', 'MPL-2\\.0', 'MPL', 'Unlicense', 'CC0',
  'MIT License', 'MIT',
  'MCP', 'Model Context Protocol', 'CLI', 'API', 'SDK', 'LLM', 'RAG', 'TTS', 'ASR', 'OCR',
  'README', 'CHANGELOG', 'LICENSE', 'CONTRIBUTING',
  'npm', 'npx', 'pnpm', 'yarn', 'pip', 'pipx', 'uv', 'cargo', 'brew', 'apt', 'docker', 'Docker',
  'Kubernetes', 'k8s', 'Node\\.js', 'Node', 'TypeScript', 'JavaScript', 'Python', 'Rust', 'Golang',
  'React', 'Vue', 'Next\\.js', 'Tailwind', 'Vite', 'Webpack',
  'JSON', 'YAML', 'TOML', 'SQL', 'HTTP', 'HTTPS', 'TCP', 'SSH', 'OAuth', 'JWT',
  'GitHub', 'GitLab', 'Vercel', 'Figma', 'Slack', 'Notion', 'Obsidian', 'VS Code', 'Cursor',
  'Claude', 'Codex', 'Copilot', 'ChatGPT', 'OpenAI', 'Anthropic', 'Gemini', 'DeepSeek',
  'PR', 'CI/CD', 'CI', 'CD',
].join('|')

const RE_TERMS = new RegExp(`\\b(?:${TERMS})\\b`, 'g')
const RE_PLACEHOLDER = /⟦\s*(\d+)\s*⟧/g

/** 译文里机器容易翻错的固定词 */
const FIXES = [
  [/执照/g, '许可证'],
  [/麻省理工学院(?=\s*[-\s]|$)/g, 'MIT'],
  [/开源软件许可证/g, '开源许可证'],
]

function mask(text) {
  const terms = []
  const masked = String(text).replace(RE_TERMS, (m) => {
    terms.push(m)
    return `⟦${terms.length - 1}⟧`
  })
  return { masked, terms }
}

function unmask(text, terms) {
  if (!terms || !terms.length) return String(text)
  return String(text).replace(RE_PLACEHOLDER, (m, i) => terms[Number(i)] ?? '')
}

/** 完整往返：掩码 → 翻译 → 还原 → 修正 */
function applyFixes(zh) {
  let out = zh
  for (const [re, to] of FIXES) out = out.replace(re, to)
  return out
}

module.exports = { mask, unmask, applyFixes, RE_TERMS }
