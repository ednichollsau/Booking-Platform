import {analyticsQuery} from '../api/website-analytics.mjs'
if (process.env.CLOUDFLARE_ANALYTICS_TOKEN && process.env.CLOUDFLARE_ANALYTICS_SITE_TAG) {
  for (const days of [1,7,30]) {
  const {query} = analyticsQuery(days,process.env.CLOUDFLARE_ANALYTICS_SITE_TAG)
  const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method:'POST',headers:{Authorization:`Bearer ${process.env.CLOUDFLARE_ANALYTICS_TOKEN}`,'Content-Type':'application/json'},
    body:JSON.stringify({query}),signal:AbortSignal.timeout(20000)
  })
  const result = await response.json()
  if (!response.ok || result.errors?.length || !result.data?.viewer?.accounts?.[0]?.totals) {
    // Provider schema errors contain no visitor data; never log credentials or request headers.
    console.error('Analytics check failed:', result.errors?.map(e=>e.message).join('; ') || response.status)
    process.exit(1)
  }
  console.log(`Analytics provider connection verified for ${days} days.`)
  }
}
