import {createTimedSignal} from './timed-signal.js';
import {getCacheStorage} from './cache-storage.js';
import {mapBackupStats,clearMapBackup} from './map-backup.js';
import {bundled,bundledEntry,bundledManifest,remoteAsset} from './bundled-assets.js';
import {cutoutImagePaths,flatMatchManifest} from './flat-map-materials.js';
import {assetManifestName} from './device-profile.js';
import { DefaultLoadingManager } from 'three';
import {clientAssetManifest} from './private-game-config.js';
import {createDownloadQueue,waitForDownload} from './download-queue.js';
import {assetDownloadURL,fetchAssetDownload,getDownloadOrigin,initDownloadOrigin} from './download-origin.js';
import {publicPoolAssetCacheBase,toyAppRootPathname} from '../shared/public-map-paths.js';
import {getStaticRuntime,getBundledAssetMeta,getCdnGunMeta,maybeGunzipResponse} from '../shared/static-runtime.js';
import {sha256Hex} from '../shared/sha256.js';
const caches=getCacheStorage();
const blobs=new Map(),inflight=new Map(),recentAccess=new Map(),rawManifestIndex=new Map();
let manifestMemory=null,manifestChecked=false,persistRequested=false,orphanPruneStarted=false,budgetTrimSignal=null;
const MAPS_CACHE_NAME='dust2-maps-v1';
const CACHE_SOFT_CAP_BYTES=260*1024*1024; // 260 MiB soft budget before proactive LRU trim
const MAX_CONCURRENT_NET_DOWNLOADS=3;
const CACHE_READ_WORKERS=8;
const acquireNetSlot=createDownloadQueue(MAX_CONCURRENT_NET_DOWNLOADS);
let background=new AbortController();
export const downloadSessionSignal=()=>background.signal;
const cdn={waiting:0,active:0,completed:0,failed:0,timedOut:0,canceled:0,maxWaitMs:0};
export const downloadMetrics=()=>({...cdn});
export function cancelBackgroundDownloads(){
  const previous=background;
  background=new AbortController();
  previous.abort();
}
function requestPersistentStorage(){
  if(persistRequested)return;
  persistRequested=true;
  try{globalThis.navigator?.storage?.persist?.().catch?.(()=>{});}catch{}
}
const base=()=>new URL('.',document.baseURI),absolute=value=>new URL(value,document.baseURI);
const canonical=value=>{const u=absolute(value);return u.origin+u.pathname;};
const cacheBase=()=>publicPoolAssetCacheBase(document.baseURI,{installed:bundled||!!globalThis.__DUST2_PORTABLE__});
const cacheNames=()=>({assets:`dust2-assets-v1:${cacheBase().pathname}`,meta:`dust2-meta-v1:${cacheBase().pathname}`});
const privateMapCacheName=()=>globalThis.__DUST2_PRIVATE_MAP__?.renderUrl?'dust2-private-transport-v1:'+new URL('../../',globalThis.__DUST2_PRIVATE_MAP__.renderUrl).pathname:null;
const normalizedAssetURL=value=>{
  const u=absolute(value);u.hash='';
  const b=base(),cb=cacheBase();
  if(cb.href!==b.href&&u.origin===b.origin&&u.pathname.startsWith(b.pathname)){
    const mapped=new URL(u.pathname.slice(b.pathname.length),cb);
    mapped.search=u.search;
    return mapped;
  }
  return u;
};
const hashKey=hash=>new URL(`__asset_cache__/sha256/${hash}`,cacheBase()).href;
const indexKey=url=>new URL(`__asset_cache__/url/${encodeURIComponent(normalizedAssetURL(url).href)}`,cacheBase()).href;
const manifestURL=()=>new URL('assets/'+assetManifestName(),base()).href;
const manifestCacheKey=()=>normalizedAssetURL(manifestURL()).href;
const check=signal=>{if(signal?.aborted)throw signal.reason||new DOMException('已取消','AbortError');};
const digest=data=>sha256Hex(data);
const changed=()=>{if(typeof window!=='undefined'&&typeof CustomEvent!=='undefined')window.dispatchEvent(new CustomEvent('dust2-cache-change'));};
async function pruneOrphanedToyCaches(){
  if(orphanPruneStarted||!caches?.keys)return;
  orphanPruneStarted=true;
  try{
    const toyRoot=toyAppRootPathname(base().pathname);
    if(!toyRoot||cacheBase().pathname!==toyRoot)return;
    const active=cacheNames();
    const allNames=await caches.keys();
    const stale=allNames.filter(name=>{
      if(name===active.assets||name===active.meta)return false;
      for(const prefix of ['dust2-assets-v1:','dust2-meta-v1:']){
        if(name.startsWith(prefix+toyRoot)&&name.length>(prefix+toyRoot).length)return true;
      }
      return false;
    });
    if(stale.length)await Promise.all(stale.map(name=>caches.delete(name).catch(()=>false)));
  }catch{}
}
async function evictLruEntries(targetFreeBytes,protectKeys=new Set(),{includeBase=false,signal}={}){
  if(!caches)return 0;
  let freed=0;
  const active=cacheNames();
  const candidates=[];
  const collect=async(storeName,tierBias)=>{
    if(signal?.aborted)return;
    try{
      const store=await caches.open(storeName);
      if(signal?.aborted||!store?.keys||!store?.delete)return;
      const keys=await store.keys();
      for(const req of keys){
        if(signal?.aborted)return;
        const url=typeof req==='string'?req:req.url;
        if(protectKeys.has(url))continue;
        const res=await store.match(req).catch(()=>null);
        if(!res)continue;
        const bytes=Number(res.headers.get('x-dust2-bytes')||res.headers.get('content-length'))||0;
        const headerTime=Number(res.headers.get('x-dust2-atime'))||0;
        const atime=Math.max(headerTime,recentAccess.get(url)?.atime||0);
        const tier=res.headers.get('x-dust2-tier')||(tierBias==='map'?'map':'optional');
        if(tier==='base'&&!includeBase)continue;
        // Evict optional skins/textured assets & old maps first; protect core base assets unless explicitly allowed.
        const priority=tier==='base'?2:(tier==='map'?1:0);
        candidates.push({store,req,url,bytes,atime,priority});
      }
    }catch{}
  };
  await collect(active.assets,'asset');
  await collect(MAPS_CACHE_NAME,'map');
  candidates.sort((a,b)=>(a.priority-b.priority)||(a.atime-b.atime)||(b.bytes-a.bytes));
  for(const item of candidates){
    if(signal?.aborted||freed>=targetFreeBytes)break;
    try{
      const deleted=await item.store.delete(item.req);
      if(deleted){
        freed+=Math.max(item.bytes,1024);
        recentAccess.delete(item.url);
      }
    }catch{}
  }
  return freed;
}
async function enforceCacheBudget(protectKeys,signal){
  if(signal.aborted||budgetTrimSignal===signal||!caches)return;
  budgetTrimSignal=signal;
  try{
    let cap=CACHE_SOFT_CAP_BYTES;
    try{
      const est=await globalThis.navigator?.storage?.estimate?.();
      if(est?.quota&&Number.isFinite(est.quota)&&est.quota>0){
        cap=Math.min(cap,Math.max(64*1024*1024,Math.floor(est.quota*0.65)));
      }
    }catch{}
    if(signal.aborted)return;
    const active=cacheNames();
    let totalBytes=(await mapBackupStats()).bytes;
    for(const name of [active.assets,MAPS_CACHE_NAME]){
      if(signal.aborted)return;
      try{
        const store=await caches.open(name);
        if(signal.aborted)return;
        for(const req of await store.keys()){
          if(signal.aborted)return;
          // Asset keys are content hashes. Count a known file only while its
          // key still exists, without reading a second copy from the WebView.
          if(name===active.assets){
            const known=recentAccess.get(typeof req==='string'?req:req.url);
            if(known?.bytes>0){totalBytes+=known.bytes;continue;}
          }
          const res=await store.match(req).catch(()=>null);
          totalBytes+=Number(res?.headers.get('x-dust2-bytes')||res?.headers.get('content-length'))||0;
        }
      }catch{}
    }
    if(!signal.aborted&&totalBytes>cap){
      await evictLruEntries(totalBytes-Math.floor(cap*0.8),protectKeys,{signal});
    }
  }catch{}finally{if(budgetTrimSignal===signal)budgetTrimSignal=null;}
}
async function ensureDownloadOrigin(signal){
  check(signal);const configured=getDownloadOrigin();if(configured)return configured;
  const render=globalThis.__DUST2_PRIVATE_MAP__?.renderUrl;
  const installed=bundled&&base().origin==='https://cs2.duskrain.cn'&&base().pathname.startsWith('/__installed__/');
  const configURL=render?new URL('../../../download-config.json',render):new URL(installed?'/download-config.json':'download-config.json',base());
  return initDownloadOrigin({configURL,pageURL:document.baseURI,signal});
}
async function stores(){try{if(!caches)return null;const n=cacheNames();const result={assets:await caches.open(n.assets),meta:await caches.open(n.meta)};void pruneOrphanedToyCaches();return result;}catch{return null;}}
export function assetURL(value){return blobs.get(canonical(value))||value;}
export function releaseDownloads(){for(const b of blobs.values())URL.revokeObjectURL(b);blobs.clear();}
export function useDownloadedAssets(manager=DefaultLoadingManager){manager.setURLModifier(assetURL);}
export async function isAssetSaved(sha256,bytes,assetPath=null){
  const rel=typeof assetPath==='string'?assetPath.replace(/^\/+/,''):'';
  const opt=rel?getBundledAssetMeta(rel)||getCdnGunMeta(rel):null;
  const expectedSha=(opt?.sha256||sha256||'').toLowerCase();
  const expectedBytes=opt?opt.bytes:bytes;
  if(bundled&&(await bundledManifest()).files.some(f=>f.sha256===sha256&&f.bytes===bytes))return true;
  const cache=await stores();
  if(!cache||!expectedSha)return false;
  const hit=await cache.assets.match(hashKey(expectedSha));
  if(hit&&Number(hit.headers.get('x-dust2-bytes'))===expectedBytes)return true;
  if(opt&&sha256&&sha256.toLowerCase()!==expectedSha){
    const origHit=await cache.assets.match(hashKey(sha256.toLowerCase()));
    if(origHit&&Number(origHit.headers.get('x-dust2-bytes'))===bytes)return true;
  }
  return false;
}

