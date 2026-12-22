// 🧊 凍結道路（?mode=ice・12-22 夜に「凍結・雪」から改名）の層と、閲覧者が凍結・積雪の地点を登録する画面（2026-12-22 雪の日・事業主決定A「凍結専用の地点登録」）。
// あとで凍結の機能だけを別の画面に切り分けられるよう、このファイルにまとめてある。app.js とのつながりは3か所だけ：
//   1. VIEWS.ice（用途の定義）  2. toggleOverlay の "iceReports"（window.CbiIce.setLayer を呼ぶ）  3. 読み込み順（app.js の後）
// 出すもの：閲覧者の登録（CiDAO /api/disaster/ice-reports）＋SNS・LINEオープンチャット・運営が貼ったネットの情報の凍結の書き込み（sns-road-reports?cause=ice）
// いまの凍結は、見た時刻（無ければ投稿時刻）の後の15時まで（夕方以降に見たものは翌日の15時まで。最長24時間）。
// 印には「○時間前」を出し、古いほど薄くする。15時を過ぎたものは「前に凍った場所」（点線・過去1年・同じ場所は回数でまとめる）に移す
// （2026-12-22 事業主決定A「凍結道路は時間が経てば溶ける」。日陰の道は昼でも凍るので、昼12時で消さず15時にした）。
// 「💧 溶けていた」の登録（kind=melted・2026-12-22 事業主「『溶けていた』と登録できるボタンも足して」）があると、
// それより前に見た約100m以内の凍結は、15時を待たずに「前に凍った場所」へ移す。溶けていた印も見た後の15時まで出す。
// SNS の「凍結なし」（✅・kind=passed）の書き込みも同じ扱いにする（2026-12-22 事業主「SNSの『凍結なし』でも凍結を外して」）。
// 地点だけでなく、道をなぞった線でも登録できる（path・2026-12-22 事業主「冠水マップと同様、線でも表記できるように。積雪はありうる」）。
// 線は冠水の記録と同じく、送る前に app.js の snapPathToRoads で道なりに直す（直せなければなぞったまま）。
// 溶けていた・凍結なしとの照合は、線の上の点（約25mごと）のどれかが約100m以内かで見る。
// 登録は匿名で、端末ごとの番号だけを送る。
(function () {
  "use strict";
  // config.js の APP_CONFIG は const なので window には載らない（window.APP_CONFIG では読めない）
  const CFG = typeof APP_CONFIG !== "undefined" ? APP_CONFIG : {};
  const ICE_ENDPOINT = String(CFG.iceReportsEndpoint || "https://cidao.vercel.app/api/disaster/ice-reports");
  const SNS_ENDPOINT = String(CFG.snsRoadReportsEndpoint || "").trim();
  const DEVICE_KEY = "inzai-ice-device-v1";
  const MINE_KEY = "inzai-ice-mine-v1";      // 自分が送った記録（取り消しボタン用）：[{id, at}]
  const UNDO_MS = 10 * 60 * 1000;
  const SHOW_MS = 24 * 3600 * 1000;
  const MELT_HOUR_JST = 15;                  // この時刻を過ぎたら「いまの凍結」から外す
  const HISTORY_MS = 366 * 24 * 3600 * 1000; // 「前に凍った場所」に出す期間
  const HISTORY_KEY = "inzai-ice-history-v1"; // 「前に凍った場所」を出すか（既定は出す）
  const layer = L.layerGroup();
  let citizen = [], citizenHistory = [], sns = [], loadedAt = 0, timer = null, picking = false;

  // 見た時刻の後の15時（日本時間）。15時以降に見たものは翌日の15時
  function meltAt(ms) {
    const j = new Date(ms + 9 * 3600 * 1000);
    let cut = Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate(), MELT_HOUR_JST - 9, 0, 0);
    if (cut <= ms) cut += 24 * 3600 * 1000;
    return Math.min(cut, ms + SHOW_MS);
  }
  const isCurrent = (ms, now) => Number.isFinite(ms) && ms <= now + 5 * 60 * 1000 && now < meltAt(ms);
  // 古いほど薄く：3時間まで濃く、6時間まで中くらい、それより前は薄く
  const ageClass = (ms, now) => (now - ms < 3 * 3600 * 1000 ? "is-fresh" : now - ms < 6 * 3600 * 1000 ? "is-mid" : "is-aged");
  function shortAgo(ms, now) {
    const m = Math.max(0, Math.round((now - ms) / 60000));
    return m < 60 ? `${m}分前` : `${Math.floor(m / 60)}時間前`;
  }
  function showHistory() { try { return localStorage.getItem(HISTORY_KEY) !== "0"; } catch { return true; } }
  const MELT_NEAR_M = 100;                   // 溶けていた登録が、この距離までの凍結を打ち消す
  function distM(aLat, aLng, bLat, bLng) {
    const dy = (aLat - bLat) * 110540, dx = (aLng - bLng) * 111320 * Math.cos(aLat * Math.PI / 180);
    return Math.hypot(dx, dy);
  }
  const hasPath = (r) => Array.isArray(r.path) && r.path.length > 1;
  // 照合に使う点の並び：線なら約25mごとに点を足した並び、地点ならその1点
  function pointsOf(r) {
    if (!hasPath(r)) return [[Number(r.lat), Number(r.lng)]];
    const out = [];
    r.path.forEach((p, i) => {
      const b = [Number(p[0]), Number(p[1])];
      if (i > 0) {
        const a = out[out.length - 1], steps = Math.min(200, Math.floor(distM(a[0], a[1], b[0], b[1]) / 25));
        for (let k = 1; k < steps; k++) out.push([a[0] + (b[0] - a[0]) * k / steps, a[1] + (b[1] - a[1]) * k / steps]);
      }
      out.push(b);
    });
    return out;
  }
  // 伏せていない「溶けていた」登録（いまの分と過去の分）と、SNS の「凍結なし」の書き込み
  function meltedReports() {
    const seen = new Set(), out = [];
    [...citizen, ...citizenHistory].forEach((r) => {
      if (r.kind !== "melted" || r.hidden || seen.has(r.id)) return;
      seen.add(r.id);
      out.push({ pts: pointsOf(r), ms: Date.parse(r.observedAt) });
    });
    sns.forEach((r) => {
      if (r.kind !== "passed" || r.unlocated) return;
      out.push({ pts: pointsOf(r), ms: Date.parse(r.observedAt || r.postedAt) });
    });
    return out.filter((m) => Number.isFinite(m.ms) && m.pts.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])));
  }
  // この凍結（地点または線）の後に、近くで「溶けていた」と登録されたか
  const meltedAfter = (melts, pts, ms) => melts.some((m) => m.ms > ms
    && m.pts.some((a) => pts.some((b) => distM(a[0], a[1], b[0], b[1]) <= MELT_NEAR_M)));
  // 線の記録なら線ごと「溶けていた」と登録する
  const meltButton = (r) => `<button type="button" class="ice-btn" data-ice-melt="${esc(JSON.stringify(hasPath(r) ? r.path : [[Number(r.lat), Number(r.lng)]]))}">💧 ここは溶けていた（登録する）</button>`;
  const LINE_COLOR = { ice: "#1f78c8", snow: "#7b5fc4", melted: "#14897a" };
  const lineOpacity = (cls) => (cls === "is-fresh" ? 0.85 : cls === "is-mid" ? 0.65 : 0.45);
  function fmtDay(ms) { const t = new Date(ms); return `${t.getFullYear()}/${t.getMonth() + 1}/${t.getDate()} ${t.getHours()}:${String(t.getMinutes()).padStart(2, "0")}`; }

  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function ago(iso) {
    const ms = Date.now() - Date.parse(iso);
    if (!Number.isFinite(ms)) return "";
    const m = Math.max(0, Math.round(ms / 60000));
    if (m < 60) return `${m}分前`;
    const t = new Date(iso);
    return `${Math.floor(m / 60)}時間前（${t.getMonth() + 1}/${t.getDate()} ${t.getHours()}:${String(t.getMinutes()).padStart(2, "0")}）`;
  }
  function deviceId() {
    try {
      let id = localStorage.getItem(DEVICE_KEY);
      if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
        id = "ice_" + Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
        localStorage.setItem(DEVICE_KEY, id);
      }
      return id;
    } catch { return ""; }
  }
  function mine() {
    try { return (JSON.parse(localStorage.getItem(MINE_KEY) || "[]") || []).filter((r) => Date.now() - r.at < UNDO_MS); } catch { return []; }
  }
  function saveMine(list) { try { localStorage.setItem(MINE_KEY, JSON.stringify(list)); } catch { /* 取り消しが出ないだけ */ } }
  function modKey() { try { return typeof moderationKey === "function" ? moderationKey() : ""; } catch { return ""; } }
  function status(text) { const el = document.getElementById("ice-status"); if (el) el.textContent = text; }

  function icon(glyph, cls, label) {
    return L.divIcon({ className: `ice-mark ${cls}`, html: `<span>${glyph}</span>${label ? `<em>${esc(label)}</em>` : ""}`, iconSize: [30, 30], iconAnchor: [15, 15], popupAnchor: [0, -14] });
  }

  // 「前に凍った場所」：15時を過ぎた凍結の記録を、約100m四方ごとに回数でまとめる（凍結なしの ✅ は入れない）
  function renderHistory(now, melts) {
    const groups = new Map();
    const lines = [];
    const add = (r, ms, name) => {
      const lat = Number(r.lat), lng = Number(r.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(ms)) return;
      if ((isCurrent(ms, now) && !meltedAfter(melts, pointsOf(r), ms)) || now - ms > HISTORY_MS) return;
      if (hasPath(r)) lines.push(r.path);
      const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
      const g = groups.get(key) || { lat, lng, times: [], names: new Set() };
      g.times.push(ms);
      if (name) g.names.add(name);
      groups.set(key, g);
    };
    const seen = new Set();
    [...citizen, ...citizenHistory].forEach((r) => {
      if (seen.has(r.id) || r.hidden || r.kind === "melted") return;
      seen.add(r.id);
      add(r, Date.parse(r.observedAt), "");
    });
    sns.forEach((r) => {
      if (r.unlocated || r.kind === "passed") return;
      add(r, Date.parse(r.observedAt || r.postedAt), r.locationName || r.sectionLabel || "");
    });
    if (!showHistory()) return groups.size;
    lines.forEach((path) => L.polyline(path, { color: "#5b8fbf", weight: 4, opacity: .5, dashArray: "2 7", interactive: false }).addTo(layer));
    groups.forEach((g) => {
      const times = g.times.sort((a, b) => b - a);
      const names = [...g.names].slice(0, 2).join("・");
      L.marker([g.lat, g.lng], { icon: icon("🧊", "is-history", times.length > 1 ? `${times.length}回` : ""), zIndexOffset: 100 })
        .bindPopup(`<div class="ice-pop"><strong>🧊 前に凍った場所</strong>${names ? `（${esc(names)}）` : ""}<br>`
          + `これまでに${times.length}回、凍結の情報がありました。<br>最後：${esc(fmtDay(times[0]))}<br>`
          + `<small>過去の記録です。いま凍っているかは分かりません。寒い朝は気をつけてください。</small></div>`)
        .addTo(layer);
    });
    return groups.size;
  }

  function render() {
    layer.clearLayers();
    const now = Date.now();
    const own = new Set(mine().map((r) => r.id));
    let n = 0, nCitizen = 0, nSns = 0, nMelted = 0;
    const melts = meltedReports();
    const places = renderHistory(now, melts);
    citizen.forEach((r) => {
      const ms = Date.parse(r.observedAt);
      if (!isCurrent(ms, now)) return;
      const undo = own.has(r.id) ? `<button type="button" class="ice-btn" data-ice-undo="${esc(r.id)}">送った記録を取り消す</button>` : "";
      const mod = modKey() ? `<button type="button" class="ice-btn" data-ice-hide="${esc(r.id)}" data-hidden="${r.hidden ? 1 : 0}">${r.hidden ? "運営：表示に戻す" : "運営：伏せる"}</button>` : "";
      const cls = ageClass(ms, now);
      const drawLine = (popupHtml) => {
        if (!hasPath(r)) return;
        L.polyline(r.path, { color: r.hidden ? "#888" : LINE_COLOR[r.kind] || LINE_COLOR.ice, weight: 7, opacity: lineOpacity(cls), lineCap: "round" })
          .bindPopup(popupHtml).addTo(layer);
      };
      if (r.kind === "melted") {
        nMelted++;
        const popup = `<div class="ice-pop"><strong>💧 溶けていた（凍っていなかった）</strong>${hasPath(r) ? "（この道）" : ""}${r.hidden ? "（伏せ中）" : ""}<br>`
            + `見た時刻：${esc(ago(r.observedAt))}<br>`
            + (r.note ? `メモ：${esc(r.note)}<br>` : "")
            + `<small>防災MAPを見た人の登録です（匿名・未確認）。近く（約100m）にあったそれより前の凍結は「前に凍った場所」へ移しました。夜にまた凍ることがあります。</small>${undo}${mod}</div>`;
        drawLine(popup);
        L.marker([r.lat, r.lng], { icon: icon("💧", `is-melted${r.hidden ? " is-hidden" : ""} ${ageClass(ms, now)}`, shortAgo(ms, now)), zIndexOffset: 450 })
          .bindPopup(popup)
          .addTo(layer);
        return;
      }
      if (meltedAfter(melts, pointsOf(r), ms)) return;
      n++; nCitizen++;
      const snow = r.kind === "snow";
      const popup = `<div class="ice-pop"><strong>${snow ? "❄️ 積雪・圧雪" : "🧊 路面の凍結"}</strong>${hasPath(r) ? "（この道）" : ""}${r.hidden ? "（伏せ中）" : ""}<br>`
          + `見た時刻：${esc(ago(r.observedAt))}<br>`
          + (r.note ? `メモ：${esc(r.note)}<br>` : "")
          + `<small>防災MAPを見た人の登録です（匿名・CBIや市は確認していません）。いまも凍っているとは限りません。${esc(fmtDay(meltAt(ms)))}に「前に凍った場所」へ移ります。</small>${meltButton(r)}${undo}${mod}</div>`;
      drawLine(popup);
      L.marker([r.lat, r.lng], { icon: icon(snow ? "❄️" : "🧊", `${r.hidden ? "is-hidden" : "is-citizen"} ${cls}`, shortAgo(ms, now)), zIndexOffset: 500 })
        .bindPopup(popup)
        .addTo(layer);
    });
    sns.forEach((r) => {
      if (r.unlocated || !Number.isFinite(r.lat) || !Number.isFinite(r.lng)) return;
      const ms = Date.parse(r.observedAt || r.postedAt);
      if (!isCurrent(ms, now)) return;
      const ok = r.kind === "passed";
      if (!ok && meltedAfter(melts, pointsOf(r), ms)) return;
      n++; nSns++;
      // sourceLabel は運営が管理画面に貼った情報の出どころ（X・ニュース など）
      const from = r.platform === "line_openchat" ? "地域の交通情報のLINEオープンチャット" : (r.sourceLabel || { threads: "Threads", instagram: "Instagram", bluesky: "Bluesky", web: "ネット" }[r.platform] || "SNS");
      const link = r.sourceUrl ? `<a href="${esc(r.sourceUrl)}" target="_blank" rel="noopener">元の投稿を見る${r.imageNote ? "（写真あり）" : ""}</a><br>` : "";
      if (Array.isArray(r.path) && r.path.length > 1) {
        L.polyline(r.path, { color: ok ? "#2f7d32" : "#1f78c8", weight: 6, opacity: .7, dashArray: "8 6" }).addTo(layer);
      }
      L.marker([r.lat, r.lng], { icon: icon(ok ? "✅" : "🧊", `is-sns ${ageClass(ms, now)}`, shortAgo(ms, now)), zIndexOffset: 400 })
        .bindPopup(`<div class="ice-pop"><strong>${ok ? "✅ 凍結していないとの書き込み" : "🧊 凍結の書き込み"}</strong>（${esc(from)}）<br>`
          + `${esc(r.locationName || r.sectionLabel || "")}<br>`
          + (r.summary ? `${esc(r.summary)}<br>` : "")
          + `書き込み：${esc(ago(r.postedAt))}<br>${link}`
          + `<small>SNSの書き込みをAIが読み取った目安の場所です（未確認）。${ok ? "近く（約100m）にあったそれより前の凍結は「前に凍った場所」へ移しました。" : ""}${esc(fmtDay(meltAt(ms)))}に${ok ? "地図から外れます" : "「前に凍った場所」へ移ります"}。</small>${ok ? "" : meltButton(r)}</div>`)
        .addTo(layer);
    });
    status((n ? `いまの凍結 ${n}件（登録 ${nCitizen}・SNS ${nSns}）` : "いまの凍結の情報はありません") + (nMelted ? `・溶けていた ${nMelted}件` : "") + (places ? `・前に凍った場所 ${places}か所` : ""));
    document.querySelectorAll("#ice-history-toggle, [data-ice-history]").forEach((el) => { el.checked = showHistory(); });
    updateCount(n, nMelted, places);
  }

  async function load(force) {
    if (!force && Date.now() - loadedAt < 60_000) { render(); return; }
    loadedAt = Date.now();
    status("読み込み中…");
    const key = modKey();
    const get = async (url, useKey) => {
      let res = await fetch(useKey && key ? `${url}${url.includes("?") ? "&" : "?"}all=1` : url, { cache: "no-store", headers: useKey && key ? { "x-moderation-key": key } : {} });
      if (res.status === 403 && useKey && key) res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
    const [a, b, h] = await Promise.allSettled([
      get(ICE_ENDPOINT, true),
      SNS_ENDPOINT ? get(`${SNS_ENDPOINT}?cause=ice`, false) : Promise.resolve({ reports: [] }),
      get(`${ICE_ENDPOINT}?history=1`, false),
    ]);
    if (a.status === "fulfilled") citizen = Array.isArray(a.value.reports) ? a.value.reports : [];
    if (h.status === "fulfilled") citizenHistory = Array.isArray(h.value.history) ? h.value.history : [];
    if (b.status === "fulfilled") sns = Array.isArray(b.value.reports) ? b.value.reports : [];
    if (a.status === "rejected" && b.status === "rejected") { loadedAt = 0; status("読み込めませんでした"); console.error("凍結の情報の読み込みに失敗:", a.reason, b.reason); return; }
    render();
  }

  document.addEventListener("change", (e) => {
    if (e.target && (e.target.id === "ice-history-toggle" || e.target.matches("[data-ice-history]"))) {
      try { localStorage.setItem(HISTORY_KEY, e.target.checked ? "1" : "0"); } catch { /* 今回だけ効く */ }
      render();
    }
  });

  function setLayer(on) {
    if (on) {
      layer.addTo(map);
      load(false);
      clearInterval(timer);
      timer = setInterval(() => { if (map.hasLayer(layer)) load(true); }, 5 * 60 * 1000);
    } else {
      map.removeLayer(layer);
      clearInterval(timer);
    }
  }

  // ── 登録 ────────────────────────────────────────────────
  const bar = document.createElement("div");
  bar.className = "ice-bar";
  // スマホでは左の一覧が出ないので、件数と「前に凍った場所」の切り替えも帯に出す（2026-12-22）
  bar.innerHTML = `<div class="ice-bar-row ice-bar-sum"><span class="ice-count" id="ice-count">読み込み中…</span>`
    + `<label class="ice-bar-history"><input type="checkbox" data-ice-history checked> 前に凍った場所も出す</label></div>`
    + `<div class="ice-bar-row"><strong>🧊 凍った道・💧 溶けた道を見たら登録</strong></div>`
    + `<div class="ice-bar-row"><button type="button" class="ice-btn is-main" data-ice-act="here">📍 いる場所で登録</button>`
    + `<button type="button" class="ice-btn" data-ice-act="pick">🗺 地図で場所を選ぶ</button></div>`
    + `<p class="ice-msg" id="ice-msg" hidden></p>`;
  const cross = document.createElement("div");
  cross.className = "ice-cross";
  cross.hidden = true;
  cross.innerHTML = `<span class="ice-cross-mark" aria-hidden="true">＋</span>`;
  const sheet = document.createElement("form");
  sheet.className = "ice-sheet";
  sheet.hidden = true;
  sheet.innerHTML = `<div class="ice-sheet-row ice-sheet-shape" role="radiogroup" aria-label="登録のしかた">`
    + `<label><input type="radio" name="ice-shape" value="point" checked> 📍 点で</label>`
    + `<label><input type="radio" name="ice-shape" value="line"> 〰 線で（道をなぞる）</label></div>`
    + `<p class="ice-sheet-title" id="ice-sheet-title">地図を動かして <b>＋</b> を見た場所に合わせてください</p>`
    + `<div class="ice-sheet-row ice-sheet-kinds"><label><input type="radio" name="ice-kind" value="ice" checked> 🧊 凍結</label>`
    + `<label><input type="radio" name="ice-kind" value="snow"> ❄️ 積雪・圧雪</label>`
    + `<label><input type="radio" name="ice-kind" value="melted"> 💧 溶けていた</label></div>`
    + `<div class="ice-sheet-row"><label class="ice-sheet-when">見た時刻 <select name="ice-when"><option value="0">いま</option><option value="30">30分前</option><option value="60">1時間前</option><option value="120">2時間前</option><option value="180">3時間前</option><option value="360">6時間前</option></select></label>`
    + `<input type="text" name="ice-note" maxlength="120" placeholder="メモ（任意）例：橋の上がツルツル"></div>`
    + `<details class="ice-sheet-note"><summary>匿名で登録されます。お名前や家の場所は書かないでください（くわしく）</summary>見た後の15時（夕方以降に見たものは翌日の15時）まで地図に出ます。その後は「前に凍った場所」に残ります。「溶けていた」は凍っていなかった所の登録です。運転中は操作しないでください。</details>`
    + `<div class="ice-sheet-row ice-sheet-actions"><button type="submit" class="ice-btn is-main">この場所で登録</button><button type="button" class="ice-btn" data-ice-act="undo-point" hidden>1つ戻す</button><button type="button" class="ice-btn" data-ice-act="cancel">やめる</button></div>`;

  // 線で登録するとき：地図をタップした点を順につなぐ（冠水の「通れた道」と同じ操作）
  const draftLayer = L.layerGroup();
  let draft = [];
  const lineMode = () => sheet.querySelector("input[name=ice-shape]:checked")?.value === "line";
  function drawDraft() {
    draftLayer.clearLayers();
    const kind = sheet.querySelector("input[name=ice-kind]:checked")?.value || "ice";
    if (draft.length > 1) L.polyline(draft, { color: LINE_COLOR[kind] || LINE_COLOR.ice, weight: 7, opacity: .8, dashArray: "10 6", interactive: false }).addTo(draftLayer);
    draft.forEach((p) => L.circleMarker(p, { radius: 6, color: "#fff", weight: 2, fillColor: LINE_COLOR[kind] || LINE_COLOR.ice, fillOpacity: 1, interactive: false }).addTo(draftLayer));
  }
  function syncShape() {
    const line = lineMode();
    sheet.classList.toggle("is-line", line);
    container.classList.toggle("ice-drawing", picking && line);
    cross.hidden = !picking || line;
    sheet.querySelector("#ice-sheet-title").innerHTML = line
      ? (draft.length ? `いま ${draft.length}点。曲がり角と終わりも順にタップして「完了して登録」` : "道の始まりをタップ → 曲がり角 → 終わりの順に地図をタップしてください")
      : "地図を動かして <b>＋</b> を見た場所に合わせてください";
    const submit = sheet.querySelector("button[type=submit]");
    submit.textContent = line ? "完了して登録" : "この場所で登録";
    submit.disabled = line && draft.length < 2;
    sheet.querySelector("[data-ice-act='undo-point']").hidden = !line || !draft.length;
    drawDraft();
  }
  sheet.addEventListener("change", (e) => { if (e.target.name === "ice-shape" || e.target.name === "ice-kind") syncShape(); });
  map.on("click", (e) => {
    if (!picking || !lineMode()) return;
    if (map.getZoom() < 15) { map.setView(e.latlng, 16, { animate: false }); return; }
    if (draft.length >= 300) return;
    draft.push([Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6))]);
    syncShape();
  });

  function msg(text) { const el = bar.querySelector("#ice-msg"); el.hidden = !text; el.innerHTML = text || ""; }
  function updateCount(n, melted, places) {
    const el = bar.querySelector("#ice-count");
    if (el) el.textContent = (n ? `いまの凍結 ${n}件` : "いまの凍結なし") + (melted ? `・溶けていた ${melted}件` : "") + (places ? `・前に凍った場所 ${places}か所` : "");
  }
  // ＋ は登録シートの上に見えている地図の真ん中に置き、選んでいた場所がちょうど ＋ の下に来るよう地図をずらす
  function startPick(at) {
    const target = at || map.getCenter();
    const zoom = Math.max(map.getZoom(), at ? 17 : 15);
    picking = true;
    sheet.hidden = false;
    bar.hidden = true;
    const gap = sheet.offsetHeight + 26;
    cross.style.bottom = gap + "px";
    cross.hidden = false;
    const pt = map.project(target, zoom).add([0, gap / 2]);
    map.setView(map.unproject(pt, zoom), zoom, { animate: false });
    draft = [];
    map.closePopup();
    draftLayer.addTo(map);
    syncShape();
    // 線を送る前に道なりへ直すための道路データ（冠水の記録と共用・app.js）を先に読み始める
    try { if (typeof ensureRoadSnapData === "function") ensureRoadSnapData(); } catch { /* 読めなくても登録はできる */ }
  }
  function crossLatLng() {
    const r = cross.getBoundingClientRect(), box = map.getContainer().getBoundingClientRect();
    return map.containerPointToLatLng([r.left + r.width / 2 - box.left, r.top + r.height / 2 - box.top]);
  }
  function endPick() {
    picking = false; cross.hidden = true; cross.style.bottom = ""; sheet.hidden = true;
    draft = []; draftLayer.clearLayers(); map.removeLayer(draftLayer); container.classList.remove("ice-drawing");
    syncBar();
  }

  bar.addEventListener("click", (e) => {
    const act = e.target.closest("[data-ice-act]")?.dataset.iceAct;
    if (act === "pick") { msg(""); startPick(); }
    if (act === "here") {
      msg("いる場所を調べています…");
      if (!navigator.geolocation) { msg("この端末では位置が取れません。「地図で場所を選ぶ」を使ってください。"); return; }
      navigator.geolocation.getCurrentPosition(
        (pos) => { msg(""); startPick(L.latLng(pos.coords.latitude, pos.coords.longitude)); },
        () => { msg("位置が取れませんでした。「地図で場所を選ぶ」を使ってください。"); },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
      );
    }
  });
  sheet.addEventListener("click", (e) => {
    if (e.target.closest("[data-ice-act='cancel']")) endPick();
    if (e.target.closest("[data-ice-act='undo-point']")) { draft.pop(); syncShape(); }
  });
  sheet.addEventListener("submit", async (e) => {
    e.preventDefault();
    const line = lineMode();
    if (line && draft.length < 2) return;
    const c = line ? null : crossLatLng();
    const fd = new FormData(sheet);
    const button = sheet.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      let where = c ? { lat: c.lat, lng: c.lng } : null;
      if (line) {
        button.textContent = "道に合わせています…";
        let path = draft.map((p) => [...p]);
        try { if (typeof snapPathToRoads === "function") path = await snapPathToRoads(path); } catch { /* なぞったまま送る */ }
        if (!Array.isArray(path) || path.length < 2) path = draft.map((p) => [...p]);
        // 道なりに直すと点が増えるので、受け付けの上限（300点）に収まるよう間引く（両端は残す）
        if (path.length > 300) { const step = (path.length - 1) / 299; path = Array.from({ length: 300 }, (_, i) => path[Math.round(i * step)]); }
        where = { path };
      }
      const why = await send({ kind: fd.get("ice-kind"), ...where, observedAt: new Date(Date.now() - Number(fd.get("ice-when") || 0) * 60000).toISOString(), note: fd.get("ice-note") || "" });
      if (why && line) { msg(why); syncShape(); return; }  // 線は描いたまま残して、もう一度送れるようにする
      if (!why) sheet.reset();
      endPick();
      msg(why || "登録しました。間違えたときは、地図の印を押して10分以内なら取り消せます。");
    } finally { button.disabled = picking && lineMode() && draft.length < 2; }
  });

  // 1件送る。うまくいけば空文字、だめなら理由の文を返す
  async function send(fields) {
    try {
      const res = await fetch(ICE_ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deviceId: deviceId(), ...fields }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { out_of_area: "印西市とその周りの場所だけ登録できます。", too_frequent: "続けて登録するときは1分あけてください。", observed_too_old: "24時間より前のことは登録できません。", path_too_long: "1本の線は10kmまでです。短く分けて登録してください。", invalid_path: "線は2点以上タップしてください。" }[data.error] || "登録できませんでした。時間をおいてもう一度お試しください。";
      }
      citizen.unshift(data.report);
      saveMine([...mine(), { id: data.report.id, at: Date.now() }]);
      if (!map.hasLayer(layer)) document.querySelector('[data-overlay="iceReports"]')?.click();
      render();
      return "";
    } catch {
      return "通信できませんでした。電波のよい所でもう一度お試しください。";
    }
  }

  // 吹き出しの中のボタン（溶けていた・取り消し・運営の伏せる）
  map.on("popupopen", (ev) => {
    const root = ev.popup.getElement();
    root?.querySelector("[data-ice-melt]")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      let pts = [];
      try { pts = JSON.parse(btn.dataset.iceMelt); } catch { return; }
      if (!Array.isArray(pts) || !pts.length) return;
      const isLine = pts.length > 1;
      if (!confirm(`${isLine ? "この道" : "この場所の道"}が溶けていた（凍っていなかった）と登録します。いまの地図から、この凍結の印が外れます。よろしいですか？`)) return;
      btn.disabled = true;
      const why = await send({ kind: "melted", ...(isLine ? { path: pts } : { lat: pts[0][0], lng: pts[0][1] }), observedAt: new Date().toISOString(), note: "" });
      map.closePopup();
      msg(why || "「溶けていた」と登録しました。間違えたときは、💧 の印を押して10分以内なら取り消せます。");
    });
    root?.querySelector("[data-ice-undo]")?.addEventListener("click", async (e) => {
      const id = e.currentTarget.dataset.iceUndo;
      const res = await fetch(`${ICE_ENDPOINT}?id=${encodeURIComponent(id)}&deviceId=${encodeURIComponent(deviceId())}`, { method: "DELETE" }).catch(() => null);
      if (res && res.ok) { citizen = citizen.filter((r) => r.id !== id); saveMine(mine().filter((r) => r.id !== id)); map.closePopup(); render(); msg("取り消しました。"); }
      else msg("取り消せませんでした（送ってから10分を過ぎると取り消せません）。");
    });
    root?.querySelector("[data-ice-hide]")?.addEventListener("click", async (e) => {
      const id = e.currentTarget.dataset.iceHide, hidden = e.currentTarget.dataset.hidden !== "1";
      const res = await fetch(`${ICE_ENDPOINT}?id=${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json", "x-moderation-key": modKey() }, body: JSON.stringify({ hidden }) }).catch(() => null);
      if (res && res.ok) { map.closePopup(); load(true); } else alert("切り替えられませんでした");
    });
  });

  // 登録の帯は 🧊 凍結道路 の用途のときだけ出す（用途は body の data-view。app.js の setView が書き換える）
  function syncBar() { bar.hidden = picking || document.body.dataset.view !== "ice"; if (document.body.dataset.view !== "ice" && picking) endPick(); }
  const container = map.getContainer();
  container.appendChild(cross);
  container.appendChild(sheet);
  container.appendChild(bar);
  // 地図の操作が帯や記入欄を押したときに地図まで伝わらないようにする
  [bar, sheet].forEach((el) => { L.DomEvent.disableClickPropagation(el); L.DomEvent.disableScrollPropagation(el); });
  new MutationObserver(syncBar).observe(document.body, { attributes: true, attributeFilter: ["data-view"] });
  syncBar();

  window.CbiIce = { setLayer, reload: () => load(true) };
  // app.js の読み込み中に用途が決まってチェックが入っていた場合（このファイルはまだ無かった）に追いつく
  if (document.querySelector('[data-overlay="iceReports"]')?.checked) setLayer(true);
})();
