// Real Laya browser inference bridge for VERBOS.
// Supports both the hosted model and a model folder already downloaded to the user's PC.
const MODEL_BASE = "https://huggingface.co/VishalMysore/layaForWeb/resolve/main/";
const RUNTIME_BASE = "https://vishalmysore.github.io/layaForWeb/";
let enginePromise = null, engine = null, localModelFiles = null, wasmThreadCount = 1, layaBackendLabel = "WASM q8e8";

function setLayaStatus(message, color) {
  const el = document.querySelector("#layaStatus");
  if (el) { el.textContent = "● " + message; if (color) el.style.color = color; }
}
function installLocalModelPicker() {
  const connectButton = document.querySelector("#layaCheck");
  if (connectButton) {
    connectButton.textContent = "Laya 자동 다운로드 및 연결";
    connectButton.title = "처음 한 번 모델을 다운로드합니다. 이후에는 브라우저 캐시를 재사용합니다.";
  }
  if (document.querySelector("#verbosLayaFolderInput")) return;
  const status = document.querySelector("#layaStatus");
  if (!status) return;
  const wrap = document.createElement("div");
  wrap.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "이미 받은 모델 폴더 사용 (선택사항)";
  button.style.cssText = "cursor:pointer;padding:7px 11px;border:1px solid var(--border,#64748b);border-radius:8px;background:var(--panel,#182235);color:inherit";
  const input = document.createElement("input");
  input.id = "verbosLayaFolderInput";
  input.type = "file";
  input.webkitdirectory = true;
  input.multiple = true;
  input.hidden = true;
  input.addEventListener("change", () => {
    const files = Array.from(input.files || []);
    if (!files.length) return;
    localModelFiles = new Map();
    for (const file of files) {
      const path = (file.webkitRelativePath || file.name).replace(/\\\\/g, "/").toLowerCase();
      localModelFiles.set(path, file);
      if (!localModelFiles.has(file.name.toLowerCase())) localModelFiles.set(file.name.toLowerCase(), file);
    }
    engine = null;
    enginePromise = null;
    setLayaStatus("로컬 모델 폴더 선택됨 · " + files.length + "개 파일 확인","var(--green)");
    const out = document.querySelector("#out");
    if (out) out.textContent = "선택한 폴더에서 manifest, tokenizer, ONNX 모델 파일을 확인한 뒤 로드합니다.";
  });
  button.addEventListener("click", () => input.click());
  const note = document.createElement("small");
  note.textContent = "처음 연결할 때 모델을 자동으로 다운로드합니다(수백 MB). 다음부터는 저장된 캐시를 사용합니다.";
  note.style.cssText = "display:block;flex-basis:100%;color:var(--muted,#94a3b8);font-size:11px;line-height:1.4";
  wrap.append(button, input, note);
  status.insertAdjacentElement("afterend", wrap);
}
function findLocalFile(path) {
  if (!localModelFiles) return null;
  const normalized = String(path).replace(/\\\\/g, "/").toLowerCase().replace(/^\.\//, "");
  if (localModelFiles.has(normalized)) return localModelFiles.get(normalized);
  const suffix = "/" + normalized;
  for (const [key, file] of localModelFiles) {
    if (key.endsWith(suffix) || key === normalized.split("/").pop()) return file;
  }
  return null;
}
async function readLocalBytes(path) {
  const file = findLocalFile(path);
  return file ? new Uint8Array(await file.arrayBuffer()) : null;
}
async function fetchBytes(url, onProgress, localPath) {
  if (localPath) {
    const local = await readLocalBytes(localPath);
    if (local) { if (onProgress) onProgress(local.length, local.length); return local; }
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error("파일 다운로드 실패: HTTP " + response.status + " · " + url);
  const total = Number(response.headers.get("content-length")) || 0;
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader(), chunks = []; let size = 0;
  for (;;) { const {done,value}=await reader.read(); if(done) break; chunks.push(value); size+=value.length; if(onProgress) onProgress(size,total); }
  const out=new Uint8Array(size); let offset=0;
  for(const chunk of chunks){out.set(chunk,offset);offset+=chunk.length;} return out;
}
async function fetchJson(name) {
  const local = await readLocalBytes(name);
  if (local) return JSON.parse(new TextDecoder().decode(local));
  const response = await fetch(MODEL_BASE + name);
  if (!response.ok) throw new Error(name + " 다운로드 실패: HTTP " + response.status);
  return response.json();
}
async function fetchParts(entry,onProgress) {
  let cache=null;
  try { if (entry.sha256) cache=await caches.open("verbos-laya-"+entry.sha256.slice(0,16)); } catch {}
  const output=new Uint8Array(entry.size); let offset=0;
  for(const part of entry.parts){
    const local = await readLocalBytes(part);
    let bytes = local;
    const url=MODEL_BASE+part;
    if(!bytes) {
      try { const hit=cache&&await cache.match(url); if(hit) bytes=new Uint8Array(await hit.arrayBuffer()); } catch {}
    }
    if(!bytes) {
      bytes=await fetchBytes(url,n=>onProgress(offset+n,entry.size));
      try { if(cache) await cache.put(url,new Response(bytes)); } catch {}
    }
    if(offset+bytes.length>entry.size) throw new Error("Laya 모델 조각 크기가 올바르지 않습니다: "+part);
    output.set(bytes,offset); offset+=bytes.length; onProgress(offset,entry.size);
  }
  if(offset!==entry.size) throw new Error("Laya 모델 다운로드가 완료되지 않았습니다.");
  return output;
}
async function prepareWasmIsolation() {
  if (!("serviceWorker" in navigator)) return false;
  try {
    const scriptURL = new URL("./coi-sw.js", import.meta.url);
    const scopeURL = new URL("./", import.meta.url);
    await navigator.serviceWorker.register(scriptURL, { scope: scopeURL.pathname });
    await navigator.serviceWorker.ready;

    if (!window.crossOriginIsolated) {
      let alreadyReloaded = false;
      try { alreadyReloaded = sessionStorage.getItem("verbos-laya-coi-reload") === "1"; } catch {}
      if (!alreadyReloaded) {
        try { sessionStorage.setItem("verbos-laya-coi-reload", "1"); } catch {}
        setLayaStatus("빠른 추론 모드 준비 중 · 페이지 새로고침…", "var(--muted)");
        window.location.reload();
        throw new Error("빠른 추론 모드로 전환 중입니다. 페이지가 다시 열리면 실행을 눌러 주세요.");
      }
    } else {
      try { sessionStorage.removeItem("verbos-laya-coi-reload"); } catch {}
    }
  } catch (error) {
    if (String(error?.message || error).includes("전환 중입니다")) throw error;
    console.warn("[VERBOS-LAYA] Threaded WASM setup unavailable; using single-thread fallback.", error);
  }
  return !!window.crossOriginIsolated && typeof SharedArrayBuffer !== "undefined";
}
async function hasLayaWebGPU(){
  try {
    if(!navigator.gpu) return false;
    const adapter=await navigator.gpu.requestAdapter();
    return !!adapter;
  } catch { return false; }
}
async function loadLaya(){
  if(engine)return engine;if(enginePromise)return enginePromise;
  enginePromise=(async()=>{
    setLayaStatus("빠른 추론 환경 확인 중…","var(--muted)");
    const threadedWasm = await prepareWasmIsolation();
    const gpuAvailable = await hasLayaWebGPU();
    setLayaStatus("실제 Laya 모듈 불러오는 중…","var(--muted)");
    const [ort,tokenizerModule,core]=await Promise.all([
      import(RUNTIME_BASE+"vendor/ort.min.mjs"),
      import(RUNTIME_BASE+"vendor/tokenizers.min.js"),
      import(RUNTIME_BASE+"laya-core.js")
    ]).catch(async () => Promise.all([
      import(RUNTIME_BASE+"vendor/ort.min.mjs"),
      import(RUNTIME_BASE+"vendor/tokenizers.min.mjs"),
      import(RUNTIME_BASE+"laya-core.js")
    ]));
    ort.env.wasm.wasmPaths=RUNTIME_BASE+"vendor/";
    wasmThreadCount=threadedWasm?Math.max(2,Math.min(4,navigator.hardwareConcurrency||4)):1;
    ort.env.wasm.numThreads=wasmThreadCount;
    setLayaStatus(localModelFiles ? "선택한 폴더에서 모델 정보 확인 중…" : "모델 정보 확인 중…","var(--muted)");
    const manifest=await fetchJson("manifest.json");
    const variants=manifest.variants||{};
    if(!Object.keys(variants).length)throw new Error("manifest.json에서 사용 가능한 Laya 모델을 찾지 못했습니다.");

    // q4e8 is the only upstream browser build with WebGPU MatMulNBits support.
    // Prefer a local q8e8 model when that is all the user selected locally.
    let variantKey=(gpuAvailable&&variants.q4e8)?"q4e8":(variants.q8e8?"q8e8":Object.keys(variants)[0]);
    if(localModelFiles&&variantKey==="q4e8"&&!findLocalFile(variants.q4e8.onnx)&&findLocalFile(variants.q8e8?.onnx)) variantKey="q8e8";
    let variant=variants[variantKey];
    if(!variant)throw new Error("선택한 Laya 모델 구성을 찾지 못했습니다.");

    const [tj,tc,cfg]=await Promise.all(["tokenizer.json","tokenizer_config.json","rl_agent_config.json"].map(fetchJson));
    const tokenizer=new tokenizerModule.Tokenizer(tj,tc);
    const loadGraphAndWeights=async(v)=>{
      const graph=await fetchBytes(MODEL_BASE+v.onnx,null,v.onnx);
      setLayaStatus("Laya 가중치 준비 중…","var(--muted)");
      const weights=await fetchParts(v.data,(got,total)=>setLayaStatus((localModelFiles?"로컬 모델 읽는 중… ":"모델 다운로드 중… ")+(total?Math.floor(got/total*100):0)+"%","var(--muted)"));
      return {graph,weights};
    };

    let backend=(variantKey==="q4e8"&&gpuAvailable)?"WebGPU":"WASM";
    let modelFiles=await loadGraphAndWeights(variant);
    setLayaStatus(backend==="WebGPU"?"GPU 추론 엔진 준비 중…":"브라우저 추론 엔진 준비 중…","var(--muted)");
    let session;
    try {
      session=await ort.InferenceSession.create(modelFiles.graph,{
        executionProviders:backend==="WebGPU"?["webgpu","wasm"]:["wasm"],
        graphOptimizationLevel:"all",
        externalData:[{path:variant.data.name,data:modelFiles.weights}]
      });
    } catch(error) {
      if(backend!=="WebGPU"||!variants.q8e8) throw error;
      console.warn("[VERBOS-LAYA] WebGPU session failed; falling back to q8e8 WASM.",error);
      setLayaStatus("GPU 호환성 확인 실패 · 정확도 우선 CPU 모델로 전환 중…","var(--muted)");
      variantKey="q8e8";variant=variants.q8e8;backend="WASM";
      modelFiles=await loadGraphAndWeights(variant);
      session=await ort.InferenceSession.create(modelFiles.graph,{
        executionProviders:["wasm"],
        graphOptimizationLevel:"all",
        externalData:[{path:variant.data.name,data:modelFiles.weights}]
      });
    }
    engine=new core.Laya(ort,session,tokenizer,cfg);
    layaBackendLabel=backend+" "+variantKey+(backend==="WASM"?" · "+wasmThreadCount+"스레드":"");
    setLayaStatus("실제 Laya 연결됨 · "+(localModelFiles?"내 PC 모델":"브라우저 모델")+" · "+layaBackendLabel,"var(--green)");
    return engine;
  })().catch(error=>{
    enginePromise=null;setLayaStatus("Laya 로드 실패","var(--red)");
    const out=document.querySelector("#out");
    if(out)out.textContent="Laya 로드 실패: "+(error?.message||error)+"\\n\\n선택한 폴더에 manifest.json, tokenizer.json, tokenizer_config.json, rl_agent_config.json, ONNX 파일과 가중치 조각이 모두 있는지 확인해 주세요.";
    throw error;
  });
  return enginePromise;
}
installLocalModelPicker();
window.VERBOS_LAYA_INIT=loadLaya;
window.VERBOS_LAYA_PREDICT=async(state,questions)=>{
  const model=await loadLaya();
  setLayaStatus("Laya 판단 실행 중…","var(--muted)");
  const result=await model.systemOne(state,questions);
  setLayaStatus("실제 Laya 연결됨 · "+(localModelFiles?"내 PC 모델":"브라우저 모델")+" · "+layaBackendLabel,"var(--green)");
  return result;
};
