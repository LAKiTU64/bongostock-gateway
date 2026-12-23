import { announcementExcerpt, needsContinuation } from './announcements.js'
import { id } from './finance.js'
import type { FinanceProvider, Row } from './finance.js'
import { bounded, round } from './types.js'
import type { EvidenceTable, Material, Reference } from './types.js'

const clean = (value: unknown) => typeof value === 'string'
  ? value.replace(/<[^>]{0,500}>/g, ' ').replace(/\s+/g, ' ').trim() : ''
const date = (value: unknown) => clean(value).slice(0, 10)
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

export function businessTables(m: Material, rows: Row[]): EvidenceTable[] {
  const accepted = rows.filter(r => r.SECUCODE === id(m.facts.code) && r.ITEM_LEVEL === 2
    && (r.MAINOP_TYPE === '1' || r.MAINOP_TYPE === '2')
    && m.filings?.some(f => f.period === date(r.REPORT_DATE) && f.published === date(r.NOTICE_DATE)
      && f.sales && f.sales > 0 && number(r.TOTAL_BUSINESS_INCOME)
      && Math.abs(r.TOTAL_BUSINESS_INCOME / f.sales - 1) < 0.001))
  const period = accepted.map(r => date(r.REPORT_DATE)).sort().at(-1)
  if (!period) return []
  const tables: EvidenceTable[] = []
  // The two break-downs describe the same revenue and must not be added.
  for (const type of ['2', '1']) {
    const entries = accepted.filter(r => date(r.REPORT_DATE) === period && r.MAINOP_TYPE === type)
      .flatMap(r => {
        const name = clean(r.ITEM_NAME)
        const income = r.MAIN_BUSINESS_INCOME
        const total = r.TOTAL_BUSINESS_INCOME
        const ratio = r.MBI_RATIO
        if (!name || !number(income) || !number(total) || !number(ratio)
          || Math.abs(income / total - ratio) > 0.001 || /^(合计|总计)$/.test(name)) return []
        const margin = r.GROSS_RPOFIT_RATIO
        const gross = r.MAIN_BUSINESS_RPOFIT
        const verified = number(margin) && number(gross) && income > 0 && Math.abs(gross / income - margin) < 0.001
        return [{ name, income, ratio, margin: verified ? round(margin * 100) + '%' : '—' }]
      }).sort((a, b) => b.income - a.income)
    if (!entries.length || new Set(entries.map(r => r.name)).size !== entries.length) continue
    const label = type === '2' ? '按产品' : '按行业'
    const hasMargin = entries.some(r => r.margin !== '—')
    tables.push({
      title: period + ' 营收构成 · ' + label + (entries.length > 6 ? '前六项' : ''),
      columns: ['项目', '营收', '占比', ...(hasMargin ? ['毛利率'] : [])],
      rows: entries.slice(0, 6).map(r => [r.name.slice(0, 32), round(r.income / 1e8) + '亿元',
        round(r.ratio * 100) + '%', ...(hasMargin ? [r.margin] : [])]),
    })
  }
  return tables
}

export function management(m: Material, rows: Row[]): Reference | undefined {
  const record = rows.find(r => r.SECUCODE === id(m.facts.code) && clean(r.BUSINESS_REVIEW)
    && m.filings?.some(f => f.period === date(r.REPORT_DATE)))
  const filing = record && m.filings?.find(f => f.period === date(record.REPORT_DATE))
  if (!record || !filing) return
  const text = clean(record.BUSINESS_REVIEW)
  const sentences = text.split(/(?<=[。！？；])/)
    .filter(s => s.length > 8 && /同比|影响|原因|增长|减少|下降|上升|收入|订单|毛利|投产|风险|资产质量|不良|转回/.test(s))
  const selected = (sentences.length ? sentences.slice(0, 6).join('…') : text)
  return {
    title: filing.period + ' 公司经营回顾（节选）', date: filing.published,
    url: 'https://emweb.securities.eastmoney.com/pc_hsf10/pages/index.html?type=web&code=' + m.facts.code + '&color=b#/jyfx',
    excerpt: selected.slice(0, 560) + (selected.length > 560 ? '…' : ''),
  }
}