// Inventory badges scan keys once. Open responses only for catalog hashes
// actually present, using the same byte-count check as individual equips.
export async function savedCatalogAssets(resources, signal){
  const expected=new Map(resources.map(item=>[item.sha256,item.bytes]));
  const saved=new Set(),aliases=new Map();
  const rt=getStaticRuntime();
  if(rt){
    for(const item of resources){
      const rel=typeof item?.model==='string'?item.model.replace(/^\/+/,''):(typeof item?.path==='string'?item.path.replace(/^\/+/,''):'');
      if(rel&&(rt.bundledAssetSet.has(rel)||rt.bundledGzAssetSet.has(rel)||rt.bundledZstAssetSet.has(rel))){
        saved.add(item.sha256);
      }else{
        const variant=getCdnGunMeta(rel);
        if(variant){
          aliases.set(variant.sha256,item.sha256);
          expected.set(variant.sha256,variant.bytes);
        }
      }
    }
  }
  if(bundled){
    for(const file of (await bundledManifest()).files)
      if(expected.get(file.sha256)===file.bytes)saved.add(file.sha256);
  }
  if(!caches||signal?.aborted)return saved;
  let cache,keys;
  try{
    cache=await caches.open(cacheNames().assets);
    keys=await cache.keys();
  }catch{return saved;}
  const prefix=hashKey('');
  const candidates=keys.filter(key=>{
    if(!key.url.startsWith(prefix))return false;
    const hash=key.url.slice(prefix.length);
    return expected.has(hash)&&!saved.has(hash);
  }).values();
  const checkNext=async()=>{
    for(const key of candidates){
      if(signal?.aborted)return;
      const hash=key.url.slice(prefix.length);
      const hit=await cache.match(key).catch(()=>null);
      if(hit&&Number(hit.headers.get('x-dust2-bytes'))===expected.get(hash))saved.add(aliases.get(hash)||hash);
    }
  };
  await Promise.all(Array.from({length:4},checkNext));
  return saved;
}

