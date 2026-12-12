// The drawer's items: the catalog (written to catalog.json in the cache for the TUI to list)
// and what each one shows. None touches `$`, so tests can call them.

import type { Background, CacheInfo, GitInfo, Limit, ModelInfo, Modes, PlanInfo, PlanMode, PlanTask, ServiceStatus, SessionInfo, SkillsInfo, TokenInfo, Usage, VersionInfo } from '../types'
import { bar, compact, countdown, directoryName, duration, effortColor, filesText, isNewer, modeLabel, percentText, PLAN_MARKS, syncText, tasksText, usageColor } from './format'

// Catppuccin Mocha: keys in blue, values in text.
// The pane's background is not drawn here: it is the theme's composerSidebarBackground.
export const C = {
  text: '#cdd6f4',
  blue: '#89b4fa',
  lavender: '#b4befe',
  flamingo: '#f2cdcd',
  surface: '#45475a',
  green: '#a6e3a1',
  red: '#f38ba8',
  peach: '#fab387',
}

export type Item = {
  id: string
  label: string // the key column in the pane: 9 characters at most, and 8 for all but Directory
  short: string // the label in the statusline when its format is short: 4 characters at most
  name: string // what the TUI lists
  group: string // the TUI lists the items under these, in catalog order
  description: string
  dock: boolean // on by default beside the transcript
  inline: boolean // on by default above the prompt
  statusline: boolean // on by default in `ccdrawu statusline`
}

