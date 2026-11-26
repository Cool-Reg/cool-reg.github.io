/* CoolReg vitrin: sunucu yerine kayıtlı cevaplar (data.json). Değişiklikler kaydedilmez. */
(function () {
  "use strict";
  var realFetch = window.fetch.bind(window);
  var dataP = fetch("data.json").then(function (r) { return r.json(); });

  // localStorage bazı görünümlerde yok ya da hata veriyor: bellek içi yedek
  try { window.localStorage.getItem("x"); } catch (e) {
    var mem = {};
    try {
      Object.defineProperty(window, "localStorage", { configurable: true, value: {
        getItem: function (k) { return k in mem ? mem[k] : null; },
        setItem: function (k, v) { mem[k] = String(v); },
        removeItem: function (k) { delete mem[k]; },
        clear: function () { mem = {}; },
      } });
    } catch (e2) { /* yapılacak bir şey yok */ }
  }

  // Saat kayıt anına sabitlenir (veri "eski" görünmesin); data.json'daki captured_at ile senkron başlar
  var RealDate = Date, realNow = Date.now.bind(Date), offset = 0;
  dataP.then(function (D) { offset = RealDate.parse(D.captured_at) + 60000 - realNow(); });
  class VDate extends RealDate {
    constructor() { if (arguments.length) super(...arguments); else super(realNow() + offset); }
    static now() { return realNow() + offset; }
  }
  window.Date = VDate;

  var loggedOut = false, chats = [], messages = {}, seq = 0;
  var nowIso = function () { return new VDate().toISOString(); };

  function sortedQuery(params) {
    var arr = [];
    params.forEach(function (v, k) { arr.push([k, v]); });
    arr.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0); });
    return arr.map(function (p) { return encodeURIComponent(p[0]) + "=" + encodeURIComponent(p[1]).replace(/%20/g, "+"); }).join("&");
  }

  function lookup(D, method, path, params) {
    var q = sortedQuery(params), R = D.responses;
    var exact = R[method + " " + path + (q ? "?" + q : "")];
    if (exact) return JSON.parse(exact.body);
    var prefix = method + " " + path, fid = params.get("facility_id"), best = null;
    for (var k in R) {
      if (k !== prefix && k.indexOf(prefix + "?") !== 0) continue;
      if (fid && k.indexOf("facility_id=" + fid) < 0) { if (!best) best = k; continue; }
      best = k; break;
    }
    return best ? JSON.parse(R[best].body) : undefined;
  }

  function parseBody(b) { try { return typeof b === "string" ? JSON.parse(b) : (b || {}); } catch (e) { return {}; } }

  function handle(D, method, path, params, body) {
    if (path === "/auth/me") return loggedOut ? { status: 401, data: { detail: "Oturum yok" } } : { data: lookup(D, "GET", path, params) || D.login };
    if (path === "/auth/login") { loggedOut = false; return { data: D.login }; }
    if (path === "/auth/logout") { loggedOut = true; return { data: { ok: true } }; }
    if (method === "POST" && path === "/ai/insights") {
      var b = parseBody(body), eng = b.engine === "rules" ? "rules" : "claude";
      var it = D.insights[b.facility_id + "|" + eng] || D.insights[b.facility_id + "|rules"];
      return it ? { data: Object.assign({}, it, { id: "vitrin-" + (++seq), created_at: nowIso() }) } : { status: 404, data: { detail: "Vitrinde bu tesis için analiz yok" } };
    }
    if (method === "POST" && path === "/ai/chats") {
      var c = { id: "vitrin-chat-" + (++seq), facility_id: parseBody(body).facility_id, user_id: "vitrin", title: "Yeni sohbet", created_at: nowIso(), updated_at: nowIso() };
      chats.unshift(c); messages[c.id] = [];
      return { data: c };
    }
    if (method === "GET" && path === "/ai/chats") return { data: chats.filter(function (c) { return c.facility_id === params.get("facility_id"); }) };
    var m = path.match(/^\/ai\/chats\/([^/]+)\/messages$/);
    if (method === "GET" && m) return { data: messages[m[1]] || [] };
    if (method === "DELETE" && path.indexOf("/ai/chats/") === 0) {
      var id = path.split("/")[3]; chats = chats.filter(function (c) { return c.id !== id; }); return { data: { ok: true } };
    }
    if (method === "GET") {
      var r = lookup(D, "GET", path, params);
      if (r === undefined) console.warn("vitrin-eksik", path, sortedQuery(params));
      return r === undefined ? { status: 404, data: { detail: "Bu bilgi vitrin sürümünde yok" } } : { data: r };
    }
    return { data: Object.assign({ ok: true }, parseBody(body)) };  // kaydet / sil / güncelle: kalıcı olmaz
  }

  async function adapter(config) {
    var D = await dataP;
    var u = new URL(config.url || "", "http://vitrin");
    var params = new URLSearchParams(u.search);
    if (config.params) Object.keys(config.params).forEach(function (k) {
      var v = config.params[k]; if (v !== undefined && v !== null) params.append(k, String(v));
    });
    var path = u.pathname.replace(/^\/api/, ""), method = (config.method || "get").toUpperCase();
    if (config.responseType === "blob") {
      var pdf = path === "/reports/savings.pdf" && params.get("facility_id");
      var r0 = pdf ? await realFetch("raporlar/" + encodeURIComponent(pdf) + ".pdf").catch(function () { return null; }) : null;
      if (r0 && r0.ok) return { data: await r0.blob(), status: 200, statusText: "OK", headers: { "content-type": "application/pdf" }, config: config, request: {} };
      var msg = pdf ? "Bu tesis için örnek PDF yok" : "Vitrin sürümünde bu dosya indirilemez (örnek veri; yalnız Tasarruf Özeti PDF ve CSV örneği vardır)";
      console.warn("vitrin-indirme", path, msg);
      var e0 = new Error("Vitrin"); e0.config = config; e0.isAxiosError = true;
      e0.response = { status: 404, data: new Blob([JSON.stringify({ detail: msg })], { type: "application/json" }), headers: {}, config: config };
      throw e0;
    }
    var res = handle(D, method, path, params, config.data);
    await new Promise(function (r) { setTimeout(r, 120); });
    if (res.status && res.status >= 400) {
      var e = new Error("Request failed with status code " + res.status);
      e.config = config; e.isAxiosError = true; e.response = { status: res.status, data: res.data, headers: {}, config: config };
      throw e;
    }
    return { data: JSON.parse(JSON.stringify(res.data)), status: 200, statusText: "OK", headers: { "content-type": "application/json" }, config: config, request: {} };
  }

  // Asistan: soruya göre kayıtlı cevap. Anahtar sözcükler derleme anında fold edilmiş gelir (ekler/40_asistan.py, aynı katlama).
  function fold(s) {
    return String(s).replace(/İ/g, "i").replace(/I/g, "ı").toLowerCase().replace(/ı/g, "i").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }
  // "kapat" sözcük başında eşleşir, "ac$" tam sözcüktür, "*" her soruya uyar.
  function matches(entry, text) {
    return entry.keywords.some(function (k) {
      if (k === "*") return true;
      return k.slice(-1) === "$" ? text.indexOf(" " + k.slice(0, -1) + " ") >= 0 : text.indexOf(" " + k) >= 0;
    });
  }
  function pickAnswer(D, facilityId, question) {
    var list = D.chat_answers;
    if (!list) return D.chat_sse;  // eski kayıt: tek cevap
    var text = " " + fold(question).replace(/[^a-z0-9]+/g, " ").trim() + " ";
    for (var i = 0; i < list.length; i++) {
      if (list[i].facility_id === facilityId && matches(list[i], text)) return list[i].sse;
    }
    return D.chat_sse;
  }

  // Asistan akışı (fetch): kayıtlı cevap, parça parça
  window.fetch = async function (input, init) {
    var url = typeof input === "string" ? input : input.url;
    var m = url.match(/\/api\/ai\/chats\/([^/]+)\/stream$/);
    if (!m) return realFetch(input, init);
    var D = await dataP, sid = m[1], q = parseBody(init && init.body).message || "";
    var chat = chats.filter(function (c) { return c.id === sid; })[0];
    var events = pickAnswer(D, chat && chat.facility_id, q).split("\n\n").filter(Boolean);
    (messages[sid] = messages[sid] || []).push({ id: "u" + (++seq), chat_id: sid, role: "user", content: q, created_at: nowIso() });
    chats.forEach(function (c) { if (c.id === sid && c.title === "Yeni sohbet") c.title = q.slice(0, 60); });
    var enc = new TextEncoder();
    var stream = new ReadableStream({
      start: async function (ctrl) {
        for (var i = 0; i < events.length; i++) {
          var ev = events[i];
          try {
            var obj = JSON.parse(ev.replace(/^data: /, ""));
            if (obj.done && obj.message) { obj.message.id = "a" + (++seq); obj.message.chat_id = sid; obj.message.created_at = nowIso(); messages[sid].push(obj.message); ev = "data: " + JSON.stringify(obj); }
          } catch (e) { /* olduğu gibi gönder */ }
          ctrl.enqueue(enc.encode(ev + "\n\n"));
          await new Promise(function (r) { setTimeout(r, 180); });
        }
        ctrl.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };

  // İndirme: artifact sandbox'ında blob adresine <a download>.click() dosya indirmez. Sayfa "downloads"
  // yeteneğiyle yayınlanırsa window.claude.use("downloads").save kullanılır; yoksa (yerel sunum) normal tıklama.
  // Uygulama kodu değişmez: createObjectURL ile üretilen blob'lar hatırlanır, download'lı <a>.click() yakalanır.
  var blobs = {}, dlP = null;
  function getDl() {
    if (!dlP && window.claude && typeof window.claude.use === "function") {
      try { dlP = Promise.resolve(window.claude.use("downloads")).catch(function () { return null; }); } catch (e) { dlP = null; }
    }
    return dlP;
  }
  getDl();  // erken başlat: kullanıcının tıklamasına kadar hazır olsun
  var origCreate = URL.createObjectURL.bind(URL), origClick = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = function (obj) { var u = origCreate(obj); if (obj instanceof Blob) blobs[u] = obj; return u; };
  URL.revokeObjectURL = function () { /* hatırlanan blob'lar kaydedilene kadar geçerli kalsın (küçük dosyalar) */ };
  HTMLAnchorElement.prototype.click = function () {
    var a = this, args = arguments, blob = a.hasAttribute("download") ? blobs[a.href] : null, p = blob ? getDl() : null;
    if (!p) return origClick.apply(a, args);
    p.then(function (dl) {
      if (!dl || typeof dl.save !== "function") return origClick.apply(a, args);
      return dl.save({ filename: a.getAttribute("download") || "indirme", data: blob });
    }).catch(function (err) {
      var code = err && err.code;
      if (code === "declined") return;  // kullanıcı vazgeçti
      console.error("vitrin-indirme", code || err, code === "unavailable" ? "İndirme bu görünümde kullanılamıyor." : "Dosya indirilemedi (" + (code || "hata") + ").");
    });
  };

  window.__VITRIN__ = { adapter: adapter };

  // Köşe etiketi
  function badge() {
    var d = document.createElement("div");
    d.setAttribute("role", "note");
    d.style.cssText = "position:fixed;left:calc(12px + env(safe-area-inset-left,0px));bottom:calc(150px + env(safe-area-inset-bottom,0px));z-index:2147483647;width:216px;" +
      "background:rgba(15,23,42,.92);color:#fdba74;border:1px solid rgba(251,146,60,.5);border-radius:8px;padding:6px 10px;" +
      "font:12px/1.35 'IBM Plex Sans',system-ui,sans-serif;pointer-events:none";
    d.innerHTML = "<b>Vitrin sürümü</b><br><span style='color:#cbd5e1'>Örnek veri, kayıt anındaki hâli. Değişiklikler kaydedilmez; asistan konuya göre kayıtlı örnek cevap gösterir.</span>";
    document.body.appendChild(d);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", badge); else badge();
})();
