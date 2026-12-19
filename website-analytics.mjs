const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const number = value => Number.isFinite(value) ? value.toLocaleString('en-GB') : '—'
const report = 'https://dash.cloudflare.com/c30f602c117d4f0266307d170068bdad/web-analytics'

export function mountWebsiteAnalytics(root, getToken) {
  root.innerHTML = `<section aria-label="Website analytics"><div class="flex flex-wrap items-center justify-between gap-4 mb-6"><div><h1 class="display text-3xl">Website</h1><p class="text-sm text-[var(--text-muted)]">ednicholls.com</p></div><div class="flex gap-2"><select id="analytics-period" class="input rounded-lg px-3 py-2" aria-label="Reporting period"><option value="1">Last 24 hours</option><option value="7" selected>Last 7 days</option><option value="30">Last 30 days</option></select><button id="analytics-refresh" class="btn-secondary rounded-lg px-3 py-2">Refresh</button></div></div><div id="analytics-results" aria-live="polite"></div><a class="inline-block underline text-sm mt-6" href="${report}" target="_blank" rel="noopener noreferrer">Open Cloudflare reports ↗</a></section>`
  const results = root.querySelector('#analytics-results'), period = root.querySelector('#analytics-period'), refresh = root.querySelector('#analytics-refresh')
  let request = 0
  async function load() {
    const version = ++request
    results.innerHTML = '<p class="card rounded-xl p-6" role="status">Loading website analytics…</p>'
    refresh.disabled = true
    try {
      const token = await getToken()
      const response = await fetch(`/api/website-analytics?days=${period.value}`, {headers:{Authorization:`Bearer ${token}`}, cache:'no-store', signal:AbortSignal.timeout(30000)})
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Website analytics could not be loaded.')
      if (version !== request || !root.contains(results)) return
      const totals = data.totals[0]
      const vitals = data.vitals?.[0]?.quantiles
      const timing = (value, divisor, suffix, digits) => Number.isFinite(value) && value >= 0 ? (value/divisor).toFixed(digits)+suffix : 'Not enough data'
      const speed = (label,value) => `<div class="card rounded-xl p-5"><p class="text-sm text-[var(--text-muted)]">${label}</p><p class="display text-2xl mt-2">${value}</p></div>`
      const metric = (label,value) => `<div class="card rounded-xl p-6"><p class="text-sm text-[var(--text-muted)]">${label}</p><p class="display text-4xl mt-2">${number(value)}</p></div>`
      const table = (title,rows,key) => `<section class="card rounded-xl p-6"><h2 class="font-semibold mb-4">${title}</h2>${rows.length ? `<table class="w-full text-sm"><thead><tr><th class="text-left pb-3">${key === 'requestPath' ? 'Page' : 'Source'}</th><th class="text-right pb-3">Views</th></tr></thead><tbody>${rows.map(row=>`<tr class="border-t border-[var(--border)]"><td class="py-3 break-all">${escape(row.dimensions[key] || 'Direct / unknown')}</td><td class="py-3 text-right">${number(row.count)}</td></tr>`).join('')}</tbody></table>` : '<p>No visits recorded in this period.</p>'}</section>`
      const max = Math.max(1,...data.daily.map(row=>row.count))
      results.innerHTML = `<div class="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">${metric('Visits',totals?.sum?.visits ?? 0)}${metric('Page views',totals?.count ?? 0)}</div><section class="mb-6"><h2 class="font-semibold mb-3">Real-world performance</h2><div class="grid grid-cols-1 sm:grid-cols-3 gap-4">${speed('Main content appears (LCP)',timing(vitals?.largestContentfulPaintP75,1000000,' s',2))}${speed('Interaction response (INP)',timing(vitals?.interactionToNextPaintP75,1000,' ms',0))}${speed('Layout stability (CLS)',timing(vitals?.cumulativeLayoutShiftP75,1,'',3))}</div><p class="text-xs text-[var(--text-muted)] mt-2">75th-percentile browser measurements. Low traffic may leave some metrics unavailable.</p></section><section class="card rounded-xl p-6 mb-6"><h2 class="font-semibold mb-4">Daily page views</h2><div class="flex items-end gap-1 h-32" role="img" aria-label="Daily page view chart">${data.daily.map(row=>`<div class="flex-1 rounded-t bg-[var(--primary)]" style="height:${Math.max(2,row.count/max*100)}%" title="${escape(row.dimensions.date)}: ${number(row.count)} views"></div>`).join('') || '<p>No visits recorded in this period.</p>'}</div><details class="mt-4 text-sm"><summary class="cursor-pointer">View daily figures</summary>${data.daily.map(row=>`<p>${escape(row.dimensions.date)} · ${number(row.count)} views · ${number(row.sum.visits)} visits</p>`).join('')}</details></section><div class="grid grid-cols-1 md:grid-cols-2 gap-6">${table('Popular pages',data.pages,'requestPath')}${table('Traffic sources',data.sources,'refererHost')}</div><p class="text-xs text-[var(--text-muted)] mt-5">Updated ${escape(new Date(data.updatedAt).toLocaleString('en-GB'))}. Cloudflare browser measurements; visits are not unique people. Preview traffic is excluded. Automated browser visits may be included.</p>`
    } catch (error) {
      if (version === request && root.contains(results)) results.innerHTML = `<p class="card rounded-xl p-6" role="alert">${escape(error.message)}</p>`
    } finally { if (version === request) refresh.disabled = false }
  }
  period.addEventListener('change',load)
  refresh.addEventListener('click',load)
  load()
}