// The order here is the order on screen
export const ITEMS: readonly Item[] = [
  // Drawn by the pane itself (pets.ts), over the rows beside the transcript and left of the columns above the prompt
  { id: 'pet', label: '宠物', short: '宠物', name: '像素宠物', group: '宠物', description: '像素小宠物：Claude 干活时走动，干完坐下，闲时睡觉；`/ccdrawu pat` 可以摸摸它', dock: true, inline: true, statusline: false },
  { id: 'model', label: '模型', short: '模型', name: '模型', group: '模型', description: '本次会话使用的模型', dock: true, inline: true, statusline: true },
  { id: 'effort', label: '思考', short: '思考', name: '思考强度', group: '模型', description: '最近一次请求的思考强度，从低到高依次为绿、黄、橙、红', dock: true, inline: true, statusline: false },
  { id: 'mode', label: '模式', short: '模式', name: '权限模式', group: '模型', description: 'auto、plan、接受编辑等；按 shift+tab 切换后会在下一步工具完成后显示', dock: true, inline: true, statusline: false },
  { id: 'style', label: '风格', short: '风格', name: '输出风格', group: '模型', description: '在 /config 里设置的输出风格', dock: false, inline: false, statusline: false },
  { id: 'id', label: '会话', short: 'ID', name: '会话 ID', group: '会话', description: '本次会话 ID 的开头部分', dock: false, inline: false, statusline: false },
  { id: 'context', label: '上下文', short: '上下文', name: '上下文', group: '用量', description: '上下文窗口的使用情况', dock: true, inline: true, statusline: true },
  { id: 'window', label: '窗口', short: '窗口', name: '窗口大小', group: '用量', description: '上下文窗口已用的 token 数与窗口上限', dock: false, inline: false, statusline: false },
  { id: 'quota', label: '配额', short: '配额', name: '配额', group: '用量', description: 'Coding Plan 的配额：5 小时、周、月窗口，以及各自的次数与用量明细', dock: true, inline: true, statusline: true },
  { id: 'spend', label: '花费上限', short: '上限', name: '花费上限', group: '用量', description: '网关的花费上限（如果有）', dock: false, inline: false, statusline: false },
  { id: 'cost', label: '花费', short: '花费', name: '会话花费', group: '用量', description: '本次会话到目前为止的花费，与 /cost 统计一致', dock: true, inline: true, statusline: true },
  { id: 'rate', label: '时速', short: '时速', name: '花费速率', group: '用量', description: '本次会话平均每小时花费', dock: false, inline: false, statusline: false },
  { id: 'tokens', label: '令牌', short: '令牌', name: '令牌数', group: '用量', description: '抽屉加载以来主对话的输入、输出与缓存 token 数', dock: false, inline: false, statusline: false },
  { id: 'speed', label: '速度', short: '速度', name: '生成速度', group: '用量', description: '最近一次回复每秒输出的 token 数', dock: false, inline: false, statusline: false },
  { id: 'uptime', label: '运行时长', short: '时长', name: '时长与轮数', group: '活动', description: '会话已运行的时长，以及轮数', dock: true, inline: true, statusline: false },
  { id: 'cache', label: '缓存', short: '缓存', name: '缓存命中率', group: '活动', description: '最近一次请求中由提示缓存提供的比例', dock: true, inline: true, statusline: false },
  { id: 'compact', label: '压缩', short: '压缩', name: '压缩次数', group: '活动', description: '上下文被压缩的次数', dock: true, inline: true, statusline: false },
  { id: 'tasks', label: '任务', short: '任务', name: '后台任务', group: '活动', description: '当前运行的 subagent，以及 Claude 上次回复时后台的 shell、monitor 和 workflow', dock: true, inline: true, statusline: false },
  { id: 'plan', label: '计划', short: '计划', name: '任务计划', group: '活动', description: '本会话的任务计划：已完成数与总数，以及正在做的那一条', dock: true, inline: true, statusline: false },
  { id: 'skills', label: '技能', short: '技能', name: '技能', group: '活动', description: '本次会话运行过的技能，以及最近一个', dock: false, inline: false, statusline: false },
  { id: 'git', label: 'Git', short: 'Git', name: 'Git 分支与改动', group: '工作区', description: '当前分支，以及相对 HEAD 新增和删除的行数', dock: true, inline: true, statusline: true },
  { id: 'sync', label: '同步', short: '同步', name: '领先与落后', group: '工作区', description: '相对 upstream 领先和落后的提交数', dock: false, inline: false, statusline: false },
  { id: 'files', label: '文件', short: '文件', name: '改动文件', group: '工作区', description: '已暂存、已修改和新增的文件', dock: false, inline: false, statusline: false },
  { id: 'commit', label: '提交', short: '提交', name: '提交哈希', group: '工作区', description: 'HEAD 的短哈希', dock: false, inline: false, statusline: false },
  { id: 'repo', label: '仓库', short: '仓库', name: '仓库', group: '工作区', description: 'origin 的 owner/repo，worktree 会话下还有 worktree 名', dock: false, inline: false, statusline: false },
  { id: 'path', label: '路径', short: '路径', name: '工作目录', group: '工作区', description: '本次会话的工作目录', dock: true, inline: true, statusline: false },
  { id: 'directory', label: '目录', short: '目录', name: '目录名', group: '工作区', description: '工作目录的名字，不含完整路径', dock: false, inline: false, statusline: false },
  { id: 'version', label: '版本', short: '版本', name: 'Claude Code 版本', group: '关于', description: '当前版本，有新版时会提示', dock: true, inline: true, statusline: false },
  { id: 'ccdrawu', label: 'ccdrawu', short: 'ccdrawu', name: 'ccdrawu 版本', group: '关于', description: '抽屉自身的版本', dock: true, inline: true, statusline: false },
  { id: 'status', label: '服务状态', short: '状态', name: 'Claude 服务状态', group: '关于', description: 'status.claude.com：正常显示绿色，异常显示橙色或红色', dock: false, inline: false, statusline: false },
]

// Everything an item may show, as the drawer holds it
export type Snapshot = {
  usage: Usage | null
  model: ModelInfo | null
  git: GitInfo | null
  path: string
  turns: number
  cache: CacheInfo | null
  tokens: TokenInfo
  session: SessionInfo
  status: ServiceStatus | null
  skills: SkillsInfo
  plan: PlanInfo | null
  planMode: PlanMode
  planExpanded: boolean
  quotaExpanded: boolean
  barStyle?: string
  compacts: number
  agents: number
  background: Background // by type, as of Claude's last reply
  version: VersionInfo | null
  drawer: string | null // ccdrawu's own version, from its plugin.json
  modes: Modes
  now: number
}

