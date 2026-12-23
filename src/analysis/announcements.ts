import type { Row } from './finance.js'
import { cnStamp, validDate } from './types.js'
import type { Reference } from './types.js'

const day = 86_400_000
const clean = (value: unknown) => typeof value === 'string'
  ? value.replace(/<[^>]{0,500}>/g, ' ').replace(/\s+/g, ' ').trim() : ''

// Eastmoney often lists a next-day PDF the preceding evening. display_time
// is local publication time (including a colon before milliseconds), not
// the printed notice_date used by the detail endpoint to identify the PDF.
function publicTime(raw: unknown) {
  const match = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:[:.](\d{1,3}))?$/.exec(clean(raw))
  if (!match || !validDate(match[1]!)) return
  const at = match[1] + 'T' + match[2] + '.' + (match[3] ?? '').padEnd(3, '0') + '+08:00'
  if (Number.isFinite(Date.parse(at))) return at
}

const placement = /向特定对象发行|非公开发行|定向增发|定增|以简易程序.*发行股票/
const supporting = /论证分析|摊薄即期|关于.*发行.*(?:资助|补偿|承诺)|无需编制|预案披露的提示|相关议案|审计报告|资产评估报告|前次募集资金|最近[三五]年.*处罚/
const procedural = /公告摘要|法律意见|核查意见|关于(?:择期)?召开|会议资料|会议决议|独立董事|制度修订|英文版|章程|管理制度|股东会通知/

// Classify by event, not by how many supporting PDFs were published. The
// primary plan/progress update wins over a same-day feasibility appendix.
function priority(title: string) {
  if (placement.test(title)) {
    const score = /终止|撤回|注册批复|发行结果|上市公告书|预案|修订稿/.test(title) ? 28
      : /募集资金使用可行性/.test(title) ? 16 : 23
    return { score, group: 'placement' }
  }
  if (/资产重组|发行股份购买|控制权变更|要约收购|退市|立案|行政处罚|破产重整/.test(title)) return { score: 27 }
  if (/业绩预告|业绩快报|业绩修正|重大合同|重大诉讼|重大事项|终止|停牌|复牌/.test(title)) return { score: 23 }
  if (/收购|资产出售|股权转让|增资|分红|利润分配|权益分派|回购|增持|减持|可转债|中标|签订|投产|风险提示|异常波动/.test(title)) return { score: 16 }
  if (/质押|解禁|担保|关联交易|冻结|限售/.test(title)) return { score: 8 }
  return { score: 0 }
}

export function recentNotices(rows: Row[], code: string, cutoff: number | string, exclude?: string): Reference[] {
  const now = typeof cutoff === 'number' ? cutoff : Date.parse(cutoff + 'T23:59:59.999+08:00')
  const today = cnStamp(now).slice(0, 10)
  const candidates = rows.flatMap(r => {
    if (!r) return []
    const date = clean(r.notice_date).slice(0, 10)
    const title = clean(r.title).slice(0, 240)
    const article = clean(r.art_code)
    const publishedAt = publicTime(r.display_time)
    if (!validDate(date) || !/^AN\d{18}$/.test(article) || !title
      || !Array.isArray(r.codes) || !r.codes.some(c => c?.stock_code === code.slice(2)
        && String(c.market_code) === (code.startsWith('SH') ? '1' : '0'))
      || procedural.test(title) || supporting.test(title)) return []
    const seen = publishedAt?.slice(0, 10) ?? date
    if (publishedAt ? Date.parse(publishedAt) > now : date > today) return []
    const age = (Date.parse(today) - Date.parse(seen)) / day
    if (age > 30) return []
    const url = 'https://data.eastmoney.com/notices/detail/' + code.slice(2) + '/' + article + '.html'
    if (url === exclude) return []
    const { score, group } = priority(title)
    const reference = { date, title, url, excerpt: '', ...(publishedAt && { publishedAt }) }
    return [{ reference, group: date + ':' + (group ?? title), weight: score - age, time: publishedAt ?? date }]
  }).sort((a, b) => b.weight - a.weight || b.time.localeCompare(a.time))
  const picked: Reference[] = []
  const seen = new Set<string>()
  for (const { reference, group } of candidates) {
    if (seen.has(group) || seen.has(reference.url)) continue
    picked.push(reference)
    seen.add(group)
    seen.add(reference.url)
    if (picked.length === 4) break
  }
  return picked
}

// Preserve unit, both investment columns, project names and totals as a
// block. A PDF line wrap can put the end of a project name after the amounts.
function projectTable(text: string) {
  const rows: string[] = []
  for (const line of text.split('\n').map(s => s.trim()).filter(Boolean)) {
    const cells = line.split(/\s{2,}/)
    const last = rows.at(-1)
    if (cells.length === 1 && last?.includes(' | ') && /^\d+\s/.test(last)
      && /^[\u4e00-\u9fff（）()]{1,18}$/.test(line)) {
      rows[rows.length - 1] = last.replace(/(?= \| [\d,.]+ \| [\d,.]+$)/, line)
      if (last !== rows.at(-1)) continue
    }
    rows.push(cells.join(' | '))
  }
  return rows.join('\n')
}

