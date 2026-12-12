import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type {
  Background,
  CacheInfo,
  Config,
  GitInfo,
  Kit,
  Limit,
  ModelInfo,
  Modes,
  PlanInfo,
  PlanMode,
  QuotaRow,
  MessageRow,
  MessageFilter,
  PaneView,
  ServiceStatus,
  SessionInfo,
  SkillsInfo,
  TokenInfo,
  Toy,
  Usage,
  VersionInfo,
} from '../types'
import {
  BALL,
  BALL_INK,
  BALL_LEFT,
  drawnCells,
  keptDraws,
  KIT_WIDTH,
  kitCells,
  kitDrawing,
  kitLeft,
  kitsFor,
  kitsTick,
  LIFT_ROOM,
  PET_HEIGHT,
  PET_START,
  PET_TICK,
  petCells,
  petCoat,
  petEvent,
  petLook,
  petSpecies,
  petTick,
  TRACK,
  WALK_HEIGHT,
  type PetEvent,
  type Run,
  type Under,
} from './pets'
import { BOX_INK, groundUnder, PILE_WIDTH, pileDrawing, pileHeights, pileOf } from './pile'
import { OWL_WIDTH, shellLook, shownToys, toyAt, toyCells, toyDrawing, toyHit, toyInk, toyLeft, toysFor, toysTick } from './toys'
import { registerCommands } from './commands'
import {
  bar,
  compactCount,
  countBackground,
  parseShortstat,
  parseStatusV2,
  percentText,
  planFrom,
  sessionTasks,
  repoFromRemote,
  shortPath,
  usageColor,
  type TaskFile,
} from './format'
import { C, ITEMS, view, type RowAction, type Seg, type Snapshot, type View } from './items'
import {
  cellWidth,
  chunk,
  COLUMN_GAP,
  columnRows,
  DOCTOR_HINT,
  drawerShows,
  drawerWanted,
  enabledItems,
  inlineValue,
  type Manual,
  padEndCells,
  parseConfig,
  unreadReason,
  configMisfits,
  type Placement,
  segWidth,
  showsAnywhere,
  truncateCells,
} from './layout'
import { claudeDir, locations } from './paths'
import { statuslineFile } from './statusline'

const PANE = 'ccdrawu'
const PANE_OPEN = { id: PANE, title: 'Status', columns: 34 } as const
const LABEL = 9 // key column width beside the transcript: keys of 8 characters, and a space; wider while a longer one shows

const usage = atom({ plugin: 'ccdrawu', key: 'usage' } as const, null as Usage | null)
const model = atom({ plugin: 'ccdrawu', key: 'model' } as const, null as ModelInfo | null)
const git = atom({ plugin: 'ccdrawu', key: 'git' } as const, null as GitInfo | null)
const path = atom({ plugin: 'ccdrawu', key: 'path' } as const, '')
const turns = atom({ plugin: 'ccdrawu', key: 'turns' } as const, 0)
const cache = atom({ plugin: 'ccdrawu', key: 'cache' } as const, null as CacheInfo | null)
const tokens = atom({ plugin: 'ccdrawu', key: 'tokens' } as const, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } as TokenInfo)
const sessionInfo = atom({ plugin: 'ccdrawu', key: 'session' } as const, {} as SessionInfo)
const service = atom({ plugin: 'ccdrawu', key: 'status' } as const, null as ServiceStatus | null)
const skills = atom({ plugin: 'ccdrawu', key: 'skills' } as const, { count: 0 } as SkillsInfo)
const plan = atom({ plugin: 'ccdrawu', key: 'plan' } as const, null as PlanInfo | null)

// A row of the conversation, as the transcript holds it: one line of it, the way the pane shows it
function messageLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

// The conversation's rows, as the transcript holds them: the id each has, who wrote it, and its text.
// The pane lists them, and a click points the transcript at that row.
const messages = atom({ plugin: 'ccdrawu', key: 'messages' } as const, [] as MessageRow[])
// Which of the pane's two views is shown: the figures, or the conversation
const paneView = atom({ plugin: 'ccdrawu', key: 'paneView' } as const, 'overview' as PaneView)
// Where the reading of the conversation stands: the last row read (the anchor the next read goes on
// from) and whether the whole of it has been read
const messageState = atom({ plugin: 'ccdrawu', key: 'messageState' } as const, { cursor: '', all: false })
// Which of the conversation's rows are listed
const messageFilter = atom({ plugin: 'ccdrawu', key: 'messageFilter' } as const, 'brief' as MessageFilter)
// Which row of the content the window starts at (-1 for the last of them). The pane itself does not
// scroll: we draw the window and the pane stays at the top, so the pet and the tabs keep their place
// and the rows below them never show through them
const paneOffset = atom({ plugin: 'ccdrawu', key: 'paneOffset' } as const, 0)
// How many rows the window shows, and how many rows there are: the render works them out and the
// scroll hook uses them. Plain variables, not a state value: a redraw must not set them, or the
// pane would redraw again and again
let paneHeight = 10
let paneTotal = 0

// The words on the two tabs. English is "overview" and "message"; the fork's interface is Chinese,
// and this is the one place that says so (the i18n task is #1)
const OVERVIEW_LABEL = '总览'
const MESSAGE_LABEL = '消息'

// The words on the switch that says how much of the conversation is listed
const FILTER_LABELS: Record<MessageFilter, string> = {
  user: '仅用户',
  brief: '精简',
  all: '全部',
}

// How many of the newest rows of the conversation are read: the most the host gives at once
const MESSAGE_ALL = 4096

// A row of the conversation, as the host gives it
type Message = { role?: string; text?: string; uuid?: string; toolResults?: unknown[] }

// Read the conversation's rows: the whole of it the first time, and what came after the last row
// since — the transcript grows a few rows a turn, and reading all of it each time is work.
// said: whether to say what came back, under the prompt
// incremental: whether what came after the last row is enough
async function refreshMessages($: Engine, said = false, incremental = false): Promise<void> {
  const st = await read($, messageState)
  let rows: Message[] | undefined
  if (incremental && st.all && st.cursor !== '') {
    const more = await $.session.messages({ after: st.cursor }).catch(() => undefined)
    if (Array.isArray(more)) rows = more
  }
  let whole = false
  if (rows === undefined) {
    // The whole of it: the session from its start. last, and not a plain read, because the rows
    // carry their id only on a read that names last, after or name — and the id is what the pane
    // points the transcript at. An anchor that is gone (the row was cleared, rewound, or a
    // compaction took it) brings us here too
    const all = await $.session.messages({ last: MESSAGE_ALL }).catch(() => undefined)
    if (!Array.isArray(all)) {
      if (said) await $.ui.status('ccdrawu: 对话读不出来').catch(() => undefined)
      return
    }
    rows = all
    whole = true
  }
  const msgs: MessageRow[] = whole ? [] : await read($, messages)
  let cursor = st.cursor
  for (const m of rows) {
    if (m.uuid !== undefined && m.uuid !== '') cursor = m.uuid
    if (m.uuid === undefined || m.uuid === '') continue
    // A tool result is a user row too, but it is not the person's word, so it is left out
    if (m.role === 'user' && m.toolResults !== undefined && m.toolResults.length > 0) continue
    const text = messageLine(m.text ?? '')
    if (text === '') continue
    if (msgs.some(x => x.id === m.uuid)) continue
    msgs.push({ id: m.uuid, role: m.role === 'assistant' ? 'AI' : '你', text })
  }
  await update($, messageState, () => ({ cursor, all: true }))
  await update($, messages, () => msgs)
  if (said) {
    await $.ui.status(`ccdrawu: 对话 ${msgs.length} 条（新读 ${rows.length} 行）`).catch(() => undefined)
  }
}

// The rows the message view lists, by the filter: the person's alone, the person's and the model's
// last word in each exchange, or every row
function filteredMessages(rows: readonly MessageRow[], filter: MessageFilter): MessageRow[] {
  if (filter === 'all') {
    // A round begins with the person's word: a gap between the rounds, so one is told from the next
    const out: (MessageRow | null)[] = []
    for (const r of rows) {
      if (r.role === '你' && out.length > 0) out.push(null)
      out.push(r)
    }
    return out
  }
  if (filter === 'user') return rows.filter(r => r.role === '你')
  // 精简：每一轮留用户那句，和模型这一轮的最后一句
  const out: (MessageRow | null)[] = []
  let i = 0
  while (i < rows.length) {
    if (rows[i].role !== '你') {
      i += 1
      continue
    }
    // A gap between the rounds, so one is told from the next
    if (out.length > 0) out.push(null)
    out.push(rows[i])
    let j = i + 1
    while (j < rows.length && rows[j].role === 'AI') j += 1
    if (j > i + 1) out.push(rows[j - 1])
    i = j
  }
  return out
}

// Point the transcript at a row: it moves only while this answers the person's own input, which a
// click is
async function jumpToMessage($: Engine, id: string): Promise<void> {
  await $.ui.scroll({ to: { requestId: id }, block: 'center' }).catch(() => undefined)
}

