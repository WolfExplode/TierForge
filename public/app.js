"use strict";
const $=(s,r=document)=>r.querySelector(s), $$=(s,r=document)=>[...r.querySelectorAll(s)];
const uid=()=>Math.random().toString(36).slice(2,10);
const TILE_SIZE=96;
const DRAWING_MARGIN=360;
const icon=name=>`<svg class="icon" aria-hidden="true" focusable="false"><use href="#icon-${name}"></use></svg>`;
const movementArrow=direction=>`<svg class="movement-arrow ${direction}" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M5 31 24 17l19 14"/></svg>`;
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const BROWSER_IMAGE_PREFIX='tierforge-image:';
const browserImageUrls=new Map();
const isBrowserImage=src=>String(src||'').startsWith(BROWSER_IMAGE_PREFIX);
const itemImageCandidates=it=>[it?.img,it?.fallbackImg,it?.remoteFallbackImg,it?.localImg]
  .filter((src,index,list)=>src&&list.indexOf(src)===index);

let imageDbPromise=null;
function openImageDb(){
  if(imageDbPromise)return imageDbPromise;
  imageDbPromise=new Promise((resolve,reject)=>{
    if(!globalThis.indexedDB)return reject(new Error('This browser does not provide IndexedDB'));
    const request=indexedDB.open('tierforge-images',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('images',{keyPath:'path'});
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error||new Error('Could not open browser image storage'));
  });
  return imageDbPromise;
}
async function browserImageRecord(ref){
  const path=decodeURIComponent(String(ref).slice(BROWSER_IMAGE_PREFIX.length));
  const db=await openImageDb();
  return new Promise((resolve,reject)=>{
    const request=db.transaction('images').objectStore('images').get(path);
    request.onsuccess=()=>resolve(request.result||null);
    request.onerror=()=>reject(request.error);
  });
}
async function browserImageUrl(ref){
  if(browserImageUrls.has(ref))return browserImageUrls.get(ref);
  const record=await browserImageRecord(ref);
  if(!record?.blob)return '';
  const url=URL.createObjectURL(record.blob); browserImageUrls.set(ref,url); return url;
}
function attachItemImage(img,it){
  const candidates=itemImageCandidates(it).flatMap(src=>isRemote(src)?[corsUrl(src),src]:[src]);
  let index=0;
  const next=async()=>{
    while(index<candidates.length){
      const candidate=candidates[index++];
      try{ const src=isBrowserImage(candidate)?await browserImageUrl(candidate):candidate;
        if(src){ img.style.display=''; img.src=src; return; } }
      catch(e){}
    }
    img.style.display='none'; img.parentNode?.classList.add('noimg');
  };
  img.onerror=next; next();
}

/* TierMaker's stock row palette, indexed by the colour number in templateCode */
const TM_COLORS=['#ff7f7f','#ffbf7f','#ffdf7f','#ffff7f','#bfff7f','#7fff7f','#7fffff','#7fbfff','#7f7fff','#ff7fff'];
const DEFAULT_TIERS=[['S','#ff7f7f'],['A','#ffbf7f'],['B','#ffdf7f'],['C','#ffff7f'],['D','#bfff7f'],['F','#7fff7f']];
const APP_PREFERENCES_KEY='tierforge:preferences';
const EXCLUDE_PREFERENCES_KEY='tierforge:excluded-words';
const LABEL_MODES=new Set(['find','show','hover']);
const CURSORS={
  ironclad:{name:'Ironclad',src:'assets/cursors/ironclad.png',hotspot:[0,0]},
  necrobinder:{name:'Necrobinder',src:'assets/cursors/necrobinder.png',hotspot:[0,0]},
  silent:{name:'Silent',src:'assets/cursors/silent.png',hotspot:[0,0]}
};
const DEFAULT_CURSOR_ICON='assets/cursors/default.png';
const cursorIconSources=new Map();
window.tierforgeCursor={current:storedCursor};

/* ============================ STATE ============================ */
let S=null, sel=new Set(), lastClicked=null, undoStack=[], compareSubBoardId=null, comparisonState=null,
  draggedSubBoardId=null;
let inspectorItemId=null;
let inspectorSubBoardId=null;
let drawingMode=null, drawingPointer=null, drawingRenderFrame=null;

function storedLabelMode(){
  try{
    const mode=JSON.parse(localStorage.getItem(APP_PREFERENCES_KEY)||'null')?.labels;
    return LABEL_MODES.has(mode)?mode:null;
  }catch(e){ return null; }
}
function storeLabelMode(mode){
  if(!LABEL_MODES.has(mode))return false;
  try{
    const preferences=JSON.parse(localStorage.getItem(APP_PREFERENCES_KEY)||'{}');
    localStorage.setItem(APP_PREFERENCES_KEY,JSON.stringify({...preferences,labels:mode}));
    return true;
  }catch(e){ return false; }
}
function storedCursor(){
  try{
    const cursor=JSON.parse(localStorage.getItem(APP_PREFERENCES_KEY)||'null')?.cursor;
    return CURSORS[cursor]?cursor:'';
  }catch(e){ return ''; }
}
function storeCursor(cursor){
  try{
    const preferences=JSON.parse(localStorage.getItem(APP_PREFERENCES_KEY)||'{}');
    localStorage.setItem(APP_PREFERENCES_KEY,JSON.stringify({...preferences,cursor}));
    return true;
  }catch(e){ return false; }
}
function cursorIconSource(cursor){
  return cursorIconSources.get(cursor||'system')||(CURSORS[cursor]?.src||DEFAULT_CURSOR_ICON);
}
async function trimCursorIcon(source){
  const image=await new Promise((resolve,reject)=>{
    const next=new Image(); next.onload=()=>resolve(next); next.onerror=reject; next.src=source;
  });
  const canvas=document.createElement('canvas'); canvas.width=image.naturalWidth; canvas.height=image.naturalHeight;
  const context=canvas.getContext('2d',{willReadFrequently:true}); context.drawImage(image,0,0);
  const {data}=context.getImageData(0,0,canvas.width,canvas.height);
  let left=canvas.width, top=canvas.height, right=-1, bottom=-1;
  for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++){
    if(data[(y*canvas.width+x)*4+3]===0)continue;
    left=Math.min(left,x); top=Math.min(top,y); right=Math.max(right,x); bottom=Math.max(bottom,y);
  }
  if(right<left)return source;
  const width=right-left+1, height=bottom-top+1;
  const cropped=document.createElement('canvas'); cropped.width=width; cropped.height=height;
  cropped.getContext('2d').drawImage(image,left,top,width,height,0,0,width,height);
  return cropped.toDataURL('image/png');
}
async function prepareCursorIcons(){
  const sources=[['system',DEFAULT_CURSOR_ICON],...Object.entries(CURSORS).map(([id,cursor])=>[id,cursor.src])];
  await Promise.all(sources.map(async([id,source])=>{
    try{ cursorIconSources.set(id,await trimCursorIcon(source)); }catch(e){}
  }));
  $$('.cursor-option').forEach(option=>{
    const image=option.querySelector('img'); if(image)image.src=cursorIconSource(option.dataset.cursor);
  });
  applyCursor(storedCursor());
}
function applyCursor(cursor,save=false){
  const choice=CURSORS[cursor], overlay=$('#customCursor'), pickerButton=$('#btnCursorPicker');
  document.body.classList.toggle('custom-cursor',!!choice);
  overlay.hidden=true; overlay.classList.remove('clicking');
  if(choice){
    const size=32;
    overlay.querySelector('img').src=choice.src;
    overlay.style.setProperty('--cursor-size',size+'px');
    overlay.style.setProperty('--cursor-hotspot-x',choice.hotspot[0]+'px');
    overlay.style.setProperty('--cursor-hotspot-y',choice.hotspot[1]+'px');
    pickerButton.replaceChildren(Object.assign(document.createElement('img'),{src:cursorIconSource(cursor),alt:''}));
    pickerButton.title=`Cursor: ${choice.name}`;
    pickerButton.setAttribute('aria-label',`Cursor: ${choice.name}`);
  }else{
    pickerButton.replaceChildren(Object.assign(document.createElement('img'),{src:cursorIconSource(''),alt:''}));
    pickerButton.title='Choose cursor';
    pickerButton.setAttribute('aria-label','Choose cursor');
  }
  $$('.cursor-option').forEach(button=>button.setAttribute('aria-checked',String(button.dataset.cursor===cursor)));
  if(save){ storeCursor(cursor); window.collaboration?.cursorChanged?.(cursor); }
}
function applyLabelPreference(){
  const boardMode=LABEL_MODES.has(S.opts?.labels)?S.opts.labels:'find';
  const storedMode=storedLabelMode(), mode=storedMode||boardMode;
  if(!storedMode)storeLabelMode(mode); // Migrate the current board's existing choice once.
  S.opts.labels=mode;
}

