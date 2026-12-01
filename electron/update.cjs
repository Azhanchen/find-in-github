'use strict'
/**
 * 轻量更新检查。
 *
 * 不解 Squirrel/electron-updater 那一套 —— 我们是免安装 exe，
 * 用户要的就是"有新版本 → 我去下载新的替换掉"，所以只做版本比对 + 落地页。
 *
 * 更新源从 package.json 的 repository 字段读，也可用 FIG_UPDATE_REPO 覆盖。
 * 没配置就不发请求（避免每次启动打一个 404）。
 */
const UA = 'Mozilla/5.0 (compatible; find-in-GitHub/0.1)'

/** 语义化比较：返回 1 / 0 / -1 */
function cmpVersion(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split(/[.\-+]/).map((x) => parseInt(x, 10) || 0)
  const pb = String(b || '').replace(/^v/i, '').split(/[.\-+]/).map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0
    const y = pb[i] || 0
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

async function checkForUpdate(currentVersion, repoSlug) {
  const repo = repoSlug || process.env.FIG_UPDATE_REPO || ''
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    return { ok: false, reason: 'not-configured', repo: '' }
  }
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return { ok: false, reason: `http-${res.status}`, repo }
    const j = await res.json()
    const latest = String(j.tag_name || j.name || '').replace(/^v/i, '')
    if (!latest) return { ok: false, reason: 'no-tag', repo }
    return {
      ok: true,
      repo,
      latest,
      url: j.html_url || `https://github.com/${repo}/releases`,
      notes: (j.body || '').slice(0, 300),
      published: j.published_at || '',
      newer: cmpVersion(latest, currentVersion) > 0,
    }
  } catch (e) {
    return { ok: false, reason: e.name === 'TimeoutError' ? 'timeout' : 'network', repo }
  }
}

module.exports = { checkForUpdate, cmpVersion }
