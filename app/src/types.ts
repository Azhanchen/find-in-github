export type SectionKey = 'overall' | 'mcp' | 'skills' | 'trending_pool'
export type ModeKey = 'quality' | 'trend'

export interface ScoreParts {
  stars: number
  growth: number
  curated: number
  fresh: number
  health: number
  interest: number
}

export interface RepoRow {
  repo: string
  url: string
  desc: string
  desc_zh?: string
  desc_body?: string
  title_zh?: string
  lang: string | null
  stars: number | null
  stars_today: number | null
  license: string | null
  pushed: string | null
  curated_in: string[]
  categories: string[]
  score: number
  score_parts: ScoreParts
  why: string
  sources: string[]
}

export interface Section {
  mode: ModeKey
  overall: RepoRow[]
  mcp: RepoRow[]
  skills: RepoRow[]
  trending_pool: RepoRow[]
}

export interface Board {
  generated_at: string
  pool_size: number
  sources: string[]
  boards: Record<ModeKey, Section>
}

export type SortKey = 'relevance' | 'stars' | 'trend' | 'maint'

export interface SearchHit {
  repo: string
  url: string
  desc: string
  desc_zh: string
  stars: number
  stars_today: number
  velocity7?: number
  license: string
  pushed: string
  days_old: number | null
  curated_count: number
  topics: string[]
  categories: string[]
  rank: number
  hits: number
}

export interface SearchResult {
  items: SearchHit[]
  meta: {
    tokens?: string[]
    cnTokens?: string[]
    translated?: string
    fromAlias?: boolean
    matched?: number
    took?: number
    error?: string
  }
  elapsed?: number
}

export interface ReadmeResult {
  ok: boolean
  repo?: string
  markdown?: string
  path?: string
  lang?: 'zh' | 'en'
  bytes?: number
  reason?: string
}

export interface Prefs {
  alwaysOnTop: boolean
  autoHide: boolean
  theme: 'dark' | 'light' | 'auto'
}

declare global {
  interface Window {
    fig?: {
      loadBoard: () => Promise<Board | null>
      refresh: () => Promise<Board | null>
      collect: () => Promise<{
        ok: boolean
        reason?: string
        log?: string
        board: Board | null
      }>
      getPrefs: () => Promise<Prefs>
      setPrefs: (patch: Partial<Prefs>) => Promise<Prefs>
      search: (text: string, sort: SortKey) => Promise<SearchResult>
      collapse: () => Promise<void>
      expand: () => Promise<void>
      openExternal: (url: string) => void
      openReader: (url: string, opts?: { translate?: boolean }) => Promise<{ ok: boolean }>
      getReadme: (repo: string, opts?: { force?: boolean }) => Promise<ReadmeResult>
      translateTexts: (texts: string[]) => Promise<string[]>
      copy: (text: string) => void
      hide: () => void
      onBoardChanged: (cb: () => void) => () => void
      onCollapsed: (cb: (collapsed: boolean) => void) => () => void
      onPrefs: (cb: (prefs: Prefs) => void) => () => void
    }
  }
}