function blankState(){
  return {v:1,title:'Untitled Tier List',source:'',
    tiers:DEFAULT_TIERS.map(([l,c])=>({id:uid(),label:l,color:c,items:[]})),
    pool:[],items:{},opts:{labels:'find',drawColor:'#ff4d6d',drawWidth:6}};
}
function layoutFromState(){
  return {tiers:S.tiers.map(t=>({id:t.id,items:[...t.items]})),pool:[...S.pool]};
}
function activeSubBoard(){
  return S.subBoards?.find(b=>b.id===S.activeSubBoardId)||S.subBoards?.[0];
}
function storeActiveSubBoard(){
  const sub=activeSubBoard(); if(sub)sub.layout=layoutFromState();
}
function applySubBoardLayout(layout){
  const placements=new Map((layout?.tiers||[]).map(t=>[t.id,t.items||[]]));
  const seen=new Set();
  const valid=ids=>ids.filter(id=>S.items[id]&&!seen.has(id)&&(seen.add(id),true));
  S.tiers.forEach(t=>{ t.items=valid(placements.get(t.id)||[]); });
  S.pool=valid(layout?.pool||[]);
  Object.keys(S.items).forEach(id=>{ if(!seen.has(id))S.pool.push(id); });
}
function ensureSubBoards(){
  if(!Array.isArray(S.subBoards)||!S.subBoards.length){
    S.subBoards=[{id:uid(),name:'Main',layout:layoutFromState()}];
  }
  S.subBoards=S.subBoards.map((sub,i)=>({
    id:sub.id||uid(),name:String(sub.name||`Alternative ${i+1}`),layout:sub.layout||layoutFromState(),
    compareSubBoardId:sub.compareSubBoardId||null,
    itemNotes:Object.fromEntries(Object.entries(sub.itemNotes||{}).filter(([id,note])=>
      Object.hasOwn(S.items,id)&&typeof note==='string')),
    drawing:{strokes:Array.isArray(sub.drawing?.strokes)?sub.drawing.strokes.filter(stroke=>
      stroke&&Array.isArray(stroke.points)&&stroke.points.length):[]}
  }));
  S.subBoards.forEach(sub=>{
    if(sub.compareSubBoardId===sub.id||!S.subBoards.some(other=>other.id===sub.compareSubBoardId)){
      sub.compareSubBoardId=null;
    }
  });
  if(!S.subBoards.some(sub=>sub.id===S.activeSubBoardId))S.activeSubBoardId=S.subBoards[0].id;
}
function prepareState(){
  if(!S||!S.tiers)S=blankState();
  S.opts=Object.assign({labels:'find',drawColor:'#ff4d6d',drawWidth:6},S.opts||{}); delete S.opts.size;
  if(!/^#[0-9a-f]{6}$/i.test(S.opts.drawColor))S.opts.drawColor='#ff4d6d';
  S.opts.drawWidth=Math.max(2,Math.min(24,Number(S.opts.drawWidth)||6));
  ensureSubBoards(); compareSubBoardId=activeSubBoard().compareSubBoardId||null;
  applySubBoardLayout(activeSubBoard().layout);
  normalizeSameLevelGroups();
}
function normalizeSameLevelGroups(){
  const counts=new Map();
  S.tiers.forEach(tier=>{ if(typeof tier.sameLevelId==='string'&&tier.sameLevelId){
    counts.set(tier.sameLevelId,(counts.get(tier.sameLevelId)||0)+1);
  }else delete tier.sameLevelId; });
  S.tiers.forEach(tier=>{ if(tier.sameLevelId&&counts.get(tier.sameLevelId)<2)delete tier.sameLevelId; });
}
function sameLevelCount(tier){
  return tier.sameLevelId?S.tiers.filter(other=>other.sameLevelId===tier.sameLevelId).length:0;
}
function applyTitleWidth(){
  const width=Number(S.opts?.titleWidth);
  if(Number.isFinite(width)&&width>=220)document.documentElement.style.setProperty('--title-width',`${width}px`);
  else document.documentElement.style.removeProperty('--title-width');
}
function renderSubBoards(){
  const tabs=$('#subboardTabs'); if(!tabs)return;
  compareSubBoardId=activeSubBoard().compareSubBoardId||null;
  tabs.replaceChildren(...S.subBoards.map(sub=>{
    const tab=document.createElement('div');
    const isCompared=sub.id===S.activeSubBoardId&&compareSubBoardId;
    tab.className='subboard-tab'+(sub.id===S.activeSubBoardId?' active':'')+(isCompared?' comparing':'');
    tab.draggable=true; tab.dataset.subboardDrop=sub.id;
    const name=document.createElement('button');
    name.className='subboard-name'; name.dataset.subboard=sub.id; name.setAttribute('role','tab');
    name.setAttribute('aria-selected',String(sub.id===S.activeSubBoardId));
    name.title='Click to switch · Double-click to rename'; name.textContent=sub.name;
    const remove=document.createElement('button');
    remove.className='subboard-delete'; remove.dataset.deleteSubboard=sub.id;
    remove.title='Delete sub-board'; remove.setAttribute('aria-label',`Delete ${sub.name}`); remove.textContent='×';
    tab.append(name,remove);
    if(isCompared){
      const other=S.subBoards.find(item=>item.id===compareSubBoardId);
      const chip=document.createElement('button');
      chip.className='subboard-compare'; chip.dataset.clearComparison='1'; chip.type='button';
      chip.title='Click to stop comparing'; chip.setAttribute('aria-label',`Stop comparing with ${other.name}`);
      chip.textContent=other.name; tab.appendChild(chip);
    }
    tab.addEventListener('dragstart',e=>{
      draggedSubBoardId=sub.id;
      e.dataTransfer.effectAllowed='link'; e.dataTransfer.setData('text/plain',sub.id);
      tab.classList.add('dragging-tab');
    });
    tab.addEventListener('dragend',()=>{ draggedSubBoardId=null;
      $$('.compare-drop-over,.dragging-tab',tabs).forEach(node=>node.classList.remove('compare-drop-over','dragging-tab'));
    });
    tab.addEventListener('dragover',e=>{
      const source=draggedSubBoardId||e.dataTransfer.getData('text/plain');
      if(source&&source!==sub.id){ e.preventDefault(); e.dataTransfer.dropEffect='link'; tab.classList.add('compare-drop-over'); }
    });
    tab.addEventListener('dragleave',e=>{ if(!tab.contains(e.relatedTarget))tab.classList.remove('compare-drop-over'); });
    tab.addEventListener('drop',e=>{
      e.preventDefault(); tab.classList.remove('compare-drop-over');
      const source=draggedSubBoardId||e.dataTransfer.getData('text/plain');
      if(source&&source!==sub.id)compareSubBoards(sub.id,source);
    });
    return tab;
  }),Object.assign(document.createElement('button'),{
    className:'icon-button subboard-add',type:'button',title:'Add sub-board',ariaLabel:'Add sub-board',
    innerHTML:icon('plus')
  }));
}
function placementPositions(layout){
  const positions=new Map(), seen=new Set();
  const add=(id,tier,index)=>{
    if(S.items[id]&&!seen.has(id)){ seen.add(id); positions.set(id,{tier,index}); }
  };
  (layout?.tiers||[]).forEach((tier,tierIndex)=>(tier.items||[])
    .forEach((id,index)=>add(id,tierIndex,index)));
  (layout?.pool||[]).forEach((id,index)=>add(id,S.tiers.length,index));
  // An item omitted from an older layout is, like an item in its pool, unranked.
  Object.keys(S.items).forEach((id,index)=>{ if(!positions.has(id))positions.set(id,{tier:S.tiers.length,index}); });
  return positions;
}
function sharedPeerCrossings(id,current,target,currentPositions,targetPositions){
  let ahead=0, behind=0;
  currentPositions.forEach((peer,peerId)=>{
    if(peerId===id||peer.tier!==current.tier)return;
    const otherPeer=targetPositions.get(peerId);
    if(!otherPeer||otherPeer.tier!==target.tier)return;
    const peerWasBefore=peer.index<current.index;
    const peerIsBefore=otherPeer.index<target.index;
    if(peerWasBefore===peerIsBefore)return;
    if(peerWasBefore)ahead++;
    else behind++;
  });
  return {ahead,behind};
}
function comparisonFor(id){
  if(!compareSubBoardId)return null;
  const other=S.subBoards.find(sub=>sub.id===compareSubBoardId);
  if(!other)return null;
  if(!comparisonState||comparisonState.otherId!==other.id){
    comparisonState={otherId:other.id,current:placementPositions(layoutFromState()),target:placementPositions(other.layout)};
  }
  const current=comparisonState.current.get(id);
  const target=comparisonState.target.get(id);
  if(!current||!target)return null;
  const currentRanked=current.tier<S.tiers.length;
  const targetRanked=target.tier<S.tiers.length;
  // The pool is a categorical "unranked" state, not an extra tier. A move
  // into or out of it should not be reported as a numeric tier change.
  if(currentRanked!==targetRanked){
    return {rankStatusChange:targetRanked?'ranked':'unranked',other};
  }
  if(!currentRanked)return null;
  const tierPlaces=current.tier-target.tier;
  // Crossing tiers already has a vertical result. Comparing row indexes as
  // well would mix two different kinds of movement.
  if(tierPlaces)return {tierPlaces,positionPlaces:0,other};
  // Within a tier, count only shared peers whose ordering relative to this item
  // actually changed. Board-specific items do not create artificial shifts.
  const {ahead,behind}=sharedPeerCrossings(id,current,target,
    comparisonState.current,comparisonState.target);
  if(!ahead&&!behind)return null;
  if(ahead&&behind)return {tierPlaces:0,positionPlaces:0,movedAhead:ahead,movedBehind:behind,other};
  return {tierPlaces:0,positionPlaces:ahead||-behind,movedAhead:ahead,movedBehind:behind,other};
}
function snapshot(sharedNote){ storeActiveSubBoard(); undoStack.push({board:JSON.stringify(S),sharedNote});
  if(undoStack.length>40)undoStack.shift(); }
function undo(){ if(window.collaboration?.undo?.())return;
  if(!undoStack.length)return toast('Nothing to undo');
  const {board,sharedNote}=undoStack.pop();
  if(sharedNote&&readSharedNote(sharedNote.key)===sharedNote.after)writeSharedNote(sharedNote.key,sharedNote.before);
  S=JSON.parse(board); prepareState(); sel.clear(); persist();
  if(inspectorItemId&&S.items[inspectorItemId])openInsp(inspectorItemId);
  render(); toast('Undone'); }

/* ============================ ITEM NOTES ============================ */
const SHARED_NOTE_PREFIX='tierforge:item-note:';
const unsavedSharedNotes=new Map();
function sharedNoteKey(it){
  if(window.collaboration?.isActive?.())return null;
  const images=[it.src,it.fallbackImg,it.remoteFallbackImg,it.img,it.localImg];
  for(const image of images){
    if(!isRemote(image))continue;
    try{
      const url=new URL(image);
      url.hash='';
      if(url.hostname==='www.slaythespire.wiki.gg')url.hostname='slaythespire.wiki.gg';
      if(url.hostname==='slaythespire.wiki.gg')url.search='';
      return SHARED_NOTE_PREFIX+'url:'+url.href;
    }catch(e){}
  }
  const path=images.find(value=>/^\.?\/?Images\//i.test(value||'')||isBrowserImage(value));
  return SHARED_NOTE_PREFIX+(path?'image:'+path.replace(/^\.?\//,''):'id:'+it.id);
}
function readSharedNote(key){
  if(!key)return null;
  if(unsavedSharedNotes.has(key))return unsavedSharedNotes.get(key);
  try{ return localStorage.getItem(key); }
  catch(e){ return null; }
}
function writeSharedNote(key,note){
  try{
    if(note===null)localStorage.removeItem(key);
    else localStorage.setItem(key,note);
    unsavedSharedNotes.delete(key);
  }catch(e){
    unsavedSharedNotes.set(key,note);
    toast('Shared notes could only be saved for this browser session');
  }
}
function sharedNotes(it){ return readSharedNote(sharedNoteKey(it))??it.notes??''; }
function localNotes(it){
  const notes=activeSubBoard()?.itemNotes;
  return notes&&Object.hasOwn(notes,it.id)?notes[it.id]:undefined;
}
function itemNotes(it){ return localNotes(it)??sharedNotes(it); }
function boardWithSharedNotes(){
  const items=Object.fromEntries(Object.entries(S.items).map(([id,it])=>[id,{...it,notes:sharedNotes(it)}]));
  return {...S,items};
}
window.addEventListener('storage',event=>{
  if(!S||window.collaboration?.isActive?.())return;
  if(event.key!==null&&!event.key.startsWith(SHARED_NOTE_PREFIX))return;
  const it=inspectorItemId&&S.items[inspectorItemId];
  if(it&&(event.key===null||event.key===sharedNoteKey(it))&&localNotes(it)===undefined){
    const notes=$('#i-notes');
    if($('#i-share-notes').getAttribute('aria-pressed')==='true'&&notes.value===notes.defaultValue){
      notes.defaultValue=notes.value=sharedNotes(it);
    }
  }
  render();
});

/* list helpers -------------------------------------------------- */
const listOf=ref=> ref==='pool' ? S.pool : (S.tiers.find(t=>t.id===ref)||{items:[]}).items;
function removeIds(ids){ const set=new Set(ids);
  S.pool=S.pool.filter(i=>!set.has(i));
  S.tiers.forEach(t=>t.items=t.items.filter(i=>!set.has(i))); }
function completeLayout(layout){
  const placements=new Map((layout?.tiers||[]).map(t=>[t.id,t.items||[]]));
  const seen=new Set();
  const valid=ids=>(ids||[]).filter(id=>S.items[id]&&!seen.has(id)&&(seen.add(id),true));
  const complete={tiers:S.tiers.map(t=>({id:t.id,items:valid(placements.get(t.id))})),
    pool:valid(layout?.pool)};
  Object.keys(S.items).forEach(id=>{ if(!seen.has(id))complete.pool.push(id); });
  return complete;
}
function moveToDestinationInLayout(layout,ids,ref,beforeId){
  const lists=[...(layout.tiers||[]).map(t=>t.items),layout.pool];
  const destination=ref==='pool'?layout.pool:layout.tiers.find(t=>t.id===ref)?.items;
  if(!destination)return false;
  const moving=new Set(ids);
  lists.forEach(list=>{ for(let i=list.length-1;i>=0;i--)if(moving.has(list[i]))list.splice(i,1); });
  const at=beforeId&&!moving.has(beforeId)?destination.indexOf(beforeId):-1;
  destination.splice(at<0?destination.length:at,0,...ids);
  return true;
}
function moveItems(ids,ref,beforeId,syncSubBoards=false){
  ids=ids.filter(i=>S.items[i]); if(!ids.length)return;
  snapshot();
  if(syncSubBoards){
    let synced=0;
    S.subBoards.forEach(sub=>{
      sub.layout=completeLayout(sub.layout);
      if(moveToDestinationInLayout(sub.layout,ids,ref,beforeId))synced++;
    });
    applySubBoardLayout(activeSubBoard().layout);
    persist(); render();
    toast(`Moved on ${synced} sub-board${synced===1?'':'s'}`);
    return;
  }
  removeIds(ids);
  const L=listOf(ref); let at=beforeId?L.indexOf(beforeId):-1;
  if(at<0)at=L.length; L.splice(at,0,...ids); persist(); render();
}
function tierOf(id){ const t=S.tiers.find(t=>t.items.includes(id)); return t?t.label:''; }

/* ============================ SEARCH ============================ */
function parseQuery(q){
  const terms=[]; const re=/(-?)(?:(\w+):)?(?:"([^"]*)"|(\S+))/g; let m;
  while((m=re.exec(q))){ const val=(m[3]??m[4]??'').toLowerCase(); if(!val)continue;
    terms.push({neg:m[1]==='-',field:(m[2]||'').toLowerCase(),val}); }
  return terms;
}
function haystack(it){
  const notes=itemNotes(it);
  return {any:[it.name,(it.tags||[]).join(' '),it.description||'',notes,tierOf(it.id)].join(' ').toLowerCase(),
    name:(it.name||'').toLowerCase(), tag:(it.tags||[]).join(' ').toLowerCase(),
    description:(it.description||'').toLowerCase(), desc:(it.description||'').toLowerCase(),
    note:notes.toLowerCase(), tier:tierOf(it.id).toLowerCase()};
}
function matches(h,terms){
  return terms.every(t=>{ const f=(t.field&&h[t.field]!==undefined)?h[t.field]:h.any;
    const hit=f.includes(t.val); return t.neg?!hit:hit; });
}
function applyFilter(){
  if(!S)return;
  const q=$('#q').value.trim(), terms=parseQuery(q);
  const excluded=exclusionsEnabled?excludeWords.value.toLowerCase().split(',').map(word=>word.trim()).filter(Boolean):[];
  let hits=0, hidden=0, selectionChanged=false;
  $$('.drop > .item').forEach(el=>{
    const id=el.dataset.id, it=S.items[id]; if(!it)return;
    const fields=terms.length||excluded.length?haystack(it):null;
    el.hidden=excluded.length>0&&[fields.name,fields.tag,fields.description,fields.note]
      .some(text=>excluded.some(word=>text.includes(word)));
    if(el.hidden){
      hidden++;
      selectionChanged=sel.delete(id)||selectionChanged;
      if(lastClicked===id)lastClicked=null;
    }
    const ok=!el.hidden&&(!terms.length||matches(fields,terms));
    if(ok)hits++;
    el.classList.toggle('dim',!!q&&!ok); el.classList.toggle('hit',!!q&&ok);
  });
  if(selectionChanged)syncSel();
  const counts=[];
  if(q)counts.push(`${hits} match${hits===1?'':'es'}`);
  if(excluded.length)counts.push(`${hidden} hidden`);
  $('#qcount').textContent=counts.join(' · ');
  $('#btnClearSearch').hidden=!q;
}

/* ============================ RENDER ============================ */
function itemNode(id){
  const it=S.items[id]; if(!it)return document.createComment('missing');
  const el=document.createElement('div');
  const comparison=comparisonFor(id);
  const notes=itemNotes(it);
  el.className='item'+(sel.has(id)?' sel':'')+(notes?' hasnote':'')+(comparison?' compared':'');
  el.dataset.id=id; el.draggable=false;
  const tierShift=Math.abs(comparison?.tierPlaces||0), positionShift=Math.abs(comparison?.positionPlaces||0);
  const reorderedAhead=comparison?.movedAhead&&comparison?.movedBehind?comparison.movedAhead:0;
  const reorderedBehind=reorderedAhead?comparison.movedBehind:0;
  const reorderedShift=reorderedAhead+reorderedBehind;
  const statusChange=comparison?.rankStatusChange||null;
  const tierDirection=comparison?.tierPlaces>0?'up':'down';
  const positionDirection=comparison?.positionPlaces>0?'left':'right';
  const statusDirection=statusChange==='ranked'?'up':'down';
  const changes=[];
  if(statusChange)changes.push(statusChange==='ranked'
    ?`${comparison.other.name} ranks this item`
    :`Unranked on ${comparison.other.name}`);
  if(tierShift)changes.push(`${comparison.other.name} ranks this ${tierShift} tier${tierShift===1?'':'s'} ${tierDirection==='up'?'higher':'lower'}`);
  if(reorderedShift)changes.push(`${comparison.other.name} moves this ahead of ${reorderedAhead} shared item${reorderedAhead===1?'':'s'} and behind ${reorderedBehind} shared item${reorderedBehind===1?'':'s'}`);
  else if(positionShift)changes.push(`${comparison.other.name} moves this ${positionDirection==='left'?'ahead of':'behind'} ${positionShift} shared item${positionShift===1?'':'s'}`);
  el.title=it.name+(it.description?'\n'+it.description:'')+(notes?'\n'+notes:'')+
    (changes.length?`\n${changes.join('\n')}`:'');
  const meta=[(it.tags||[]).join(', '),it.description||'',notes].filter(Boolean).join(' · ');
  const hasImage=itemImageCandidates(it).length>0;
  el.innerHTML=(hasImage?`<img alt="${esc(it.name)}" loading="lazy">`:'')
    +`<span class="badge">●</span>`
    +(statusChange?`<span class="rank-shift vertical status ${statusDirection}" aria-label="${esc(changes[0])}">${movementArrow(statusDirection)}<b>${statusChange==='ranked'?'R':'U'}</b></span>`:'')
    +(tierShift?`<span class="rank-shift vertical ${tierDirection}" aria-label="${esc(changes[0])}">${movementArrow(tierDirection)}<b>${tierShift}</b></span>`:'')
    +(reorderedShift?`<span class="rank-shift horizontal reordered" aria-label="${esc(changes[changes.length-1])}"><b>↔${reorderedShift}</b></span>`:'')
    +(positionShift?`<span class="rank-shift horizontal ${positionDirection}" aria-label="${esc(changes[changes.length-1])}">${movementArrow(positionDirection)}<b>${positionShift}</b></span>`:'')
    +`<span class="cap">${esc(it.name)}${meta?`<span class="meta"> — ${esc(meta)}</span>`:''}</span>`;
  if(hasImage)attachItemImage(el.querySelector('img'),it);
  else{
    el.classList.add('missing-image');
    el.insertAdjacentHTML('afterbegin',`<span class="missing-image-mark" aria-hidden="true">?</span>`);
  }
  return el;
}
function fillDrop(node,ids){ const f=document.createDocumentFragment();
  ids.forEach(id=>f.appendChild(itemNode(id))); node.replaceChildren(f); }

/* Linked (same-level) tiers show a bracket hugging the label column instead of
   a persistent link icon — the icon itself only appears on hover of the seam
   between two tiers, to toggle the link. */
function renderTierBrackets(){
  const board=$('#board'), canvas=$('#canvas');
  $$('#canvas>.tier-link-bracket').forEach(el=>el.remove());
  const rows=$$('.tier',board);
  let i=0;
  while(i<rows.length){
    const groupId=rows[i].dataset.tier && S.tiers.find(t=>t.id===rows[i].dataset.tier)?.sameLevelId;
    if(!groupId){ i++; continue; }
    let j=i;
    while(j+1<rows.length && S.tiers.find(t=>t.id===rows[j+1].dataset.tier)?.sameLevelId===groupId)j++;
    const first=rows[i], last=rows[j];
    const bracket=document.createElement('div');
    bracket.className='tier-link-bracket';
    bracket.dataset.group=groupId;
    // The board clips its own overflow, so brackets hang off the canvas instead
    // and are placed against the board's outer edge.
    bracket.style.left=(board.offsetLeft-5)+'px';
    bracket.style.top=(board.offsetTop+first.offsetTop+6)+'px';
    bracket.style.height=(last.offsetTop+last.offsetHeight-first.offsetTop-12)+'px';
    canvas.appendChild(bracket);
    i=j+1;
  }
}
window.addEventListener('resize',()=>{ if($('#board').isConnected)renderTierBrackets(); });

function render(){
  ensureSubBoards(); applyLabelPreference(); renderSubBoards(); comparisonState=null;
  if(inspectorItemId){
    if(!S.items[inspectorItemId])closeInsp();
    else if(inspectorSubBoardId!==S.activeSubBoardId)openInsp(inspectorItemId);
  }
  document.body.classList.remove('lab-find','lab-show','lab-hover');
  document.body.classList.add('lab-'+S.opts.labels);
  applyTitleWidth();
  $('#title').value=S.title; $('#labmode').value=S.opts.labels;
  $('#drawColor').value=S.opts.drawColor; $('#drawWidth').value=String(S.opts.drawWidth);

  const board=$('#board'); board.replaceChildren();
  S.tiers.forEach((t,i)=>{
    const linkedCount=sameLevelCount(t);
    const row=document.createElement('div'); row.className='tier'+(linkedCount?' same-level':''); row.dataset.tier=t.id;
    row.innerHTML=`
      <div class="tlabel" style="background:${esc(t.color)}" title="Drag to reposition this tier; double-click its name to edit">
        ${i<9?`<span class="hot">${i+1}</span>`:''}
        <div class="txt" spellcheck="false">${esc(t.label)}</div>
        <div class="cnt">${t.items.length}</div>
        <div class="tools">
          <button class="icon-button" data-act="color" title="Change colour" aria-label="Change colour">${icon('palette')}</button>
          <button class="icon-button" data-act="up" title="Move tier up" aria-label="Move tier up">${icon('chevron-up')}</button>
          <button class="icon-button" data-act="down" title="Move tier down" aria-label="Move tier down">${icon('chevron-down')}</button>
          <button class="icon-button" data-act="clear" title="Empty this tier" aria-label="Empty this tier">${icon('archive-down')}</button>
          <button class="icon-button danger" data-act="del" title="Delete tier" aria-label="Delete tier">${icon('trash')}</button>
        </div>
      </div>
      <div class="drop" data-list="${t.id}"></div>`;
    fillDrop($('.drop',row),t.items); board.appendChild(row);
    const next=S.tiers[i+1];
    if(next){
      const linked=t.sameLevelId&&t.sameLevelId===next.sameLevelId;
      const slot=document.createElement('div'); slot.className='tier-link-slot'+(linked?' linked':'');
      slot.innerHTML=`<button class="tier-link-button" data-link-between="${t.id}" data-link-next="${next.id}"
        title="${linked?'Separate these tiers':'Link these tiers at the same level'}" aria-label="${linked?'Separate these tiers':'Link these tiers at the same level'}">${icon(linked?'link-off':'link')}</button>`;
      board.appendChild(slot);
    }
  });
  const tierActions=document.createElement('div');
  tierActions.className='tier-actions';
  tierActions.innerHTML='<button id="btnAddTier" class="add-tier">+ Add tier</button>'
    +'<button id="btnRegenerateTierColors" class="add-tier icon-button" title="Generate a new tier color palette" aria-label="Generate a new tier color palette">'
    +icon('palette')+'</button>';
  board.appendChild(tierActions);
  fillDrop($('#pool'),S.pool);
  $('#poolcount').textContent=`${S.pool.length} item${S.pool.length===1?'':'s'}`;
  const total=Object.keys(S.items).length;
  $('#stat').textContent=`${total} items · ${S.tiers.length} tiers · ${total-S.pool.length} ranked`;
  $('#selinfo').textContent=sel.size?`${sel.size} selected`:'';
  applyFilter();
  renderTierBrackets();
  scheduleDrawingRender();
  window.collaboration?.afterRender?.();
}

/* ============================ SELECTION ============================ */
function setSel(ids){ sel=new Set(ids); syncSel(); }
function syncSel(){ $$('.item').forEach(e=>e.classList.toggle('sel',sel.has(e.dataset.id)));
  $('#selinfo').textContent=sel.size?`${sel.size} selected`:'';
  window.collaboration?.selectionChanged?.(); }
function flatOrder(){ return [...S.tiers.flatMap(t=>t.items),...S.pool]; }

/* ============================ EVENTS: board ============================ */
document.addEventListener('click',e=>{
  if(e.target.closest('#btnAddTier')){ addTier(); return; }
  if(e.target.closest('#btnRegenerateTierColors')){ regenerateTierColors(); return; }
  const levelLink=e.target.closest('[data-link-between]');
  if(levelLink){ toggleSameLevelPair(levelLink.dataset.linkBetween,levelLink.dataset.linkNext); return; }
  const tool=e.target.closest('.tools button');
  if(tool){ const tid=tool.closest('.tier').dataset.tier; tierAction(tid,tool.dataset.act); return; }
  const it=e.target.closest('.item');
  if(it){ const id=it.dataset.id;
    if(e.shiftKey&&lastClicked){ const ord=$$('.drop > .item:not([hidden])').map(item=>item.dataset.id);
      const a=ord.indexOf(lastClicked),b=ord.indexOf(id);
      if(a>=0&&b>=0) ord.slice(Math.min(a,b),Math.max(a,b)+1).forEach(x=>sel.add(x)); }
    else if(e.ctrlKey||e.metaKey){ sel.has(id)?sel.delete(id):sel.add(id); lastClicked=id; }
    else { const only=sel.size===1&&sel.has(id); sel.clear(); if(!only)sel.add(id); lastClicked=id; }
    syncSel();
    if($('#insp').classList.contains('on'))openInsp(id);
    return; }
  if(!e.target.closest('#insp')&&!e.target.closest('header')&&!e.target.closest('dialog')){
    if(e.target.closest('main')&&!e.target.closest('.tlabel')){ sel.clear(); syncSel(); closeInsp(); } }
});
document.addEventListener('dblclick',e=>{ const tierText=e.target.closest('.tlabel .txt');
  if(tierText){
    e.preventDefault(); tierText.contentEditable='plaintext-only'; tierText.focus();
    const selection=window.getSelection(), range=document.createRange();
    range.selectNodeContents(tierText); selection?.removeAllRanges(); selection?.addRange(range);
    return;
  }
  const tab=e.target.closest('[data-subboard]');
  if(tab){ startInlineSubBoardRename(tab); return; }
  const it=e.target.closest('.item'); if(it)openInsp(it.dataset.id); });

function tierAction(tid,act){
  const i=S.tiers.findIndex(t=>t.id===tid), t=S.tiers[i]; if(!t)return;
  snapshot();
  if(act==='del'){ S.pool.push(...t.items); S.tiers.splice(i,1); }
  else if(act==='clear'){ S.pool.push(...t.items); t.items=[]; }
  else if(act==='up'&&i>0){ S.tiers.splice(i-1,0,S.tiers.splice(i,1)[0]); }
  else if(act==='down'&&i<S.tiers.length-1){ S.tiers.splice(i+1,0,S.tiers.splice(i,1)[0]); }
  else if(act==='color'){ const inp=document.createElement('input'); inp.type='color'; inp.value=t.color;
    inp.oninput=()=>{ t.color=inp.value; $(`.tier[data-tier="${tid}"] .tlabel`).style.background=inp.value; };
    inp.onchange=()=>{ persist(); }; inp.click(); return; }
  normalizeSameLevelGroups(); persist(); render();
}
function toggleSameLevelPair(firstId,secondId){
  const firstIndex=S.tiers.findIndex(t=>t.id===firstId), secondIndex=S.tiers.findIndex(t=>t.id===secondId);
  const first=S.tiers[firstIndex], second=S.tiers[secondIndex];
  if(!first||!second||secondIndex!==firstIndex+1)return;
  snapshot();
  if(first.sameLevelId&&first.sameLevelId===second.sameLevelId){
    const group=first.sameLevelId, splitId=`level-${uid()}`;
    for(let i=secondIndex;i<S.tiers.length&&S.tiers[i].sameLevelId===group;i++)S.tiers[i].sameLevelId=splitId;
    normalizeSameLevelGroups(); persist(); render(); toast('Tiers separated into different levels');
    return;
  }
  const groupId=first.sameLevelId||second.sameLevelId||`level-${uid()}`;
  const otherGroup=first.sameLevelId&&second.sameLevelId&&first.sameLevelId!==second.sameLevelId
    ? second.sameLevelId:null;
  first.sameLevelId=groupId; second.sameLevelId=groupId;
  if(otherGroup)S.tiers.forEach(tier=>{ if(tier.sameLevelId===otherGroup)tier.sameLevelId=groupId; });
  normalizeSameLevelGroups(); persist(); render(); toast('Tiers linked at the same level');
}
document.addEventListener('input',e=>{ if(e.target.classList.contains('txt')){
  const tid=e.target.closest('.tier').dataset.tier;
  const t=S.tiers.find(t=>t.id===tid); if(t){ t.label=e.target.textContent.trim(); persist(); } }});
document.addEventListener('focusout',e=>{ if(e.target.classList.contains('txt'))e.target.contentEditable='false'; });

/* ============================ DRAG & DROP ============================ */
let dragIds=[], dragPreview=null, dropPlaceholders=[], dragBeforeId=null, dragTarget=null,
  heldItemPress=null, dragClientX=0, dragClientY=0, suppressItemClick=false,
  cancelledItemDrag=false, heldTierPress=null, draggedTierIds=[], tierPlaceholder=null,
  tierPreview=null, tierClientX=0, tierClientY=0;
const SNAP_HOLD_RATIO=.18;
const DRAG_START_DISTANCE=4;

function beginDragPreview(item,e,count){
  const rect=item.getBoundingClientRect(), baseWidth=item.offsetWidth||TILE_SIZE;
  dragPreview=item.cloneNode(true);
  dragPreview.className='item drag-preview';
  dragPreview.setAttribute('aria-hidden','true');
  dragPreview.removeAttribute('draggable');
  dragPreview.removeAttribute('data-id');
  dragPreview.style.width=rect.width+'px'; dragPreview.style.height=rect.height+'px';
  dragPreview.style.setProperty('--drag-scale',rect.width/baseWidth);
  dragPreview.dataset.count=count>1?String(count):'';
  dragPreview._offsetX=Math.max(0,Math.min(rect.width,e.clientX-rect.left));
  dragPreview._offsetY=Math.max(0,Math.min(rect.height,e.clientY-rect.top));
  document.body.appendChild(dragPreview); moveDragPreview(e.clientX,e.clientY);
}
function moveDragPreview(x,y){
  if(!dragPreview||(!x&&!y))return;
  dragPreview.style.left=(x-dragPreview._offsetX)+'px';
  dragPreview.style.top=(y-dragPreview._offsetY)+'px';
}
function clearDrag(){
  dragIds=[]; dragBeforeId=null; dragTarget=null; dragPreview?.remove(); dragPreview=null;
  dropPlaceholders.forEach(slot=>slot.remove()); dropPlaceholders=[];
  document.body.classList.remove('card-dragging');
  $$('.dragging').forEach(el=>el.classList.remove('dragging'));
  $$('.drop.over').forEach(el=>el.classList.remove('over'));
}
function cancelItemDrag(){
  if(!dragIds.length)return false;
  heldItemPress=null; cancelledItemDrag=true; suppressItemClick=true; clearDrag();
  return true;
}

/* Find a position in a wrapped flex grid. Horizontal position chooses a slot in
   the nearest visual row; passing the final tile advances to the next row. */
function placementAt(cont,x,y){
  const entries=$$('.item:not([hidden]):not(.dragging)',cont)
    .map(el=>({el,rect:el.getBoundingClientRect()}));
  if(!entries.length)return {beforeId:null,anchor:null,empty:true};
  const rows=[];
  for(const entry of entries){
    let row=rows.at(-1);
    if(!row||Math.abs(entry.rect.top-row.top)>Math.max(4,entry.rect.height*.25)){
      row={top:entry.rect.top,bottom:entry.rect.bottom,items:[]}; rows.push(row);
    }
    row.items.push(entry); row.top=Math.min(row.top,entry.rect.top);
    row.bottom=Math.max(row.bottom,entry.rect.bottom);
  }
  if(y>rows.at(-1).bottom)return {beforeId:null,anchor:entries.at(-1),empty:false};
  let rowIndex=0, best=Infinity;
  rows.forEach((row,i)=>{ const distance=y<row.top?row.top-y:y>row.bottom?y-row.bottom:0;
    if(distance<best){best=distance;rowIndex=i;} });
  const row=rows[rowIndex];
  const before=row.items.find(entry=>x<entry.rect.left+entry.rect.width/2);
  if(before)return {beforeId:before.el.dataset.id,anchor:before,empty:false};
  const next=rows[rowIndex+1]?.items[0];
  return next?{beforeId:next.el.dataset.id,anchor:next,empty:false}
    :{beforeId:null,anchor:row.items.at(-1),empty:false};
}
function ensureDropPlaceholders(){
  if(dropPlaceholders.length)return;
  dropPlaceholders=dragIds.map(()=>{ const slot=document.createElement('div');
    slot.className='drop-placeholder'; slot.setAttribute('aria-hidden','true'); return slot; });
}
function seedDropPlaceholders(item,selected){
  ensureDropPlaceholders();
  const source=item.closest('.drop'), sourceItems=$$('.item:not([hidden])',source);
  const next=sourceItems.slice(sourceItems.indexOf(item)+1)
    .find(el=>!selected.has(el.dataset.id));
  dragBeforeId=next?.dataset.id||null; dragTarget=source;
  dragIds.forEach((id,index)=>{
    const sourceItem=$$('.item').find(el=>el.dataset.id===id);
    if(sourceItem)sourceItem.before(dropPlaceholders[index]);
  });
}
function pointerInHeldSlot(cont,x,y){
  if(dragTarget!==cont)return false;
  return dropPlaceholders.some(slot=>{ if(slot.parentElement!==cont)return false;
    const rect=slot.getBoundingClientRect();
    const margin=Math.min(rect.width,rect.height)*SNAP_HOLD_RATIO;
    return x>=rect.left-margin&&x<=rect.right+margin&&y>=rect.top-margin&&y<=rect.bottom+margin;
  });
}
function placeDropPlaceholders(cont,placement){
  ensureDropPlaceholders();
  if(placement.empty||!placement.beforeId) cont.append(...dropPlaceholders);
  else placement.anchor.el.before(...dropPlaceholders);
}

function beginItemDrag(item,startX,startY,x,y){
  const id=item.dataset.id;
  if(!sel.has(id)){sel.clear();sel.add(id);syncSel();}
  const selected=new Set(sel);
  dragIds=flatOrder().filter(itemId=>selected.has(itemId));
  beginDragPreview(item,{clientX:startX,clientY:startY},dragIds.length);
  moveDragPreview(x,y); document.body.classList.add('card-dragging');
  requestAnimationFrame(()=>{
    seedDropPlaceholders(item,selected);
    dragIds.forEach(itemId=>$(`.item[data-id="${itemId}"]`)?.classList.add('dragging'));
    updateHeldItemDrag(x,y);
  });
}
function dropAtPoint(x,y,ctrlKey=false,metaKey=false){
  const d=document.elementFromPoint(x,y)?.closest('.drop');
  if(!d||!dragIds.length){ clearDrag(); return; }
  const ids=[...dragIds], destination=d.dataset.list;
  const beforeId=placementAt(d,x,y).beforeId;
  const syncSubBoards=ctrlKey||metaKey;
  clearDrag(); moveItems(ids,destination,beforeId,syncSubBoards);
}
function updateHeldItemDrag(x=dragClientX,y=dragClientY){
  if(!dragIds.length)return;
  dragClientX=x; dragClientY=y; moveDragPreview(x,y);
  const d=document.elementFromPoint(x,y)?.closest('.drop');
  if(!d){ $$('.drop.over').forEach(el=>el.classList.remove('over')); return; }
  $$('.drop.over').forEach(el=>el!==d&&el.classList.remove('over')); d.classList.add('over');
  if(pointerInHeldSlot(d,x,y))return;
  const placement=placementAt(d,x,y);
  dragBeforeId=placement.beforeId; dragTarget=d; placeDropPlaceholders(d,placement);
}

// Item dragging stays in normal mouse mode so wheel zoom and a chorded middle
// button remain available while the primary button continues to hold the item.
document.addEventListener('mousedown',e=>{
  if(e.button!==0)return;
  const item=e.target.closest('.item');
  if(item)heldItemPress={item,startX:e.clientX,startY:e.clientY};
});
window.addEventListener('mousemove',e=>{
  if(!heldItemPress)return;
  if(!(e.buttons&1)){ heldItemPress=null; if(dragIds.length)clearDrag(); return; }
  if(!dragIds.length&&Math.hypot(e.clientX-heldItemPress.startX,e.clientY-heldItemPress.startY)>=DRAG_START_DISTANCE){
    beginItemDrag(heldItemPress.item,heldItemPress.startX,heldItemPress.startY,e.clientX,e.clientY);
  }else if(dragIds.length)updateHeldItemDrag(e.clientX,e.clientY);
});
window.addEventListener('mouseup',e=>{
  if(e.button!==0)return;
  if(cancelledItemDrag){ cancelledItemDrag=false; e.preventDefault();
    setTimeout(()=>{ suppressItemClick=false; },0); return; }
  if(!heldItemPress)return;
  const wasDragging=!!dragIds.length;
  heldItemPress=null;
  if(wasDragging){ e.preventDefault(); suppressItemClick=true;
    dropAtPoint(e.clientX,e.clientY,e.ctrlKey,e.metaKey);
    setTimeout(()=>{ suppressItemClick=false; },0); }
});
window.addEventListener('blur',()=>{ heldItemPress=null; cancelledItemDrag=false; suppressItemClick=false;
  if(dragIds.length)clearDrag();
  if(heldTierPress)clearTierDrag(); });
document.addEventListener('click',e=>{
  if(!suppressItemClick)return;
  suppressItemClick=false; e.preventDefault(); e.stopImmediatePropagation();
},true);

/* Tier rows use the label as their drag handle. Keeping this separate from item
   dragging preserves multi-select item moves and lets the editable label work
   normally when it is clicked. */
function clearTierDrag(){
  heldTierPress=null; draggedTierIds=[];
  tierPlaceholder?.remove(); tierPlaceholder=null;
  tierPreview?.remove(); tierPreview=null;
  document.body.classList.remove('tier-dragging');
  $$('.tier.dragging-tier').forEach(row=>row.classList.remove('dragging-tier'));
  $$('.tier-drag-hidden').forEach(el=>el.classList.remove('tier-drag-hidden'));
}
/* Lift the row out of the board the way a dragged card leaves its slot: a fixed
   clone follows the cursor while a placeholder of the same height keeps the
   remaining tiers cascading around the spot the row would land in. A linked
   group's bracket travels along in the clone, and the real one hides for the
   duration so it doesn't look left behind. */
function beginTierPreview(rows,startX,startY,groupId){
  const first=rows[0], firstRect=first.getBoundingClientRect();
  const layoutWidth=first.offsetWidth||firstRect.width;
  tierPreview=document.createElement('div');
  tierPreview.className='tier-drag-preview';
  tierPreview.setAttribute('aria-hidden','true');
  tierPreview.style.width=layoutWidth+'px';
  tierPreview.style.setProperty('--tier-drag-scale',firstRect.width/layoutWidth);
  const last=rows.at(-1);
  const clonedRows=[];
  let node=first;
  while(node){
    const clone=node.cloneNode(true);
    if(clone.classList.contains('tier')){ clone.classList.remove('dragging-tier'); clonedRows.push(clone); }
    $$('[contenteditable]',clone).forEach(n=>n.removeAttribute('contenteditable'));
    tierPreview.appendChild(clone);
    if(node===last)break;
    node=node.nextElementSibling;
  }
  tierPreview._offsetX=startX-firstRect.left;
  tierPreview._offsetY=startY-firstRect.top;
  document.body.appendChild(tierPreview);
  if(groupId&&clonedRows.length>1){
    const bracket=document.createElement('div');
    bracket.className='tier-link-bracket';
    const firstClone=clonedRows[0], lastClone=clonedRows.at(-1);
    bracket.style.top=(firstClone.offsetTop+6)+'px';
    bracket.style.height=(lastClone.offsetTop+lastClone.offsetHeight-firstClone.offsetTop-12)+'px';
    tierPreview.appendChild(bracket);
    $(`#canvas>.tier-link-bracket[data-group="${groupId}"]`)?.classList.add('tier-drag-hidden');
  }
  moveTierPreview(startX,startY);
}
function moveTierPreview(x,y){
  if(!tierPreview)return;
  tierPreview.style.left=(x-tierPreview._offsetX)+'px';
  tierPreview.style.top=(y-tierPreview._offsetY)+'px';
}
function makeTierPlaceholder(rows){
  let height=0, node=rows[0];
  const last=rows.at(-1);
  while(node){ height+=node.offsetHeight; if(node===last)break; node=node.nextElementSibling; }
  tierPlaceholder=document.createElement('div');
  tierPlaceholder.className='tier-placeholder';
  tierPlaceholder.setAttribute('aria-hidden','true');
  tierPlaceholder.style.height=height+'px';
}
/* Link slots inside the lifted block travel with it. Of the two slots bordering
   the block only one is spare, so the rows closing the gap keep a separator. */
function hideDraggedTiers(rows){
  const first=rows[0], last=rows.at(-1);
  const isSlot=node=>!!node&&node.classList.contains('tier-link-slot');
  const before=isSlot(first.previousElementSibling)?first.previousElementSibling:null;
  const after=isSlot(last.nextElementSibling)?last.nextElementSibling:null;
  let node=first;
  while(node&&node!==last){
    node=node.nextElementSibling;
    if(node&&node!==last&&isSlot(node))node.classList.add('tier-drag-hidden');
  }
  (before||after)?.classList.add('tier-drag-hidden');
  rows.forEach(row=>row.classList.add('dragging-tier'));
}
function beginTierDrag(startX,startY,x,y){
  const tier=S.tiers.find(t=>t.id===heldTierPress.id);
  const groupId=tier?.sameLevelId||null;
  draggedTierIds=groupId
    ? S.tiers.filter(other=>other.sameLevelId===groupId).map(other=>other.id)
    : [heldTierPress.id];
  const rows=$$('.tier',$('#board')).filter(row=>draggedTierIds.includes(row.dataset.tier));
  if(!rows.length){ clearTierDrag(); return; }
  beginTierPreview(rows,startX,startY,groupId);
  makeTierPlaceholder(rows);
  rows[0].before(tierPlaceholder);
  hideDraggedTiers(rows);
  document.body.classList.add('tier-dragging');
  updateTierDrag(x,y);
}
function updateTierDrag(x=tierClientX,y=tierClientY){
  if(!draggedTierIds.length)return;
  tierClientX=x; tierClientY=y; moveTierPreview(x,y);
  if(tierPlaceholder?.parentElement){
    const rect=tierPlaceholder.getBoundingClientRect();
    const margin=rect.height*SNAP_HOLD_RATIO;
    if(y>=rect.top-margin&&y<=rect.bottom+margin)return;
  }
  const board=$('#board');
  const rows=$$('.tier',board).filter(row=>!row.classList.contains('dragging-tier'));
  const before=rows.find(row=>{
    const rect=row.getBoundingClientRect();
    return y<rect.top+rect.height/2;
  });
  if(before)before.before(tierPlaceholder);
  else $('.tier-actions',board).before(tierPlaceholder);
}
function dropTier(){
  if(!draggedTierIds.length)return;
  let beforeId=null, node=tierPlaceholder?.nextElementSibling;
  while(node){
    if(node.classList.contains('tier')&&!node.classList.contains('dragging-tier')){
      beforeId=node.dataset.tier; break;
    }
    node=node.nextElementSibling;
  }
  const moving=S.tiers.filter(t=>draggedTierIds.includes(t.id));
  const reordered=S.tiers.filter(t=>!draggedTierIds.includes(t.id));
  const index=beforeId?reordered.findIndex(t=>t.id===beforeId):reordered.length;
  if(moving.length&&index>=0){
    reordered.splice(index,0,...moving);
    if(reordered.some((t,i)=>t.id!==S.tiers[i].id)){
      snapshot(); S.tiers=reordered; persist(); render();
    }
  }
  clearTierDrag();
}
document.addEventListener('mousedown',e=>{
  if(e.button!==0)return;
  const label=e.target.closest('.tlabel');
  if(!label||e.target.closest('.txt,.tools'))return;
  e.preventDefault();
  heldTierPress={id:label.closest('.tier').dataset.tier,startX:e.clientX,startY:e.clientY};
});
window.addEventListener('mousemove',e=>{
  if(!heldTierPress)return;
  if(!(e.buttons&1)){ clearTierDrag(); return; }
  if(!draggedTierIds.length&&Math.abs(e.clientY-heldTierPress.startY)>=DRAG_START_DISTANCE){
    beginTierDrag(heldTierPress.startX,heldTierPress.startY,e.clientX,e.clientY);
  }else if(draggedTierIds.length)updateTierDrag(e.clientX,e.clientY);
});
window.addEventListener('mouseup',e=>{
  if(e.button!==0||!heldTierPress)return;
  if(draggedTierIds.length)dropTier(); else clearTierDrag();
});

/* ============================ KEYBOARD ============================ */
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&cancelItemDrag()){ e.preventDefault(); return; }
  if(e.key==='Escape'&&draggedTierIds.length){ clearTierDrag(); e.preventDefault(); return; }
  if(e.key==='Escape'&&drawingMode){ setDrawingMode(null); e.preventDefault(); return; }
  if(e.key==='Enter'&&e.target.classList.contains('txt')&&e.target.isContentEditable){
    e.preventDefault(); e.target.blur(); return;
  }
  if(e.key==='Escape'&&!$('#settingsMenu').hidden){ $('#settingsMenu').hidden=true; return; }
  const typing=/^(INPUT|TEXTAREA)$/.test(e.target.tagName)||e.target.isContentEditable;
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='f'){
    e.preventDefault();
    $('#q').focus();
    $('#q').select();
    return;
  }
  if(e.key==='/'&&!typing){ e.preventDefault(); $('#q').focus(); $('#q').select(); return; }
  if(e.key==='Escape'){ if(typing&&e.target.id==='q'){ $('#q').value=''; applyFilter(); e.target.blur(); }
    else { sel.clear(); syncSel(); closeInsp(); } return; }
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){ e.preventDefault(); quickSave(); return; }
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'&&!typing){ e.preventDefault(); undo(); return; }
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='a'&&!typing){ e.preventDefault(); selectHits(); return; }
  if(typing)return;
  if(/^[1-9]$/.test(e.key)){ const t=S.tiers[+e.key-1];
    if(t&&sel.size){ moveItems([...sel],t.id,null); toast(`Moved ${sel.size} → ${t.label}`); } return; }
  if(e.key==='0'&&sel.size){ moveItems([...sel],'pool',null); return; }
  if((e.key==='Delete')&&sel.size){ snapshot(); [...sel].forEach(id=>delete S.items[id]);
    removeIds([...sel]); sel.clear(); persist(); render(); return; }
});

