// Elevation groups in the console: a "Create tiles → Elevation group" switch for
// multi-file DEM/DSM/DTM upload, data preparation (assign or normalise CRS,
// NoData, band, resample to a common grid), priority ordering, server-side plan
// checks and publish; plus the "Elevation groups" panel listing published and
// draft groups with preview, coverage, BBOX subsets, revise and reprocess.
// Kept independent of app.ts; the host passes a small context.
import { iconElement } from './icons.js';
import { createElevationAreaPanel } from './elevation-area.js';

type Kind = 'dem' | 'dsm' | 'dtm';
const KINDS: Kind[] = ['dem', 'dsm', 'dtm'];
const KIND_LABEL: Record<Kind, string> = { dem: 'DEM', dsm: 'DSM', dtm: 'DTM' };
const KIND_COLOR: Record<Kind, string> = { dem: '#2563eb', dsm: '#c2410c', dtm: '#0f766e' };
const DATUMS = ['EGM2008 geoid', 'EGM96 geoid', 'Indonesian Geoid 2020 version 1', 'NAVD88', 'EVRF2007'];

/** CRS presets for assigning a missing or wrong CRS label (pixels unchanged). */
const CRS_PRESETS: { code: string; label: string; coordinates: 'degrees' | 'meters' }[] = [
  { code: 'EPSG:9470+3855', label: 'SRGI2013 + EGM2008 height (DEMNAS)', coordinates: 'degrees' },
  { code: 'EPSG:4326+3855', label: 'WGS 84 + EGM2008 height', coordinates: 'degrees' },
  { code: 'EPSG:9529', label: 'SRGI2013 + INAGeoid2020 v1 height', coordinates: 'degrees' },
  { code: 'EPSG:9470', label: 'SRGI2013 (horizontal only)', coordinates: 'degrees' },
  { code: 'EPSG:4326', label: 'WGS 84 (horizontal only)', coordinates: 'degrees' },
  { code: 'EPSG:9488+3855', label: 'SRGI2013 / UTM 48S + EGM2008', coordinates: 'meters' },
  { code: 'EPSG:9489+3855', label: 'SRGI2013 / UTM 49S + EGM2008', coordinates: 'meters' },
  { code: 'EPSG:9490+3855', label: 'SRGI2013 / UTM 50S + EGM2008', coordinates: 'meters' },
  { code: 'EPSG:9488', label: 'SRGI2013 / UTM 48S', coordinates: 'meters' },
  { code: 'EPSG:9489', label: 'SRGI2013 / UTM 49S', coordinates: 'meters' },
  { code: 'EPSG:9490', label: 'SRGI2013 / UTM 50S', coordinates: 'meters' },
  { code: 'EPSG:32748', label: 'WGS 84 / UTM 48S', coordinates: 'meters' },
  { code: 'EPSG:32749', label: 'WGS 84 / UTM 49S', coordinates: 'meters' },
  { code: 'EPSG:32750', label: 'WGS 84 / UTM 50S', coordinates: 'meters' },
];
/** GDAL resampling suite with guidance; the first entry is the default for elevation. */
const RESAMPLING: { value: string; label: string; hint: string }[] = [
  { value: 'bilinear', label: 'Bilinear — recommended for DEM', hint: 'Distance-weighted average of 4 pixels; smooth terrain without stair steps.' },
  { value: 'cubic', label: 'Cubic convolution — imagery', hint: '4×4 neighbourhood with sharper edges; can overshoot slightly on terrain.' },
  { value: 'cubicspline', label: 'Cubic spline — smooth terrain', hint: 'Smooths noisy surfaces while preserving curvature.' },
  { value: 'lanczos', label: 'Lanczos — highest detail', hint: 'Windowed sinc; sharpest, slowest, may ring at cliffs.' },
  { value: 'average', label: 'Average — downsampling', hint: 'Mean of all contributing pixels; for coarser target grids.' },
  { value: 'mode', label: 'Mode — categorical', hint: 'Most frequent value; for classified rasters, not heights.' },
  { value: 'near', label: 'Nearest — exact values (warning for DEM)', hint: 'Copies source values; causes visible stair steps on 3D terrain.' },
];

interface Inspection { width: number; height: number; pixelSize: number[]; bounds: number[]; crs: { horizontal: string; id: string | null; vertical: { name: string; datum: string | null } | null }; dataType: string; noData: number | string | null; scale: number; offset: number; mask: string; metadata: { unit: string | null; heightReference: string | null; verticalDatum: string | null }; warnings: string[] }
interface Diagnosis { driver: string | null; width: number | null; height: number | null; bands: number; dataType: string | null; origin: number[] | null; pixelSize: number[] | null; crs: { name: string; id: string | null; vertical: string | null; axisUnit: string | null } | null; coordinates: 'degrees' | 'meters' | 'unknown'; noData: string | null; bandUnit: string | null; suspectCrs: string | null }
interface PrepRecord { at: string; operations: string[]; pixelsUnchanged: boolean; checksum?: { before: number; after: number }; reference?: string }
type FileState = 'PENDING' | 'UPLOADING' | 'READY' | 'REJECTED' | 'HELD' | 'PREPARING';
type Origin = { kind: 'upload'; sidecars?: string[] } | { kind: 'zip'; archive: string; entry: string; sidecars?: string[] } | { kind: 's3'; bucket: string; key: string; etag: string; size: number; sidecars?: string[] };
interface GroupFile { fileId: string; filename: string; state: FileState; size: number | null; code: string | null; error: string | null; inspection: Inspection | null; diagnosis: Diagnosis | null; prepared: PrepRecord[]; hasOriginal: boolean; origin?: Origin | null; pendingSidecars?: string[]; uploadUrl: string }
interface ImportState { label: string; total: number; finished: number; failed: number }
interface Layer { kind: Kind; sourceCount: number; fileIds: string[]; bounds: number[]; width: number; height: number; resolution: number[]; crs: { horizontal: string }; unit: string; heightReference: string; verticalDatum: string | null; noData: unknown; scale: number; offset: number; minimum?: number; maximum?: number; validPercent?: number; coverageRatio: number; links: { subset: string; cog: string; tiles?: string }; preview?: { crsWkt?: string; geoTransform?: number[] }; terrainZoom?: { min: number; max: number } | null }
interface TileOutput { jobId: string; kind: Kind; format: 'terrain-rgb' | 'terrarium'; minZoom: number; maxZoom: number; pmtiles: boolean; terrainNoDataHeight: number; status: string; stage: string; progress: number; code: string | null; error: string | null; links: { tiles: string; tilejson: string; mbtiles: string; pmtiles?: string } }
interface ManifestLayer { fileIds: string[]; unit?: string; heightReference?: string; verticalDatum?: string }
export interface Group {
  groupId: string; name: string; status: string; kinds: Kind[]; fileCount: number; readyFiles: number; heldFiles?: number; jobId: string | null; expiresAt: string | null; importing?: ImportState | null; preview?: DraftPreview | null;
  revision?: number; revisionOf?: { groupId: string; name: string | null } | null; supersededBy?: { groupId: string; name: string; revision: number } | null;
  job: { status: string; stage: string; progress: number; code: string | null; error: string | null } | null;
  files?: GroupFile[]; layers?: Partial<Record<Kind, Layer>>; bounds?: number[] | null; outputs?: TileOutput[];
  manifest?: { layers: Partial<Record<Kind, ManifestLayer>> } | null; seed?: { layers: Partial<Record<Kind, ManifestLayer>> } | null;
}
interface PlanIssue { code: string; message: string; kind?: Kind; fileIds?: string[] }
interface Plan { ok: boolean; issues: PlanIssue[]; layers: Partial<Record<Kind, { width: number; height: number; sourceCount: number; coverageRatio: number; overlaps: unknown[]; noData: unknown; unit: string; heightReference: string; verticalDatum: string | null }>> }
type MapLike = import('maplibre-gl').Map;

export interface ElevationGroupContext {
  api: (path: string, init?: RequestInit) => Promise<Response>;
  notice: (message: string) => void;
  getMap: () => MapLike | undefined;
  showTilePreview: () => boolean;
  readOnly: () => boolean;
  refreshResults: () => Promise<void>;
  addWorkspace: (group: Group) => void;
  /** Opens a COG in the host's elevation preview; `job` is a preview-only descriptor. */
  previewCog?: (job: PreviewJob, url: string) => Promise<void>;
  /** Opens a regular TileO job (for example terrain tiles built from a group layer) in the host preview. */
  previewJob?: (jobId: string) => Promise<void>;
  viewJobLog: (jobId: string) => Promise<void>;
  benchmarkJob: (jobId: string) => Promise<void>;
  deleteJob: (jobId: string, name: string) => Promise<void>;
  copyJobValue: (value: string, label: string) => Promise<void>;
  /** Opens terrain tiles from a URL template (draft VRT previews) in the host's 3D preview. */
  previewTiles?: (job: PreviewJob | TerrainPreviewJob, tilesUrl: string) => Promise<void>;
}
export interface TerrainPreviewJob {
  id: string; filename: string; status: 'COMPLETED';
  options: { pipeline: 'elevation'; elevationOutput: 'terrain-rgb'; elevationKind: Kind; elevationUnit: 'm'; heightReference: string; minZoom: number; maxZoom: number; terrainNoDataHeight: number };
  metadata: { kind: 'elevation'; bounds: number[]; sourceStatistics: Record<string, string> };
}
interface PreviewKindState { version: string; bounds: number[]; minzoom: number; maxzoom: number; unit: string; heightReference: string | null; blocks: number; tiles: string }
interface DraftPreview { state: 'building' | 'ready' | 'failed'; done: number; total: number; error: string | null; resampling: string; kinds: Partial<Record<Kind, PreviewKindState>> }

/** The subset of a job record the host's COG elevation preview reads. */
export interface PreviewJob {
  id: string; filename: string; status: 'COMPLETED';
  options: { pipeline: 'elevation'; elevationOutput: 'cog'; elevationKind: Kind; elevationUnit: 'm' | 'ft'; heightReference: string };
  metadata: { kind: 'elevation'; bounds: number[]; cog: { crsWkt: string; geoTransform: number[]; scale: number; offset: number; noData?: unknown }; sourceStatistics: Record<string, string> };
}

/** Builds the preview descriptor for a published group layer, or null when the server did not report its georeference. */
export function previewJobFor(group: { groupId: string; name: string }, layer: Layer): PreviewJob | null {
  const crsWkt = layer.preview?.crsWkt, geoTransform = layer.preview?.geoTransform;
  if (!crsWkt || !geoTransform || layer.minimum === undefined || layer.maximum === undefined) return null;
  const scale = layer.scale || 1, offset = layer.offset || 0;
  return {
    id: `eg-${group.groupId}-${layer.kind}`, filename: `${group.name} · ${KIND_LABEL[layer.kind]}`, status: 'COMPLETED',
    options: { pipeline: 'elevation', elevationOutput: 'cog', elevationKind: layer.kind, elevationUnit: layer.unit === 'ft' ? 'ft' : 'm', heightReference: layer.heightReference },
    metadata: {
      kind: 'elevation', bounds: layer.bounds,
      cog: { crsWkt, geoTransform, scale, offset, noData: layer.noData ?? undefined },
      // The renderer applies scale/offset to raw statistics; the layer range is already in height units.
      sourceStatistics: { STATISTICS_MINIMUM: String((layer.minimum - offset) / scale), STATISTICS_MAXIMUM: String((layer.maximum - offset) / scale) },
    },
  };
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
  const node = document.createElement(tag); if (className) node.className = className; if (text) node.textContent = text; return node;
};
const icon = (name: string) => iconElement(name, 'icon icon-fw');
const fmtBytes = (n: number | null | undefined) => !n ? '' : n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
const fmtNumber = (n: number) => Math.abs(n) >= 100 ? n.toFixed(0) : Math.abs(n) >= 1 ? n.toFixed(2) : n.toPrecision(3);
const guessKind = (name: string): Kind => /dsm|surface/i.test(name) ? 'dsm' : /dtm|terrain|bare/i.test(name) ? 'dtm' : 'dem';
const ACCEPT = '.tif,.tiff,.tfw,.tifw,.tiffw,.wld,.prj,.xml,.msk,.ovr,.zip';
const fromInputFiles = (input: HTMLInputElement) => [...(input.files ?? [])].map(file => ({ file, path: file.webkitRelativePath || file.name }));
const suggestName = (files: File[]) => files[0]!.name.replace(/\.(tif|tiff)$/i, '').replace(/[_-]?(dem|dsm|dtm)[_-]?/ig, ' ').replace(/[_-]+\d+[_-]?\d*(_v[\d.]+)?$/i, '').trim() || 'Elevation group';
function button(label: string, iconName: string, className = 'secondary eg-btn') {
  const b = el('button', className); b.type = 'button'; b.append(icon(iconName), document.createTextNode(label ? ` ${label}` : '')); return b;
}
/** Web-mercator tiles covering WGS84 bounds at a zoom (same grid as the server's terrain plan). */
function tilesAt(bounds: number[], zoom: number) {
  const n = 2 ** zoom, clampLat = (lat: number) => Math.max(-85.0511287798, Math.min(85.0511287798, lat));
  const x = (lon: number) => Math.min(n - 1, Math.max(0, Math.floor((lon + 180) / 360 * n)));
  const y = (lat: number) => Math.min(n - 1, Math.max(0, Math.floor((1 - Math.asinh(Math.tan(clampLat(lat) * Math.PI / 180)) / Math.PI) / 2 * n)));
  return (x(bounds[2]!) - x(bounds[0]!) + 1) * (y(bounds[1]!) - y(bounds[3]!) + 1);
}
function field(label: string, control: HTMLElement, className = 'eg-decl-field') { const wrap = el('label', className, label); wrap.append(control); return wrap; }
function selectOf(options: [string, string][], value = '') {
  const s = el('select'); for (const [v, text] of options) { const o = el('option', '', text); o.value = v; o.selected = v === value; s.append(o); } return s;
}

