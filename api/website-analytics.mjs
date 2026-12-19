const ACCOUNT = 'c30f602c117d4f0266307d170068bdad'
const SUPABASE = 'https://bdzasnbzyfkqojqqucil.supabase.co'
const PUBLIC_KEY = 'sb_publishable_XOH_-PTfkNsPhwY5eMV_Tg_M9GPbWE5'

export function analyticsQuery(days, siteTag) {
  const end = new Date(), start = new Date(end.getTime() - days * 86400000)
  const filter = `datetime_geq:${JSON.stringify(start.toISOString())},datetime_lt:${JSON.stringify(end.toISOString())},siteTag:${JSON.stringify(siteTag)},requestHost_in:["www.ednicholls.com","ednicholls.com"]`
  const query = `{viewer{accounts(filter:{accountTag:"${ACCOUNT}"}){
    vitals:rumWebVitalsEventsAdaptiveGroups(limit:1,filter:{${filter}}){count quantiles{largestContentfulPaintP75 interactionToNextPaintP75 cumulativeLayoutShiftP75}}
    totals:rumPageloadEventsAdaptiveGroups(limit:1,filter:{${filter}}){count sum{visits}}
    daily:rumPageloadEventsAdaptiveGroups(limit:32,filter:{${filter}},orderBy:[date_ASC]){count sum{visits} dimensions{date}}
    pages:rumPageloadEventsAdaptiveGroups(limit:10,filter:{${filter}},orderBy:[count_DESC]){count dimensions{requestPath}}
    sources:rumPageloadEventsAdaptiveGroups(limit:8,filter:{${filter}},orderBy:[count_DESC]){count dimensions{refererHost}}
  }}}`
  return {query,start,end}
}

export async function handleAnalytics(req, env = process.env, fetcher = fetch) {
  if (req.method !== 'GET') return {status:405, body:{error:'Method not allowed'}}
  const authorization = req.headers.authorization || ''
  if (!/^Bearer \S+$/.test(authorization)) return {status:401, body:{error:'Please sign in again.'}}
  const days = Number(new URL(req.url, 'https://book.ednicholls.com').searchParams.get('days') || 7)
  if (![1,7,30].includes(days)) return {status:400, body:{error:'Choose 1, 7 or 30 days.'}}
  try {
    const auth = await fetcher(`${SUPABASE}/rest/v1/rpc/is_admin`, {
      method:'POST', headers:{apikey:PUBLIC_KEY, Authorization:authorization, 'Content-Type':'application/json'},
      body:'{}', signal:AbortSignal.timeout(10000)
    })
    if (!auth.ok || await auth.json() !== true) return {status:403, body:{error:'Administrator access required.'}}
    if (!env.CLOUDFLARE_ANALYTICS_TOKEN || !env.CLOUDFLARE_ANALYTICS_SITE_TAG) return {status:503, body:{error:'The secure analytics connection is not configured yet.'}}
    const {query,start,end} = analyticsQuery(days,env.CLOUDFLARE_ANALYTICS_SITE_TAG)
    const response = await fetcher('https://api.cloudflare.com/client/v4/graphql', {
      method:'POST', headers:{Authorization:`Bearer ${env.CLOUDFLARE_ANALYTICS_TOKEN}`, 'Content-Type':'application/json'},
      body:JSON.stringify({query}), signal:AbortSignal.timeout(15000)
    })
    if (!response.ok) throw new Error('Provider request failed')
    const result = await response.json()
    const data = result.data?.viewer?.accounts?.[0]
    if (result.errors?.length || !data || !Array.isArray(data.totals)) throw new Error('Provider data unavailable')
    return {status:200, body:{...data, days, start:start.toISOString(), end:end.toISOString(), updatedAt:new Date().toISOString()}}
  } catch {
    return {status:502, body:{error:'Website analytics could not be loaded. Please try again.'}}
  }
}

export default async function handler(req, res) {
  const result = await handleAnalytics(req)
  res.setHeader('Cache-Control','private, no-store')
  res.setHeader('Vary','Authorization')
  res.setHeader('X-Content-Type-Options','nosniff')
  if (result.status === 405) res.setHeader('Allow','GET')
  return res.status(result.status).json(result.body)
}