// In the Shanghai report layout a reason can span several lines in the right
// column. Join only clearly separated columns; otherwise keep the source text.
function reasonBlock(block: string) {
  const labels: string[] = []
  const reasons: string[] = []
  for (const line of block.split('\n')) {
    if (/^\s{14,}\S/.test(line)) {
      reasons.push(line.trim())
      continue
    }
    const cells = line.trim().split(/\s{2,}/)
    if (cells.length > 1) reasons.push(cells.pop()!)
    labels.push(cells.join(' '))
  }
  const reason = reasons.join('')
  if (!/[\u4e00-\u9fff]{4}/.test(reason) || !labels.length) return clean(block)
  const label = labels.join('').replace(/\s+(?:不适用|[+-]?[\d.]+%?)/g, '').replace(/_/g, ' · ')
  return clean(label + '：' + reason)
}

function reasonsForChanges(block: string) {
  // Some filings place this period, last period, change and the reason
  // side by side. Do not attach a unitless partial amount to the reason.
  if (/比(?:上年同期|年初)增减\s+主要原因/.test(block)) {
    const items: string[] = []
    let basis = ''
    for (const line of block.split('\n')) {
      if (/比上年同期增减\s+主要原因/.test(line)) basis = '同比'
      else if (/比年初增减\s+主要原因/.test(line)) basis = '较年初'
      else if (basis && line.trim()) {
        const cells = line.trim().split(/\s{2,}/)
        const delta = cells[3] ?? ''
        if (cells.length === 5 && /^\(?-?[\d,.]+%\)?$/.test(delta)) {
          items.push(cells[0] + basis + delta.replace(/^\((.+)\)$/, '-$1') + '：' + cells[4])
        } else if (items.length && /^\s{16,}[\u4e00-\u9fff]/.test(line) && cells.length === 1) {
          items[items.length - 1] += line.trim()
        }
      }
    }
    return items
  }
  return block.trim().split(/\n[ \t]*\n/).map(reasonBlock).filter(s => s.length > 6)
}

// The amounts are often in the middle of a word in the extracted PDF.
// Keep only identifiable rows, not a guessed concatenation of adjacent labels.
function extraordinary(block: string) {
  const twoPeriods = /项目\s+\d{4}\s*年\s*(\d+-\d+)\s*月\s+\d{4}\s*年\s*(\d+-\d+)\s*月/.exec(block)
  if (twoPeriods && /单位[：:]\s*人民币百万元/.test(block)) {
    const entries: string[] = []
    for (const row of block.split('\n')) {
      const [label, a, b, extra] = row.trim().split(/\s{2,}/)
      if (!label || !a || !b || extra || !/[\u4e00-\u9fff]/.test(label)) continue
      const money = (s: string) => Number(s.replace(/^\((.+)\)$/, '-$1').replaceAll(',', '')) * 100
      if (!number(money(a)) || !number(money(b))) continue
      entries.push(label.replace(/^\d+、/, '') + '：' + money(a) + '万元 / ' + money(b) + '万元')
    }
    return entries.length ? '非经常性损益节选（' + twoPeriods[1] + '月 / ' + twoPeriods[2] + '月，百万元折为万元）：\n'
      + entries.slice(0, 9).join('\n') : ''
  }
  if (!/单位[：:]\s*(?:人民币)?元/.test(block)) return ''
  const split = /本(?:报告)?期金额\s+年初至报告期末/.test(block)
  const amount = /-?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}/g
  const entries: string[] = []
  const lines = block.split('\n').map(s => s.trim()).filter(Boolean)
  for (const [i, line] of lines.entries()) {
    const values = line.match(amount)
    if (!values || values.length !== (split ? 2 : 1)) continue
    const label = line.replace(amount, '').replace(/\s/g, '')
    if (!label) continue
    const next = lines[i + 1] ?? ''
    const whole = label + (next.match(amount) ? '' : next)
    let name = label
    if (/非流动性资产处置损益/.test(label)) name = '非流动性资产处置损益'
    else if (/计入当期损益的政府补助/.test((lines[i - 1] ?? '') + label)) name = '计入当期损益的政府补助'
    else if (/应收款项减值准备转回/.test(whole)) name = '单独进行减值测试的应收款项减值准备转回'
    else if (/其他营业外收入和支出/.test(whole)) name = '其他营业外收入和支出'
    else if (!/(?:收益|损失|损益|金额|影响额|影响额（税后）|合计|退还|减免)$/.test(label)) continue
    entries.push(name + '：' + values.map(v => v + '元').join(' / '))
  }
  if (!entries.length) return ''
  const scope = split ? '（本期 / 年初至报告期末）' : ''
  return '非经常性损益节选' + scope + '：\n' + entries.slice(0, 9).join('\n')
}

