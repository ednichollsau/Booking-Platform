import test from 'node:test'
import assert from 'node:assert/strict'
import {handleAnalytics} from '../api/website-analytics.mjs'
const request = {method:'GET',url:'/api/website-analytics?days=7',headers:{authorization:'Bearer test-session'}}
test('anonymous requests never reach upstream services',async()=>{
  const result=await handleAnalytics({...request,headers:{}},{},()=>{throw Error('Must not call')})
  assert.equal(result.status,401)
})
test('non-admin cannot read analytics',async()=>{
  const result=await handleAnalytics(request,{},async()=>new Response('false'))
  assert.equal(result.status,403)
})
test('missing connection is reported without fabricated zero data',async()=>{
  const result=await handleAnalytics(request,{},async()=>new Response('true'))
  assert.equal(result.status,503)
  assert.equal(result.body.totals,undefined)
})
test('invalid ranges and methods are rejected before any network call',async()=>{
  const fail=()=>{throw Error('Must not call')}
  assert.equal((await handleAnalytics({...request,url:'/?days=999'},{},fail)).status,400)
  assert.equal((await handleAnalytics({...request,method:'POST'},{},fail)).status,405)
})
test('provider errors are not leaked as empty results or secrets',async()=>{
  let calls=0
  const fetcher=async()=>new Response(++calls===1?'true':JSON.stringify({errors:[{message:'secret detail'}]}))
  const result=await handleAnalytics(request,{CLOUDFLARE_ANALYTICS_TOKEN:'private',CLOUDFLARE_ANALYTICS_SITE_TAG:'site'},fetcher)
  assert.equal(result.status,502)
  assert.ok(!JSON.stringify(result).includes('secret detail'))
})
test('successful data is limited to configured site and live hostnames',async()=>{
  let calls=0
  const fetcher=async(url,options)=>{
    if(++calls===1)return new Response('true')
    assert.equal(options.headers.Authorization,'Bearer private')
    assert.match(options.body,/www.ednicholls.com/)
    assert.match(options.body,/siteTag/)
    return new Response(JSON.stringify({data:{viewer:{accounts:[{totals:[{count:16,sum:{visits:12}}],daily:[],pages:[],sources:[]}]}}}))
  }
  const result=await handleAnalytics(request,{CLOUDFLARE_ANALYTICS_TOKEN:'private',CLOUDFLARE_ANALYTICS_SITE_TAG:'site'},fetcher)
  assert.equal(result.status,200)
  assert.equal(result.body.totals[0].count,16)
  assert.ok(!JSON.stringify(result).includes('private'))
})
