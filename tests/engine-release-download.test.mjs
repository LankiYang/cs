import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {privateMapFetcher} from '../client/private-map-download.js';
import {fetchAssetDownload} from '../client/download-origin.js';

const sha=body=>createHash('sha256').update(body).digest('hex');
const body='verified';
const metadata={bytes:body.length,sha256:sha(body)};
const pageURL='https://game.test/play.html';
const assetBaseURL='https://cdn.test/assets/';
const map={flatOnly:true,id:'de_sample',renderUrl:'https://game.test/maps/de_sample/render/map.gltf',
  socketURL:'wss://game.test/play/de_sample/ws',mapDownloadBaseURL:'https://cdn.test/maps/'};
const mapURL=new URL('map.mgp?v='+sha(body),map.renderUrl);
const aborted={name:'AbortError'};
let sequence=0;
async function fixture(t,fetcher,cache){
  for(const key of ['document','__CS2_STATIC_RUNTIME__','fetch','caches']){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else delete globalThis[key];});
  }
  globalThis.document={baseURI:pageURL};
  globalThis.__CS2_STATIC_RUNTIME__={assetBaseURL};
  delete globalThis.caches;
  if(cache)globalThis.caches={open:async()=>cache};
  globalThis.fetch=fetcher;
  return import('../client/loading.js?release-download='+ ++sequence);
}

test('only the reader whose idle deadline expires leaves an active transfer', {timeout:3000},async t=>{
  const calls=[];
  const api=await fixture(t,async (url,{signal})=>{
    const response=Promise.withResolvers();
    calls.push({response,signal});
    return response.promise;
  });
  for(const first of [true,false]){
    const read=timeoutMs=>api.fetchCachedAsset('assets/shared.glb',{...metadata,timeoutMs});
    const [short,long]=first?[read(20),read(1500)]:[read(1500),read(20)].reverse();
    await assert.rejects(short,{code:'ASSET_TIMEOUT'});
    assert.equal(calls.at(-1).signal.aborted,false);
    calls.at(-1).response.resolve(new Response(body));
    assert.equal(await (await long).text(),body);
  }
  assert.equal(calls.length,2);
});

test('a stalled eviction cannot hold a CDN slot after leaving or delete later entries', {timeout:2500},async t=>{
  const stalled=Promise.withResolvers(),entered=Promise.withResolvers();
  let written=0,deletes=0;
  const api=await fixture(t,async()=>new Response(body),{
    match:async()=>null,
    async put(){if(++written===1)throw new DOMException('full','QuotaExceededError');},
    async keys(){entered.resolve();return stalled.promise;},
    async delete(){deletes++;},
  });
  const first=api.fetchCachedAsset('assets/first.glb',metadata);
  await entered.promise;
  api.cancelBackgroundDownloads();
  await assert.rejects(first,aborted);
  assert.equal(await (await api.fetchCachedAsset('assets/next.glb',metadata)).text(),body);
  stalled.resolve(['https://game.test/previous']);
  await nextTurn();
  assert.equal(deletes,0);
  assert.equal(api.downloadMetrics().active,0);
});

test('concurrent unhashed URLs retain their own versions and signatures, fragments do not split a transfer', {timeout:2000},async t=>{
  const calls=[];
  let manifests=0;
  const {fetchCachedAsset}=await fixture(t,async url=>{
    if(url.pathname.endsWith('asset-manifest.json')){manifests++;return Response.json({files:[]});}
    calls.push(url.search);
    return new Response(url.search);
  });
  const versions=['?v=1&sig=A','?v=2&sig=A','?v=1&sig=B'];
  const result=await Promise.all([...versions,versions[0]+'#model'].map(async query=>
    (await fetchCachedAsset('assets/extra.glb'+query)).text()));
  assert.deepEqual(result,[...versions,versions[0]]);
  assert.deepEqual(calls.slice().sort(),versions.slice().sort());
  assert.equal(manifests,1);
});