function relevance(s: string) {
  if (/以下简称本预案|上网公告附件|特别提醒投资者|董事会特别提醒/.test(s)) return -1
  if (/保证.{0,35}真实|虚假记载|本部分所述|本预案按照|若有疑问|如有任何疑问|释义|目\s*录|证券代码|股票代码|统一社会信用代码/.test(s)) return -1
  if (/投资者自行负责|自行负责|虚假|与之相反|按照.*要求编制|不代表审批|阅读本预案|\.\.\.|向社会公开发行|关于本次发行的说明/.test(s)) return -1
  if (/^(?:\d+、|[一二三四五六七八九十]+、)?(?:营业收入|净利润|合伙人|出资比例|执行事务合伙人|注册地址|股权转让前)[\d,.\s\u4e00-\u9fff]+$/.test(s)) return -1
  if (/募集资金总额|募集资金净额拟|募集资金不超过|发行前.{0,20}总股本|发行数量.{0,25}股|募集资金投向/.test(s) && /\d/.test(s)) return 12
  if (/定价基准日|发行价格|发行底价/.test(s) && /\d|发行期首日/.test(s)) return 10
  if (/尚需|尚待|尚须|已获.{0,12}批复|不予注册|终止|撤回|审议通过|中止|完成过户|已签署/.test(s)) return 9
  if (!/[。；]$/.test(s) && !/\d[\d,.]*\s*(?:万股|股|亿元|万元|元|%|％)/.test(s)) return -1
  if (/签订|补充流动资金|募投|收购|股权转让|合同金额|预计|减持|增持|回购|变化原因|投入|归属|净利润|收入|中标|实施完毕|影响|控制权|限售|不得转让/.test(s)) return 7
  if (/\d[\d,.]*\s*(?:万股|股|亿元|万元|元|%|％)/.test(s) && /[，。；：]/.test(s)) return 5
  return s.length > 12 && /[。；]$/.test(s) ? 1 : 0
}

export function announcementExcerpt(content: string, limit: number) {
  const text = content.replace(/\r/g, '').replace(/\u3000/g, ' ').replace(/<[^>]{0,500}>/g, ' ')
    .replace(/^[\s\S]{0,650}?重大遗漏。/, '')
  const blocks: { text: string, rank: number }[] = []
  const add = (line: string, rank: number) => {
    if (rank > 0 && !blocks.some(b => b.text === line)) blocks.push({ text: line, rank })
  }
  // Do not stop at the first numbered section after 特别提示. Price,
  // share limits and proceeds normally occupy separate sections.
  const parts = text.split(/((?:单位[：:]\s*(?:人民币)?(?:万|亿)?元\s*)?序号\s*项目名称[^\n]{0,100}募[^\n]{0,40}\n[\s\S]{1,1400}?(?:合\s*计|总\s*计)[^\n]{0,120})/)
  for (const [i, part] of parts.entries()) {
    if (i % 2) {
      add(projectTable(part), 15)
      continue
    }
    for (const block of part.split(/\n\s*\n|(?<=。)\s*(?=[一二三四五六七八九十]+、)/)) {
      const paragraph = clean(block)
      if (!paragraph) continue
      // Prefer complete clauses over cutting a numeric amount or its unit.
      for (const sentence of paragraph.split(/(?<=[。；！？])/)) {
        const line = sentence.trim()
        add(line, relevance(line))
      }
    }
  }
  const selected = new Set<string>()
  let remaining = limit
  for (const b of [...blocks].sort((a, b) => b.rank - a.rank)) {
    if (b.text.length > remaining) continue
    selected.add(b.text)
    remaining -= b.text.length + 2
  }
  return blocks.filter(b => selected.has(b.text)).map(b => b.text).join('\n…')
}

export function proceedsAppendix(rows: Row[], code: string, now: number, plan: Reference) {
  return recentNotices(rows.filter(r => clean(r?.notice_date).slice(0, 10) === plan.date
    && placement.test(clean(r.title)) && /募集资金使用.*可行性/.test(clean(r.title))), code, now)[0]
}

export function needsProceeds(title: string, excerpt: string) {
  return placement.test(title) && /预案|募集说明书|发行方案/.test(title)
    && (!/募集资金.{0,32}[\d,.]+\s*(?:亿|万)?元/.test(excerpt) || !/募投|项目名称|拟投入|补充流动资金|拟用于/.test(excerpt))
}

export function needsContinuation(title: string, excerpt: string) {
  return excerpt.length < 160 || needsProceeds(title, excerpt)
}