// Which tasks the plan row lists: all of them, only the ones not done yet, or all of them unfolded.
// The config's default, which a session changes for itself with /ccdrawu plan <action>
const planMode = atom({ plugin: 'ccdrawu', key: 'planMode' } as const, 'all' as PlanMode)
// Whether the plan's tasks are all shown or folded past a dozen, and which task's description is open
const planExpanded = atom({ plugin: 'ccdrawu', key: 'planExpanded' } as const, false)
// Whether the provider's other quotas are folded away or listed
const quotaExpanded = atom({ plugin: 'ccdrawu', key: 'quotaExpanded' } as const, false)
const compacts = atom({ plugin: 'ccdrawu', key: 'compacts' } as const, 0)
const agents = atom({ plugin: 'ccdrawu', key: 'agents' } as const, 0)
const background = atom({ plugin: 'ccdrawu', key: 'background' } as const, {} as Background)
const version = atom({ plugin: 'ccdrawu', key: 'version' } as const, null as VersionInfo | null)
const drawer = atom({ plugin: 'ccdrawu', key: 'drawer' } as const, null as string | null)
const modes = atom({ plugin: 'ccdrawu', key: 'modes' } as const, {} as Modes)
const now = atom({ plugin: 'ccdrawu', key: 'now' } as const, 0)
const pet = atom({ plugin: 'ccdrawu', key: 'pet' } as const, PET_START)
const kits = atom({ plugin: 'ccdrawu', key: 'kits' } as const, [] as Kit[])
const toys = atom({ plugin: 'ccdrawu', key: 'toys' } as const, [] as Toy[])
const monitors = atom({ plugin: 'ccdrawu', key: 'monitors' } as const, [] as string[])
const configIssue = atom({ plugin: 'ccdrawu', key: 'configIssue' } as const, null as string | null)
const config = atom({ plugin: 'ccdrawu', key: 'config' } as const, {} as Config)
// Kept by the host, so a reload keeps what /ccdrawu set
const manual = atom({ plugin: 'ccdrawu', key: 'manual' } as const, null as Manual)

// MiniMax Coding Plan 的配额。general 是 Claude 用的那个模型，给的是百分比；别的模型（video 那种）
// 给的是次数 —— 它的百分比恒为 100，只数次数
type MmRemain = {
  model_name: string
  current_interval_remaining_percent: number
  current_weekly_remaining_percent: number
  end_time: number
  weekly_end_time: number
  current_interval_total_count?: number
  current_interval_usage_count?: number
  current_weekly_total_count?: number
  current_weekly_usage_count?: number
}

// 智谱 GLM Coding Plan 的配额，/api/monitor/usage/quota/limit 返回的：TOKENS_LIMIT 是 5 小时
// 提示窗口（number 是窗口的小时数），TIME_LIMIT 是月度 MCP 工具用量（search / web-reader /
// zread 的次数）。percentage 是已用百分比，nextResetTime 是毫秒时间戳（有时没有）
type GlmRemain = {
  type?: string
  number?: number
  percentage?: number
  nextResetTime?: number
  usage?: number
  currentValue?: number
  usageDetails?: { modelCode?: string; usage?: number }[]
}

// 插件自己的设置：manifest 的 userConfig 里声明的，Claude Code 在启用插件时问用户要，register 时交过来。
// 用户填了就用它；没填就用 settings 里发请求那把（同一个服务商的同一把 key）
let minimaxKey = ''
let minimaxBase = ''

// 一家服务商的配额：占那两格的窗口，和展开后才列的明细
type ProviderPlan = { limits: Limit[]; quotas: QuotaRow[] }

// 取一次用一阵：每轮都问太吵，配额自己也算请求。带上 origin：会话中途换服务商（换 key 重新指了
// 别家）时，别家不读这家的缓存
let planCache: { at: number; origin: string; plan: ProviderPlan } | undefined
const MM_TTL = 5 * 60_000

// 第三方平台的配额，按主机名分派：MiniMax 或智谱 GLM。第三方 API 下 Claude 官方的限额是空的，
// 所以把它填进那两格：语义一样（一段窗口内已用多少、多久重置），位置也一样，抽屉不用加新的行
async function providerLimits($: Engine): Promise<ProviderPlan | undefined> {
  // settings 的 env 里就是发请求用的那把 key（ANTHROPIC_AUTH_TOKEN）和端点地址（ANTHROPIC_BASE_URL）：
  // 同一个服务商的同一把凭证，直接用，不必再填一遍。读的是 Claude Code 已经加载好的那份 settings，
  // 不是自己去开某个文件（refreshModelName 取 effort level 也是这么读的）
  const env = (await $.settings.read({ key: 'env' }).catch(() => undefined)) as
    | Record<string, string>
    | undefined
  const key = minimaxKey !== '' ? minimaxKey : (env?.ANTHROPIC_AUTH_TOKEN ?? '')
  if (key === '') return undefined
  // 地址：用户填的优先；没填就用 ANTHROPIC_BASE_URL 推
  const base = minimaxBase !== '' ? minimaxBase : (env?.ANTHROPIC_BASE_URL ?? '')
  if (base === '') return undefined
  // 看的是主机名，不是整条地址：中转服务的路径里也可能带别家的名字，那不是它自己的接口
  let url: URL
  try {
    url = new URL(base)
  } catch {
    return undefined
  }
  const now = await $.clock.now()
  // origin 只留协议和主机，路径（/anthropic 之类）丢掉；换服务商后不读另一家的缓存
  if (planCache !== undefined && planCache.origin === url.origin && now - planCache.at < MM_TTL) {
    return planCache.plan
  }
  let plan: ProviderPlan | undefined
  if (/minimax/i.test(url.hostname)) plan = await minimaxPlan($, url.origin, key)
  else if (/(^|\.)bigmodel\.cn$/i.test(url.hostname) || /(^|\.)z\.ai$/i.test(url.hostname)) {
    plan = await glmPlan($, url.origin, key)
    if (plan !== undefined) plan.quotas.push(...(await glmUsage($, url.origin, key)))
  }
  if (plan !== undefined) planCache = { at: now, origin: url.origin, plan }
  return plan
}

// MiniMax：general 给百分比（5 小时窗口与周窗口），别的模型（video）给次数
async function minimaxPlan($: Engine, origin: string, key: string): Promise<ProviderPlan | undefined> {
  const res = await $.http
    .fetch(`${origin}/v1/api/openplatform/coding_plan/remains`, {
      headers: { Authorization: `Bearer ${key}` },
    })
    .catch(() => undefined)
  if (res === undefined || !res.ok) return undefined
  let body: { model_remains?: MmRemain[] }
  try {
    body = JSON.parse(res.text) as { model_remains?: MmRemain[] }
  } catch {
    return undefined
  }
  // general 是 Claude 用的那个模型
  const all = body.model_remains ?? []
  const g = all.find(m => m.model_name === 'general')
  if (g === undefined) return undefined
  const limits: Limit[] = [
    {
      kind: 'five_hour',
      percentUsed: 100 - g.current_interval_remaining_percent,
      resetsAt: new Date(g.end_time).toISOString(),
      label: '5小时',
    },
    {
      kind: 'seven_day',
      percentUsed: 100 - g.current_weekly_remaining_percent,
      resetsAt: new Date(g.weekly_end_time).toISOString(),
      label: '周',
    },
  ]
  // 别的模型的次数配额：百分比恒为 100，只数次数，列在展开的那一段
  const quotas: QuotaRow[] = []
  for (const m of all) {
    if (m.model_name === 'general') continue
    if ((m.current_interval_total_count ?? 0) > 0) {
      quotas.push({
        label: m.model_name,
        window: '5小时',
        value: `${m.current_interval_usage_count ?? 0} / ${m.current_interval_total_count} 次`,
      })
    }
    if ((m.current_weekly_total_count ?? 0) > 0) {
      quotas.push({
        label: m.model_name,
        window: '周',
        value: `${m.current_weekly_usage_count ?? 0} / ${m.current_weekly_total_count} 次`,
      })
    }
  }
  return { limits, quotas }
}

// 智谱的近 24h 用量，模型与工具各一个接口返回的
type GlmModelUsage = {
  data?: {
    totalUsage?: {
      totalModelCallCount?: number
      totalTokensUsage?: number
      modelSummaryList?: { modelName?: string; totalTokens?: number }[]
    }
  }
}

type GlmToolUsage = {
  data?: {
    totalUsage?: {
      toolSummaryList?: { toolCode?: string; toolName?: string; totalUsageCount?: number }[]
    }
  }
}

// 时间窗：昨天此刻到今天此刻的末尾，智谱要 yyyy-MM-dd HH:mm:ss（空格要编码，否则 URL 非法）
function glmTimeRange(now: number): string {
  const two = (n: number) => String(n).padStart(2, '0')
  const fmt = (t: Date) =>
    `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())} ${two(t.getHours())}:${two(t.getMinutes())}:${two(t.getSeconds())}`
  const end = new Date(now)
  end.setMinutes(59, 59, 0)
  const start = new Date(now - 24 * 3600_000)
  start.setMinutes(0, 0, 0)
  return `?startTime=${encodeURIComponent(fmt(start))}&endTime=${encodeURIComponent(fmt(end))}`
}