export type Seg = { text: string; color: string; bold?: boolean; wrap?: 'truncate-end' | 'truncate-start' }

// What a row of an item's own does when it is pressed. The mod's own layer turns it into a button;
// this stays a plain tag, so the item's own code touches no engine
export type RowAction =
  | { kind: 'mode' } // the plan row: switch between all the tasks and the ones not done yet
  | { kind: 'expand' } // the plan row: show every task
  | { kind: 'collapse' } // the plan row: fold them again
  | { kind: 'quota-expand' } // the quota row: show every quota of the provider
  | { kind: 'quota-collapse' } // the quota row: fold them again

// A row of an item's own: the text in it, and what it does when it is pressed
export type Row = { segs: Seg[]; action?: RowAction; hover?: Hover }

// What a row looks like while the pointer is over it: the surface's own style overrides. The
// surface applies them to the nearest keyed Box, so a row that has one is what lights up
export type Hover = {
  color?: string
  backgroundColor?: string
  dimColor?: boolean
  bold?: boolean
}

// What an item shows. Beside the transcript a meter draws a bar, `resets` and `below` take a row of
// their own (so a long value wraps whole) and `cutStart` keeps the end of a value too long for the row;
// `rows` are rows of their own under it, for an item that lists things; `label` names the row's key,
// when the value knows a better name for it than the item does; above the prompt all is text on one row
export type View = {
  value: Seg[]
  meter?: number
  resets?: string
  below?: Seg[]
  rows?: Row[]
  label?: string
  cutStart?: boolean
}

// What an item shows before it has a value, or where it has none: its row is there all the same, so the
// rows after it do not move when the value comes
export const NO_VALUE = '-'

// A limit's bar and countdown; its resets row is there before them too
function limitView(limit: Limit | undefined, now: number): View {
  if (limit === undefined) return { value: [{ text: NO_VALUE, color: C.text }], resets: NO_VALUE }
  return {
    value: [{ text: percentText(limit.percentUsed), color: usageColor(limit.percentUsed) }],
    meter: limit.percentUsed,
    resets: limit.resetsAt === undefined ? NO_VALUE : countdown(Date.parse(limit.resetsAt) - now),
    label: limit.label,
  }
}

// An item's view; undefined only for the pet, which the pane draws itself, and an id the catalog does not have
export function view(id: string, s: Snapshot): View | undefined {
  if (id === 'pet' || !ITEMS.some(item => item.id === id)) return undefined
  return held(id, s) ?? { value: [{ text: NO_VALUE, color: C.text }] }
}

// How many tasks the plan row lists, so it does not fill the pane past what fits
const PLAN_MAX_ROWS = 12

// How wide a quota window's bar is, in cells: the row also holds the name, the percentage and the
// countdown, and the pane is narrow
const QUOTA_BAR_WIDTH = 6

// A task's row: its mark, then its number, then what it says while it is in progress, else its
// subject. A task that is done or skipped is dimmed; one in progress says what it is doing.
function planRow(t: PlanTask): Row {
  const mark = PLAN_MARKS[t.status] ?? PLAN_MARKS.pending
  const dim = t.status === 'completed' || t.status === 'skipped'
  const markColor =
    t.status === 'completed' ? C.green : t.status === 'in_progress' ? C.blue : t.status === 'blocked' ? C.peach : C.surface
  const text = t.status === 'in_progress' ? (t.activeForm ?? t.subject) : t.subject
  return {
    segs: [
      { text: `${mark} `, color: markColor },
      { text: `§${t.id} `, color: C.surface },
      { text, color: dim ? C.surface : C.text, wrap: 'truncate-end' },
    ],
  }
}

// A window of the quota: its name as the provider calls it, its bar, how much of it is used, and when
// it resets
function quotaRow(l: Limit, now: number, style: string | undefined): Seg[] {
  const b = bar(l.percentUsed, QUOTA_BAR_WIDTH, style)
  const color = usageColor(l.percentUsed)
  const segs: Seg[] = [{ text: (l.label ?? l.kind) + ' ', color: C.text }]
  segs.push({ text: b.filled, color })
  segs.push({ text: b.empty, color: C.surface })
  segs.push({ text: ' ' + percentText(l.percentUsed), color })
  if (l.resetsAt !== undefined) {
    segs.push({ text: ' ' + countdown(Date.parse(l.resetsAt) - now), color: C.surface })
  }
  return segs
}