interface Row { fileId: string; filename: string; kind: Kind; file?: File; sidecars?: File[]; origin?: Origin | null; state: FileState; progress: number; code: string | null; error: string | null; inspection: Inspection | null; diagnosis: Diagnosis | null; prepared: PrepRecord[]; hasOriginal: boolean; size: number | null }
interface Draft { groupId: string; name: string; revision: number; revisionOf: string | null; rows: Row[]; declarations: Record<Kind, { unit: string; heightReference: string; verticalDatum: string }>; plan?: Plan; planTimer?: ReturnType<typeof setTimeout>; prepOpen: Set<string>; bulk?: { kind: Kind | 'held'; fileIds: string[] }; importing?: ImportState | null; transfer?: { label: string; progress: number } | null; pollTimer?: ReturnType<typeof setTimeout>; s3Open?: boolean; preview?: DraftPreview | null; previewResampling?: string }
const rowFrom = (slot: GroupFile, kind: Kind, file?: File): Row => ({
  fileId: slot.fileId, filename: slot.filename, kind, file, state: slot.state === 'UPLOADING' ? 'PENDING' : slot.state, progress: slot.state === 'READY' ? 1 : 0,
  code: slot.code, error: slot.error, inspection: slot.inspection, diagnosis: slot.diagnosis ?? null, prepared: slot.prepared ?? [], hasOriginal: !!slot.hasOriginal, size: slot.size, origin: slot.origin ?? null,
});

// Client-side mirror of the server's name classification: rasters and their sidecars share directory + base name.
const SIDECAR_SUFFIX = /(\.(tif|tiff))?\.(aux\.xml|msk|ovr)$|\.(tfw|tifw|tiffw|wld|prj)$/i;
const isJunk = (path: string) => path.split('/').some(part => part === '__MACOSX' || part === '.DS_Store' || part === 'Thumbs.db' || part.startsWith('._'));
interface LocalSource { file: File; path: string }
function bundleLocal(sources: LocalSource[]) {
  const keyOf = (path: string, base: string) => `${path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : ''}${base}`.toLowerCase();
  const rasters = new Map<string, { file: File; sidecars: File[] }>(), zips: File[] = [], skipped: string[] = [], sidecars: LocalSource[] = [];
  for (const source of sources) {
    const name = source.file.name;
    if (isJunk(source.path)) continue;
    if (/\.zip$/i.test(name)) zips.push(source.file);
    else if (SIDECAR_SUFFIX.test(name)) sidecars.push(source);
    else if (/\.(tif|tiff)$/i.test(name)) { const key = keyOf(source.path, name.replace(/\.(tif|tiff)$/i, '')); if (rasters.has(key)) skipped.push(`${source.path} (duplicate name)`); else rasters.set(key, { file: source.file, sidecars: [] }); }
    else skipped.push(source.path);
  }
  for (const source of sidecars) {
    const target = rasters.get(keyOf(source.path, source.file.name.replace(SIDECAR_SUFFIX, '')));
    if (target) target.sidecars.push(source.file); else skipped.push(`${source.path} (no matching GeoTIFF)`);
  }
  return { rasters: [...rasters.values()], zips, skipped };
}
/** Files of a dropped folder (recursively) with their relative paths. */
async function droppedSources(items: DataTransferItemList | undefined, fallback: FileList | undefined): Promise<LocalSource[]> {
  const entries = [...(items ?? [])].map(item => item.webkitGetAsEntry?.()).filter((entry): entry is FileSystemEntry => !!entry);
  if (!entries.length) return [...(fallback ?? [])].map(file => ({ file, path: file.name }));
  const out: LocalSource[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) { const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)); out.push({ file, path: `${prefix}${file.name}` }); return; }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) { const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject)); if (!batch.length) break; for (const child of batch) await walk(child, `${prefix}${entry.name}/`); }
  };
  for (const entry of entries) await walk(entry, '');
  return out;
}
const needsCrs = (row: Row) => row.state === 'HELD' && (row.code === 'MISSING_CRS' || row.code === 'MISSING_EXTENT');
const crsLabel = (row: Row) => row.inspection ? `${row.inspection.crs.id ?? row.inspection.crs.horizontal}${row.inspection.crs.vertical ? ` + ${row.inspection.crs.vertical.name}` : ''}` : row.diagnosis?.crs ? `${row.diagnosis.crs.id ?? row.diagnosis.crs.name}` : 'no CRS';