// 智谱的近 24h 用量：各模型用了多少 token，各工具被调了多少次。这是用量报表，不是配额
async function glmUsage($: Engine, origin: string, key: string): Promise<QuotaRow[]> {
  const rows: QuotaRow[] = []
  const range = glmTimeRange(await $.clock.now())
  const headers = { Authorization: key }
  const m = await $.http
    .fetch(`${origin}/api/monitor/usage/model-usage${range}`, { headers })
    .catch(() => undefined)
  if (m !== undefined && m.ok) {
    let body: GlmModelUsage
    try {
      body = JSON.parse(m.text) as GlmModelUsage
    } catch {
      body = {}
    }
    const calls = body.data?.totalUsage?.totalModelCallCount ?? 0
    for (const s of body.data?.totalUsage?.modelSummaryList ?? []) {
      if (s.modelName === undefined) continue
      rows.push({
        label: s.modelName,
        window: '近24h',
        value: `${compactCount(s.totalTokens ?? 0)} token / ${calls} 次`,
      })
    }
  }
  const t = await $.http
    .fetch(`${origin}/api/monitor/usage/tool-usage${range}`, { headers })
    .catch(() => undefined)
  if (t !== undefined && t.ok) {
    let body: GlmToolUsage
    try {
      body = JSON.parse(t.text) as GlmToolUsage
    } catch {
      body = {}
    }
    for (const s of body.data?.totalUsage?.toolSummaryList ?? []) {
      if (s.toolCode === undefined) continue
      rows.push({ label: s.toolCode, window: '近24h', value: `${s.totalUsageCount ?? 0} 次` })
    }
  }
  return rows
}

// 智谱 GLM：5 小时提示窗口与月度 MCP 工具用量。Authorization 不带 Bearer，智谱的监控接口就这么收
async function glmPlan($: Engine, origin: string, key: string): Promise<ProviderPlan | undefined> {
  const res = await $.http
    .fetch(`${origin}/api/monitor/usage/quota/limit`, {
      headers: { Authorization: key },
    })
    .catch(() => undefined)
  if (res === undefined || !res.ok) return undefined
  let body: { data?: { limits?: GlmRemain[] } }
  try {
    body = JSON.parse(res.text) as { data?: { limits?: GlmRemain[] } }
  } catch {
    return undefined
  }
  const all = body.data?.limits ?? []
  const limits: Limit[] = []
  const quotas: QuotaRow[] = []
  // 5 小时提示窗口：number 是窗口的小时数
  const fiveHour = all.find(l => l.type === 'TOKENS_LIMIT' && l.number === 5)
  if (fiveHour?.percentage !== undefined) {
    limits.push({
      kind: 'five_hour',
      percentUsed: fiveHour.percentage,
      resetsAt: fiveHour.nextResetTime === undefined ? undefined : new Date(fiveHour.nextResetTime).toISOString(),
      label: '5小时',
    })
  }
  // 月度：MCP 工具（search / web-reader / zread）的调用次数
  const monthly = all.find(l => l.type === 'TIME_LIMIT')
  if (monthly?.percentage !== undefined) {
    limits.push({
      kind: 'seven_day',
      percentUsed: monthly.percentage,
      resetsAt: monthly.nextResetTime === undefined ? undefined : new Date(monthly.nextResetTime).toISOString(),
      label: '月',
    })
    if (monthly.usage !== undefined) {
      quotas.push({
        label: 'MCP 合计',
        window: '月',
        value: `${monthly.currentValue ?? 0} / ${monthly.usage} 次`,
      })
    }
    for (const d of monthly.usageDetails ?? []) {
      if (d.modelCode === undefined) continue
      quotas.push({ label: d.modelCode, window: '月', value: `${d.usage ?? 0} 次` })
    }
  }
  return limits.length === 0 ? undefined : { limits, quotas }
}

// 上一份取到的第三方限额：请求失败时留着它，抽屉不至于从数字跳回空白
let thirdPartyLimits: Limit[] | undefined
// 上一份取到的第三方明细，同理
let thirdPartyQuotas: QuotaRow[] | undefined

async function refreshUsage($: Engine) {
  const u = await $.session.usage()
  const plan = await providerLimits($)
  if (plan !== undefined) {
    thirdPartyLimits = plan.limits
    thirdPartyQuotas = plan.quotas
  }
  const own = u.rateLimits.map(l => ({
    kind: l.kind,
    percentUsed: l.percentUsed,
    resetsAt: l.resetsAt,
    label: l.kind === 'five_hour' ? '5小时' : l.kind === 'seven_day' ? '周' : undefined,
  }))
  const tp = thirdPartyLimits
  // 第三方那两格优先：官方的限额在第三方 API 下是空的
  const limits = tp === undefined ? own : [...own.filter(l => !tp.some(t => t.kind === l.kind)), ...tp]
  await update($, usage, () => ({
    startedAt: u.startedAt,
    contextPercent: u.context.percent,
    contextTokens: u.context.tokens,
    contextWindow: u.context.window,
    limits,
    quotas: thirdPartyQuotas,
    costUsd: u.cost?.usd,
  }))
}

async function tick($: Engine) {
  const t = await $.clock.now()
  await update($, now, () => t)
}

async function refreshTurns($: Engine) {
  const n = await $.session.turns()
  await update($, turns, () => n)
}

// Before a resumed session sends its first request, take the effort /model saved in settings;
// turn.step's real value replaces it once a request goes out
async function refreshModelName($: Engine) {
  const name = await $.session.model()
  const settings = (await $.settings.read()) as unknown as {
    effortLevel?: string
    modelSettings?: Record<string, { effortLevel?: string } | undefined>
  }
  const configured = settings.modelSettings?.[name]?.effortLevel ?? settings.effortLevel
  await update($, model, m => ({ name, effort: m?.effort ?? configured }))
}

let home: string | undefined
let cacheDir: string | undefined
let configFile: string | undefined
let oldConfigFile: string | undefined
// Claude Code's own folder, where settings.json, projects/ and tasks/ are
let claudeFolder: string | undefined

async function locateFiles($: Engine) {
  // Windows has USERPROFILE, and often no HOME; the TUI's os.UserHomeDir reads them in this order too
  home = (await $.env.get('USERPROFILE')) || (await $.env.get('HOME'))
  if (!home) return
  const localAppData = await $.env.get('LOCALAPPDATA')
  const found = locations({
    home,
    os: localAppData ? 'windows' : await unixName($),
    config: await $.env.get('CCDRAWU__CONFIG'),
    cache: await $.env.get('CCDRAWU__CACHE'),
    xdgConfig: await $.env.get('XDG_CONFIG_HOME'),
    xdgCache: await $.env.get('XDG_CACHE_HOME'),
    localAppData,
    claudeConfig: await $.env.get('CLAUDE_CONFIG_DIR'),
  })
  cacheDir = found.cache
  configFile = found.configFile
  oldConfigFile = found.oldConfigFile
  claudeFolder = found.claudeDir
}

// darwin on macOS, as Go's runtime.GOOS has it, which says where the TUI looks for the cache
async function unixName($: Engine): Promise<string> {
  const run = await $.process.run(['uname', '-s'], { timeoutMs: 3_000 }).catch(() => undefined)
  return run?.stdout.trim().toLowerCase() ?? ''
}

// Write `text` to <cache>/<name> unless it already holds it
async function keepFile($: Engine, name: string, text: string) {
  if (cacheDir === undefined) return
  const target = `${cacheDir}/${name}`
  const current = await $.fs.read(target).catch(() => undefined)
  if (current !== text) await $.fs.write(target, text)
}

// The TUI lists what this version of the mod can show from catalog.json, so it needs no update of its own
async function installCatalog($: Engine) {
  await keepFile($, 'catalog.json', JSON.stringify({ version: 1, items: ITEMS }, null, 2) + '\n')
}

// The TUI writes ~/.config/ccdrawu/config.yaml; every open session looks at it each second and takes
// a change at once. Where there is none, the config.json of 0.1.4 and before, until the TUI moves it; a
// file not there means the catalog's defaults
let configStamp: number | undefined
// The config's stamp when it last could not be read: still so a second on, it is not one caught half written
let unreadStamp: number | undefined
let statusWasShown = false // whether the config read last had the Status row on
// Where the config read last let the drawer show, before the first read
let drawerWas: { dock: boolean; inline: boolean } | undefined
// The command names this session has registered: /ccdrawu, and each alias the config has named
const commands = new Set<string>()

