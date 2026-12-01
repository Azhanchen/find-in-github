#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
find-in-GitHub 数据采集器 —— 零第三方依赖（仅标准库）。

职责：
  1. 抓 GitHub Trending（daily / weekly，可按语言）
  2. 抓 15 份 curated 榜单（awesome-mcp-servers / awesome-agent-skills / ...）
     把它们"共同提到"的次数当作质量信号，并顺手抠出仓库简介
  3. 用 GitHub Search API 按 topic 批量补元数据（stars / pushed / license / topics）
  4. 打分，产出可给桌面小组件直接消费的 today.json

用法：
  python scripts/collect.py               # 全量采集 + 双榜输出
  python scripts/collect.py --offline     # 只用本地缓存，不联网
  python scripts/collect.py --mode trend  # 只出趋势榜
  python scripts/collect.py --token $env:GITHUB_TOKEN   # 有 token 时元数据更全

设计约束：
  * 未登录核心 API 只有 60 次/小时，Search API 10 次/分钟 —— 所以元数据一律走
    "topic 批量搜索"而不是"逐仓库 GET /repos/{full}"。
  * 所有网络失败都不抛异常，降级为空数据并在日志里记账。
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
DATA.mkdir(parents=True, exist_ok=True)

UA = "Mozilla/5.0 (compatible; find-in-GitHub/0.1; +https://github.com)"
GH_API = "https://api.github.com"

# ---------------------------------------------------------------- curated 榜单
# 这些仓库是"排行榜的排行榜"：谁被越多榜单同时收录，说明人工筛选共识越强。
CURATED_SOURCES = [
    # (slug, 类别, 权重)
    ("punkpeye/awesome-mcp-servers",        "mcp",    1.0),
    ("punkpeye/awesome-remote-mcp-servers", "mcp",    0.8),
    ("appcypher/awesome-mcp-servers",       "mcp",    0.8),
    ("wong2/awesome-mcp-servers",           "mcp",    0.8),
    ("yzfly/Awesome-MCP-ZH",                "mcp",    0.8),
    ("chatmcp/mcpso",                       "mcp",    0.6),
    ("Chat2AnyLLM/awesome-claude-skills",   "skills", 1.0),
    ("VoltAgent/awesome-agent-skills",      "skills", 1.0),
    ("travisvn/awesome-claude-skills",      "skills", 0.8),
    ("BehiSecc/awesome-claude-skills",      "skills", 0.6),
    ("sickn33/agentic-awesome-skills",      "skills", 0.8),
    ("hesreallyhim/awesome-claude-code",    "skills", 0.8),
    ("libukai/awesome-agent-skills",        "skills", 0.6),
    ("github/awesome-copilot",              "skills", 0.6),
    ("punkpeye/awesome-mcp-clients",        "mcp",    0.4),
]

# topic 批量补元数据：一次 Search 请求换回 50 条真数据
TOPIC_QUERIES = [
    ("mcp",    "topic:mcp-server stars:>30"),
    ("mcp",    'mcp server in:name stars:>200'),
    ("skills", "topic:agent-skills stars:>20"),
    ("skills", "topic:claude-skills stars:>20"),
    ("skills", '"claude code" skill in:name stars:>100'),
    ("skills", "topic:claude-code plugin stars:>50"),
]

# 命中用户兴趣关键词的加权（可换成小组件里的"我的关注"）
INTEREST_KEYWORDS = [
    "mcp", "skill", "agent", "claude", "codex", "gemini", "cursor", "opencode",
    "llm", "rag", "prompt", "workflow", "automation", "desktop", "widget",
    "tauri", "electron", "sidebar", "trending", "awesome", "registry",
]

DENY_OWNER = {"user-attachments", "sponsors", "features", "topics", "marketplace",
              "orgs", "apps", "collections", "trending", "settings", "about",
              "login", "join", "explore", "readme", "site", "raw"}

# 两套榜单权重，和为 100。小组件里可以让用户自己拖滑块调。
WEIGHTS = {
    #           存量  增长  共识  新鲜  健康  兴趣
    "quality": {"stars": 35, "growth": 10, "curated": 30, "fresh": 10, "health": 5, "interest": 10},
    "trend":   {"stars": 15, "growth": 40, "curated": 15, "fresh": 10, "health": 5, "interest": 15},
}