/** SHA-keyed immutable assets. Without a supplied hash, the computed SHA is
 * indexed by URL; use sha256 or a versioned URL when optional content changes.
 * onProgress receives {loaded,total,fromCache,cached}, in decoded bytes. */
export async function fetchCachedAsset(value,options={}){
  check(options.signal);
  // Capture this match before the first asynchronous manifest/cache lookup.
  // A caller may leave independently, but leaving the match detaches everyone.
  if(options.tier==='base')return fetchAssetVariant(value,options);
  const session=background.signal,caller=options.signal;
  let signal=session,cleanup;
  if(caller){
    if(typeof AbortSignal.any==='function')signal=AbortSignal.any([caller,session]);
    else{
      const controller=new AbortController();
      const abort=event=>controller.abort(event.target.reason);
      caller.addEventListener('abort',abort,{once:true});
      session.addEventListener('abort',abort,{once:true});
      cleanup=()=>{caller.removeEventListener('abort',abort);session.removeEventListener('abort',abort);};
      signal=controller.signal;
    }
  }
  try{return await waitForDownload(fetchAssetVariant(value,{...options,signal}),signal);}
  finally{cleanup?.();}
}
// Old mirrors may have only the original model. Avoid re-probing the same
// missing object during a match. Never double the load on timeout or 429.
const missingVariants=new Set();
class UnusableAsset extends Error {}
async function fetchAssetVariant(value,options){
  check(options.signal);
  const url=absolute(value),prefix=new URL('assets/',base());
  if(url.origin===prefix.origin&&url.pathname.startsWith(prefix.pathname)){
    const variant=getCdnGunMeta('assets/'+url.pathname.slice(prefix.pathname.length));
    if(variant&&!missingVariants.has(variant.sha256)){
      // Players upgrading from a release that stored the original can use
      // that verified copy offline, without fetching an alternate encoding.
      if(options.sha256&&/^[a-f\d]{64}$/i.test(options.sha256)){
        const original=await cachedByHash(await stores(),options.sha256.toLowerCase(),options);
        if(original)return original;
      }
      const target=new URL('assets/optimized/'+variant.sha256+'.zst.glb',base());
      let response;
      try{
        response=await fetchStoredAsset(target,{...options,...variant});
      }catch(error){
        check(options.signal);
        if(!(error instanceof UnusableAsset))throw error;
      }
      if(response){
        try{return await maybeGunzipResponse(response);}
        catch{check(options.signal);}
      }
      missingVariants.add(variant.sha256);
    }
  }
  return fetchStoredAsset(value,options);
}
// Lazy readers can arrive together before the initial manifest is known.
// Share that probe, retaining each caller's own cancellation and timeout.
const manifestProbes=new Map();
async function probeManifest({signal,timeoutMs}){
  const key=manifestURL();
  let probe=manifestProbes.get(key);
  if(!probe){
    probe={controller:new AbortController(),readers:0};
    probe.promise=loadManifest({signal:probe.controller.signal})
      .finally(()=>{if(manifestProbes.get(key)===probe)manifestProbes.delete(key);});
    manifestProbes.set(key,probe);
  }
  const timed=createTimedSignal(signal,timeoutMs||8000);
  probe.readers++;
  const detach=()=>{
    if(--probe.readers===0){
      if(manifestProbes.get(key)===probe)manifestProbes.delete(key);
      probe.controller.abort(timed.signal.reason);
    }
  };
  try{return await waitForDownload(probe.promise,timed.signal,detach);}
  catch{check(timed.signal);return null;}
  finally{timed.cleanup();}
}
async function fetchStoredAsset(value,options){
  check(options.signal);const installed=await bundledEntry(value);check(options.signal);
  if(installed&&(!options.sha256||options.sha256===installed.sha256)&&(!options.bytes||options.bytes===installed.bytes)){
    const response=await fetch(absolute(value),{signal:options.signal});if(!response.ok)throw Error('本地资源损坏，请重新安装客户端。');
    options.onProgress?.({loaded:installed.bytes,total:installed.bytes,fromCache:true,cached:true});return response;
  }
  const settings={...options};
  if(!settings.sha256){
    const manifest=manifestChecked?manifestMemory:await probeManifest(settings);
    const file=manifest?.files.find(f=>canonical(f.path)===canonical(value))||rawManifestIndex.get(normalizedAssetURL(value).pathname);
    if(file){settings.sha256=file.sha256;settings.bytes??=file.bytes;}
  }
  {
    const u=absolute(value),prefix=new URL('assets/',base());
    if(u.origin===base().origin&&u.pathname.startsWith(prefix.pathname)){
      const optMeta=getBundledAssetMeta('assets/'+u.pathname.slice(prefix.pathname.length));
      if(optMeta){settings.bytes=optMeta.bytes;settings.sha256=optMeta.sha256;}
    }
  }
  check(settings.signal);
  const url=absolute(value);
  url.hash='';
  const sha=settings.sha256?.toLowerCase();
  if(sha&&!/^[a-f\d]{64}$/.test(sha))throw new Error('无效的资源 SHA-256');
  if(sha)url.searchParams.set('v',sha.slice(0,12));
  // Preserve version/signature parameters. The short HTTP version alone
  // cannot distinguish two different full manifest digests.
  const key=url.href+'#'+(sha||'');
  return joinAssetDownload(key,url,{...settings,sha256:sha});
}