async function refreshConfig($: Engine) {
  if (configFile === undefined || oldConfigFile === undefined) return
  const mtime = (file: string) =>
    $.fs.stat(file).then(
      s => s.mtimeMs,
      () => 0,
    )
  let file = configFile
  let stamp = await mtime(file)
  if (stamp === 0) {
    file = oldConfigFile
    stamp = await mtime(file)
  }
  if (stamp === configStamp) return
  const text = stamp === 0 ? '' : await $.fs.read(file)
  let parsed = stamp === 0 ? {} : parseConfig(text, file === oldConfigFile)
  // Outside the TUI, the file is never touched, the defaults are used for this run, and the pane says what
  // is wrong with it (tdp E3; user, 2026-11-19, tdp #23). Half written: keep what shows and read it again
  // next second; still so a second on, it can't be read: the defaults, and which file and why. Values that
  // do not fit: their defaults, and which keys. ccdrawu, when it opens, asks about the one and writes the
  // other again
  const where = shortPath(file, home)
  let issue: string | null = null
  if (parsed === undefined) {
    if (unreadStamp !== stamp) {
      unreadStamp = stamp
      return
    }
    issue = `${where} can't be read: ${unreadReason(text, file === oldConfigFile) ?? 'not a config'}`
    parsed = {}
  } else {
    unreadStamp = undefined
    const misfits = stamp === 0 ? [] : configMisfits(text, file === oldConfigFile)
    if (misfits.length > 0) issue = `${where}: ${misfits.join(', ')} did not fit`
  }
  if ((await read($, configIssue)) !== issue) await update($, configIssue, () => issue)
  configStamp = stamp
  await update($, config, () => parsed)
  await registerCommands(spec => $.command.register(spec), commands, parsed.alias)
  // The Status row just turned on, or on from the start: its reading now, not at the next 5 minutes
  const shown = showsAnywhere(parsed, 'status')
  if (shown && !statusWasShown) quietly(refreshStatus($))
  statusWasShown = shown
  // The drawer just turned on or off in a place: what /ccdrawu set goes, and open sessions open it, close
  // it, or take it out of a place it is off in. The first read leaves it as session.start has it
  const shows = { dock: drawerShows(parsed, 'dock'), inline: drawerShows(parsed, 'inline') }
  if (drawerWas !== undefined && (shows.dock !== drawerWas.dock || shows.inline !== drawerWas.inline)) {
    await update($, manual, () => null)
    if (!shows.dock && !shows.inline) await closePane($)
    else if (!(await $.ui.panes()).some(p => p.id === PANE)) void $.ui.open(PANE_OPEN)
    else await keepPlace($)
    if (shows.inline && !drawerWas.inline) quietly(hintInline($))
  }
  drawerWas = shows
}

// Turned on above the prompt in a terminal too narrow for the sidebar, the drawer stays out of sight:
// the engine holds a pane opened unasked until the terminal is wide enough to dock it, and draws one
// above the prompt only when the person opens it. Once the open has settled, say what to do (the README
// says why)
const INLINE_HINT = 'Type `/ccdrawu` to show the drawer above the prompt'

async function hintInline($: Engine) {
  await $.clock.sleep(1_000)
  const pane = (await $.ui.panes()).find(p => p.id === PANE)
  if (pane !== undefined && !pane.isPlaced) $.ui.toast(INLINE_HINT, { timeoutMs: 8_000 })
}

// Whether the terminal docks panes beside the transcript, as the pane's last drawing says
let fullscreen = false

async function closePane($: Engine) {
  placedAs = undefined
  await $.ui.close({ id: PANE })
}

// The drawer out of a place it does not belong in (drawerWanted). Above the prompt, in a terminal that
// docks panes, it opens again unasked: the engine holds it undrawn until the terminal is wide enough to
// dock it
async function keepPlace($: Engine) {
  const place = placedAs
  if (place !== 'dock' && place !== 'inline') return
  const pane = (await $.ui.panes()).find(p => p.id === PANE)
  const conf = await read($, config)
  const set = await read($, manual)
  if (pane?.isPlaced !== true || drawerWanted(conf, place, set)) return
  await closePane($)
  if (place === 'inline' && fullscreen && drawerWanted(conf, 'dock', set)) void $.ui.open(PANE_OPEN)
}

// The pet on either side of the prompt: it has no need of a tick, or of events, when it shows nowhere
async function petShown($: Engine) {
  return showsAnywhere(await read($, config), 'pet')
}

// The strip's columns beside the transcript as last drawn, for where the git boxes are under a kit
let walkColumns = 30

// A tick of the pet, its kits and its toys: written only when what they show changed, worked out again
// on the value there is then, with the same draws (keptDraws), so an event that came in between is kept
async function stepPet($: Engine) {
  if (!(await petShown($))) return
  const t = await $.clock.now()
  const ks = await read($, kits)
  // The boxes at the right end of the strip
  const heights = pileHeights(pileOf(await read($, git)))
  const ground = (x: number) => groundUnder(heights, kitLeft(x, walkColumns) - (walkColumns - PILE_WIDTH), KIT_WIDTH)
  const kitDraws = keptDraws()
  if (kitsTick(ks, t, kitDraws.rand, ground) !== ks) await update($, kits, current => kitsTick(current, t, kitDraws.again(), ground))
  const ts = await read($, toys)
  // An owl perches on the boxes: how high they are under it
  const perch = (x: number) => groundUnder(heights, toyAt(x, walkColumns) - (walkColumns - PILE_WIDTH), OWL_WIDTH)
  const toyDraws = keptDraws()
  if (toysTick(ts, t, toyDraws.rand, perch) !== ts) await update($, toys, current => toysTick(current, t, toyDraws.again(), perch))
  // The ones the settings show: the pet goes over to, and stays up for, those alone
  const about = shownToys(await read($, toys), (await read($, config)).pet)
  const s = await read($, pet)
  const petDraws = keptDraws()
  if (petTick(s, t, petDraws.rand, about) === s) return
  await update($, pet, current => petTick(current, t, petDraws.again(), about))
  // It has begun pawing at a toy: the toy answers it
  const pawed = await read($, pet)
  if (pawed.toy !== undefined && pawed.playUntil > t && (s.toy !== pawed.toy || s.playUntil !== pawed.playUntil)) {
    const { toy, playUntil } = pawed
    await update($, toys, current => toyHit(current, toy, playUntil))
  }
}

// The background work a reply's end lists, counted by type, and a toy on the strip for each shell and
// monitor: as the session runs it (sessionTasks), the monitors the Monitor tool started told by their
// ids, Claude Code's own watchers left out
async function backgroundListed($: Engine, listed: readonly { id: string; type: string }[]) {
  const tasks = sessionTasks(listed, await read($, monitors))
  await update($, monitors, ids => ids.filter(id => listed.some(t => t.id === id)))
  await update($, background, () => countBackground(tasks))
  await update($, toys, ts => toysFor(ts, tasks, Math.random))
}

async function petHears($: Engine, event: PetEvent) {
  if (!(await petShown($))) return
  const t = await $.clock.now()
  const species = petSpecies((await read($, config)).pet?.species)
  await update($, pet, s => petEvent(s, event, t, species, Math.random))
}

// No API reports the permission mode; Claude Code's own hook events carry permission_mode,
// so remember the main conversation's from them
async function rememberMode($: Engine, e: { permission_mode?: string; agent_id?: string }) {
  const mode = e.permission_mode
  if (e.agent_id !== undefined || mode === undefined) return
  // Read before each tool call too: leave the drawing alone when nothing changed
  if ((await read($, modes)).permission === mode) return
  await update($, modes, m => ({ ...m, permission: mode }))
}

async function refreshGit($: Engine) {
  const cwd = await $.session.cwd()
  await update($, path, () => shortPath(cwd, home))

  const head = await $.process.run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { timeoutMs: 3_000 })
  if (head.exitCode !== 0) {
    await update($, git, () => null)
    return
  }
  // Before the first commit there is no HEAD: compare with the index instead
  let diff = await $.process.run(['git', 'diff', 'HEAD', '--shortstat'], { timeoutMs: 3_000 })
  if (diff.exitCode !== 0) diff = await $.process.run(['git', 'diff', '--shortstat'], { timeoutMs: 3_000 })
  const branch = head.stdout.trim()
  const status = await $.process.run(['git', 'status', '--porcelain=v2', '--branch'], { timeoutMs: 3_000 })
  const place = await repoPlace($, cwd)
  await update($, git, () => ({
    branch,
    ...parseShortstat(diff.stdout),
    ...(status.exitCode === 0 ? parseStatusV2(status.stdout) : {}),
    ...place,
  }))
}

// origin's owner/repo, and the worktree's folder when the session is in a linked one; they change with the
// working directory alone, so they are looked up again only when it moves
let placeOf: { cwd: string; repo?: string; worktree?: string } | undefined