# ------------------------------------------------------------------ http 工具
def _headers(token: str | None = None) -> dict:
    h = {"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    return h


def http_get(url: str, token: str | None = None, timeout: int = 30,
             retries: int = 2) -> str | None:
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers=_headers(token))
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            if e.code in (403, 429) and attempt < retries:
                time.sleep(20 + attempt * 20)      # 撞限流就退避，别把次数烧光
                continue
            log(f"  ! HTTP {e.code} {url}")
            return None
        except Exception as e:                      # 网络抖动、超时、DNS
            if attempt < retries:
                time.sleep(2 + attempt * 3)
                continue
            log(f"  ! {type(e).__name__} {url}")
            return None
    return None


def gh_json(url: str, token: str | None = None) -> dict | None:
    raw = http_get(url, token)
    if not raw:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return None


def log(msg: str) -> None:
    print(msg, flush=True)


# ----------------------------------------------------------------- 1. trending
# 注意：a 标签前面挂着一大坨 data-hydro-click，不能假设 href 紧跟 <a>
_REPO_H2 = re.compile(r'<h2 class="h3 lh-condensed">\s*<a[^>]*?href="/([^"/]+)/([^"/]+)"', re.S)
_DESC = re.compile(r'<p class="col-9 color-fg-muted my-1 pr-4">\s*(.*?)\s*</p>', re.S)
_LANG = re.compile(r'itemprop="programmingLanguage">([^<]+)<')
_TODAY = re.compile(r'([\d,]+)\s+stars\s+today')


def _num(s: str | None) -> int | None:
    if not s:
        return None
    try:
        return int(s.replace(",", "").strip())
    except ValueError:
        return None


def parse_trending(since: str = "daily", lang: str | None = None,
                   token: str | None = None) -> list[dict]:
    url = "https://github.com/trending"
    if lang:
        url += "/" + urllib.parse.quote(lang)
    url += f"?since={since}"
    page = http_get(url, token)
    if not page:
        return []
    out = []
    for block in re.split(r'<article class="Box-row">', page)[1:]:
        block = block.split("</article>")[0]
        m = _REPO_H2.search(block)
        if not m:
            continue
        owner, name = m.group(1), m.group(2)
        full = f"{owner}/{name}"
        desc = _DESC.search(block)
        language = _LANG.search(block)
        stars = None
        sm = re.search(r'href="/%s/%s/stargazers"[^>]*>(.*?)</a>' % (re.escape(owner), re.escape(name)),
                       block, re.S)
        if sm:
            stars = _num(re.sub(r"<[^>]+>", "", sm.group(1)))
        today = _TODAY.search(block)
        out.append({
            "repo": full,
            "url": f"https://github.com/{full}",
            "desc": html.unescape(re.sub(r"<[^>]+>", "", desc.group(1))).strip() if desc else "",
            "lang": language.group(1).strip() if language else None,
            "stars": stars,
            "stars_today": _num(today.group(1)) if today else None,
            "since": since,
            "source": "trending",
            "desc_rank": 2,
        })
    return out


# ------------------------------------------------------------------ 2. curated
_LINK = re.compile(r'github\.com/([A-Za-z0-9_.\-]+)/([A-Za-z0-9_.\-]+)')
_TABLE_ROW = re.compile(r'^\|\s*\[([^\]]+)\]\((?:https?://)?github\.com/([^)/]+)/([^)/]+)/?\)')


_DESC_BLACKLIST = {"main", "master", "dev", "skills", "skill", "ok", "mcp",
                   "active", "yes", "no", "n/a", "true", "false"}


def _clean_md(text: str) -> str:
    text = re.sub(r'!\[[^\]]*\]\([^)]*\)', '', text)          # 图片
    text = re.sub(r'\[([^\]]*)\]\([^)]*\)', r'\1', text)       # 链接只留文字
    text = re.sub(r'<[^>]+>', '', text)
    text = re.sub(r'[*_`>]', '', text)
    return re.sub(r'\s+', ' ', text).strip()


def _desc_score(desc: str) -> float:
    """判断一段文本"像不像简介"：目录表的元数据单元格（15 / main / skills / ✅）要判 0。"""
    d = (desc or "").strip()
    if len(d) < 12 or "|" in d or "✅" in d or "❌" in d:
        return 0.0
    if d.startswith("/") or ".md" in d.lower() or "blob/" in d.lower():
        return 0.0
    if d.lower() in _DESC_BLACKLIST or re.fullmatch(r'[\d.\s/%-]+', d):
        return 0.0
    words = len(re.findall(r'[A-Za-z]{2,}', d))
    if words < 3:
        return 0.0
    return min(words, 14) + min(len(d), 200) / 200.0


