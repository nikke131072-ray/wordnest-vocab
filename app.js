(() => {
  "use strict";
  const API = "https://api.opendictionary.dev/api/v3";
  const DB_NAME = "wordnest-local";
  const STORE = "app";
  const $ = (id) => document.getElementById(id);
  const state = { lists: [], activeListId: null, dialogMode: "new", currentQuery: "" };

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
        <div><div class="word">${esc(item.word)}</div><div class="date">${new Date(item.addedAt).toLocaleDateString("zh-TW")}</div></div>
        <div class="item-actions">
          <button class="small-btn open-item" data-word="${esc(item.word)}" type="button">查看</button>
          <button class="small-btn danger remove-item" data-id="${esc(item.id)}" type="button">移除</button>
        </div>
      </article>`).join("");
    host.querySelectorAll(".open-item").forEach(b => b.addEventListener("click", () => lookup(b.dataset.word, false)));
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
  function audioFor(entry, accent) {
    const all = (entry.entries || []).flatMap(e => e.audio || []);
    return all.find(a => (a.accents || []).some(x => x.toUpperCase().includes(accent)) && a.mp3Url)
      || all.find(a => (a.tags || []).some(x => x.toUpperCase().includes(accent)) && a.mp3Url)
      || null;
  }
  function ipaFor(entry, accent) {
    const all = (entry.entries || []).flatMap(e => e.pronunciations || []);
    const p = all.find(x => (x.accents || []).some(a => a.toUpperCase().includes(accent)) && x.ipa);
    return p ? p.ipa : "暫無該口音音標";
  }
  function translationFor(data) {
    const matches = (data.translations || []).filter(t =>
      ["zh", "zh-tw", "zh-hant"].includes(String(t.languageCode || "").toLowerCase())
      || String(t.language || "").toLowerCase().includes("chinese"));
    const unique = [...new Set(matches.map(x => x.translation).filter(Boolean))];
    return unique.slice(0, 8);
  }
  function renderResult(entry, translations, query, translationNote = "") {
    const entries = entry.entries || [];
    const senses = entries.flatMap(e => (e.partsOfSpeech || []).map(p => ({ pos:p.partOfSpeech, senses:p.senses || [], relations:p.relations || {} })));
    const uk = audioFor(entry, "UK"), us = audioFor(entry, "US");
    const trans = translations.length
      ? `${translations.map(esc).join("、")}${translationNote ? `<br><small>${esc(translationNote)}</small>` : ""}`
      : "目前無法取得中文翻譯；以下提供英文釋義與例句。";
    let html = `<div class="result-head"><div><h2 class="word-title">${esc(query)}</h2><div class="result-meta">詞典查詢結果 · ${entries.length} 個詞條</div></div><span class="tag">已自動儲存</span></div>
      <div class="pron-grid">
        <div class="pron-card"><strong>🇬🇧 英式發音</strong><div class="ipa">${esc(ipaFor(entry,"UK"))}</div>${uk ? `<button class="play-btn" data-audio="${esc(uk.mp3Url)}" type="button">▶ 播放英式</button>` : '<span class="result-meta">目前沒有英式音檔</span>'}</div>
        <div class="pron-card"><strong>🇺🇸 美式發音</strong><div class="ipa">${esc(ipaFor(entry,"US"))}</div>${us ? `<button class="play-btn" data-audio="${esc(us.mp3Url)}" type="button">▶ 播放美式</button>` : '<span class="result-meta">目前沒有美式音檔</span>'}</div>
      </div>
      <div class="translation"><strong>中文意思／翻譯</strong><br>${trans}</div>`;
    if (!senses.length) html += '<p class="hint">沒有找到可顯示的詞性與釋義。</p>';
    senses.forEach(group => {
      html += `<div class="meaning"><h4>${esc(group.pos || "詞性未標示")}</h4>`;
      group.senses.slice(0, 8).forEach(s => {
        html += `<p>${esc(s.definition || "（無釋義）")}</p>`;
        (s.tags || []).slice(0,4).forEach(t => html += `<span class="tag">${esc(t)}</span>`);
        (s.examples || []).slice(0,3).forEach(ex => {
          const text = typeof ex === "string" ? ex : ex.text;
          if (text) html += `<div class="example">${esc(text)}${ex.translation ? `<small>${esc(ex.translation)}</small>` : ""}</div>`;
        });
      });
      const synonyms = (group.relations.synonyms || []).slice(0,8).map(x => typeof x === "string" ? x : x.word).filter(Boolean);
      if (synonyms.length) html += `<p><strong>相關／同義詞：</strong>${synonyms.map(esc).join("、")}</p>`;
      html += "</div>";
    });
    html += `<p class="source-note">資料來源：Wiktionary。詞典內容採 CC BY-SA 4.0 授權。部分詞條可能缺少音標、音檔、中文翻譯或例句。<br><a href="https://en.wiktionary.org/wiki/${encodeURIComponent(query.replaceAll(" ","_"))}" target="_blank" rel="noopener noreferrer">查看原始詞條</a></p>`;
    $("result").innerHTML = html;
    $("result").classList.remove("hidden");
    $("result").querySelectorAll(".play-btn").forEach(btn => btn.addEventListener("click", () => {
      const audio = new Audio(btn.dataset.audio);
      audio.play().catch(() => showError("音檔目前無法播放，請稍後再試。"));
    }));
  }

  async function lookup(raw, autoSave = true) {
    const query = clean(raw).replace(/\s+/g, " ");
    if (!query || query.length > 100) return;
    state.currentQuery = query;
    $("query").value = query;
    $("searchButton").disabled = true; $("searchButton").textContent = "查詢中…";
    $("result").classList.remove("hidden");
    $("result").innerHTML = '<p class="hint">正在查詢詞典資料……</p>';
    try {
      if (autoSave) {
        const list = activeList();
        if (!list.items.some(x => x.word.toLowerCase() === query.toLowerCase())) {
          list.items.push({ id:uid(), word:query, addedAt:Date.now() });
          await saveData(); renderLists();
        }
      }
      const path = encodeURIComponent(query);
      const [wordRes, transRes] = await Promise.all([
        fetch(`${API}/entries/en/${path}`, { method:"GET", headers:{ "Accept":"application/json" }, cache:"default" }),
        fetch(`${API}/translations/en/${path}`, { method:"GET", headers:{ "Accept":"application/json" }, cache:"default" }).catch(() => null)
      ]);
      if (wordRes.status === 404) throw new Error("找不到這個詞條。可以試試確認拼字，或改用較短的片語查詢。");
      if (!wordRes.ok) throw new Error(`詞典服務暫時無法使用（HTTP ${wordRes.status}）。`);
      const wordData = await wordRes.json();
      let translations = [];
      let translationNote = "";
      if (transRes && transRes.ok) {
        const tData = await transRes.json();
        translations = translationFor(tData);
      }

      // 若 Wiktionary 沒有繁體中文翻譯，改用 MyMemory 作為備援。
      // 這只傳送目前查詢的字詞，不會傳送使用者的清單或收藏資料。
      if (!translations.length) {
        try {
          const fallbackUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(query)}&langpair=en%7Czh-TW`;
          const fallbackRes = await fetch(fallbackUrl, {
            method: "GET",
            headers: { "Accept": "application/json" },
            cache: "no-store"
          });
          if (fallbackRes.ok) {
            const fallbackData = await fallbackRes.json();
            const fallbackText = clean(fallbackData?.responseData?.translatedText);
            if (Number(fallbackData?.responseStatus) === 200 && fallbackText) {
              translations = [fallbackText];
              translationNote = "自動翻譯備援（MyMemory），建議搭配英文釋義確認語境。";
            }
          }
        } catch {
          // 備援翻譯失敗時，仍正常顯示詞典的英文內容。
        }
      }
      renderResult(wordData, translations, query, translationNote);
    } catch (err) {
      showError(err.message || "查詢失敗，請確認網路連線後重試。");
    } finally {
      $("searchButton").disabled = false; $("searchButton").textContent = "查詢";
    }
  }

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
  init();
})();