async function joinAssetDownload(key,url,settings,allowRetry=true){
  const {signal,bytes}=settings;
  let entry=inflight.get(key);
  const owner=!entry;
  if(owner){
    entry={controller:new AbortController(),readers:new Set(),local:false};
    const progress=event=>{
      for(const reader of entry.readers)reader.onProgress?.(event);
    };
    entry.promise=readCachedAsset(url,{...settings,signal:entry.controller.signal,onProgress:progress},entry)
      .finally(()=>{if(inflight.get(key)===entry)inflight.delete(key);});
    inflight.set(key,entry);
  }
  // All readers (including the first) own their idle and absolute deadlines.
  // Waiting for the optional CDN slot is never counted as network inactivity.
  const timer=createTimedSignal(signal,settings.timeoutMs||8000,settings.streaming,true);
  const waiting=timer.signal;
  const reader={onProgress:settings.onProgress,reset:()=>{
    if(entry.external||settings.timeoutMs)timer.reset();
  }};
  entry.readers.add(reader);
  if(entry.started)reader.reset();
  const detach=()=>{
    entry.readers.delete(reader);
    // Local reads historically restart once if their owner exits mid-read.
    // CDN downloads belong to all readers and stop only with the last one.
    if(!entry.readers.size||(owner&&entry.local&&!timer.isTimedOut())){
      if(inflight.get(key)===entry)inflight.delete(key);
      entry.controller.abort(waiting.reason);
    }
  };
  try{
    const response=await waitForDownload(entry.promise,waiting,detach);
    check(waiting);
    const length=Number(response.headers.get('x-dust2-bytes'));
    if(Number.isFinite(bytes)&&length!==bytes)throw new UnusableAsset('资源不完整：'+url.pathname.split('/').pop()+'，请重试');
    return response.clone();
  }catch(error){
    check(waiting);
    if(allowRetry&&!owner&&entry.local&&entry.controller.signal.aborted)
      return joinAssetDownload(key,url,settings,false);
    throw error;
  }finally{
    timer.cleanup();
    entry.readers.delete(reader);
  }
}
async function cachedByHash(cache,hash,{bytes,signal,onProgress}){
  if(!cache||!hash)return null;
  const key=hashKey(hash),hit=await cache.assets.match(key);
  const length=Number(hit?.headers.get('x-dust2-bytes'));
  if(!hit||(Number.isFinite(bytes)&&length!==bytes))return null;
  recentAccess.set(key,{atime:Date.now(),bytes:length});
  check(signal);
  onProgress?.({loaded:length,total:length,fromCache:true,cached:true});
  return hit;
}
async function readCachedAsset(url,{sha256,bytes,signal,onProgress,tier='optional',priority=false,batchStores},entry){
  check(signal);
  const budgetSignal=background.signal;
  const cache=await (batchStores??stores());let expected=sha256;
  if(!expected&&cache){
    const hit=await cache.meta.match(indexKey(url));
    const indexed=hit&&(await hit.json().catch(()=>null))?.sha256;
    if(typeof indexed==='string'&&/^[a-f\d]{64}$/i.test(indexed))expected=indexed;
  }
  const cached=await cachedByHash(cache,expected,{bytes,signal,onProgress});
  if(cached)return cached;
  await ensureDownloadOrigin(signal);
  check(signal);
  entry.local=assetDownloadURL(url).origin===url.origin;
  const external=tier==='optional'&&!entry.local;
  const queuedAt=performance.now();
  if(external)cdn.waiting++;
  let release;
  try{release=await acquireNetSlot(signal,external,priority);}
  catch(error){if(external)cdn.canceled++;throw error;}
  finally{if(external)cdn.waiting--;}
  if(external){
    cdn.active++;
    cdn.maxWaitMs=Math.max(cdn.maxWaitMs,Math.round(performance.now()-queuedAt));
  }
  entry.external=external;
  entry.started=true;
  const resetIdle=()=>{for(const reader of entry.readers)reader.reset();};
  const activeSignal=signal;
  try{
    resetIdle();
    const response=await fetchAssetDownload(url,{pageURL:document.baseURI,signal:activeSignal,cache:sha256?'force-cache':'default',fetcher:(target,request)=>fetch(remoteAsset(target),request)});
    resetIdle();
    if(!response.ok||response.type==='opaque'){
      void response.body?.cancel().catch(()=>{});
      const Failure=response.status===404||response.status===410?UnusableAsset:Error;
      throw new Failure(`资源下载失败 (${response.status})：${url.pathname.split('/').pop()}`);
    }
    if(response.headers.get('content-type')?.includes('text/html')&&!url.pathname.endsWith('.html')){
      void response.body?.cancel().catch(()=>{});
      throw new UnusableAsset(`资源地址返回了网页：${url.pathname.split('/').pop()}`);
    }
    const chunks=[];let received=0;const reader=response.body?.getReader();
    const stopReader=()=>{void reader?.cancel(activeSignal.reason).catch(()=>{});};
    activeSignal.addEventListener('abort',stopReader,{once:true});
    try{
      if(reader){
        while(true){
          check(activeSignal);
          const {done,value}=await reader.read();
          if(done)break;
          check(activeSignal);
          resetIdle();chunks.push(value);received+=value.byteLength;
          onProgress?.({loaded:received,total:bytes||received,fromCache:false,cached:false});
        }
      }else{
        const value=new Uint8Array(await waitForDownload(response.arrayBuffer(),activeSignal));
        resetIdle();chunks.push(value);received=value.byteLength;
      }
    }catch(error){void reader?.cancel(error).catch(()=>{});throw error;}
    finally{activeSignal.removeEventListener('abort',stopReader);reader?.releaseLock();}
    check(activeSignal);if(Number.isFinite(bytes)&&received!==bytes)throw new UnusableAsset(`资源不完整：${url.pathname.split('/').pop()}，请重试`);
    const rawBlob=new Blob(chunks);
    const rawBuf=await rawBlob.arrayBuffer();
    const head=new Uint8Array(rawBuf,0,Math.min(12,rawBuf.byteLength));
    const isMp4Audio=head.length>=8&&head[4]===0x66&&head[5]===0x74&&head[6]===0x79&&head[7]===0x70;
    const contentType=isMp4Audio?'audio/mp4':(response.headers.get('content-type')||'application/octet-stream');
    const blob=new Blob([rawBuf],{type:contentType}),actual=await digest(rawBuf);
    check(activeSignal);if(sha256&&actual!==sha256)throw new UnusableAsset(`资源校验失败：${url.pathname.split('/').pop()}，请重试`);
    const nowTs=Date.now();
    const headers=new Headers(response.headers);headers.delete('content-encoding');headers.delete('transfer-encoding');headers.set('content-length',String(received));if(isMp4Audio)headers.set('content-type','audio/mp4');
    headers.set('x-dust2-sha256',actual);headers.set('x-dust2-bytes',String(received));headers.set('x-dust2-asset-url',normalizedAssetURL(url).href);
    headers.set('x-dust2-atime',String(nowTs));headers.set('x-dust2-tier',tier);
    const result=new Response(blob,{status:200,headers});let cached=false;
    if(cache&&cache.assets.writable){
      const assetKey=hashKey(actual),metaKey=indexKey(url);
      const writePair=async()=>{
        await waitForDownload(cache.assets.put(assetKey,result.clone()),activeSignal);
        await waitForDownload(cache.meta.put(metaKey,new Response(JSON.stringify({sha256:actual,bytes:received}),{headers:{'content-type':'application/json'}})),activeSignal);
      };
      try{
        await writePair();
        cached=true;
      }catch(error){
        check(activeSignal);
        if(error?.name==='QuotaExceededError')try{
          const eviction=evictLruEntries(Math.max(received*2,16*1024*1024),new Set([assetKey]),{includeBase:tier==='base',signal});
          const freed=await waitForDownload(eviction,signal);
          check(activeSignal);
          if(freed>0){await writePair();cached=true;}
        }catch{}
        check(activeSignal);
        if(!cached)console.warn('资源已加载，但浏览器未保存持久缓存：',error?.name||error?.message);
      }
      if(cached){
        recentAccess.set(assetKey,{atime:nowTs,bytes:received});
        requestPersistentStorage();
        changed();
        if(received>=256*1024)void enforceCacheBudget(new Set([assetKey]),budgetSignal);
      }
    }
    check(signal);onProgress?.({loaded:received,total:bytes||received,fromCache:false,cached});
    if(external)cdn.completed++;
    return result;
  }catch(error){
    if(external){
      if(signal.reason?.code==='ASSET_TIMEOUT')cdn.timedOut++;
      else if(signal.aborted)cdn.canceled++;
      else cdn.failed++;
    }
    check(signal);
    throw error;
  }finally{if(external)cdn.active--;release();}
}