test('a shared CDN transfer survives either caller leaving, and stops with its last caller', {timeout:2000},async t=>{
  const requests=[];
  const api=await fixture(t,async (url,{signal})=>{
    const pending=Promise.withResolvers();
    requests.push({url,signal,...pending});
    return pending.promise;
  });
  for(const cancel of [0,1,2]){
    const controllers=[new AbortController(),new AbortController()];
    const progress=[[],[]];
    const reads=controllers.map((controller,index)=>api.fetchCachedAsset('assets/shared.glb',{
      ...metadata,signal:controller.signal,onProgress:p=>progress[index].push(p.loaded),
    }));
    await nextTurn();
    assert.equal(requests.length,cancel+1);
    const request=requests.at(-1);
    const first=cancel%2,other=1-first;
    controllers[first].abort();
    await assert.rejects(reads[first],aborted);
    assert.equal(request.signal.aborted,false);
    if(cancel===2){
      controllers[other].abort();
      await assert.rejects(reads[other],aborted);
      assert.equal(request.signal.aborted,true);
    }else{
      request.resolve(new Response(body));
      assert.equal(await (await reads[other]).text(),body);
      assert.deepEqual(progress[first],[]);
      assert.equal(progress[other].at(-1),body.length);
    }
  }
  await nextTurn();
  assert.equal(api.downloadMetrics().active,0);
  assert.equal(api.downloadMetrics().canceled,1);
});

test('leaving while the response body is stuck detaches all readers and queued callers without a retry', {timeout:2000},async t=>{
  const calls=[],caller=new AbortController();
  let canceled=0;
  const api=await fixture(t,async url=>{
    calls.push(url.pathname);
    if(calls.length>1)return new Response(body);
    return new Response(new ReadableStream({cancel(){canceled++;return new Promise(()=>{});}}));
  });
  const reads=[
    api.fetchCachedAsset('assets/held.glb',{...metadata,signal:caller.signal}),
    api.fetchCachedAsset('assets/held.glb',metadata),
    api.fetchCachedAsset('assets/reserve.glb',{...metadata,signal:caller.signal}),
  ];
  await nextTurn();
  assert.equal(api.downloadMetrics().waiting,1);
  api.cancelBackgroundDownloads();
  await Promise.all(reads.map(read=>assert.rejects(read,aborted)));
  assert.equal(caller.signal.aborted,false);
  assert.equal(canceled,1);
  assert.equal(await (await api.fetchCachedAsset('assets/held.glb',metadata)).text(),body);
  assert.deepEqual(calls,['/assets/held.glb','/assets/held.glb']);
  const stats=api.downloadMetrics();
  assert.equal(stats.waiting+stats.active,0);
  assert.equal(stats.canceled,2);
});

test('session cancellation before manifest lookup completes cannot create a new transfer', {timeout:2000},async t=>{
  const manifest=Promise.withResolvers(),calls=[];
  const api=await fixture(t,async url=>{
    calls.push(url.pathname);
    return manifest.promise;
  });
  const read=api.fetchCachedAsset('assets/unlisted.glb');
  await nextTurn();
  api.cancelBackgroundDownloads();
  await assert.rejects(read,aborted);
  manifest.resolve(Response.json({files:[]}));
  await nextTurn();
  assert.deepEqual(calls,['/assets/asset-manifest.json']);
});

test('disconnects and 429 fail every concurrent reader once, later explicit requests can recover', {timeout:2000},async t=>{
  let calls=0;
  const api=await fixture(t,async ()=>{
    calls++;
    if(calls===1)throw new TypeError('offline');
    if(calls===2)return new Response(null,{status:429});
    return new Response(body);
  });
  for(const error of [/offline/,/429/]){
    const readers=Array.from({length:6},()=>api.fetchCachedAsset('assets/optional.glb',metadata));
    await Promise.all(readers.map(read=>assert.rejects(read,error)));
  }
  assert.equal(calls,2);
  assert.equal(await (await api.fetchCachedAsset('assets/optional.glb',metadata)).text(),body);
  assert.equal(calls,3);
});