def _inline_desc(line: str, end_idx: int, is_table: bool) -> str:
    """从榜单行里抠出仓库简介。

    表格行（| 仓库 | 列1 | 列2 |）要逐单元格打分，取最像句子的那个；
    列表行（- [名](url) — 一句描述）直接取尾巴。
    """
    tail = line[end_idx:]
    if is_table:
        # 只认"仓库名后面的第一格"：punkpeye 式表格第一格就是描述；
        # Chat2AnyLLM 式目录表第一格是 Skills 数量（判 0 → 留空），
        # 这样绝不会把 Note 列（quota / rechecked...）当简介。
        cells = [_clean_md(c) for c in tail.lstrip("|").split("|")]
        return cells[0][:200] if cells and _desc_score(cells[0]) > 0 else ""

    tail = _clean_md(tail)                      # 先去 markdown 标记，再剥前缀
    tail = re.sub(r'^[)\s]*[-–—:|·]+\s*', '', tail)
    tail = re.sub(r'^[^\w\u4e00-\u9fff]+', '', tail).strip()   # 残留的 ) * — 等
    if tail.startswith("/") or "blob/" in tail[:40] or ".md" in tail.lower()[:40]:
        return ""                               # 深链尾巴，不是简介
    return tail[:200]


def parse_curated(token: str | None = None) -> dict[str, dict]:
    """返回 {repo: {curated_count, curated_in, categories, desc, desc_rank}}

    顺带把榜单行里的自然语言描述抠出来 —— 这是 1.6 万个仓库唯一的简介来源
    （它们大多拿不到 Search API 的元数据）。
    """
    hits: dict[str, dict] = {}
    for slug, category, weight in CURATED_SOURCES:
        raw = http_get(f"https://raw.githubusercontent.com/{slug}/main/README.md", token)
        if not raw:                                   # 有的仓库还是 master 分支
            raw = http_get(f"https://raw.githubusercontent.com/{slug}/master/README.md", token)
        if not raw:
            log(f"  - {slug}: 拿不到 README，跳过")
            continue
        found: dict[str, str] = {}
        for line in raw.splitlines():
            if "github.com/" not in line:
                continue
            tm = _TABLE_ROW.match(line)
            if tm:                                     # 表格行：一对一
                pairs = [(tm.group(2), tm.group(3))]
            else:
                pairs = [(m.group(1), m.group(2)) for m in _LINK.finditer(line)]

            desc = ""
            fm = _LINK.search(line)
            if fm:
                desc = _inline_desc(line, fm.end(), bool(tm))

            for owner, name in pairs:
                name = name.rstrip(".")
                if owner.lower() in DENY_OWNER:
                    continue
                if name in ("", "blob", "tree", "issues", "pulls", "releases"):
                    continue
                full = f"{owner}/{name}"
                if full.lower() == slug.lower():
                    continue
                # 多份榜单可能各给一版描述，留"最像简介"的那版
                if _desc_score(desc) > _desc_score(found.get(full, "")):
                    found[full] = desc
                else:
                    found.setdefault(full, "")

        for full, desc in found.items():
            entry = hits.setdefault(full, {"curated_count": 0.0, "curated_in": [],
                                           "categories": set(), "desc": "", "desc_rank": 0})
            entry["curated_count"] += weight
            entry["curated_in"].append(slug)
            entry["categories"].add(category)
            if desc and not entry["desc"]:
                entry["desc"] = desc
                entry["desc_rank"] = 1                 # 榜单描述可信度低于仓库官方 description
        log(f"  - {slug}: +{len(found)} 个仓库（权重 {weight}）")
    return hits


# ------------------------------------------------------------------- 3. enrich
def enrich_by_topic(token: str | None = None) -> list[dict]:
    rows: list[dict] = []
    for category, q in TOPIC_QUERIES:
        url = (f"{GH_API}/search/repositories?q={urllib.parse.quote(q)}"
               f"&sort=stars&order=desc&per_page=50")
        data = gh_json(url, token)
        if not data or "items" not in data:
            log(f"  ! 搜索失败：{q}")
            time.sleep(7)
            continue
        for it in data["items"]:
            rows.append({
                "repo": it["full_name"],
                "url": it["html_url"],
                "desc": it.get("description") or "",
                "lang": it.get("language"),
                "stars": it.get("stargazers_count"),
                "forks": it.get("forks_count"),
                "topics": it.get("topics") or [],
                "archived": it.get("archived", False),
                "license": (it.get("license") or {}).get("spdx_id"),
                "pushed": it.get("pushed_at"),
                "created": it.get("created_at"),
                "open_issues": it.get("open_issues_count"),
                "homepage": it.get("homepage") or "",
                "category": category,
                "source": "search",
                "desc_rank": 2,
            })
        log(f"  - 搜索[{category}] {q!r}: {len(data['items'])} 条")
        time.sleep(7)                                  # 10 次/分钟硬限流
    return rows