export function filingExcerpt(content: string) {
  const text = content.replace(/\r/g, '').replace(/\u3000/g, ' ')
  const sections: string[] = []
  const change = /(?:主要会计数据[、，及和 ]*财务指标|主要财务数据|主要会计报表项目)[^\n]{0,35}变动[^\n]{0,24}(?:原因|说明)/.exec(text)
  if (change) {
    const block = text.slice(change.index + change[0].length)
      .split(/\n\s*(?:[二三四]、|[（(][二三四五][）)]\s*(?:股东|其他|重要|补充)|股东信息|普通股股东总数)/)[0]!
      .replace(/(?:[√□]\s*不?适用\s*){2}/g, '')
      .replace(/[ \t]*项目名称[ \t]+变动比例[^\n]*主要原因/g, '')
    const reasons = reasonsForChanges(block)
    if (reasons.length) sections.push('变动原因：\n' + reasons.join('\n').slice(0, 540))
  }
  const nonRecurring = /非经常性损益项目(?:和|及|与)金额/.exec(text)
  if (nonRecurring) {
    const block = text.slice(nonRecurring.index + nonRecurring[0].length)
      .split(/对公司将|公司不存在|[（(][三四][）)]\s*主要|二、股东|注[：:]\s*1、非经常性/)[0]!
    const items = extraordinary(block)
    if (items) sections.push(items)
  }
  return sections.join('\n\n')
}

export async function noticeExcerpt(source: Pick<FinanceProvider, 'noticeText'>, code: string,
  ref: Reference, report: boolean, limit = 2100): Promise<Reference | undefined> {
  const article = ref.url.match(/\/(AN\d{18})\.html$/)?.[1]
  if (!article) return
  const page = async (index: number) => {
    const data = await source.noticeText(article, index).catch(() => undefined)
    if (data?.art_code !== article || date(data.notice_date) !== ref.date
      || clean(data.notice_title).replace(/\s/g, '') !== ref.title.replace(/\s/g, '')
      || !Array.isArray(data.security) || !data.security.some(s => s?.stock === code.slice(2)
        && String(s.market_uni) === (code.startsWith('SH') ? '1' : '0'))
      || typeof data.notice_content !== 'string') return
    return { text: data.notice_content.slice(0, 6000), more: Number(data.page_size) > index }
  }
  const started = Date.now()
  const first = await page(1)
  if (!first) return
  if (!report) {
    let excerpt = announcementExcerpt(first.text, limit)
    const remaining = started + 3000 - Date.now()
    if (first.more && remaining > 150 && needsContinuation(ref.title, excerpt)) {
      const next = await bounded(page(2), remaining).catch(() => undefined)
      if (next) excerpt = announcementExcerpt(first.text + next.text, limit)
    }
    return excerpt ? { ...ref, excerpt } : undefined
  }
  let excerpt = filingExcerpt(first.text)
  if (first.more && !excerpt.includes('变动原因：')) {
    const second = await page(2)
    if (second) excerpt = filingExcerpt(first.text + second.text)
  }
  return excerpt ? { ...ref, excerpt } : undefined
}
