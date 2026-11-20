import assert from 'node:assert/strict'
const origin=process.argv[2]||'http://127.0.0.1:4180'
const order='/orders/80002/0x'+'ab'.repeat(32)
const results=[]
for(const prefix of ['', '/zh-CN']){
 for(const route of ['/', '/orders', '/orders/new',order,'/account','/guide']){
  const url=origin+prefix+(route==='/'?'':route)
  const response=await fetch(url)
  assert.equal(response.status,200,url)
  const html=await response.text()
  assert.match(html,/<title>[^<]+Pact Lock<\/title>/)
  assert.match(html,/<meta name="description" content="[^"]+"/)
  assert.match(html,/<meta name="keywords" content="[^"]+"/)
  assert.match(html,/<link[^>]*rel="canonical"[^>]*href="[^"]+"/)
  assert.match(html,/<link[^>]*rel="alternate"[^>]*href="[^"]+"[^>]*hreflang="en"/)
  assert.match(html,/<link[^>]*rel="alternate"[^>]*href="[^"]+"[^>]*hreflang="zh-CN"/)
  assert.match(html,/<meta property="og:image" content="[^"]+og-(en|zh-CN)\.png"/)
  if(route==='/account'||route===order)assert.match(html,/content="noindex, nofollow"/)
  if(route==='/')assert.match(html,/历史创建订单|Orders ever created/)
  if(route==='/guide')assert.match(html,/自动结算|Automatic settlement/)
  results.push({path:prefix+(route==='/'?'/':route),status:response.status})
 }
}
const sitemap=await(await fetch(origin+'/sitemap.xml')).text()
assert.match(sitemap,/<urlset/)
assert.doesNotMatch(sitemap,/<loc>[^<]*(\/account|\/orders\/80002)/)
const robots=await(await fetch(origin+'/robots.txt')).text()
assert.match(robots,/User-agent:/i)
console.log(JSON.stringify({pages:results,sitemap:'ok',robots:'ok'},null,2))