/* ============================ INSPECTOR ============================ */
function closeInsp(){ inspectorItemId=null; inspectorSubBoardId=null; $('#insp').classList.remove('on'); }
function commitInspector(){
  const p=$('#insp'), id=inspectorItemId, it=id&&S.items[id];
  if(!p?.classList.contains('on')||!it)return false;
  const next={
    name:$('#i-name').value.trim(), img:$('#i-img').value.trim(),
    tags:$('#i-tags').value.split(',').map(s=>s.trim()).filter(Boolean),
    description:$('#i-description').value.trim()
  };
  const fieldsChanged=it.name!==next.name||it.img!==next.img||
    JSON.stringify(it.tags||[])!==JSON.stringify(next.tags)||
    it.description!==next.description;
  const notes=$('#i-notes'), value=notes.value.trim();
  const shared=$('#i-share-notes').getAttribute('aria-pressed')==='true';
  const previousLocal=localNotes(it);
  const key=shared?sharedNoteKey({...it,...next}):null;
  const before=readSharedNote(key);
  const saveShared=shared&&(value!==notes.defaultValue.trim()||(key&&before===null&&value));
  const localChanged=shared?previousLocal!==undefined:previousLocal!==value;
  if(!fieldsChanged&&!saveShared&&!localChanged)return false;
  snapshot(saveShared&&key?{key,before,after:value}:undefined);
  Object.assign(it,next);
  const overrides=activeSubBoard().itemNotes;
  if(shared){
    delete overrides[id];
    if(saveShared){
      it.notes=value;
      if(key)writeSharedNote(key,value);
    }
  }else overrides[id]=value;
  openInsp(id);
  return true;
}
let catalogImageReferencesPromise=null;
function catalogImageReferences(){
  if(!catalogImageReferencesPromise){
    catalogImageReferencesPromise=Promise.allSettled(GAME_SOURCES.map(loadBundledCatalog)).then(results=>
      results.flatMap(result=>result.status==='fulfilled'
        ?result.value.items.map(item=>({value:item.img||'',name:item.name||''})):[]));
  }
  return catalogImageReferencesPromise;
}
async function knownImageReferences(){
  const board=Object.values(S.items).flatMap(item=>[
    {value:item.img||'',name:item.name||''},{value:item.localImg||'',name:item.name||''}
  ]);
  const local=helperBase?fetch(helperBase+'/images').then(async response=>{
    if(!response.ok)throw new Error('Could not list local images');
    return ((await response.json()).images||[]).map(value=>({value,name:''}));
  }).catch(()=>[]):Promise.resolve([]);
  const browser=listBrowserImages().then(records=>records.map(record=>({
    value:BROWSER_IMAGE_PREFIX+encodeURIComponent(record.path),
    name:record.metadata?.name||record.name||''
  }))).catch(()=>[]);
  const sources=(await Promise.all([local,browser,catalogImageReferences()])).flat();
  const unique=new Map();
  [...board,...sources].forEach(candidate=>{
    if(!candidate.value)return;
    const existing=unique.get(candidate.value);
    if(!existing)unique.set(candidate.value,candidate);
    else if(!existing.name&&candidate.name)existing.name=candidate.name;
  });
  return [...unique.values()];
}
const imagePathKey=value=>String(value).replaceAll('\\','/').toLowerCase()
  .split('/').map(part=>part.replace(/[-_\s]+/g,'')).join('/');