function indexRawManifest(manifest){
  if(!Array.isArray(manifest?.files))return;
  for(const f of manifest.files){
    if(typeof f?.path==='string'&&typeof f?.sha256==='string'){
      rawManifestIndex.set(normalizedAssetURL(f.path).pathname,{sha256:f.sha256.toLowerCase(),bytes:f.bytes});
    }
  }
}

function validManifest(manifest){
  return Array.isArray(manifest?.files)&&manifest.files.every(f=>typeof f?.path==='string'&&Number.isSafeInteger(f.bytes)&&f.bytes>=0&&/^[a-f\d]{64}$/i.test(f.sha256));
}
async function cachedManifest(cache,key,signal){
  const hit=await cache?.meta.match(key);
  if(!hit)return null;
  const raw=await waitForDownload(hit.json().catch(()=>null),signal);
  if(!validManifest(raw))return null;
  indexRawManifest(raw);
  return clientAssetManifest(raw,!!globalThis.__DUST2_PRIVATE_MAP__);
}
async function loadManifest({signal,refresh=true}={}){
  check(signal);if(!refresh&&manifestMemory)return manifestMemory;const cache=await stores();
  const mKey=manifestCacheKey();
  if(!refresh&&cache){
    const saved=await cachedManifest(cache,mKey,signal);
    if(saved){manifestMemory=saved;return saved;}
  }
  try{if(!bundled)await ensureDownloadOrigin(signal);
    const manifestCacheMode=getStaticRuntime()?'force-cache':'no-cache';
    const response=bundled?await fetch(manifestURL(),{cache:'no-cache',signal}):await fetchAssetDownload(manifestURL(),{pageURL:document.baseURI,cache:manifestCacheMode,signal});if(!response.ok)throw new Error(`资源清单加载失败 (${response.status})`);
    const manifest=await waitForDownload(response.clone().json(),signal);
    check(signal);
    if(!validManifest(manifest))throw new Error('资源清单格式错误');
    indexRawManifest(manifest);
    manifestMemory=clientAssetManifest(manifest,!!globalThis.__DUST2_PRIVATE_MAP__);manifestChecked=true;try{await cache?.meta.put(mKey,response.clone());}catch{}return manifestMemory;
  }catch(error){
    check(signal);
    const saved=await cachedManifest(cache,mKey,signal);
    if(!saved)throw error;
    manifestMemory=saved;manifestChecked=true;return saved;
  }
}

