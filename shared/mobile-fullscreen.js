export const isAndroidApp=(ua=navigator.userAgent)=>/\bDustIIAndroid\//.test(ua);
export const isBiliToyApp=(nav=globalThis.navigator)=>/\b(?:BiliApp|BiliHarmony)\b/i.test(String(nav?.userAgent||''));
export function fullscreenActive(doc=globalThis.document){
  try{return !!doc?.fullscreenElement;}catch{return false;}
}
// Keep the protected call before the first await: a touch click activates it.
export async function requestGameFullscreen({doc=document,nav=navigator,screenObject=screen,win=globalThis.window,native=isAndroidApp(nav?.userAgent),requestToyImmersive=null,orientation='landscape'}={}){
  if(native)return {fullscreen:true,native:true};
  if(typeof requestToyImmersive==='function'&&(isBiliToyApp(nav)||typeof win?.toy?.setContainerMode==='function')){
    let result;
    try{result=await requestToyImmersive();}catch{/* The host may deny this synchronously. */}
    if(result?.ok)return {fullscreen:true,toyImmersive:true,orientation:result.orientation||orientation,immersive:true};
  }else if(isBiliToyApp(nav)&&typeof win?.toy?.setContainerMode==='function'){
    let supported=true;
    if(typeof win.toy.isSupport==='function'){
      try{supported=await win.toy.isSupport('setContainerMode');}catch{supported=false;}
    }
    if(supported){
      try{
        await win.toy.setContainerMode({orientation,immersive:true});
        return {fullscreen:true,toyImmersive:true,orientation,immersive:true};
      }catch{/* Fall through to standard Web Fullscreen API. */}
    }
  }
  if(!fullscreenActive(doc)){
    try{
      if(!doc?.documentElement?.requestFullscreen)return {fullscreen:false,reason:'unsupported'};
      if(nav.userActivation?.isActive===false)return {fullscreen:false,reason:'gesture'};
      await doc.documentElement.requestFullscreen({navigationUI:'hide'});
    }
    catch{return {fullscreen:false,reason:'denied'};}
  }
  try{
    if(orientation==='auto')screenObject.orientation?.unlock?.();
    else await screenObject.orientation?.lock?.(orientation);
  }catch{/* Fullscreen still works without an orientation lock. */}
  return {fullscreen:fullscreenActive(doc)};
}