function imageSuggestionScore(candidate,query,itemName){
  const value=String(candidate.value).replaceAll('\\','/').toLowerCase();
  const typed=String(query).replaceAll('\\','/').toLowerCase();
  const valueKey=imagePathKey(value), typedPathKey=imagePathKey(typed);
  const itemKey=normName(itemName), candidateKey=normName(candidate.name||value.split('/').pop());
  let score=Infinity;
  if(typed){
    if(value.startsWith(typed))score=value.length-typed.length;
    else if(value.includes(typed))score=100+value.indexOf(typed);
    else if(valueKey.startsWith(typedPathKey))score=25+valueKey.length-typedPathKey.length;
    else if(valueKey.includes(typedPathKey))score=125+valueKey.indexOf(typedPathKey);
    else { const typedKey=normName(typed.split('/').pop());
      if(typedKey&&candidateKey.includes(typedKey))score=200+candidateKey.indexOf(typedKey); }
  }else if(itemKey){
    if(candidateKey===itemKey)score=0;
    else if(candidateKey.includes(itemKey))score=20+candidateKey.indexOf(itemKey);
  }
  if(Number.isFinite(score)&&itemKey&&candidateKey.includes(itemKey))score-=10;
  return score;
}
const IMAGE_SUGGESTION_MAX=5;
function setupImageAutocomplete(input,it){
  const suggestion=$('#image-suggestion'), inventory=knownImageReferences();
  const hide=()=>{ suggestion.hidden=true; suggestion.replaceChildren(); delete input.dataset.suggestion; };
  const accept=value=>{
    const use=value??input.dataset.suggestion;
    if(!use)return false;
    input.value=use; hide(); return true;
  };
  const refresh=async()=>{
    const query=input.value, candidates=await inventory;
    if(!input.isConnected||input.value!==query)return;
    const ranked=candidates.map(candidate=>({candidate,
      score:imageSuggestionScore(candidate,query,it.name)}))
      .filter(match=>Number.isFinite(match.score)&&match.candidate.value!==query)
      .sort((a,b)=>a.score-b.score||a.candidate.value.length-b.candidate.value.length)
      .slice(0,IMAGE_SUGGESTION_MAX);
    if(!ranked.length)return hide();
    input.dataset.suggestion=ranked[0].candidate.value;
    suggestion.replaceChildren();
    ranked.forEach(({candidate},i)=>{
      const row=document.createElement('div'); row.className='image-suggestion-item';
      if(i===0)row.classList.add('active');
      const preview=document.createElement('img'); preview.alt='Suggested image preview';
      const details=document.createElement('span'), hint=document.createElement('small'), path=document.createElement('code');
      hint.textContent=i===0?'Press Tab to use':'Click to use'; path.textContent=candidate.value;
      details.append(hint,path); row.append(preview,details); suggestion.append(row);
      attachItemImage(preview,{img:candidate.value});
      row.addEventListener('mousedown',event=>{ event.preventDefault(); if(accept(candidate.value))input.focus(); });
    });
    suggestion.hidden=false;
  };
  input.addEventListener('input',refresh);
  input.addEventListener('focus',refresh);
  input.addEventListener('keydown',event=>{
    if(event.key==='Tab'&&accept()){event.preventDefault();}
    else if(event.key==='Escape')hide();
  });
  input.addEventListener('blur',()=>setTimeout(hide,0));
  refresh();
}
function openInsp(id){
  const it=S.items[id]; if(!it)return; const p=$('#insp'); p.classList.add('on');
  inspectorItemId=id;
  inspectorSubBoardId=S.activeSubBoardId;
  let localDraft=localNotes(it), sharedDraft=sharedNotes(it);
  const shared=localDraft===undefined;
  const sharedTitle=window.collaboration?.isActive?.()?'Share notes with every list in this room':'Share notes across tier lists';
  p.innerHTML=`
    ${itemImageCandidates(it).length?`<img>`:''}
    <label>Name</label><input id="i-name" value="${esc(it.name)}">
    <label>Tags (comma separated)</label><input id="i-tags" value="${esc((it.tags||[]).join(', '))}">
    <label>Description — what it is or does</label><textarea id="i-description" style="min-height:74px">${esc(it.description||'')}</textarea>
    <div class="row note-controls">
      <label for="i-notes">Notes — searchable</label>
      <button type="button" id="i-share-notes" aria-label="Share notes" aria-pressed="${shared}"
        title="${sharedTitle}">${shared?'Shared':'This list only'}</button>
    </div>
    <textarea id="i-notes" style="min-height:90px"></textarea>
    <label>Image URL</label><div class="image-url-field">
      <input id="i-img" value="${esc(it.img||'')}" autocomplete="off" spellcheck="false"
        aria-describedby="image-suggestion">
      <div id="image-suggestion" hidden></div></div>
    <label>Source</label><div class="muted" style="font-size:11px;word-break:break-all">${esc(it.src||'—')}</div>
    <div class="row"><button id="i-save" class="primary">Save</button>
      <button id="i-del" class="danger">Delete item</button>
      <div class="spacer"></div><button id="i-close" class="ghost">✕</button></div>`;
  if(p.querySelector('img'))attachItemImage(p.querySelector('img'),it);
  const notes=$('#i-notes'), toggle=$('#i-share-notes');
  let sharedBaseline=sharedDraft;
  notes.defaultValue=localDraft??sharedDraft;
  toggle.onclick=()=>{
    const wasShared=toggle.getAttribute('aria-pressed')==='true';
    if(wasShared){ sharedBaseline=notes.defaultValue; sharedDraft=notes.value; localDraft??=notes.value; }
    else localDraft=notes.value;
    toggle.setAttribute('aria-pressed',String(!wasShared));
    toggle.textContent=wasShared?'This list only':'Shared';
    notes.defaultValue=wasShared?localDraft:sharedBaseline;
    notes.value=wasShared?localDraft:sharedDraft;
  };
  setupImageAutocomplete($('#i-img'),it);
  $('#i-close').onclick=closeInsp;
  $('#i-del').onclick=()=>{ snapshot(); delete S.items[id]; removeIds([id]); closeInsp(); persist(); render(); };
  $('#i-save').onclick=()=>{ toast('Saved'); commitInspector(); persist(); render(); };
  p.querySelectorAll('input,textarea').forEach(el=>el.addEventListener('keydown',ev=>{
    if(ev.key==='Enter'&&el.tagName==='INPUT'){ ev.preventDefault(); $('#i-save').click(); } }));
}

/* ============================ DRAWING ============================ */
function currentDrawing(){
  if(!S)return {strokes:[]};
  const sub=activeSubBoard();
  if(!sub)return {strokes:[]};
  if(!sub.drawing||!Array.isArray(sub.drawing.strokes))sub.drawing={strokes:[]};
  return sub.drawing;
}
function drawingContext(){
  const surface=$('#drawingSurface'), ratio=Math.max(1,window.devicePixelRatio||1);
  const boardWidth=Math.max(1,$('#canvas').offsetWidth), boardHeight=Math.max(1,$('#canvas').offsetHeight);
  const width=boardWidth+DRAWING_MARGIN*2, height=boardHeight+DRAWING_MARGIN*2;
  if(surface.width!==Math.round(width*ratio)||surface.height!==Math.round(height*ratio)){
    surface.width=Math.round(width*ratio); surface.height=Math.round(height*ratio);
  }
  surface.style.left=-DRAWING_MARGIN+'px'; surface.style.top=-DRAWING_MARGIN+'px';
  surface.style.width=width+'px'; surface.style.height=height+'px';
  surface.dataset.logicalWidth=String(width); surface.dataset.logicalHeight=String(height);
  const ctx=surface.getContext('2d');
  ctx.setTransform(ratio,0,0,ratio,DRAWING_MARGIN*ratio,DRAWING_MARGIN*ratio);
  return {ctx,width,height,ratio};
}
function paintStroke(ctx,stroke){
  const points=stroke.points||[]; if(!points.length)return;
  ctx.save();
  ctx.globalCompositeOperation=stroke.tool==='erase'?'destination-out':'source-over';
  ctx.strokeStyle=stroke.color||'#ff4d6d'; ctx.fillStyle=stroke.color||'#ff4d6d';
  ctx.lineWidth=Math.max(1,Number(stroke.width)||6); ctx.lineCap='round'; ctx.lineJoin='round';
  if(points.length===1){
    ctx.beginPath(); ctx.arc(points[0].x,points[0].y,ctx.lineWidth/2,0,Math.PI*2); ctx.fill();
  }else{
    ctx.beginPath(); ctx.moveTo(points[0].x,points[0].y);
    for(let i=1;i<points.length;i++)ctx.lineTo(points[i].x,points[i].y);
    ctx.stroke();
  }
  ctx.restore();
}
function renderDrawing(){
  drawingRenderFrame=null;
  const {ctx,width,height,ratio}=drawingContext();
  ctx.save(); ctx.setTransform(1,0,0,1,0,0); ctx.clearRect(0,0,width*ratio,height*ratio); ctx.restore();
  currentDrawing().strokes.forEach(stroke=>paintStroke(ctx,stroke));
  (window.collaboration?.liveDrawingStrokes?.(activeSubBoard()?.id)||[]).forEach(stroke=>paintStroke(ctx,stroke));
  $('#drawClear').disabled=!currentDrawing().strokes.length;
}
function scheduleDrawingRender(){
  if(drawingRenderFrame!==null)cancelAnimationFrame(drawingRenderFrame);
  drawingRenderFrame=requestAnimationFrame(renderDrawing);
}
function eraserDiameter(){ return Math.max(54,S.opts.drawWidth*7.5); }
function drawingModeForEvent(event){
  const rightMouseButton=event?.pointerType==='mouse'&&
    ((event.type==='pointerdown'&&event.button===2)||Boolean(event.buttons&2));
  return drawingMode==='pen'&&rightMouseButton?'erase':drawingMode;
}
function drawingToolCursorSource(event){
  return `assets/drawing/${drawingModeForEvent(event)==='erase'?'eraser':'pencil'}.png`;
}
function hideDrawingToolCursor(){ $('#drawingToolCursor').hidden=true; }
function showDrawingToolCursor(event){
  if(!drawingMode||event.pointerType==='touch')return hideDrawingToolCursor();
  const cursor=$('#drawingToolCursor'), image=cursor.querySelector('img');
  const source=drawingToolCursorSource(event);
  if(image.getAttribute('src')!==source)image.src=source;
  cursor.style.transform=`translate3d(${event.clientX}px,${event.clientY}px,0)`; cursor.hidden=false;
}
function hideEraserCursor(){ $('#eraserCursor').hidden=true; }
function showEraserCursor(event){
  if(drawingModeForEvent(event)!=='erase')return hideEraserCursor();
  const surface=$('#drawingSurface'), rect=surface.getBoundingClientRect();
  const width=Number(surface.dataset.logicalWidth)||surface.offsetWidth;
  const diameter=eraserDiameter()*rect.width/width;
  const cursor=$('#eraserCursor');
  cursor.style.width=diameter+'px'; cursor.style.height=diameter+'px';
  cursor.style.left=event.clientX+'px'; cursor.style.top=event.clientY+'px'; cursor.hidden=false;
}
function setDrawingMode(mode){
  drawingMode=drawingMode===mode?null:mode;
  document.body.classList.toggle('draw-mode',!!drawingMode);
  document.body.classList.toggle('draw-pen',drawingMode==='pen');
  document.body.classList.toggle('draw-eraser',drawingMode==='erase');
  $('#drawPen').setAttribute('aria-pressed',String(drawingMode==='pen'));
  $('#drawEraser').setAttribute('aria-pressed',String(drawingMode==='erase'));
  $('#drawSettings').hidden=drawingMode!=='pen';
  if(!drawingMode)hideDrawingToolCursor();
  else $('#drawingToolCursor img').src=drawingToolCursorSource();
  if(drawingMode!=='erase')hideEraserCursor();
  if(drawingMode)closeInsp();
}
function drawingPoint(event){
  const surface=$('#drawingSurface'), rect=surface.getBoundingClientRect();
  const width=Number(surface.dataset.logicalWidth)||surface.offsetWidth;
  const height=Number(surface.dataset.logicalHeight)||surface.offsetHeight;
  return {x:(event.clientX-rect.left)*width/rect.width-DRAWING_MARGIN,
    y:(event.clientY-rect.top)*height/rect.height-DRAWING_MARGIN};
}
function appendDrawingPoint(event){
  if(!drawingPointer||event.pointerId!==drawingPointer.pointerId)return;
  const point=drawingPoint(event), points=drawingPointer.stroke.points, previous=points.at(-1);
  if(previous&&Math.hypot(point.x-previous.x,point.y-previous.y)<.65)return;
  points.push(point); scheduleDrawingRender();
}
function finishDrawing(event){
  if(!drawingPointer||event.pointerId!==drawingPointer.pointerId)return;
  appendDrawingPoint(event);
  window.collaboration?.drawingProgressed?.(drawingPointer.stroke);
  window.collaboration?.drawingFinished?.(drawingPointer.stroke);
  const surface=$('#drawingSurface');
  if(surface.hasPointerCapture(event.pointerId))surface.releasePointerCapture(event.pointerId);
  drawingPointer=null;
  showDrawingToolCursor(event); showEraserCursor(event);
  persist(); scheduleDrawingRender();
}

(()=>{
  const surface=$('#drawingSurface'), toolbar=$('#drawToolbar');
  $('#drawColor').value=S?.opts?.drawColor||'#ff4d6d';
  $('#drawPen').onclick=()=>setDrawingMode('pen');
  $('#drawEraser').onclick=()=>setDrawingMode('erase');
  $('#drawClear').onclick=()=>{
    const drawing=currentDrawing(); if(!drawing.strokes.length)return;
    snapshot(); drawing.strokes=[]; persist(); scheduleDrawingRender(); toast('Drawing cleared');
  };
  $('#drawColor').oninput=e=>{ S.opts.drawColor=e.target.value; persist(); };
  $('#drawWidth').oninput=e=>{ S.opts.drawWidth=Number(e.target.value); persist(); };
  toolbar.addEventListener('pointerdown',e=>e.stopPropagation());
  toolbar.addEventListener('click',e=>e.stopPropagation());
  document.addEventListener('pointermove',showDrawingToolCursor,{passive:true});
  document.addEventListener('pointerout',event=>{ if(!event.relatedTarget)hideDrawingToolCursor(); });
  window.addEventListener('blur',hideDrawingToolCursor);
  surface.addEventListener('pointerdown',event=>{
    const strokeMode=drawingModeForEvent(event);
    const supportedMouseButton=event.button===0||(drawingMode==='pen'&&event.button===2);
    if(!drawingMode||(event.pointerType==='mouse'&&!supportedMouseButton))return;
    showEraserCursor(event); event.preventDefault(); event.stopPropagation(); snapshot();
    const stroke={tool:strokeMode,color:S.opts.drawColor,
      width:strokeMode==='erase'?Math.max(54,S.opts.drawWidth*7.5):S.opts.drawWidth,
      points:[drawingPoint(event)]};
    currentDrawing().strokes.push(stroke);
    drawingPointer={pointerId:event.pointerId,stroke,subBoardId:activeSubBoard().id};
    window.collaboration?.drawingStarted?.(drawingPointer.subBoardId,stroke);
    surface.setPointerCapture(event.pointerId); scheduleDrawingRender();
  });
  surface.addEventListener('pointermove',event=>{
    showEraserCursor(event);
    if(!drawingPointer)return; event.preventDefault();
    const events=event.getCoalescedEvents?.()||[event]; events.forEach(appendDrawingPoint);
    window.collaboration?.drawingProgressed?.(drawingPointer.stroke);
  });
  surface.addEventListener('pointerenter',showEraserCursor);
  surface.addEventListener('pointerleave',hideEraserCursor);
  surface.addEventListener('pointerup',finishDrawing);
  surface.addEventListener('pointercancel',finishDrawing);
  surface.addEventListener('contextmenu',event=>{
    if(drawingMode==='pen'){event.preventDefault();event.stopPropagation();}
  });
  surface.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();});
  new ResizeObserver(scheduleDrawingRender).observe($('#canvas'));
})();
window.tierforgeDrawing={
  restoreActiveStroke(){
    if(!drawingPointer)return;
    const sub=S.subBoards?.find(item=>item.id===drawingPointer.subBoardId);
    if(!sub){ drawingPointer=null; return; }
    if(!sub.drawing.strokes.includes(drawingPointer.stroke))sub.drawing.strokes.push(drawingPointer.stroke);
    scheduleDrawingRender();
  }
};

/* ============================ CANVAS PAN/ZOOM ============================ */
(()=>{
  const main=document.querySelector('main'), canvas=$('#canvas');
  const view={x:0,y:0,scale:1};
  // A fixed 1500px board is useful for stable wrapping, but Windows display
  // scaling can make a 1920px monitor only 1280 CSS pixels wide. Allow the
  // initial view to fit that board rather than opening with its right edge cut
  // off. Manual zoom still has a conservative lower bound for small windows.
  const MIN=.35, MAX=5;
  let userAdjusted=false;
  function apply(){
    canvas.style.transform=`translate(${view.x}px,${view.y}px) scale(${view.scale})`;
    // Remote cursors use board-space positions. Reproject them whenever this
    // viewer pans or zooms their independent canvas view.
    window.collaboration?.viewChanged?.();
    // Keep the insertion slot under the held item as the canvas moves beneath it.
    if(dragIds.length)updateHeldItemDrag();
    if(draggedTierIds.length)updateTierDrag();
  }
  function fitToViewport(){
    if(userAdjusted||!main.clientWidth||!canvas.offsetWidth)return;
    const scale=Math.min(1,main.clientWidth/canvas.offsetWidth);
    view.scale=Math.max(MIN,scale); view.x=0; view.y=0; apply();
  }
  // Observe both sides: the viewport changes when the window moves between
  // monitors, while the canvas changes after a board is rendered or replaced.
  const fitObserver=new ResizeObserver(()=>requestAnimationFrame(fitToViewport));
  fitObserver.observe(main); fitObserver.observe(canvas);
  requestAnimationFrame(fitToViewport);

  // Middle button pans from anywhere. The primary button pans only from empty
  // space, and only once it moves past the drag threshold so a plain click still
  // clears the selection.
  const PAN_BLOCKERS='.item,.tlabel,button,input,textarea,select,a,label,[contenteditable],#drawToolbar';
  let dragging=false, panButton=-1, pendingPan=null, lastX=0, lastY=0;
  const startPan=(button,x,y)=>{
    userAdjusted=true;
    dragging=true; panButton=button; lastX=x; lastY=y; main.classList.add('panning');
  };
  main.addEventListener('mousedown',e=>{
    if(e.button===1){ e.preventDefault(); startPan(1,e.clientX,e.clientY); return; }
    if(e.button!==0||dragging||document.body.classList.contains('draw-mode')
      ||e.target.closest(PAN_BLOCKERS))return;
    // Suppress text selection; blur so an in-progress edit still commits.
    e.preventDefault(); document.activeElement?.blur?.();
    pendingPan={x:e.clientX,y:e.clientY};
  });
  window.addEventListener('mousemove',e=>{
    if(pendingPan){
      if(!(e.buttons&1)){ pendingPan=null; return; }
      if(Math.hypot(e.clientX-pendingPan.x,e.clientY-pendingPan.y)<DRAG_START_DISTANCE)return;
      startPan(0,pendingPan.x,pendingPan.y); pendingPan=null;
    }
    if(!dragging) return;
    view.x+=e.clientX-lastX; view.y+=e.clientY-lastY;
    lastX=e.clientX; lastY=e.clientY; apply();
  });
  window.addEventListener('mouseup',e=>{
    if(e.button===0)pendingPan=null;
    if(!dragging||e.button!==panButton) return;
    dragging=false; main.classList.remove('panning');
    // A primary-button pan shouldn't also count as a click that clears the selection.
    // The click fires right after this mouseup, if at all, so drop the guard next tick.
    if(panButton===0){
      const swallow=ev=>ev.stopPropagation();
      window.addEventListener('click',swallow,{capture:true,once:true});
      setTimeout(()=>window.removeEventListener('click',swallow,{capture:true}),0);
    }
  });
  window.addEventListener('blur',()=>{ pendingPan=null; dragging=false; main.classList.remove('panning'); });

  main.addEventListener('wheel',e=>{
    e.preventDefault();
    userAdjusted=true;
    const rect=main.getBoundingClientRect();
    const mx=e.clientX-rect.left, my=e.clientY-rect.top;
    const cx=(mx-view.x)/view.scale, cy=(my-view.y)/view.scale;
    const factor=Math.pow(1.0015,-e.deltaY);
    const newScale=Math.min(MAX,Math.max(MIN,view.scale*factor));
    view.x=mx-cx*newScale; view.y=my-cy*newScale; view.scale=newScale;
    apply();
  },{passive:false});
})();
/* ============================ TOOLBAR ============================ */
$('#title').oninput=e=>{ S.title=e.target.value; persist(); };
function setBoardResetArmed(armed){
  const control=$('#btnResetBoard');
  control.classList.toggle('is-armed',armed);
  control.innerHTML=armed?icon('trash'):'×';
  control.title=armed?'Click again to reset the board':'Reset board';
  control.setAttribute('aria-label',armed?'Confirm reset board':'Reset board');
}
$('#btnResetBoard').onclick=()=>{
  const control=$('#btnResetBoard');
  if(!control.classList.contains('is-armed')){
    setBoardResetArmed(true); return;
  }
  snapshot();
  leaveBoard();
  S=blankState();
  prepareState();
  sel.clear(); lastClicked=null; compareSubBoardId=null; comparisonState=null;
  closeInsp();
  setBoardResetArmed(false);
  persist(); render(); toast('Board reset to default');
};
document.addEventListener('click',e=>{
  if(!e.target.closest('#btnResetBoard'))setBoardResetArmed(false);
});
(()=>{
  const divider=$('#titleDivider'); let startX=0,startWidth=0,resizing=false;
  const minWidth=220;
  divider.addEventListener('pointerdown',e=>{
    if(!S)return; resizing=true; startX=e.clientX; startWidth=$('#title').getBoundingClientRect().width;
    divider.setPointerCapture(e.pointerId); document.body.classList.add('resizing-title'); e.preventDefault();
  });
  divider.addEventListener('pointermove',e=>{
    if(!resizing)return;
    const maxWidth=Math.max(minWidth,window.innerWidth-680);
    const width=Math.round(Math.max(minWidth,Math.min(maxWidth,startWidth+e.clientX-startX)));
    document.documentElement.style.setProperty('--title-width',`${width}px`);
  });
  const finish=e=>{
    if(!resizing)return; resizing=false; document.body.classList.remove('resizing-title');
    const width=Math.round($('#title').getBoundingClientRect().width);
    S.opts.titleWidth=width; persist();
    if(divider.hasPointerCapture(e.pointerId))divider.releasePointerCapture(e.pointerId);
  };
  divider.addEventListener('pointerup',finish); divider.addEventListener('pointercancel',finish);
})();
$('#q').oninput=applyFilter;
$('#q').onkeydown=e=>{ if(e.key==='Enter'){ e.preventDefault(); selectHits(); } };
$('#btnClearSearch').onclick=()=>{ $('#q').value=''; applyFilter(); $('#q').focus(); };
const excludeWords=$('#excludeWords'), excludeButton=$('#btnExclude');
let exclusionsEnabled=true;
try{
  const saved=JSON.parse(localStorage.getItem(EXCLUDE_PREFERENCES_KEY)||'null');
  if(typeof saved?.words==='string')excludeWords.value=saved.words;
  exclusionsEnabled=saved?.enabled!==false;
}catch(e){}
function renderExclusionButton(){
  excludeButton.setAttribute('aria-pressed',String(exclusionsEnabled));
  excludeButton.title=exclusionsEnabled?'Show hidden items':'Hide matching items';
  excludeButton.querySelector('use').setAttribute('href',exclusionsEnabled?'#icon-eye-off':'#icon-eye');
}
function updateExclusions(){
  try{ localStorage.setItem(EXCLUDE_PREFERENCES_KEY,JSON.stringify({words:excludeWords.value,enabled:exclusionsEnabled})); }
  catch(e){}
  if(!S)return;
  applyFilter(); renderTierBrackets(); scheduleDrawingRender();
}
renderExclusionButton();
excludeWords.oninput=updateExclusions;
excludeButton.onclick=()=>{
  exclusionsEnabled=!exclusionsEnabled;
  renderExclusionButton(); updateExclusions();
};
$('#labmode').onchange=e=>{
  S.opts.labels=e.target.value; storeLabelMode(e.target.value);
  document.body.classList.remove('lab-find','lab-show','lab-hover');
  document.body.classList.add('lab-'+e.target.value); persist();
};
function switchSubBoard(id){
  const next=S.subBoards.find(sub=>sub.id===id); if(!next||next.id===S.activeSubBoardId)return;
  storeActiveSubBoard(); S.activeSubBoardId=next.id; compareSubBoardId=next.compareSubBoardId||null;
  applySubBoardLayout(next.layout);
  sel.clear(); lastClicked=null; persist(); render(); toast(`Switched to "${next.name}"`);
}
function compareSubBoards(viewId,otherId){
  const view=S.subBoards.find(sub=>sub.id===viewId), other=S.subBoards.find(sub=>sub.id===otherId);
  if(!view||!other||view.id===other.id)return;
  storeActiveSubBoard(); S.activeSubBoardId=view.id; view.compareSubBoardId=other.id;
  compareSubBoardId=other.id; applySubBoardLayout(view.layout);
  sel.clear(); lastClicked=null; persist(); render(); toast(`Comparing "${view.name}" with "${other.name}"`);
}
function addSubBoard(){
  const clean=`Alternative ${S.subBoards.length}`;
  snapshot(); storeActiveSubBoard();
  const sub={id:uid(),name:clean,layout:layoutFromState()};
  S.subBoards.push(sub); S.activeSubBoardId=sub.id;
  sel.clear(); lastClicked=null; persist(); render(); toast(`Created sub-board "${clean}"`);
}
function startInlineSubBoardRename(tab){
  const sub=S.subBoards.find(item=>item.id===tab.dataset.subboard); if(!sub)return;
  const input=document.createElement('input'); input.value=sub.name; input.setAttribute('aria-label','Sub-board name');
  tab.replaceChildren(input); input.focus(); input.select();
  let done=false;
  const finish=save=>{ if(done)return; done=true;
    const name=input.value.trim();
    if(save&&name&&name!==sub.name){ snapshot(); sub.name=name; persist(); toast(`Renamed sub-board to "${name}"`); }
    render();
  };
  input.onkeydown=e=>{ if(e.key==='Enter'){e.preventDefault();finish(true);}
    else if(e.key==='Escape'){e.preventDefault();finish(false);} };
  input.onblur=()=>finish(true);
}
$('#subboardTabs').onclick=e=>{
  if(e.target.closest('.subboard-add')){ addSubBoard(); return; }
  if(e.target.closest('[data-clear-comparison]')){
    activeSubBoard().compareSubBoardId=null; compareSubBoardId=null; persist(); render(); toast('Comparison cleared'); return;
  }
  const remove=e.target.closest('[data-delete-subboard]');
  if(remove){
    const id=remove.dataset.deleteSubboard;
    if(S.subBoards.length===1){ toast('A board needs at least one sub-board'); return; }
    if(remove.dataset.confirm!=='1'){
      remove.dataset.confirm='1'; remove.innerHTML=icon('trash'); remove.title='Click again to delete';
      remove.setAttribute('aria-label','Confirm delete sub-board'); return;
    }
    snapshot(); storeActiveSubBoard();
    const deletingActive=id===S.activeSubBoardId;
    S.subBoards=S.subBoards.filter(sub=>sub.id!==id);
    S.subBoards.forEach(sub=>{ if(sub.compareSubBoardId===id)sub.compareSubBoardId=null; });
    if(deletingActive){ S.activeSubBoardId=S.subBoards[0].id; applySubBoardLayout(S.subBoards[0].layout); }
    persist(); render(); toast('Deleted sub-board'); return;
  }
  const tab=e.target.closest('[data-subboard]'); if(tab) switchSubBoard(tab.dataset.subboard);
};
function addTier(){ snapshot();
  S.tiers.push({id:uid(),label:'New',color:TM_COLORS[S.tiers.length%10],items:[]}); persist(); render(); }
