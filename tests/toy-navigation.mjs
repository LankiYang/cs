import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = path => readFile(new URL('../'+path,import.meta.url),'utf8');

test('credits and game panels have no outbound web links or APK launcher',async()=>{
  for(const path of ['private.html','index.html','client/settings-ui.js','client/skin-menu.js','client/mobile-shell.js']){
    const text=await source(path);
    assert.doesNotMatch(text,/<a\b[^>]*href=["'](?:https?:)?\/\/(?!([\w-]+\.)*bilibili\.com\/)|full-skin-list|data-mobile-android|totalcsgo\.com/i,path);
  }
});

test('Toy matchmaking localizes map routes and never follows a foreign join URL',async()=>{
  const script=await source('scripts/maps/mode-ui/screen.js');
  const code=script.slice(script.indexOf('const toLocalMatchUrl ='),script.indexOf('const matchRouteUrl ='));
  const join=vm.runInNewContext(code+'\ntoLocalMatchUrl',{URL,URLSearchParams,RT:{},location:new URL('https://game.test/toy/index.html')});
  assert.equal(join('https://node.test/perf/play/de_dust2/?room=ABCD'),'./play.html?room=ABCD&map=de_dust2');
  assert.equal(join('./play.html?map=de_dust2'),'https://game.test/toy/play.html?map=de_dust2');
  for(const url of ['//other.test/page','https://other.test','javascript:void(0)',null])assert.equal(join(url),null);
});

import { arenaMaps, matchModes } from '../shared/match-modes.js';

test('arena lobby bypasses the control plane and checks gateway recommendations against the selected mode', async () => {
  const script = await source('scripts/maps/mode-ui/screen.js');
  const part = (start, end) => script.slice(script.indexOf(start), script.indexOf(end));
  const helpers = [
    part('const toLocalMatchUrl =', 'const matchRouteUrl ='),
    part('const rules = matchModes.modes;', 'const supportsMode ='),
    part('const ensureWinTargetParam =', 'const query ='),
    part('function quickMatchPath(', 'function renderQuickJoinUI('),
    '({usesControlPlane, quickMatchPath})',
  ].join('\n');
  const maps = [{id:'de_dust2'}, ...Object.values(arenaMaps)];
  const pve = { action:'create', mode:'pve', mapId:'de_pvepyramid', joinUrl:'/perf/play/de_pvepyramid/?autostart=1&matchMode=pve' };
  for (const RT of [null, {}]) {
    const {usesControlPlane, quickMatchPath} = vm.runInNewContext(helpers, {
      URL, URLSearchParams, RT, location:new URL('https://game.test/toy/index.html'), maps, matchModes, controlPlaneEnabled:true,
    });
    for (const id of ['any','defuse','deathmatch']) assert.equal(usesControlPlane(id), true);
    for (const id of ['pve','infection','missing']) assert.equal(usesControlPlane(id), false);
    assert.equal(quickMatchPath(pve,'pve'), RT ? './play.html?autostart=1&matchMode=pve&map=de_pvepyramid' : 'https://game.test'+pve.joinUrl);
    const infection = {action:'create', mode:'infection', mapId:'de_pyramid', joinUrl:'/perf/play/de_pyramid/?autostart=1&matchMode=infection'};
    assert.match(quickMatchPath(infection,'infection'), /winTarget=9/);
    assert.equal(quickMatchPath(infection,'pve'), null);
    assert.equal(quickMatchPath({...pve,joinUrl:infection.joinUrl},'pve'), null);
    const join = {action:'join',room:{mode:'deathmatch',mapId:'de_dust2'},joinUrl:'/perf/play/de_dust2/?join=1&room=ABCD&matchMode=deathmatch'};
    assert.equal(quickMatchPath(join,'pve'), null);
    assert.match(quickMatchPath(join,'defuse'), /room=ABCD/);
    assert.equal(quickMatchPath({...join,action:'create'},'defuse'), null);
  }
});