async function matchManifest(manifest, flat, signal) {
  if (!flat) return manifest;
  const sceneFile = manifest.files.find(file => /\/dust2-(web|clear)\.gltf$/.test(file.path));
  if (!sceneFile) return flatMatchManifest(manifest);
  const response = await fetchCachedAsset(sceneFile.path, {...sceneFile, signal});
  return flatMatchManifest(manifest, cutoutImagePaths(await response.json(), sceneFile.path));
}

async function collectAssets({signal,onProgress,makeBlobs=false,flat=false}={}){
  if(makeBlobs)releaseDownloads();const controller=new AbortController(),parent=signal,abort=()=>controller.abort(parent?.reason);
  parent?.addEventListener('abort',abort,{once:true});if(parent?.aborted)abort();signal=controller.signal;let workers=[];
  try{const manifest=await matchManifest(await loadManifest({signal}),flat,signal),total=manifest.files.reduce((n,f)=>n+(getBundledAssetMeta(f.path)?.bytes??f.bytes),0);
    // Open once for the whole manifest. No global handle survives the load,
    // so the next entry sees a newly created store after a cache clear.
    const batchStores=stores();
    let next=0,complete=0,bytes=0,lastBytes=0,lastTime=performance.now(),rate=0,cachedFiles=0;
    const tick=current=>{const now=performance.now(),elapsed=(now-lastTime)/1000;if(elapsed>.35){rate=(bytes-lastBytes)/elapsed;lastTime=now;lastBytes=bytes;}onProgress?.({bytes,total,complete,count:manifest.files.length,rate,current,cachedFiles});};tick('准备地图资源');
    workers=Array.from({length:CACHE_READ_WORKERS},async()=>{while(next<manifest.files.length){check(signal);const file=manifest.files[next++],url=absolute(file.path);url.searchParams.set('v',file.sha256.slice(0,12));let seen=0,fromCache=false;
      const response=await fetchCachedAsset(url,{sha256:file.sha256,bytes:file.bytes,tier:'base',batchStores,signal,onProgress:p=>{bytes+=p.loaded-seen;seen=p.loaded;fromCache=p.fromCache;tick(file.group);}});
      if(makeBlobs)blobs.set(canonical(url),URL.createObjectURL(await response.blob()));if(fromCache)cachedFiles++;complete++;tick(file.group);
    }});await Promise.all(workers);if(makeBlobs)useDownloadedAssets();return manifest;
  }catch(error){controller.abort();await Promise.allSettled(workers);if(makeBlobs)releaseDownloads();throw error;}
  finally{parent?.removeEventListener('abort',abort);}
}
export async function downloadAssets(options={}){
  if(bundled){const manifest=await matchManifest(await loadManifest({signal:options.signal}),options.flat,options.signal);const installed=await bundledManifest();const files=new Map(installed.files.map(f=>[f.path,f]));if(!manifest.files.every(f=>files.get(f.path)?.sha256===f.sha256))throw Error('基础资源不完整，请下载完整客户端。');options.onProgress?.({bytes:manifest.totalBytes,total:manifest.totalBytes,complete:manifest.files.length,count:manifest.files.length,rate:0,current:'读取已安装资源'});return manifest;}
  // A worker serves verified asset entries only in its own document directory.
  // The root worker deliberately passes /play/ through; those map pages need
  // Blob URLs so GLTF/texture readers reuse the bytes just fetched from CDN.
  let worker;
  if(!globalThis.__DUST2_PRIVATE_MAP__){
    try{worker=globalThis.navigator?.serviceWorker?.controller;}
    catch(error){if(error?.name!=='SecurityError')throw error;}
  }
  const controlled=!!worker?.scriptURL&&new URL('.',worker.scriptURL).href===base().href;
  return collectAssets({...options,makeBlobs:!controlled});
}
export async function saveBaseAssets(options={}){
  if(!await stores())throw new Error('此浏览器无法使用离线缓存，请使用 HTTPS 或本机地址');await collectAssets({...options,makeBlobs:false});
  const stats=await getAssetCacheStats();if(!stats.complete)throw new Error('浏览器存储空间不足或缓存未能保存，请释放空间后重试');return stats;
}
export async function getAssetCacheStats(){
  const cache=await stores(),manifest=await loadManifest({refresh:false}).catch(()=>null);
  const stats={supported:!!cache,bytes:0,count:0,baseBytes:0,baseCount:0,totalBytes:manifest?.files.reduce((n,f)=>n+(getBundledAssetMeta(f.path)?.bytes??f.bytes),0)||0,totalCount:manifest?.files.length||0,complete:false,persisted:false,usage:null,quota:null};
  if(cache){for(const key of await cache.assets.keys()){const r=await cache.assets.match(key);stats.bytes+=Number(r?.headers.get('x-dust2-bytes'))||0;stats.count++;}
    for(const file of manifest?.files||[]){
      const opt=getBundledAssetMeta(file.path);
      const expectedSha=(opt?.sha256||file.sha256).toLowerCase();
      const expectedBytes=opt?opt.bytes:file.bytes;
      let r=await cache.assets.match(hashKey(expectedSha));
      let matchedBytes=r&&Number(r.headers.get('x-dust2-bytes'))===expectedBytes?expectedBytes:0;
      if(!matchedBytes&&opt&&file.sha256.toLowerCase()!==expectedSha){
        r=await cache.assets.match(hashKey(file.sha256.toLowerCase()));
        if(r&&Number(r.headers.get('x-dust2-bytes'))===file.bytes)matchedBytes=file.bytes;
      }
      if(matchedBytes){stats.baseCount++;stats.baseBytes+=matchedBytes;}
    }
    stats.complete=stats.totalCount>0&&stats.baseCount===stats.totalCount;}
  const privateName=privateMapCacheName();stats.privateMapBytes=0;
  const backup=await mapBackupStats();
  stats.privateMapBytes+=backup.bytes;stats.bytes+=backup.bytes;stats.count+=backup.count;
  for(const mapStore of [privateName,MAPS_CACHE_NAME].filter(Boolean)){
    if(caches){try{const maps=await caches.open(mapStore);for(const key of await maps.keys()){const response=await maps.match(key),bytes=Number(response?.headers.get('x-dust2-bytes')||response?.headers.get('Content-Length'))||0;stats.privateMapBytes+=bytes;stats.bytes+=bytes;stats.count++;}}catch{}}
  }
  try{stats.persisted=await navigator.storage?.persisted?.()||false;const e=await navigator.storage?.estimate?.();stats.usage=e?.usage??null;stats.quota=e?.quota??null;}catch{}return stats;
}
export async function clearAssetCache(){
  const n=cacheNames(),privateName=privateMapCacheName();
  const deletes=caches?[caches.delete(n.assets),caches.delete(n.meta),caches.delete(MAPS_CACHE_NAME),
    ...(privateName?[caches.delete(privateName)]:[])]:[];
  await Promise.all([clearMapBackup(),...deletes]);
  manifestMemory=null;manifestChecked=false;rawManifestIndex.clear();recentAccess.clear();changed();
  return getAssetCacheStats();
}