function regenerateTierColors(){
  if(!S.tiers.length)return;
  snapshot();
  const colorsByLevel=new Map(); let nextColor=0;
  S.tiers.forEach(tier=>{
    const level=tier.sameLevelId||tier.id;
    if(!colorsByLevel.has(level))colorsByLevel.set(level,TM_COLORS[Math.min(nextColor++,TM_COLORS.length-1)]);
    tier.color=colorsByLevel.get(level);
  });
  persist(); render(); toast('Regenerated tier colors');
}
function selectHits(){
  setSel($$('.drop > .item:not([hidden]):not(.dim)').map(item=>item.dataset.id));
  toast(`${sel.size} selected`); }
$('#btnSortPool').onclick=()=>{ snapshot();
  S.pool.sort((a,b)=>(S.items[a].name||'').localeCompare(S.items[b].name||'')); persist(); render(); };
$('#btnAddImgs').onclick=()=>$('#fileinput').click();
$('#fileinput').onchange=e=>addFiles([...e.target.files]);
$('#btnHelp').onclick=()=>dlgHelp.showModal();
$('#btnSettings').onclick=e=>{ e.stopPropagation(); $('#settingsMenu').hidden=!$('#settingsMenu').hidden; };
document.addEventListener('click',e=>{ if(!e.target.closest('#settingsWrap'))$('#settingsMenu').hidden=true; });
(()=>{
  const picker=$('#cursorPicker'), trigger=$('#btnCursorPicker'), overlay=$('#customCursor');
  const close=()=>{ picker.hidden=true; trigger.setAttribute('aria-expanded','false'); };
  trigger.onclick=e=>{
    e.stopPropagation(); picker.hidden=!picker.hidden;
    trigger.setAttribute('aria-expanded',String(!picker.hidden));
  };
  picker.onclick=e=>{
    e.stopPropagation();
    const option=e.target.closest('[data-cursor]');
    if(option){ applyCursor(option.dataset.cursor,true); close(); }
  };
  document.addEventListener('click',e=>{ if(!e.target.closest('#cursorPickerWrap'))close(); });
  document.addEventListener('pointermove',e=>{
    if(!document.body.classList.contains('custom-cursor')||e.pointerType==='touch')return;
    overlay.style.transform=`translate3d(${e.clientX}px,${e.clientY}px,0)`; overlay.hidden=false;
  },{passive:true});
  document.addEventListener('pointerdown',e=>{
    if(e.button===0&&document.body.classList.contains('custom-cursor'))overlay.classList.add('clicking');
  },true);
  const release=()=>overlay.classList.remove('clicking');
  window.addEventListener('pointerup',release,true); window.addEventListener('pointercancel',release,true);
  window.addEventListener('blur',()=>{ release(); overlay.hidden=true; });
  document.addEventListener('pointerout',e=>{ if(!e.relatedTarget)overlay.hidden=true; });
  document.addEventListener('pointerover',e=>{
    if(document.body.classList.contains('custom-cursor')&&e.pointerType!=='touch')overlay.hidden=false;
  });
  // Modal dialogs render in the top layer, above any z-index, so the cursor overlays
  // ride along inside the topmost open modal to stay visible.
  const overlays=[overlay,$('#coopCursors')], modals=[];
  const hostOverlays=()=>{
    const host=modals.at(-1)||document.body;
    overlays.forEach(layer=>{ if(layer.parentElement!==host)host.appendChild(layer); });
  };
  new MutationObserver(records=>{
    records.forEach(({target})=>{
      const index=modals.indexOf(target);
      if(index>=0)modals.splice(index,1);
      if(target.open&&target.matches(':modal'))modals.push(target);
    });
    hostOverlays();
  }).observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
  applyCursor(storedCursor());
  prepareCursorIcons();
})();
$('#btnImport').onclick=async()=>{ dlgImport.showModal(); await refreshHelperState(); renderGameSources(); };
async function refreshHelperState(){
  const el=$('#helperstate'); el.textContent='Checking for the local runtime…';
  helperBase=await findHelper();
  updateRuntimeStatus();
  $('#localimgsrow').hidden=!helperBase;
  if(helperBase){ el.innerHTML=`<b style="color:var(--ok)">Local runtime connected</b> (${esc(helperBase)}).
    Full URL import and filesystem image storage are available.`; }
  else { el.innerHTML=`<b style="color:var(--ok)">Hosted mode.</b> Built-in catalogs include their images.
    For other TierMaker lists, paste a URL or use <b>Grab from page</b>.`;
    $('#localimgs').checked=false; }
}
$('#btnExport').onclick=()=>{ resetExportDialog(); dlgExport.showModal(); };
$('#btnBoards').onclick=()=>{ $('#boardsearch').value=''; renderBoards(); dlgBoards.showModal(); };
// Clicking the backdrop closes a modal. Both press and release must land outside the
// dialog box, so a text selection dragged out of the dialog doesn't dismiss it.
$$('dialog').forEach(dialog=>{
  const outside=e=>{ const r=dialog.getBoundingClientRect();
    return e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom; };
  let pressedOutside=false;
  dialog.addEventListener('pointerdown',e=>{ pressedOutside=e.target===dialog&&outside(e); });
  dialog.addEventListener('click',e=>{
    if(pressedOutside&&e.target===dialog&&outside(e))dialog.close();
    pressedOutside=false;
  });
});
$$('.tabs button').forEach(b=>b.onclick=()=>{ $$('.tabs button').forEach(x=>x.classList.remove('on'));
  b.classList.add('on'); $$('.tabpane').forEach(p=>p.classList.remove('on'));
  $('#tab-'+b.dataset.tab).classList.add('on'); });

function toast(msg){ const t=$('#toast'); t.textContent=msg; t.style.display='block';
  clearTimeout(toast._t); toast._t=setTimeout(()=>t.style.display='none',2200); }
function log(msg){ const l=$('#log'); l.hidden=false; l.textContent+=msg+'\n'; l.scrollTop=l.scrollHeight; }
function clearLog(){ const l=$('#log'); l.textContent=''; l.hidden=true; }

/* ============================ FILE DROP ============================ */
let dragDepth=0;
window.addEventListener('dragenter',e=>{ if(!e.dataTransfer.types.includes('Files'))return;
  dragDepth++; $('#drophint').classList.add('on'); });
window.addEventListener('dragleave',()=>{ if(--dragDepth<=0){dragDepth=0;$('#drophint').classList.remove('on');} });
window.addEventListener('drop',async e=>{ if(!e.dataTransfer.files.length)return;
  e.preventDefault(); dragDepth=0; $('#drophint').classList.remove('on');
  const files=[...e.dataTransfer.files];
  const j=files.find(f=>/\.json$/i.test(f.name));
  if(j) return j.text().then(t=>loadJSON(t,false));
  const pngs=files.filter(file=>file.type==='image/png'||/\.png$/i.test(file.name));
  for(const file of pngs){
    try{ const board=await TierForgePng.extract(await file.arrayBuffer());
      if(board?.tiers&&board?.items){ loadJSON(JSON.stringify(board),false); return toast(`Loaded board from ${file.name}`); } }
    catch(error){ console.warn(`Could not read TierForge metadata from ${file.name}:`,error); }
  }
  addFiles(files.filter(f=>f.type.startsWith('image/'))); });
window.addEventListener('dragover',e=>{ if(e.dataTransfer.types.includes('Files'))e.preventDefault(); });

function prettyName(s){ return s.replace(/\.[a-z0-9]+$/i,'').replace(/[_-]+/g,' ')
  .replace(/([a-z])([A-Z])/g,'$1 $2').replace(/\s+/g,' ').trim()
  .replace(/\b\w/g,c=>c.toUpperCase()); }
function itemMetadata(value){
  return value?.type==='tierforge-item'&&value.item&&typeof value.item==='object'?value.item:null;
}
async function metadataFromImage(file){
  if(!(file.type==='image/png'||/\.png$/i.test(file.name)))return null;
  try{return itemMetadata(await TierForgePng.extract(await file.arrayBuffer()));}
  catch(error){ console.warn(`Could not read item metadata from ${file.name}:`,error); return null;}
}
function applyItemMetadata(target,metadata){
  if(!metadata)return target;
  if(metadata.name)target.name=metadata.name;
  if(Array.isArray(metadata.tags))target.tags=[...new Set([...(target.tags||[]),...metadata.tags])];
  if(metadata.description)target.description=metadata.description;
  if(metadata.notes)target.notes=metadata.notes;
  if(metadata.src)target.src=metadata.src;
  return target;
}
async function addFiles(files){
  if(window.collaboration?.isActive?.())return toast('Local images are unavailable in co-op sessions');
  if(!files.length)return; snapshot();
  for(const f of files){ const url=await new Promise(r=>{ const fr=new FileReader();
      fr.onload=()=>r(fr.result); fr.readAsDataURL(f); });
    const id=uid(), metadata=await metadataFromImage(f);
    S.items[id]=applyItemMetadata({id,name:prettyName(f.name),tags:[],description:'',notes:'',img:url,src:f.name},metadata);
    S.pool.push(id); }
  persist(); render(); toast(`Added ${files.length} image${files.length===1?'':'s'}`); }

async function storeImageFolder(files){
  files=files.filter(file=>file.type.startsWith('image/')||/\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(file.name));
  if(!files.length)return toast('That folder contains no supported images');
  const db=await openImageDb();
  const rootName=(files[0].webkitRelativePath||'').split('/')[0];
  const records=await Promise.all(files.map(async file=>{
    let relative=(file.webkitRelativePath||file.name).replaceAll('\\','/').replace(/^\/+/, '');
    if(rootName&&relative.startsWith(rootName+'/'))relative=relative.slice(rootName.length+1);
    return {path:relative||file.name,name:file.name,type:file.type,mtime:file.lastModified,blob:file,
      metadata:await metadataFromImage(file)};
  }));
  await new Promise((resolve,reject)=>{
    const transaction=db.transaction('images','readwrite'), store=transaction.objectStore('images');
    records.forEach(record=>store.put(record));
    transaction.oncomplete=resolve;
    transaction.onerror=()=>reject(transaction.error||new Error('Could not store the image folder'));
    transaction.onabort=()=>reject(transaction.error||new Error('Image folder import was cancelled'));
  });
  navigator.storage?.persist?.().catch(()=>{});
  const byName={};
  records.forEach(record=>{
    const stem=record.name.replace(/\.[^.]+$/,'');
    [stem,stem.replace(/^[^_]+_/,''),record.metadata?.name||''].flatMap(sourceNameKeys)
      .forEach(key=>{ if(key&&!byName[key])byName[key]=record; });
  });
  let matched=0; snapshot();
  Object.values(S.items).forEach(it=>{
    const record=sourceNameKeys(it.name).map(key=>byName[key]).find(Boolean);
    if(!record)return;
    it.localImg=BROWSER_IMAGE_PREFIX+encodeURIComponent(record.path);
    applyItemMetadata(it,record.metadata); matched++;
  });
  persist(); render();
  log(`Stored ${records.length} browser image${records.length===1?'':'s'}; matched ${matched} board item${matched===1?'':'s'}.`);
  toast(`Stored ${records.length} images · matched ${matched}`);
}

$('#btnImageFolder').onclick=()=>$('#imageFolderInput').click();
$('#imageFolderInput').onchange=async e=>{
  const files=[...e.target.files]; e.target.value='';
  try{ await storeImageFolder(files); }
  catch(error){ log('Image folder error: '+error.message); toast('Could not store that image folder'); }
};

/* ============================ PERSISTENCE ============================
   The local Node runtime stores boards as files. A deployed/static copy falls
   back to localStorage so the app remains useful without server-side state. */
const AUTOSAVE='_autosave';
const BROWSER_BOARD_PREFIX='tierforge:board:';
let saveTimer=null, warnedNoStorage=false, pendingFileSave=Promise.resolve();
const hasBrowserStorage=(()=>{
  try{ const key=BROWSER_BOARD_PREFIX+'__probe'; localStorage.setItem(key,'1');
    localStorage.removeItem(key); return true; }
  catch(e){ return false; }
})();
function browserBoardKey(name){ return BROWSER_BOARD_PREFIX+encodeURIComponent(name); }
async function storeBoard(name,board){
  if(helperBase){
    const url=helperBase+'/boards/'+encodeURIComponent(name);
    const body=JSON.stringify(board);
    const save=pendingFileSave.then(async()=>{
      try{ return (await fetch(url,{method:'PUT',headers:{'content-type':'application/json'},body})).ok; }
      catch(e){ return false; }
    });
    pendingFileSave=save;
    return save;
  }
  if(!hasBrowserStorage)return false;
  try{ localStorage.setItem(browserBoardKey(name),JSON.stringify({mtime:Date.now(),board})); return true; }
  catch(e){ return false; }
}
async function loadStoredBoard(name){
  if(helperBase){
    const r=await fetch(helperBase+'/boards/'+encodeURIComponent(name));
    if(!r.ok)throw new Error('not found');
    return JSON.parse(await r.text());
  }
  if(!hasBrowserStorage)throw new Error('browser storage unavailable');
  const record=JSON.parse(localStorage.getItem(browserBoardKey(name))||'null');
  if(!record)throw new Error('not found');
  return record.board;
}
async function listStoredBoards(){
  if(helperBase){
    const r=await fetch(helperBase+'/boards');
    if(!r.ok)throw new Error('could not list boards');
    return (await r.json()).boards||[];
  }
  if(!hasBrowserStorage)return [];
  const boards=[];
  for(let i=0;i<localStorage.length;i++){
    const key=localStorage.key(i);
    if(!key?.startsWith(BROWSER_BOARD_PREFIX))continue;
    try{ const name=decodeURIComponent(key.slice(BROWSER_BOARD_PREFIX.length));
      if(name===AUTOSAVE)continue;
      const record=JSON.parse(localStorage.getItem(key));
      if(record?.board)boards.push({name,mtime:record.mtime||0});
    }catch(e){}
  }
  return boards.sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:'base'}));
}
async function removeStoredBoard(name){
  if(helperBase)return (await fetch(helperBase+'/boards/'+encodeURIComponent(name),{method:'DELETE'})).ok;
  if(!hasBrowserStorage)return false;
  localStorage.removeItem(browserBoardKey(name)); return true;
}
async function renameStoredBoard(oldName,newName){
  if(helperBase){
    const r=await fetch(helperBase+'/boards/'+encodeURIComponent(oldName)+'/rename',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:newName})});
    const result=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(result.error||'Could not rename that board');
    return result.name||newName;
  }
  if(!hasBrowserStorage)throw new Error('Browser storage is unavailable');
  if(localStorage.getItem(browserBoardKey(newName)))throw new Error('A board with that name already exists');
  const board=await loadStoredBoard(oldName); board.title=newName;
  if(!await storeBoard(newName,board))throw new Error('Could not save the renamed board');
  localStorage.removeItem(browserBoardKey(oldName)); return newName;
}
function persist(immediate=false){
  ensureSubBoards();
  storeActiveSubBoard();
  if(window.collaboration?.handlePersist?.())return;
  clearTimeout(saveTimer);
  const save=async()=>{
    const ok=await storeBoard(AUTOSAVE,boardWithSharedNotes());
    if(!ok)warnNoStorage();
    return ok;
  };
  if(immediate)return save();
  saveTimer=setTimeout(save,400);
}
function warnNoStorage(){ if(warnedNoStorage)return; warnedNoStorage=true;
  toast('Could not save—browser storage may be disabled or full.'); }
function updateRuntimeStatus(){ const el=$('#runtimeStatus'); if(!el)return;
  const available=helperBase||hasBrowserStorage;
  el.className='runtime-status '+(available?'online':'offline');
  el.innerHTML=`<i></i>${helperBase?'Saved to files':hasBrowserStorage?'Saved in browser':'Unsaved mode'}`; }
function quickSave(){
  if(commitInspector()){ persist(); render(); }
  const name=S.title||'Board';
  saveBoard(name).then(ok=>toast(ok?'Saved board "'+name+'"':'Could not save this board'));
}
async function saveBoard(name){
  ensureSubBoards();
  storeActiveSubBoard();
  return storeBoard(name,boardWithSharedNotes());
}

/* ============================ RANKING API ============================ */
let rankingState='', rankingRevision='';
function getRankingBoard(){
  if(!S?.subBoards?.length)throw new Error('Wait for TierForge to load the board.');
  const board={
    title:S.title,
    activeSubBoardId:S.activeSubBoardId,
    tiers:S.tiers.map(({id,label})=>({id,label})),
    items:Object.values(S.items).map(({id,name,tags})=>({id,name,tags:tags||[]})),
    subBoards:S.subBoards.map(({id,name,layout})=>({
      id,name,layout:id===S.activeSubBoardId?layoutFromState():layout,
    })),
  };
  const state=JSON.stringify(board);
  if(state!==rankingState){ rankingState=state; rankingRevision=uid(); }
  return {revision:rankingRevision,...JSON.parse(state)};
}