test('idle timeout releases the CDN slot even when the fetch implementation ignores abort', {timeout:2000},async t=>{
  const calls=[];
  const api=await fixture(t,async url=>{
    calls.push(url.pathname);
    if(calls.length===1)return new Promise(()=>{});
    return new Response(body);
  });
  const stuck=api.fetchCachedAsset('assets/stuck.glb',{...metadata,timeoutMs:20});
  const next=api.fetchCachedAsset('assets/next.glb',metadata);
  await assert.rejects(stuck,{code:'ASSET_TIMEOUT'});
  assert.equal(await (await next).text(),body);
  assert.equal(api.downloadMetrics().timedOut,1);
  assert.deepEqual(calls,['/assets/stuck.glb','/assets/next.glb']);
});

test('canceling a map cache lookup never starts a network request or consumes a late hit', {timeout:2000},async()=>{
  let calls=0;
  const match=Promise.withResolvers();
  const read=privateMapFetcher({...map,mapDownloadBaseURL:null},{
    cachesApi:{open:async()=>({match:()=>match.promise})},
    fetcher:async()=>{calls++;return new Response(body);},
  });
  const caller=new AbortController();
  const response=read(mapURL,{signal:caller.signal});
  await nextTurn();
  caller.abort();
  await assert.rejects(response,aborted);
  match.resolve(new Response(body));
  await nextTurn();
  await assert.rejects(read(mapURL,{signal:caller.signal}),aborted);
  assert.equal(calls,0);
});

test('canceling a map waiter does not block or cancel a pending verified cache write', {timeout:2000},async()=>{
  const put=Promise.withResolvers(),started=Promise.withResolvers();
  let calls=0,stored;
  const read=privateMapFetcher(map,{
    cachesApi:{open:async()=>({
      match:async()=>stored?.clone(),
      put:async (key,value)=>{started.resolve();await put.promise;stored=value;},
    })},
    fetcher:async()=>{calls++;return new Response(body);},
  });
  assert.equal(await (await read(mapURL)).text(),body);
  await started.promise;
  const caller=new AbortController();
  const response=read(mapURL,{signal:caller.signal});
  await nextTurn();
  caller.abort();
  await assert.rejects(response,aborted);
  put.resolve();
  assert.equal(await (await read(mapURL)).text(),body);
  assert.equal(calls,1);
});

test('explicit asset and map fallbacks do not wait for stalled error body cancellation', {timeout:2000},async()=>{
  for(const resource of ['map','asset']){
    const calls=[];
    const fetcher=async url=>{
      calls.push(url.host);
      if(calls.length===1)return new Response(new ReadableStream({cancel(){return new Promise(()=>{});}}),{status:503});
      return new Response(body);
    };
    const response=resource==='map'
      ?await privateMapFetcher({...map,downloadFallbackToGameServer:true},{fetcher})(map.renderUrl)
      :await fetchAssetDownload('assets/extra.glb',{config:{assetBaseURL,fallbackToGameServer:true},pageURL,fetcher});
    assert.equal(await response.text(),body);
    assert.deepEqual(calls,['cdn.test','game.test']);
  }
});

test('a stalled shared manifest times out independently and the last timeout releases the probe', {timeout:2000},async t=>{
  const requests=[];
  const api=await fixture(t,async (url,{signal})=>{
    requests.push({path:url.pathname,signal});
    if(requests.length===1)return new Promise(()=>{});
    if(url.pathname.endsWith('asset-manifest.json'))return Response.json({files:[]});
    return new Response(body);
  });
  const first=api.fetchCachedAsset('assets/one.glb',{timeoutMs:10});
  const last=api.fetchCachedAsset('assets/two.glb',{timeoutMs:40});
  await assert.rejects(first,{code:'ASSET_TIMEOUT'});
  assert.equal(requests[0].signal.aborted,false);
  await assert.rejects(last,{code:'ASSET_TIMEOUT'});
  assert.equal(requests[0].signal.aborted,true);
  assert.equal(await (await api.fetchCachedAsset('assets/two.glb')).text(),body);
  assert.deepEqual(requests.map(r=>r.path),['/assets/asset-manifest.json','/assets/asset-manifest.json','/assets/two.glb']);
});
