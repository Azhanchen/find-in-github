import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReadmeView from './ReadmeView'
import { buildPrompt } from './prompt'
import type { PromptInput } from './prompt'
import type { Board, ModeKey, Prefs, ReadmeResult, RepoRow, ScoreParts, SearchHit, SectionKey, SortKey } from './types'

const SORTS: { key: SortKey; label: string; hint: string }[] = [
  { key: 'relevance', label: '综合', hint: '相关度 + 星标 + 榜单共识 + 维护' },
  { key: 'stars', label: '星标', hint: '按 star 存量' },
  { key: 'trend', label: '趋势', hint: '按当日新增 star' },
  { key: 'maint', label: '维护', hint: '按最近提交时间' },
]

const SECTIONS: { key: SectionKey; label: string }[] = [
  { key: 'overall', label: '今日十荐' },
  { key: 'mcp', label: 'MCP' },
  { key: 'skills', label: 'Skills' },
  { key: 'trending_pool', label: '星标飙升' },
]

const MODES: { key: ModeKey; label: string; hint: string }[] = [
  { key: 'quality', label: '口碑榜', hint: '存量 ★ + 榜单共识为主' },
  { key: 'trend', label: '趋势榜', hint: '当日新增 ★ 为主' },
]

const PART_META: Record<keyof ScoreParts, string> = {
  stars: '存量口碑',
  curated: '榜单共识',
  growth: '当日增速',
  fresh: '维护活跃',
  health: '仓库健康',
  interest: '方向匹配',
}

const PART_MAX: Record<ModeKey, Record<keyof ScoreParts, number>> = {
  quality: { stars: 35, curated: 30, growth: 10, fresh: 10, health: 5, interest: 10 },
  trend: { stars: 15, curated: 15, growth: 40, fresh: 10, health: 5, interest: 15 },
}

const FAV_KEY = 'fig:favs'
const LEAVE_DELAY = 900 // 鼠标离开后多久缩回：太短会在你挪鼠标找东西时误触发

function useFavs() {
  const [favs, setFavs] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(FAV_KEY) || '[]'))
    } catch {
      return new Set()
    }
  })
  const toggle = useCallback((repo: string) => {
    setFavs((prev) => {
      const next = new Set(prev)
      if (next.has(repo)) next.delete(repo)
      else next.add(repo)
      localStorage.setItem(FAV_KEY, JSON.stringify([...next]))
      return next
    })
  }, [])
  return [favs, toggle] as const
}

async function loadBoard(): Promise<Board | null> {
  if (window.fig) return window.fig.loadBoard()
  try {
    const res = await fetch('./board.json', { cache: 'no-store' })
    return res.ok ? ((await res.json()) as Board) : null
  } catch {
    return null
  }
}