# -------------------------------------------------------------------- 4. score
def clamp(x: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, x))


def days_since(iso: str | None) -> float | None:
    if not iso:
        return None
    try:
        t = dt.datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError:
        return None
    return (dt.datetime.now(dt.timezone.utc) - t).total_seconds() / 86400


def score(repo: dict, mode: str = "quality") -> tuple[float, dict]:
    """两套权重：
       quality —— 长期口碑：star 存量 + 榜单共识 + 维护活跃
       trend   —— 当日热度：当日新增 star 为主，榜单共识作去噪
    """
    stars = repo.get("stars") or 0
    today = repo.get("stars_today") or 0
    curated = repo.get("curated_count") or 0.0
    d = days_since(repo.get("pushed"))

    raw = {
        "stars": clamp(math.log10(stars) / 5) if stars else 0.0,          # 100k★ -> 1.0
        "growth": clamp(math.log10(1 + today) / 2.3),                     # 200★/天 -> 1.0
        "curated": clamp(curated / 4.0),                                  # 4 份榜单等权 -> 1.0
        "fresh": (1.0 if d is not None and d <= 7 else
                  0.7 if d is not None and d <= 30 else
                  0.4 if d is not None and d <= 90 else
                  0.1 if d is not None and d <= 365 else 0.0),
        "health": 0.0,
        "interest": 0.0,
    }
    if repo.get("license") and repo["license"] != "NOASSERTION":
        raw["health"] += 0.5
    if repo.get("homepage"):
        raw["health"] += 0.25
    if not repo.get("archived"):
        raw["health"] += 0.25

    text = (repo.get("repo", "") + " " + (repo.get("desc") or "") + " "
            + " ".join(repo.get("topics") or [])).lower()
    raw["interest"] = clamp(sum(1 for k in INTEREST_KEYWORDS if k in text) / 4.0)

    weights = WEIGHTS[mode]
    parts = {k: round(raw[k] * weights[k], 1) for k in weights}
    return round(min(sum(parts.values()), 100.0), 1), parts


def merge(pool: dict[str, dict], rows: list[dict]) -> None:
    for r in rows:
        key = r["repo"]
        cur = pool.setdefault(key, {"repo": key, "curated_count": 0.0, "curated_in": [],
                                    "categories": set(), "sources": []})
        if not isinstance(cur.get("categories"), set):
            cur["categories"] = set(cur.get("categories") or [])
        for field, val in r.items():
            if field == "categories":
                cur["categories"] |= set(val or [])
                continue
            if field == "desc_rank":
                continue
            # 简介：官方 description（rank 2）压过榜单行里的手写描述（rank 1）
            if field == "desc":
                rank = r.get("desc_rank") or 0
                if val and (not cur.get("desc") or rank > (cur.get("desc_rank") or 0)):
                    cur["desc"] = val
                    cur["desc_rank"] = rank
                continue
            if val in (None, "", [], 0) and cur.get(field) not in (None, "", []):
                continue
            cur[field] = val
        if r.get("source") and r["source"] not in cur["sources"]:
            cur["sources"].append(r["source"])
        if r.get("category"):
            cur["categories"].add(r["category"])


def classify(repo: dict) -> list[str]:
    cats = set(repo.get("categories") or [])
    text = (repo["repo"] + " " + (repo.get("desc") or "") + " "
            + " ".join(repo.get("topics") or [])).lower()
    if "mcp" in text or "model context protocol" in text:
        cats.add("mcp")
    if re.search(r'\bskills?\b|claude-code|subagent|\bagents?\b', text):
        cats.add("skills")
    cats.add("general")
    return sorted(cats)


# ---------------------------------------------------------------------- 5. main
def build(pool: dict[str, dict], mode: str, limit: int) -> dict:
    ranked = []
    for repo in pool.values():
        s, parts = score(repo, mode)
        repo["score"] = s
        repo["score_parts"] = parts
        repo["categories"] = classify(repo)
        repo["why"] = explain(repo)
        ranked.append(repo)
    ranked.sort(key=lambda r: (r["score"], r.get("stars") or 0), reverse=True)

    def take(pred) -> list[dict]:
        return [compact(r) for r in ranked if pred(r)][:limit]

    return {
        "mode": mode,
        "overall": take(lambda r: True),
        "mcp": take(lambda r: "mcp" in r["categories"]),
        "skills": take(lambda r: "skills" in r["categories"]),
        "trending_pool": take(lambda r: (r.get("stars_today") or 0) > 0),
    }


