type Story = {sourceUrl:string; sourceName:string; title?:string; headlineZh?:string};
const stopWords = new Set("a an ai the to of for with from on in by its new is and as at launches launch unveils introduces introducing releases release announces model".split(" "));

export function extractEventFingerprint(headline:string){
  const text=headline.normalize("NFKC").toLowerCase()
    .replace(/open\s+ai/g,"openai").replace(/deep\s+seek|深度求索/g,"deepseek")
    .replace(/英伟达/g,"nvidia").replace(/华为/g,"huawei")
    .replace(/(?:两|二|2)\s*万|20,?000|20k/g," 20000 ")
    .replace(/大学生|高校|university students|college students/g," students ")
    .replace(/([a-z])[- ]+(?=v?\d)/g,"$1 ")
    .replace(/(deepseek|gpt|gemini|claude)(?=v?\d)/g,"$1 ");
  const tokens=new Set<string>();
  for(const part of text.match(/[a-z0-9]+(?:\.\d+)*|\p{Script=Han}+/gu)??[]){
    if(stopWords.has(part))continue;
    if(/^\p{Script=Han}/u.test(part)){
      for(let i=1;i<part.length;i++)tokens.add(part.slice(i-1,i+1));
    }else tokens.add(part);
  }
  const entities=new Set([...tokens].filter(t=>/^[a-z][a-z0-9.]{2,}$|^\d/.test(t)));
  const versions=[...tokens].filter(t=>/^v?\d+(?:\.\d+)+$|^v\d+$/.test(t));
  // Version labels and date-only release tags can refer to the same build.
  let event:string|undefined;
  if(tokens.has("skydive") && tokens.has("openai"))event="openai/skydive";
  if(tokens.has("deepseek")){
    const version=versions[0]?.replace(/^v/,"") ?? (tokens.has("1214")?"4.1":undefined);
    if(version)event="deepseek/"+version;
    else if(/新版本|重磅更新|模型更新|新模型|new (?:model|version)|model update/.test(text))event="deepseek/update";
  }
  if(tokens.has("cann") && (tokens.has("students") || tokens.has("20000")))event="cann/students";
  const development = /outage|服务中断|宕机/.test(text)?"outage":
    /restored|恢复服务/.test(text)?"restored":
    /撤回|下架|withdrawn|recalled/.test(text)?"withdrawn":
    /降价|price cut/.test(text)?"price":
    /漏洞|vulnerability/.test(text)?"security":"announcement";
  return {tokens,entities,versions,event,development};
}

function jaccard(a:Set<string>,b:Set<string>){
  let common=0;
  for(const term of a)if(b.has(term))common++;
  return common / (a.size+b.size-common || 1);
}

function fingerprint(row:Story){
  return extractEventFingerprint(row.title??row.headlineZh??"");
}

type Fingerprint=ReturnType<typeof fingerprint>;
function alike(a:Fingerprint,b:Fingerprint){
  if(a.development!==b.development)return false;
  if(a.event && b.event)return a.event===b.event;
  if(a.versions.length && b.versions.length && !a.versions.some(v=>b.versions.includes(v)))return false;
  const entities=jaccard(a.entities,b.entities);
  const similarity=jaccard(a.tokens,b.tokens);
  return (a.entities.size>=2 && b.entities.size>=2 && entities>=0.75) ||
    (Math.min(a.tokens.size,b.tokens.size)>=4 && similarity>=0.72);
}

export function sameNewsEvent(a:Story,b:Story){
  return a.sourceUrl===b.sourceUrl || alike(fingerprint(a),fingerprint(b));
}

function authority(row:Story){
  const host=URL.parse(row.sourceUrl)?.hostname??"";
  if(/(?:^|\.)(?:openai\.com|deepseek\.com|anthropic\.com|nvidia\.com|huawei\.com|huggingface\.co|blog\.google|deepmind\.google|ai\.meta\.com)$/.test(host))return 3;
  if(/news\.google\.com$|news\.ycombinator\.com$/.test(host)||/Google News|Hacker News/.test(row.sourceName))return 0;
  return 1;
}

// Keep the earliest rank for an event even when a better source arrives later.
export function distinctNewsEvents<T extends Story>(rows:readonly T[],previous:readonly Story[]=[]):T[]{
  const previousUrls=new Set(previous.map(r=>r.sourceUrl));
  const seen=previous.map(fingerprint);
  const picks:{row:T;key:Fingerprint}[]=[];
  const entries=rows.map(row=>({row,key:fingerprint(row)}));
  // Resolve versionless reporting only when this batch has one unambiguous release.
  const releases=new Set(entries.map(e=>e.key.event).filter(e=>e?.startsWith("deepseek/") && e!=="deepseek/update"));
  for(const {row,key} of entries){
    if(key.event==="deepseek/update" && releases.size===1)key.event=[...releases][0];
    if(previousUrls.has(row.sourceUrl)||seen.some(p=>alike(key,p)))continue;
    const match=picks.find(p=>p.row.sourceUrl===row.sourceUrl||alike(p.key,key));
    if(!match)picks.push({row,key});
    else if(authority(row)>authority(match.row)){
      match.row=row;
      match.key=key;
    }
  }
  return picks.map(p=>p.row);
}