export default function App() {
  const [board, setBoard] = useState<Board | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [mode, setMode] = useState<ModeKey>('quality')
  const [section, setSection] = useState<SectionKey>('overall')
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [sort, setSort] = useState<SortKey>('relevance')
  const [searchNote, setSearchNote] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [favs, toggleFav] = useFavs()
  const [onlyFav, setOnlyFav] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [readme, setReadme] = useState<{ repo: string; data: ReadmeResult | null; loading: boolean } | null>(null)
  const [prefs, setPrefsState] = useState<Prefs>({ alwaysOnTop: true, autoHide: true, theme: 'auto' })
  const [systemLight, setSystemLight] = useState(
    () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: light)').matches,
  )
  const leaveTimer = useRef<number | null>(null)
  const pressed = useRef(false)   // 按住鼠标时不缩回（拖窗口 / 选文字）

  useEffect(() => {
    loadBoard().then((b) => {
      setBoard(b)
      setLoading(false)
    })
    window.fig?.getPrefs?.().then((p) => p && setPrefsState(p))
  }, [])

  // 托盘那侧"重载 / 采集完成"会推事件过来，这里只重读磁盘
  useEffect(() => {
    if (!window.fig) return
    const offBoard = window.fig.onBoardChanged(() => {
      window.fig!.refresh().then((b) => b && setBoard(b))
    })
    const offCollapsed = window.fig.onCollapsed((v) => setCollapsed(v))
    const offPrefs = window.fig.onPrefs((p) => setPrefsState(p))
    return () => {
      offBoard?.()
      offCollapsed?.()
      offPrefs?.()
    }
  }, [])

  const refresh = useCallback(async () => {
    if (busy) return
    if (!window.fig) {
      const b = await loadBoard()
      if (b) setBoard(b)
      return
    }
    setBusy(true)
    setNote('正在采集 · 约 1 分钟')
    try {
      const res = await window.fig.collect()
      if (res.ok && res.board) {
        setBoard(res.board)
        setNote('已更新')
      } else {
        setNote(res.reason === 'busy' ? '已在采集中' : `采集失败：${res.reason ?? '未知'}`)
      }
    } catch {
      setNote('采集异常')
    } finally {
      setBusy(false)
      setTimeout(() => setNote(null), 3200)
    }
  }, [busy])

  const setPrefs = useCallback(async (patch: Partial<Prefs>) => {
    setPrefsState((p) => ({ ...p, ...patch }))
    await window.fig?.setPrefs?.(patch)
  }, [])

  const cancelLeave = useCallback(() => {
    if (leaveTimer.current) {
      window.clearTimeout(leaveTimer.current)
      leaveTimer.current = null
    }
  }, [])

  // 鼠标离开面板 → 延迟缩回（按住鼠标时不缩，避免拖窗口/选字时面板消失）
  const onLeave = useCallback(() => {
    if (!prefs.autoHide || !window.fig || busy || pressed.current) return
    cancelLeave()
    leaveTimer.current = window.setTimeout(() => {
      if (!pressed.current) window.fig?.collapse?.()
    }, LEAVE_DELAY)
  }, [prefs.autoHide, busy, cancelLeave])

  useEffect(() => {
    const down = () => { pressed.current = true }
    const up = () => { pressed.current = false }
    window.addEventListener('mousedown', down)
    window.addEventListener('mouseup', up)
    window.addEventListener('blur', up)
    return () => {
      window.removeEventListener('mousedown', down)
      window.removeEventListener('mouseup', up)
      window.removeEventListener('blur', up)
    }
  }, [])

  const searchMode = query.trim().length > 0

  // 主题：dark / light / auto（auto 跟系统）
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: light)')
    if (!mq) return
    const onChange = (e: MediaQueryListEvent) => setSystemLight(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const resolvedTheme = prefs.theme === 'auto' ? (systemLight ? 'light' : 'dark') : prefs.theme
  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme
  }, [resolvedTheme])

  const cycleTheme = useCallback(() => {
    const order: Prefs['theme'][] = ['auto', 'light', 'dark']
    const next = order[(order.indexOf(prefs.theme) + 1) % order.length]
    setPrefs({ theme: next })
  }, [prefs.theme, setPrefs])

  // 中文查询 → 主进程展开同义词/翻译 → 16k 索引里搜 → 按维度排序
  useEffect(() => {
    if (!searchMode) {
      setHits(null)
      setSearchNote('')
      setSearching(false)
      return
    }
    if (!window.fig?.search) {
      setSearchNote('浏览器预览模式没有搜索后端')
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = window.setTimeout(async () => {
      try {
        const res = await window.fig!.search(query.trim(), sort)
        if (cancelled) return
        setHits(res.items)
        const m = res.meta || {}
        const bits: string[] = []
        if (m.tokens?.length) bits.push(m.tokens.slice(0, 4).join(' / '))
        if (m.translated) bits.push(`译作 ${m.translated}`)
        if (m.matched != null) bits.push(`${m.matched} 条命中`)
        setSearchNote(bits.join(' · '))
      } catch {
        if (!cancelled) setHits([])
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 280)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, sort, searchMode])

  const rows: RepoRow[] = useMemo(() => {
    if (!board) return []
    let list = board.boards[mode]?.[section] ?? []
    if (onlyFav) list = list.filter((r) => favs.has(r.repo))
    const q = query.trim().toLowerCase()
    if (q) {
      list = list.filter(
        (r) =>
          r.repo.toLowerCase().includes(q) ||
          (r.desc || '').toLowerCase().includes(q) ||
          r.curated_in.some((c) => c.toLowerCase().includes(q)),
      )
    }
    return list
  }, [board, mode, section, query, onlyFav, favs])

  const open = (url: string) =>
    window.fig ? window.fig.openExternal(url) : window.open(url, '_blank')

  // 内置阅读器：不动系统浏览器，页面整页双语对照
  const read = (url: string) => {
    if (window.fig?.openReader) window.fig.openReader(url, { translate: true })
    else window.open(url, '_blank')
  }

  // 面板内预览 README（不跳浏览器）
  const openReadme = useCallback(async (repo: string) => {
    setReadme({ repo, data: null, loading: true })
    try {
      const d = await window.fig?.getReadme(repo)
      setReadme({ repo, data: d ?? null, loading: false })
    } catch {
      setReadme({ repo, data: { ok: false, reason: 'fetch-failed' }, loading: false })
    }
  }, [])
  const copy = (text: string) =>
    window.fig ? window.fig.copy(text) : navigator.clipboard?.writeText(text)

  // 复制"给 AI 的安装指令"，按钮短暂变成 ✓ 表示已复制
  const [copiedRepo, setCopiedRepo] = useState<string | null>(null)
  const copyPrompt = useCallback(
    (row: PromptInput) => {
      copy(buildPrompt(row))
      setCopiedRepo(row.repo)
      window.setTimeout(() => setCopiedRepo((cur) => (cur === row.repo ? null : cur)), 1400)
    },
    [],
  )

  const generated = board?.generated_at
    ? new Date(board.generated_at).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—'

  return (
    <div
      className={collapsed ? 'app collapsed' : 'app'}
      onMouseLeave={onLeave}
      onMouseEnter={cancelLeave}
    >
      {readme ? (
        <div className="body">
          <ReadmeView
            repo={readme.repo}
            data={readme.data}
            loading={readme.loading}
            onClose={() => setReadme(null)}
            onBrowser={() => open(`https://github.com/${readme.repo}`)}
          />
        </div>
      ) : (
      <div className="body">
        <header className="top">
          <div className="brand">
            <span className="dot" />
            <span className="brand-name">find-in-GitHub</span>
          </div>
          <div className="top-actions">
            <button
              className="ghost"
              title={`主题：${prefs.theme === 'auto' ? '跟随系统' : prefs.theme === 'light' ? '亮色' : '暗色'}（点击切换）`}
              onClick={cycleTheme}
            >
              {prefs.theme === 'auto' ? '◐' : resolvedTheme === 'light' ? '☀' : '☾'}
            </button>
            <button
              className={prefs.alwaysOnTop ? 'ghost on' : 'ghost'}
              title={prefs.alwaysOnTop ? '已置顶（点击取消）' : '置顶窗口'}
              onClick={() => setPrefs({ alwaysOnTop: !prefs.alwaysOnTop })}
            >
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none"
                   stroke="currentColor" strokeWidth="1.9" strokeLinecap="round"
                   strokeLinejoin="round">
                <path d="M12 17v5" />
                <path d="M9 10.8V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v4.8a2 2 0 0 1-.6 1.4L13 13.6V17h-2v-3.4l-1.4-1.4A2 2 0 0 1 9 10.8Z" />
              </svg>
            </button>
            <button
              className={prefs.autoHide ? 'ghost on' : 'ghost'}
              title={prefs.autoHide ? '鼠标离开会自动缩回（点击关闭）' : '鼠标离开自动缩回'}
              onClick={() => setPrefs({ autoHide: !prefs.autoHide })}
            >
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none"
                   stroke="currentColor" strokeWidth="1.9" strokeLinecap="round"
                   strokeLinejoin="round">
                <path d="M4 4v16" />
                <path d="M9 12h9" />
                <path d="m15 8 4 4-4 4" />
              </svg>
            </button>
            <button
              className={busy ? 'ghost spin' : 'ghost'}
              title="立即采集（跑一次 GitHub 抓取，约 1 分钟）"
              onClick={refresh}
              disabled={busy}
            >
              {busy ? '◍' : loading ? '···' : '↻'}
            </button>
            <button className="ghost" title="收起面板" onClick={() => window.fig?.hide()}>
              ✕
            </button>
          </div>
        </header>

        <div className={searchMode ? 'modes muted' : 'modes'} role="tablist">
          {MODES.map((m) => (
            <button
              key={m.key}
              role="tab"
              aria-selected={mode === m.key}
              className={mode === m.key ? 'mode on' : 'mode'}
              title={m.hint}
              onClick={() => setMode(m.key)}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div className="sections">
          {searchMode
            ? SORTS.map((s) => (
                <button
                  key={s.key}
                  className={sort === s.key ? 'chip on' : 'chip'}
                  title={s.hint}
                  onClick={() => setSort(s.key)}
                >
                  {s.label}
                </button>
              ))
            : SECTIONS.map((s) => (
                <button
                  key={s.key}
                  className={section === s.key ? 'chip on' : 'chip'}
                  onClick={() => setSection(s.key)}
                >
                  {s.label}
                </button>
              ))}
        </div>

        <div className="search-row">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜仓库 / 简介 / 榜单"
            spellCheck={false}
          />
          <button
            className={onlyFav ? 'fav-filter on' : 'fav-filter'}
            title="只看收藏"
            onClick={() => setOnlyFav((v) => !v)}
          >
            ★
          </button>
        </div>

        <main className="list">
          {searchMode ? (
            <>
              {searchNote && <div className="search-note">{searchNote}</div>}
              {searching && !hits && <div className="hint">正在检索 16,112 个仓库…</div>}
              {hits && hits.length === 0 && !searching && (
                <div className="hint">
                  没有命中
                  <br />
                  换个大白话的说法试试（例：做 PPT / 爬虫 / 表格）
                </div>
              )}
              {hits?.map((h, i) => (
                <Hit
                  key={h.repo}
                  hit={h}
                  index={i + 1}
                  onOpen={() => read(h.url)}
                  onReadme={() => openReadme(h.repo)}
                  onCopyPrompt={() => copyPrompt(h)}
                  copied={copiedRepo === h.repo}
                />
              ))}
            </>
          ) : (
            <>
              {loading && !board && <div className="hint">正在读取今日榜单…</div>}
              {!loading && !board && (
                <div className="hint">
                  没读到 <code>data/today.json</code>
                  <br />
                  先跑 <code>python scripts/collect.py</code>
                </div>
              )}
              {board && rows.length === 0 && <div className="hint">这个分区今天没有内容</div>}
              {rows.map((r, i) => (
                <Card
                  key={`${r.repo}-${mode}-${section}`}
                  row={r}
                  rank={i + 1}
                  mode={mode}
                  fav={favs.has(r.repo)}
                  open={expanded === r.repo}
                  onToggleScore={() => setExpanded(expanded === r.repo ? null : r.repo)}
                  onFav={() => toggleFav(r.repo)}
                  onOpen={() => read(r.url)}
                  onBrowser={() => open(r.url)}
                  onReadme={() => openReadme(r.repo)}
                  onCopy={() => copy(`git clone ${r.url}.git`)}
                  onCopyPrompt={() => copyPrompt(r)}
                  copied={copiedRepo === r.repo}
                />
              ))}
            </>
          )}
        </main>

        <footer className="foot">
          <span className={note ? 'note' : undefined}>
            {note ??
              (board
                ? `${board.pool_size.toLocaleString()} 个候选 · ${board.sources.length} 份榜单`
                : '无数据')}
          </span>
          <span className="stamp">{generated}</span>
        </footer>
      </div>
      )}
    </div>
  )
}

function fmtStars(n: number): string {
  if (n >= 10000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k'
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k'
  return String(n)
}

function Hit({
  hit,
  index,
  onOpen,
  onReadme,
  onCopyPrompt,
  copied,
}: {
  hit: SearchHit
  index: number
  onOpen: () => void
  onReadme: () => void
  onCopyPrompt: () => void
  copied: boolean
}) {
  const [open, setOpen] = useState(false)
  const [owner, name] = hit.repo.split('/')
  const hot = hit.stars_today > 0
  const toggle = () => setOpen((v) => !v)
  return (
    <article className={open ? 'card hit open' : 'card hit'}>
      <div className="card-row">
        <span className="rank">{String(index).padStart(2, '0')}</span>
        <button className="repo" onClick={toggle} title={`${hit.repo} · 点击展开详情`}>
          <span className="owner">{owner}/</span>
          <span className="name">{name}</span>
        </button>
        <button
          className={copied ? 'copy-link done' : 'copy-link'}
          onClick={onCopyPrompt}
          title={copied ? '已复制，粘给 AI 即可' : '复制给 AI 的安装指令'}
        >
          {copied ? '✓' : '⧉'}
        </button>
        <button className="open-link" onClick={onOpen} title="在浏览器打开仓库">
          ↗
        </button>
        <span className="stars-pill" title={`${hit.stars} stars`}>
          {fmtStars(hit.stars)}
          <em>★</em>
        </span>
      </div>

      <p className="hit-desc" onClick={toggle} title={hit.desc}>
        {hit.desc_zh || hit.desc || '（这个仓库还没有简介）'}
      </p>

      <div className="hit-meta">
        {hot && <span className="tag hot">+{hit.stars_today}★ 今日</span>}
        {(hit.velocity7 ?? 0) > 0 && (
          <span className="tag">~{Math.round(hit.velocity7 ?? 0)}★/天</span>
        )}
        {hit.days_old != null && (
          <span className="tag">{hit.days_old >= 1 ? `${hit.days_old} 天前更新` : '今天更新'}</span>
        )}
        {hit.license && <span className="tag">{hit.license}</span>}
        {hit.curated_count > 0 && <span className="tag">榜单 {hit.curated_count.toFixed(1)}</span>}
      </div>

      {open && (
        <div className="breakdown">
          {hit.desc_zh && <p className="full-desc">{hit.desc_zh}</p>}
          {hit.desc && <p className="full-desc en">{hit.desc}</p>}
          {hit.topics.length > 0 && (
            <div className="hit-topics">
              {hit.topics.slice(0, 10).map((t) => (
                <span className="topic-chip" key={t}>
                  {t}
                </span>
              ))}
            </div>
          )}
          <div className="links">
            <button className="primary" onClick={onReadme}>看 README</button>
            <button onClick={onOpen}>阅读（翻译）</button>
            <button
              onClick={() => {
                navigator.clipboard?.writeText(`git clone https://github.com/${hit.repo}.git`)
              }}
            >
              clone
            </button>
            <span className="in-lists">{hit.stars.toLocaleString()}★</span>
          </div>
        </div>
      )}
    </article>
  )
}

function Card({
  row,
  rank,
  mode,
  fav,
  open,
  onToggleScore,
  onFav,
  onOpen,
  onBrowser,
  onReadme,
  onCopy,
  onCopyPrompt,
  copied,
}: {
  row: RepoRow
  rank: number
  mode: ModeKey
  fav: boolean
  open: boolean
  onToggleScore: () => void
  onFav: () => void
  onOpen: () => void
  onBrowser: () => void
  onReadme: () => void
  onCopy: () => void
  onCopyPrompt: () => void
  copied: boolean
}) {
  const [owner, name] = row.repo.split('/')
  const hot = row.score >= 80
  // 后端已把中文切成互补的 标题 / 正文，这里直接用，不再做字符运算
  const body = row.desc_body || (row.title_zh ? '' : row.desc_zh) || row.desc || ''
  return (
    <article className={open ? 'card open' : 'card'}>
      <div className="card-row">
        <span className="rank">{String(rank).padStart(2, '0')}</span>
        <button className="repo" onClick={onToggleScore} title={`${row.repo} · 点击展开详情`}>
          <span className="owner">{owner}/</span>
          <span className="name">{name}</span>
        </button>
        <button
          className={copied ? 'copy-link done' : 'copy-link'}
          onClick={onCopyPrompt}
          title={copied ? '已复制，粘给 AI 即可' : '复制给 AI 的安装指令'}
        >
          {copied ? '✓' : '⧉'}
        </button>
        <button className="open-link" onClick={onOpen} title="在浏览器打开仓库">
          ↗
        </button>
        <button className={hot ? 'score hot' : 'score'} onClick={onToggleScore} title="展开评分构成">
          {row.score.toFixed(1)}
        </button>
        <button className={fav ? 'star on' : 'star'} onClick={onFav} title={fav ? '取消收藏' : '收藏'}>
          ★
        </button>
      </div>

      <button className="why" onClick={onToggleScore} title={row.why}>
        {row.why}
      </button>

      {row.title_zh && (
        <p className="title-zh" onClick={onToggleScore} title={row.title_zh}>
          {row.title_zh}
        </p>
      )}

      {(body || row.title_zh) && (
        <p className="desc" title={row.desc || row.desc_zh} onClick={onToggleScore}>
          {body || row.desc}
        </p>
      )}

      {open && (
        <div className="breakdown">
          {(row.desc_zh || row.desc) && (
            <p className="full-desc">{row.desc_zh || row.desc}</p>
          )}
          {row.desc_zh && row.desc && <p className="full-desc en">{row.desc}</p>}
          {(Object.keys(PART_META) as (keyof ScoreParts)[]).map((k) => {
            const max = PART_MAX[mode][k]
            const v = row.score_parts?.[k] ?? 0
            return (
              <div className="part" key={k}>
                <span className="part-label">{PART_META[k]}</span>
                <span className="bar">
                  <i style={{ width: `${Math.min(100, (v / max) * 100)}%` }} />
                </span>
                <span className="part-val">
                  {v.toFixed(1)}
                  <em>/{max}</em>
                </span>
              </div>
            )
          })}
          <div className="links">
            <button className="primary" onClick={onReadme}>看 README</button>
            <button onClick={onOpen}>阅读（翻译）</button>
            <button onClick={onBrowser}>浏览器</button>
            <button onClick={onCopy}>clone</button>
          </div>
        </div>
      )}
    </article>
  )
}
