import { parseArea, parseProfile, type Position, type AreaGeometry, type ProfileGeometry } from './area-geometry.js';

export type DrawingGeometry = AreaGeometry | ProfileGeometry | {type:'Point'; coordinates:Position};
export type Drawing = {type:'Feature'; id:string; geometry:DrawingGeometry; properties:{name:string;note:string;visible?:boolean;color?:string;opacity?:number;size?:number}};
export type LayerRef = {type:'job'|'group'; id:string; kind?:'dem'|'dsm'|'dtm'; name:string; visible:boolean; opacity:number};
export type Camera = {center:Position; zoom:number; pitch:number; bearing:number};
export type Workspace = {id:string; revision:number; name:string; layers:LayerRef[]; features:Drawing[]; camera:Camera|null};
export const layerKey = (ref:LayerRef) => [ref.type,ref.id,ref.kind].filter(Boolean).join('-');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function fail(msg:string):never { throw new Error(msg); }
function record(v:unknown):Record<string,unknown> {
  if (!v || typeof v!=='object' || Array.isArray(v)) fail('Expected an object.');
  return v as Record<string,unknown>;
}
function label(v:unknown,max:number) {
  if (typeof v!=='string' || !v.trim() || v.length>max) fail('A name is missing or too long.');
  return v.trim();
}
function num(v:unknown,min:number,max:number) {
  if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max) fail('Invalid numeric value.');
  return v;
}
function position(v:unknown):Position {
  if (!Array.isArray(v)||v.length!==2) fail('Expected a longitude and latitude.');
  return [num(v[0],-180,180),num(v[1],-90,90)];
}
export function drawingGeometry(input:unknown):DrawingGeometry {
  const g=record(input);
  if(g.type==='Point') return {type:'Point',coordinates:position(g.coordinates)};
  if(g.type==='LineString') return parseProfile(g);
  return parseArea(g);
}
export function workspaceContent(value:unknown):Pick<Workspace,'name'|'camera'|'layers'|'features'> {
  const v=record(value);
  if(!Array.isArray(v.layers)||v.layers.length>64||!Array.isArray(v.features)||v.features.length>250) fail('Use at most 64 layers and 250 drawings.');
  const layers=v.layers.map((item):LayerRef=>{
    const l=record(item);
    if(typeof l.id!=='string'||!uuid.test(l.id)||typeof l.visible!=='boolean'||(l.type!=='job'&&l.type!=='group')) fail('Invalid layer reference.');
    const kind=l.kind;
    if(l.type==='group' && kind!=='dem' && kind!=='dsm' && kind!=='dtm') fail('Choose a DEM, DSM or DTM layer.');
    return {id:l.id,type:l.type,name:label(l.name,512),visible:l.visible,opacity:num(l.opacity,0,1),...(l.type==='group'?{kind:kind as LayerRef['kind']}:{})};
  });
  const features=v.features.map((item):Drawing=>{
    const f=record(item), p=record(f.properties);
    if(f.type!=='Feature'||typeof f.id!=='string'||!uuid.test(f.id)||typeof p.note!=='string'||p.note.length>4000) fail('Invalid drawing ID or note.');
    const properties: Drawing['properties'] = { name: label(p.name, 160), note: p.note };
    if (p.visible !== undefined) {
      if (typeof p.visible !== 'boolean') fail('Invalid drawing visibility.');
      properties.visible = p.visible;
    }
    if (p.color !== undefined) {
      if (typeof p.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(p.color)) fail('Use a six-digit drawing color.');
      properties.color = p.color;
    }
    if (p.opacity !== undefined) properties.opacity = num(p.opacity, 0, 1);
    if (p.size !== undefined) properties.size = num(p.size, 1, 16);
    return { type: 'Feature', id: f.id, geometry: drawingGeometry(f.geometry), properties };
  });
  if(new Set(layers.map(layerKey)).size!==layers.length || new Set(features.map(f=>f.id)).size!==features.length) fail('Duplicate layer or drawing.');
  let camera:Camera|null=null;
  if(v.camera!=null){const c=record(v.camera); camera={center:position(c.center),zoom:num(c.zoom,0,24),pitch:num(c.pitch,0,85),bearing:num(c.bearing,-180,180)};}
  return {name:label(v.name,120),layers,features,camera};
}