async function repoPlace($: Engine, cwd: string): Promise<{ repo?: string; worktree?: string }> {
  if (placeOf?.cwd !== cwd) {
    const remote = await $.process.run(['git', 'remote', 'get-url', 'origin'], { timeoutMs: 3_000 })
    const dirs = await $.process.run(
      ['git', 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel'],
      { timeoutMs: 3_000 },
    )
    const [gitDir, commonDir, top] = dirs.stdout.trim().split('\n')
    placeOf = {
      cwd,
      repo: remote.exitCode === 0 ? repoFromRemote(remote.stdout) : undefined,
      worktree: dirs.exitCode === 0 && gitDir !== commonDir ? top?.split(/[\\/]/).pop() : undefined,
    }
  }
  return { repo: placeOf.repo, worktree: placeOf.worktree }
}

// The session's id and the output style
async function refreshSession($: Engine) {
  const id = (await $.session.id()).replace(/\.jsonl$/, '')
  const style = (await $.config.list()).find(r => r.key === 'outputStyle')?.value
  await update($, sessionInfo, () => ({
    id,
    outputStyle: typeof style === 'string' ? style : undefined,
  }))
}

// status.claude.com's overall status, from its public status page API
// Claude's status, asked of status.claude.com only while the Status row shows somewhere: a request out
// that the many who leave the row off never make
async function refreshStatus($: Engine) {
  if (!showsAnywhere(await read($, config), 'status')) return
  const res = await $.http.fetch('https://status.claude.com/api/v2/status.json')
  if (!res.ok) return
  const s = (JSON.parse(res.text) as { status?: { indicator?: string; description?: string } }).status
  if (s?.indicator !== undefined && s.description !== undefined) {
    const status = { indicator: s.indicator, description: s.description }
    await update($, service, () => status)
  }
}

async function refreshAgents($: Engine) {
  const list = await $.agent.list()
  const running = list.filter(a => a.status === 'pending' || a.status === 'running' || a.status === 'waiting')
  await update($, agents, () => running.length)
  const ids = running.map(a => a.id)
  const species = petSpecies((await read($, config)).pet?.species)
  const coat = (await read($, pet)).coat
  await update($, kits, ks => kitsFor(ks, ids, species, coat, Math.random))
}

// The shape of the plan row: the config's default, which the user may change in the TUI, and which a
// session changes for itself with /ccdrawu plan <action>
function nextPlanMode(current: PlanMode, asked: string): PlanMode {
  if (asked === 'all' || asked === 'remaining') return asked
  return current === 'all' ? 'remaining' : 'all'
}

function planModeText(mode: PlanMode): string {
  return mode === 'all' ? '计划：显示全部任务' : '计划：只看未完成与进行中'
}

// What a row of the plan does when it is pressed. The state changes, and the surface is asked to
// draw again: nothing else would
async function pressPlan($: Engine, action: RowAction): Promise<void> {
  await pressPlanState($, action)
  $.ui.invalidate('ui.render')
}

async function pressPlanState($: Engine, action: RowAction): Promise<void> {
  switch (action.kind) {
    case 'mode': {
      const current = await read($, planMode)
      await update($, planMode, () => (current === 'all' ? 'remaining' : 'all'))
      return
    }
    case 'expand':
      await update($, planExpanded, () => true)
      return
    case 'collapse':
      await update($, planExpanded, () => false)
      return
    case 'quota-expand':
      await update($, quotaExpanded, () => true)
      return
    case 'quota-collapse':
      await update($, quotaExpanded, () => false)
      return
  }
}

// The plan of the session's tasks, as Claude Code writes it: one file per task in
// <Claude Code's folder>/tasks/<session id>/, each with its subject, its state, and what it says while
// it is in progress. Read only while the config has the row on.
async function refreshPlan($: Engine) {
  if (!showsAnywhere(await read($, config), 'plan')) return
  if (claudeFolder === '') return
  const id = (await $.session.id()).replace(/\.jsonl$/, '')
  const dir = `${claudeFolder}/tasks/${id}`
  const entries = await $.fs.list(dir).catch(() => [])
  const files: TaskFile[] = []
  for (const entry of entries) {
    if (!entry.name.endsWith('.json')) continue
    const text = await $.fs.read(`${dir}/${entry.name}`).catch(() => undefined)
    if (text === undefined) continue
    try {
      files.push(JSON.parse(text) as TaskFile)
    } catch {
      // a file that can't be parsed is left out
    }
  }
  await update($, plan, () => (files.length === 0 ? null : planFrom(files)))
}

async function refreshVersion($: Engine) {
  const { base, version: full } = await $.session.version()
  const current = base ?? full
  await update($, version, v => ({ current, latest: v?.latest }))
  const res = await $.http.fetch('https://registry.npmjs.org/@anthropic-ai/claude-code/latest')
  if (!res.ok) return
  const latest = (JSON.parse(res.text) as { version?: string }).version
  await update($, version, () => ({ current, latest }))
}

// $.plugin has no version: read this plugin's own plugin.json
async function refreshDrawer($: Engine) {
  const manifest = JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)) as { version?: string }
  await update($, drawer, () => manifest.version ?? null)
}

// Everything the items may show, as the drawer holds it now
async function readSnapshot($: Engine): Promise<Snapshot> {
  return {
    usage: await read($, usage),
    model: await read($, model),
    git: await read($, git),
    path: await read($, path),
    turns: await read($, turns),
    cache: await read($, cache),
    tokens: await read($, tokens),
    session: await read($, sessionInfo),
    status: await read($, service),
    skills: await read($, skills),
    plan: await read($, plan),
    planMode: await read($, planMode),
    planExpanded: await read($, planExpanded),
    quotaExpanded: await read($, quotaExpanded),
    barStyle: (await read($, config)).bar,
    compacts: await read($, compacts),
    agents: await read($, agents),
    background: await read($, background),
    version: await read($, version),
    drawer: await read($, drawer),
    modes: await read($, modes),
    now: await read($, now),
  }
}

// While the config has the statusline on, keep what it shows in <cache>/sessions/<session id>.json for
// `ccdrawu statusline` to lay out, written only when it changed. The id is asked each time: after /clear
// the session goes on under a new one, and Claude Code hands the command that one
let statuslineWritten: { file: string; text: string } | undefined
// Where the pane was drawn last: dock, beside the transcript, inline, above the prompt, or widget, the
// desktop app's minimized pane (keepPlace leaves that one be); undefined once ccdrawu closes it
let placedAs: string | undefined

async function writeStatusline($: Engine) {
  if (cacheDir === undefined || !(await read($, config)).statusline?.on) return
  const id = (await $.session.id()).replace(/\.jsonl$/, '')
  const file = `${cacheDir}/sessions/${id}.json`
  // Beside the transcript only while the pane is open and drawn there: not closed, nor waiting for a
  // wider terminal, nor above the prompt
  const pane = (await $.ui.panes()).find(p => p.id === PANE)
  const docked = pane?.isPlaced === true && placedAs === 'dock'
  const text = statuslineFile(await readSnapshot($), docked)
  if (statuslineWritten?.file === file && statuslineWritten.text === text) return
  await $.fs.write(file, text)
  statuslineWritten = { file, text }
}

// A failed background refresh (git timing out, offline for the version check) affects its row alone
function quietly(work: Promise<unknown>) {
  void work.catch(() => undefined)
}

// What a session holds from its start. After /clear the process goes on under a new session, which
// holds none of the old one's values, the config's among them, and no session.start comes for it: this
// runs again then
async function startSession($: Engine) {
  await tick($)
  // The pet's coat, once a session (a reload keeps it), and it starts awake. A reload keeps the state
  // an older module wrote too: fields it did not have yet take their defaults
  const started = await $.clock.now()
  await update($, pet, p => ({
    ...PET_START,
    ...p,
    coat: p.coat < 0 ? Math.floor(Math.random() * 1000) : p.coat,
    active: started,
  }))
  // Read before the drawer opens, which it does only while the config has it on. Read whole, though the
  // file has not changed: the session holds what it read from it
  configStamp = undefined
  statusWasShown = false
  await refreshConfig($).catch(() => undefined)
  // The whole of the conversation, once a session: the pane's message view lists it all, not only
  // what came after the pane opened
  quietly(refreshMessages($))
  // The shape of the plan row: the config's default. A session changes it for itself with
  // /ccdrawu plan <action>
  const conf = await read($, config)
  await update($, planMode, () => conf.plan?.mode ?? 'all')
  await update($, messageFilter, () => conf.message?.filter ?? 'brief')
  await update($, paneView, () => 'overview')
  quietly(refreshUsage($))
  quietly(refreshModelName($))
  quietly(refreshGit($))
  quietly(refreshAgents($))
  quietly(refreshVersion($))
  quietly(refreshDrawer($))
  quietly(refreshTurns($))
  quietly(refreshSession($))
}

