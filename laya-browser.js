// Real Laya browser inference bridge for VERBOS.
const MODEL_BASE = "https://huggingface.co/VishalMysore/layaForWeb/resolve/main/";
const RUNTIME_BASE = "https://vishalmysore.github.io/layaForWeb/";
let enginePromise = null, engine = null;
function setLayaStatus(message, color) {
  const el = document.querySelector("#layaStatus");
  if (el) { el.textContent = "● " + message; if (color) el.style.color = color; }
}
async function fetchBytes(url, onProgress) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("파일 다운로드 실패: HTTP " + response.status + " · " + url);
  const total = Number(response.headers.get("content-length")) || 0;
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader(), chunks = []; let size = 0;
  for (;;) { const {done,value}=await reader.read(); if(done) break; chunks.push(value); size+=value.length; if(onProgress) onProgress(size,total); }
  const out=new Uint8Array(size); let offset=0;
  for(const chunk of chunks){out.set(chunk,offset);offset+=chunk.length;} return out;
}
async function fetchParts(entry,onProgress) {
  let cache=null; try{cache=await caches.open("verbos-laya-"+entry.sha256.slice(0,16));}catch{}
  const output=new Uint8Array(entry.size); let offset=0;
  for(const part of entry.parts){
    const url=MODEL_BASE+part; let bytes=null;
    try{const hit=cache&&await cache.match(url);if(hit)bytes=new Uint8Array(await hit.arrayBuffer());}catch{}
    if(!bytes){bytes=await fetchBytes(url,n=>onProgress(offset+n,entry.size));try{if(cache)await cache.put(url,new Response(bytes));}catch{}}
    if(offset+bytes.length>entry.size)throw new Error("Laya 모델 조각 크기가 올바르지 않습니다.");
    output.set(bytes,offset);offset+=bytes.length;onProgress(offset,entry.size);
  }
  if(offset!==entry.size)throw new Error("Laya 모델 다운로드가 완료되지 않았습니다."); return output;
}
async function loadLaya(){
  if(engine)return engine;if(enginePromise)return enginePromise;
  enginePromise=(async()=>{
    setLayaStatus("실제 Laya 모듈 불러오는 중…","var(--muted)");
    const [ort,tokenizerModule,core]=await Promise.all([
      import(RUNTIME_BASE+"vendor/ort.min.mjs"),
      import(RUNTIME_BASE+"vendor/tokenizers.min.mjs"),
      import(RUNTIME_BASE+"laya-core.js")
    ]);
    ort.env.wasm.wasmPaths=RUNTIME_BASE+"vendor/";ort.env.wasm.numThreads=1;
    setLayaStatus("모델 정보 확인 중…","var(--muted)");
    const mr=await fetch(MODEL_BASE+"manifest.json");if(!mr.ok)throw new Error("Laya manifest를 읽지 못했습니다: HTTP "+mr.status);
    const manifest=await mr.json(),variant=manifest.variants.q8e8||Object.values(manifest.variants)[0];
    if(!variant)throw new Error("사용 가능한 Laya 모델을 찾지 못했습니다.");
    const [tj,tc,cfg]=await Promise.all(["tokenizer.json","tokenizer_config.json","rl_agent_config.json"].map(async f=>{const r=await fetch(MODEL_BASE+f);if(!r.ok)throw new Error(f+" 다운로드 실패: HTTP "+r.status);return r.json();}));
    const tokenizer=new tokenizerModule.Tokenizer(tj,tc);
    const graph=await fetchBytes(MODEL_BASE+variant.onnx);
    setLayaStatus("Laya 모델 다운로드 중… 0%","var(--muted)");
    const weights=await fetchParts(variant.data,(got,total)=>setLayaStatus("Laya 모델 다운로드 중… "+(total?Math.floor(got/total*100):0)+"%","var(--muted)"));
    setLayaStatus("브라우저 추론 엔진 준비 중…","var(--muted)");
    const session=await ort.InferenceSession.create(graph,{executionProviders:["wasm"],graphOptimizationLevel:"all",externalData:[{path:variant.data.name,data:weights}]});
    engine=new core.Laya(ort,session,tokenizer,cfg);
    setLayaStatus("실제 Laya 연결됨 · 브라우저 CPU 추론","var(--green)");return engine;
  })().catch(error=>{enginePromise=null;setLayaStatus("Laya 로드 실패","var(--red)");const out=document.querySelector("#out");if(out)out.textContent="Laya 로드 실패: "+(error?.message||error);throw error;});
  return enginePromise;
}
window.VERBOS_LAYA_INIT=loadLaya;
window.VERBOS_LAYA_PREDICT=async(state,questions)=>{const model=await loadLaya();setLayaStatus("Laya 판단 실행 중…","var(--muted)");const result=await model.systemOne(state,questions);setLayaStatus("실제 Laya 연결됨 · 브라우저 CPU 추론","var(--green)");return result;};