async function applyRankings({revision,rankings,saveNamed=false}={}){
  if(window.collaboration?.isActive?.())throw new Error('Leave co-op before applying rankings.');
  const board=getRankingBoard();
  if(revision!==board.revision)throw new Error('The board changed. Read it again before applying rankings.');
  if(!Array.isArray(rankings)||rankings.length===0)throw new Error('Provide at least one sub-board ranking.');
  if(typeof saveNamed!=='boolean')throw new Error('saveNamed must be a boolean.');
  const name=saveNamed?(S.title||'Board'):null;
  if(name===AUTOSAVE)throw new Error('The name "_autosave" is reserved.');
  const subBoards=new Map(board.subBoards.map(sub=>[sub.id,sub]));
  const tierIds=new Set(board.tiers.map(t=>t.id));
  const itemIds=board.items.map(item=>item.id);
  const updates=new Map();
  for(const {subBoardId,tiers} of rankings){
    const sub=subBoards.get(subBoardId);
    if(!sub)throw new Error(`Unknown sub-board ID: ${subBoardId}`);
    if(updates.has(subBoardId))throw new Error(`Duplicate sub-board ID: ${subBoardId}`);
    if(!tiers||typeof tiers!=='object'||Array.isArray(tiers))throw new Error('Provide tiers keyed by tier ID.');
    const ranked=new Set();
    for(const [tierId,ids] of Object.entries(tiers)){
      if(!tierIds.has(tierId))throw new Error(`Unknown tier ID: ${tierId}`);
      if(!Array.isArray(ids))throw new Error(`Provide an item ID array for tier ${tierId}.`);
      for(const id of ids){
        if(typeof id!=='string'||!Object.hasOwn(S.items,id))throw new Error(`Unknown item ID: ${id}`);
        if(ranked.has(id))throw new Error(`Duplicate item ID in ${sub.name}: ${id}`);
        ranked.add(id);
      }
    }
    const previous=sub.layout;
    const unranked=new Set([...previous.pool,...previous.tiers.flatMap(t=>t.items),...itemIds]);
    const pool=[...unranked].filter(id=>Object.hasOwn(S.items,id)&&!ranked.has(id));
    updates.set(subBoardId,{tiers:board.tiers.map(({id})=>({
      id,items:Object.hasOwn(tiers,id)?[...tiers[id]]:[],
    })),pool});
  }

  if([...updates].some(([id,layout])=>JSON.stringify(layout)!==JSON.stringify(subBoards.get(id).layout))){
    snapshot();
    for(const sub of S.subBoards){
      if(updates.has(sub.id))sub.layout=updates.get(sub.id);
    }
    applySubBoardLayout(activeSubBoard().layout);
    render();
  }
  const autosave=persist(true);
  const namedSave=name?saveBoard(name):null;
  const [autosaved,namedSaved]=await Promise.all([autosave,namedSave]);
  if(!autosaved||name&&!namedSaved){
    const failed=[!autosaved&&'autosave',name&&!namedSaved&&'named save'].filter(Boolean);
    throw new Error(`The rankings were applied, but saving failed: ${failed.join(', ')}.`);
  }
  return {
    savedName:name,
    subBoards:[...updates].map(([id,layout])=>({
      id,ranked:layout.tiers.reduce((count,tier)=>count+tier.items.length,0),unranked:layout.pool.length,
    })),
  };
}
window.TierForge=Object.freeze({getBoard:getRankingBoard,applyRankings});

/* Browser history for whole-board switches, so back/forward (and mouse side buttons)
   move between previously opened boards. Each entry remembers the board as it was
   left, including unsaved edits; after a reload it falls back to the saved board. */
const BOARD_HISTORY_STASH_LIMIT=20;
const boardHistoryStash=new Map();
let boardHistoryEntry=null, ignoreNextBoardPop=false;
function boardHistoryState(entry){ return {...(history.state||{}),tierforgeBoard:entry}; }
function initBoardHistory(){
  const existing=history.state?.tierforgeBoard;
  boardHistoryEntry=existing||{key:uid(),idx:0,name:null};
  if(!existing)history.replaceState(boardHistoryState(boardHistoryEntry),'');
}
function stashCurrentBoard(){
  if(!boardHistoryEntry)return;
  storeActiveSubBoard();
  boardHistoryStash.delete(boardHistoryEntry.key);
  boardHistoryStash.set(boardHistoryEntry.key,JSON.stringify(S));
  while(boardHistoryStash.size>BOARD_HISTORY_STASH_LIMIT)boardHistoryStash.delete(boardHistoryStash.keys().next().value);
}
/** Call just before S is replaced by a different board. */
function leaveBoard(savedName=null){
  closeInsp();
  if(!boardHistoryEntry)return;
  stashCurrentBoard();
  if(!boardHistoryEntry.name&&S.title){ // lets the entry reopen its saved copy after a reload
    boardHistoryEntry={...boardHistoryEntry,name:S.title};
    history.replaceState(boardHistoryState(boardHistoryEntry),'');
  }
  boardHistoryEntry={key:uid(),idx:boardHistoryEntry.idx+1,name:savedName};
  history.pushState(boardHistoryState(boardHistoryEntry),'');
}
window.addEventListener('popstate',async e=>{
  const entry=e.state?.tierforgeBoard;
  if(ignoreNextBoardPop){ ignoreNextBoardPop=false; return; }
  if(!entry||!boardHistoryEntry||entry.key===boardHistoryEntry.key)return;
  if(window.collaboration?.isActive?.()){
    ignoreNextBoardPop=true; history.go(boardHistoryEntry.idx-entry.idx);
    return toast('Leave co-op before switching boards');
  }
  stashCurrentBoard();
  boardHistoryEntry=entry;
  let board=null;
  const stashed=boardHistoryStash.get(entry.key);
  if(stashed)board=JSON.parse(stashed);
  else if(entry.name){ try{ board=await loadStoredBoard(entry.name); }catch(e){} }
  if(boardHistoryEntry!==entry)return; // another navigation happened while loading
  if(!board?.tiers)return toast('That board is no longer available');
  $$('dialog[open]').forEach(dialog=>dialog.close());
  snapshot(); S=board; prepareState(); sel.clear(); lastClicked=null; closeInsp(); persist(); render();
});
async function renderBoards(){
  const wrap=$('#boardlist'); $('#boardname').value=S.title;
  let list=[];
  try{ list=await listStoredBoards(); }catch(e){}
  wrap.innerHTML=list.length?list.map(b=>`<div class="row" data-board-row="${esc(b.name)}" style="padding:4px 0;border-bottom:1px solid var(--line)">
      <span data-board-label style="flex:1">${esc(b.name)}</span>
      <small>${new Date(b.mtime).toLocaleString()}</small>
      <button data-load="${esc(b.name)}">Load</button>
      <button data-overwrite="${esc(b.name)}" title="Click once to arm overwrite">Overwrite</button>
      <button class="danger" data-drop="${esc(b.name)}" title="Click once to arm deletion" aria-label="Delete board">✕</button></div>`).join('')
    :'<div class="muted">No saved boards yet.</div>';
  if(list.length)wrap.insertAdjacentHTML('beforeend','<div class="muted" data-board-nomatch hidden>No matching boards.</div>');
  filterBoards();
  $$('[data-board-label]',wrap).forEach(x=>x.ondblclick=()=>startInlineBoardRename(x));
  $$('button[data-load]',wrap).forEach(x=>x.onclick=async()=>{
    if(window.collaboration?.isActive?.())return toast('Leave co-op before loading another saved board');
    try{ const board=await loadStoredBoard(x.dataset.load);
      snapshot(); leaveBoard(x.dataset.load); S=board; prepareState(); sel.clear(); persist(); render(); dlgBoards.close(); }
    catch(e){ toast('Could not load that board'); } });
  $$('button[data-overwrite]',wrap).forEach(x=>x.onclick=async()=>{
    if(x.dataset.confirm!=='1'){
      x.dataset.confirm='1';
      x.textContent='Confirm';
      x.title='Click again to overwrite this board';
      return;
    }
    x.disabled=true;
    const name=x.dataset.overwrite;
    storeActiveSubBoard();
    if(!await storeBoard(name,boardWithSharedNotes())){ x.disabled=false; delete x.dataset.confirm; x.textContent='Overwrite'; return toast('Could not overwrite that board'); }
    renderBoards(); toast('Overwrote board "'+name+'"');
  });
  $$('button[data-drop]',wrap).forEach(x=>x.onclick=async()=>{
    if(x.dataset.confirm!=='1'){
      x.dataset.confirm='1';
      x.textContent='🗑️';
      x.title='Click again to delete this board';
      x.setAttribute('aria-label','Confirm delete board');
      return;
    }
    x.disabled=true;
    await removeStoredBoard(x.dataset.drop);
    renderBoards(); });
}
function filterBoards(){
  const wrap=$('#boardlist'), q=$('#boardsearch').value.trim().toLowerCase();
  const rows=$$('[data-board-row]',wrap); let shown=0;
  rows.forEach(r=>{ const hit=!q||r.dataset.boardRow.toLowerCase().includes(q); r.hidden=!hit; if(hit)shown++; });
  const none=$('[data-board-nomatch]',wrap); if(none)none.hidden=shown>0;
}
$('#boardsearch').oninput=filterBoards;
function startInlineBoardRename(label){
  const oldName=label.textContent.trim();
  const input=document.createElement('input'); input.value=oldName; input.style.flex='1';
  label.replaceWith(input); input.focus(); input.select();
  const save=async()=>{
    if(input.dataset.saving)return;
    const newName=input.value.trim();
    if(!newName)return toast('Board name cannot be empty');
    if(newName===oldName)return renderBoards();
    input.dataset.saving='1';
    try{ const resultName=await renameStoredBoard(oldName,newName);
      if(S.title===oldName){ S.title=resultName; persist(); render(); }
      renderBoards(); toast('Renamed board to "'+resultName+'"'); }
    catch(e){ delete input.dataset.saving; toast(e.message||'Could not rename that board'); }
  };
  input.onkeydown=e=>{
    if(e.key==='Enter'){e.preventDefault();save();}
    else if(e.key==='Escape')renderBoards();
  };
}
$('#btnSaveBoard').onclick=async()=>{ const n=$('#boardname').value.trim()||'Board';
  S.title=n; const ok=await saveBoard(n); renderBoards(); toast(ok?'Saved':'Could not save this board'); };

/* ============================ TIERMAKER IMPORT ============================

   TierMaker fills its item carousel from
     /api/?type=templates-v2&id=<template>&lastEdited=<ts>&variation=<n>
   which sends CORS headers only for bracketfights.com, and 403s anything that
   doesn't look like a browser. Public proxies get 403/522 on it, and reader
   proxies that *render* the page are rate-limited and silently fall back to the
   raw HTML - which has an empty carousel. So the order of preference is:

     1. the local Node runtime (npm run serve)          - always works
     2. reader proxies, in case one renders the page today
     3. the bookmarklet, which reads the already-built DOM in the user's own tab
*/
const HELPERS=['', 'http://127.0.0.1:8777', 'http://localhost:8777'];
let helperBase=null;
async function findHelper(){
  if(document.querySelector('meta[name="tierforge-runtime"][content="static"]'))return null;
  for(const base of HELPERS){
    if(base===''&&!/^https?:/.test(location.protocol))continue;   // file:// has no same-origin server
    try{ const c=new AbortController(); setTimeout(()=>c.abort(),1500);
      const r=await fetch(base+'/import',{signal:c.signal});
      if(r.ok&&(await r.json()).helper==='tierforge') return base||location.origin;
    }catch(e){}
  }
  return null;
}
/** Runs an import on the runtime as a background job and polls it for progress,
 * handing each new log line to onLine as it arrives (default: the Import
 * dialog's own #log panel) — a plain TierMaker template finishes in a couple
 * of polls, but ~600 embedded wiki images take tens of seconds, and this is
 * what lets you watch it go image by image instead of staring at a spinner. */
async function importViaHelper(base,url,embed,onLine=log,local=false,cache=false,names=null){
  const endpoint=base+'/import/start?'+new URLSearchParams({url,
    ...(embed?{embed:'1'}:{}),...(local&&!embed?{images:'1'}:{}),...(cache?{cache:'1'}:{})});
  const startRes=await fetch(endpoint,Array.isArray(names)?{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({names})
  }:undefined);
  const start=await startRes.json().catch(()=>({}));
  if(!startRes.ok||start.error) throw new Error(start.error||('HTTP '+startRes.status));
  let since=0;
  for(;;){
    await new Promise(r=>setTimeout(r,350));
    const r=await fetch(base+'/import/poll?job='+encodeURIComponent(start.job)+'&since='+since);
    const j=await r.json().catch(()=>null);
    if(!r.ok||!j) throw new Error('local runtime sent a bad response');
    (j.lines||[]).forEach(onLine);
    since=j.total??since;
    if(j.done){
      if(j.error) throw new Error(j.error);
      return j.result;
    }
  }
}

const PROXIES=[
  {name:'r.jina.ai',url:u=>'https://r.jina.ai/'+u,opts:{headers:{'x-return-format':'html'}}},
  {name:'allorigins',url:u=>'https://api.allorigins.win/raw?url='+encodeURIComponent(u),opts:{}},
  {name:'codetabs',url:u=>'https://api.codetabs.com/v1/proxy?quest='+encodeURIComponent(u),opts:{}},
];
async function fetchPage(url){
  let lastErr;
  for(const p of PROXIES){
    try{ log(`  fetching via ${p.name}…`);
      const r=await fetch(p.url(url),p.opts);
      if(!r.ok) throw new Error('HTTP '+r.status);
      const t=await r.text();
      if(t.length<500) throw new Error('empty response');
      if(/Just a moment|challenge-platform/i.test(t.slice(0,3000))) throw new Error('blocked by Cloudflare');
      log(`  ok (${(t.length/1024|0)} KB)`); return t;
    }catch(err){ lastErr=err; log(`  ${p.name} failed: ${err.message}`); }
  }
  throw lastErr||new Error('all proxies failed');
}

function nameFromUrl(u){ try{ return prettyName(decodeURIComponent(u.split('/').pop().split('?')[0])); }
  catch(e){ return 'Item'; } }

