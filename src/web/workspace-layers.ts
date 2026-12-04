import type { Map as GLMap } from 'maplibre-gl';
import type { Job } from '../types.js';
import { layerKey, type LayerRef } from '../workspace-document.js';
import { addTileLayer } from './job-map-layer.js';
import { previewJobFor, type Group } from './elevation-group.js';

type API = (url: string, init?: RequestInit) => Promise<Response>;
type Mounted = {ids: string[]; bounds?: number[]; error?: string; model?: boolean};
export function workspaceLayers(map: GLMap, gl: typeof import('maplibre-gl'), api: API) {
  const groups = new Map<string, Group>();
  const mounted = new Map<string, Mounted>();
  let closed = false;
  let models: ReturnType<typeof import('./model3d.js').workspaceModels> | undefined;
  map.once('remove', () => { closed = true; });
  async function mount(ref: LayerRef) {
    const key = layerKey(ref);
    try {
      let job: Job, url: string | undefined;
      if (ref.type === 'group' && ref.kind) {
        const group = groups.get(ref.id) ?? await (await api('/api/elevation-groups/' + ref.id)).json() as Group;
        groups.set(ref.id, group);
        const layer = group.layers?.[ref.kind];
        const descriptor = layer && previewJobFor(group, layer);
        if (!descriptor) throw new Error('The published layer is unavailable.');
        job = descriptor as unknown as Job;
        url = layer!.links.cog;
      } else job = await (await api('/api/jobs/' + ref.id)).json();
      if (closed) return;
      const info: Mounted = { ids: [], bounds: job.metadata?.bounds as number[] | undefined };
      mounted.set(key, info);
      const kind = job.metadata?.kind;
      if (kind === 'model3d') {
        const {workspaceModels} = await import('./model3d.js');
        if (closed) return;
        info.model = true;
        const anchor = 'ws-model-' + job.id;
        map.addLayer({id:anchor,type:'background',paint:{'background-opacity':0}});
        models ??= workspaceModels(map);
        models.add(job.id, message => {info.error = message;});
        info.ids = [anchor];
        if (!info.bounds && Number.isFinite(job.metadata?.longitude) && Number.isFinite(job.metadata?.latitude)) {
          const x=Number(job.metadata?.longitude), y=Number(job.metadata?.latitude);
          info.bounds=[x,y,x,y];
        }
      } else if (kind === 'encoded-raster') {
        const {showEncodedTiles, parseEncodedTileJSON} = await import('./encoded-preview.js');
        const metadata = parseEncodedTileJSON(await (await api('/api/jobs/' + ref.id + '/tilejson')).json());
        if (closed) return;
        showEncodedTiles(map, gl, metadata, api, key);
        info.ids = [key];
      } else if (kind === 'scientific' || kind === 'elevation' && job.options.elevationOutput === 'cog') {
        const {showCog} = await import('./cog.js');
        if (closed) return;
        await showCog(map, gl, job, false, url, key);
        info.ids = [key];
      } else if (kind === 'elevation') {
        const encoding = job.options.elevationOutput === 'terrarium' ? 'terrarium' : 'mapbox';
        map.addSource(key, {type:'raster-dem', tiles:[location.origin+'/api/jobs/'+ref.id+'/tiles/{z}/{x}/{y}'], encoding, tileSize:256, maxzoom:job.options.maxZoom});
        map.addLayer({id:key, type:'hillshade', source:key});
        info.ids = [key];
      } else info.ids = addTileLayer(map, job, '#087f8c').layerIds;
    } catch (error) { mounted.set(key, {ids:[],error:String(error)}); }
  }
  function update(refs: LayerRef[]) {
    if (closed) return;
    for (const [key, info] of mounted) {
      if (!refs.some(r => layerKey(r) === key)) for (const id of info.ids) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none');
    }
    for (const ref of refs) {
      for (const id of mounted.get(layerKey(ref))?.ids ?? []) {
        const layer = map.getLayer(id);
        if (!layer) continue;
        map.setLayoutProperty(id, 'visibility', ref.visible ? 'visible' : 'none');
        if (layer.type==='raster'||layer.type==='fill'||layer.type==='circle'||layer.type==='line') map.setPaintProperty(id, `${layer.type}-opacity`, layer.type==='fill' ? 0.45 * ref.opacity : ref.opacity);
        if (layer.type==='hillshade') map.setPaintProperty(id, 'hillshade-exaggeration', ref.opacity);
        map.moveLayer(id, map.getLayer('ws-fill') ? 'ws-fill' : undefined);
      }
    }
    models?.update(refs.filter(r=>r.type==='job' && mounted.get(layerKey(r))?.model));
  }
  return {mount, update, groups, mounted};
}