export function initElevationGroups(ctx: ElevationGroupContext) {
  const panel = document.getElementById('elevation-groups-panel');
  const host = document.getElementById('eg-create');
  if (!panel || !host) return;
  const form = document.getElementById('job-form') as HTMLFormElement | null;
  const toggle = document.getElementById('eg-toggle') as HTMLInputElement | null;
  const toggleRow = document.getElementById('eg-toggle-row');
  const list = panel.querySelector<HTMLElement>('#eg-list')!;
  const composer = host.querySelector<HTMLElement>('#eg-composer')!;
  const start = host.querySelector<HTMLElement>('#eg-start')!;
  const nameInput = host.querySelector<HTMLInputElement>('#eg-name')!;
  const picker = host.querySelector<HTMLInputElement>('#eg-files')!;
  const drop = host.querySelector<HTMLElement>('#eg-drop')!;
  let draft: Draft | undefined;
  let groups: Group[] = [];
  const openSubset = new Set<string>();
  let openArea: { id: string; panel: ReturnType<typeof createElevationAreaPanel> } | undefined;
  const openTiles = new Set<string>();
  // Terrain tile settings survive the list re-render that runs on every poll.
  const tilesValues = new Map<string, { format: string; min: string; max: string; noData: string; pmtiles: boolean }>();
  const prepForms = new Map<string, Record<string, string>>();
  const details = new Map<string, Group>();

  let lastSignature = '';

  // ---- Create tiles → Upload file → Elevation group switch ----------------------
  // The switch hides the single-file fields with a class on the form, so the
  // host's own upload state is untouched when it is switched off again.
  const uploadTab = document.getElementById('source-upload-tab') as HTMLButtonElement | null;
  const remoteTab = document.getElementById('source-s3-tab') as HTMLButtonElement | null;
  function setGroupMode(active: boolean) {
    const visibilityChanged = host!.hidden === active;
    form?.classList.toggle('eg-mode', active);
    host!.hidden = !active;
    if (toggle) toggle.checked = active;
    if (draft && visibilityChanged) renderList();
  }
  function openCreate(focus = true) {
    if (remoteTab?.classList.contains('active')) uploadTab?.click();
    setGroupMode(true);
    (toggleRow ?? host!).scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (focus && !draft) nameInput.focus();
  }
  toggle?.addEventListener('change', () => { if (toggle.checked) openCreate(); else setGroupMode(false); });
  // Elevation groups are local uploads: the switch belongs to the Upload file tab only.
  uploadTab?.addEventListener('click', () => { if (toggleRow) toggleRow.hidden = false; });
  remoteTab?.addEventListener('click', () => { setGroupMode(false); if (toggleRow) toggleRow.hidden = true; });
  // Read-only instances are known only after the first status request; uploads check it when files are chosen.
  // One open More menu at a time; clicking elsewhere closes it.
  document.addEventListener('click', event => { for (const open of document.querySelectorAll<HTMLDetailsElement>('.eg-more[open]')) if (!open.contains(event.target as Node)) open.removeAttribute('open'); });
  // Enter in the group fields must not submit the single-file job form.
  form?.addEventListener('submit', event => { if (form.classList.contains('eg-mode')) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);

  // ---- Map overlay: footprints per kind and the selected BBOX ----------------
  const footprintSource = 'tileo-eg-footprints', bboxSource = 'tileo-eg-bbox';
  async function withMap(action: (map: MapLike) => void) {
    const map = ctx.getMap();
    if (!map) { ctx.notice('Open the map first to see coverage.'); return; }
    if (!map.isStyleLoaded()) await new Promise<void>(resolve => map.once('idle', () => resolve()));
    action(map);
  }
  const rectangle = (b: number[], properties: Record<string, unknown>) => ({ type: 'Feature' as const, properties, geometry: { type: 'Polygon' as const, coordinates: [[[b[0]!, b[1]!], [b[2]!, b[1]!], [b[2]!, b[3]!], [b[0]!, b[3]!], [b[0]!, b[1]!]]] } });
  function ensureLayers(map: MapLike) {
    if (!map.getSource(footprintSource)) {
      map.addSource(footprintSource, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: `${footprintSource}-fill`, type: 'fill', source: footprintSource, paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.12 } });
      map.addLayer({ id: `${footprintSource}-line`, type: 'line', source: footprintSource, paint: { 'line-color': ['get', 'color'], 'line-width': 1.5, 'line-dasharray': [3, 1.5] } });
    }
    if (!map.getSource(bboxSource)) {
      map.addSource(bboxSource, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: `${bboxSource}-line`, type: 'line', source: bboxSource, paint: { 'line-color': '#7c3aed', 'line-width': 2.5 } });
    }
  }
  function showFootprints(footprints: { bounds: number[]; kind: Kind; label: string }[], fit = true) {
    void withMap(map => {
      ensureLayers(map);
      (map.getSource(footprintSource) as import('maplibre-gl').GeoJSONSource).setData({ type: 'FeatureCollection', features: footprints.map(f => rectangle(f.bounds, { kind: f.kind, color: KIND_COLOR[f.kind], label: f.label })) });
      if (fit && footprints.length) {
        const all = footprints.map(f => f.bounds);
        map.fitBounds([[Math.min(...all.map(b => b[0]!)), Math.min(...all.map(b => b[1]!))], [Math.max(...all.map(b => b[2]!)), Math.max(...all.map(b => b[3]!))]], { padding: 50, maxZoom: 17, duration: 600 });
      }
    });
  }
  function showBbox(bbox: number[] | null) {
    void withMap(map => { ensureLayers(map); (map.getSource(bboxSource) as import('maplibre-gl').GeoJSONSource).setData({ type: 'FeatureCollection', features: bbox ? [rectangle(bbox, {})] : [] }); });
  }

  // ---- Draft composer ------------------------------------------------------
  const declarationsFor = (): Draft['declarations'] => ({ dem: { unit: '', heightReference: '', verticalDatum: '' }, dsm: { unit: '', heightReference: '', verticalDatum: '' }, dtm: { unit: '', heightReference: '', verticalDatum: '' } });
  function manifest(d: Draft) {
    const layers: Record<string, unknown> = {};
    for (const kind of KINDS) {
      const rows = d.rows.filter(row => row.kind === kind);
      if (!rows.length) continue;
      const decl = d.declarations[kind];
      layers[kind] = { fileIds: rows.map(row => row.fileId), ...(decl.unit ? { unit: decl.unit } : {}), ...(decl.heightReference ? { heightReference: decl.heightReference } : {}), ...(decl.verticalDatum.trim() ? { verticalDatum: decl.verticalDatum.trim() } : {}) };
    }
    return { layers };
  }
  function schedulePlan() {
    if (!draft) return;
    clearTimeout(draft.planTimer);
    draft.planTimer = setTimeout(() => void checkPlan(), 350);
  }
  async function checkPlan() {
    const d = draft;
    if (!d || !d.rows.length) return;
    if (d.rows.some(row => row.state === 'UPLOADING' || row.state === 'PREPARING')) return;
    try {
      const response = await ctx.api(`/api/elevation-groups/${d.groupId}/plan`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(manifest(d)) });
      if (draft !== d) return;
      d.plan = await response.json() as Plan;
    } catch (error) { ctx.notice(error instanceof Error ? error.message : String(error)); }
    renderComposer();
  }
  function applySlot(row: Row, slot: GroupFile) {
    Object.assign(row, { state: slot.state, code: slot.code, error: slot.error, inspection: slot.inspection, diagnosis: slot.diagnosis ?? null, prepared: slot.prepared ?? [], hasOriginal: !!slot.hasOriginal, size: slot.size });
  }
  function upload(row: Row): Promise<void> {
    const d = draft!;
    if (!row.file) return Promise.resolve();
    row.state = 'UPLOADING'; row.progress = 0; row.error = null; row.code = null; renderComposer();
    return (async () => {
      // Sidecars (.tfw, .prj, .aux.xml, …) go first; the server embeds them when the raster arrives.
      for (const sidecar of row.sidecars ?? []) {
        const response = await fetch(`/api/elevation-groups/${d.groupId}/files/${row.fileId}/sidecars/${encodeURIComponent(sidecar.name)}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: sidecar });
        if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.error?.message ?? `Sidecar ${sidecar.name} failed (${response.status}).`); }
      }
    })().then(() => new Promise<void>(resolve => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/elevation-groups/${d.groupId}/files/${row.fileId}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = event => { if (event.lengthComputable) { row.progress = event.loaded / event.total; updateRowProgress(row); } };
      xhr.onerror = () => { row.state = 'PENDING'; row.code = 'UPLOAD_INTERRUPTED'; row.error = 'The connection dropped. Retry this file.'; renderComposer(); resolve(); };
      xhr.onload = () => {
        let body: any = {};
        try { body = JSON.parse(xhr.responseText || '{}'); } catch { /* non-JSON error page */ }
        if (xhr.status === 429) { row.state = 'PENDING'; setTimeout(() => void upload(row).then(resolve), 1500); return; }
        if (xhr.status === 200) applySlot(row, body.file);
        else { row.state = xhr.status === 422 ? 'REJECTED' : 'PENDING'; row.code = body.error?.code ?? `HTTP_${xhr.status}`; row.error = body.error?.message ?? `Upload failed (${xhr.status}).`; }
        renderComposer(); resolve();
      };
      xhr.send(row.file);
    }), error => { row.state = 'PENDING'; row.code = 'SIDECAR_FAILED'; row.error = error instanceof Error ? error.message : String(error); renderComposer(); });
  }
  async function uploadAll(rows: Row[]) {
    const queue = rows.filter(row => row.file && row.state !== 'READY');
    // The server accepts two concurrent transfers; keep both lanes busy.
    await Promise.all([0, 1].map(async () => { for (let row = queue.shift(); row; row = queue.shift()) await upload(row); }));
    schedulePlan(); void refreshList();
  }
  /** Creates an empty draft (filled by uploads, a ZIP or an S3 prefix). */
  async function ensureDraft(name: string) {
    if (draft) return draft;
    const group = await (await ctx.api('/api/elevation-groups', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.slice(0, 100), files: [] }) })).json() as Group;

    draft = { groupId: group.groupId, name: group.name, revision: 1, revisionOf: null, declarations: declarationsFor(), prepOpen: new Set(), rows: [] };
    nameInput.value = '';
    renderComposer(); void refreshList();
    return draft;
  }
  /** Files, folders and ZIPs from the picker or a drop: GeoTIFFs with their sidecars become slots; each ZIP is imported on the server. */
  async function ingestLocal(sources: LocalSource[], name: string) {
    const { rasters, zips, skipped } = bundleLocal(sources);
    if (!rasters.length && !zips.length) { ctx.notice(`No GeoTIFF (.tif/.tiff) or ZIP found${skipped.length ? `; skipped ${skipped.slice(0, 4).join(', ')}${skipped.length > 4 ? ', …' : ''}` : ''}.`); return; }
    if (skipped.length) ctx.notice(`Skipped ${skipped.length} file${skipped.length > 1 ? 's' : ''}: ${skipped.slice(0, 4).join(', ')}${skipped.length > 4 ? ', …' : ''}.`);
    const d = await ensureDraft(name);
    for (const zip of zips) await uploadArchive(d, zip);
    if (rasters.length) await addFiles(d, rasters.map(r => r.file), rasters.map(r => r.sidecars));
  }
  function uploadArchive(d: Draft, zip: File): Promise<void> {
    d.transfer = { label: `Uploading ${zip.name}`, progress: 0 }; renderComposer();
    return new Promise(resolve => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/elevation-groups/${d.groupId}/archive?filename=${encodeURIComponent(zip.name)}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = event => { if (event.lengthComputable && d.transfer) { d.transfer.progress = event.loaded / event.total; const bar = composer.querySelector<HTMLProgressElement>('[data-transfer]'); if (bar) bar.value = Math.round(d.transfer.progress * 100); } };
      xhr.onerror = () => { d.transfer = null; ctx.notice(`${zip.name}: the connection dropped. Try again.`); renderComposer(); resolve(); };
      xhr.onload = () => {
        let body: any = {};
        try { body = JSON.parse(xhr.responseText || '{}'); } catch { /* non-JSON error page */ }
        d.transfer = null;
        if (xhr.status === 202) {
          ctx.notice(`${zip.name}: importing ${body.import.rasters} GeoTIFF${body.import.rasters > 1 ? 's' : ''}${body.import.sidecars ? ` with ${body.import.sidecars} sidecar${body.import.sidecars > 1 ? 's' : ''}` : ''}${body.import.skipped.length ? `; skipped ${body.import.skipped.length}` : ''}.`);
          mergeGroup(d, body as Group);
        } else ctx.notice(`${zip.name}: ${body.error?.message ?? `upload failed (${xhr.status})`}`);
        renderComposer(); resolve();
      };
      xhr.send(zip);
    });
  }
  /** Brings server-side slot states (imports, held files) into the draft and keeps polling while an import runs. */
  function mergeGroup(d: Draft, group: Group) {
    const byId = new Map(d.rows.map(row => [row.fileId, row]));
    for (const slot of group.files ?? []) {
      const row = byId.get(slot.fileId);
      if (!row) d.rows.push(rowFrom(slot, guessKind(slot.filename)));
      else if (!row.file || row.state !== 'UPLOADING') applySlot(row, slot);
    }
    d.importing = group.importing ?? null;
    const wasBuilding = d.preview?.state === 'building';
    d.preview = group.preview ?? null;
    clearTimeout(d.pollTimer);
    if (d.importing || d.preview?.state === 'building') d.pollTimer = setTimeout(() => void pollDraft(d), 1000);
    else if (!wasBuilding) schedulePlan();
    if (wasBuilding && d.preview?.state === 'ready') { const first = KINDS.find(kind => d.preview!.kinds[kind]); if (first) void showDraftPreview(d, first); }
    if (wasBuilding && d.preview?.state === 'failed') ctx.notice(`Preview: ${d.preview.error}`);
  }
  async function pollDraft(d: Draft) {
    if (draft !== d) return;
    try { mergeGroup(d, await (await ctx.api(`/api/elevation-groups/${d.groupId}`)).json() as Group); }
    catch { d.pollTimer = setTimeout(() => void pollDraft(d), 3000); }
    renderComposer();
    if (!d.importing) void refreshList();
  }
  async function buildPreview(d: Draft) {
    try {
      const group = await (await ctx.api(`/api/elevation-groups/${d.groupId}/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...manifest(d), resampling: d.previewResampling ?? 'average' }) })).json() as Group;
      mergeGroup(d, group); renderComposer();
    } catch (error) { ctx.notice(error instanceof Error ? error.message : String(error)); }
  }
  async function showDraftPreview(d: Draft, kind: Kind) {
    const entry = d.preview?.kinds[kind];
    if (!entry || !ctx.previewTiles) return;
    const job: TerrainPreviewJob = {
      id: `eg-draft-${d.groupId}-${kind}-${entry.version}`, filename: `${d.name} · ${KIND_LABEL[kind]} draft preview`, status: 'COMPLETED',
      options: { pipeline: 'elevation', elevationOutput: 'terrain-rgb', elevationKind: kind, elevationUnit: 'm', heightReference: entry.heightReference ?? 'unknown', minZoom: entry.minzoom, maxZoom: entry.maxzoom, terrainNoDataHeight: 0 },
      metadata: { kind: 'elevation', bounds: entry.bounds, sourceStatistics: {} },
    };
    try { await ctx.previewTiles(job, entry.tiles); ctx.notice(`${KIND_LABEL[kind]} draft preview from a VRT of ${entry.blocks} block COG${entry.blocks === 1 ? '' : 's'} (unverified; publishing builds the verified mosaic). Missing pixels show at 0 m.`); }
    catch (error) { ctx.notice(String(error)); }
  }
  /** Opens a draft; a revision restores kinds, priority and declarations from its seed manifest. */
  async function resumeDraft(groupId: string) {
    const group = await (await ctx.api(`/api/elevation-groups/${groupId}`)).json() as Group;
    const seed = group.seed?.layers ?? {};
    const declarations = declarationsFor();
    const order = new Map<string, number>(), kindOf = new Map<string, Kind>();
    for (const kind of KINDS) {
      const layer = seed[kind]; if (!layer) continue;
      layer.fileIds.forEach((fileId, i) => { kindOf.set(fileId, kind); order.set(fileId, i); });
      declarations[kind] = { unit: layer.unit ?? '', heightReference: layer.heightReference ?? '', verticalDatum: layer.verticalDatum ?? '' };
    }
    const rows = group.files!.map(slot => rowFrom(slot, kindOf.get(slot.fileId) ?? guessKind(slot.filename)));
    rows.sort((a, b) => (order.get(a.fileId) ?? 1e9) - (order.get(b.fileId) ?? 1e9));
    draft = { groupId, name: group.name, revision: group.revision ?? 1, revisionOf: group.revisionOf?.name ?? null, declarations, prepOpen: new Set(), rows };
    openCreate(false); mergeGroup(draft, group); renderComposer(); renderList();
  }
  function updateRowProgress(row: Row) {
    const bar = composer.querySelector<HTMLProgressElement>(`[data-progress="${row.fileId}"]`);
    if (bar) bar.value = Math.round(row.progress * 100);
  }
  function pickFileFor(row: Row) {
    const input = el('input'); input.type = 'file'; input.accept = '.tif,.tiff';
    input.onchange = () => { const file = input.files?.[0]; if (file) { row.file = file; void upload(row).then(schedulePlan); } };
    input.click();
  }
  async function addFiles(d: Draft, files: File[], sidecars: File[][] = []) {
    if (!files.length) return;
    try {
      const group = await (await ctx.api(`/api/elevation-groups/${d.groupId}/files`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: files.map(file => file.name) }) })).json() as Group;
      const known = new Set(d.rows.map(row => row.fileId));
      const added = group.files!.filter(slot => !known.has(slot.fileId)).map((slot, i) => ({ ...rowFrom(slot, guessKind(slot.filename), files[i]), sidecars: sidecars[i] ?? [] }));
      d.rows.push(...added); renderComposer(); await uploadAll(added);
    } catch (error) { ctx.notice(error instanceof Error ? error.message : String(error)); }
  }

  // ---- S3 / MinIO prefix import ------------------------------------------------------
  interface StorageChoice { value: string; label: string; body: Record<string, unknown>; buckets: string[] }
  async function storageChoices(): Promise<StorageChoice[]> {
    const choices: StorageChoice[] = [];
    try {
      const connections = await (await ctx.api('/api/storage/connections')).json() as { id: string; name: string; provider: string; buckets: string[]; needsCredentials: boolean }[];
      for (const c of connections) if (!c.needsCredentials) choices.push({ value: `c:${c.id}`, label: `${c.name} (${c.provider})`, body: { connectionId: c.id }, buckets: c.buckets });
    } catch { /* no admin connections */ }
    try {
      const { credentials } = await (await ctx.api('/api/storage/credentials')).json() as { credentials: { id: string; connectionId: string; endpoint: string; bucket: string; expiresAt: number }[] };
      for (const c of credentials) if (c.expiresAt > Date.now()) choices.push({ value: `k:${c.id}`, label: `${c.connectionId === 'iam' ? 'IAM role' : 'Bucket keys'} · ${c.bucket}${c.endpoint ? ` @ ${c.endpoint.replace(/^https?:\/\//, '')}` : ''}`, body: { credentialId: c.id }, buckets: c.bucket ? [c.bucket] : [] });
    } catch { /* no session credentials */ }
    return choices;
  }
  /** Lists a prefix first (dry run), then imports every GeoTIFF with its sidecars into the draft. */
  function s3Panel() {
    const box = el('div', 'eg-subset eg-s3');
    box.append(el('strong', 'eg-tiles-title', 'Import from S3 / MinIO'), el('p', 'hint', 'Uses a storage connection or the bucket keys / IAM role registered under Remote URL. Every .tif/.tiff under the prefix becomes a group file; .tfw, .prj, .aux.xml and .msk with the same name are applied automatically.'));
    const source = el('select'); source.setAttribute('aria-label', 'Storage source');
    const bucket = el('select'); bucket.setAttribute('aria-label', 'Bucket');
    const prefix = el('input'); prefix.placeholder = 'demnas/jawa/'; prefix.spellcheck = false; prefix.setAttribute('aria-label', 'Prefix');
    const summary = el('div', 'hint eg-s3-summary');
    let choices: StorageChoice[] = [], listed: { body: Record<string, unknown>; rasters: number } | null = null;
    const fillBuckets = () => { const choice = choices.find(c => c.value === source.value); bucket.replaceChildren(...(choice?.buckets ?? []).map(name => { const o = el('option', '', name); o.value = name; return o; })); listed = null; importButton.disabled = true; };
    const listButton = button('List objects', 'magnifying-glass');
    const importButton = button('Import', 'cloud-arrow-up', 'eg-btn eg-publish'); importButton.disabled = true;
    void storageChoices().then(found => {
      choices = found;
      if (!found.length) { summary.textContent = 'No storage connection or registered bucket keys. Register bucket keys or an IAM role under Create tiles → Remote URL first.'; listButton.disabled = true; return; }
      source.replaceChildren(...found.map(c => { const o = el('option', '', c.label); o.value = c.value; return o; }));
      fillBuckets();
    });
    source.onchange = fillBuckets;
    prefix.oninput = () => { listed = null; importButton.disabled = true; };
    const request = () => ({ ...(choices.find(c => c.value === source.value)?.body ?? {}), bucket: bucket.value, prefix: prefix.value.trim() });
    const target = async () => draft ?? ensureDraft(nameInput.value.trim() || prefix.value.trim().replace(/\/+$/, '').split('/').pop() || bucket.value || 'Elevation group');
    listButton.onclick = async () => {
      listButton.disabled = true; summary.textContent = 'Listing…';
      try {
        const d = await target();
        const result = await (await ctx.api(`/api/elevation-groups/${d.groupId}/import/s3`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...request(), dryRun: true }) })).json() as { rasters: number; sidecars: number; totalBytes: number; skipped: string[]; files: { key: string; size: number; sidecars: string[] }[] };
        summary.replaceChildren(el('p', 'hint', `${result.rasters} GeoTIFF${result.rasters === 1 ? '' : 's'}${result.sidecars ? ` + ${result.sidecars} sidecar${result.sidecars === 1 ? '' : 's'}` : ''} · ${fmtBytes(result.totalBytes)}${result.skipped.length ? ` · ${result.skipped.length} other object${result.skipped.length === 1 ? '' : 's'} skipped` : ''}`));
        const listing = el('ul', 'eg-s3-list');
        for (const file of result.files.slice(0, 12)) listing.append(el('li', '', `${file.key} · ${fmtBytes(file.size)}${file.sidecars.length ? ` · ${file.sidecars.join(', ')}` : ''}`));
        if (result.files.length > 12) listing.append(el('li', 'hint', `… and ${result.rasters - 12} more`));
        summary.append(listing);
        listed = { body: request(), rasters: result.rasters };
        importButton.disabled = !result.rasters;
        importButton.replaceChildren(icon('cloud-arrow-up'), document.createTextNode(` Import ${result.rasters} GeoTIFF${result.rasters === 1 ? '' : 's'}`));
      } catch (error) { summary.textContent = error instanceof Error ? error.message : String(error); }
      finally { listButton.disabled = false; }
    };
    importButton.onclick = async () => {
      if (!listed) return;
      importButton.disabled = true;
      try {
        const d = await target();
        const group = await (await ctx.api(`/api/elevation-groups/${d.groupId}/import/s3`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(listed.body) })).json() as Group;
        ctx.notice(`Importing ${listed.rasters} GeoTIFF${listed.rasters === 1 ? '' : 's'} from s3://${listed.body.bucket}/${listed.body.prefix}.`);
        mergeGroup(d, group); listed = null; d.s3Open = false;
        const s3Host = host!.querySelector<HTMLElement>('#eg-s3'); if (s3Host) { s3Host.hidden = true; s3Host.replaceChildren(); }
        renderComposer();
      } catch (error) { ctx.notice(error instanceof Error ? error.message : String(error)); importButton.disabled = false; }
    };
    const labelled = (text: string, control: HTMLElement) => { const l = el('label', '', text); l.append(control); return l; };
    const grid = el('div', 'eg-s3-grid'); grid.append(labelled('Source', source), labelled('Bucket', bucket));
    const tools = el('div', 'eg-actions'); tools.append(listButton, importButton);
    box.append(grid, labelled('Prefix (folder)', prefix), tools, summary);
    return box;
  }

  // ---- Data preparation ---------------------------------------------------------
  /** Runs one preparation step; waits and retries while the server is busy with another file. */
  async function prepare(d: Draft, row: Row, body: Record<string, unknown>, reset = false): Promise<PrepRecord | null> {
    row.state = 'PREPARING'; row.error = null; renderComposer();
    try {
      for (let attempt = 0; ; attempt++) {
        const response = await fetch(`/api/elevation-groups/${d.groupId}/files/${row.fileId}/${reset ? 'reset' : 'prepare'}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(reset ? {} : body) });
        if (response.status === 401) { await ctx.api(`/api/elevation-groups/${d.groupId}`); throw new Error('Sign in again.'); }
        const result = await response.json().catch(() => ({}));
        if (response.status === 429 && attempt < 600) { await new Promise(resolve => setTimeout(resolve, 1000)); continue; }
        if (!response.ok) throw new Error(result.error?.message ?? `Preparation failed (${response.status}).`);
        applySlot(row, result.file);
        return result.record ?? null;
      }
    } catch (error) {
      // The server keeps the previous file; reload its state.
      try { const group = await (await ctx.api(`/api/elevation-groups/${d.groupId}`)).json() as Group; const slot = group.files?.find(file => file.fileId === row.fileId); if (slot) applySlot(row, slot); } catch { /* keep local state */ }
      row.error = error instanceof Error ? error.message : String(error);
      return null;
    } finally { if (draft === d) { renderComposer(); schedulePlan(); } }
  }
  async function prepareMany(d: Draft, rows: Row[], body: Record<string, unknown>, label: string) {
    let done = 0, failed = 0, unchanged = 0;
    for (const row of rows) {
      const record = await prepare(d, row, body);
      if (record) { done++; if (record.pixelsUnchanged) unchanged++; } else failed++;
      ctx.notice(`${label}: ${done + failed}/${rows.length} files${failed ? `, ${failed} failed` : ''}.`);
    }
    ctx.notice(`${label}: ${done} prepared${unchanged ? ` (${unchanged} with pixel values verified unchanged)` : ''}${failed ? `, ${failed} failed — see the files marked in red` : ''}.`);
  }

  /** Panel A (CRS) + Panel B (resampling) + NoData/band for one file or a set of files. */
  function prepPanel(d: Draft, targets: Row[], scopeLabel: string, onClose: () => void) {
    const box = el('div', 'eg-prep');
    const first = targets[0]!;
    const coordinates = first.diagnosis?.coordinates ?? (first.inspection ? (first.inspection.pixelSize[0]! < 0.1 ? 'degrees' : 'meters') : 'unknown');
    const hasVertical = targets.some(row => row.inspection?.crs.vertical || row.diagnosis?.crs?.vertical);
    const missing = targets.every(needsCrs);
    const head = el('div', 'eg-prep-head');
    head.append(el('strong', '', `Prepare ${scopeLabel}`));
    const close = button('', 'xmark', 'secondary eg-btn eg-icon-only'); close.title = 'Close'; close.onclick = onClose; head.append(close);
    box.append(head);
    if (targets.length === 1 && first.diagnosis) {
      const g = first.diagnosis;
      box.append(el('p', 'hint', `${g.driver ?? '?'} · ${g.width}×${g.height} · ${g.bands} band${g.bands === 1 ? '' : 's'} ${g.dataType ?? ''} · origin ${g.origin ? g.origin.map(v => fmtNumber(v)).join(', ') : '–'} · pixel ${g.pixelSize ? fmtNumber(g.pixelSize[0]!) : '–'} · coordinates look like ${g.coordinates} · CRS ${g.crs ? g.crs.name : 'missing'}${g.noData !== null ? ` · NoData ${g.noData}` : ''}`));
      if (g.suspectCrs) box.append(el('p', 'hint eg-warning', g.suspectCrs));
    }
    // Panel A: what to do with the CRS.
    const modes: [string, string][] = [['assign', missing ? 'Assign the CRS (labels only, pixels unchanged)' : 'Replace the CRS label (pixels unchanged)']];
    if (hasVertical && !missing) modes.push(['strip', 'Strip the vertical CRS only (lossless)']);
    if (!missing) modes.push(['reproject', 'Reproject to another CRS (resamples)']);
    const refs = d.rows.filter(row => row.state === 'READY' && row.inspection && !targets.includes(row) && row.kind === first.kind);
    if (refs.length) modes.push(['grid', 'Resample onto the grid of another file (resamples)']);
    modes.push(['none', 'Keep the CRS']);
    const mode = selectOf(modes, missing ? 'assign' : 'none');
    mode.setAttribute('aria-label', 'CRS action');
    const options = el('div', 'eg-prep-options');
    const presets = CRS_PRESETS.filter(p => coordinates === 'unknown' || p.coordinates === coordinates).concat(CRS_PRESETS.filter(p => coordinates !== 'unknown' && p.coordinates !== coordinates));
    const crsSelect = selectOf([...presets.map(p => [p.code, `${p.label} — ${p.code}`] as [string, string]), ['custom', 'Other EPSG code…']], presets[0]!.code);
    crsSelect.setAttribute('aria-label', 'CRS to assign');
    const custom = el('input'); custom.placeholder = 'EPSG:xxxx or EPSG:xxxx+yyyy'; custom.spellcheck = false; custom.setAttribute('aria-label', 'Custom EPSG code'); custom.hidden = true;
    crsSelect.onchange = () => { custom.hidden = crsSelect.value !== 'custom'; };
    const target = selectOf([['EPSG:3857', 'Web Mercator — EPSG:3857'], ['EPSG:9470', 'SRGI2013 — EPSG:9470'], ['EPSG:4326', 'WGS 84 — EPSG:4326'], ['EPSG:9488', 'SRGI2013 / UTM 48S — EPSG:9488'], ['EPSG:9489', 'SRGI2013 / UTM 49S — EPSG:9489'], ['EPSG:9490', 'SRGI2013 / UTM 50S — EPSG:9490'], ['custom', 'Other EPSG code…']], 'EPSG:3857');
    target.setAttribute('aria-label', 'Target CRS');
    const targetCustom = el('input'); targetCustom.placeholder = 'EPSG:xxxx (horizontal)'; targetCustom.hidden = true; targetCustom.setAttribute('aria-label', 'Custom target EPSG code');
    target.onchange = () => { targetCustom.hidden = target.value !== 'custom'; };
    const reference = selectOf(refs.map(row => [row.fileId, `${row.filename} — ${crsLabel(row)} @ ${fmtNumber(row.inspection!.pixelSize[0]!)}`] as [string, string]));
    reference.setAttribute('aria-label', 'Reference grid');
    // Panel B: resampling, only for steps that move pixels.
    const resampling = selectOf(RESAMPLING.map(r => [r.value, r.label] as [string, string]), 'bilinear');
    resampling.setAttribute('aria-label', 'Resampling');
    const resamplingHint = el('p', 'hint');
    const describeResampling = () => { const r = RESAMPLING.find(item => item.value === resampling.value)!; resamplingHint.textContent = r.hint; resamplingHint.classList.toggle('eg-warning', r.value === 'near' || r.value === 'mode'); };
    resampling.onchange = describeResampling; describeResampling();
    const consequence = el('p', 'hint eg-prep-note');
    const noData = el('input'); noData.placeholder = 'Keep'; noData.setAttribute('aria-label', 'NoData value'); noData.spellcheck = false;
    const bands = Math.max(...targets.map(row => row.diagnosis?.bands ?? 1));
    const band = selectOf(Array.from({ length: bands }, (_, i) => [String(i + 1), `Band ${i + 1}`] as [string, string]), '1');
    band.setAttribute('aria-label', 'Band to keep');
    const renderOptions = () => {
      options.replaceChildren();
      const m = mode.value;
      if (m === 'assign') { options.append(field('CRS', crsSelect), custom); consequence.textContent = 'Only the CRS label changes. The server verifies that the pixel checksum is identical before replacing the file. Use this when the coordinates are right but the CRS is missing or wrong.'; }
      if (m === 'strip') consequence.textContent = 'Keeps the horizontal CRS and removes the vertical part (for example EGM2008). Heights are unchanged; declare the height reference and datum for the kind instead.';
      if (m === 'reproject') { options.append(field('Target CRS', target), targetCustom, field('Resampling', resampling), resamplingHint); consequence.textContent = 'Pixels are warped to the new CRS; heights are interpolated and the vertical CRS is dropped. All files of one kind must end up in the same CRS and grid.'; }
      if (m === 'grid') { options.append(field('Reference grid', reference), field('Resampling', resampling), resamplingHint); consequence.textContent = 'Pixels are warped onto the CRS, pixel size and alignment of the reference file so the mosaic has no seams. Vertical datums must already match.'; }
      if (m === 'none') consequence.textContent = '';
      options.append(field('NoData (optional: number, nan or none)', noData));
      if (bands > 1) options.append(field('Band to keep', band));
    };
    // Plan checks and polling re-render the composer; keep what the user picked in this panel.
    const formKey = targets.map(row => row.fileId).join(',');
    const saved = prepForms.get(formKey) ?? {};
    const controls: Record<string, HTMLInputElement | HTMLSelectElement> = { mode, crs: crsSelect, custom, target, targetCustom, reference, resampling, noData, band };
    for (const [name, control] of Object.entries(controls)) {
      if (saved[name] !== undefined && (!(control instanceof HTMLSelectElement) || [...control.options].some(option => option.value === saved[name]))) control.value = saved[name]!;
      const remember = () => { prepForms.set(formKey, { ...(prepForms.get(formKey) ?? {}), [name]: control.value }); };
      control.addEventListener('change', remember); control.addEventListener('input', remember);
    }
    custom.hidden = crsSelect.value !== 'custom'; targetCustom.hidden = target.value !== 'custom'; describeResampling();
    mode.onchange = renderOptions; renderOptions();
    const apply = button(targets.length > 1 ? `Apply to ${targets.length} files` : 'Apply', 'wrench', 'eg-btn eg-publish');
    apply.onclick = async () => {
      const body: Record<string, unknown> = {};
      const m = mode.value;
      if (m === 'assign') { const code = crsSelect.value === 'custom' ? custom.value.trim() : crsSelect.value; if (!/^EPSG:\d{4,6}(\+\d{4,6})?$/i.test(code)) { ctx.notice('Enter an EPSG code such as EPSG:9470 or EPSG:9470+3855.'); return; } body.assignCrs = code; }
      if (m === 'strip') body.normalize = { mode: 'strip-vertical' };
      if (m === 'reproject') { const code = target.value === 'custom' ? targetCustom.value.trim() : target.value; if (!/^EPSG:\d{4,6}$/i.test(code)) { ctx.notice('Enter a horizontal EPSG code such as EPSG:3857.'); return; } body.normalize = { mode: 'reproject', targetCrs: code, method: resampling.value }; }
      if (m === 'grid') body.resample = { referenceFileId: reference.value, method: resampling.value };
      const nd = noData.value.trim().toLowerCase();
      if (nd) { if (nd === 'nan' || nd === 'none') body.noData = nd; else if (Number.isFinite(Number(nd))) body.noData = Number(nd); else { ctx.notice('NoData must be a number, nan or none.'); return; } }
      if (bands > 1 && band.value !== '1') body.band = Number(band.value);
      if (!Object.keys(body).length) { ctx.notice('Choose a CRS action, NoData or band first.'); return; }
      if ((m === 'reproject' || m === 'grid') && !confirm(`This resamples ${targets.length > 1 ? `${targets.length} files` : first.filename} (${resampling.value}). The original upload is kept and can be restored. Continue?`)) return;
      onClose(); prepForms.delete(formKey);
      if (targets.length === 1) {
        const record = await prepare(d, first, body);
        if (record) ctx.notice(`${first.filename}: ${record.operations.join('; ')}${record.pixelsUnchanged ? ` — pixel checksum ${record.checksum?.after} unchanged` : ''}.`);
      } else await prepareMany(d, targets, body, `Preparing ${scopeLabel}`);
    };
    const tools = el('div', 'eg-actions'); tools.append(apply);
    box.append(field('CRS action', mode), options, consequence, tools);
    return box;
  }

  function inspectionLine(info: Inspection) {
    const vertical = info.crs.vertical ? ` + ${info.crs.vertical.name}` : '';
    const mask = info.mask === 'per-dataset' ? 'mask' : info.mask === 'nodata' ? `NoData ${info.noData}` : info.mask === 'all-valid' ? 'all valid' : info.mask;
    return `${info.crs.id ?? info.crs.horizontal}${vertical} · ${info.width}×${info.height} @ ${fmtNumber(info.pixelSize[0]!)} · ${info.dataType}${info.scale !== 1 || info.offset !== 0 ? ` ×${info.scale}+${info.offset}` : ''} · ${mask}`;
  }
  /** "Data check": the console version of scripts/elevation/cek_elevasi.py for this draft. */
  function dataCheck(d: Draft) {
    const box = el('div', 'eg-check');
    const by = (state: FileState) => d.rows.filter(row => row.state === state).length;
    const ready = by('READY'), held = by('HELD'), rejected = by('REJECTED'), busy = by('UPLOADING') + by('PREPARING') + by('PENDING');
    const title = el('div', 'eg-check-title');
    title.append(el('strong', '', 'Data check'), el('span', `eg-chip ${held || rejected ? 'eg-chip-warn' : 'eg-chip-ok'}`, `${ready}/${d.rows.length} ready`));
    if (held) title.append(el('span', 'eg-chip eg-chip-warn', `${held} need preparation`));
    if (rejected) title.append(el('span', 'eg-chip eg-chip-bad', `${rejected} rejected`));
    if (busy) title.append(el('span', 'eg-chip', `${busy} in progress`));
    box.append(title);
    const crs = new Map<string, number>();
    for (const row of d.rows) if (row.inspection || row.diagnosis) { const key = crsLabel(row); crs.set(key, (crs.get(key) ?? 0) + 1); }
    if (crs.size) box.append(el('p', 'hint', `CRS: ${[...crs.entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name} (${n})`).join(' · ')}`));
    const heldRows = d.rows.filter(needsCrs);
    const actions = el('div', 'eg-actions');
    if (heldRows.length) {
      const fix = button(`Assign CRS to ${heldRows.length} file${heldRows.length > 1 ? 's' : ''} without one`, 'wrench');
      fix.onclick = () => { d.bulk = d.bulk?.kind === 'held' ? undefined : { kind: 'held', fileIds: heldRows.map(row => row.fileId) }; renderComposer(); };
      actions.append(fix);
    }
    if (actions.childElementCount) box.append(actions);
    if (d.bulk?.kind === 'held') {
      const rows = d.rows.filter(row => d.bulk!.fileIds.includes(row.fileId) && needsCrs(row));
      if (rows.length) box.append(prepPanel(d, rows, `${rows.length} file${rows.length > 1 ? 's' : ''} without a CRS`, () => { d.bulk = undefined; renderComposer(); }));
    }
    return box;
  }

  function renderComposer() {
    composer.replaceChildren();
    composer.hidden = !draft;
    start.hidden = !!draft;
    if (!draft) { showFootprints([], false); return; }
    const d = draft;
    const head = el('div', 'eg-composer-head');
    head.append(el('strong', '', d.name), el('span', 'group-badge', d.revision > 1 ? `Draft · rev ${d.revision}` : 'Draft'));
    const close = button('Close', 'xmark', 'secondary eg-btn eg-icon-only'); close.title = 'Close the composer (the draft stays on the server and is listed under Elevation groups)';
    close.onclick = () => { draft = undefined; renderComposer(); renderList(); };
    head.append(close);
    composer.append(head);
    if (d.revisionOf) composer.append(el('p', 'hint', `Revision of “${d.revisionOf}”. Its sources, kinds and priority are copied; add files, change the order or prepare files, then publish. The original stays published until you delete it.`));
    composer.append(el('p', 'hint', 'Pick a kind for each GeoTIFF. Within a kind, lower rows win where tiles overlap; NoData and masked pixels reveal the rows above.'));
    if (d.transfer) { const bar = el('progress'); bar.max = 100; bar.value = Math.round(d.transfer.progress * 100); bar.dataset.transfer = '1'; bar.setAttribute('aria-label', d.transfer.label); const box = el('div', 'eg-import'); box.append(el('p', 'hint', `${d.transfer.label}…`), bar); composer.append(box); }
    if (d.importing) { const bar = el('progress'); bar.max = d.importing.total; bar.value = d.importing.finished; bar.setAttribute('aria-label', `Importing from ${d.importing.label}`); const box = el('div', 'eg-import'); box.append(el('p', 'hint', `Importing from ${d.importing.label}: ${d.importing.finished}/${d.importing.total} files${d.importing.failed ? `, ${d.importing.failed} need attention` : ''}. You can leave this page; the import continues on the server.`), bar); composer.append(box); }
    composer.append(dataCheck(d));
    const issuesByFile = new Map<string, PlanIssue[]>();
    // Missing declarations concern the whole kind; show them once next to the fields.
    const kindLevel = (issue: PlanIssue) => !!issue.kind && (!issue.fileIds?.length || issue.code.endsWith('_REQUIRED'));
    for (const issue of d.plan?.issues ?? []) if (!kindLevel(issue)) for (const id of issue.fileIds ?? []) issuesByFile.set(id, [...(issuesByFile.get(id) ?? []), issue]);
    for (const kind of KINDS) {
      const rows = d.rows.filter(row => row.kind === kind);
      if (!rows.length) continue;
      const section = el('div', `eg-kind eg-kind-${kind}`);
      const title = el('div', 'eg-kind-title');
      const swatch = el('span', 'eg-swatch'); swatch.style.background = KIND_COLOR[kind];
      title.append(swatch, el('strong', '', KIND_LABEL[kind]), el('span', 'hint', `${rows.length} file${rows.length > 1 ? 's' : ''} · priority ↓`));
      // Grid and CRS conflicts inside a kind: offer one action for every flagged file.
      const gridIssues = (d.plan?.issues ?? []).filter(issue => issue.kind === kind && ['CRS_MISMATCH', 'RESOLUTION_MISMATCH', 'GRID_MISALIGNED'].includes(issue.code));
      if (gridIssues.length) {
        const unify = button('Unify CRS & grid…', 'wrench', 'secondary eg-btn eg-unify');
        unify.title = 'Prepare the files flagged below so the whole kind shares one CRS and grid';
        unify.onclick = () => { d.bulk = d.bulk?.kind === kind ? undefined : { kind, fileIds: [...new Set(gridIssues.flatMap(issue => issue.fileIds ?? []))] }; renderComposer(); };
        title.append(unify);
      }
      section.append(title);
      if (d.bulk?.kind === kind) {
        const targets = rows.filter(row => d.bulk!.fileIds.includes(row.fileId) && row.state === 'READY');
        if (targets.length) section.append(prepPanel(d, targets, `${targets.length} ${KIND_LABEL[kind]} file${targets.length > 1 ? 's' : ''}`, () => { d.bulk = undefined; renderComposer(); }));
      }
      rows.forEach((row, index) => {
        const item = el('div', `eg-file eg-${row.state.toLowerCase()}`);
        const top = el('div', 'eg-file-top');
        const name = el('span', 'eg-file-name', row.filename); name.title = row.filename;
        const kindSelect = el('select', 'eg-kind-select'); kindSelect.setAttribute('aria-label', `Elevation kind for ${row.filename}`);
        for (const k of KINDS) { const option = el('option', '', KIND_LABEL[k]); option.value = k; option.selected = k === row.kind; kindSelect.append(option); }
        kindSelect.onchange = () => { row.kind = kindSelect.value as Kind; renderComposer(); schedulePlan(); };
        const up = button('', 'chevron-up', 'secondary eg-btn eg-icon-only'); up.title = 'Lower priority'; up.disabled = index === 0;
        const down = button('', 'chevron-down', 'secondary eg-btn eg-icon-only'); down.title = 'Higher priority'; down.disabled = index === rows.length - 1;
        const move = (delta: number) => {
          const target = rows[index + delta]!, a = d.rows.indexOf(row), b = d.rows.indexOf(target);
          [d.rows[a], d.rows[b]] = [d.rows[b]!, d.rows[a]!]; renderComposer(); schedulePlan();
        };
        up.onclick = () => move(-1); down.onclick = () => move(1);
        const prep = button('', 'wrench', 'secondary eg-btn eg-icon-only'); prep.title = 'Prepare this file (CRS, NoData, band, resample)';
        prep.disabled = !['READY', 'HELD'].includes(row.state);
        prep.onclick = () => { if (d.prepOpen.has(row.fileId)) d.prepOpen.delete(row.fileId); else d.prepOpen.add(row.fileId); renderComposer(); };
        const remove = button('', 'trash-can', 'secondary eg-btn eg-icon-only'); remove.title = 'Remove from group'; remove.disabled = row.state === 'UPLOADING' || row.state === 'PREPARING';
        remove.onclick = async () => {
          try { await ctx.api(`/api/elevation-groups/${d.groupId}/files/${row.fileId}`, { method: 'DELETE' }); d.rows.splice(d.rows.indexOf(row), 1); renderComposer(); schedulePlan(); }
          catch (error) { ctx.notice(error instanceof Error ? error.message : String(error)); }
        };
        top.append(name, kindSelect, up, down, prep, remove);
        item.append(top);
        if (row.state === 'UPLOADING') { const bar = el('progress'); bar.max = 100; bar.value = Math.round(row.progress * 100); bar.dataset.progress = row.fileId; bar.setAttribute('aria-label', `Uploading ${row.filename}`); item.append(bar); }
        if (row.state === 'PREPARING') { const bar = el('progress'); bar.setAttribute('aria-label', `Preparing ${row.filename}`); item.append(bar, el('p', 'hint', 'Preparing on the server…')); }
        if (row.state === 'READY' && row.inspection) item.append(el('p', 'hint eg-inspection', `${inspectionLine(row.inspection)}${row.size ? ` · ${fmtBytes(row.size)}` : ''}`));
        if (row.origin && row.origin.kind !== 'upload') item.append(el('p', 'hint eg-origin', row.origin.kind === 's3' ? `From s3://${row.origin.bucket}/${row.origin.key}` : `From ${row.origin.archive} → ${row.origin.entry}`));
        else if (row.sidecars?.length && row.state === 'UPLOADING') item.append(el('p', 'hint eg-origin', `With ${row.sidecars.map(file => file.name).join(', ')}`));
        if (row.state === 'HELD') item.append(el('p', 'eg-held', `Needs preparation: ${row.error ?? row.code}`));
        for (const warning of row.inspection?.warnings ?? []) item.append(el('p', 'hint eg-warning', warning));
        if (row.error && row.state !== 'HELD') item.append(el('p', 'error eg-error', row.error));
        for (const issue of issuesByFile.get(row.fileId) ?? []) if (!(row.state === 'HELD' && issue.code === 'FILE_NOT_READY')) item.append(el('p', 'error eg-error', issue.message));
        if (row.prepared.length) {
          const history = el('p', 'hint eg-history');
          history.textContent = `Prepared: ${row.prepared.map(record => `${record.operations.join(', ')}${record.pixelsUnchanged ? ' (pixels unchanged)' : ''}`).join(' → ')}`;
          item.append(history);
        }
        const rowTools = el('div', 'eg-actions');
        if (row.state === 'HELD' && !d.prepOpen.has(row.fileId)) { const fix = button(needsCrs(row) ? 'Assign CRS…' : 'Fix…', 'wrench', 'eg-btn eg-publish'); fix.onclick = () => { d.prepOpen.add(row.fileId); renderComposer(); }; rowTools.append(fix); }
        if (row.hasOriginal && ['READY', 'HELD'].includes(row.state)) { const restore = button('Restore original', 'arrow-rotate-left'); restore.title = 'Undo every preparation step and use the uploaded file again'; restore.onclick = () => void prepare(d, row, {}, true); rowTools.append(restore); }
        if (row.state === 'PENDING' || row.state === 'REJECTED') {
          const retry = button(row.file ? 'Retry upload' : 'Choose file…', row.file ? 'rotate-right' : 'folder-open');
          retry.onclick = () => row.file && row.state === 'PENDING' ? void upload(row).then(schedulePlan) : pickFileFor(row);
          rowTools.append(retry);
        }
        if (rowTools.childElementCount) item.append(rowTools);
        if (d.prepOpen.has(row.fileId) && ['READY', 'HELD'].includes(row.state)) item.append(prepPanel(d, [row], row.filename, () => { d.prepOpen.delete(row.fileId); renderComposer(); }));
        section.append(item);
      });
      // Vertical declarations fill gaps in file metadata; conflicts are rejected server-side.
      const decl = d.declarations[kind];
      const fields = el('div', 'eg-decl');
      const select = (label: string, key: 'unit' | 'heightReference', options: [string, string][]) => {
        const s = selectOf(options, decl[key]);
        s.onchange = () => { decl[key] = s.value; schedulePlan(); };
        return field(label, s);
      };
      const input = el('input'); input.value = decl.verticalDatum; input.placeholder = 'From metadata'; input.setAttribute('list', 'eg-datums'); input.maxLength = 120;
      input.onchange = () => { decl.verticalDatum = input.value; schedulePlan(); };
      fields.append(select('Unit', 'unit', [['', 'From metadata'], ['m', 'Meters'], ['ft', 'International feet']]), select('Height reference', 'heightReference', [['', 'From metadata'], ['orthometric', 'Orthometric'], ['ellipsoid', 'Ellipsoidal']]), field('Vertical datum', input));
      section.append(fields);
      const layerPlan = d.plan?.layers[kind];
      if (layerPlan) section.append(el('p', 'hint eg-plan-line', `Mosaic ${layerPlan.width.toLocaleString()} × ${layerPlan.height.toLocaleString()} px · ${Math.round(layerPlan.coverageRatio * 100)}% filled by sources · ${layerPlan.overlaps.length} overlap${layerPlan.overlaps.length === 1 ? '' : 's'} · ${layerPlan.noData === null ? 'mask-only output' : `NoData ${layerPlan.noData}`} · ${layerPlan.unit}, ${layerPlan.heightReference}${layerPlan.verticalDatum ? `, ${layerPlan.verticalDatum}` : ''}`));
      for (const issue of (d.plan?.issues ?? []).filter(issue => issue.kind === kind && kindLevel(issue))) section.append(el('p', issue.code.endsWith('_REQUIRED') ? 'hint eg-warning' : 'error eg-error', issue.message));
      composer.append(section);
    }
    for (const issue of (d.plan?.issues ?? []).filter(issue => !issue.kind && !issue.fileIds?.length)) composer.append(el('p', 'error eg-error', issue.message));
    if (d.preview) {
      const box = el('div', 'eg-import eg-preview-box');
      if (d.preview.state === 'building') { const bar = el('progress'); bar.max = Math.max(1, d.preview.total); bar.value = d.preview.done; bar.setAttribute('aria-label', 'Building the draft preview'); box.append(el('p', 'hint', `Building the draft preview: ${d.preview.done}/${d.preview.total} block COGs (blocks already converted are reused)…`), bar); }
      else if (d.preview.state === 'failed') box.append(el('p', 'error', `Preview failed: ${d.preview.error}`));
      else {
        box.append(el('p', 'hint', 'Draft preview ready (VRT over per-block COGs, priority order):'));
        const tools = el('div', 'eg-actions');
        for (const kind of KINDS) { const entry = d.preview.kinds[kind]; if (!entry) continue; const show = button(`${KIND_LABEL[kind]} · ${entry.blocks} block${entry.blocks === 1 ? '' : 's'}`, 'eye'); show.title = `Show the ${KIND_LABEL[kind]} draft in 3D`; show.onclick = () => void showDraftPreview(d, kind); tools.append(show); }
        box.append(tools);
      }
      composer.append(box);
    }
    const actions = el('div', 'eg-actions');
    const add = button('Add files', 'plus');
    add.onclick = () => {
      const input = el('input'); input.type = 'file'; input.multiple = true; input.accept = ACCEPT;
      input.onchange = () => void ingestLocal(fromInputFiles(input), d.name).catch(error => ctx.notice(String(error)));
      input.click();
    };
    const s3 = button('S3 / MinIO', 'cloud'); s3.title = 'Import every GeoTIFF under an S3 or MinIO prefix into this draft';
    s3.onclick = () => { d.s3Open = !d.s3Open; renderComposer(); };
    const coverage = button('Coverage', 'map-location-dot');
    coverage.onclick = () => {
      if (ctx.showTilePreview()) showFootprints(d.rows.filter(row => row.inspection).map(row => ({ bounds: row.inspection!.bounds, kind: row.kind, label: row.filename })));
    };
    const publish = button('Publish group', 'cloud-arrow-up', 'eg-btn eg-publish');
    const busy = !!d.importing || !!d.transfer || d.rows.some(row => row.state === 'UPLOADING' || row.state === 'PREPARING');
    publish.disabled = busy || !d.plan?.ok || !d.rows.length;
    publish.title = busy ? 'Wait for uploads and preparation to finish' : d.plan?.ok ? 'Freeze sources and priority, then build one verified COG per kind' : 'Resolve the issues above first';
    publish.onclick = async () => {
      publish.disabled = true;
      try {
        await ctx.api(`/api/elevation-groups/${d.groupId}/publish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(manifest(d)) });
        ctx.notice(`Publishing ${d.name}: one COG per elevation kind. Follow it under Elevation groups.`);
         draft = undefined; renderComposer(); await refreshList();
        panel!.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (error) { ctx.notice(error instanceof Error ? error.message : String(error)); publish.disabled = false; void checkPlan(); }
    };
    const previewButton = button('Preview draft', 'eye'); previewButton.title = 'Fast 3D preview before publishing: each block becomes a COG and a priority-ordered VRT joins them';
    const previewBlocked = !d.rows.length || busy || d.preview?.state === 'building' || (d.plan?.issues ?? []).some(issue => ['FILE_NOT_READY', 'FILE_UNASSIGNED', 'CRS_MISMATCH', 'RESOLUTION_MISMATCH', 'GRID_MISALIGNED', 'DATA_TYPE_MISMATCH', 'SCALE_OFFSET_MISMATCH', 'UNIT_CONFLICT'].includes(issue.code));
    previewButton.disabled = previewBlocked;
    previewButton.onclick = () => void buildPreview(d);
    actions.append(add, s3, coverage, previewButton, publish);
    composer.append(actions);
    if (d.s3Open) composer.append(s3Panel());
    if (d.plan?.ok) composer.append(el('p', 'hint eg-ready', 'All checks passed. Publishing freezes the files and their order; revise the group later to add files or reprocess.'));
  }

  // ---- Group list ----------------------------------------------------------
  const statusClass: Record<string, string> = { DRAFT: 'QUEUED', QUEUED: 'QUEUED', PUBLISHING: 'RUNNING', READY: 'SUCCEEDED', FAILED: 'FAILED', CANCELLED: 'CANCELLED' };
  async function loadDetail(groupId: string) {
    const group = await (await ctx.api(`/api/elevation-groups/${groupId}`)).json() as Group;
    details.set(groupId, group); return group;
  }
  /** Revise opens a new draft from the group's sources; reprocess publishes that draft at once. */
  async function revise(group: Group, publishNow: boolean) {
    try {
      const response = await ctx.api(`/api/elevation-groups/${group.groupId}/revise`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(publishNow ? { publish: true } : {}) });
      const created = await response.json() as Group;

      await refreshList();
      if (publishNow) ctx.notice(`Reprocessing “${group.name}” as “${created.name}”. The current version stays available until you delete it.`);
      else { await resumeDraft(created.groupId); ctx.notice(`“${created.name}” is a draft copy of “${group.name}”: add files, prepare them or change the order, then publish.`); }
    } catch (error) { ctx.notice(error instanceof Error ? error.message : String(error)); }
  }
  function subsetTool(group: Group) {
    const box = el('div', 'eg-subset');
    const kinds = group.kinds;
    const kindSelect = el('select'); kindSelect.setAttribute('aria-label', 'Elevation kind');
    for (const kind of kinds) { const o = el('option', '', KIND_LABEL[kind]); o.value = kind; kindSelect.append(o); }
    const bboxInput = el('input'); bboxInput.placeholder = 'west,south,east,north'; bboxInput.setAttribute('aria-label', 'BBOX in WGS84 degrees'); bboxInput.spellcheck = false;
    const width = el('input'); width.type = 'number'; width.min = '1'; width.max = '4096'; width.value = '1024'; width.setAttribute('aria-label', 'Width in pixels');
    const height = el('input'); height.type = 'number'; height.min = '1'; height.max = '4096'; height.value = '1024'; height.setAttribute('aria-label', 'Height in pixels');
    const summary = el('p', 'hint eg-subset-summary');
    const layer = () => details.get(group.groupId)?.layers?.[kindSelect.value as Kind];
    const parse = () => {
      const parts = bboxInput.value.split(',').map(part => Number(part.trim()));
      if (parts.length !== 4 || !parts.every(Number.isFinite)) return null;
      return parts;
    };
    const describe = () => {
      const bbox = parse(), l = layer();
      if (!bbox) { summary.textContent = l ? `${KIND_LABEL[l.kind]} covers ${l.bounds.map(v => v.toFixed(5)).join(', ')} · ${l.unit}, ${l.heightReference}${l.verticalDatum ? ` (${l.verticalDatum})` : ''}` : ''; showBbox(null); return; }
      if (bbox[0]! > bbox[2]!) { summary.textContent = 'This area crosses the antimeridian. Request the east and west sides separately.'; summary.classList.add('error'); return; }
      summary.classList.remove('error');
      const w = Number(width.value), h = Number(height.value);
      const degX = (bbox[2]! - bbox[0]!) / w, degY = (bbox[3]! - bbox[1]!) / h;
      const metersX = degX * 111320 * Math.cos(((bbox[1]! + bbox[3]!) / 2) * Math.PI / 180), metersY = degY * 110540;
      const native = l?.resolution?.[0];
      summary.textContent = `${w}×${h} px ≈ ${fmtNumber(metersX)} × ${fmtNumber(metersY)} m per pixel${native ? ` (source ${fmtNumber(native)} ${/UTM|metre|meter/i.test(l!.crs.horizontal) ? 'm' : 'units'})` : ''} · nearest-neighbour, EPSG:4326`;
      showBbox(bbox);
    };
    const fitHeight = () => {
      const bbox = parse(); if (!bbox) return;
      const ratio = (bbox[3]! - bbox[1]!) / ((bbox[2]! - bbox[0]!) * Math.cos(((bbox[1]! + bbox[3]!) / 2) * Math.PI / 180));
      height.value = String(Math.max(1, Math.min(4096, Math.round(Number(width.value) * ratio)))); describe();
    };
    const useMap = button('Use map area', 'crosshairs');
    useMap.onclick = () => {
      const map = ctx.getMap(); if (!map) { ctx.notice('Open the map to pick an area.'); return; }
      const b = map.getBounds(), west = b.getWest(), east = b.getEast();
      if (east - west >= 360 || west < -180 || east > 180) { ctx.notice('The visible map area crosses the antimeridian or wraps the world. Zoom in on one side.'); return; }
      bboxInput.value = [west, b.getSouth(), east, b.getNorth()].map(v => v.toFixed(6)).join(','); fitHeight();
    };
    const fitLayer = button('Whole layer', 'expand');
    fitLayer.onclick = () => { const l = layer(); if (l) { bboxInput.value = l.bounds.map(v => v.toFixed(6)).join(','); fitHeight(); } };
    const url = () => { const bbox = parse(); return bbox ? `${location.origin}/api/elevation-groups/${group.groupId}/layers/${kindSelect.value}/subset?${new URLSearchParams({ bbox: bbox.join(','), width: width.value, height: height.value })}` : null; };
    const copy = button('Copy curl', 'copy');
    copy.onclick = async () => {
      const bbox = parse(); if (!bbox) { ctx.notice('Enter a BBOX first.'); return; }
      const command = `curl --get '${location.origin}/api/elevation-groups/${group.groupId}/layers/${kindSelect.value}/subset' \\\n  -H "Authorization: Bearer $TILEO_API_TOKEN" \\\n  --data-urlencode 'bbox=${bbox.join(',')}' \\\n  --data-urlencode 'width=${width.value}' \\\n  --data-urlencode 'height=${height.value}' \\\n  --output ${kindSelect.value}-subset.tif`;
      try { await navigator.clipboard.writeText(command); ctx.notice('curl command copied.'); } catch { ctx.notice(command); }
    };
    const download = button('Download GeoTIFF', 'download', 'eg-btn eg-publish');
    download.onclick = async () => {
      const target = url(); if (!target) { ctx.notice('Enter a BBOX as west,south,east,north.'); return; }
      download.disabled = true;
      try {
        const response = await ctx.api(target);
        if (response.status === 204) { ctx.notice('No valid elevation inside this area (HTTP 204).'); return; }
        const blob = await response.blob(), link = el('a');
        link.href = URL.createObjectURL(blob); link.download = `${group.name.replace(/[^a-zA-Z0-9._ -]+/g, '-')}-${kindSelect.value}-subset.tif`;
        document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        ctx.notice(`Downloaded ${fmtBytes(blob.size)} GeoTIFF.`);
      } catch (error) { ctx.notice(error instanceof Error ? error.message : String(error)); }
      finally { download.disabled = false; }
    };
    for (const input of [bboxInput, width, height]) input.addEventListener('input', describe);
    width.addEventListener('change', fitHeight);
    kindSelect.onchange = describe;
    const grid = el('div', 'eg-subset-grid');
    const labelled = (text: string, control: HTMLElement) => { const l = el('label', '', text); l.append(control); return l; };
    grid.append(labelled('Kind', kindSelect), labelled('Width', width), labelled('Height', height));
    const bboxRow = el('div', 'eg-bbox-row'); bboxRow.append(labelled('BBOX (WGS84)', bboxInput));
    const tools = el('div', 'eg-actions'); tools.append(useMap, fitLayer, copy, download);
    box.append(grid, bboxRow, summary, tools);
    queueMicrotask(describe);
    return box;
  }
  /** Terrain-RGB / Terrarium tiles from a published layer, built by the worker as a regular job. */
  function tilesForm(group: Group, layer: Layer) {
    const key = `${group.groupId}/${layer.kind}`;
    const box = el('div', 'eg-subset eg-tiles');
    const zoom = layer.terrainZoom ?? { min: 0, max: 14 };
    const format = selectOf([['terrain-rgb', 'Terrain-RGB (Mapbox) — 0.1 m steps'], ['terrarium', 'Terrarium — 1/256 m steps']], 'terrain-rgb');
    format.setAttribute('aria-label', 'Terrain encoding');
    const minZoom = el('input'); minZoom.type = 'number'; minZoom.min = '0'; minZoom.max = String(zoom.max); minZoom.value = String(zoom.min); minZoom.setAttribute('aria-label', 'Minimum zoom');
    const maxZoom = el('input'); maxZoom.type = 'number'; maxZoom.min = '0'; maxZoom.max = String(zoom.max); maxZoom.value = String(zoom.max); maxZoom.setAttribute('aria-label', 'Maximum zoom');
    const noData = el('input'); noData.type = 'number'; noData.step = 'any'; noData.value = '0'; noData.setAttribute('aria-label', 'NoData display height');
    const pmtiles = el('input'); pmtiles.type = 'checkbox'; pmtiles.checked = true;
    const pmLabel = el('label', 'eg-check-line'); pmLabel.append(pmtiles, document.createTextNode(' Also export PMTiles (serverless hosting)'));
    const summary = el('p', 'hint');
    const describe = () => {
      const lo = Number(minZoom.value), hi = Number(maxZoom.value);
      if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo > hi) { summary.textContent = 'Choose a minimum zoom not above the maximum.'; summary.classList.add('error'); return; }
      summary.classList.remove('error');
      let total = 0; for (let z = lo; z <= hi; z++) total += tilesAt(layer.bounds, z);
      summary.textContent = `≈ ${total.toLocaleString()} tiles (256 px, lossless PNG, EPSG:3857). Native resolution reaches zoom ${zoom.max}; NoData pixels are filled with the display height (the COG keeps them empty). ${layer.heightReference}${layer.verticalDatum ? ` (${layer.verticalDatum})` : ''} heights in ${layer.unit === 'ft' ? 'feet, converted to meters' : 'meters'}; no datum conversion.`;
    };
    const saved = tilesValues.get(key);
    if (saved) { format.value = saved.format; minZoom.value = saved.min; maxZoom.value = saved.max; noData.value = saved.noData; pmtiles.checked = saved.pmtiles; }
    const remember = () => tilesValues.set(key, { format: format.value, min: minZoom.value, max: maxZoom.value, noData: noData.value, pmtiles: pmtiles.checked });
    for (const input of [minZoom, maxZoom, noData]) input.addEventListener('input', () => { remember(); describe(); });
    for (const input of [format, pmtiles]) input.addEventListener('change', remember);
    queueMicrotask(describe);
    const create = button('Create tiles', 'layer-group', 'eg-btn eg-publish');
    create.onclick = async () => {
      create.disabled = true;
      try {
        const response = await ctx.api(`/api/elevation-groups/${group.groupId}/layers/${layer.kind}/tiles`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ output: format.value, minZoom: Number(minZoom.value), maxZoom: Number(maxZoom.value), terrainNoDataHeight: Number(noData.value || 0), exportPmtiles: pmtiles.checked }) });
        const result = await response.json() as { estimatedTiles: number };
        ctx.notice(`Building ${result.estimatedTiles.toLocaleString()} ${format.value === 'terrarium' ? 'Terrarium' : 'Terrain-RGB'} tiles from ${group.name} · ${KIND_LABEL[layer.kind]}.`);
        openTiles.delete(key); tilesValues.delete(key); lastSignature = ''; await refreshList();
      } catch (error) { ctx.notice(error instanceof Error ? error.message : String(error)); create.disabled = false; }
    };
    const grid = el('div', 'eg-subset-grid');
    const labelled = (text: string, control: HTMLElement) => { const l = el('label', '', text); l.append(control); return l; };
    grid.append(labelled('Min zoom', minZoom), labelled('Max zoom', maxZoom), labelled('NoData height (m)', noData));
    const tools = el('div', 'eg-actions'); tools.append(create);
    box.append(el('strong', 'eg-tiles-title', `Terrain tiles · ${KIND_LABEL[layer.kind]}`), labelled('Encoding', format), grid, pmLabel, summary, tools);
    queueMicrotask(describe);
    return box;
  }
  function moreMenu(items: HTMLElement[], label: string) {
    const more = el('details', 'eg-more');
    const summary = el('summary', 'secondary eg-btn');
    summary.setAttribute('aria-label', label);
    summary.append(icon('ellipsis-vertical'), document.createTextNode(' More'));
    const menu = el('div', 'eg-more-menu');
    for (const item of items) {
      item.addEventListener('click', () => more.removeAttribute('open'));
      menu.append(item);
    }
    more.append(summary, menu);
    return more;
  }
  function outputsList(group: Group) {
    const box = el('div', 'eg-outputs');
    for (const output of group.outputs ?? []) {
      const row = el('div', 'eg-output');
      const head = el('div', 'eg-layer');
      const sw = el('span', 'eg-swatch'); sw.style.background = KIND_COLOR[output.kind];
      const label = `${KIND_LABEL[output.kind]} ${output.format === 'terrarium' ? 'Terrarium' : 'Terrain-RGB'}`;
      const name = `${group.name} · ${label}`;
      const path = `/api/jobs/${output.jobId}`;
      const statusName = output.status === 'SUCCEEDED' ? 'READY' : output.status;
      head.append(sw, el('strong', '', label), el('span', 'hint', `z${output.minZoom}–${output.maxZoom}${output.pmtiles ? ' · MBTiles + PMTiles' : ' · MBTiles'}`), el('span', `badge ${output.status}`, statusName));
      row.append(head);
      const active = ['QUEUED', 'RUNNING'].includes(output.status);
      if (active) { const bar = el('progress'); bar.max = 100; bar.value = output.progress; bar.setAttribute('aria-label', `Building ${output.format} tiles`); row.append(el('p', 'hint', output.stage), bar); }
      if (output.error) row.append(el('p', 'error', `${output.code}: ${output.error}`));
      const tools = el('div', 'eg-actions');
      const menu: HTMLElement[] = [];
      const action = (label: string, iconName: string, run: () => Promise<void>) => {
        const control = button(label, iconName);
        control.onclick = async () => {
          control.disabled = true;
          try { await run(); }
          catch (error) { ctx.notice(error instanceof Error ? error.message : String(error)); }
          finally { control.disabled = false; }
        };
        return control;
      };
      const link = (label: string, href: string) => { const a = el('a', 'secondary eg-btn button-link'); a.href = href; a.append(icon('download'), document.createTextNode(` ${label}`)); a.setAttribute('download', ''); return a; };
      if (output.status === 'SUCCEEDED') {
        if (ctx.previewJob) { const show = button('Preview 3D', 'eye'); show.onclick = () => void ctx.previewJob!(output.jobId).catch(error => ctx.notice(String(error))); tools.append(show); }
        tools.append(link('MBTiles', output.links.mbtiles));
        if (output.links.pmtiles) tools.append(link('PMTiles', output.links.pmtiles));
        const copy = button('XYZ URL', 'copy'); copy.title = `${location.origin}${output.links.tiles}`;
        copy.onclick = async () => { const url = `${location.origin}${output.links.tiles}`; try { await navigator.clipboard.writeText(url); ctx.notice(`Copied ${url} (${output.format === 'terrarium' ? 'terrarium' : 'mapbox'} encoding).`); } catch { ctx.notice(url); } };
        tools.append(copy);
        menu.push(link('Download ZIP', `${path}/download`), link('Download COG', `${path}/download?file=cog`), action('Benchmark', 'gauge-high', () => ctx.benchmarkJob(output.jobId)));
      }
      if (active || ['FAILED', 'CANCELLED'].includes(output.status)) {
        const command = active ? 'cancel' : 'retry';
        tools.append(action(active ? 'Cancel' : 'Retry', active ? 'ban' : 'rotate-right', async () => {
          await ctx.api(`${path}/${command}`, { method: 'POST' });
          await refreshList();
        }));
      }
      menu.push(action('View log', 'file-lines', () => ctx.viewJobLog(output.jobId)),
        action('Copy name', 'copy', () => ctx.copyJobValue(name, 'Name')),
        action('Copy ID', 'copy', () => ctx.copyJobValue(output.jobId, 'Job ID')));
      if (!active) {
        const remove = action('Delete tiles', 'trash', async () => { await ctx.deleteJob(output.jobId, name); await refreshList(); });
        remove.classList.add('eg-danger');
        menu.push(remove);
      }
      tools.append(moreMenu(menu, `More actions for ${label}`));
      row.append(tools);
      box.append(row);
    }
    return box;
  }
  function renderList() {
    const editing = host!.hidden ? undefined : draft?.groupId;
    const visibleGroups = groups.filter(group => group.status !== 'DRAFT' || group.groupId !== editing);
    if (openArea && !visibleGroups.some(group => group.groupId === openArea?.id && group.status === 'READY')) {
      openArea.panel.close();
      openArea = undefined;
    }

    list.replaceChildren();
    for (const group of visibleGroups) {
      const card = el('article', 'job eg-group'); card.style.order = String(resultOrder.get(group.groupId) ?? 0);
      const head = el('div', 'job-head');
      const category = el('div', 'eg-group-category');
      category.append(el('span', 'eg-chip', 'Elevation Group'),
        el('span', `badge ${statusClass[group.status] ?? 'QUEUED'}`, group.status));
      const name = el('strong', '', group.name);
      name.title = group.name;
      const title = el('div', 'job-title');
      const copyName = button('', 'copy', 'job-copy icon-only');
      copyName.title = 'Copy name';
      copyName.setAttribute('aria-label', 'Copy name');
      copyName.onclick = () => void ctx.copyJobValue(group.name, 'Name');
      title.append(name, copyName);
      head.append(category, title);
      card.append(head);
      const chips = el('div', 'eg-chips');
      for (const kind of group.kinds) { const chip = el('span', `eg-chip eg-chip-${kind}`, KIND_LABEL[kind]); chips.append(chip); }
      if ((group.revision ?? 1) > 1) chips.append(el('span', 'eg-chip', `rev ${group.revision}`));
      if (group.heldFiles) chips.append(el('span', 'eg-chip eg-chip-warn', `${group.heldFiles} need preparation`));
      chips.append(el('span', 'hint', `${group.readyFiles}/${group.fileCount} files${group.expiresAt && group.status === 'DRAFT' ? ` · draft expires ${new Date(group.expiresAt).toLocaleString()}` : ''}`));
      card.append(chips);
      if (group.supersededBy) card.append(el('p', 'hint', `Superseded by “${group.supersededBy.name}” (rev ${group.supersededBy.revision}). Delete this version when the new one is ready.`));
      if (group.job && ['QUEUED', 'RUNNING'].includes(group.job.status)) {
        card.append(el('p', 'stage', group.job.stage));
        const bar = el('progress'); bar.max = 100; bar.value = group.job.progress; bar.setAttribute('aria-label', `Publishing ${group.name}`); card.append(bar);
      }
      if (group.job?.error) card.append(el('p', 'error', `${group.job.code}: ${group.job.error}`));
      const layers = details.get(group.groupId)?.layers;
      if (group.status === 'READY' && layers) {
        const summary = el('div', 'eg-layers');
        for (const kind of group.kinds) {
          const l = layers[kind]; if (!l) continue;
          const row = el('div', 'eg-layer');
          const sw = el('span', 'eg-swatch'); sw.style.background = KIND_COLOR[kind];
          row.append(sw, el('strong', '', KIND_LABEL[kind]), el('span', 'hint', `${l.sourceCount} src · ${l.width}×${l.height} · ${l.minimum !== undefined ? `${fmtNumber(l.minimum)}…${fmtNumber(l.maximum!)} ${l.unit}` : l.unit} · ${l.heightReference}${l.verticalDatum ? ` (${l.verticalDatum})` : ''}`));
          const job = ctx.previewCog ? previewJobFor(group, l) : null;
          if (job) {
            const show = button('Preview', 'eye', 'secondary eg-btn eg-preview'); show.title = `Show the ${KIND_LABEL[kind]} mosaic on the map`;
            show.onclick = () => void ctx.previewCog!(job, l.links.cog).catch(error => ctx.notice(`${KIND_LABEL[kind]} preview: ${error instanceof Error ? error.message : String(error)}`));
            row.append(show);
          }
          if (l.terrainZoom) {
            const key = `${group.groupId}/${kind}`;
            const tilesButton = button('Tiles', 'layer-group', `secondary eg-btn eg-preview${openTiles.has(key) ? ' active' : ''}`); tilesButton.title = `Build Terrain-RGB or Terrarium tiles (MBTiles / PMTiles / XYZ) from the ${KIND_LABEL[kind]} mosaic`;
            tilesButton.onclick = () => { if (openTiles.has(key)) openTiles.delete(key); else openTiles.add(key); lastSignature = ''; renderList(); };
            row.append(tilesButton);
          }
          summary.append(row);
          if (openTiles.has(`${group.groupId}/${kind}`)) summary.append(tilesForm(group, l));
        }
        card.append(summary);
      }
      if (group.jobId && group.job) {
        const publication = el('details', 'eg-aoi-section');
        const log = button('View publication log', 'file-lines');
        const jobId = group.jobId;
        log.onclick = () => void ctx.viewJobLog(jobId).catch(error => ctx.notice(String(error)));
        publication.append(el('summary', '', 'Publication job · ' + group.job.status), el('code', '', jobId), log);
        card.append(publication);
      }
      if (group.outputs?.length) card.append(outputsList(group));
      // Primary actions stay visible; everything else is under More.
      const tools = el('div', 'eg-actions');
      const menu: HTMLButtonElement[] = [];
      const statusText: Record<string, string> = { DRAFT: 'Draft — not published yet.', QUEUED: 'Waiting for the worker…', PUBLISHING: 'Building one verified COG per kind…', FAILED: 'Publishing failed.', CANCELLED: 'Publishing was cancelled.' };
      if (statusText[group.status] && !(group.job && ['QUEUED', 'RUNNING'].includes(group.job.status))) card.append(el('p', 'eg-status-line', statusText[group.status]!));
      if (group.status === 'DRAFT') { const resume = button('Continue editing', 'arrow-right', 'eg-btn eg-publish eg-primary'); resume.onclick = () => void resumeDraft(group.groupId).catch(error => ctx.notice(String(error))); tools.append(resume); }
      if (group.status === 'READY') {
        const bboxOpen = openSubset.has(group.groupId), areaOpen = openArea?.id === group.groupId;
        const subset = button(bboxOpen ? 'Hide subset' : 'BBOX subset', 'crosshairs');
        subset.setAttribute('aria-expanded', String(bboxOpen));
        subset.onclick = async () => {
          if (!bboxOpen && !ctx.showTilePreview()) return;
          try {
            if (!bboxOpen) await loadDetail(group.groupId);
            openArea?.panel.close(); openArea = undefined;
            openSubset.clear(); if (ctx.getMap()) showBbox(null);
            if (!bboxOpen) openSubset.add(group.groupId);
            lastSignature = ''; renderList();
          } catch (error) { ctx.notice(String(error)); }
        };
        const area = button(areaOpen ? 'Hide Area of Interest' : 'Area of Interest', 'crosshairs');
        area.setAttribute('aria-expanded', String(areaOpen));
        area.onclick = async () => {
          if (!areaOpen && !ctx.showTilePreview()) return;
          try {
            const detail = areaOpen ? undefined : details.get(group.groupId) ?? await loadDetail(group.groupId);
            openArea?.panel.close(); openArea = undefined;
            openSubset.clear(); if (ctx.getMap()) showBbox(null);
            if (detail) openArea = { id: group.groupId, panel: createElevationAreaPanel(detail, ctx) };
            lastSignature = ''; renderList();
          } catch (error) { ctx.notice(String(error)); }
        };
        const workspace = button('Add to workspace', 'plus');
        workspace.onclick = () => ctx.addWorkspace(group);
        tools.append(workspace, subset, area);
        const map = button('Show coverage', 'map-location-dot');
        map.onclick = async () => {
          if (!ctx.showTilePreview()) return;
          const detail = await loadDetail(group.groupId);
          const footprints = (detail.files ?? []).filter(file => file.inspection).map(file => ({ bounds: file.inspection!.bounds, kind: KINDS.find(kind => detail.layers?.[kind]?.fileIds.includes(file.fileId)) ?? 'dem', label: file.filename }));
          showFootprints(footprints);
        };
        menu.push(map);
      }
      if (group.jobId && ['QUEUED', 'PUBLISHING'].includes(group.status)) {
        const cancel = button('Cancel', 'ban'); cancel.onclick = async () => { await ctx.api(`/api/jobs/${group.jobId}/cancel`, { method: 'POST' }); await refreshList(); }; tools.append(cancel);
      }
      if (group.jobId && ['FAILED', 'CANCELLED'].includes(group.status)) {
        const retry = button('Retry', 'rotate-right', 'eg-btn eg-publish eg-primary'); retry.onclick = async () => { try { await ctx.api(`/api/jobs/${group.jobId}/retry`, { method: 'POST' }); await refreshList(); } catch (error) { ctx.notice(String(error)); } }; tools.append(retry);
      }
      if (group.jobId && ['READY', 'FAILED', 'CANCELLED'].includes(group.status)) {
        const edit = button('Revise: add or change files', 'plus'); edit.title = 'Copy this group into a new draft to add or remove files, prepare them or change the priority';
        edit.onclick = () => void revise(group, false);
        const again = button('Reprocess with same files', 'rotate'); again.title = 'Rebuild the same sources and settings as a new revision';
        again.onclick = () => { if (confirm(`Reprocess “${group.name}” as a new revision with the same files and settings?`)) void revise(group, true); };
        menu.push(edit, again);
      }
      if (!['QUEUED', 'PUBLISHING'].includes(group.status)) {
        const remove = button('Delete group', 'trash-can', 'secondary eg-btn eg-danger'); remove.title = 'Delete group, sources and outputs';
        remove.onclick = async () => {
          if (!confirm(`Delete “${group.name}” with its uploaded sources and published COGs?`)) return;
          try { await ctx.api(`/api/elevation-groups/${group.groupId}`, { method: 'DELETE' }); if (draft?.groupId === group.groupId) { draft = undefined; renderComposer(); } await refreshList(); }
          catch (error) { ctx.notice(error instanceof Error ? error.message : String(error)); }
        };
        menu.push(remove);
      }
      if (menu.length) tools.append(moreMenu(menu, 'More group actions'));
      card.append(tools);
      const identity = el('div', 'job-identity');
      const id = el('code', '', group.groupId);
      id.title = group.groupId;
      const copyId = button('Copy ID', 'copy', 'job-copy');
      copyId.onclick = () => void ctx.copyJobValue(group.groupId, 'Group ID');
      identity.append(id, copyId);
      card.append(identity);
      if (group.status === 'READY' && openSubset.has(group.groupId) && details.has(group.groupId)) card.append(subsetTool(details.get(group.groupId)!));
      if (openArea?.id === group.groupId) card.append(openArea.panel.root);
      list.append(card);
    }
  }
  const refreshList = () => ctx.refreshResults();
  let resultOrder = new Map<string,number>();
  function setResults(next: Group[], order: Map<string,number>) {
    const signature = JSON.stringify([next, [...order]]);
    if (signature === lastSignature) return;
    groups = next;
    resultOrder = order;
    details.clear();
    for (const group of next) details.set(group.groupId, group);
    lastSignature = signature;
    renderList();
  }
  // ---- Entry points ----------------------------------------------------------
  const datalist = el('datalist'); datalist.id = 'eg-datums';
  for (const name of DATUMS) { const option = el('option'); option.value = name; datalist.append(option); }
  host.append(datalist);
  const begin = (sources: LocalSource[]) => {
    if (!sources.length) return;
    if (ctx.readOnly()) { ctx.notice('Elevation group uploads are disabled on this read-only instance.'); return; }
    const tiffs = sources.map(source => source.file).filter(file => /\.(tif|tiff|zip)$/i.test(file.name));
    const name = nameInput.value.trim() || (tiffs.length ? suggestName(tiffs) : 'Elevation group');
    void ingestLocal(sources, name).catch(error => ctx.notice(error instanceof Error ? error.message : String(error)));
  };
  const fromInput = (input: HTMLInputElement) => { const files = [...(input.files ?? [])]; input.value = ''; return files.map(file => ({ file, path: file.webkitRelativePath || file.name })); };
  picker.onchange = () => begin(fromInput(picker));
  const folder = host.querySelector<HTMLInputElement>('#eg-folder');
  host.querySelector<HTMLButtonElement>('#eg-folder-button')?.addEventListener('click', () => folder?.click());
  if (folder) folder.onchange = () => begin(fromInput(folder));
  const s3Host = host.querySelector<HTMLElement>('#eg-s3');
  host.querySelector<HTMLButtonElement>('#eg-s3-button')?.addEventListener('click', () => { if (!s3Host) return; s3Host.hidden = !s3Host.hidden; if (!s3Host.hidden && !s3Host.childElementCount) s3Host.append(s3Panel()); });
  for (const target of [drop, composer]) {
    target.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); event.stopPropagation(); target.classList.add('eg-dragging'); } });
    target.addEventListener('dragleave', () => target.classList.remove('eg-dragging'));
    target.addEventListener('drop', event => { event.preventDefault(); event.stopPropagation(); target.classList.remove('eg-dragging'); void droppedSources(event.dataTransfer?.items, event.dataTransfer?.files).then(begin, error => ctx.notice(String(error))); });
  }
  return { setResults, open: openCreate };
}