def explain(r: dict) -> str:
    bits = []
    if r.get("stars_today"):
        bits.append(f"今日 +{r['stars_today']:,}★")
    if r.get("curated_count"):
        n = int(round(r["curated_count"]))
        bits.append(f"被 {len(set(r.get('curated_in') or []))} 份榜单收录")
        if not n:
            bits.append("加权命中")
    if r.get("stars"):
        bits.append(f"共 {r['stars']:,}★")
    if r.get("pushed"):
        d = days_since(r["pushed"])
        if d is not None:
            bits.append(f"{int(d)} 天前更新" if d >= 1 else "今天更新")
    if r.get("license") and r["license"] != "NOASSERTION":
        bits.append(r["license"])
    return " · ".join(bits[:4])


def compact(r: dict) -> dict:
    return {
        "repo": r["repo"],
        "url": r.get("url") or f"https://github.com/{r['repo']}",
        "desc": (r.get("desc") or "")[:220],
        "lang": r.get("lang"),
        "stars": r.get("stars"),
        "stars_today": r.get("stars_today"),
        "license": r.get("license"),
        "pushed": r.get("pushed"),
        "curated_in": sorted(set(r.get("curated_in") or [])),
        "categories": r["categories"],
        "score": r["score"],
        "score_parts": r["score_parts"],
        "why": r["why"],
        "sources": r.get("sources") or [],
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["quality", "trend", "both"], default="both")
    ap.add_argument("--limit", type=int, default=10)
    ap.add_argument("--offline", action="store_true", help="只用 data/pool_raw.json 缓存")
    ap.add_argument("--token", default=os.environ.get("GITHUB_TOKEN"))
    args = ap.parse_args()

    pool: dict[str, dict] = {}
    raw_cache = DATA / "pool_raw.json"

    if args.offline:
        if not raw_cache.exists():
            log("没有缓存，先联网跑一次")
            return 2
        cache = json.loads(raw_cache.read_text("utf-8"))
        for k, v in cache.items():
            v["categories"] = set(v.get("categories") or [])
            pool[k] = v
        log(f"[offline] 载入缓存 {len(pool)} 个仓库")
    else:
        log("① GitHub Trending（daily / weekly）")
        for since in ("daily", "weekly"):
            rows = parse_trending(since, token=args.token)
            log(f"  - since={since}: {len(rows)} 条")
            merge(pool, rows)
            time.sleep(1)

        log("② curated 榜单共识 + 简介")
        curated = parse_curated(args.token)
        log(f"  - 汇总 {len(curated)} 个被任意榜单收录的仓库")
        merge(pool, [{"repo": k,
                      "curated_count": v["curated_count"],
                      "curated_in": v["curated_in"],
                      "categories": list(v["categories"]),
                      "desc": v.get("desc") or "",
                      "desc_rank": v.get("desc_rank") or 0} for k, v in curated.items()])

        log("③ Search API 补元数据（topic 批量）")
        merge(pool, enrich_by_topic(args.token))

        serializable = {}
        for k, v in pool.items():
            v = dict(v)
            v["categories"] = sorted(v.get("categories") or [])
            serializable[k] = v
        raw_cache.write_text(json.dumps(serializable, ensure_ascii=False, indent=1), "utf-8")
        log(f"  - 原始池已缓存：{raw_cache.relative_to(ROOT)}（{len(pool)} 个仓库）")

    out = {"generated_at": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
           "pool_size": len(pool), "boards": {}}
    modes = ["quality", "trend"] if args.mode == "both" else [args.mode]
    for m in modes:
        out["boards"][m] = build(pool, m, args.limit)

    out["sources"] = [s for s, _, _ in CURATED_SOURCES]
    (DATA / "today.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), "utf-8")
    log(f"\n✅ 写入 {(DATA / 'today.json').relative_to(ROOT)}")

    for m in modes:
        log(f"\n===== 榜单：{'质量榜 quality' if m == 'quality' else '趋势榜 trend'} =====")
        for i, r in enumerate(out["boards"][m]["overall"], 1):
            log(f"{i:2d}. [{r['score']:>5}] {r['repo']}  — {r['why']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
