import { useEffect, useMemo, useRef, useState } from 'react'
import { marked } from 'marked'
import type { ReadmeResult } from './types'

/** 把 README 里的相对图片/链接补成绝对地址，否则渲染出来全是碎图 */
function absolutize(html: string, repo: string): string {
  const raw = `https://raw.githubusercontent.com/${repo}/HEAD/`
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son\w+="[^"]*"/gi, '')
    .replace(/(<img[^>]+src=")([^"]+)(")/gi, (m, a, src, b) => {
      if (/^(https?:|data:)/i.test(src)) return m
      return a + raw + src.replace(/^\.?\//, '') + b
    })
    .replace(/(<a[^>]+href=")([^"]+)(")/gi, (m, a, href, b) => {
      if (/^(https?:|#|mailto:)/i.test(href)) return m
      return a + `https://github.com/${repo}/blob/HEAD/` + href.replace(/^\.?\//, '') + b
    })
}

/** 收集可翻译的叶子块（避免父子重复） */
function collectBlocks(root: HTMLElement): HTMLElement[] {
  const sel = 'h1, h2, h3, h4, p, li'
  const out: HTMLElement[] = []
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(sel))) {
    if (el.closest('pre, code')) continue
    if (el.querySelector('p, li, h1, h2, h3, h4, pre')) continue
    const t = (el.textContent || '').trim()
    if (t.length < 6) continue
    out.push(el)
  }
  return out
}

export default function ReadmeView({
  repo,
  data,
  loading,
  onClose,
  onBrowser,
}: {
  repo: string
  data: ReadmeResult | null
  loading: boolean
  onClose: () => void
  onBrowser: () => void
}) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const [translating, setTranslating] = useState(false)
  const [zhCount, setZhCount] = useState(0)
  const [note, setNote] = useState('')

  const html = useMemo(() => {
    if (!data?.markdown) return ''
    try {
      const raw = marked.parse(data.markdown, { async: false }) as string
      return absolutize(raw, repo)
    } catch {
      return '<p>README 解析失败</p>'
    }
  }, [data, repo])

  // 切换仓库时清空翻译状态
  useEffect(() => {
    setZhCount(0)
    setNote('')
    setTranslating(false)
  }, [repo])

  const translate = async () => {
    const root = bodyRef.current
    if (!root || translating || !window.fig?.translateTexts) return
    const els = collectBlocks(root)
    // 已经翻过的块跳过
    const todo = els.filter((el) => !el.nextElementSibling?.classList.contains('md-zh'))
    if (!todo.length) { setNote('已经全部译过了'); return }

    setTranslating(true)
    setNote(`正在翻译 ${todo.length} 段…`)
    try {
      const texts = todo.map((el) => (el.textContent || '').trim())
      const zh = await window.fig.translateTexts(texts)
      let n = 0
      todo.forEach((el, i) => {
        const z = zh[i]
        if (!z || z === texts[i]) return
        const d = document.createElement('div')
        d.className = 'md-zh'
        d.textContent = z
        el.insertAdjacentElement('afterend', d)
        n++
      })
      setZhCount((c) => c + n)
      setNote(n ? `已译 ${n} 段` : '没有可译的段落')
    } catch {
      setNote('翻译失败')
    } finally {
      setTranslating(false)
      setTimeout(() => setNote(''), 4000)
    }
  }

  return (
    <div className="readme-view">
      <header className="readme-bar">
        <button className="ghost" onClick={onClose} title="返回列表">
          ←
        </button>
        <span className="readme-title" title={repo}>{repo}</span>
        {data?.lang === 'zh' && <span className="lang-tag zh">中文</span>}
        {data?.lang === 'en' && <span className="lang-tag">EN</span>}
        <button
          className="ghost"
          onClick={translate}
          disabled={translating || !html}
          title="把 README 翻成中文（双语对照）"
        >
          {translating ? '◍' : '译'}
        </button>
        <button className="ghost" onClick={onBrowser} title="在浏览器打开">
          ↗
        </button>
      </header>

      {(note || zhCount > 0) && (
        <div className="readme-note">
          {note || `已译 ${zhCount} 段`}
        </div>
      )}

      <div className="readme-scroll">
        {loading && <div className="hint">正在取 README…</div>}
        {!loading && !data?.ok && (
          <div className="hint">
            这个仓库没有可读的 README
            <br />
            <code>{data?.reason || 'README.md not found'}</code>
          </div>
        )}
        {html && (
          <div
            className="md-body"
            ref={bodyRef}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )}
      </div>
    </div>
  )
}