export const register: Register = (on, options) => {
  // The plugin's own settings, from the manifest's userConfig: the API key for the third party's quota
  // (sensitive, so it lives in the platform's secure store) and where to ask
  const cfg = (options ?? {}) as Record<string, string | undefined>
  minimaxKey = cfg.minimax_api_key ?? ''
  minimaxBase = cfg.minimax_base_url ?? ''

  on('session.start', async ($, e, next) => {
    // The alias follows once the config is read
    await registerCommands(spec => $.command.register(spec), commands, undefined)

    await locateFiles($).catch(() => undefined)
    quietly(installCatalog($))
    await startSession($)

    // Countdowns and uptime every 30 seconds; git, path and subagents every 5; the task plan every 5
    // too, since a task changes while a turn runs; Claude's status every 5 minutes while its row shows
    // (first when the config turns it on); the latest version every 6 hours; the config, and the
    // statusline's file while it is on, every second
    $.clock.every(30_000, () => quietly(tick($)))
    $.clock.every(5_000, () => {
      quietly(refreshGit($))
      quietly(refreshAgents($))
      quietly(refreshPlan($))
    })
    $.clock.every(5 * 60_000, () => quietly(refreshStatus($)))
    $.clock.every(6 * 60 * 60_000, () => quietly(refreshVersion($)))
    $.clock.every(1_000, () => quietly(refreshConfig($)))
    $.clock.every(1_000, () => quietly(writeStatusline($)))
    $.clock.every(PET_TICK, () => quietly(stepPet($)))

    // In a terminal too narrow for a sidebar the engine holds the pane until it widens. With the drawer
    // off in both places the session starts without it, and /ccdrawu opens it; off in one, the pane
    // drawn there is taken out of it (keepPlace). A reload keeps what /ccdrawu set
    const conf = await read($, config)
    const set = await read($, manual)
    if (drawerWanted(conf, 'dock', set) || drawerWanted(conf, 'inline', set)) void $.ui.open(PANE_OPEN)

    return next(e)
  })

  // Every slash command passes through here, so a failure must leave other commands alone
  on('command.run', async ($, e, next) => {
    if (!commands.has(e.command)) return next(e)
    // /ccdrawu pat pats the pet, /ccdrawu ball throws it a ball, /ccdrawu plan [all|remaining|full]
    // switches the plan row for this session; anything else opens or closes the drawer
    const word = e.args.trim().toLowerCase()
    if (word === 'pat' || word === 'ball') {
      await petHears($, word)
      return {}
    }
    if (word === 'plan' || word.startsWith('plan ')) {
      // Not named next: the hook's own next is the continuation, and a binding of that name
      // inside it shadows it, which the host refuses to load the module for
      const asked = word.slice(4).trim()
      if (asked === 'expand') {
        await update($, planExpanded, () => true)
      } else if (asked === 'collapse') {
        await update($, planExpanded, () => false)
      } else {
        const mode = nextPlanMode(await read($, planMode), asked)
        await update($, planMode, () => mode)
        await $.ui.toast(planModeText(mode))
      }
      return {}
    }
    if (word === 'message' || word.startsWith('message ')) {
      // Not named next: the hook's own next is the continuation, and a binding of that name
      // inside it shadows it, which the host refuses to load the module for
      const asked = word.slice(7).trim()
      const filter: MessageFilter =
        asked === 'user' || asked === 'brief' || asked === 'all'
          ? asked
          : (await read($, messageFilter)) === 'user'
            ? 'brief'
            : (await read($, messageFilter)) === 'brief'
              ? 'all'
              : 'user'
      await update($, messageFilter, () => filter)
      await $.ui.toast(
        filter === 'user' ? '消息：只看用户' : filter === 'brief' ? '消息：用户与最终回复' : '消息：全部',
      )
      return {}
    }
    // The drawer on or off for this session, wherever it sits, whatever the config has (drawerWanted). A
    // pane waiting undrawn for a wider terminal reads as closed: opened again, asked, it is drawn
    const isShown = (await $.ui.panes()).some(p => p.id === PANE && p.isPlaced)
    await update($, manual, () => (isShown ? 'off' : 'on'))
    if (isShown) await closePane($)
    else await $.ui.open(PANE_OPEN)
    return {}
  }).catch(($, e, next) => (commands.has(e.command) ? {} : next(e)))

  // Usage, context and cost changed (after each turn, or a rate limit moved)
  // The pane is about to scroll: the wheel, the arrows, Home and End. We move the window ourselves
  // and keep the pane at the top, so the pet and the tabs keep their place
  on('ui.scroll', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.origin.kind !== 'person') return next(e)
    const asked = await read($, paneOffset)
    const last = Math.max(0, paneTotal - paneHeight)
    // Writing the offset redraws the pane: the window we draw is what moves
    await update($, paneOffset, () => Math.max(0, Math.min(asked + e.by, last)))
    // The pane stays at the top
    return next({ ...e, offset: 0 })
  })

  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    quietly(refreshUsage($))
    quietly(refreshPlan($))
    return result
  })

  // Each request of the main conversation: its effort, how much the prompt cache served, the tokens it
  // took, and its output tokens a second (the time from asking to the last token, waiting included)
  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) quietly(petHears($, 'busy'))
    const start = await $.clock.now()
    const result = yield* next(e)
    if (e.agentId === undefined) {
      const effort = e.effort === undefined ? undefined : String(e.effort)
      await update($, model, m => ({ name: m?.name ?? e.model, effort }))
      const u = result.usage
      if (u) {
        const total = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
        await update($, cache, () => ({ read: u.cache_read_input_tokens, total }))
        const seconds = ((await $.clock.now()) - start) / 1000
        await update($, tokens, t => ({
          input: t.input + u.input_tokens,
          output: t.output + u.output_tokens,
          cacheRead: t.cacheRead + u.cache_read_input_tokens,
          cacheWrite: t.cacheWrite + u.cache_creation_input_tokens,
          speed: seconds > 0 && u.output_tokens > 0 ? u.output_tokens / seconds : t.speed,
        }))
      }
    }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) {
      quietly(petHears($, e.reason === 'answer' ? 'done' : e.reason === 'aborted' ? 'stop' : 'failed'))
      quietly(refreshTurns($))
      quietly(refreshModelName($))
      // The output style may have changed in /config meanwhile
      quietly(refreshSession($))
    }
    quietly(refreshAgents($))
    quietly(refreshPlan($))
    quietly(refreshMessages($, false, true))
    return result
  })

  // The events below hold back what the engine does; if the drawer fails, .catch lets it go on
  // (when the hook already called next, that call's result is reused)
  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    quietly(refreshAgents($))
    return result
  }).catch(($, e, next) => next(e))

  // A skill run in this session: count it, and keep its name
  on('skill.prompt', async ($, e, next) => {
    const result = await next(e)
    quietly(update($, skills, s => ({ count: s.count + 1, last: e.skill })))
    return result
  }).catch(($, e, next) => next(e))

  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined && e.trigger !== 'precompute' && !('skip' in result && result.skip)) {
      quietly(update($, compacts, n => n + 1))
      quietly(petHears($, 'compact'))
    }
    return result
  }).catch(($, e, next) => next(e))

  // A tool of Claude's own failed, not one the user stopped: the pet jumps
  on('classic.PostToolUseFailure', async ($, e, next) => {
    const result = await next(e)
    if (e.agent_id === undefined && e.is_interrupt !== true) quietly(petHears($, 'error'))
    return result
  }).catch(($, e, next) => next(e))

  // A compaction starts the context over, and no turn ends to measure it: empty it here, as the status
  // line's figures are, until the next response measures it. Read again, it is the fill from before:
  // $.session.usage() still answers that here and empties a moment later (Claude Code 2.1.300)
  on('classic.PostCompact', async ($, e, next) => {
    const result = await next(e)
    if (e.agent_id === undefined) {
      quietly(update($, usage, u => (u === null ? u : { ...u, contextPercent: undefined, contextTokens: undefined })))
    }
    return result
  }).catch(($, e, next) => next(e))

  // Permission mode: recorded at session start, on each prompt, after each step's tool calls and
  // when a reply ends (after shift+tab it shows once the next of these comes). classic.PreToolUse
  // carries no permission_mode; PostToolBatch comes once a step, where PostToolUse comes per tool
  on('classic.PostToolBatch', async ($, e, next) => {
    const result = await next(e)
    quietly(rememberMode($, e))
    return result
  }).catch(($, e, next) => next(e))

  // A /clear starts a new session: what it holds from its start, read again
  on('classic.SessionStart', async ($, e, next) => {
    const result = await next(e)
    if (e.source === 'clear') quietly(startSession($))
    quietly(rememberMode($, e))
    return result
  }).catch(($, e, next) => next(e))

  on('classic.UserPromptSubmit', async ($, e, next) => {
    const result = await next(e)
    quietly(rememberMode($, e))
    return result
  }).catch(($, e, next) => next(e))

  // A monitor the Monitor tool starts is listed at a reply's end as a shell: the id the call answers, kept,
  // tells it apart (Claude Code 2.1.328)
  on('tool.call', { tool: 'Monitor' }, async ($, e, next) => {
    const result = await next(e)
    const id = result.isError === true ? undefined : (result.result as { taskId?: unknown } | undefined)?.taskId
    if (typeof id === 'string') quietly(update($, monitors, ids => [...ids, id]))
    return result
  }).catch(($, e, next) => next(e))

  on('classic.Stop', async ($, e, next) => {
    const result = await next(e)
    quietly(rememberMode($, e))
    if (e.agent_id === undefined) quietly(backgroundListed($, e.background_tasks ?? []))
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    // Leave out the paddingX on either side, or a row runs past the width and wraps
    const inner = Math.max(22, e.props.bodyColumns - 2)
    // The desktop app's widget, a pane the person minimized, read at a glance, is drawn as above the
    // prompt: the pet and columns of text (Claude Code 2.1.328). A seat Claude Code adds later, as it
    // says to, as beside the transcript
    const seat: string = e.props.placement
    const placement: Placement = seat === 'inline' || seat === 'widget' ? 'inline' : 'dock'
    fullscreen = e.viewport?.isFullscreen === true
    // Drawn somewhere new: out of it if the drawer does not belong there
    if (seat !== placedAs) {
      placedAs = seat
      quietly(keepPlace($))
    }

    const s = await readSnapshot($)
    const conf = await read($, config)
    const enabled = enabledItems(conf, placement)
    // What is wrong with the config, over the rows, and what sets it right (tdp E3, outside the TUI)
    const issue = await read($, configIssue)
    const issueRow =
      issue === null ? null : (
        <Text color={C.red}>
          {issue + '; '}
          <Text color={C.text}>{DOCTOR_HINT}</Text>
        </Text>
      )
    // The pet is not a row: it is drawn on its own, over the rows or left of the columns
    const shown = enabled.flatMap(item => {
      const v = view(item.id, s)
      return v ? [{ item, view: v }] : []
    })

    // No Fragments here: this surface lays a Fragment out as a column, so siblings go in a row Box
    const segs = (list: readonly Seg[]) =>
      list.map(g => (
        <Text color={g.color} bold={g.bold === true} wrap={g.wrap}>
          {g.text}
        </Text>
      ))

    // The pet, in this session's coat of the animal the config names
    const hasPet = enabled.some(item => item.id === 'pet')
    const p = await read($, pet)
    const species = petSpecies(conf.pet?.species)
    const look = petLook(p)
    // Columns from the left of the strip for a place along the walk, spread over the width there is
    const along = (pos: number) => Math.round((pos / TRACK) * Math.max(0, inner - 12))
    const ball = p.ball === undefined ? undefined : { pos: p.ballPos, lift: p.ballLift }
    // A pet's box keeps its size, each row one high: a row of nothing but gaps (a sleeping pet's top
    // row with no snore yet) would otherwise fold to nothing and the rows under it jump up. Beside the
    // transcript it is taller than the pet, room for it to jump into; above the prompt there is none
    const cellRows = (rows: Run[][]) =>
      rows.map(row => (
        <Box flexDirection="row" height={1} flexShrink={0}>
          {row.map(r =>
            'gap' in r ? (
              <Box width={r.gap} flexShrink={0} />
            ) : (
              <Text color={r.fg} backgroundColor={r.bg}>
                {r.ch}
              </Text>
            ),
          )}
        </Box>
      ))
    const drawPet = (pixels: number, under?: Under) => (
      <Box key="pet" flexDirection="column" width={12} height={pixels / 2} flexShrink={0}>
        {cellRows(
          petCells(species, look.pose, petCoat(species, p.coat), p.faceLeft, look.over, pixels, pixels > PET_HEIGHT ? look.lift : 0, under),
        )}
      </Box>
    )

    // Above the prompt: text alone, in columns side by side
    if (placement === 'inline') {
      // The pet takes the leftmost columns, 12 and 2 to spare, and walks on the spot
      const petWidth = hasPet ? 14 : 0
      const cells = shown.map(({ item, view: v }) => {
        const value = inlineValue(v)
        return { label: v.label ?? item.label, value, width: segWidth(value) }
      })
      const rows = columnRows(
        cells.map(c => ({ label: cellWidth(c.label), value: c.width })),
        inner - petWidth,
      )
      const columns = chunk(cells, rows).map(list => ({
        list,
        label: Math.max(...list.map(c => cellWidth(c.label))) + 1,
        value: Math.max(...list.map(c => c.width)),
      }))
      const lines = Array.from({ length: Math.min(rows, cells.length) }, (_, r) => (
        <Box flexDirection="row">
          {columns.flatMap((col, i) => {
            const cell = col.list[r]
            if (cell === undefined) return []
            const isLast = i === columns.length - 1
            return [
              <Text color={C.blue}>{padEndCells(cell.label, col.label)}</Text>,
              ...segs(cell.value),
              ...(isLast ? [] : [<Text>{' '.repeat(col.value - cell.width)}</Text>, <Text color={C.surface}>{COLUMN_GAP}</Text>]),
            ]
          })}
        </Box>
      ))
      return (
        <Box flexDirection="row" paddingX={1}>
          {hasPet ? (
            <Box flexDirection="column" flexShrink={0} marginRight={2}>
              {drawPet(PET_HEIGHT)}
            </Box>
          ) : null}
          <Box flexDirection="column">
            {issueRow}
            {lines}
          </Box>
        </Box>
      )
    }

    // Beside the transcript: a key column and bars for meters, one row after another
    const keyWidth = Math.max(LABEL, ...shown.map(({ item, view: v }) => cellWidth(v.label ?? item.label) + 1))
    const barWidth = Math.max(4, inner - keyWidth - 5)
    // The key keeps its width: a value too long for the row (a path) would squeeze it, and its padding
    // would wrap to an empty second row
    const label = (text: string) => (
      <Box flexShrink={0}>
        <Text color={C.blue}>{padEndCells(text, keyWidth)}</Text>
      </Box>
    )
    // The key matters: the rows are drawn as an array, and an element of an array without one is
    // refused, and a refused element takes the whole drawing with it
    const dockRow = (key: string, v: View, id: string) => {
      if (v.meter !== undefined) {
        const b = bar(v.meter, barWidth, conf.bar)
        return (
          <Box key={id} flexDirection="row">
            {label(key)}
            <Text color={usageColor(v.meter)}>{b.filled}</Text>
            <Text color={C.surface}>{b.empty}</Text>
            <Text color={C.text}>{percentText(v.meter).padStart(5)}</Text>
          </Box>
        )
      }
      return (
        <Box key={id} flexDirection="row">
          {label(key)}
          {v.cutStart ? (
            <Text color={C.text} wrap="truncate-start">
              {v.value.map(g => g.text).join('')}
            </Text>
          ) : (
            segs(v.value)
          )}
        </Box>
      )
    }

    // The pet, the tabs and the line between them stay where they are; the rows under them are what
    // scrolls, and the pane scrolls as a whole, so the window of them is ours to keep
    const fixed = []
    const rows = []
    // Read here, not above the prompt, where no kit, toy or box is drawn: a kit's step redraws only the
    // sidebar
    const ks = hasPet ? await read($, kits) : []
    // The toys the settings show, a shell's in the look they pick
    const ts = hasPet ? shownToys(await read($, toys), conf.pet) : []
    const shellArt = shellLook(conf.pet?.shell)
    const pile = pileOf(hasPet ? await read($, git) : null)
    // The pet's box at the bottom of the strip, the room over it for the boxes and a kit on them
    const petTop = (WALK_HEIGHT - PET_HEIGHT - LIFT_ROOM) / 2
    // What the strip has drawn by a pixel's row and column under the first n of its layers, all of them
    // when n is left out, the pet and the ball aside: the boxes, over them the toys, over those the kits,
    // each over the ones before it. A kit, a toy, the pet and the ball show it in the halves of their
    // cells they leave empty
    const box = { art: pileDrawing(pile), coat: BOX_INK, left: Math.max(0, inner - PILE_WIDTH), lift: 0 }
    const drawnToys = ts.map(t => ({ art: toyDrawing(t, shellArt), coat: toyInk(t), left: toyLeft(t, inner), lift: t.y }))
    const drawnKits = ks.map(k => ({ art: kitDrawing(species, k), coat: petCoat(species, k.coat), left: kitLeft(k.x, inner), lift: k.y }))
    const layers = [box, ...drawnToys, ...drawnKits]
    const strip =
      (n = layers.length) =>
      (y: number, x: number) => {
        for (const d of layers.slice(0, n).reverse()) {
          const color = d.coat[d.art[y - (WALK_HEIGHT - d.art.length - d.lift)]?.[x - d.left] ?? '.']
          if (color !== undefined) return color
        }
        return undefined
      }
    // The pet over the rows: what it says, then the strip it walks along, its place along its walk spread
    // over the width there is
    if (hasPet) {
      walkColumns = inner
      fixed.push(
        <Box flexDirection="row" height={1} flexShrink={0}>
          {p.line === undefined ? null : <Text color={C.text}>{p.line.slice(0, inner)}</Text>}
        </Box>,
        <Box key="walk" flexDirection="row" height={WALK_HEIGHT / 2} flexShrink={0}>
          {/* The git boxes at the right end, out of the flow and first, so the kits and the pet go over them */}
          {pile.packed + pile.loose === 0 ? null : (
            <Box
              key="pile"
              position="absolute"
              top={0}
              left={Math.max(0, inner - PILE_WIDTH)}
              width={PILE_WIDTH}
              height={WALK_HEIGHT / 2}
              flexDirection="column"
            >
              {cellRows(drawnCells(pileDrawing(pile), BOX_INK, WALK_HEIGHT))}
            </Box>
          )}
          {/* The snails and owls, out of the flow, over the boxes, so the kits and the pet go over them:
              on the ground, or flying down or off; crawling in or off, the columns of one inside the strip */}
          {ts.map((t, j) => {
            const drawn = toyCells(t, inner, strip(1 + j), shellArt)
            return drawn === undefined ? null : (
              <Box
                key={'toy-' + t.id}
                position="absolute"
                top={0}
                left={drawn.left}
                width={drawn.width}
                height={WALK_HEIGHT / 2}
                flexDirection="column"
              >
                {cellRows(drawn.cells)}
              </Box>
            )
          })}
          {/* The kits, out of the flow, so the pet goes over them: on the ground or on the boxes, along a
              walk as long as the pet's, spread over the width there is less their own; coming in or going,
              the columns of one inside the strip */}
          {ks.map((k, i) => {
            const left = kitLeft(k.x, inner)
            const from = Math.max(0, -left)
            const to = Math.min(KIT_WIDTH, inner - left)
            return to <= from ? null : (
              <Box
                key={'kit-' + k.id}
                position="absolute"
                top={0}
                left={left + from}
                width={to - from}
                height={WALK_HEIGHT / 2}
                flexDirection="column"
              >
                {cellRows(kitCells(species, k, WALK_HEIGHT, (y, x) => strip(1 + ts.length + i)(y, left + from + x), from, to))}
              </Box>
            )
          })}
          <Box width={along(p.x)} flexShrink={0} />
          <Box flexDirection="column" marginTop={petTop} flexShrink={0}>
            {drawPet(PET_HEIGHT + LIFT_ROOM, (y, x) => strip()(petTop * 2 + y, along(p.x) + x))}
          </Box>
          {/* A ball over the strip, out of the flow: where a pet at its place would have its middle */}
          {ball === undefined ? null : (
            <Box
              key="ball"
              position="absolute"
              top={petTop}
              left={along(ball.pos) + BALL_LEFT}
              width={4}
              height={(PET_HEIGHT + LIFT_ROOM) / 2}
              flexDirection="column"
            >
              {cellRows(
                drawnCells(BALL, BALL_INK, PET_HEIGHT + LIFT_ROOM, ball.lift, undefined, false, (y, x) =>
                  strip()(petTop * 2 + y, along(ball.pos) + BALL_LEFT + x),
                ),
              )}
            </Box>
          )}
        </Box>,
      )
    }
    // The two tabs, under the pet: the figures, or the conversation. The one that is open is
    // drawn in the accent colour.
    // Not named view: that is the function that draws an item, imported from items.ts
    const current = await read($, paneView)
    const which = await read($, messageFilter)
    const tab = (name: PaneView, label: string) => (
      <Button
        key={'tab-' + name}
        plain
        onPress={async () => {
          await update($, paneView, () => name)
          if (name === 'messages') await refreshMessages($, true, true)
          // The message view opens at the newest of them
          if (name === 'messages') await update($, paneOffset, () => -1)
          $.ui.invalidate('ui.render')
        }}
        hover={{ color: C.blue }}
      >
        <Text color={current === name ? C.blue : C.text}>{label}</Text>
      </Button>
    )
    fixed.push(
      <Box key="tabs" flexDirection="row" gap={1}>
        {tab('overview', OVERVIEW_LABEL)}
        {tab('messages', MESSAGE_LABEL)}
      </Box>,
      <Box key="sep" flexDirection="row" height={1} flexShrink={0}>
        <Text color={C.surface}>{'─'.repeat(inner)}</Text>
      </Box>,
    )
    if (current === 'messages') {
      // The conversation alone: the figures give way to it
      // Which of the conversation's rows are listed: the switch, right under the tabs
      const filter = (name: MessageFilter, label: string) => (
        <Button
          key={'flt-' + name}
          plain
          onPress={async () => {
            await update($, messageFilter, () => name)
            // 换了详略，回到最新那条
            await update($, paneOffset, () => -1)
            $.ui.invalidate('ui.render')
          }}
          hover={{ color: C.blue }}
        >
          <Text color={which === name ? C.blue : C.surface}>{label}</Text>
        </Button>
      )
      fixed.push(
        <Box key="filters" flexDirection="row" gap={1}>
          {filter('user', FILTER_LABELS.user)}
          {filter('brief', FILTER_LABELS.brief)}
          {filter('all', FILTER_LABELS.all)}
        </Box>,
      )
      const msgs = filteredMessages(await read($, messages), which)
      let round = 0
      for (const m of msgs) {
        // A gap between the rounds: one is told from the next
        if (m === null) {
          round += 1
          rows.push(<Box key={'gap-' + round} flexDirection="row" height={1} flexShrink={0} />)
          continue
        }
        // The mark is three cells either way, so what follows starts at the same column; the text is
        // cut to the pane's width and not wrapped, so a line never runs under the next one
        const mark = m.role === '你' ? '>  ' : '>> '
        const text = truncateCells(m.text, inner - 3)
        rows.push(
          <Box key={'msg-' + m.id} flexDirection="row">
            <Button key={'msg-b-' + m.id} plain onPress={() => jumpToMessage($, m.id)} hover={{ color: C.blue }}>
              <Text color={m.role === '你' ? C.lavender : C.text} wrap="truncate-end">
                {mark + text}
              </Text>
            </Button>
          </Box>,
        )
      }
    } else {
      if (issueRow !== null) rows.push(issueRow)
      for (const { item, view: v } of shown) {
        rows.push(dockRow(v.label ?? item.label, v, 'item-' + item.id))
        if (v.rows !== undefined) {
          // An item that lists things takes a row each, under its own. A row that does something is a
          // button, so the pointer can press it; the pointer over it draws it in the hover colour
          for (const r of v.rows) {
            const press = r.action === undefined ? undefined : () => pressPlan($, r.action)
            // The Box needs a key of its own: a hover is refused outside a keyed Box
            const key = 'row-' + r.segs.map(g => g.text).join('')
            rows.push(
              <Box key={key} flexDirection="row">
                {label('')}
                {press === undefined ? (
                  segs(r.segs)
                ) : (
                  <Button key={key + '-b'} onPress={press} hover={r.hover} plain>
                    {segs(r.segs)}
                  </Button>
                )}
              </Box>,
            )
          }
        } else if (v.below !== undefined) {
          rows.push(
            <Box key={'below-' + item.id} flexDirection="row">
              {label('')}
              {segs(v.below)}
            </Box>,
          )
        }
        if (v.resets !== undefined) {
          rows.push(
            <Box key={'resets-' + item.id} flexDirection="row">
              {label('')}
              <Text color={C.flamingo}>{'resets '}</Text>
              <Text color={C.text}>{v.resets}</Text>
            </Box>,
          )
        }
      }
    }
    // 桌宠、页签、分割线，以及消息页里那一行开关 —— 它们占的行
    const headerHeight = (hasPet ? 1 + WALK_HEIGHT / 2 : 0) + 2 + (current === 'messages' ? 1 : 0)
    // The content is a window of the rows: the pane stays at the top and we draw the window, so the
    // pet and the tabs keep their place and the rows below them never show through them
    const bodyRows = e.props.scroll?.bodyRows ?? 24
    const asked = await read($, paneOffset)
    // 上面下面还有行时，窗口的首行与末行是回到顶、到底的按钮 —— 那两行要从窗口的高度里
    // 扣出来，不然树比面板高，最后两行会被切掉
    let height = Math.max(1, bodyRows - headerHeight)
    let top = 0
    let above = 0
    let below = 0
    for (let round = 0; round < 2; round++) {
      const last = Math.max(0, rows.length - height)
      top = asked < 0 ? last : Math.min(asked, last)
      above = top
      below = Math.max(0, rows.length - top - height)
      const markers = (above > 0 ? 1 : 0) + (below > 0 ? 1 : 0)
      const next = Math.max(1, bodyRows - headerHeight - markers)
      if (next === height) break
      height = next
    }
    paneHeight = height
    paneTotal = rows.length
    const window = rows.slice(top, top + height)
    const jump = (key: string, label: string, where: number) => (
      <Button
        key={key}
        plain
        onPress={async () => {
          await update($, paneOffset, () => where)
          $.ui.invalidate('ui.render')
        }}
        hover={{ color: C.blue }}
      >
        <Text color={C.surface}>{label}</Text>
      </Button>
    )
    return (
      <Box flexDirection="column" paddingX={1}>
        {fixed}
        <Box flexDirection="column">
          {above > 0 ? <Box key="up">{jump('up', `↑ 上面的 ${above} 行`, 0)}</Box> : null}
          {window}
          {below > 0 ? <Box key="down">{jump('down', `↓ 下面的 ${below} 行`, -1)}</Box> : null}
          {/* The rows under the window, as a space of their height: the tree is as tall as the content
              is, so the wheel has something to scroll, but they are not drawn */}
          {below > 0 ? <Box key="rest" height={below} /> : null}
        </Box>
      </Box>
    )
  })
}
