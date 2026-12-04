import type { StyleSpecification } from 'maplibre-gl';
import { layerKey, workspaceContent, type LayerRef, type Workspace } from '../workspace-document.js';
import { createElevationAreaPanel } from './elevation-area.js';
import { workspaceLayers } from './workspace-layers.js';
import { iconElement } from './icons.js';
import { action, drawingEditor, field, node } from './workspace-drawings.js';

interface Context {
  api(url:string, init?:RequestInit):Promise<Response>;
  notice(text:string):void;
  loadMapLibre():Promise<typeof import('maplibre-gl')>;
  buildMapStyle():Promise<StyleSpecification>;
  readOnly():boolean;
  restorePreview():void;
}
type Summary = Pick<Workspace,'id'|'name'> & {layerCount:number;featureCount:number};
const route='/api/workspaces';
const countLabel = (count: number, noun: string) => count + ' ' + noun + (count === 1 ? '' : 's');
const json=(method:string,body:unknown):RequestInit=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});

function workspaceNameForm() {
  const form = node('form');
  form.className = 'ws-create-form';
  const name = node('input');
  name.required = true;
  name.maxLength = 120;
  name.placeholder = 'e.g. Site survey';
  name.oninput = () => name.setCustomValidity('');
  const submit = node('button', 'Create workspace');
  submit.className = 'primary';
  submit.prepend(iconElement('plus'));
  form.append(field('Workspace name', name), submit);
  return { form, name, submit };
}

function validateWorkspaceName(name: HTMLInputElement) {
  name.setCustomValidity(name.value.trim() ? '' : 'Enter a workspace name.');
  return name.reportValidity();
}