// What an item holds, or undefined while it holds nothing
function held(id: string, s: Snapshot): View | undefined {
  const text = (value: string, color: string = C.text): View => ({ value: [{ text: value, color }] })
  const limit = (kind: string) => limitView(s.usage?.limits.find(l => l.kind === kind), s.now)

  switch (id) {
    case 'model':
      return s.model === null ? undefined : { value: [{ text: s.model.name, color: C.lavender, bold: true }] }
    case 'effort':
      return s.model?.effort === undefined ? undefined : text(s.model.effort, effortColor(s.model.effort))
    case 'mode':
      return s.modes.permission === undefined ? undefined : text(modeLabel(s.modes.permission))
    case 'context': {
      const percent = s.usage?.contextPercent ?? 0
      return { value: [{ text: percentText(percent), color: usageColor(percent) }], meter: percent }
    }
    case 'quota': {
      // Every quota that can be asked for goes in here: the coding plan's windows (5 hours, a week,
      // a month) by default, and the rest — a model's own count, a tool's calls, the last day's
      // usage — folded away until the user asks for them
      const periods = (s.usage?.limits ?? []).filter(l => l.kind === 'five_hour' || l.kind === 'seven_day')
      if (periods.length === 0) return undefined
      const rows: Row[] = []
      for (const l of periods) rows.push({ segs: quotaRow(l, s.now, s.barStyle) })
      const quotas = s.usage?.quotas ?? []
      if (s.quotaExpanded) {
        for (const q of quotas) {
          rows.push({ segs: [{ text: `${q.label} ${q.window}  ${q.value}`, color: C.surface }] })
        }
        rows.push({
          segs: [{ text: '[收起]', color: C.surface }],
          action: { kind: 'quota-collapse' },
          hover: { color: C.blue },
        })
      } else if (quotas.length > 0) {
        rows.push({
          segs: [{ text: `[展开] ${quotas.length} 项`, color: C.surface }],
          action: { kind: 'quota-expand' },
          hover: { color: C.blue },
        })
      }
      // The row's own value: the windows at a glance, coloured by the tightest of them
      const tightest = periods.reduce((a, b) => (b.percentUsed > a.percentUsed ? b : a))
      return {
        value: [
          { text: periods.map(l => percentText(l.percentUsed)).join('｜'), color: usageColor(tightest.percentUsed) },
        ],
        rows,
      }
    }
    case 'spend':
      return limit('spend_limit')
    case 'cost':
      return s.usage?.costUsd === undefined ? undefined : text('$' + s.usage.costUsd.toFixed(2))
    case 'uptime':
      return text((s.usage ? duration(s.now - s.usage.startedAt) : NO_VALUE) + ` · ${s.turns} turns`)
    case 'cache':
      return s.cache && s.cache.total > 0 ? text(percentText((s.cache.read / s.cache.total) * 100)) : undefined
    case 'compact':
      return text(String(s.compacts))
    case 'tasks':
      return text(tasksText(s.agents, s.background))
    case 'plan': {
      const p = s.plan
      if (p === null) return undefined
      const percent = p.total === 0 ? 0 : (p.done / p.total) * 100
      // Only the ones not done yet, or all of them
      const todo = p.tasks.filter(t => t.status !== 'completed' && t.status !== 'skipped')
      const listed = s.planMode === 'remaining' ? todo : p.tasks
      const folded = listed.length > PLAN_MAX_ROWS
      const shown = s.planExpanded || !folded ? listed : listed.slice(0, PLAN_MAX_ROWS)
      const rows: Row[] = []
      // One button for the two shapes: every task, or only the ones not done yet
      rows.push({
        segs: [{ text: s.planMode === 'remaining' ? '[未完成]' : '[全部]', color: C.lavender }],
        action: { kind: 'mode' },
        hover: { color: C.blue },
      })
      // The tasks, one row each. A task is not pressed: its description is a paragraph, and a row
      // that holds one takes the rows under it out of place
      for (const t of shown) {
        rows.push(planRow(t))
      }
      // Folded: a button to show them all, and one to fold them again
      if (folded && !s.planExpanded) {
        rows.push({
          segs: [{ text: `…还有 ${listed.length - shown.length} 条 · [展开]`, color: C.surface }],
          action: { kind: 'expand' },
          hover: { color: C.blue },
        })
      } else if (folded && s.planExpanded) {
        rows.push({ segs: [{ text: '[收起]', color: C.surface }], action: { kind: 'collapse' }, hover: { color: C.blue } })
      }
      return {
        value: [{ text: `${p.done}/${p.total}`, color: usageColor(percent) }],
        meter: percent,
        below: p.current === undefined ? undefined : [{ text: p.current, color: C.text }],
        rows,
      }
    }
    case 'git':
      if (!s.git) return text('not a repo')
      return {
        value: [{ text: s.git.branch, color: C.text }],
        below: [
          { text: '+' + s.git.added, color: C.green },
          { text: ' -' + s.git.removed, color: C.red },
        ],
      }
    case 'path':
      return { ...text(s.path), cutStart: true }
    case 'directory':
      return text(directoryName(s.path))
    case 'version': {
      const v = s.version
      if (!v) return undefined
      const newer = v.latest !== undefined && isNewer(v.latest, v.current)
      return { value: [{ text: v.current, color: C.text }, ...(newer ? [{ text: '  ↑ ' + v.latest, color: C.peach }] : [])] }
    }
    case 'ccdrawu':
      return s.drawer ? text(s.drawer) : undefined
    case 'style':
      return s.session.outputStyle ? text(s.session.outputStyle) : undefined
    case 'id':
      return s.session.id ? text(s.session.id.slice(0, 8)) : undefined
    case 'window': {
      const u = s.usage
      if (u?.contextWindow === undefined) return undefined
      return text(`${compact(u.contextTokens ?? 0)} / ${compact(u.contextWindow)}`)
    }
    case 'rate': {
      // From a minute on: before that one request makes the hourly figure jump about
      const hours = s.usage ? (s.now - s.usage.startedAt) / 3_600_000 : 0
      if (s.usage?.costUsd === undefined || hours < 1 / 60) return undefined
      return text(`$${(s.usage.costUsd / hours).toFixed(2)}/h`)
    }
    case 'tokens': {
      const t = s.tokens
      if (t.input + t.output + t.cacheRead + t.cacheWrite === 0) return undefined
      return text(`in ${compact(t.input)} · out ${compact(t.output)} · cache ${compact(t.cacheRead + t.cacheWrite)}`)
    }
    case 'speed':
      return s.tokens.speed === undefined ? undefined : text(`${Math.round(s.tokens.speed)} tok/s`)
    case 'skills':
      return text(s.skills.count === 0 ? 'none' : `${s.skills.count}` + (s.skills.last ? ` · last ${s.skills.last}` : ''))
    case 'sync':
      if (!s.git) return text('not a repo')
      return text(s.git.ahead === undefined ? 'no upstream' : syncText(s.git.ahead, s.git.behind ?? 0))
    case 'files':
      if (!s.git) return text('not a repo')
      return s.git.staged === undefined ? undefined : text(filesText(s.git.staged, s.git.unstaged ?? 0, s.git.untracked ?? 0))
    case 'commit':
      if (!s.git) return text('not a repo')
      return text(s.git.sha ?? 'no commits')
    case 'repo': {
      const g = s.git
      if (!g) return text('not a repo')
      if (!g.repo && !g.worktree) return text('no origin')
      return text([g.repo, g.worktree].filter(Boolean).join(' · '))
    }
    case 'status': {
      if (!s.status) return undefined
      const color = s.status.indicator === 'none' ? C.green : s.status.indicator === 'minor' ? C.peach : C.red
      return text(s.status.description, color)
    }
  }
  return undefined
}
