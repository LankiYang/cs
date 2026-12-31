import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {Scene,Texture} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';
import {parsePerf8Bundle} from '../client/perf8-map-bundle.js';
import lock from '../config/perf8-maps.json' with { type: 'json' };
import {PrivateMapBreakables} from '../client/private-map-breakables.js';
import {PRIVATE_BREAKABLES} from '../shared/private-map-breakables-data.js';

const mapDir=path.resolve(process.env.PERF_MAP_ROOT || 'artifacts/performance-maps/maps-v1','de_mirage');
test('compiled Mirage panels hide and restore every visible render part and leave other panels intact', {
  skip: !fs.existsSync(mapDir),
},async()=>{
  const source=fs.readFileSync(path.join(mapDir,'render/map.p8b'));
  assert.equal(createHash('sha256').update(source).digest('hex'),lock.maps.de_mirage.perf8.sha256);
  const {baseGlb}=parsePerf8Bundle(source);
  const before=globalThis.ProgressEvent;
  globalThis.ProgressEvent ||= class extends Event {constructor(type,options){super(type);Object.assign(this,options);}};
  let gltf;
  // Node has no browser image decoder. Keep the actual mesh and material
  // graph for the visibility assertions, substituting only decoded textures.
  const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(()=>({
    name:'test-texture',loadTexture:()=>Promise.resolve(new Texture()),
  }));
  try {gltf=await loader.parseAsync(Uint8Array.from(baseGlb).buffer,'');}
  finally {if(!before)delete globalThis.ProgressEvent;}
  const json=gltf.parser.json;
  const scene=new Scene();scene.add(gltf.scene);
  const definitions=PRIVATE_BREAKABLES.objects.map(def=>({...def,nodeNames:[def.id],
    nodeIndices:[json.nodes.findIndex(n=>n.name===def.id)],restoredNodeIndices:[]}));
  const panels=new PrivateMapBreakables({gltf,scene,definitions});
  const count=id=>{
    const result={surface:0,outline:0};
    gltf.scene.getObjectByName(id).traverseVisible(object=>{
      if(object.isMesh)result.surface++;
      if(object.isLineSegments)result.outline++;
    });
    return result;
  };
  const expected=new Map(definitions.map(({id})=>[id,count(id)]));
  const outlined=json.extras?.outlineVersion===1;
  for(const {id} of definitions) {
    const shown=count(id);
    assert.ok(shown.surface>0,id);
    assert.equal(shown.outline>0,outlined,id);
    panels.sync({round:{number:1},mapBreakables:definitions.map(def=>({id:def.id,broken:def.id===id}))});
    assert.deepEqual(count(id),{surface:0,outline:0});
    for(const other of definitions.filter(def=>def.id!==id))assert.deepEqual(count(other.id),expected.get(other.id));
    panels.reset();
    assert.deepEqual(count(id),shown);
  }
  panels.dispose();
});