export function initWorkspaces(ctx:Context) {
  const list=document.getElementById('workspace-list')!, results=document.getElementById('result-view')!;
  const tab=document.getElementById('workspaces-tab')!, all=document.getElementById('results-tab')!;
  const previewHost = document.getElementById('workspace-preview')!;
  let request = 0;
  let active: { id: string; close(): boolean; resize(): void } | undefined;
  const close = () => active?.close() ?? true;
  let page = 1;
  const pageSize = 6;
  let searchTimer: number | undefined;
  const panel = node('section');
  panel.className = 'ws-create-card';
  const heading = node('h3', 'New workspace');
  heading.prepend(iconElement('folder'));
  const { form, name, submit } = workspaceNameForm();
  const feedback = node('p');
  feedback.className = 'ws-create-feedback';
  feedback.setAttribute('role', 'status');
  panel.append(heading, form, feedback);
  list.append(panel);
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled || !validateWorkspaceName(name) || !close()) return;
    submit.disabled = true;
    name.readOnly = true;
    feedback.textContent = 'Creating workspace…';
    let doc: Workspace;
    try {
      doc = await createWorkspace(name.value.trim());
    } catch (error) {
      feedback.textContent = String(error);
      return;
    } finally {
      submit.disabled = false;
      name.readOnly = false;
    }
    form.reset();
    feedback.textContent = '';
    page = 1;
    void refreshList();
    await open(doc).catch(error => ctx.notice(String(error)));
  };

  const filters = node('div');
  filters.className = 'ws-list-filters';
  const search = node('input');
  search.type = 'search';
  search.maxLength = 256;
  search.placeholder = 'Search workspaces';
  search.setAttribute('aria-label', 'Search workspaces');
  const searchField = node('label');
  searchField.className = 'job-search';
  searchField.append(iconElement('magnifying-glass'), search);
  const filter = node('select');
  filter.setAttribute('aria-label', 'Filter workspaces');
  for (const [value, label] of [['all', 'All workspaces'], ['layers', 'With layers'], ['drawings', 'With drawings'], ['empty', 'Empty workspaces']]) {
    filter.add(new Option(label, value));
  }
  filters.append(searchField, filter);
  const resultList = node('div');
  const resultStatus = node('p');
  resultStatus.className = 'ws-list-status';
  resultStatus.setAttribute('role', 'status');
  const pagination = node('nav');
  pagination.className = 'jobs-pagination';
  pagination.setAttribute('aria-label', 'Workspace pagination');
  const previous = action('Previous', () => navigate(-1), true);
  const next = action('Next', () => navigate(1), true);
  previous.setAttribute('aria-label', 'Previous workspace page');
  next.setAttribute('aria-label', 'Next workspace page');
  const pageLabel = node('span');
  pagination.append(previous, pageLabel, next);
  pagination.hidden = true;
  list.append(filters, resultStatus, resultList, pagination);

  function navigate(delta: number) {
    page += delta;
    void refreshList();
  }
  search.oninput = () => {
    page = 1;
    request++;
    previous.disabled = next.disabled = true;
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => void refreshList(), 160);
  };
  filter.onchange = () => {
    page = 1;
    void refreshList();
  };
  function view(active: boolean) {
    list.hidden = !active;
    results.hidden = active;
    panel.hidden = ctx.readOnly();
    tab.setAttribute('aria-pressed', String(active));
    all.setAttribute('aria-pressed', String(!active));
  }
  async function refreshList() {
    if (list.hidden) return;
    clearTimeout(searchTimer);
    const seq = ++request;
    previous.disabled = next.disabled = true;
    const params = new URLSearchParams({ q: search.value, filter: filter.value, page: String(page), pageSize: String(pageSize) });
    try {
      const { workspaces, total } = await (await ctx.api(route + '?' + params)).json() as { workspaces: Summary[]; total: number };
      if (seq !== request || list.hidden) return;
      const lastPage = Math.max(1, Math.ceil(total / pageSize));
      if (page > lastPage) { page = lastPage; await refreshList(); return; }
      resultList.replaceChildren();
      const filtered = Boolean(search.value.trim()) || filter.value !== 'all';
      resultStatus.textContent = total ? countLabel(total, 'workspace')
        : filtered ? 'No matching workspaces.' : 'No saved workspaces.';
      pageLabel.textContent = `Page ${page} of ${lastPage}`;
      pagination.hidden = lastPage === 1;
      previous.disabled = page === 1;
      next.disabled = page === lastPage;
      renderWorkspaces(workspaces);
    } catch (error) {
      if (seq !== request || list.hidden) return;
      resultList.replaceChildren();
      pagination.hidden = true;
      resultStatus.textContent = error instanceof Error ? error.message : String(error);
    }
  }

  function renderWorkspaces(workspaces: Summary[]) {
    for(const w of workspaces){
      const row = node('article');
      row.className = 'ws-list-card';
      const label = node('div');
      label.className = 'ws-list-label';
      const title = node('strong', w.name);
      title.title = w.name;
      label.append(title, node('p', countLabel(w.layerCount, 'layer') + ' · ' + countLabel(w.featureCount, 'drawing')));
      const controls = node('div');
      controls.className = 'ws-list-actions';
      const openButton = action('Open workspace', async () => {
        openButton.disabled = true;
        try {
          await open(await (await ctx.api(route + '/' + w.id)).json());
        } catch (error) {
          ctx.notice(String(error));
        } finally {
          openButton.disabled = false;
        }
      });
      openButton.prepend(iconElement('folder-open'));
      const more = node('details');
      more.className = 'ws-list-menu';
      const trigger = node('summary');
      trigger.title = 'Workspace actions';
      trigger.setAttribute('aria-label', 'Workspace actions');
      trigger.append(iconElement('ellipsis-vertical'));
      const menu = node('div');
      menu.append(action('Rename workspace',async()=>{
        const next=prompt('Workspace name',w.name)?.trim();
        if(!next||next===w.name)return;
        try{
          const doc=await (await ctx.api(route+'/'+w.id)).json() as Workspace;
          await ctx.api(route+'/'+w.id,json('PUT',{...doc,name:next}));
          await refreshList();
        }catch(e){ctx.notice(String(e));}
      },ctx.readOnly()),action('Delete workspace',async()=>{
        if(!confirm('Delete workspace “'+w.name+'” and its drawings?'))return;
        if (active?.id === w.id && !close()) return;
        try{await ctx.api(route+'/'+w.id,{method:'DELETE'});await refreshList();}catch(e){ctx.notice(String(e));}
      },ctx.readOnly()));
      menu.addEventListener('click', event => {
        if (event.target instanceof Element && event.target.closest('button')) more.open = false;
      });
      more.append(trigger, menu);
      controls.append(openButton, more);
      row.append(iconElement('folder', 'icon ws-list-icon'), label, controls);
      resultList.append(row);
    }
  }
  all.onclick = () => view(false);
  tab.onclick = () => {
    view(true);
    void refreshList();
  };

  async function createWorkspace(name: string): Promise<Workspace> {
    return (await ctx.api(route, json('POST', { name }))).json();
  }

  async function pickWorkspace(refs: LayerRef[]) {
    if (ctx.readOnly()) {
      ctx.notice('Workspace changes require a writable instance.');
      return;
    }

    const picker = node('dialog');
    picker.className = 'ws-picker';
    picker.setAttribute('aria-labelledby', 'ws-picker-title');
    const title = node('h2', 'Add to workspace');
    title.id = 'ws-picker-title';
    const header = node('header');
    header.className = 'ws-picker-header';
    header.append(title);
    const source = node('p', refs.map(layer => layer.name).join(' · '));
    source.className = 'ws-picker-source';
    source.prepend(iconElement('layer-group'));
    const feedback = node('p');
    feedback.className = 'ws-create-feedback';
    feedback.setAttribute('role', 'status');
    const targets = node('select');
    targets.setAttribute('aria-label', 'Workspace');
    const targetField = field('Workspace', targets);
    const add = node('button', 'Add and open');
    add.className = 'primary';
    add.prepend(iconElement('arrow-right'));
    const { form, name, submit } = workspaceNameForm();
    submit.className = 'secondary';
    const newWorkspace = node('details');
    newWorkspace.className = 'ws-create-disclosure';
    const summary = node('summary', 'New workspace');
    summary.prepend(iconElement('plus'));
    summary.append(iconElement('chevron-down', 'icon ws-create-chevron'));
    newWorkspace.append(summary, form);
    newWorkspace.ontoggle = () => { if (newWorkspace.open && !submit.disabled) name.focus(); };
    const controls = node('div');
    controls.className = 'ws-picker-footer';
    const cancel = action('Cancel', () => picker.close());
    add.type = 'button';
    controls.append(cancel, add);
    const content = node('div');
    content.className = 'ws-picker-content';
    content.append(source, targetField, newWorkspace, feedback);
    picker.append(header, content, controls);
    picker.addEventListener('close', () => picker.remove(), { once: true });

    function setBusy(busy: boolean) {
      targets.disabled = submit.disabled = cancel.disabled = busy;
      name.readOnly = busy;
      add.disabled = busy || !targets.value;
    }
    picker.addEventListener('cancel', event => { if (cancel.disabled) event.preventDefault(); });
    targets.onchange = () => { add.disabled = !targets.value; };
    document.body.append(picker);
    newWorkspace.hidden = true;
    setBusy(true);
    feedback.textContent = 'Loading workspaces…';
    picker.showModal();
    try {
      const { workspaces } = await (await ctx.api(route)).json() as { workspaces: Summary[] };
      targets.add(new Option('Choose a workspace', ''));
      for (const workspace of workspaces) targets.add(new Option(workspace.name, workspace.id));
      newWorkspace.hidden = false;
      newWorkspace.open = !workspaces.length;
      feedback.textContent = workspaces.length ? '' : 'Create a workspace to add these layers.';
      setBusy(false);
      if (workspaces.length) targets.focus();
      else name.focus();
    } catch (error) {
      feedback.textContent = String(error);
      cancel.disabled = false;
    }

    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled || !validateWorkspaceName(name)) return;
      setBusy(true);
      feedback.textContent = 'Creating workspace…';
      try {
        const doc = await createWorkspace(name.value.trim());
        targets.add(new Option(doc.name, doc.id));
        targets.value = doc.id;
        form.reset();
        newWorkspace.open = false;
        feedback.textContent = 'Workspace created. Choose Add and open to add these layers.';
        void refreshList();
      } catch (error) {
        feedback.textContent = String(error);
      } finally {
        setBusy(false);
        if (!newWorkspace.open) add.focus();
      }
    };

    add.onclick = async () => {
      if (!targets.value || !close()) return;
      const url = route + '/' + targets.value;
      setBusy(true);
      try {
        let doc = await (await ctx.api(url)).json() as Workspace;
        const existing = new Set(doc.layers.map(layerKey));
        const added = refs.filter(layer => !existing.has(layerKey(layer)));
        if (added.length) {
          doc.layers.push(...added);
          doc = await (await ctx.api(url, json('PUT', doc))).json() as Workspace;
        }
        picker.close();
        view(true);
        void refreshList();
        await open(doc);
      } catch (error) {
        if (picker.open) feedback.textContent = String(error);
        else ctx.notice(String(error));
      } finally {
        setBusy(false);
      }
    };
  }

  async function open(doc:Workspace) {
    const [gl,style]=await Promise.all([ctx.loadMapLibre(),ctx.buildMapStyle()]);
    if (!close()) return;
    const container = node('section');
    container.className = 'workspace-editor';
    container.setAttribute('aria-label', 'Project workspace');
    const heading=node('header'), name=node('input');name.maxLength=120;name.value=doc.name;
    const status=node('p');status.setAttribute('role','status');const inform=(s:string)=>{status.textContent=s;};
    const body = node('div');
    body.className = 'ws-body';
    const canvas = node('div');
    canvas.className = 'ws-map';
    canvas.setAttribute('aria-label', 'Workspace map');
    const shortcuts = node('nav');
    shortcuts.className = 'ws-tool-tabs';
    shortcuts.setAttribute('aria-label', 'Toolbox sections');
    const drawTools = node('div');
    drawTools.className = 'ws-drawing-tools';
    drawTools.setAttribute('role', 'group');
    drawTools.setAttribute('aria-label', 'Drawing tools');
    const draftTools = node('div');
    draftTools.className = 'ws-draft-tools';
    draftTools.setAttribute('role', 'group');
    draftTools.setAttribute('aria-label', 'Active drawing');

    const toolsPanel = node('aside');
    toolsPanel.className = 'ws-tool-panel';
    toolsPanel.hidden = true;
    const panelHeader = node('div');
    panelHeader.className = 'ws-panel-heading';
    const panelTitle = node('h3', 'Processing Toolbox');
    panelTitle.id = 'ws-toolbox-title';
    toolsPanel.setAttribute('aria-labelledby', panelTitle.id);
    const layerPanel = node('section'), drawings = node('section'), analysis = node('section');
    const panels = [
      { label: 'Layers', icon: 'layer-group', section: layerPanel },
      { label: 'Drawings', icon: 'pen', section: drawings },
      { label: 'Analysis', icon: 'crosshairs', section: analysis },
    ];
    let selectedPanel = -1;
    let previousPanel = 0;
    function showPanel(index: number) {
      selectedPanel = index;
      toolsPanel.hidden = index < 0;
      toolsPanel.scrollTop = 0;
      if (index >= 0) previousPanel = index;
      toolbox.setAttribute('aria-expanded', String(index >= 0));
      panels.forEach(({ section }, position) => {
        section.hidden = position !== index;
        controls[position]!.setAttribute('aria-pressed', String(position === index));
      });
    }
    const controls = panels.map(({ label, icon }, index) => {
      const button = action(label, () => showPanel(index));
      button.prepend(iconElement(icon));
      button.setAttribute('aria-pressed', 'false');
      return button;
    });
    const analysisJump = controls[2]!;
    analysisJump.disabled = true;
    const toolbox = action('Processing Toolbox', () => showPanel(selectedPanel >= 0 ? -1 : previousPanel));
    toolbox.classList.add('ws-toolbox-toggle');
    toolbox.prepend(iconElement('wrench'));
    toolbox.setAttribute('aria-expanded', 'false');
    toolbox.setAttribute('aria-controls', 'ws-tool-panel');
    const closePanel = action('Close tools', () => {
      showPanel(-1);
      toolbox.focus();
    });
    closePanel.classList.add('icon-only');
    closePanel.title = 'Close toolbox';
    closePanel.setAttribute('aria-label', 'Close tools');
    closePanel.replaceChildren(iconElement('xmark'));
    toolsPanel.id = 'ws-tool-panel';
    panelHeader.append(panelTitle, closePanel);
    shortcuts.append(...controls);
    toolsPanel.append(panelHeader, shortcuts, ...panels.map(({ section }) => section));
    toolsPanel.onkeydown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        showPanel(-1);
        toolbox.focus();
      }
    };
    showPanel(-1);
    body.append(canvas, toolsPanel);
    const footer = node('footer');
    footer.className = 'ws-footer';
    const counts = node('span');
    counts.className = 'ws-counts';
    const updateCounts = () => {
      counts.textContent = countLabel(doc.layers.length, 'layer') + ' · ' + countLabel(doc.features.length, 'drawing');
    };
    footer.append(counts, status, draftTools);
    container.append(heading, drawTools, body, footer);
    previewHost.replaceChildren(container);
    previewHost.hidden = false;
    let map:InstanceType<typeof gl.Map>;
    try{map=new gl.Map({container:canvas,style,...(doc.camera??{center:[0,0],zoom:1}),maxPitch:85});}
    catch (error) {
      container.remove();
      previewHost.hidden = true;
      ctx.restorePreview();
      throw error;
    }
    map.addControl(new gl.NavigationControl(), 'top-right');
    const renderer=workspaceLayers(map,gl,ctx.api);
    let panel:ReturnType<typeof createElevationAreaPanel>|undefined, chosenGroup='', loaded=false, saving=false;
    const camera=()=>({center:map.getCenter().wrap().toArray() as [number,number], zoom:map.getZoom(),pitch:map.getPitch(),bearing:map.getBearing()});
    let baseline=JSON.stringify(workspaceContent(doc)),viewMoved=false;
    map.on('moveend',e=>{if (!('sidebarResize' in e) && (e.originalEvent || loaded)) viewMoved = true;});
    const editor = drawingEditor(map, doc, drawings, drawTools, draftTools, {
      inform,
      changed() {
        updateCounts();
        if (loaded) showAnalysis();
      },
      beginDrawing: () => showPanel(-1),
      openDrawings: () => showPanel(1),
      async buffer(geometry, distanceMeters, signal) {
        const payload = json('POST', { geometry, distanceMeters });
        const result = await (await ctx.api(route + '/buffer', { ...payload, signal })).json() as { geometry: unknown };
        return result.geometry;
      },
    });
    function showAnalysis() {
      panel?.close();panel=undefined;analysis.replaceChildren();
      const f = editor.current();
      const canAnalyse = !!f && !editor.hasDraft() && f.geometry.type !== 'Point';
      analysisJump.disabled = !canAnalyse;
      if (!canAnalyse || !f || f.geometry.type === 'Point') {
        if (selectedPanel === 2) showPanel(1);
        else if (previousPanel === 2) previousPanel = 1;
        return;
      }
      const refs=doc.layers.filter(r=>r.type==='group' && renderer.groups.get(r.id)?.layers?.[r.kind!]);
      if(!refs.length){analysis.append(node('p','Add a published Elevation Group to analyse this drawing.'));return;}
      const select=node('select');
      for(const id of new Set(refs.map(r=>r.id)))select.add(new Option(renderer.groups.get(id)!.name,id));
      if([...select.options].some(o=>o.value===chosenGroup))select.value=chosenGroup;
      select.onchange=()=>{chosenGroup=select.value;showAnalysis();};
      const group=renderer.groups.get(select.value)!;
      panel=createElevationAreaPanel({...group,kinds:refs.filter(r=>r.id===group.groupId).map(r=>r.kind!)},
        {api:ctx.api,getMap:()=>undefined,readOnly:ctx.readOnly},{name:f.properties.name,geometry:f.geometry});
      analysis.append(field('Elevation group', select), panel.root);
    }
    function layers() {
      updateCounts();
      layerPanel.replaceChildren();
      if(!doc.layers.length)layerPanel.append(node('p','Use Add to workspace on a processed result to add a layer.'));
      for(const [i,l] of doc.layers.entries()){
        const row=node('div');row.className='ws-layer';const visible=node('input');visible.type='checkbox';visible.checked=l.visible;
        visible.onchange=()=>{l.visible=visible.checked;renderer.update(doc.layers);};
        const opacity=node('input');opacity.type='range';opacity.min='0';opacity.max='1';opacity.step='.01';opacity.value=String(l.opacity);
        opacity.oninput=()=>{l.opacity=Number(opacity.value);renderer.update(doc.layers);};
        const info=renderer.mounted.get(layerKey(l));
        const opacityValue = node('span', Math.round(l.opacity * 100) + '%');
        opacityValue.className = 'ws-opacity-value';
        opacity.addEventListener('input', () => { opacityValue.textContent = Math.round(l.opacity * 100) + '%'; });
        const opacityLabel = field('Opacity', opacity);
        opacityLabel.className = 'ws-opacity';
        opacityLabel.append(opacityValue);
        row.append(field(l.name, visible), opacityLabel);
        if(info?.error)row.append(node('p','Source unavailable · '+info.error));
        function reorder(delta:number){doc.layers.splice(i,1);doc.layers.splice(i+delta,0,l);renderer.update(doc.layers);layers();}
        const controls = node('div');
        controls.className = 'eg-actions';
        controls.append(action('Move up',()=>reorder(-1),i===0),action('Move down',()=>reorder(1),i===doc.layers.length-1),action('Remove layer',()=>{
          doc.layers.splice(i,1);renderer.update(doc.layers);layers();showAnalysis();
        }));
        if(info?.bounds?.length===4)controls.prepend(action('Zoom to layer',()=>fit(info.bounds!)));
        row.append(controls);
        layerPanel.append(row);
      }
    }
    function fit(b:number[]) {map.fitBounds([[b[0]!,b[1]!],[b[2]!,b[3]!]],{padding:50,maxZoom:17,duration:0});}
    function closeEditor() {
      if(saving)return false;
      try {
        if((editor.hasDraft() || viewMoved || JSON.stringify(workspaceContent({...doc,name:name.value}))!==baseline) && !confirm('Discard unsaved workspace changes?'))return false;
      } catch {if(!confirm('Discard unsaved workspace changes?'))return false;}
      active = undefined;
      loaded = false;
      editor.close();
      panel?.close();
      map.remove();
      container.remove();
      previewHost.hidden = true;
      ctx.restorePreview();
      return true;
    }
    const save=action('Save workspace',async()=>{
      if(editor.hasDraft()){inform('Finish or cancel the drawing before saving.');return;}
      try{
        doc.name=name.value;doc.camera=camera();const content=workspaceContent(doc);
        saving=true;save.disabled=true;
        const result=await(await ctx.api(route+'/'+doc.id,json('PUT',{...content,revision:doc.revision}))).json();
        doc.revision=result.revision;baseline=JSON.stringify(content);viewMoved=JSON.stringify(camera())!==JSON.stringify(content.camera);inform('Workspace saved.');
        void refreshList();
      }catch(e){inform(String(e));}finally{saving=false;save.disabled=ctx.readOnly();}
    },ctx.readOnly());
    save.className = 'primary';
    save.replaceChildren(iconElement('check'), document.createTextNode('Save'));
    save.setAttribute('aria-label', 'Save workspace');
    const headerActions = node('div');
    headerActions.className = 'ws-header-actions';
    const closeWorkspace = action('Close workspace', () => { if (closeEditor() && !list.hidden) tab.focus(); });
    closeWorkspace.classList.add('ws-back');
    closeWorkspace.title = 'Back to Tile Preview';
    closeWorkspace.setAttribute('aria-label', 'Close workspace');
    closeWorkspace.replaceChildren(iconElement('arrow-left'));
    headerActions.append(toolbox, save);
    const identity = node('div');
    identity.className = 'ws-identity';
    name.setAttribute('aria-label', 'Workspace name');
    name.title = 'Edit workspace name';
    const documentName = node('div');
    documentName.className = 'ws-document-name';
    documentName.append(iconElement('pen'), name);
    identity.append(node('h2', 'Project workspace'), documentName);
    heading.append(closeWorkspace, identity, headerActions);
    active = { id: doc.id, close: closeEditor, resize: () => map.resize({ sidebarResize: true }) };
    layers();
    closeWorkspace.focus({ preventScroll: true });
    previewHost.scrollIntoView({ block: 'nearest' });
    map.once('load',async()=>{
      if (!container.isConnected) return;
      editor.drawMap();
      for(const ref of [...doc.layers]){
        if (!container.isConnected) return;
        await renderer.mount(ref);
      }
      if (!container.isConnected) return;
      renderer.update(doc.layers);layers();
      const bounds=doc.layers.map(l=>renderer.mounted.get(layerKey(l))?.bounds).find(b=>b?.length===4);
      if(!doc.camera&&bounds)fit(bounds);
      loaded=true;showAnalysis();
    });
  }
  return { close, resize: () => active?.resize(), add: (refs: LayerRef[]) => { void pickWorkspace(refs); } };
}
