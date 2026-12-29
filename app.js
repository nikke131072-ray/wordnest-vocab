(() => {
  "use strict";
  const API = "https://api.opendictionary.dev/api/v3";
  const DB_NAME = "wordnest-local";
  const STORE = "app";
  const $ = (id) => document.getElementById(id);
  const state = { lists: [], activeListId: null, dialogMode: "new", currentQuery: "", lookupId: 0, currentItem: null, currentEntry: null, editor: null };

  // IndexedDB：單字清單只留在使用者目前裝置，不上傳至本專案的任何伺服器。
  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function readData() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get("state");
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  }
  async function saveData() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put({ lists: state.lists, activeListId: state.activeListId }, "state");
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
  const clean = (s) => String(s ?? "").trim();
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
  const activeList = () => state.lists.find(x => x.id === state.activeListId);

  async function init() {
    try {
      const saved = await readData();
      if (saved && Array.isArray(saved.lists) && saved.lists.length) {
        state.lists = saved.lists;
        state.activeListId = saved.activeListId || saved.lists[0].id;
        if (!activeList()) state.activeListId = state.lists[0].id;
      } else {
        const first = { id: uid(), name: "我的單字", items: [] };
        state.lists = [first]; state.activeListId = first.id; await saveData();
      }
      renderLists();
    } catch {
      showError("無法啟用本機儲存空間。請確認 Safari 沒有停用網站資料儲存功能。");
    }
  }

  function renderLists() {
    const select = $("listSelect");
    select.innerHTML = state.lists.map(l => `<option value="${esc(l.id)}">${esc(l.name)} (${l.items.length})</option>`).join("");
    select.value = state.activeListId;
    renderItems();
  }
  function renderItems() {
    const list = activeList();
    const host = $("savedItems");
    if (!list || !list.items.length) {
      host.innerHTML = '<div class="empty">這個清單目前沒有單字。輸入單字並查詢，就會自動加入。</div>';
      return;
    }
    host.innerHTML = list.items.slice().reverse().map(item => `
      <article class="saved-item">
        <button class="saved-open" data-word="${esc(item.word)}" type="button" aria-label="開啟 ${esc(item.word)}"><span class="word">${esc(item.word)}</span><span class="date">${new Date(item.addedAt).toLocaleDateString("zh-TW")}</span></button>
        <button class="small-btn danger remove-item" data-id="${esc(item.id)}" type="button">移除</button>
      </article>`).join("");
    host.querySelectorAll(".saved-open").forEach(b => b.addEventListener("click", () => {
      lookup(b.dataset.word, false);
      $("result").scrollIntoView({block:"start",behavior:window.matchMedia?.("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"});
    }));
    host.querySelectorAll(".remove-item").forEach(b => b.addEventListener("click", async () => {
      const list = activeList();
      list.items = list.items.filter(x => x.id !== b.dataset.id);
      await saveData(); renderLists();
    }));
  }

  function showError(message) {
    $("result").classList.remove("hidden");
    $("result").innerHTML = `<div class="error">${esc(message)}</div>`;
  }
  // Only accept explicit accent metadata or clearly tagged recording filenames.
  function accentMatches(item, accent) {
    const labels = [...(item.accents || []), ...(item.tags || [])].flatMap(x=>String(x).toLowerCase().replace(/[-_]/g," ").split(/[,;、]/).map(t=>t.trim()));
    const names = accent === "UK" ? ["uk","gb","en gb","british","british english","received pronunciation","rp","general british","standard southern british","london","england","united kingdom"] : ["us","usa","en us","american","american english","general american","united states"];
    if (labels.some(x=>names.includes(x))) return true;
    const file = String(item.file || item.audio || item.mp3Url || item.oggUrl || "").split("/").pop().toLowerCase();
    return accent === "UK" ? /(?:^|[-_])(?:uk|gb)(?:[-_.]|$)/.test(file) : /(?:^|[-_])(?:us|usa)(?:[-_.]|$)/.test(file);
  }
  function safeUrl(raw, hosts) {
    try { const u=new URL(String(raw).replace(/^\/\//,"https://")); return u.protocol==="https:" && !u.username && !u.password && hosts.includes(u.hostname) ? u.href : ""; } catch { return ""; }
  }
  const audioHosts=["upload.wikimedia.org","ssl.gstatic.com","api.dictionaryapi.dev","lex-audio.useremarkable.com"];
  function recordingsFor(entry, accent) {
    const all=(entry.entries || []).flatMap(e=>e.audio || []);
    const primary=all.filter(a=>accentMatches(a,accent)).flatMap(a=>[a.mp3Url,a.oggUrl].map(url=>({url:safeUrl(url,audioHosts),source:"Wikimedia Commons",author:a.author,license:a.license?.name,link:safeUrl(a.sourceUrl,["commons.wikimedia.org"])})));
    const secondary=(entry.audioFallback || []).filter(a=>accentMatches(a,accent)).map(a=>({url:safeUrl(a.audio,audioHosts),source:"Free Dictionary API",license:a.license?.name,link:safeUrl(a.sourceUrl,["commons.wikimedia.org"])}));
    return [...new Map([...primary,...secondary].filter(a=>a.url).map(a=>[a.url,a])).values()];
  }
  // IPA is phonetic notation, never reverse its characters based on spelling.
  function normalizeIPA(raw) {
    const text=clean(raw).normalize("NFC").replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "");
    const body=text.replace(/^[/\[]|[/\]]$/g, "").trim();
    if(!body || body.length>120 || !/^[\p{Script=Latin}\p{Script=Greek}\p{M}\s.ˈˌːˑʰʷʲ˞ʼʔ‿͡\-]+$/u.test(body))return "";
    return "/"+body+"/";
  }
  function ipaFor(entry, accent) {
    const direct=(entry.wikiIPA || []).filter(x=>accentMatches(x,accent)).map(x=>normalizeIPA(x.ipa)).find(Boolean);
    if(direct)return {text:direct,source:"英文維基詞典原文"};
    const backup=(entry.audioFallback || []).filter(x=>accentMatches(x,accent)).map(x=>normalizeIPA(x.text)).find(Boolean);
    if(backup)return {text:backup,source:"Free Dictionary API"};
    const all=(entry.entries || []).flatMap(e=>e.pronunciations || []);
    const primary=all.filter(x=>accentMatches(x,accent)).map(x=>normalizeIPA(x.ipa)).find(Boolean);
    return {text:primary || "",source:primary?"Open Dictionary API（未交叉核對）":""};
  }
  const speakerIcon='<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg>';
  let audioPlayer=null, speech=null, playToken=0, currentStatus=null;
  function stopPlayback() {
    playToken++;
    if(audioPlayer){audioPlayer.pause();audioPlayer.removeAttribute("src");audioPlayer.load();audioPlayer=null;}
    if(speech && window.speechSynthesis) window.speechSynthesis.cancel();
    speech=null;
    if(currentStatus && currentStatus.textContent.includes("播放中")) currentStatus.textContent="播放已停止";
    currentStatus=null;
  }
  function speakQuery(query,accent,status,token) {
    if(token!==playToken)return;
    if(!window.speechSynthesis || !window.SpeechSynthesisUtterance){status.textContent="此裝置無法使用系統語音。";return;}
    const lang=accent==="UK"?"en-GB":"en-US";
    const voices=window.speechSynthesis.getVoices();
    const voice=voices.find(v=>v.lang.replace(/_/g,"-").toLowerCase()===lang.toLowerCase() && v.localService) || voices.find(v=>v.lang.replace(/_/g,"-").toLowerCase()===lang.toLowerCase());
    if(voices.length && !voice){status.textContent="沒有對應口音的系統語音，請在 iPhone 設定中下載。";return;}
    speech=new SpeechSynthesisUtterance(query);speech.lang=lang;if(voice)speech.voice=voice;
    speech.rate=0.9;
    speech.onstart=()=>{if(token===playToken)status.textContent="播放中 · 系統合成語音（非錄音）";};
    speech.onend=()=>{if(token===playToken)status.textContent="系統合成語音 · 播放完畢";};
    speech.onerror=()=>{if(token===playToken)status.textContent="系統語音未能播放，請再按喇叭或檢查裝置語音設定。";};
    status.textContent="準備播放系統合成語音…";
    try{window.speechSynthesis.speak(speech);}catch{status.textContent="無法播放系統語音。";}
  }
  function playPronunciation(entry,query,accent,status,forceSpeech=false) {
    stopPlayback();const token=playToken;currentStatus=status;
    const recordings=forceSpeech?[]:recordingsFor(entry,accent);
    if(!recordings.length){speakQuery(query,accent,status,token);return;}
    const audio=new Audio();audioPlayer=audio;audio.preload="auto";
    let index=0,attempt=0,timer;
    function next() {
      if(token!==playToken)return;
      clearTimeout(timer);
      const recording=recordings[index++];
      if(!recording){audio.pause();status.textContent="錄音無法播放，請按下方系統語音按鈕。";return;}
      const id=++attempt;let failed=false;
      const fail=()=>{if(token!==playToken||id!==attempt||failed)return;failed=true;next();};
      audio.onerror=fail;
      audio.onplaying=()=>{if(token!==playToken||id!==attempt||failed)return;clearTimeout(timer);status.textContent=`播放中 · ${recording.source}`;};
      audio.onended=()=>{if(token===playToken&&id===attempt)status.textContent=`${recording.source} · 播放完畢`;};
      status.textContent=`載入錄音 · ${recording.source}…`;
      audio.src=recording.url;
      timer=setTimeout(fail,12000);
      try{const result=audio.play();if(result)result.catch(fail);}catch{fail();}
    }
    next();
  }
  function pronunciationCard(entry,accent) {
    const ipa=ipaFor(entry,accent);
    const name=accent==="UK"?"🇬🇧 英式發音":"🇺🇸 美式發音", records=recordingsFor(entry,accent);
    const credits=records.filter((r,i,a)=>a.findIndex(x=>x.source===r.source&&x.link===r.link&&x.author===r.author)===i).map(r=>`<span>${r.link?`<a href="${esc(r.link)}" target="_blank" rel="noopener noreferrer">${esc(r.source)}</a>`:esc(r.source)}${r.author?` · ${esc(r.author)}`:""}${r.license?` · ${esc(r.license)}`:""}</span>`).join("<br>");
    return `<div class="pron-card"><div class="pron-label"><strong>${name}</strong><button class="play-btn" data-accent="${accent}" type="button" aria-label="播放${name.slice(5)}" title="播放發音">${speakerIcon}</button></div><div class="ipa" dir="ltr">${ipa.text?`<bdo dir="ltr" lang="en-fonipa">${esc(ipa.text)}</bdo>`:`<span lang="zh-Hant">暫無該口音音標</span>`}</div>${ipa.source?`<div class="ipa-source">${esc(ipa.source)}</div>`:""}<div class="audio-status" id="audio-${accent}" role="status">${records.length?"詞典錄音優先":"無對應錄音 · 系統語音"}</div>${records.length?`<button class="speech-btn" data-accent="${accent}" type="button">系統語音備援</button><div class="audio-credit">${credits}</div>`:""}</div>`;
  }
  const posLabels={verb:"動詞",noun:"名詞",adjective:"形容詞",adverb:"副詞",pronoun:"代名詞",preposition:"介系詞",conjunction:"連接詞",interjection:"感嘆詞",determiner:"限定詞",numeral:"數詞",particle:"助詞",phrase:"片語",proper_noun:"專有名詞","proper noun":"專有名詞",unknown:"其他"};
  const posLabel = pos => posLabels[pos] || pos || "其他";
  const han = s => Array.from(clean(s),c=>window.wordnestHanMap?.[c] || c).join("");
  // A Chinese script check alone is insufficient: reject all dialect language metadata first.
  function isMandarin(t) {
    const code=clean(t.languageCode).toLowerCase().replace(/_/g,"-");
    const name=clean(t.language).toLowerCase().replace(/\s+/g," ");
    const codes=new Set(["zh","cmn","zh-tw","zh-hant","zh-hant-tw","zh-cn","zh-hans","cmn-hant","cmn-hans"]);
    const names=new Set(["chinese","mandarin","mandarin chinese","standard chinese","standard mandarin","traditional chinese","simplified chinese","chinese (mandarin)","chinese (traditional)","chinese (simplified)"]);
    return (code?codes.has(code):names.has(name)) && (!name || names.has(name));
  }
  const rareLabel=/\b(?:archaic|obsolete|dated|rare|dialectal|dialect|literary|cantonese|hokkien|min nan|hakka|classical|cricket|baseball|heraldry|falconry|nautical|slang)\b/i;
  function conciseTerms(raw) {
    const text=clean(raw).normalize("NFC").replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,"");
    // Reject an entire foreign-script segment rather than stripping its letters.
    return [...new Set(text.split(/[\/／、，,；;\n]+/).map(x=>han(x).replace(/^[\s。]+|[\s。]+$/g,"")).filter(x=>
      x && Array.from(x).length<=18 && /\p{Script=Han}/u.test(x) && /^[\p{Script=Han}（()·・\s]+$/u.test(x) && !/[\u3400-\u4dbf\u{20000}-\u{323af}]/u.test(x)
    ))];
  }
  function translationFor(data) {
    const groups=new Map();
    for(const t of (Array.isArray(data?.translations)?data.translations:[])) {
      if(!isMandarin(t) || rareLabel.test([...(Array.isArray(t.tags)?t.tags:[]),t.sense,t.qualifier].join(" ")))continue;
      const terms=conciseTerms(t.translation); if(!terms.length)continue;
      const pos=clean(t.partOfSpeech).toLowerCase() || "unknown", sense=clean(t.sense);
      const key=pos+"\u0000"+sense.toLowerCase();
      if(!groups.has(key))groups.set(key,{pos,sense,terms:[],source:"dictionary"});
      const g=groups.get(key);
      g.terms=[...new Set([...g.terms,...terms])].slice(0,5);
    }
    // Merge only identical Chinese meanings within the same part of speech, not unrelated senses.
    const seen=new Set();
    return [...groups.values()].filter(g=>{const k=g.pos+"\u0000"+g.terms.slice().sort().join("、");if(seen.has(k))return false;seen.add(k);return true;});
  }
  function mergeMeanings(...sets){
    const seen=new Set();const out=[];
    for(const g of sets.flat()){
      const terms=g.terms.filter(t=>{const key=g.pos+"\0"+t;if(seen.has(key))return false;seen.add(key);return true;});
      if(terms.length)out.push({...g,terms});
    }return out;
  }
  function senseCandidates(entry){
    const seen=new Set();const out=[];
    for(const e of entry.entries || [])for(const p of e.partsOfSpeech || [])for(const sense of p.senses || []){
      const definition=clean(sense.definition);const pos=clean(p.partOfSpeech)||"unknown";
      if(!definition || rareLabel.test((sense.tags||[]).join(" ")) || new TextEncoder().encode(definition).length>450)continue;
      const key=pos+"\0"+definition.toLowerCase();if(seen.has(key))continue;seen.add(key);
      out.push({pos,definition});
    }
    // Keep multiple senses, even if a headword translation already exists. Round-robin by POS.
    const byPos=new Map();for(const r of out){if(!byPos.has(r.pos))byPos.set(r.pos,[]);byPos.get(r.pos).push(r);}
    const ordered=[];while([...byPos.values()].some(a=>a.length)){for(const a of byPos.values())if(a.length)ordered.push(a.shift());}
    return ordered;
  }
  async function contextualMeanings(entry,onBatch,isCurrent){
    const candidates=senseCandidates(entry);let done=0;
    for(let i=0;i<Math.min(candidates.length,24);i+=3){
      if(!isCurrent())return;
      const batch=candidates.slice(i,Math.min(i+3,24));
      const rows=await Promise.all(batch.map(async r=>{const zh=await translate(r.definition);return {...r,zh};}));
      if(!isCurrent())return;done+=batch.length;onBatch(rows,done,candidates.length);
    }
  }
  function contextMarkup(rows,done,total){
    const valid=rows.filter(r=>r.zh);
    const groups=new Map();for(const r of valid){if(!groups.has(r.pos))groups.set(r.pos,[]);groups.get(r.pos).push(r);}
    return `<div class="context-heading"><strong>各義項中文解釋</strong><span class="hint">依英文原義逐項翻譯</span></div>`+
      [...groups].map(([pos,rs])=>`<div class="meaning-group"><h4>${esc(posLabel(pos))}</h4><ol class="meaning-list">${rs.map(r=>`<li>${esc(r.zh)}<small lang="en">${esc(r.definition)}</small></li>`).join("")}</ol></div>`).join("")+
      (done<Math.min(total,24)?'<p class="hint">正在補查其他義項…</p>':!valid.length?'<p class="hint">暫無可用的義項翻譯。</p>':"")+
      (done>=Math.min(total,24)&&total>24?'<p class="hint">為控制免費翻譯用量，先顯示最多 24 個義項；其餘請參考英文釋義。</p>':"")+
      (done>=Math.min(total,24)&&rows.some(r=>!r.zh)?'<p class="hint">部分義項未能取得翻譯，請參考英文釋義。</p>':"");
  }
  function meaningMarkup(groups) {
    const manual=state.currentItem?.manualMeanings;
    if(Array.isArray(manual)&&manual.length)return `<ol class="meaning-list">${manual.map(t=>`<li>${esc(t)}</li>`).join("")}</ol>`;
    if(!groups.length)return '<p class="hint">目前沒有取得符合篩選條件的中文詞義，可參考下方英文釋義或自行補充。</p>';
    const buckets=new Map();for(const g of groups){if(!buckets.has(g.pos))buckets.set(g.pos,[]);buckets.get(g.pos).push(g);}
    return [...buckets].map(([pos,rows])=>`<div class="meaning-group"><h4>${esc(posLabel(pos))}</h4><ol class="meaning-list">${rows.map(g=>`<li><span>${g.terms.map(esc).join("、")}</span>${g.sense?`<small lang="en">${esc(g.sense)}</small>`:""}${g.source==="machine"?'<small>自動翻譯參考</small>':g.source==="zhwiki"?'<small>中文維基詞典</small>':""}</li>`).join("")}</ol></div>`).join("");
  }
  function renderResult(entry, translations, query) {
    const entries = entry.entries || [];
    const senses = entries.flatMap(e => (e.partsOfSpeech || []).map(p => ({ pos:p.partOfSpeech, senses:p.senses || [], relations:p.relations || {} })));
    state.currentMeanings=translations;
    let html = `<div class="result-head"><div><h2 class="word-title">${esc(query)}</h2><div class="result-meta">詞典查詢結果 · ${entries.length} 個詞條</div></div><span class="tag">已自動儲存</span></div>
      <div class="pron-grid">
        ${pronunciationCard(entry,"UK")}${pronunciationCard(entry,"US")}
      </div>
      <div class="translation"><div class="section-heading meaning-heading"><strong>中文意思</strong>${state.currentItem?'<button id="editMeanings" class="small-btn" type="button">編輯</button>':""}</div><div id="meaningContent">${meaningMarkup(translations)}</div><div id="contextMeanings"></div></div>`;
    if (!senses.length) html += '<p class="hint">沒有找到可顯示的詞性與釋義。</p>';
    senses.forEach(group => {
      html += `<div class="meaning"><h4>${esc(group.pos || "詞性未標示")}</h4>`;
      group.senses.slice(0, 8).forEach(s => {
        html += `<p>${esc(s.definition || "（無釋義）")}</p>`;
        (s.tags || []).slice(0,4).forEach(t => html += `<span class="tag">${esc(t)}</span>`);
        (s.examples || []).slice(0,3).forEach(ex => {
          const text = typeof ex === "string" ? ex : ex.text;
          if (text) html += `<div class="example">${esc(text)}${ex.translation && /\p{Script=Han}/u.test(ex.translation) && !/[\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(ex.translation) ? `<small>${esc(han(ex.translation))}</small>` : ""}</div>`;
        });
      });
      const synonyms = (group.relations.synonyms || []).slice(0,8).map(x => typeof x === "string" ? x : x.word).filter(Boolean);
      if (synonyms.length) html += `<p><strong>相關／同義詞：</strong>${synonyms.map(esc).join("、")}</p>`;
      const antonyms = (group.relations.antonyms || []).slice(0,8).map(x => typeof x === "string" ? x : x.word).filter(Boolean);
      if (antonyms.length) html += `<p><strong>反義詞：</strong>${antonyms.map(esc).join("、")}</p>`;
      html += "</div>";
    });
    html += `<section id="collocations"></section>`;
    html += `<p class="source-note">詞典資料來源：Wiktionary（CC BY-SA 4.0，含中英文版本）。自訂搭配例句可能取自 Tatoeba、詞典或 句型練習。部分詞條可能缺少音標、音檔、中文翻譯或例句。<br><a href="https://en.wiktionary.org/wiki/${encodeURIComponent(query.replaceAll(" ","_"))}" target="_blank" rel="noopener noreferrer">查看英文原始詞條</a> · <a href="https://zh.wiktionary.org/wiki/${encodeURIComponent(query.replaceAll(" ","_"))}" target="_blank" rel="noopener noreferrer">中文維基詞典</a></p>`;
    $("result").innerHTML = html;
    $("result").classList.remove("hidden");
    renderCollocations();
    if($("editMeanings"))$("editMeanings").onclick=()=>openMeaningsEditor();
    $("result").querySelectorAll(".play-btn,.speech-btn").forEach(btn => btn.addEventListener("click", () => {
      playPronunciation(entry,query,btn.dataset.accent,$("audio-"+btn.dataset.accent),btn.classList.contains("speech-btn"));
    }));
  }

  const normalize = x => clean(x).replace(/\s+/g," ").toLowerCase();
  function includesPhrase(sentence, phrase) {
    const escaped = normalize(phrase).replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
    return !!escaped && new RegExp("(^|[^a-z0-9])" + escaped + "($|[^a-z0-9])","i").test(normalize(sentence));
  }
  async function json(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const r = await fetch(url,{headers:{Accept:"application/json"},signal:controller.signal,referrerPolicy:"no-referrer"});
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } finally { clearTimeout(timer); }
  }
  async function wikiDocument(lang, query) {
    const params=new URLSearchParams({action:"parse",page:query,prop:"text",format:"json",formatversion:"2",redirects:"1",origin:"*"});
    if(lang==="zh")params.set("variant","zh-hant");
    const data=await json(`https://${lang}.wiktionary.org/w/api.php?${params}`);
    if(typeof data.parse?.text!=="string")return null;
    return new DOMParser().parseFromString(data.parse.text,"text/html");
  }
  function wikiEnglishBlocks(doc,lang) {
    if(!doc)return [];
    const root=doc.querySelector(".mw-parser-output") || doc.body;
    let english=false,heading="";const blocks=[];
    for(const node of root.children){
      const h=node.matches("h2,h3,h4,h5,h6")?node:node.querySelector(":scope > h2,:scope > h3,:scope > h4,:scope > h5,:scope > h6");
      if(h){const title=clean((h.querySelector(".mw-headline") || h).textContent).replace(/\[.*?\]/g,"").trim();
        if(h.tagName==="H2"){english=lang==="en"?title==="English":/^(英語|英语|英文)$/.test(title);heading="";}
        else heading=title;
      }else if(english)blocks.push({node,heading});
    }
    return blocks;
  }
  function wikiPronunciations(doc){
    const out=[];
    for(const {node,heading} of wikiEnglishBlocks(doc,"en")){
      if(!/^Pronunciation(?: \d+)?$/i.test(heading))continue;
      for(const ipa of node.querySelectorAll(".IPA")){
        const li=ipa.closest("li") || ipa.parentElement;
        // Read only the label before the phonetic string, never an unrelated accent below it.
        const prefix=li.textContent.split(ipa.textContent)[0];
        const accents=[...prefix.matchAll(/\(([^()]+)\)/g)].flatMap(m=>m[1].split(/[,;]/).map(clean));
        if(accents.length && normalizeIPA(ipa.textContent))out.push({ipa:ipa.textContent,accents});
      }
    }return out;
  }
  function wikiChineseMeanings(doc,query){
    const out=[];const posNames={"動詞":"verb","动词":"verb","名詞":"noun","名词":"noun","形容詞":"adjective","形容词":"adjective","副詞":"adverb","副词":"adverb","介詞":"preposition","介词":"preposition","代詞":"pronoun","代词":"pronoun","連詞":"conjunction","连词":"conjunction","片語":"phrase","短語":"phrase"};
    for(const {node,heading} of wikiEnglishBlocks(doc,"zh")){
      const pos=posNames[heading.replace(/\s+\d+$/,"" )];
      const previous=node.previousElementSibling;
      const afterHeadword=previous?.matches("p") && [...previous.querySelectorAll("b,strong")].some(b=>normalize(b.textContent)===normalize(query));
      if(!pos && heading && !/^(釋義|释义|解釋|解释|詞義|词义)$/.test(heading) && !afterHeadword)continue;
      if(!node.matches("ol"))continue;
      for(const li of node.children){if(li.tagName!=="LI")continue;const copy=li.cloneNode(true);copy.querySelectorAll("ul,ol,dl,table,sup,.reference,.quotation,.example").forEach(x=>x.remove());
        const terms=conciseTerms(copy.textContent);if(terms.length)out.push({pos:pos||"unknown",sense:"",terms,source:"zhwiki"});}
    }return out;
  }
  const translationCache = new Map();
  async function translate(text) {
    text = clean(text);
    if (!text || new TextEncoder().encode(text).length > 500) return "";
    if (translationCache.has(text)) return translationCache.get(text);
    try {
      const data = await json(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en%7Czh-TW`);
      const result = han(data.responseData?.translatedText);
      if (Number(data.responseStatus) !== 200 || !/\p{Script=Han}/u.test(result) || /MYMEMORY WARNING|QUERY LENGTH LIMIT|INVALID LANGUAGE/i.test(result) || /[\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(result)) return "";
      translationCache.set(text,result); return result;
    } catch { return ""; }
  }
  function dictionaryExamples(entry) {
    return (entry?.entries || []).flatMap(e=>(e.partsOfSpeech || []).flatMap(p=>(p.senses || []).flatMap(s=>s.examples || []))).map(e=>({en:typeof e === "string" ? e : clean(e.text),zh:typeof e === "object" && /[\u3400-\u9fff]/.test(e.translation || "") ? han(e.translation) : "",type:e.type,source:"Wiktionary"})).filter(e=>e.en);
  }
  async function exampleFor(phrase, previous=[]) {
    const candidates = dictionaryExamples(state.currentEntry).filter(e=>includesPhrase(e.en,phrase) && !previous.some(x=>normalize(x.en)===normalize(e.en)) && e.type !== "collocation");
    let ex = candidates[0];
    if (!ex) {
      try {
        const params = new URLSearchParams({lang:"eng",q:'"'+phrase.replace(/"/g, "")+'"',sort:"relevance",limit:"20",showtrans:"none"});
        const data = await json("https://api.tatoeba.org/v1/sentences?"+params);
        const row = (data.data || []).find(x=>includesPhrase(x.text,phrase) && !previous.some(y=>normalize(y.en)===normalize(x.text)));
        if (row) ex = {en:row.text,zh:"",source:`Tatoeba · ${row.owner || "作者未標示"} · ${row.license || "授權見原文"}`,sourceId:row.id};
      } catch { /* user can supply a sentence */ }
    }
    if (!ex && !previous.length && /^[a-z]+(?:[ '-][a-z]+)*$/i.test(phrase) && normalize(phrase).startsWith(normalize(state.currentQuery)+" ") && (state.currentEntry?.entries || []).some(e=>(e.partsOfSpeech || []).some(p=>p.partOfSpeech === "verb"))) {
      ex={en:`We need to ${phrase}.`,zh:"",source:"句型練習（請確認搭配語境）"};
    }
    if (!ex) return null;
    return {...ex,zh:ex.zh || await translate(ex.en)};
  }
  function defaultRows(entry,query) {
    const rows=[];
    // 只擷取詞典明確標記的搭配，不把任意相鄰字冒充常見搭配。
    for (const e of dictionaryExamples(entry).filter(x=>x.type === "collocation" && includesPhrase(x.en,query))) {
      if (rows.length >= 4) break;
      if (!rows.some(r=>normalize(r.phrase)===normalize(e.en))) rows.push({id:uid(),phrase:e.en,zh:e.zh,examples:[]});
    }
    return rows;
  }
  async function lookup(raw, autoSave = true) {
    const query = clean(raw).replace(/\s+/g, " ");
    if (!query || query.length > 100 || !activeList()) return;
    stopPlayback();
    const lookupId = ++state.lookupId;
    const list=activeList();
    let item=list.items.find(x=>normalize(x.word)===normalize(query));
    if (!item && autoSave) { item={id:uid(),word:query,addedAt:Date.now()}; list.items.push(item); }
    state.currentItem=item; state.currentEntry=null; state.currentQuery=query;
    $("query").value=query; $("searchButton").disabled=true; $("searchButton").textContent="查詢中…";
    $("result").classList.remove("hidden"); $("result").innerHTML='<p class="hint">正在查詢詞典資料……</p>';
    try {
      if (autoSave) { await saveData(); renderLists(); }
      const path=encodeURIComponent(query.replaceAll("’","'"));
      const [wordData,transData,secondary,enWiki,zhWiki]=await Promise.all([
        json(`${API}/entries/en/${path}`).catch(()=>null),json(`${API}/translations/en/${path}`).catch(()=>null),
        json(`https://api.dictionaryapi.dev/api/v2/entries/en/${path}`).catch(()=>null),
        wikiDocument("en",query).catch(()=>null),wikiDocument("zh",query).catch(()=>null)]);
      if (lookupId!==state.lookupId) return;
      state.currentEntry=wordData || {entries:[]};
      // If primary dictionary is unavailable, use the secondary definitions as well as its audio.
      if(!state.currentEntry.entries?.length && Array.isArray(secondary))state.currentEntry.entries=secondary.map(e=>({partsOfSpeech:(e.meanings||[]).map(m=>({partOfSpeech:m.partOfSpeech,senses:(m.definitions||[]).map(d=>({definition:d.definition,examples:d.example?[d.example]:[]})),relations:{synonyms:m.synonyms||[],antonyms:m.antonyms||[]}}))}));
      state.currentEntry.audioFallback=Array.isArray(secondary)?secondary.flatMap(e=>e.phonetics || []):[];
      try{state.currentEntry.wikiIPA=wikiPronunciations(enWiki);}catch{state.currentEntry.wikiIPA=[];}
      let zhMeanings=[];try{zhMeanings=wikiChineseMeanings(zhWiki,query);}catch{}
      let meanings=mergeMeanings(translationFor(transData),zhMeanings);
      if(!meanings.length) {
        const terms=conciseTerms(await translate(query));
        if(terms.length)meanings=[{pos:"unknown",sense:"",terms,source:"machine"}];
      }
      if (lookupId!==state.lookupId) return;
      const entry=state.currentEntry;
      const newRows=item && !Array.isArray(item.collocations);
      if(newRows)item.collocations=defaultRows(entry,query);
      renderResult(entry,meanings,query);
      const candidates=senseCandidates(entry),contextRows=[];
      if(candidates.length){
        $("contextMeanings").innerHTML=contextMarkup([],0,candidates.length);
        // Context translations run separately from the initial result and never overwrite manual edits.
        contextualMeanings(entry,(rows,done,total)=>{contextRows.push(...rows);const host=$("contextMeanings");if(host)host.innerHTML=contextMarkup(contextRows,done,total);},()=>lookupId===state.lookupId).catch(()=>{});
      }
      if (newRows) {
        for (const row of item.collocations) {
          if (!row.examples.length) { const ex=await exampleFor(row.phrase); if (ex && item.collocations.includes(row) && !row.examples.length) row.examples.push(ex); }
          if (!row.zh) {const zh=await translate(row.phrase); if(item.collocations.includes(row)&&!row.zh)row.zh=zh;}
          if (lookupId!==state.lookupId) return;
        }
        await saveData();
      }
      if (lookupId!==state.lookupId) return;
      renderCollocations();
      if (!wordData && !state.currentEntry.entries.length) $("result").insertAdjacentHTML("afterbegin",'<p class="hint">目前無法取得詞典詞條，仍可查看與編輯自訂搭配詞。</p>');
    } catch(err) {
      if (lookupId===state.lookupId) { showError("查詢或儲存失敗，請重試。"); $("result").insertAdjacentHTML("beforeend",'<section id="collocations"></section>'); renderCollocations(); }
    } finally {
      if (lookupId===state.lookupId) { $("searchButton").disabled=false; $("searchButton").textContent="查詢"; }
    }
  }
  function renderCollocations() {
    const host=$("collocations"),item=state.currentItem;
    if (!host || !item) return;
    const rows=item.collocations || [];
    host.innerHTML=`<div class="section-heading"><h3>常見／自訂搭配詞與例句</h3><button class="secondary-btn" id="addCollocation" type="button">＋ 新增</button></div>` + (rows.length?rows.map(r=>`<article class="collocation"><div class="collocation-head"><div><strong lang="en">${esc(r.phrase)}</strong><div>${esc(r.zh || "中文意思待補")}</div></div><button class="small-btn edit-collocation" data-id="${esc(r.id)}">編輯</button><button class="small-btn danger delete-collocation" data-id="${esc(r.id)}">刪除</button></div>${r.examples.length?r.examples.map(e=>`<div class="example"><span lang="en">${esc(e.en)}</span><small>${esc(e.zh || "中文翻譯待補")}</small>${e.source?`<small>${esc(e.source)}${Number.isSafeInteger(e.sourceId)?` · <a target="_blank" rel="noopener noreferrer" href="https://tatoeba.org/en/sentences/show/${e.sourceId}">原文</a>`:""}</small>`:""}</div>`).join(""):'<p class="hint">例句待補，點選編輯可重試或自行新增。</p>'}</article>`).join(""):'<p class="hint">暫無詞典搭配資料，可自行新增搭配詞。</p>');
    $("addCollocation").onclick=()=>openEditor(item,null);
    host.querySelectorAll(".edit-collocation").forEach(b=>b.onclick=()=>openEditor(item,rows.find(r=>r.id===b.dataset.id)));
    host.querySelectorAll(".delete-collocation").forEach(b=>b.onclick=async()=>{if (!confirm("刪除這個搭配詞及其例句？")) return; item.collocations=rows.filter(r=>r.id!==b.dataset.id); try {await saveData();renderCollocations();}catch{item.collocations=rows;alert("儲存失敗，請重試。");}});
  }
  function openEditor(item,row) {
    state.editor={item,id:row?.id || uid(),original:row,examples:(row?.examples || []).map(e=>({...e}))};
    $("collocationTitle").textContent=row?"編輯搭配詞":"新增搭配詞";
    $("phraseInput").value=row?.phrase || ""; $("phraseZh").value=row?.zh || ""; $("editorStatus").textContent="";
    renderEditorExamples(); $("collocationDialog").showModal(); $("phraseInput").focus();
  }
  function renderEditorExamples() {
    $("editorExamples").innerHTML=state.editor.examples.map((e,i)=>`<div class="editor-example"><label>英文例句 ${i+1}<textarea maxlength="500" rows="2" data-index="${i}" data-field="en">${esc(e.en)}</textarea></label><label>繁體中文<textarea maxlength="500" rows="2" data-index="${i}" data-field="zh">${esc(e.zh)}</textarea></label><button type="button" class="small-btn danger remove-example" data-index="${i}">移除例句</button></div>`).join("");
    $("editorExamples").querySelectorAll("textarea").forEach(t=>t.oninput=()=>{const e=state.editor.examples[Number(t.dataset.index)]; if(t.dataset.field==="en" && t.value!==e.en){delete e.source;delete e.sourceId;} e[t.dataset.field]=t.value;});
    $("editorExamples").querySelectorAll(".remove-example").forEach(b=>b.onclick=()=>{state.editor.examples.splice(Number(b.dataset.index),1);renderEditorExamples();});
  }
  $("manualExample").onclick=()=>{state.editor.examples.push({en:"",zh:""});renderEditorExamples();};
  let editorBusy=false;
  async function fetchEditorExample() {
    const phrase=clean($("phraseInput").value); if (!phrase || editorBusy) return;
    const editor=state.editor; editorBusy=true;
    $("autoExample").disabled=true; $("saveCollocation").disabled=true; $("phraseInput").disabled=true; $("editorStatus").textContent="正在尋找對應例句與中文翻譯…";
    try {
      const [ex,zh]=await Promise.all([exampleFor(phrase,editor.examples),$("phraseZh").value.trim()?Promise.resolve(""):translate(phrase)]);
      if (state.editor!==editor || !$("collocationDialog").open) return;
      if (zh && !$("phraseZh").value.trim()) $("phraseZh").value=zh;
      if (ex) {editor.examples.push(ex);renderEditorExamples();$("editorStatus").textContent=ex.zh?"已取得例句。":"已取得英文例句，中文翻譯待補。";}
      else $("editorStatus").textContent="找不到新的對應例句。可自行新增，或稍後再試。";
    } finally {editorBusy=false;$("autoExample").disabled=false;$("saveCollocation").disabled=false;$("phraseInput").disabled=false;}
  }
  $("autoExample").onclick=fetchEditorExample;
  $("cancelCollocation").onclick=()=>{if(!editorBusy) $("collocationDialog").close();};
  $("collocationDialog").addEventListener("cancel",e=>{if(editorBusy)e.preventDefault();});
  $("collocationForm").addEventListener("submit",async e=>{
    e.preventDefault(); if(editorBusy)return;
    const editor=state.editor,phrase=clean($("phraseInput").value); if(!phrase)return;
    const rows=editor.item.collocations || [];
    if(rows.some(r=>r.id!==editor.id&&normalize(r.phrase)===normalize(phrase))){$("editorStatus").textContent="已有相同搭配詞，請編輯原項目。";return;}
    if(!editor.examples.some(x=>clean(x.en)))await fetchEditorExample();
    const examples=editor.examples.filter(x=>clean(x.en)).map(x=>({...x,en:clean(x.en),zh:clean(x.zh)}));
    if(!examples.length){$("editorStatus").textContent="目前未取得英文例句，請自行新增一句包含搭配詞的例句後再儲存。";return;}
    if(examples.some(x=>!includesPhrase(x.en,phrase))){$("editorStatus").textContent="請確認每句英文例句皆含完整搭配詞，或移除不相符的例句。";return;}
    if(examples.some(x=>!x.zh)){$("editorStatus").textContent="請補上每句例句的繁體中文翻譯後再儲存。";return;}
    const row={id:editor.id,phrase,zh:clean($("phraseZh").value),examples};
    editor.item.collocations=rows.some(r=>r.id===row.id)?rows.map(r=>r.id===row.id?row:r):[...rows,row];
    try{await saveData();$("collocationDialog").close();renderCollocations();}catch{editor.item.collocations=rows;$("editorStatus").textContent="儲存失敗，請重試。";}
  });

  let meaningEditorItem=null;
  function openMeaningsEditor(){
    meaningEditorItem=state.currentItem;if(!meaningEditorItem)return;
    $("meaningInput").value=(meaningEditorItem.manualMeanings?.length?meaningEditorItem.manualMeanings:(state.currentMeanings || []).map(g=>`${posLabel(g.pos)}：${g.terms.join("、")}`)).join("\n");
    $("meaningEditorStatus").textContent="";$("meaningDialog").showModal();$("meaningInput").focus();
  }
  async function saveMeanings(reset=false){
    const item=meaningEditorItem;if(!item)return;
    const previous=item.manualMeanings;
    const lines=[...new Set($("meaningInput").value.split(/\r?\n/).map(clean).filter(Boolean))];
    if(!reset && !lines.length){$("meaningEditorStatus").textContent="請輸入詞義，或選擇恢復詞典資料。";return;}
    if(reset)delete item.manualMeanings;else item.manualMeanings=lines;
    try{await saveData();$("meaningDialog").close();if(state.currentItem===item&&$("meaningContent"))$("meaningContent").innerHTML=meaningMarkup(state.currentMeanings || []);}
    catch{if(previous===undefined)delete item.manualMeanings;else item.manualMeanings=previous;$("meaningEditorStatus").textContent="儲存失敗，請重試。";}
  }
  $("meaningForm").addEventListener("submit",e=>{e.preventDefault();saveMeanings();});
  $("cancelMeanings").onclick=()=>$("meaningDialog").close();
  $("resetMeanings").onclick=()=>saveMeanings(true);

  function openListDialog(mode) {
    state.dialogMode = mode;
    const list = activeList();
    $("dialogTitle").textContent = mode === "new" ? "新建清單" : "重新命名清單";
    $("listNameInput").value = mode === "rename" && list ? list.name : "";
    $("listDialog").showModal();
    $("listNameInput").focus();
  }

  $("searchForm").addEventListener("submit", e => { e.preventDefault(); lookup($("query").value, true); });
  $("listSelect").addEventListener("change", async e => { state.activeListId = e.target.value; await saveData(); renderItems(); });
  $("newListButton").addEventListener("click", () => openListDialog("new"));
  $("renameListButton").addEventListener("click", () => openListDialog("rename"));
  $("deleteListButton").addEventListener("click", async () => {
    if (state.lists.length <= 1) { alert("至少保留一個清單。"); return; }
    const list = activeList();
    if (!confirm(`確定刪除「${list.name}」及其中 ${list.items.length} 個項目嗎？此操作無法復原。`)) return;
    state.lists = state.lists.filter(x => x.id !== list.id);
    state.activeListId = state.lists[0].id;
    await saveData(); renderLists();
  });
  $("listDialogForm").addEventListener("submit", async e => {
    if (e.submitter && e.submitter.value === "cancel") return;
    e.preventDefault();
    const name = clean($("listNameInput").value);
    if (!name) return;
    if (state.dialogMode === "new") {
      const list = { id:uid(), name, items:[] };
      state.lists.push(list); state.activeListId = list.id;
    } else {
      activeList().name = name;
    }
    await saveData(); renderLists(); $("listDialog").close();
  });
  $("installHint").addEventListener("click", () => $("helpDialog").showModal());

  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
  }
  if (window.speechSynthesis) window.speechSynthesis.getVoices();
  init();
})();