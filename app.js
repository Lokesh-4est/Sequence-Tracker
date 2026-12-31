(() => {
  const colors = {
    Planned:{color:"#64748b",opacity:85},
    Released:{color:"#2563eb",opacity:100},
    "In Progress":{color:"#f59e0b",opacity:100},
    Manufactured:{color:"#7c3aed",opacity:100},
    Installed:{color:"#16a34a",opacity:100},
    Blocked:{color:"#dc2626",opacity:100}
  };
  const statuses = Object.keys(colors);
  const psetConfig = { libraryName:"4EST Sequence Tracker", definitionName:"Assembly Sequence" };
  const nonGeometryClasses = new Set(["IFCELEMENTASSEMBLY","IFCPROJECT","IFCSITE","IFCBUILDING","IFCBUILDINGSTOREY","IFCSPACE","IFCSYSTEM","IFCZONE","IFCGROUP"]);
  const state = { assemblies: [], workspace: null, project: null, accessToken: "", storage: null, storagePromise: null, selectedId: "", allObjectIds: [], renderableObjectIds: [], dirtyIds:new Set(), pendingWriteIds:new Set(), saveInFlight:false };
  const $ = id => document.getElementById(id);
  const els = { status:$("connectionStatus"), diagnostics:$("diagnostics"), refresh:$("refreshButton"), import:$("importInput"), importToTrimble:$("importToTrimbleButton"), export:$("exportButton"), template:$("templateButton"), exact:$("showExactButton"), upto:$("showUpToButton"), color:$("colorButton"), sequenceFilter:$("sequenceFilter"), search:$("searchInput"), rows:$("assemblyRows"), total:$("totalCount"), sequenced:$("sequencedCount"), progress:$("progressCount"), installed:$("installedCount"), hint:$("selectedHint"), selectedId:$("selectedId"), selectedSequence:$("selectedSequence"), selectedStatus:$("selectedStatus"), apply:$("applyButton") };

  const stamp = () => new Date().toISOString().slice(0, 19).replace("T", " ");
  const norm = value => String(value ?? "").trim();
  const header = value => norm(value).toLowerCase().replace(/[^a-z0-9]/g, "");
  const escapeHtml = value => norm(value).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
  const setStatus = (message, detail) => { els.status.textContent = message; if (detail) els.diagnostics.textContent = detail; };
  // A blank input means "keep the saved sequence", never zero or a request to clear it.
  function optionalSequence(value) {
    if(!norm(value))return undefined;
    const number=Number(value);
    if(!Number.isSafeInteger(number)||number<1)throw new Error("Leave Sequence Number blank or enter a whole number of 1 or greater.");
    return number;
  }
  const sequenceOf = row => row.pendingSequence ?? row.sequence ?? "";
  const sort = () => state.assemblies.sort((a,b) => (Number(sequenceOf(a))||Infinity)-(Number(sequenceOf(b))||Infinity) || a.uniqueId.localeCompare(b.uniqueId,undefined,{numeric:true}));

  // A failed refresh can leave the previous table on screen. Never serve that table to the bridge.
  let bridgeTable = null;
  function clearTransientData() {
    bridgeTable = null;
    state.assemblies.length = 0;
    state.allObjectIds.length = 0;
    state.renderableObjectIds.length = 0;
    state.workspace = null;
    state.project = null;
    state.accessToken = "";
    state.storage = null;
    state.storagePromise = null;
    state.dirtyIds.clear();
    state.pendingWriteIds.clear();
    state.saveInFlight = false;
    state.selectedId = "";
  }

  function clearProjectData() {
    bridgeTable = null;
    state.assemblies.length = 0;
    state.allObjectIds.length = 0;
    state.renderableObjectIds.length = 0;
    state.project = null;
    state.accessToken = "";
    state.storage = null;
    state.storagePromise = null;
    state.dirtyIds.clear();
    state.pendingWriteIds.clear();
    state.saveInFlight = false;
    state.selectedId = "";
  }

  function valueOf(object, names) {
    const wanted = new Set(names.map(header)); const props = [];
    const visit = value => { if (!value || typeof value !== "object") return; if (Array.isArray(value)) return value.forEach(visit); if (value.name || value.key || value.propertyName) props.push(value); Object.values(value).forEach(child => { if (child && typeof child === "object") visit(child); }); };
    visit(object);
    const prop = props.find(item => [item.name,item.key,item.propertyName,item.label,item.displayName].some(name => wanted.has(header(name))));
    return norm(prop?.value ?? prop?.formattedValue ?? prop?.text ?? prop?.stringValue ?? prop?.valueString);
  }
  const uniqueIdOf = item => valueOf(item,["Unique ID","UniqueID","UniqueId","UDA_UID","UDA UID","Assembly Unique ID","Assembly UDA_UID"]);
  const objectGuidOf = item => norm(item?.globalId ?? item?.globalID ?? item?.guid ?? item?.ifcGuid) || valueOf(item,["GlobalId","Global ID","IFC GlobalId","IFC GUID","GUID"]);
  const objectGuidsOf = row => [...new Set([...(Array.isArray(row?.objectGuids)?row.objectGuids:[]),row?.objectGuid].map(norm).filter(Boolean))];
  const assemblyMarkOf = item => valueOf(item,["Assembly/Cast unit Mark","Assembly/Cast Unit Mark","Assembly Position","Assembly Mark","Cast Unit Mark"]);
  const typeOf = item => valueOf(item,["Object Type","Type","Ifc Type","Entity","Category","Tekla Type"]);
  const runtimeIds = item => { const ids=[]; const visit=x=>{if(!x||typeof x!=="object")return; const id=Number(x.runtimeId ?? x.id);if(Number.isFinite(id))ids.push(id);(x.children||[]).forEach(visit)}; visit(item); return [...new Set(ids)]; };
  const flattenRuntimeIds = objects => (objects || []).flatMap(item => typeof item === "number" ? [item] : Array.isArray(item) ? flattenRuntimeIds(item) : [item?.runtimeId,item?.id,...flattenRuntimeIds(item?.children)].filter(id => id != null)).map(Number).filter(Number.isFinite);
  const groups = raw => !Array.isArray(raw) ? [] : raw.some(item => item?.modelId && Array.isArray(item?.objects)) ? raw : [{modelId:"",modelName:"Model",objects:raw}];

  function toAssembly(modelId, modelName, item, externalId="") {
    const uniqueId = uniqueIdOf(item); const mark = assemblyMarkOf(item); const type = typeOf(item); const objectGuid = norm(externalId)||objectGuidOf(item);
    if (!uniqueId || (!mark && !/assembly|cast.?unit/i.test(type))) return null;
    const existing = state.assemblies.find(row => norm(row.uniqueId).toLowerCase() === norm(uniqueId).toLowerCase());
    const objectGuids=objectGuid?[objectGuid]:[];
    return { modelId, modelName, uniqueId, objectGuid:objectGuids[0]||"", objectGuids, assemblyMark: mark || existing?.assemblyMark || "", runtimeIds:runtimeIds(item), sequence:existing?.sequence || "", pendingSequence:existing?.pendingSequence, status:existing?.status || "Planned", updatedAt:existing?.updatedAt || stamp() };
  }

  function mergeAssembly(found, row) {
    const key=norm(row.uniqueId).toLowerCase();const existing = found.get(key);
    // A schedule key may identify objects in several IFCs. Runtime IDs are local to each model.
    const assembly = existing || row;
    assembly.idsByModel ??= new Map();
    if (!assembly.idsByModel.has(row.modelId)) assembly.idsByModel.set(row.modelId, new Set());
    const ids = assembly.idsByModel.get(row.modelId);
    for (const id of row.runtimeIds) ids.add(id);
    if (!existing) return found.set(key, row);
    existing.objectGuids = [...new Set([...objectGuidsOf(existing),...objectGuidsOf(row)])];
    existing.objectGuid = existing.objectGuids[0]||"";
    existing.assemblyMark ||= row.assemblyMark;
  }

  const trimbleHost = hostname => hostname === "connect.trimble.com" || hostname.endsWith(".connect.trimble.com");
  function serviceBase(value, fallback) {
    const candidate=norm(value)||fallback;const url=new URL(candidate);
    if (url.protocol!=="https:"||!trimbleHost(url.hostname)) throw new Error("Trimble returned an unexpected service address.");
    url.search="";url.hash="";url.pathname=url.pathname.replace(/\/+$/,"");
    if(!/\/v\d+$/i.test(url.pathname))url.pathname+=`${url.pathname?"":""}/v1`;
    return url.toString().replace(/\/+$/,"");
  }
  function requestUrl(base,path) {
    const root=new URL(`${base.replace(/\/+$/,"")}/`);const url=/^https?:\/\//i.test(path)?new URL(path):new URL(String(path).replace(/^\/+/,""),root);
    if(url.origin!==root.origin||!trimbleHost(url.hostname))throw new Error("Blocked an unexpected Property Set service address.");
    return url;
  }
  async function apiRequest(base,path,{method="GET",body}={}) {
    if(!state.accessToken)throw new Error("Trimble access-token permission is required.");
    const headers={Accept:"application/json",Authorization:`Bearer ${state.accessToken}`};
    if(body!==undefined)headers["Content-Type"]="application/json";
    const response=await fetch(requestUrl(base,path),{method,headers,body:body===undefined?undefined:JSON.stringify(body),credentials:"omit",cache:"no-store",referrerPolicy:"no-referrer"});
    if(response.status===204)return null;
    const text=await response.text();let data=null;
    if(text){try{data=JSON.parse(text);}catch{data={message:text.slice(0,300)};}}
    if(!response.ok){
      if(response.status===401){state.accessToken="";state.storage=null;state.storagePromise=null;}
      const error=new Error(data?.message||data?.code||`Trimble service returned HTTP ${response.status}.`);error.status=response.status;error.code=data?.code;throw error;
    }
    return data;
  }
  async function listAll(base,path) {
    const items=[];let next=path;let pageCount=0;
    while(next&&pageCount<100){const page=await apiRequest(base,next);items.push(...(page?.items||[]));next=page?.next||"";pageCount++;}
    if(next)throw new Error("Trimble returned too many Property Set pages.");
    return items;
  }
  async function resolveServiceUrls() {
    const fallbacks={
      useast1:{orgApi:"https://org-api.us-east-1.connect.trimble.com/v1",psetApi:"https://pset-api.us-east-1.connect.trimble.com/v1"},
      northamerica:{orgApi:"https://org-api.us-east-1.connect.trimble.com/v1",psetApi:"https://pset-api.us-east-1.connect.trimble.com/v1"},
      asia:{orgApi:"https://org-api.ap-southeast-1.connect.trimble.com/v1",psetApi:"https://pset-api.ap-southeast-1.connect.trimble.com/v1"},
      apsoutheast1:{orgApi:"https://org-api.ap-southeast-1.connect.trimble.com/v1",psetApi:"https://pset-api.ap-southeast-1.connect.trimble.com/v1"},
      australia:{orgApi:"https://org-api.ap-southeast-2.connect.trimble.com/v1",psetApi:"https://pset-api.ap-southeast-2.connect.trimble.com/v1"},
      apsoutheast2:{orgApi:"https://org-api.ap-southeast-2.connect.trimble.com/v1",psetApi:"https://pset-api.ap-southeast-2.connect.trimble.com/v1"},
      europe:{orgApi:"https://org-api.eu-west-1.connect.trimble.com/v1",psetApi:"https://pset-api.eu-west-1.connect.trimble.com/v1"},
      euwest1:{orgApi:"https://org-api.eu-west-1.connect.trimble.com/v1",psetApi:"https://pset-api.eu-west-1.connect.trimble.com/v1"},
      unitedkingdom:{orgApi:"https://org-api.eu-west-2.connect.trimble.com/v1",psetApi:"https://pset-api.eu-west-2.connect.trimble.com/v1"},
      euwest2:{orgApi:"https://org-api.eu-west-2.connect.trimble.com/v1",psetApi:"https://pset-api.eu-west-2.connect.trimble.com/v1"}
    };
    const location=header(state.project?.location);let selected=null;
    try{
      const response=await apiRequest("https://app.connect.trimble.com/tc/api/2.0","regions");
      const servers=Array.isArray(response)?response:(response?.items||response?.servers||response?.data||[]);
      selected=servers.find(server=>[server?.location,server?.awsRegion,server?.serviceRegion,server?.region].some(value=>header(value)===location))||null;
    }catch(error){if(!fallbacks[location])throw new Error(`Could not resolve services for project region "${state.project?.location||"unknown"}": ${error.message||String(error)}`);}
    const fallback=fallbacks[location];
    if(!selected&&!fallback)throw new Error(`Project region "${state.project?.location||"unknown"}" is not supported by this tracker.`);
    return {orgApi:serviceBase(selected?.orgApi??selected?.["org-api"],fallback?.orgApi),psetApi:serviceBase(selected?.psetApi??selected?.["pset-api"],fallback?.psetApi)};
  }
  const safeDecode = value => {try{return decodeURIComponent(value);}catch{return value;}};
  function findPropertyKey(definition,names) {
    const props=definition?.schema?.props||{};const wanted=new Set(names.map(header));
    return Object.keys(props).find(key=>{
      const labels=[key,props[key]?.name,props[key]?.title];
      Object.entries(definition?.i18n||{}).forEach(([locale,translation])=>{if(locale!=="__prop-order__")labels.push(translation?.props?.[key]);});
      return labels.some(label=>wanted.has(header(label)));
    })||"";
  }
  function storageDefinition(library,definition,services) {
    const keys={
      uniqueId:findPropertyKey(definition,["Unique ID","UniqueID","Unique Id"]),
      sequence:findPropertyKey(definition,["Sequence Number","Sequence","Seq"]),
      status:findPropertyKey(definition,["Installation Status","Status"]),
      assemblyPosition:findPropertyKey(definition,["Assembly Position","Assembly Mark"])
    };
    const missing=["uniqueId","status"].filter(name=>!keys[name]);
    if(missing.length)throw new Error(`The "${psetConfig.definitionName}" definition is missing required fields: ${missing.join(", ")}.`);
    const schemaProps=definition.schema?.props||{};
    if(schemaProps[keys.uniqueId]?.type!=="string")throw new Error("Property Set field \"Unique ID\" must be Text.");
    if(keys.sequence&&!["integer","number"].includes(schemaProps[keys.sequence]?.type))throw new Error("Property Set field \"Sequence Number\" must be a whole Number.");
    const sequenceField=schemaProps[keys.sequence];
    const sequenceRequired=sequenceField?.required===true||
      (Array.isArray(definition.schema?.required)&&definition.schema.required.includes(keys.sequence));
    const enumValues=schemaProps[keys.status]?.enum;
    if(schemaProps[keys.status]?.type!=="string"||!Array.isArray(enumValues))throw new Error("Property Set field \"Installation Status\" must be a Dropdown.");
    const statusValues=Object.fromEntries(statuses.map(status=>[status,enumValues.find(value=>header(value)===header(status))]));
    // Projects with the original five choices can still load and save those statuses.
    const missingStatuses=statuses.filter(status=>status!=="Manufactured"&&statusValues[status]===undefined);
    if(missingStatuses.length)throw new Error(`Installation Status dropdown is missing: ${missingStatuses.join(", ")}.`);
    const sequenceDefault=sequenceField?.default!=null;
    return {...services,libraryId:library.id,definitionId:definition.id,keys,statusValues,sequenceRequired,sequenceDefault,schemaVersion:definition.schema?.v??definition.schemaV};
  }
  async function discoverStorage() {
    const services=await resolveServiceUrls();const projectId=state.project?.id;
    if(!projectId)throw new Error("The current Trimble project could not be identified.");
    const forest=encodeURIComponent(`project:${projectId}:data`);
    const node=await apiRequest(services.orgApi,`forests/${forest}/trees/ProjectContext/nodes/PSetLibs`);
    const libraryIds=(node?.links||[]).map(link=>safeDecode(norm(link))).filter(link=>link.startsWith("frn:lib:")).map(link=>link.slice(8));
    if(!libraryIds.length)throw new Error("No published Property Set libraries are attached to this project.");
    let library=null;
    for(const id of libraryIds){const candidate=await apiRequest(services.psetApi,`libs/${encodeURIComponent(id)}`).catch(()=>null);if(candidate&&header(candidate.name)===header(psetConfig.libraryName)){library=candidate;break;}}
    if(!library)throw new Error(`Published library "${psetConfig.libraryName}" is not attached to this project.`);
    const definitions=await listAll(services.psetApi,`libs/${encodeURIComponent(library.id)}/defs?top=500`);
    const definition=definitions.find(item=>header(item.name)===header(psetConfig.definitionName));
    if(!definition)throw new Error(`Definition "${psetConfig.definitionName}" was not found in "${psetConfig.libraryName}".`);
    return storageDefinition(library,definition,services);
  }
  const entityGuidFromLink = link => {const match=norm(link).match(/(?:^|[:/])entity:([^/]+)$/i);return match?safeDecode(match[1]):"";};
  const displayTimestamp = value => norm(value).replace("T"," ").replace(/\.\d+Z$/,"Z").slice(0,19);
  const statusFromStored = value => statuses.find(status=>state.storage.statusValues[status]!==undefined&&header(state.storage.statusValues[status])===header(value))||"";
  async function loadSavedSchedule({announce=true}={}) {
    if(!state.storage||!state.accessToken)return {loaded:0,snapshots:new Map(),instances:new Map()};
    const table = bridgeTable;
    if (table) table.savedScheduleLoaded = false;
    const s=state.storage;const path=`libs/${encodeURIComponent(s.libraryId)}/defs/${encodeURIComponent(s.definitionId)}/psets?top=500`;
    const instances=await listAll(s.psetApi,path);
    if (s !== state.storage || table !== bridgeTable) throw new Error("The tracker changed while loading the schedule.");
    const byUnique=new Map(state.assemblies.map(row=>[norm(row.uniqueId).toLowerCase(),row]));
    const byGuid=new Map(),ambiguousGuids=new Set();
    const snapshots=new Map(),instanceSnapshots=new Map(),rowInstances=new Map();
    state.assemblies.forEach(row=>objectGuidsOf(row).forEach(guid=>{
      if(byGuid.has(guid)&&byGuid.get(guid)!==row)ambiguousGuids.add(guid);
      byGuid.set(guid,row);
    }));
    for(const instance of instances){
      if(instance.deleted)continue;
      const props=instance.props||{};
      const storedKey=norm(props[s.keys.uniqueId]).toLowerCase();
      const current=byGuid.get(entityGuidFromLink(instance.link));
      // An IFC revision may replace a GUID. Only the same Unique ID can inherit its data.
      const row=storedKey?byUnique.get(storedKey):current;
      if(!row&&!current)continue;
      const link=norm(instance.link);
      const sequence=s.keys.sequence?Number(props[s.keys.sequence]):NaN;
      const status=statusFromStored(props[s.keys.status]);
      const snapshot={sequence:Number.isSafeInteger(sequence)&&sequence>0?sequence:"",status,storedKey,link,modifiedAt:norm(instance.modifiedAt),props,v:instance.v,schemaV:instance.schemaV};
      if(link)instanceSnapshots.set(link,snapshot);
      if(!row)continue;
      const key=norm(row.uniqueId).toLowerCase();
      const collected=rowInstances.get(key)||{row,active:[],previous:[]};
      (current===row?collected.active:collected.previous).push(snapshot);
      rowInstances.set(key,collected);
    }
    const modified=item=>Date.parse(item.modifiedAt)||0;
    const newestFirst=(a,b)=>modified(b)-modified(a);
    for(const [key,collected] of rowInstances){
      const {active,previous}=collected;
      active.sort(newestFirst);
      previous.sort(newestFirst);
      const latest=active.find(item=>item.status)||previous.find(item=>item.status)||active[0]||previous[0];
      // A revision can have new GUIDs or empty property sets. Use only the latest
      // numbered revision as fallback, never a superseded number from an older upload.
      const currentNumbers=active.filter(item=>item.sequence!=="");
      const priorNumber=previous.find(item=>item.sequence!=="");
      const inheritPrevious=!currentNumbers.length&&!!priorNumber;
      const candidates=inheritPrevious
        ?previous.filter(item=>item.sequence!==""&&modified(item)===modified(priorNumber))
        :currentNumbers;
      const sequences=new Set(candidates.map(item=>item.sequence));
      const sequence=inheritPrevious&&sequences.size>1?"":(candidates[0]?.sequence??"");
      collected.row.sequence=sequence;
      const revisions = [...active, ...previous].map(item =>
        [item.link, item.v, item.schemaV, item.modifiedAt, item.status, item.sequence, item.storedKey]
      ).sort((a,b) => a[0].localeCompare(b[0]));
      snapshots.set(key,{sequence,inheritPrevious,conflictingSequences:sequences.size>1,revisions});
      if(!state.dirtyIds.has(collected.row.uniqueId)){
        if(latest.status)collected.row.status=latest.status;
        collected.row.updatedAt=displayTimestamp(latest.modifiedAt)||collected.row.updatedAt;
      }
    }
    sort();render();
    if (table) {
      table.savedScheduleLoaded = true;
      table.lastRead = {snapshots, instances:instanceSnapshots, ambiguousGuids};
    }
    if(announce)setStatus(`Loaded ${rowInstances.size} saved schedule rows from Trimble`,`${psetConfig.libraryName} / ${psetConfig.definitionName}`);
    return {loaded:rowInstances.size,snapshots,instances:instanceSnapshots,ambiguousGuids};
  }
  async function initializeTrimbleStorage({load=true}={}) {
    if(!state.accessToken||!state.project)return false;
    if(state.storage){if(load)await loadSavedSchedule();return true;}
    if(!state.storagePromise){
      state.storagePromise=(async()=>{setStatus("Connecting to Trimble Property Sets…",`Looking for ${psetConfig.libraryName} / ${psetConfig.definitionName}.`);state.storage=await discoverStorage();return true;})();
    }
    try{await state.storagePromise;if(load)await loadSavedSchedule();return true;}
    catch(error){state.storage=null;setStatus("Trimble Property Set setup is not ready",error.message||String(error));return false;}
    finally{state.storagePromise=null;render();}
  }
  function permissionToken(value) {
    const result=norm(value?.data??value);return !result||["pending","denied","unsupported"].includes(result.toLowerCase())?"":result;
  }
  async function ensureAccessToken() {
    if(state.accessToken)return state.accessToken;
    const result=await state.workspace?.extension?.requestPermission?.("accesstoken");const status=norm(result).toLowerCase();const token=permissionToken(result);
    if(token){state.accessToken=token;return token;}
    if(status==="denied")setStatus("Trimble storage permission was denied","Enable access-token permission in the extension settings, then try again.");
    else setStatus("Waiting for Trimble storage permission","Choose Allow in Trimble Connect. The temporary token stays in memory only.");
    render();return "";
  }
  async function enableTrimbleStorage() {
    try{if(await ensureAccessToken())await initializeTrimbleStorage({load:true});}
    catch(error){setStatus("Could not request Trimble storage permission",error.message||String(error));}
  }
  async function externalIdsForRuntimeIds(modelId,ids) {
    const resolved=new Map();const viewer=state.workspace?.viewer;
    if(!viewer||typeof viewer.convertToObjectIds!=="function"||!ids.length)return resolved;
    const convert=async batch=>{
      try{
        const externalIds=await viewer.convertToObjectIds(modelId,batch);
        batch.forEach((runtimeId,index)=>{const externalId=norm(externalIds?.[index]);if(externalId)resolved.set(runtimeId,externalId);});
      }catch(error){
        if(batch.length<2)return;
        const middle=Math.ceil(batch.length/2);await convert(batch.slice(0,middle));await convert(batch.slice(middle));
      }
    };
    for(let start=0;start<ids.length;start+=500)await convert(ids.slice(start,start+500));
    return resolved;
  }
  async function collectAssemblies(rawGroups, modelNames, found) {
    for (const group of groups(rawGroups)) {
      const modelId=group.modelId||group.model?.id||group.id; if(!modelId) continue;
      const modelName=group.modelName||group.name||group.model?.name||modelNames.get(modelId)||"Model";
      const objects=Array.isArray(group.objects)?group.objects:[];
      const ids=[...new Set(flattenRuntimeIds(objects))];
      const candidateOwners=new Map();
      state.allObjectIds.push({modelId,objectRuntimeIds:ids});
      for (const item of objects) { const row=toAssembly(modelId,modelName,item); if(row)mergeAssembly(found,row); }
      for (let start=0; start<ids.length; start+=500) {
        const batch=ids.slice(start,start+500);
        const properties=await state.workspace.viewer.getObjectProperties(modelId,batch).catch(()=>[]);
        for (const item of properties||[]) {
          const row=toAssembly(modelId,modelName,item);if(!row)continue;mergeAssembly(found,row);
          row.runtimeIds.forEach(runtimeId=>candidateOwners.set(runtimeId,norm(row.uniqueId).toLowerCase()));
        }
      }
      const externalIds=await externalIdsForRuntimeIds(modelId,[...candidateOwners.keys()]);
      for(const [runtimeId,externalId] of externalIds){const row=found.get(candidateOwners.get(runtimeId));if(!row)continue;row.objectGuids=[...new Set([...objectGuidsOf(row),externalId])];row.objectGuid=row.objectGuids[0]||"";}
    }
  }
  async function refresh() {
    if (state.saveInFlight) return;
    if (!state.workspace?.viewer) return setStatus("Standalone mode — import an Excel schedule to begin.");
    const project = state.project;
    bridgeTable = null;
    els.refresh.disabled = true; setStatus("Reading assemblies from Trimble Connect…");
    try {
      const models = await state.workspace.viewer.getModels(); const names = new Map((models||[]).map(m=>[m.id||m.modelId,m.name||m.fileName||"Model"]));
      const found=new Map(); state.allObjectIds=[];state.renderableObjectIds=[];
      await collectAssemblies(await state.workspace.viewer.getObjects().catch(()=>[]),names,found);
      if (!found.size) await collectAssemblies(await state.workspace.viewer.getObjects({selected:true}).catch(()=>[]),names,found);
      if (state.project !== project) return;
      if (!found.size) { setStatus("No assemblies found", "Full-model refresh completed, but no objects exposed both Unique ID and an assembly mark/type."); return; }
      bridgeTable = {project, savedScheduleLoaded:false};
      state.assemblies=[...found.values()]; sort(); render();const externalIdCount=state.assemblies.reduce((count,row)=>count+objectGuidsOf(row).length,0);setStatus(`Loaded ${state.assemblies.length} assemblies`, `Full-model refresh completed · ${externalIdCount} IFC object IDs resolved. Import Excel to fill the Seq column and update status.`);
      if(state.storage&&state.accessToken)await loadSavedSchedule().catch(error=>setStatus("Assemblies loaded, but saved schedule could not be read",error.message||String(error)));
    } catch (error) { setStatus("Could not read model assemblies", error.message || String(error)); } finally { els.refresh.disabled=false; }
  }

  function render() {
    const query=header(els.search.value); const visible=state.assemblies.filter(row=>!query || header(row.uniqueId).includes(query)||header(row.assemblyMark).includes(query));
    els.total.textContent=state.assemblies.length; els.sequenced.textContent=state.assemblies.filter(r=>Number(sequenceOf(r))>0).length; els.progress.textContent=state.assemblies.filter(r=>r.status==="In Progress").length; els.installed.textContent=state.assemblies.filter(r=>r.status==="Installed").length;
    els.rows.innerHTML=visible.length ? visible.map(row=>`<tr data-id="${escapeHtml(row.uniqueId)}" class="${row.uniqueId===state.selectedId?"selected":""}"><td>${escapeHtml(sequenceOf(row))}</td><td>${escapeHtml(row.uniqueId)}</td><td>${escapeHtml(row.assemblyMark)}</td><td><span class="status ${header(row.status).replace("inprogress","in-progress")}">${escapeHtml(row.status)}</span></td><td>${escapeHtml(row.modelName)}</td><td>${escapeHtml(row.updatedAt)}</td></tr>`).join("") : `<tr><td colspan="6" class="empty">No assemblies loaded. Refresh the viewer, then import an Excel schedule.</td></tr>`;
    els.rows.querySelectorAll("tr[data-id]").forEach(row=>row.addEventListener("click",()=>select(row.dataset.id)));
    const dirtyCount=state.dirtyIds.size;
    els.import.disabled=state.saveInFlight;
    els.importToTrimble.disabled=!dirtyCount||state.saveInFlight;
    els.importToTrimble.textContent=dirtyCount?`Import to Trimble (${dirtyCount})`:"Import to Trimble";
    els.apply.disabled=!state.selectedId||state.saveInFlight;
  }
  async function applyStatusColor(row) {
    if (!state.workspace?.viewer) return false;
    const target={modelObjectIds:targetsForRows([row])};
    if (!target.modelObjectIds.length) throw new Error("This assembly has no viewer object IDs.");
    await state.workspace.viewer.setObjectState(target,colors[row.status]||colors.Planned);
    return true;
  }
  function fillEditor(row) {
    els.selectedSequence.value=sequenceOf(row);
    els.selectedSequence.defaultValue=els.selectedSequence.value;
    els.selectedStatus.value=row.status;
  }
  async function select(id) {
    state.selectedId=id; const row=state.assemblies.find(item=>item.uniqueId===id); if(!row)return;
    els.selectedId.value=row.uniqueId;fillEditor(row);els.hint.textContent=`${row.assemblyMark||"Assembly"} — ${row.modelName}`;render();
    if (!state.workspace?.viewer) return;
    const target=targetsForRows([row]);
    if (!target.length) return setStatus("This assembly has no viewer object IDs.");
    try {
      await state.workspace.viewer.setSelection({modelObjectIds:target},"set");
      await applyStatusColor(row);
      await state.workspace.viewer.setCamera({modelObjectIds:target},{animationTime:300});
      setStatus(`Selected ${row.assemblyMark||row.uniqueId}`,`${row.status} colour applied in the 3D viewer.`);
    } catch(error) { setStatus("Assembly selected",`Could not apply its status colour: ${error.message||String(error)}`); }
  }
  async function apply() {
    if (state.saveInFlight) return;
    const row=state.assemblies.find(item=>item.uniqueId===state.selectedId);if(!row)return;
    const input=els.selectedSequence;
    if(input.validity?.badInput)return setStatus("Invalid sequence","Leave it blank or enter a positive whole number.");
    try{
      const sequence=optionalSequence(input.value);
      if(sequence===undefined||input.value!==input.defaultValue)row.pendingSequence=sequence;
    }catch(error){return setStatus("Invalid sequence",error.message);}
    row.status=els.selectedStatus.value;row.updatedAt=stamp();state.dirtyIds.add(row.uniqueId);sort();render();
    try{await applyStatusColor(row);}catch(error){setStatus("Schedule value staged",`Viewer colour failed, but Trimble save will still be attempted: ${error.message||String(error)}`);}
    await saveRowsToTrimble([row]);
  }

  function preparePSetChanges(row,before) {
    const s=state.storage;const objectGuids=objectGuidsOf(row);
    const key=norm(row.uniqueId).toLowerCase();
    const prior=before.snapshots.get(key);
    const requested=optionalSequence(row.pendingSequence);
    if(!objectGuids.length)throw new Error(`${row.uniqueId}: no IFC external IDs were resolved from the loaded model.`);
    if(requested!==undefined&&!s.keys.sequence)throw new Error("The Trimble definition does not have a Sequence Number field.");
    if(!statuses.includes(row.status))throw new Error(`${row.uniqueId}: Installation Status is invalid.`);
    if(s.statusValues[row.status]===undefined)throw new Error(`Add "${row.status}" to the Installation Status dropdown in Trimble, publish the library and reopen the tracker.`);
    return objectGuids.map(objectGuid=>{
      if(before.ambiguousGuids.has(objectGuid))throw new Error(`${row.uniqueId}: more than one Unique ID uses this IFC object. Check the export before syncing.`);
      const link=`frn:entity:${objectGuid}`;const saved=before.instances.get(link);
      if(saved?.storedKey&&saved.storedKey!==key)throw new Error(`${row.uniqueId}: this IFC object is already linked to a different Unique ID. Review the model before syncing.`);
      // Existing objects keep their own values. A replacement can inherit by UID.
      const inherit=!saved||prior?.inheritPrevious;
      if(inherit&&requested===undefined&&prior?.conflictingSequences)throw new Error(`${row.uniqueId}: conflicting saved sequences. Review the sequence before linking a new IFC object.`);
      const props={...saved?.props,[s.keys.uniqueId]:row.uniqueId,[s.keys.status]:s.statusValues[row.status]};
      const storedSequence=optionalSequence(props[s.keys.sequence]);
      const sequence=requested??storedSequence??(inherit?optionalSequence(prior?.sequence):undefined);
      if(sequence!==undefined)props[s.keys.sequence]=sequence;
      else if(s.keys.sequence){
        if(s.sequenceRequired||s.sequenceDefault)throw new Error(`${row.uniqueId}: Trimble requires or defaults Sequence Number. Make it optional without a default in the published Property Set to save an unnumbered status.`);
        delete props[s.keys.sequence];
      }
      if(s.keys.assemblyPosition&&row.assemblyMark&&!props[s.keys.assemblyPosition])props[s.keys.assemblyPosition]=row.assemblyMark;
      const item={link,libId:s.libraryId,defId:s.definitionId,v:Number.isInteger(saved?.v)?saved.v:-1,props};
      // Older schemas may predate Manufactured. Never use the definition revision as schemaV.
      const schemaV=row.status==="Manufactured"?s.schemaVersion:saved?.schemaV;
      if(Number.isInteger(schemaV))item.schemaV=schemaV;
      return {link,expected:{sequence:sequence??"",status:row.status,key},item};
    });
  }
  async function saveRowsToTrimble(rows, review = null) {
    if(state.saveInFlight)return false;
    const uniqueRows=[...new Map((rows||[]).map(row=>[row.uniqueId,row])).values()];
    if(!uniqueRows.length)return setStatus("Nothing is staged for Trimble");
    const table = bridgeTable;
    let submitted = false;
    function checkReview() {
      if (review && (table !== bridgeTable || table.project !== state.project ||
          review.storage !== state.storage || !state.accessToken || !state.workspace)) {
        throw new BridgeError("CONTEXT_CHANGED", "The project, session or storage changed. Refresh before retrying.");
      }
    }
    if (table) table.review = null;
    state.saveInFlight=true;render();
    try{
      // A bridge request must never queue a write for automatic retry after permission is granted.
      if (review) checkReview();
      else {
        if(!await ensureAccessToken()){uniqueRows.forEach(row=>state.pendingWriteIds.add(row.uniqueId));return false;}
        if(!await initializeTrimbleStorage({load:false}))return false;
      }
      uniqueRows.forEach(row=>state.pendingWriteIds.delete(row.uniqueId));
      setStatus(`Saving ${uniqueRows.length} schedule rows to Trimble…`,"The access token remains only in this page's JavaScript memory.");
      const before=await loadSavedSchedule({announce:false});
      checkReview();
      if (review && uniqueRows.some(row => state.dirtyIds.has(row.uniqueId) ||
          review.versions.get(row.uniqueId) !== sourceVersion(row, before))) {
        throw new BridgeError("STALE_IMPORT", "A reviewed assembly changed. Import again to review the latest values.");
      }
      const plans=[];const rowPlans=new Map();const validationErrors=[];
      for(const row of uniqueRows){
        try{
          const prepared=preparePSetChanges(row,before);
          rowPlans.set(row,prepared);
          plans.push(...prepared);
        }catch(error){validationErrors.push(error.message||String(error));}
      }
      if (review && (validationErrors.length || plans.length !== review.linkCount)) {
        throw new BridgeError("INVALID_BATCH", "The batch no longer matches its preview. Refresh and import again.");
      }
      if(!plans.length){setStatus("No rows could be saved",validationErrors[0]||"No valid schedule rows were found.");return false;}
      const returned=[];const serviceErrors=[];
      for(let start=0;start<plans.length;start+=500){
        checkReview();
        submitted = true;
        const chunk=plans.slice(start,start+500);const response=await apiRequest(state.storage.psetApi,"psets/changeset",{method:"POST",body:{items:chunk.map(plan=>plan.item)}});
        checkReview();
        returned.push(...(response?.items||[]));serviceErrors.push(...(response?.errors||[]));
        if(response?.status&&response.status!=="Done"&&response.itemCount===undefined)throw new Error(`Trimble accepted an asynchronous changeset (${response.status}); read-back is required before the result can be confirmed.`);
      }
      const failedLinks=new Set(serviceErrors.map(error=>error?.item?.link));
      const returnedByLink=new Map(returned.map(item=>[item.link,item]));
      const successfulPlans=plans.filter(plan=>!failedLinks.has(plan.item.link)&&(returnedByLink.has(plan.item.link)||returned.length===0));
      let readBack={instances:new Map()};let readBackError="";
      try{readBack=await loadSavedSchedule({announce:false});}catch(error){readBackError=error.message||String(error);}
      checkReview();
      const verifiedLinks=new Set(successfulPlans.filter(({link,expected})=>{
        const actual=readBack.instances.get(link);
        return actual?.storedKey===expected.key&&actual.status===expected.status&&
          (expected.sequence===""?!norm(actual.props[state.storage.keys.sequence]):actual.sequence===expected.sequence);
      }).map(plan=>plan.link));
      const verifiedRows=uniqueRows.filter(row=>rowPlans.get(row)?.every(plan=>verifiedLinks.has(plan.link)));
      verifiedRows.forEach(row=>{
        state.dirtyIds.delete(row.uniqueId);
        row.pendingSequence=undefined;
        const saved=readBack.instances.get(rowPlans.get(row)[0].link);
        row.updatedAt=displayTimestamp(saved.modifiedAt)||row.updatedAt;
        if(row.uniqueId===state.selectedId)fillEditor(review ? state.assemblies.find(item=>item.uniqueId===row.uniqueId) : row);
      });
      const remaining=uniqueRows.length-verifiedRows.length;
      const firstServiceError=serviceErrors[0]?.message||serviceErrors[0]?.code||"";
      if(readBackError)setStatus(`Submitted ${successfulPlans.length} IFC object links, but read-back failed`,readBackError);
      else if(remaining)setStatus(`Saved and verified ${verifiedRows.length} of ${uniqueRows.length} schedule rows`,`${remaining} row(s) remain unresolved · ${verifiedLinks.size} of ${plans.length} IFC object links verified. ${validationErrors[0]||firstServiceError||"Trimble read-back did not match every linked object."}`);
      else setStatus(`Saved and verified ${verifiedRows.length} schedule rows in Trimble`,`${verifiedLinks.size} IFC object links · ${psetConfig.libraryName} / ${psetConfig.definitionName}`);
      if (review) {
        const verifiedIds = new Set(verifiedRows.map(row => row.uniqueId));
        return {
          allVerified: remaining === 0 && !readBackError && !serviceErrors.length,
          requestedCount: uniqueRows.length, verifiedCount: verifiedRows.length,
          requestedLinks: plans.length, verifiedLinks: verifiedLinks.size, serviceErrorCount:serviceErrors.length,
          unverifiedIds: uniqueRows.filter(row => !verifiedIds.has(row.uniqueId)).map(row => row.uniqueId)
        };
      }
      return remaining===0&&!readBackError;
    }catch(error){
      if (review) {
        const failure = submitted
          ? new BridgeError("SAVE_UNCONFIRMED", "Trimble may have accepted some changes. Refresh and verify before retrying.")
          : error instanceof BridgeError ? error : new BridgeError("PREFLIGHT_FAILED", "Could not verify the latest saved schedule. No changes were submitted.");
        if (table === bridgeTable) setStatus("Schedule save stopped",failure.message);
        throw failure;
      }
      setStatus("Trimble save failed",error.message||String(error));return false;
    }
    finally{if (!review || table === bridgeTable) {state.saveInFlight=false;render();}}
  }
  const saveImportedRows = () => saveRowsToTrimble(state.assemblies.filter(row=>state.dirtyIds.has(row.uniqueId)));

  function readColumn(row,names){const values=Object.fromEntries(Object.keys(row).map(key=>[header(key),row[key]]));return names.map(name=>norm(values[header(name)])).find(Boolean)||""}
  function parseCsv(text) {
    const [headers, ...lines] = text.split(/\r?\n/).filter(Boolean).map(line => line.split(",").map(cell => cell.trim().replace(/^"|"$/g, "")));
    return headers ? lines.map(cells => Object.fromEntries(headers.map((name, index) => [name, cells[index] || ""]))) : [];
  }
  async function importExcel(file) { if(!file || state.saveInFlight)return; try {
    let rows=[];
    if (/\.csv$/i.test(file.name)) rows=parseCsv(await file.text());
    else if (window.XLSX) { const book=XLSX.read(await file.arrayBuffer(),{type:"array"}); rows=XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{defval:""}); }
    if(state.saveInFlight)return;
    if(bridgeTable)bridgeTable.review=null;
    if(!rows.length)throw new Error("No readable rows. Use .xlsx, .xls, or CSV with Unique ID.");
    const byId=new Map(state.assemblies.map(row=>[norm(row.uniqueId).toLowerCase(),row]));
    const changes=new Map();
    let unmatched=0,empty=0;
    for(const item of rows){
      const id=readColumn(item,["Unique ID","UniqueID","Unique Id","UDA_UID"]);
      const row=byId.get(id.toLowerCase());
      if(!row){unmatched++;continue;}
      let sequence;
      try{sequence=optionalSequence(readColumn(item,["Sequence Number","Sequence","Seq","Seq No","Proposed Sequence Number"]));}
      catch(error){throw new Error(`${row.uniqueId}: ${error.message}`);}
      const status=readColumn(item,["Installation Status","Status"]);
      const normalizedStatus=statuses.find(value=>header(value)===header(status));
      if(status&&!normalizedStatus)throw new Error(`${row.uniqueId}: unknown Installation Status. Check the spelling and try again.`);
      if(sequence===undefined&&!normalizedStatus){empty++;continue;}
      changes.set(row,{sequence,status:normalizedStatus});
    }
    // Stage only after validation. Each new import replaces the prior edits for matching UIDs.
    for(const [row,change] of changes){
      row.pendingSequence=change.sequence;
      row.status=change.status??row.status;
      row.updatedAt=stamp();
      state.dirtyIds.add(row.uniqueId);
      if(row.uniqueId===state.selectedId)fillEditor(row);
    }
    sort();render();
    setStatus(`Staged ${changes.size} matching schedule rows`,`${unmatched} unmatched IDs. ${empty} rows had no changes. Blank sequences keep saved numbers. Review the table, then click Import to Trimble.`);
  } catch(error){setStatus("Excel import failed",error.message||String(error));} finally {els.import.value=""} }
  function download(rows,name){if(window.XLSX){const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(rows),"Assemblies");XLSX.writeFile(book,name);return;}const csv=[Object.keys(rows[0]||{}).join(","),...rows.map(r=>Object.values(r).map(v=>`"${String(v).replace(/"/g,'""')}"`).join(","))].join("\n");const link=document.createElement("a");link.href=URL.createObjectURL(new Blob([csv],{type:"text/csv"}));link.download=name;link.click();}
  const exportRow = row => ({
    "Unique ID": row.uniqueId, "Assembly Position": row.assemblyMark,
    "Sequence Number": sequenceOf(row), "Installation Status": row.status,
    "Model Name": row.modelName, "Updated At": row.updatedAt
  });
  function exportExcel(){download(state.assemblies.map(exportRow),"assembly-sequence-tracker.xlsx");}
  function template(){download([{"Unique ID":"Example-UID-001","Sequence Number":1,"Installation Status":"Planned"}],"assembly-sequence-template.xlsx");}
  const selectedForSequence=(mode,number)=>state.assemblies.filter(row=>{const sequence=Number(sequenceOf(row));return sequence>0&&(mode==="exact"?sequence===number:sequence<=number);});
  function targetsForRows(rows) {
    const groups = new Map();
    for (const row of rows) {
      for (const [modelId, ids] of row.idsByModel) {
        if (!ids.size) continue;
        if (!groups.has(modelId)) groups.set(modelId, new Set());
        const target = groups.get(modelId);
        for (const id of ids) target.add(id);
      }
    }
    return [...groups].map(([modelId,ids]) => ({modelId, objectRuntimeIds:[...ids], recursive:true}));
  }
  async function objectPropertiesForIds(modelId,ids){
    const viewer=state.workspace?.viewer;if(!viewer)return [];
    const properties=[];
    for(let start=0;start<ids.length;start+=500)properties.push(...await viewer.getObjectProperties(modelId,ids.slice(start,start+500)));
    return properties;
  }
  const geometryIdsFromProperties=properties=>[...new Set((properties||[]).filter(item=>!nonGeometryClasses.has(String(item?.class||"").toUpperCase())).map(item=>Number(item?.runtimeId??item?.id)).filter(Number.isFinite))];
  async function geometryTargetsForAssemblies(targets){
    const viewer=state.workspace?.viewer;if(!viewer)return targets;
    const geometryTargets=[];
    for(const target of targets){
      const ids=new Set(target.objectRuntimeIds);
      if(typeof viewer.getHierarchyChildren==="function"){
        const children=await viewer.getHierarchyChildren(target.modelId,[...ids],4,true);
        (children||[]).forEach(child=>{const id=Number(child?.id);if(Number.isFinite(id))ids.add(id);});
      }
      const geometryIds=geometryIdsFromProperties(await objectPropertiesForIds(target.modelId,[...ids]));
      if(geometryIds.length)geometryTargets.push({modelId:target.modelId,objectRuntimeIds:geometryIds,recursive:false});
    }
    return geometryTargets;
  }
  async function allGeometryTargets(){
    if(state.renderableObjectIds.length)return state.renderableObjectIds;
    const table = bridgeTable;
    const targets=[];
    for(const group of state.allObjectIds){
      const geometryIds=geometryIdsFromProperties(await objectPropertiesForIds(group.modelId,group.objectRuntimeIds));
      if(geometryIds.length)targets.push({modelId:group.modelId,objectRuntimeIds:geometryIds,recursive:false});
    }
    if (table === bridgeTable) state.renderableObjectIds=targets;
    return targets;
  }
  async function isolateTargets(targets){
    const viewer=state.workspace?.viewer;if(!viewer)return targets;
    // A project change or refresh invalidates runtime IDs, even between awaited viewer calls.
    const table = bridgeTable;
    const visibleTargets=await geometryTargetsForAssemblies(targets);
    if (table !== bridgeTable) return;
    if(!visibleTargets.length)throw new Error("The matching assemblies do not expose geometric child objects.");
    const allGeometry=await allGeometryTargets();
    if (table !== bridgeTable) return;
    const visibleByModel=new Map(visibleTargets.map(target=>[target.modelId,new Set(target.objectRuntimeIds)]));
    await viewer.setObjectState(undefined,{visible:"reset"});
    for(const group of allGeometry){
      if (table !== bridgeTable) return;
      const visibleIds=visibleByModel.get(group.modelId)||new Set();
      const hiddenIds=group.objectRuntimeIds.filter(id=>!visibleIds.has(id));
      if(hiddenIds.length)await viewer.setObjectState({modelObjectIds:[{modelId:group.modelId,objectRuntimeIds:hiddenIds,recursive:false}]},{visible:false});
    }
    if (table !== bridgeTable) return;
    await viewer.setObjectState({modelObjectIds:visibleTargets},{visible:true});
    const hiddenGroups=await viewer.getObjects(undefined,{visible:false});
    const hiddenByModel=new Map((hiddenGroups||[]).map(group=>[group.modelId,new Set(flattenRuntimeIds(group.objects||[]))]));
    const hiddenTargetCount=visibleTargets.reduce((count,target)=>count+target.objectRuntimeIds.filter(id=>hiddenByModel.get(target.modelId)?.has(id)).length,0);
    if(hiddenTargetCount)throw new Error(`Trimble Connect left ${hiddenTargetCount} target geometry objects hidden.`);
    return {visibleTargets,visibleCount:visibleTargets.reduce((count,target)=>count+target.objectRuntimeIds.length,0)};
  }
  async function setAllVisibility(visible){if(!state.workspace?.viewer)return false;await state.workspace.viewer.setObjectState(undefined,{visible:visible?"reset":false});return true;}
  function setSequenceMode(mode){els.exact.classList.toggle("active",mode==="exact");els.upto.classList.toggle("active",mode==="upTo");}
  async function show(mode){
    const table = bridgeTable;
    const number=Number(els.sequenceFilter.value);if(!Number.isFinite(number)||number<1)return setStatus("Enter a sequence number first");
    setSequenceMode(mode);const rows=selectedForSequence(mode,number),targets=targetsForRows(rows);
    if(!state.workspace?.viewer)return setStatus(`Found ${rows.length} assemblies`,"Viewer visibility is available only inside Trimble Connect.");
    try{
      let viewerObjectCount=0;
      let cameraWarning="";
      if(targets.length){
        const isolated=await isolateTargets(targets);
        if (!isolated || table !== bridgeTable) return;
        viewerObjectCount=isolated.visibleCount;
        try{await state.workspace.viewer.setCamera({modelObjectIds:isolated.visibleTargets},{animationTime:300});}catch(error){cameraWarning=` · Camera fit failed: ${error.message||String(error)}`;}
      }else await setAllVisibility(false);
      if (table !== bridgeTable) return;
      const filterMessage=mode==="exact"?`Sequence ${number} only`:`Sequences up to ${number}`;
      setStatus(`Showing ${rows.length} assemblies`,`${filterMessage} · ${viewerObjectCount} verified visible objects${cameraWarning}`);
      return {sequence:number, assemblyCount:rows.length, visibleObjectCount:viewerObjectCount, cameraFitted:!cameraWarning};
    }catch(error){
      if (table !== bridgeTable) return;
      const restored = await setAllVisibility(true).catch(()=>false);
      if (table === bridgeTable) setStatus(`Found ${rows.length} assemblies`,
        `Viewer isolation failed; ${restored ? "full-model visibility was restored" : "check model visibility"}. ${error.message||String(error)}`);
    }
  }
  async function showAll(){
    setSequenceMode("upTo");
    if(!state.workspace?.viewer)return;
    try{
      await setAllVisibility(true);
      setStatus("Showing all assemblies","Sequence filter cleared.");
      return {assemblyCount:state.assemblies.length};
    }catch(error){setStatus("Could not restore viewer visibility",error.message||String(error));}
  }
  let sequenceInputTimer;
  function sequenceInputChanged(){clearTimeout(sequenceInputTimer);const number=Number(els.sequenceFilter.value);sequenceInputTimer=setTimeout(()=>number>=1?show("upTo"):showAll(),180);}
  function showFromButton(mode){clearTimeout(sequenceInputTimer);show(mode);}
  async function color(){
    const table = bridgeTable;
    try{
      let statusGroups = 0;
      for(const status of statuses){
        const targets=targetsForRows(state.assemblies.filter(row=>row.status===status));
        if(targets.length){
          await state.workspace?.viewer?.setObjectState({modelObjectIds:targets},{...colors[status],visible:true});
          if (table !== bridgeTable) return;
          statusGroups++;
        }
      }
      setStatus("Applied status colours","All loaded assemblies are visible and coloured by status.");
      return {statusGroups};
    }catch(error){setStatus("Could not apply status colours",error.message||String(error));}
  }
  // Only the direct Connect parent gets a reply, on its one-use port. No schedule
  // data is sent to extension.broadcast or posted back on the public window.
  const bridgeType = "4est-sequence-tracker";
  const connectOrigin = "https://web.connect.trimble.com";
  const viewerActions = ["showExact", "showUpTo", "showAll", "colorByStatus"];
  const bridgeActions = ["ping", "getSummary", "getAssemblies", "getAssemblyStatus", "exportSchedule", "importSchedule", "saveSchedule", ...viewerActions];
  let viewerBusy = false;

  class BridgeError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }

  function sourceVersion(row, source) {
    const revisions = source.snapshots.get(norm(row.uniqueId).toLowerCase())?.revisions || [];
    return JSON.stringify([objectGuidsOf(row), revisions]);
  }

  function importRows(args) {
    const supplied = ["rows","csv","file"].filter(name => args[name] !== undefined);
    if (supplied.length !== 1) throw new BridgeError("INVALID_SOURCE", "Provide exactly one of rows, csv or file.");
    if (supplied[0] === "rows") return args.rows;
    if (!window.XLSX) throw new BridgeError("PARSER_MISSING", "Reload the tracker to load its spreadsheet reader.");
    const isCsv = supplied[0] === "csv";
    const data = isCsv ? args.csv : args.file?.base64;
    if (typeof data !== "string" || !data.trim() || (!isCsv &&
        (typeof args.file?.name !== "string" || !/\.(xlsx?|csv)$/i.test(args.file.name) ||
         data.length % 4 !== 0 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)))) {
      throw new BridgeError("INVALID_FILE", "Supply CSV text or a base64-encoded .xlsx, .xls or .csv file.");
    }
    try {
      const excel = window.XLSX;
      const book = excel.read(data, {type:isCsv ? "string" : "base64", raw:true, sheets:0});
      const first = book.Sheets[book.SheetNames[0]];
      const grid = excel.utils.sheet_to_json(first, {header:1, defval:"", blankrows:false, raw:true});
      const columns = (grid.shift() || []).map(header);
      const used = columns.filter(Boolean);
      if (new Set(used).size !== used.length) throw new BridgeError("INVALID_FILE", "The first sheet has duplicate column names.");
      return grid.map(values => Object.fromEntries(columns.map((name,i) => [name, values[i] ?? ""])));
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      throw new BridgeError("INVALID_FILE", "Cannot read the first worksheet. Check the file and column headers.");
    }
  }

  // Keep bridge previews separate from manual drafts and the pending-permission save queue.
  function previewImport(args, table) {
    table.review = null;
    const input = importRows(args);
    if (!Array.isArray(input) || !input.length) throw new BridgeError("EMPTY_IMPORT", "No schedule rows were supplied.");
    const byId = new Map(state.assemblies.map(row => [row.uniqueId.toLowerCase(),row]));
    const seen = new Set(), versions = new Map(), proposed = [], changes = [];
    let linkCount = 0, newLinkCount = 0, unchangedCount = 0, blankCount = 0;
    for (const [index,inputRow] of input.entries()) {
      const invalid = message => { throw new BridgeError("INVALID_ROW", `Data row ${index+1}: ${message}`); };
      if (!inputRow || typeof inputRow !== "object" || Array.isArray(inputRow)) invalid("Expected a schedule row.");
      const fields = {};
      for (const [key, value] of Object.entries(inputRow)) {
        const name = header(key);
        const field = ["uniqueid","udauid"].includes(name) ? "id" :
          ["sequencenumber","sequence","seq","seqno","proposedsequencenumber"].includes(name) ? "sequence" :
          ["installationstatus","status"].includes(name) ? "status" : "";
        if (!field) continue;
        if (Object.hasOwn(fields,field)) invalid("Duplicate " + field + " column.");
        if (value != null && !["number","string"].includes(typeof value)) invalid("Unexpected " + field + " value.");
        fields[field] = norm(value);
      }
      if (!fields.id || !("status" in fields || "sequence" in fields)) invalid("Provide Unique ID and a sequence or status column.");
      const key = fields.id.toLowerCase();
      if (seen.has(key)) invalid("Duplicate Unique ID " + fields.id);
      seen.add(key);
      const row = byId.get(key);
      if (!row) invalid("Unique ID is not in the loaded model: " + fields.id);
      if (!fields.sequence && !fields.status) { blankCount++; continue; }
      if (state.dirtyIds.has(row.uniqueId) || state.pendingWriteIds.has(row.uniqueId)) {
        invalid("This assembly has a pending manual change. Resolve it in the tracker first.");
      }
      if (fields.sequence && !/^\d+$/.test(fields.sequence)) invalid("Sequence must be a positive whole number.");
      let sequence;
      try { sequence = optionalSequence(fields.sequence); } catch { invalid("Sequence must be a positive whole number."); }
      const status = fields.status ? statuses.find(s => s.toLowerCase() === fields.status.toLowerCase()) : row.status;
      if (!status) invalid("Unknown Installation Status.");
      const candidate = {...row, pendingSequence:sequence, status};
      const source = table.lastRead;
      let plans;
      try { plans = preparePSetChanges(candidate,source); }
      catch (error) { invalid(error.message); }
      if (plans.some(plan=>source.instances.has(plan.link) && !Number.isInteger(source.instances.get(plan.link).v))) {
        invalid("The stored row is missing its Trimble version. Refresh the tracker.");
      }
      if (!fields.status && plans.some(({link}) => {
        const saved = source.instances.get(link);
        return saved && saved.status !== status;
      })) invalid("Linked objects have different statuses. Specify Installation Status explicitly.");
      if (plans.every(({link,expected}) => {
        const saved = source.instances.get(link);
        return saved?.storedKey === key && saved.sequence === expected.sequence && saved.status === status;
      })) { unchangedCount++; continue; }
      proposed.push(candidate);
      versions.set(row.uniqueId,sourceVersion(row,source));
      linkCount += plans.length;
      const newLinks = plans.filter(({link}) => !source.instances.has(link)).length;
      newLinkCount += newLinks;
      changes.push({
        uniqueId:row.uniqueId, linkCount:plans.length, newLinks,
        before:{sequence:row.sequence || null, status:row.status},
        after:{sequence:sequenceOf(candidate) || null, status}
      });
    }
    const importId = proposed.length ? crypto.randomUUID() : null;
    if (importId) table.review = {importId, storage:state.storage, versions, proposed, linkCount};
    setStatus(`Bridge preview · ${proposed.length} changes`, "No changes have been saved. Review the preview in Codex.");
    return {importId, projectId:state.project.id, receivedCount:input.length, stagedCount:proposed.length,
      linkCount, newLinkCount, blankCount, unchangedCount, changes};
  }

  async function saveImport(args, table) {
    const review = table.review;
    if (!review || args.importId !== review.importId) {
      throw new BridgeError("STALE_IMPORT", "Import the schedule and use its current preview ID.");
    }
    if (args.confirm !== true || Object.keys(args).some(k => !["confirm","importId"].includes(k))) {
      throw new BridgeError("REVIEW_REQUIRED", "Save only the reviewed importId with confirm set to true.");
    }
    table.review = null; // One use, including when a response is lost.
    return saveRowsToTrimble(review.proposed,review);
  }

  function publicAssembly(row) {
    // Select fields explicitly. Keep model internals, service responses and credentials private.
    return {
      uniqueId: row.uniqueId, assemblyMark: row.assemblyMark, modelName: row.modelName,
      sequence: sequenceOf(row) || null, status: row.status, updatedAt: row.updatedAt,
      staged: state.dirtyIds.has(row.uniqueId)
    };
  }
  async function runViewerAction(action, args) {
    if (viewerBusy) throw new BridgeError("BUSY", "Another viewer command is running.");
    viewerBusy = true;
    try {
      if (action === "colorByStatus") return await color();
      if (action === "showAll") {
        clearTimeout(sequenceInputTimer);
        els.sequenceFilter.value = "";
        return await showAll();
      }
      const number = args.sequence;
      if (!Number.isSafeInteger(number) || number < 1) {
        throw new BridgeError("INVALID_SEQUENCE", "Supply a positive integer sequence.");
      }
      const mode = action === "showExact" ? "exact" : "upTo";
      if (!targetsForRows(selectedForSequence(mode, number)).length) {
        throw new BridgeError("NO_MATCH", "No loaded assemblies match. Visibility was left unchanged.");
      }
      clearTimeout(sequenceInputTimer);
      els.sequenceFilter.value = String(number);
      return await show(mode);
    } finally {
      viewerBusy = false;
    }
  }
  async function bridgeCommand({action, projectId, args = {}}) {
    if (!bridgeActions.includes(action)) throw new BridgeError("UNKNOWN_ACTION", "Unsupported tracker action.");
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      throw new BridgeError("INVALID_ARGS", "Expected an argument object.");
    }
    const table = bridgeTable;
    const connected = !!(state.workspace?.viewer && state.project?.id);
    if (connected && projectId !== state.project.id) {
      throw new BridgeError("PROJECT_MISMATCH", "The tracker and viewer are in different projects.");
    }
    const ready = !!(connected && table && table.project === state.project &&
      !els.refresh.disabled && !state.saveInFlight && !state.storagePromise);
    const savedScheduleLoaded = !!table?.savedScheduleLoaded;
    if (action === "ping") return {version:2, connected, ready, savedScheduleLoaded, actions:bridgeActions};
    if (!ready) throw new BridgeError("NOT_READY", "Wait for the tracker to finish loading assemblies or refresh it.");
    if (action === "importSchedule" || action === "saveSchedule") {
      if (!savedScheduleLoaded || !table.lastRead || !state.storage || !state.accessToken) {
        throw new BridgeError("STORAGE_NOT_READY", "Load the current saved schedule in the tracker before importing or saving.");
      }
      return action === "importSchedule" ? previewImport(args,table) : saveImport(args,table);
    }

    const rows = state.assemblies;
    if (action === "getSummary") {
      const byStatus = Object.fromEntries(statuses.map(status => [status, 0]));
      let sequencedCount = 0, stagedCount = 0;
      for (const row of rows) {
        byStatus[row.status]++;
        if (sequenceOf(row)) sequencedCount++;
        if (state.dirtyIds.has(row.uniqueId)) stagedCount++;
      }
      return {assemblyCount:rows.length, sequencedCount, stagedCount, byStatus, savedScheduleLoaded};
    }
    if (action === "getAssemblyStatus") {
      if (typeof args.uniqueId !== "string" || !args.uniqueId.trim()) {
        throw new BridgeError("INVALID_ID", "Supply a nonempty uniqueId.");
      }
      const key = args.uniqueId.trim().toLowerCase();
      const row = rows.find(item => item.uniqueId.toLowerCase() === key);
      if (!row) throw new BridgeError("NOT_FOUND", "No loaded assembly has this Unique ID.");
      return {...publicAssembly(row), savedScheduleLoaded};
    }
    if (action === "getAssemblies") {
      const {offset = 0, limit = 100} = args;
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
        throw new BridgeError("INVALID_PAGE", "Use a nonnegative integer offset and a limit from 1 to 500.");
      }
      const page = rows.slice(offset, offset + limit).map(publicAssembly);
      const nextOffset = offset + page.length < rows.length ? offset + page.length : null;
      return {assemblyCount:rows.length, offset, nextOffset, savedScheduleLoaded, rows:page};
    }
    if (action === "exportSchedule") {
      const stagedCount = rows.filter(row => state.dirtyIds.has(row.uniqueId)).length;
      return {rows:rows.map(exportRow), stagedCount, savedScheduleLoaded};
    }
    const result = await runViewerAction(action, args);
    if (table !== bridgeTable) throw new BridgeError("STALE_VIEW", "The tracker changed during the command.");
    if (!result) throw new BridgeError("VIEWER_FAILED", "The viewer operation failed. Check the tracker for details.");
    return result;
  }

  async function onBridgeMessage(event) {
    if (window.parent === window || event.source !== window.parent || event.origin !== connectOrigin) return;
    const request = event.data;
    if (request?.type !== bridgeType || event.ports?.length !== 1) return;
    const [port] = event.ports;
    const {requestId} = request;
    if (typeof requestId !== "string" || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(requestId)) {
      port.close();
      return;
    }
    const reply = {type:bridgeType, requestId};
    try {
      const result = await bridgeCommand(request);
      port.postMessage({...reply, success:true, result});
    } catch (error) {
      const failure = error instanceof BridgeError
        ? {code:error.code, message:error.message}
        : {code:"TRACKER_ERROR", message:"The tracker could not complete the command."};
      port.postMessage({...reply, success:false, error:failure});
    } finally {
      port.close();
    }
  }

  async function resumeStorageWithToken(value) {
    const token=permissionToken(value);if(!token)return;
    state.accessToken=token;
    const pendingRows=state.assemblies.filter(row=>state.pendingWriteIds.has(row.uniqueId));const ready=await initializeTrimbleStorage({load:true});
    if(ready&&pendingRows.length)await saveRowsToTrimble(pendingRows);
  }
  async function reloadProject() {
    try{clearProjectData();render();state.project=await state.workspace.project.getProject();setStatus(`Connected to ${state.project?.name||"Trimble Connect"}`);await refresh();await enableTrimbleStorage();}
    catch(error){setStatus("Could not reload the Trimble project",error.message||String(error));}
  }
  function onWorkspaceEvent(event,args) {
    if(event==="extension.accessToken"||event==="embed.session.refreshed")void resumeStorageWithToken(args?.data??args);
    else if(event==="project.onChanged"){
      const nextId=norm(args?.data?.id??args?.data?.projectId);if(!nextId||nextId!==state.project?.id)void reloadProject();
    }else if(event==="extension.sessionInvalid"||event==="extension.sessionLogOut"){
      clearTransientData();render();setStatus("Trimble session ended","Reopen the extension after signing in. No token or schedule draft was retained.");
    }else if(event==="extension.closing")clearTransientData();
  }
  async function connect(){
    render();const bridge=window.TrimbleConnectWorkspace;
    if(!bridge?.connect)return setStatus("Standalone mode — open this as a Trimble extension.","Property Set storage is available only inside the current Trimble project.");
    try{state.workspace=await bridge.connect(window.parent,onWorkspaceEvent,30000);state.project=await state.workspace.project.getProject();setStatus(`Connected to ${state.project?.name||"Trimble Connect"}`);await refresh();await enableTrimbleStorage();}
    catch(error){setStatus("Standalone mode — connection unavailable.",error.message||String(error));}
  }
  els.selectedSequence.placeholder="Optional";
  els.selectedSequence.title="Leave blank to keep the saved sequence, or leave an unnumbered assembly unassigned.";
  window.addEventListener("message", onBridgeMessage);
  window.addEventListener("pagehide", clearTransientData);
  window.addEventListener("beforeunload", clearTransientData);
  els.refresh.addEventListener("click",refresh);els.import.addEventListener("change",e=>importExcel(e.target.files[0]));els.importToTrimble.addEventListener("click",saveImportedRows);els.export.addEventListener("click",exportExcel);els.template.addEventListener("click",template);els.apply.addEventListener("click",apply);els.search.addEventListener("input",render);els.sequenceFilter.addEventListener("input",sequenceInputChanged);els.exact.addEventListener("click",()=>showFromButton("exact"));els.upto.addEventListener("click",()=>showFromButton("upTo"));els.color.addEventListener("click",color);setSequenceMode("upTo");connect();
})();