/** Pull `.character` tiles out of a TierMaker /create/ page. */
function parseCharacters(html){
  const doc=new DOMParser().parseFromString(html,'text/html'); const out=[];
  doc.querySelectorAll('.character,.draggable-container,[class*="character"]').forEach(el=>{
    let src=''; const bg=el.getAttribute('style')||'';
    const m=bg.match(/url\((?:&quot;|["'])?(.*?)(?:&quot;|["'])?\)/);
    if(m) src=m[1];
    if(!src){ const img=el.querySelector('img'); src=img?.getAttribute('src')||img?.getAttribute('data-src')||''; }
    if(!src||/^data:image\/gif/.test(src))return;
    try{ src=new URL(src,'https://tiermaker.com/').href; }catch(e){ return; }
    const label=(el.getAttribute('title')||el.getAttribute('data-name')||
      el.querySelector('.character-name,.label,.name')?.textContent||
      el.querySelector('img')?.getAttribute('alt')||'').trim();
    const key=el.id||String(out.length+1);
    if(out.some(o=>o.key===key))return;
    out.push({key,src,name:label||nameFromUrl(src)});
  });
  return out;
}
/** templateCode = "template==Label|colorIdx|id|id==…" */
function parseTemplateCode(html){
  const m=html.match(/templateCode\s*=\s*"([^"]+)"/); if(!m)return null;
  const parts=m[1].split('==');
  return {template:parts[0],
    tiers:parts.slice(1).filter(Boolean).map(seg=>{ const f=seg.split('|');
      return {label:f[0],color:TM_COLORS[(+f[1]||0)%10],ids:f.slice(2).filter(x=>x!=='')}; })};
}

function buildFrom(chars,tc,merge,meta){
  if(!merge){ leaveBoard(); S=blankState(); }
  S.source=meta.url||S.source;
  if(meta.title&&!merge) S.title=meta.title;
  const byKey={};
  for(const c of chars){
    const dup=Object.values(S.items).find(i=>i.img===c.src||i.src===c.src);
    if(dup){ byKey[c.key]=dup.id; continue; }
    const id=uid();
    S.items[id]={id,name:c.name,tags:[],description:'',notes:'',img:c.src,src:c.src,tmkey:c.key};
    byKey[c.key]=id; S.pool.push(id);
  }
  if(tc&&tc.tiers.length){
    // rebuild tiers from the saved list; anything unreferenced stays in the pool
    const known=Object.values(S.items).reduce((a,i)=>{ if(i.tmkey)a[i.tmkey]=i.id; return a; },byKey);
    const newTiers=tc.tiers.map(t=>({id:uid(),label:t.label,color:t.color,
      items:t.ids.map(k=>known[k]).filter(Boolean)}));
    if(newTiers.some(t=>t.items.length)){
      const placed=new Set(newTiers.flatMap(t=>t.items));
      S.tiers=merge?[...S.tiers,...newTiers]:newTiers;
      S.pool=S.pool.filter(i=>!placed.has(i));
      S.tiers.forEach(t=>{ if(!newTiers.includes(t)) t.items=t.items.filter(i=>!placed.has(i)); });
    }
  }
  sel.clear(); persist(); render();
}

/** "rgb(255, 127, 127)" / "#f77" -> "#ff7f7f" */
function toHex(c){
  if(!c)return '';
  c=String(c).trim();
  const m=c.match(/^rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if(m) return '#'+[1,2,3].map(i=>Math.round(+m[i]).toString(16).padStart(2,'0')).join('');
  if(/^#[0-9a-f]{3}$/i.test(c)) return '#'+[...c.slice(1)].map(x=>x+x).join('');
  return /^#[0-9a-f]{6}$/i.test(c)?c.toLowerCase():'';
}
/** nearest index into TierMaker's stock palette, for writing templateCode back */
function tmColorIndex(hex){
  const p=toHex(hex)||'#ffffff';
  const rgb=s=>[1,3,5].map(i=>parseInt(s.substr(i,2),16));
  const [r,g,b]=rgb(p);
  let best=0,bd=Infinity;
  TM_COLORS.forEach((c,i)=>{ const [R,G,B]=rgb(c);
    const d=(r-R)**2+(g-G)**2+(b-B)**2; if(d<bd){bd=d;best=i;} });
  return best;
}

const cleanTitle=t=>String(t||'').replace(/\s*[-–|]\s*TierMaker.*$/i,'')
  .replace(/^Create a\s+/i,'').replace(/\s*Tier List( Maker)?\s*$/i,'').trim();

/** The templates-v2 URL a /create/ page would call, read out of that page. */
function apiUrlFrom(html,template){
  const v=html.match(/initList\(\s*"[^"]*"\s*,\s*"[^"]*"\s*,\s*"([^"]*)"/);
  const d=html.match(/dateLastEdited\s*=\s*"([^"]*)"/);
  return 'https://tiermaker.com/api/?'+new URLSearchParams({type:'templates-v2',
    id:template, lastEdited:d?d[1]:'', variation:v?v[1]:''});
}
/** ["template",{src,id},…] — the shape templates-v2 answers with. */
function parseApiItems(data,html){
  if(typeof data==='string'){ try{ data=JSON.parse(data); }catch(e){ return []; } }
  if(!Array.isArray(data))return [];
  const base=(html||'').match(/baseTierImagePath\s*=\s*"([^"]*)"/);
  const root='https://tiermaker.com'+(base?base[1]:'');
  return data.slice(1).map((e,n)=>{
    let src='',key=String(n+1);
    if(e&&typeof e==='object'){ src=e.src||''; key=String(e.id??n+1); }
    else if(typeof e==='string'){ src=root.replace(/\/$/,'')+'/'+e; }
    if(!src)return null;
    src=new URL(src,'https://tiermaker.com/').href;
    return {key,src,name:nameFromUrl(src)};
  }).filter(Boolean);
}

/** Merge an import pack's items into the current pool without touching tiers,
 * for sources (like the STS2 wiki) that carry no tier arrangement of their own. */
function mergeItemsIntoPool(pack){
  const arr=Array.isArray(pack.items)?pack.items:Object.values(pack.items);
  let added=0;
  arr.forEach(it=>{
    const img=it.img||it.src||'';
    const duplicate=img&&Object.values(S.items).find(i=>i.img===img||i.src===img);
    if(duplicate){
      if(!duplicate.description)duplicate.description=it.description||it.notes||'';
      return;
    }
    const id=uid();
    S.items[id]={id,name:it.name||nameFromUrl(img),tags:it.tags||[],description:it.description||'',notes:it.notes||'',img,
      fallbackImg:it.fallbackImg||'',remoteFallbackImg:it.remoteFallbackImg||'',
      localImg:it.localImg||'',src:it.src||img};
    S.pool.push(id); added++;
  });
  return added;
}

/* ============================ GAME WIKI SOURCES ============================
   A small, extensible table of "this game's whole card/character list lives at
   this wiki page" sources. The right one is suggested by matching the board's
   title, but detection is only ever a convenience — every source also gets an
   explicit button, so nothing requires the guess to land. Add more games here
   as they come up; each needs its own parser wired into the runtime's /import. */
const GAME_SOURCES=[
  {id:'sts2-relics', name:'Slay the Spire 2',
   match:/\b(?:slay the spire (?:2|ii|two)|sts ?2)\b.*\brelics?\b|\brelics?\b.*\b(?:slay the spire (?:2|ii|two)|sts ?2)\b/,
   wiki:'https://slaythespire.wiki.gg/wiki/Slay_the_Spire_2:Relics_List', itemType:'relics'},
  {id:'sts2-potions', name:'Slay the Spire 2',
   match:/\b(?:slay the spire (?:2|ii|two)|sts ?2)\b.*\bpotions?\b|\bpotions?\b.*\b(?:slay the spire (?:2|ii|two)|sts ?2)\b/,
   wiki:'https://slaythespire.wiki.gg/wiki/Slay_the_Spire_2:Potions_List', itemType:'potions'},
  {id:'sts2-cards', name:'Slay the Spire 2',
   match:/\bslay the spire (?:2|ii|two)\b|\bsts ?2\b/,
   wiki:'https://slaythespire.wiki.gg/wiki/Slay_the_Spire_2:Cards_List', itemType:'cards'},
];
const normName=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]/g,'');
/* TierMaker sometimes labels its tile from the wiki filename rather than the
   human title ("80px StS2ArcaneScroll"). These aliases let that supplied
   Neow relic list resolve to the Relics List without changing the board name. */
function sourceNameKeys(value){
  const normalized=normName(value), keys=new Set([normalized]);
  let loose=normalized.replace(/^zzzzz\d+/,'').replace(/^\d+px/,'').replace(/^sts2/,'');
  if(loose) keys.add(loose);
  const repeated=/^(.+?)\1$/.exec(loose); if(repeated) keys.add(repeated[1]);
  return [...keys].filter(Boolean);
}
/** Board title first ("Slay the Spire 2 tier list"), falling back to where it
 * came from — a TierMaker board's title is often just the character name
 * ("Ironclad"), but its source URL says "…-slay-the-spire-ii-…". Punctuation
 * is normalized to spaces so "-ii-" and "II" both read as "ii". */
function detectGameSource(board){
  const hay=[board?.title,board?.source].filter(Boolean).join(' ')
    .toLowerCase().replace(/[^a-z0-9]+/g,' ');
  return GAME_SOURCES.find(g=>g.match.test(hay))||null;
}

function renderGameSources(){
  const wrap=$('#gameSources'); if(!wrap)return;
  const detected=detectGameSource(S);
  wrap.innerHTML=GAME_SOURCES.map(g=>`
    <div class="row"><button data-imp="${g.id}" class="${g===detected?'primary':'ghost'}">${g.itemType[0].toUpperCase()+g.itemType.slice(1)}</button></div>`).join('')+`
    <div class="row"><button data-relink-all class="ghost">Match images</button></div>`;
  $$('button[data-imp]',wrap).forEach(b=>b.onclick=()=>quickWikiImport(GAME_SOURCES.find(g=>g.id===b.dataset.imp)));
  $('[data-relink-all]',wrap).onclick=()=>relinkItems();
}

function quickWikiImport(src){
  $('#tmurl').value=src.wiki;
  /* Hosted mode uses the bundled catalog assets; local mode can refresh its file cache. */
  $('#localimgs').checked=!!helperBase; $('#embedimgs').checked=false;
  $('#btnFetch').click();
}
/* ============================ CATALOG PICKER ============================
   Search the bundled catalogs and add individual entries to the pool, rather
   than importing a whole list. Entries go through mergeItemsIntoPool, so an
   item already on the board is never duplicated. */
const catalogPicker={type:'all',chosen:new Map(),entries:null};
const CATALOG_RESULT_LIMIT=240;
function catalogEntries(){
  if(!catalogPicker.entries)catalogPicker.entries=Promise.all(GAME_SOURCES.map(async src=>{
    try{ return (await loadBundledCatalog(src)).items.map((it,i)=>({...it,key:`${src.id}:${i}`,itemType:src.itemType})); }
    catch(e){ console.warn(`${src.itemType} catalog unavailable:`,e); return []; }
  })).then(lists=>{ const all=lists.flat(); if(!all.length)catalogPicker.entries=null; return all; });
  return catalogPicker.entries;
}
function boardImageKeys(){
  const keys=new Set();
  Object.values(S.items).forEach(it=>{ if(it.img)keys.add(it.img); if(it.src)keys.add(it.src); });
  return keys;
}
async function renderCatalogPicker(){
  const types=['all',...GAME_SOURCES.map(g=>g.itemType)];
  $('#catalogTypes').innerHTML=types.map(t=>`<button type="button" role="radio" data-ctype="${t}"
    aria-checked="${t===catalogPicker.type}" class="${t===catalogPicker.type?'primary':'ghost'}">${t[0].toUpperCase()+t.slice(1)}</button>`).join('');
  $$('button[data-ctype]',$('#catalogTypes')).forEach(b=>b.onclick=()=>{ catalogPicker.type=b.dataset.ctype; renderCatalogPicker(); });
  const results=$('#catalogResults');
  if(!catalogPicker.entries)results.innerHTML='<div class="muted">Loading catalogs…</div>';
  const entries=await catalogEntries();
  if(!entries.length){ results.innerHTML='<div class="muted">No catalogs could be loaded.</div>'; return updateCatalogStatus(0); }
  const terms=$('#catalogQuery').value.toLowerCase().split(/\s+/).filter(Boolean);
  const matches=entries.filter(it=>(catalogPicker.type==='all'||it.itemType===catalogPicker.type)&&
    terms.every(t=>[it.name,...(it.tags||[]),it.description].join(' ').toLowerCase().includes(t)));
  const onBoard=boardImageKeys();
  results.innerHTML=matches.slice(0,CATALOG_RESULT_LIMIT).map(it=>{
    const present=onBoard.has(it.img||it.src);
    return `<button type="button" class="catalog-entry${catalogPicker.chosen.has(it.key)?' chosen':''}${present?' present':''}"
      data-ckey="${esc(it.key)}" title="${esc([it.name,(it.tags||[]).join(', '),it.description].filter(Boolean).join('\n'))}">
      <img src="${esc(it.img||it.src)}" data-fallback="${esc(it.fallbackImg||'')}" alt="" loading="lazy">
      <span class="catalog-name">${esc(it.name)}</span>
      <small>${present?'On board':esc(it.itemType)}</small></button>`;
  }).join('')||'<div class="muted">No matches.</div>';
  $$('img[data-fallback]',results).forEach(img=>img.onerror=()=>{
    const fallback=img.dataset.fallback; img.onerror=null; if(fallback)img.src=fallback; });
  const byKey=new Map(entries.map(it=>[it.key,it]));
  $$('.catalog-entry',results).forEach(b=>{
    b.onclick=()=>{ const it=byKey.get(b.dataset.ckey);
      if(catalogPicker.chosen.has(it.key))catalogPicker.chosen.delete(it.key); else catalogPicker.chosen.set(it.key,it);
      b.classList.toggle('chosen',catalogPicker.chosen.has(it.key)); updateCatalogStatus(matches.length); };
    b.ondblclick=()=>{ catalogPicker.chosen.set(b.dataset.ckey,byKey.get(b.dataset.ckey)); addChosenCatalogItems(); };
  });
  updateCatalogStatus(matches.length);
}
function updateCatalogStatus(matchCount){
  const n=catalogPicker.chosen.size;
  const shown=matchCount>CATALOG_RESULT_LIMIT?`Showing ${CATALOG_RESULT_LIMIT} of ${matchCount} — refine your search`:`${matchCount} match${matchCount===1?'':'es'}`;
  $('#catalogStatus').textContent=n?`${shown} · ${n} selected`:shown;
  $('#btnCatalogAdd').disabled=!n;
  $('#btnCatalogAdd').textContent=n>1?`Add ${n} items`:'Add selected';
}
function addChosenCatalogItems(){
  const items=[...catalogPicker.chosen.values()].map(({key,itemType,...it})=>it);
  if(!items.length)return;
  snapshot(); const added=mergeItemsIntoPool({items});
  catalogPicker.chosen.clear(); persist(); render(); dlgCatalog.close();
  toast(added?`Added ${added} item${added===1?'':'s'} to the pool`:'Already on the board');
}
$('#btnAddCatalog').onclick=()=>{
  catalogPicker.chosen.clear(); $('#catalogQuery').value='';
  const detected=detectGameSource(S); catalogPicker.type=detected?detected.itemType:'all';
  dlgCatalog.showModal(); $('#catalogQuery').focus(); renderCatalogPicker();
};
let catalogQueryTimer=0;
$('#catalogQuery').oninput=()=>{ clearTimeout(catalogQueryTimer); catalogQueryTimer=setTimeout(renderCatalogPicker,120); };
$('#catalogQuery').onkeydown=e=>{ if(e.key==='Enter'&&catalogPicker.chosen.size){ e.preventDefault(); addChosenCatalogItems(); } };
$('#btnCatalogAdd').onclick=addChosenCatalogItems;

$('#embedimgs').onchange=()=>{ if($('#embedimgs').checked) $('#localimgs').checked=false; };
$('#localimgs').onchange=()=>{ if($('#localimgs').checked) $('#embedimgs').checked=false; };

/** Inventory the board and local image cache before consulting the wiki. Items
 * already linked locally are retained; other local files and wiki entries are
 * matched by punctuation-insensitive name. Only relevant missing wiki images
 * are downloaded. Tags, notes, names and placements stay put. */
async function loadBundledCatalog(src){
  const response=await fetch(`catalogs/${src.id}.json`);
  if(!response.ok)throw new Error(`catalog unavailable (HTTP ${response.status})`);
  const catalog=await response.json();
  return {title:`${src.name} ${src.itemType}`,source:src.wiki,items:catalog.items||[],tiers:[],pool:[]};
}

async function listBrowserImages(){
  const db=await openImageDb();
  return new Promise((resolve,reject)=>{
    const request=db.transaction('images').objectStore('images').getAll();
    request.onsuccess=()=>resolve(request.result||[]);
    request.onerror=()=>reject(request.error);
  });
}

async function relinkHostedItems(sources){
  clearLog();
  const items=Object.values(S.items);
  if(!items.length)return toast('There are no items to match.');
  snapshot();
  let localMatches=0,catalogMatches=0;
  try{
    const images=await listBrowserImages(), localByName={};
    images.forEach(record=>{
      const stem=record.name.replace(/\.[^.]+$/,'');
      [stem,stem.replace(/^[^_]+_/,'')].flatMap(sourceNameKeys)
        .forEach(key=>{ if(key&&!localByName[key])localByName[key]=record; });
    });
    items.forEach(it=>{
      const record=sourceNameKeys(it.name).map(key=>localByName[key]).find(Boolean);
      if(record){ it.localImg=BROWSER_IMAGE_PREFIX+encodeURIComponent(record.path); localMatches++; }
    });
  }catch(e){ log('Browser image library unavailable: '+e.message); }
  for(const src of (Array.isArray(sources)?sources:[sources])){
    try{
      const pack=await loadBundledCatalog(src), byName={};
      pack.items.forEach(entry=>sourceNameKeys(entry.name).forEach(key=>{byName[key]=entry;}));
      items.forEach(it=>{
        const wiki=sourceNameKeys(it.name).map(key=>byName[key]).find(Boolean);
        if(!wiki)return;
        const hostedImage=wiki.img||wiki.src;
        if(!hostedImage)return;
        if(it.img&&it.img!==hostedImage&&/tiermaker\.com/i.test(it.img))it.remoteFallbackImg=it.img;
        it.img=hostedImage; it.fallbackImg=wiki.fallbackImg||wiki.src||'';
        it.description=wiki.description||wiki.notes||it.description||''; catalogMatches++;
      });
    }catch(e){ log(`${src.itemType} catalog unavailable: ${e.message}`); }
  }
  persist(); render();
  log(`Matched ${catalogMatches} catalog image${catalogMatches===1?'':'s'} and ${localMatches} browser image fallback${localMatches===1?'':'s'}.`);
  toast(`Matched ${catalogMatches} catalog · ${localMatches} local`);
}

async function relinkItems(sources=GAME_SOURCES){
  if(helperBase===null) helperBase=await findHelper();
  if(!helperBase) return relinkHostedItems(sources);
  clearLog();
  const items=Object.values(S.items);
  if(!items.length) return toast('There are no items to relink.');
  toast(`Scanning ${items.length} board item(s)…`);
  const localByName={};
  const localFiles=new Set();
  try{
    const r=await fetch(helperBase+'/images');
    if(!r.ok) throw new Error('HTTP '+r.status);
    const files=(await r.json()).images||[];
    files.forEach(file=>{
      file=String(file).replace(/^\/+/, '');
      localFiles.add(file);
      const stem=file.split('/').pop().replace(/\.[^.]+$/,'');
      const candidates=[stem,stem.replace(/^[^_]+_/,'')];
      candidates.forEach(name=>{ if(name&&!localByName[normName(name)]) localByName[normName(name)]=file; });
    });
    log(`Scanned ${files.length} locally saved image file(s).`);
  }catch(e){ log('Could not scan local images: '+e.message); }
  const alreadyLocal=[]; const localMatches=[]; const unresolved=[];
  snapshot();
  items.forEach(it=>{
    const current=String(it.img||'').replace(/^\/+/, '');
    if(localFiles.has(current)){ alreadyLocal.push(it); return; }
    const local=localByName[normName(it.name)];
    if(local){ it.img=local; localMatches.push(it); }
    else unresolved.push(it);
  });
  log(`${alreadyLocal.length} item(s) already point to saved files; ${localMatches.length} more matched the local cache.`);

  let wikiMatches=[]; let missed=[...unresolved];
  const wikiSources=Array.isArray(sources)?sources:(sources?[sources]:[]);
  for(const src of wikiSources){
    const needsDescription=items.filter(it=>!it.description);
    if(!missed.length&&!needsDescription.length) break;
    const lookupCount=new Set([...missed,...needsDescription]).size;
    log(`Checking ${lookupCount} item(s) against ${src.itemType||src.name} wiki metadata…`);
    try{
      const catalog=await importViaHelper(helperBase,src.wiki,false,log);
      const wikiByName={};
      (Array.isArray(catalog.items)?catalog.items:Object.values(catalog.items))
        .forEach(it=>{ sourceNameKeys(it.name).forEach(key=>{ wikiByName[key]=it; }); });
      const wikiItem=it=>sourceNameKeys(it.name).map(key=>wikiByName[key]).find(Boolean);
      needsDescription.forEach(it=>{
        const wiki=wikiItem(it);
        if(wiki)it.description=wiki.description||wiki.notes||'';
      });
      const matches=missed.filter(wikiItem);
      missed=missed.filter(it=>!wikiItem(it));
      log(`${matches.length} item(s) matched the ${src.itemType||src.name} catalog.`);
      if(matches.length){
        log(`Saving only those ${matches.length} wiki image(s)…`);
        const pack=await importViaHelper(helperBase,src.wiki,false,log,true,true,
          matches.map(it=>it.name));
        const savedByName={};
        (Array.isArray(pack.items)?pack.items:Object.values(pack.items))
          .filter(it=>/^\/?Images\//i.test(it.img||''))
          .forEach(it=>{ sourceNameKeys(it.name).forEach(key=>{ savedByName[key]=it; }); });
        const saved=[]; const failed=[];
        matches.forEach(it=>{
          const w=sourceNameKeys(it.name).map(key=>savedByName[key]).find(Boolean);
          if(w){
            if(it.img&&it.img!==w.img&&/tiermaker\.com/i.test(it.img))it.remoteFallbackImg=it.img;
            it.img=w.img; it.fallbackImg=w.src||''; it.src=w.src||w.img||it.src;
            it.description=w.description||w.notes||it.description||''; saved.push(it);
          }
          else failed.push(it);
        });
        wikiMatches.push(...saved); missed.push(...failed);
        if(failed.length) log(`${failed.length} matched wiki image(s) could not be saved and were left unchanged.`);
      }
    }catch(e){
      log(`${src.itemType||src.name} wiki lookup unavailable: ${e.message}`);
    }
  }
  persist(); render();
  const relinked=localMatches.length+wikiMatches.length;
  toast(`Relinked ${relinked} item(s); ${alreadyLocal.length} already local`+
    (missed.length?`; ${missed.length} left unchanged`:''));
  if(missed.length) log('Left unchanged (local/custom or not on this wiki): '+missed.map(it=>it.name).join(', '));
}

/* Imported lists often point at fresh remote URLs even though the same images
 * are already cached locally. Reuse the normal relinker after an import so a
 * refresh does not turn a board back into a remote-only board. The wiki lookup
 * is only attempted when the board identifies a supported game; local cache
 * matching works for every imported list. */
async function autoRelinkImportedItems(){
  if(!$('#autorelink')?.checked || !Object.keys(S.items).length) return;
  log('Auto-relinking imported items to saved images…');
  await relinkItems();
}

$('#btnFetch').onclick=async()=>{
  const raw=$('#tmurl').value.trim(); if(!raw)return toast('Paste a URL first');
  clearLog(); const btn=$('#btnFetch'); btn.disabled=true;
  const url=raw.split('#')[0].replace(/^http:/,'https:');
  try{
    if(/slaythespire\.wiki\.gg\//i.test(url)){
      const wikiItemType=/relics?_list/i.test(url)?'relics':/potions?_list/i.test(url)?'potions':'cards';
      const gameSource=GAME_SOURCES.find(src=>src.itemType===wikiItemType);
      if(helperBase===null) helperBase=await findHelper();
      let pack;
      if(helperBase){
        log('Using local runtime at '+helperBase+' …');
        pack=await importViaHelper(helperBase,url,$('#embedimgs').checked,log,$('#localimgs').checked);
      }else{
        log(`Loading bundled ${wikiItemType} catalog…`);
        pack=await loadBundledCatalog(gameSource);
      }
      if($('#mergeimp').checked){ snapshot(); const added=mergeItemsIntoPool(pack);
        log(`Merged ${added} new ${wikiItemType} into the pool (${pack.items.length-added} already present).`); }
      else { leaveBoard(); S=normalize(pack); log(`Imported ${pack.items.length} ${wikiItemType}.`); }
      sel.clear(); persist(); render(); clearLog(); dlgImport.close();
      return toast('Imported '+pack.items.length+' '+wikiItemType);
    }

    if(!/tiermaker\.com\/(list|create)\//i.test(url))
      throw new Error('Not a tiermaker.com /list/ or /create/ URL, or a slaythespire.wiki.gg page');
    if(/[?&]ref=list-remix/i.test(raw)){
      log('Note: a ?ref=list-remix link carries no list id — TierMaker keeps the');
      log('cloned arrangement in your browser\'s localStorage, so nothing outside');
      log('your tab can read it. You will get the template with empty tiers.');
      log('For the placements: use the bookmarklet on that page, or paste the');
      log('original /list/… link here instead.');
      log('');
    }

    /* --- 1. local runtime: does the whole job server-side --- */
    if(helperBase===null) helperBase=await findHelper();
    if(helperBase){
      log('Using local runtime at '+helperBase+' …');
      const pack=await importViaHelper(helperBase,url,$('#embedimgs').checked,log,$('#localimgs').checked);
      leaveBoard(); S=normalize(pack); sel.clear(); persist(); render(); await autoRelinkImportedItems();
      log(`Imported ${pack.items.length} items into ${pack.tiers.length} tiers.`);
      return toast('Imported '+pack.items.length+' items');
    }

    /* --- 2. proxies --- */
    log('No local runtime—trying public proxies.');
    let tc=null,template='',title='';
    if(/\/list\//i.test(url)){
      log('Reading list page…');
      const listHtml=await fetchPage(url);
      tc=parseTemplateCode(listHtml);
      title=cleanTitle((listHtml.match(/<title>([^<]*)<\/title>/i)||[])[1]);
      if(!tc) log('! no templateCode found — importing the template only');
      template=tc?tc.template:'';
      if(!template){ const m=url.match(/\/list\/[^/]+\/([^/]+)/); template=m?m[1]:''; }
    } else { const m=url.match(/\/create\/([^/?#]+)/); template=m?m[1]:''; }
    if(!template) throw new Error('could not work out the template name');
    log('Template: '+template);

    log('Reading template page…');
    const tplHtml=await fetchPage('https://tiermaker.com/create/'+template);
    let chars=parseCharacters(tplHtml);
    if(chars.length) log(`Found ${chars.length} items in the rendered page`);
    else{
      log('Page came back unrendered — asking the templates-v2 API…');
      try{ chars=parseApiItems(await fetchPage(apiUrlFrom(tplHtml,template)),tplHtml);
           log(`API returned ${chars.length} items`); }
      catch(e){ log('  API through a proxy failed: '+e.message); }
    }
    if(!chars.length) throw new Error('no items came back');
    title=title||cleanTitle((tplHtml.match(/<title>([^<]*)<\/title>/i)||[])[1])||template;
    buildFrom(chars,tc,$('#mergeimp').checked,{url,title});
    log(`Imported ${chars.length} items into ${S.tiers.length} tiers.`);
    if($('#embedimgs').checked) await embedAll(log);
    await autoRelinkImportedItems();
    toast('Imported '+chars.length+' items');
  }catch(err){
    log('ERROR: '+err.message);
    if(/tiermaker\.com/i.test(url))log('Use “Grab from page” if TierMaker blocks the URL import.');
  }
  finally{ btn.disabled=false; }
};

$('#btnParsePaste').onclick=()=>{
  const txt=$('#pastegrab').value.trim();
  if(txt.length<50)return toast('Paste the bookmarklet output first');
  if(txt[0]==='{'||txt[0]==='[') return loadJSON(txt,false);
  const html=txt;
  const chars=parseCharacters(html), tc=parseTemplateCode(html);
  if(!chars.length&&!tc){
    $('#grabhint').textContent = /initList\(/.test(html)
      ? 'That is the raw page source — its items are added by JavaScript. Use the bookmarklet.'
      : 'Nothing recognisable in that text.';
    return;
  }
  if(!chars.length) $('#grabhint').textContent='Tiers only — no items in that paste.';
  const title=cleanTitle((html.match(/<title>([^<]*)<\/title>/i)||[])[1]);
  buildFrom(chars,tc,$('#mergepaste').checked,{title});
  autoRelinkImportedItems().catch(error=>log('Image matching failed: '+error.message));
  toast(`Parsed ${chars.length} items${tc?` + ${tc.tiers.length} tiers`:''}`);
};

/* The bookmarklet runs ON tiermaker.com, so /create/ and /api/ are same-origin:
   no CORS, no Cloudflare challenge, no reader proxy.

   It captures the arrangement that is actually on screen by reading the built
   .tier-row elements - label text, the label holder's real background colour, and
   the item ids in each row. That is what makes ?ref=list-remix work: TierMaker's
   clone button stashes the list in localStorage[<template>TierListMakerCode] and
   the create page rebuilds the rows from it, so by the time you click this the
   list is right there in the DOM. It also picks up any rearranging you have done
   by hand. templateCode and that localStorage key are read as fallbacks, and the
   item catalogue comes from templates-v2. */
const bookmarklet='javascript:'+[
"(function(){var L=location.href,H=document.documentElement.innerHTML,",
"TC=(H.match(/templateCode\\s*=\\s*\"([^\"]+)\"/)||[])[1]||'',",
"P=location.pathname.split('/').filter(Boolean),X=P.indexOf('create'),Y=P.indexOf('list'),",
"T=TC?TC.split('==')[0]:(X>=0?(P[X+1]||''):(Y>=0?(P[Y+2]||P[Y+1]||''):'')),",
"LS='';try{LS=localStorage.getItem(T+'TierListMakerCode')||''}catch(e){}",
"R=function(){return [].map.call(document.querySelectorAll('.tier-row'),function(r){",
"var h=r.querySelector('.label-holder'),l=r.querySelector('.label');",
"return{label:((l||h||{}).textContent||'').trim(),color:h?getComputedStyle(h).backgroundColor:'',",
"ids:[].map.call(r.querySelectorAll('.character'),function(c){return c.id})}})",
".filter(function(x){return x.ids.length||x.label})},",
"D=function(){return [].map.call(document.querySelectorAll('.character'),function(e,n){",
"var m=(e.getAttribute('style')||'').match(/url\\(['\"]?(.*?)['\"]?\\)/),i=e.querySelector('img');",
"return{key:e.id||String(n+1),src:m?m[1]:(i?i.src:''),name:e.title||(i?i.alt:'')||''}}).filter(function(x){return x.src})},",
"F=function(c){var rows=R(),o=JSON.stringify({tierforge:1,title:document.title,url:L,",
"chars:c,rows:rows,templateCode:TC||LS});",
"var msg='TierForge: copied '+c.length+' items'+(rows.length?' and '+rows.length+' tiers':'')+'. Paste it into the Grab tab.';",
"var q=function(){prompt('TierForge: clipboard access was denied. Copy this payload, then paste it into the Grab tab:',o)};",
"if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(o).then(function(){alert(msg)},q);else q()};",
"fetch('/create/'+T).then(function(r){return r.text()}).then(function(h){",
"var v=(h.match(/initList\\(\\s*\"[^\"]*\"\\s*,\\s*\"[^\"]*\"\\s*,\\s*\"([^\"]*)\"/)||[])[1]||'',",
"d=(h.match(/dateLastEdited\\s*=\\s*\"([^\"]*)\"/)||[])[1]||'',",
"b=(h.match(/baseTierImagePath\\s*=\\s*\"([^\"]*)\"/)||[])[1]||'';",
"return fetch('/api/?type=templates-v2&id='+encodeURIComponent(T)+'&lastEdited='+encodeURIComponent(d)+'&variation='+encodeURIComponent(v))",
".then(function(r){return r.json()}).then(function(j){return j.slice(1).map(function(e,n){",
"var s=typeof e==='string'?(b.replace(/\\/$/,'')+'/'+e):((e&&e.src)||'');",
"return{key:String((e&&e.id)||n+1),src:s,name:''}}).filter(function(x){return x.src})})})",
".then(function(c){F(c.length?c:D())},function(){var c=D();c.length?F(c):alert('TierForge: nothing found on this page')})})()"
].join('');
$('#bmk').setAttribute('href',bookmarklet);
async function copyBookmarklet(e){
  e?.preventDefault();
  try{ await navigator.clipboard.writeText(bookmarklet); toast('Bookmark code copied'); }
  catch(err){
    const code=prompt('Copy this code into a new bookmark\'s URL field:',bookmarklet);
    if(code!==null) toast('Copy the shown code into a bookmark URL');
  }
}
$('#bmk').onclick=copyBookmarklet;
$('#copyBmk').onclick=copyBookmarklet;

/* JSON in ------------------------------------------------------- */
$('#btnParseJson').onclick=()=>loadJSON($('#pastejson').value,false);
$('#btnJsonFile').onclick=()=>$('#jsonfile').click();
$('#jsonfile').onchange=e=>e.target.files[0]?.text().then(t=>loadJSON(t,false));
function loadJSON(text,quiet){
  let o; try{ o=JSON.parse(text); }catch(err){ return toast('Invalid JSON: '+err.message); }
  snapshot();
  if(Array.isArray(o)){ // a raw templates-v2 response pasted straight in
    const chars=parseApiItems(o,'');
    if(!chars.length) return toast('That array holds no items');
    buildFrom(chars,null,false,{title:cleanTitle(String(o[0]||''))||'Imported template'});
    dlgImport.close(); return toast('Imported '+chars.length+' items');
  }
  if(o.chars){ // bookmarklet payload
    // Rows scraped off the live page beat templateCode: they carry the arrangement
    // actually on screen (remix pages, hand-rearranged pages) and the real colours.
    const tc = (o.rows&&o.rows.length&&o.rows.some(r=>r.ids&&r.ids.length))
      ? {tiers:o.rows.map((r,i)=>({label:r.label||String(i+1),
          color:toHex(r.color)||TM_COLORS[i%10], ids:(r.ids||[]).map(String)}))}
      : (o.templateCode?parseTemplateCode('templateCode = "'+o.templateCode+'"'):null);
    const abs=s=>{ try{ return new URL(s,'https://tiermaker.com/').href; }catch(e){ return s; } };
    buildFrom(o.chars.filter(c=>c.src).map(c=>({...c,src:abs(c.src),name:c.name||nameFromUrl(c.src)})),tc,
      $('#mergepaste')?.checked||false,{url:o.url,title:cleanTitle(o.title)});
    autoRelinkImportedItems().catch(error=>log('Image matching failed: '+error.message));
    dlgImport.close();
    return toast(`Imported ${o.chars.length} items`+(tc?` into ${tc.tiers.length} tiers`:''));
  }
  if(o.items&&o.tiers){ // full board / import pack
    leaveBoard(); S=normalize(o); prepareState(); sel.clear(); persist(); render(); dlgImport.close();
    return toast('Loaded "'+S.title+'"');
  }
  toast('Unrecognised JSON shape');
}
function normalize(o){
  const st=blankState(); st.title=o.title||st.title; st.source=o.source||'';
  if(o.opts)Object.assign(st.opts,o.opts);
  delete st.opts.size;
  st.items={}; const map={};
  const arr=Array.isArray(o.items)?o.items:Object.values(o.items);
  arr.forEach(it=>{ const id=it.id||uid();
    st.items[id]={id,name:it.name||nameFromUrl(it.img||''),tags:it.tags||[],
      description:it.description||'',notes:it.notes||'',img:it.img||it.src||'',fallbackImg:it.fallbackImg||'',
      remoteFallbackImg:it.remoteFallbackImg||'',localImg:it.localImg||'',
      src:it.src||'',tmkey:it.tmkey||it.key||''};
    map[it.id||'']=id; if(it.key)map[it.key]=id; if(it.tmkey)map[it.tmkey]=id; });
  const tierMap={};
  st.tiers=(o.tiers||[]).map((t,i)=>{ const id=uid(); if(t.id)tierMap[t.id]=id;
    return {id,label:t.label??t.name??String(i),color:t.color||TM_COLORS[i%10],
      sameLevelId:typeof t.sameLevelId==='string'&&t.sameLevelId?t.sameLevelId:undefined,
      items:(t.items||t.ids||[]).map(x=>map[x]||(st.items[x]?x:null)).filter(Boolean)};
  });
  if(!st.tiers.length)st.tiers=blankState().tiers;
  const placed=new Set(st.tiers.flatMap(t=>t.items));
  st.pool=(o.pool||[]).map(x=>map[x]||x).filter(x=>st.items[x]&&!placed.has(x));
  Object.keys(st.items).forEach(id=>{ if(!placed.has(id)&&!st.pool.includes(id))st.pool.push(id); });
  if(Array.isArray(o.subBoards)&&o.subBoards.length){
    const remapIds=ids=>(ids||[]).map(id=>map[id]||(st.items[id]?id:null)).filter(Boolean);
    st.subBoards=o.subBoards.map((sub,i)=>({id:sub.id||uid(),name:sub.name||`Alternative ${i+1}`,
      itemNotes:Object.fromEntries(Object.entries(sub.itemNotes||{})
        .map(([id,note])=>[map[id]||id,note]).filter(([id])=>Object.hasOwn(st.items,id))),
      layout:{tiers:(sub.layout?.tiers||[]).map(t=>({id:tierMap[t.id]||t.id,items:remapIds(t.items)})),
        pool:remapIds(sub.layout?.pool)}}));
    st.activeSubBoardId=o.activeSubBoardId;
  }
  return st;
}

/* plain text ---------------------------------------------------- */
$('#btnParseText').onclick=()=>{
  const lines=$('#pastetext').value.split('\n').map(s=>s.trim()).filter(Boolean);
  if(!lines.length)return; snapshot();
  lines.forEach(l=>{ const [name,tags,description,notes]=l.split('|').map(s=>(s||'').trim());
    const id=uid(); S.items[id]={id,name,tags:tags?tags.split(',').map(s=>s.trim()).filter(Boolean):[],
      description:description||'',notes:notes||'',img:'',src:''}; S.pool.push(id); });
  persist(); render(); toast('Added '+lines.length+' items');
};

/* ============================ EXPORT ============================ */
function download(name,blob){ const a=document.createElement('a');
  a.href=URL.createObjectURL(blob); a.download=name; a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),5000); }
const slug=s=>(s||'tierlist').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
function resetExportDialog(){
  $('#explog').hidden=true; $('#explog').textContent='';
  $('#expout').hidden=true; $('#expout').value=''; $('#expCopy').hidden=true;
}
function showExportStatus(message,html=false){
  const el=$('#explog'); el.hidden=false;
  if(html)el.innerHTML=message; else el.textContent=message;
}
function showExportText(value){
  $('#expout').value=value; $('#expout').hidden=false; $('#expCopy').hidden=false;
}

$('#expJson').onclick=()=>{ const out=JSON.stringify(boardWithSharedNotes(),null,1);
  download(slug(S.title)+'.tierforge.json',new Blob([out],{type:'application/json'}));
  toast('Board JSON downloaded'); };
$('#expMd').onclick=()=>{ let s=`# ${S.title}\n\n`;
  const itemLine=id=>{ const it=S.items[id], notes=itemNotes(it);
    return `- ${it.name}${it.tags?.length?` _(${it.tags.join(', ')})_`:''}`
      +`${it.description?` — ${it.description}`:''}${notes?` _(${notes})_`:''}`; };
  S.tiers.forEach(t=>{ s+=`## ${t.label}\n`;
    s+=t.items.map(itemLine).join('\n')||'- _(empty)_'; s+='\n\n'; });
  if(S.pool.length)s+=`## Unranked\n`+S.pool.map(itemLine).join('\n')+'\n';
  showExportText(s); };
$('#expCsv').onclick=()=>{ const q=v=>`"${String(v??'').replace(/"/g,'""')}"`;
  let s='tier,rank,name,tags,description,notes,image\n';
  S.tiers.forEach(t=>t.items.forEach((i,n)=>{ const it=S.items[i];
    s+=[q(t.label),n+1,q(it.name),q((it.tags||[]).join('; ')),q(it.description),q(itemNotes(it)),q(it.img)].join(',')+'\n'; }));
  S.pool.forEach((i,n)=>{ const it=S.items[i];
    s+=[q(''),n+1,q(it.name),q((it.tags||[]).join('; ')),q(it.description),q(itemNotes(it)),q(it.img)].join(',')+'\n'; });
  showExportText(s);
  download(slug(S.title)+'.csv',new Blob([s],{type:'text/csv'})); };
$('#expCopy').onclick=()=>{ $('#expout').select(); navigator.clipboard.writeText($('#expout').value);
  toast('Copied'); };

/* ---- back to TierMaker -------------------------------------------------
   TierMaker's own "clone this list" button does exactly one thing:
     localStorage.setItem(template + "TierListMakerCode", templateCode)
   then sends you to /create/<template>?ref=list-remix, which rebuilds the rows
   from it. So a board that came from a TierMaker template can be pushed back
   the same way - we just have to regenerate the code and write that key. */
function templateCodeFor(){
  const tpl=(S.source.match(/tiermaker\.com\/(?:list\/[^/]+|create)\/([^/?#]+)/i)||[])[1]
    || Object.values(S.items).map(i=>i.src||'').map(s=>(s.match(/template_images\/[^/]+\/[^/]+\/([^/]+)\//)||[])[1]).find(Boolean);
  if(!tpl) return null;
  const rows=S.tiers.map(t=>[t.label.replace(/[|=]/g,' '),tmColorIndex(t.color),
    ...t.items.map(id=>S.items[id]?.tmkey).filter(Boolean)]);
  const lost=Object.keys(S.items).filter(id=>!S.items[id].tmkey).length;
  return {tpl, code:[tpl,...rows.map(r=>r.join('|'))].join('=='), lost,
    placed:rows.reduce((a,r)=>a+r.length-2,0)};
}
$('#expTm').onclick=()=>{
  const r=templateCodeFor();
  const el=$('#explog');
  el.hidden=false;
  if(!r){ el.textContent='This board did not come from a TierMaker template.';
    $('#expout').value=''; $('#expout').hidden=true; $('#expCopy').hidden=true; return; }
  showExportText(r.code);
  const url='https://tiermaker.com/create/'+r.tpl+'?ref=list-remix';
  const push='javascript:'+["(function(){try{localStorage.setItem(",
    JSON.stringify(r.tpl+'TierListMakerCode'),",",JSON.stringify(r.code),
    ");location.href=",JSON.stringify(url),
    "}catch(e){alert('TierForge: could not write to TierMaker storage - '+e)}})()"].join('');
  el.innerHTML=`Rebuilt TierMaker code for <b>${esc(r.tpl)}</b> — ${r.placed} placed item(s)`
    +(r.lost?`, ${r.lost} of your own item(s) can't go back (TierMaker only knows its own template)`:'')
    +`.<br><br>Open <a href="${esc(url)}" target="_blank">${esc(url)}</a> first, then click this
      once you are on tiermaker.com: <a id="push" style="font-weight:700;padding:2px 8px;
      background:var(--panel2);border:1px solid var(--line);border-radius:6px">⬆ TierForge push</a>
      — drag it to your bookmarks bar to reuse it.<br>
      <small class="muted">It writes the same localStorage key TierMaker's own clone button uses,
      then reloads the remix page. Tier colours snap to TierMaker's ten stock rows.</small>`;
  $('#push').setAttribute('href',push);
};

/* image proxy that returns CORS headers, so canvas stays untainted */
const isRemote=u=>/^https?:\/\//i.test(u);
const corsUrl=u=>isRemote(u)
  ? (document.querySelector('meta[name="tierforge-runtime"][content="static"]')
      ? '/image?url='+encodeURIComponent(u)
      : 'https://images.weserv.nl/?url='+encodeURIComponent(u.replace(/^https?:\/\//,''))) : u;
function loadImg(src,anon){ return new Promise(res=>{ const i=new Image();
  // crossOrigin on a file:// or relative src throws "unique security origin" - only set it
  // when the request really is cross-origin.
  if(anon) i.crossOrigin='anonymous';
  i.onload=()=>res(i); i.onerror=()=>res(null); i.src=src; }); }
async function loadForCanvas(source){
  const candidates=typeof source==='object'?itemImageCandidates(source):[source];
  for(const candidate of candidates){
    let src=candidate;
    try{ if(isBrowserImage(src))src=await browserImageUrl(src); }catch(e){ continue; }
    if(!src)continue;
    const image=isRemote(src)
      ? (await loadImg(corsUrl(src),true))||(await loadImg(src,true))
      : await loadImg(src,false);
    if(image)return image;
  }
  return null;
}

$('#expEmbed').onclick=()=>embedAll(m=>showExportStatus(m));
async function embedAll(report=()=>{}){
  const list=Object.values(S.items).filter(i=>i.img&&isRemote(i.img));
  if(!list.length){ report('Everything is already embedded.'); return; }
  let ok=0,fail=0;
  for(const it of list){
    report(`Embedding ${ok+fail+1}/${list.length}…`);
    try{ const r=await fetch(corsUrl(it.img)); if(!r.ok)throw 0;
      const b=await r.blob();
      it.img=await new Promise(res=>{ const fr=new FileReader(); fr.onload=()=>res(fr.result); fr.readAsDataURL(b); });
      ok++; }catch(e){ fail++; }
  }
  persist(); render(); report(`Embedded ${ok} image${ok===1?'':'s'}${fail?`, ${fail} failed`:''}.`);
}

function blobDataUrl(blob){ return new Promise((resolve,reject)=>{
  const reader=new FileReader(); reader.onload=()=>resolve(reader.result); reader.onerror=()=>reject(reader.error);
  reader.readAsDataURL(blob);
}); }
async function portableBoardForPng(){
  storeActiveSubBoard();
  const board=structuredClone(boardWithSharedNotes());
  await Promise.all(Object.values(board.items).map(async item=>{
    if(!isBrowserImage(item.localImg))return;
    try{ const record=await browserImageRecord(item.localImg);
      if(record?.blob)item.localImg=await blobDataUrl(record.blob); }
    catch(e){ item.localImg=''; }
  }));
  return board;
}

$('#expPng').onclick=async()=>{
  const el=$('#explog'); el.hidden=false; el.textContent='Loading images…';
  const scale=Number($('#pngScale').value)||4;
  const S_=S, subBoardName=activeSubBoard()?.name||'Main',
    exportTitle=`${S_.title} — ${subBoardName}`,
    tileSize=TILE_SIZE, pad=3, labelw=Math.max(120,tileSize*1.6);
  const perRow=Math.max(4,Math.round(1400/(tileSize+pad)));
  const cvs=document.createElement('canvas'), ctx=cvs.getContext('2d');
  const rows=S_.tiers.map(t=>({...t,lines:Math.max(1,Math.ceil(t.items.length/perRow))}));
  const width=labelw+perRow*(tileSize+pad)+pad;
  const height=rows.reduce((a,r)=>a+r.lines*(tileSize+pad)+pad,0)+40;
  // Use a larger backing canvas while keeping all drawing coordinates in board pixels.
  // This preserves the layout but produces a sharper, print-friendly PNG.
  cvs.width=width*scale; cvs.height=height*scale;
  ctx.scale(scale,scale);
  ctx.imageSmoothingEnabled=true;
  ctx.imageSmoothingQuality='high';
  ctx.fillStyle='#0f1115'; ctx.fillRect(0,0,width,height);
  ctx.font='bold 20px Segoe UI,sans-serif'; ctx.fillStyle='#e7eaf0'; ctx.textBaseline='middle';
  ctx.fillText(exportTitle,10,20);
  const cache=new Map(); let y=40, failed=0;
  for(const r of rows){
    const h=r.lines*(tileSize+pad)+pad;
    ctx.fillStyle=r.color; ctx.fillRect(0,y,labelw,h);
    ctx.fillStyle='#111'; ctx.font='bold 18px Segoe UI,sans-serif';
    ctx.textAlign='center';
    wrapText(ctx,r.label,labelw/2,y+h/2,labelw-12,20);
    ctx.textAlign='left';
    for(let k=0;k<r.items.length;k++){
      const it=S_.items[r.items[k]]; if(!it)continue;
      const x=labelw+pad+(k%perRow)*(tileSize+pad), yy=y+pad+Math.floor(k/perRow)*(tileSize+pad);
      ctx.fillStyle='#000'; ctx.fillRect(x,yy,tileSize,tileSize);
      let drawnImage=null;
      if(itemImageCandidates(it).length){ const imageKey=itemImageCandidates(it).join('|');
        if(!cache.has(imageKey))cache.set(imageKey,await loadForCanvas(it));
        const img=cache.get(imageKey);
        if(img){ const s=Math.min(tileSize/img.width,tileSize/img.height);
          ctx.drawImage(img,x+(tileSize-img.width*s)/2,yy+(tileSize-img.height*s)/2,img.width*s,img.height*s);
          drawnImage=img; }
        else failed++; }
      if(!drawnImage){ ctx.fillStyle='#e7eaf0'; ctx.font='11px Segoe UI,sans-serif';
        ctx.textAlign='center'; wrapText(ctx,it.name,x+tileSize/2,yy+tileSize/2,tileSize-6,12); ctx.textAlign='left'; }
      el.textContent='Drawing…';
    }
    y+=h;
  }
  try{
    el.textContent='Packing editable board data into the PNG…';
    const png=await new Promise((resolve,reject)=>cvs.toBlob(blob=>blob?resolve(blob):reject(new Error('PNG encoding failed')),'image/png'));
    const board=await portableBoardForPng();
    const packed=TierForgePng.embed(await png.arrayBuffer(),board);
    download(slug(`${S_.title}-${subBoardName}`)+'.png',new Blob([packed],{type:'image/png'}));
    el.textContent=`Downloaded editable PNG${failed?` · ${failed} image${failed===1?'':'s'} could not be drawn`:''}.`;
  }catch(err){ el.textContent='PNG export failed: '+err.message; }
};
function wrapText(ctx,text,x,y,maxw,lh){
  const words=String(text).split(/\s+/), lines=[]; let cur='';
  for(const w of words){ const t=cur?cur+' '+w:w;
    if(ctx.measureText(t).width>maxw&&cur){ lines.push(cur); cur=w; } else cur=t; }
  if(cur)lines.push(cur);
  const start=y-(lines.length-1)*lh/2;
  lines.slice(0,6).forEach((l,i)=>ctx.fillText(l,x,start+i*lh));
}

/* ============================ BOOT ============================ */
(async()=>{
  helperBase=await findHelper();
  updateRuntimeStatus();
  try{ S=await loadStoredBoard(AUTOSAVE); }catch(e){}
  if(!S||!S.tiers)S=blankState();
  const hadSize=Object.prototype.hasOwnProperty.call(S.opts||{},'size');
  prepareState();
  if(hadSize)persist();
  initBoardHistory();
  render();
  await window.collaboration?.boot?.();
  if(!helperBase&&!hasBrowserStorage)warnNoStorage();
})();
