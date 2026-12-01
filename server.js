/* ==========================================================
   BEA BUNDLE BAR — Serveur (Node.js, aucune dépendance)
   Lancer :  node server.js   puis ouvrir http://localhost:3000
   ========================================================== */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

/* ---------- 1. Lecture de la configuration (config.env) ---------- */
function loadConfig() {
  const cfg = {};
  const file = path.join(__dirname, "config.env");
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m) cfg[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
  return { ...cfg, ...process.env };
}
const CFG = loadConfig();
const PORT = Number(CFG.PORT || 3000);
const SITE_URL = (CFG.SITE_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
const ADMIN_PASSWORD = CFG.ADMIN_PASSWORD || "changemoi";

const PUBLIC = path.join(__dirname, "public");
const DATA = path.join(__dirname, "data");
const SITE_FILE = path.join(DATA, "site.json");
const ORDERS_FILE = path.join(DATA, "orders.json");

/* ---------- 2. Petite "base de données" en fichiers JSON ---------- */
const readJSON = (f, def) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return def; } };
const writeJSON = (f, d) => fs.writeFileSync(f, JSON.stringify(d, null, 2));

/* ---------- 3. Sessions modérateur ---------- */
const sessions = new Map(); // token -> expiration
function newSession() {
  const t = crypto.randomBytes(32).toString("hex");
  sessions.set(t, Date.now() + 1000 * 60 * 60 * 12); // 12 h
  return t;
}
function isAdmin(req) {
  const m = (req.headers.cookie || "").match(/(?:^|;\s*)admin=([a-f0-9]+)/);
  if (!m) return false;
  const exp = sessions.get(m[1]);
  if (!exp || exp < Date.now()) { sessions.delete(m[1]); return false; }
  return true;
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/* ---------- 4. Utilitaires HTTP ---------- */
const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript",
  ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon",
};
function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "Content-Type": type });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(new Error("Fichier trop lourd")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
async function readJSONBody(req, limit) {
  const raw = await readBody(req, limit);
  try { return { raw, data: JSON.parse(raw || "{}") }; } catch { return { raw, data: {} }; }
}
function saveDataUrl(dataUrl) {
  const m = /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(dataUrl || "");
  if (!m) throw new Error("Image invalide (PNG, JPG ou WEBP seulement)");
  const ext = m[1] === "jpeg" ? "jpg" : m[1];
  const name = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}.${ext}`;
  fs.writeFileSync(path.join(PUBLIC, "uploads", name), Buffer.from(m[2], "base64"));
  return `/uploads/${name}`;
}
function deleteUpload(url) {
  if (url && url.startsWith("/uploads/")) {
    const f = path.join(PUBLIC, "uploads", path.basename(url));
    fs.existsSync(f) && fs.unlinkSync(f);
  }
}
const clean = (s, max = 300) => String(s ?? "").trim().slice(0, max);

/* ---------- 5. Paiements ---------- */
// 5a. WAVE (API Wave Business : https://docs.wave.com/checkout)
async function waveCreate(order) {
  if (!CFG.WAVE_API_KEY) throw new Error("Wave n'est pas encore configuré (WAVE_API_KEY manquante dans config.env)");
  const r = await fetch("https://api.wave.com/v1/checkout/sessions", {
    method: "POST",
    headers: { Authorization: `Bearer ${CFG.WAVE_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      amount: String(order.total),
      currency: "XOF",
      client_reference: order.id,
      success_url: `${SITE_URL}/merci.html?commande=${order.id}`,
      error_url: `${SITE_URL}/merci.html?commande=${order.id}&erreur=1`,
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error("Wave : " + (j.message || JSON.stringify(j)));
  order.providerRef = j.id;
  return j.wave_launch_url;
}
async function waveCheck(order) {
  const r = await fetch(`https://api.wave.com/v1/checkout/sessions/${order.providerRef}`, {
    headers: { Authorization: `Bearer ${CFG.WAVE_API_KEY}` },
  });
  const j = await r.json();
  return j.payment_status === "succeeded";
}
function waveSignatureOk(raw, header) {
  if (!CFG.WAVE_WEBHOOK_SECRET) return false;
  const parts = Object.fromEntries(String(header || "").split(",").map((p) => p.split("=")));
  if (!parts.t || !parts.v1) return false;
  const sig = crypto.createHmac("sha256", CFG.WAVE_WEBHOOK_SECRET).update(parts.t + raw).digest("hex");
  return safeEqual(sig, parts.v1);
}

// 5b. CINETPAY → Orange Money, Free Money, Wave, cartes Visa/Mastercard (ex: Djamo)
async function cinetpayCreate(order, channel) {
  if (!CFG.CINETPAY_API_KEY || !CFG.CINETPAY_SITE_ID)
    throw new Error("Orange Money / Carte pas encore configuré (clés CinetPay manquantes dans config.env)");
  const [prenom, ...nom] = order.client.name.split(" ");
  const r = await fetch("https://api-checkout.cinetpay.com/v2/payment", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      apikey: CFG.CINETPAY_API_KEY,
      site_id: CFG.CINETPAY_SITE_ID,
      transaction_id: order.id,
      amount: Math.ceil(order.total / 5) * 5, // CinetPay exige un multiple de 5
      currency: "XOF",
      description: `Commande ${order.id}`,
      notify_url: `${SITE_URL}/api/webhook/cinetpay`,
      return_url: `${SITE_URL}/merci.html?commande=${order.id}`,
      channels: channel, // "MOBILE_MONEY" ou "CREDIT_CARD"
      lang: "FR",
      customer_name: prenom || "Client",
      customer_surname: nom.join(" ") || "Client",
      customer_phone_number: order.client.phone,
      customer_email: order.client.email || "client@example.com",
      customer_address: order.client.address || "N/A",
      customer_city: order.client.city || CFG.VILLE || "Dakar",
      customer_country: CFG.PAYS || "SN",
      customer_state: CFG.PAYS || "SN",
      customer_zip_code: "00000",
    }),
  });
  const j = await r.json();
  if (j.code !== "201") throw new Error("CinetPay : " + (j.description || j.message || JSON.stringify(j)));
  return j.data.payment_url;
}
async function cinetpayCheck(order) {
  const r = await fetch("https://api-checkout.cinetpay.com/v2/payment/check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apikey: CFG.CINETPAY_API_KEY, site_id: CFG.CINETPAY_SITE_ID, transaction_id: order.id }),
  });
  const j = await r.json();
  return j.code === "00" && j.data && j.data.status === "ACCEPTED";
}
async function refreshOrderStatus(order) {
  if (order.status !== "en attente") return order;
  try {
    let paid = false;
    if (order.payment === "wave" && order.providerRef) paid = await waveCheck(order);
    if (order.payment === "orange" || order.payment === "carte") paid = await cinetpayCheck(order);
    if (paid) order.status = "payée";
  } catch (e) { console.error("Vérification paiement :", e.message); }
  return order;
}
function updateOrder(id, fn) {
  const orders = readJSON(ORDERS_FILE, []);
  const o = orders.find((x) => x.id === id);
  if (o) { fn(o); writeJSON(ORDERS_FILE, orders); }
  return o;
}

/* ---------- 6. Routes API ---------- */
async function api(req, res, url) {
  const p = url.pathname, m = req.method;
  const site = readJSON(SITE_FILE, {});

  // --- Public ---
  if (p === "/api/site" && m === "GET") return send(res, 200, site);

  if (p === "/api/commande" && m === "POST") {
    const { data } = await readJSONBody(req, 100 * 1024);
    const client = {
      name: clean(data.name, 80), phone: clean(data.phone, 30), email: clean(data.email, 100),
      address: clean(data.address, 200), city: clean(data.city, 60),
    };
    if (!client.name || !client.phone) return send(res, 400, { error: "Nom et téléphone obligatoires" });
    // Le prix est TOUJOURS recalculé côté serveur (on ne fait pas confiance au navigateur)
    const items = [];
    for (const it of Array.isArray(data.items) ? data.items : []) {
      const prod = (site.products || []).find((x) => x.id === it.id);
      const qty = Math.max(1, Math.min(20, parseInt(it.qty) || 1));
      if (prod) items.push({ id: prod.id, name: prod.name, price: prod.price, qty });
    }
    if (!items.length) return send(res, 400, { error: "Panier vide" });
    const livraison = Number(site.deliveryFee || 0);
    const total = items.reduce((s, i) => s + i.price * i.qty, 0) + livraison;
    const payment = ["wave", "orange", "carte", "livraison"].includes(data.payment) ? data.payment : "livraison";
    const order = {
      id: "BBB" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString("hex").toUpperCase(),
      date: new Date().toISOString(), client, items, livraison, total, payment, status: "en attente",
    };
    try {
      let redirect = `/merci.html?commande=${order.id}`;
      if (payment === "wave") redirect = await waveCreate(order);
      if (payment === "orange") redirect = await cinetpayCreate(order, "MOBILE_MONEY");
      if (payment === "carte") redirect = await cinetpayCreate(order, "CREDIT_CARD");
      if (payment === "livraison") order.status = "à payer à la livraison";
      const orders = readJSON(ORDERS_FILE, []); orders.unshift(order); writeJSON(ORDERS_FILE, orders);
      return send(res, 200, { redirect, id: order.id });
    } catch (e) {
      return send(res, 502, { error: e.message });
    }
  }

  if (p === "/api/commande-statut" && m === "GET") {
    const id = url.searchParams.get("id");
    const orders = readJSON(ORDERS_FILE, []);
    const o = orders.find((x) => x.id === id);
    if (!o) return send(res, 404, { error: "Commande introuvable" });
    await refreshOrderStatus(o); writeJSON(ORDERS_FILE, orders);
    return send(res, 200, { id: o.id, status: o.status, total: o.total, payment: o.payment });
  }

  // Webhooks (confirmations envoyées par Wave / CinetPay)
  if (p === "/api/webhook/wave" && m === "POST") {
    const { raw, data } = await readJSONBody(req, 200 * 1024);
    if (!waveSignatureOk(raw, req.headers["wave-signature"])) return send(res, 401, { error: "signature" });
    if (data.type === "checkout.session.completed" && data.data?.payment_status === "succeeded")
      updateOrder(data.data.client_reference, (o) => (o.status = "payée"));
    return send(res, 200, { ok: true });
  }
  if (p === "/api/webhook/cinetpay" && (m === "POST" || m === "GET")) {
    const raw = await readBody(req, 50 * 1024);
    const id = new URLSearchParams(raw).get("cpm_trans_id") || url.searchParams.get("cpm_trans_id");
    const orders = readJSON(ORDERS_FILE, []);
    const o = orders.find((x) => x.id === id);
    if (o) { await refreshOrderStatus(o); writeJSON(ORDERS_FILE, orders); } // on revérifie auprès de CinetPay
    return send(res, 200, { ok: true });
  }

  // --- Connexion modérateur ---
  if (p === "/api/login" && m === "POST") {
    const { data } = await readJSONBody(req, 10 * 1024);
    if (!safeEqual(data.password || "", ADMIN_PASSWORD)) {
      await new Promise((r) => setTimeout(r, 800)); // ralentit les tentatives
      return send(res, 401, { error: "Mot de passe incorrect" });
    }
    const t = newSession();
    res.setHeader("Set-Cookie", `admin=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);
    return send(res, 200, { ok: true });
  }
  if (p === "/api/logout" && m === "POST") {
    res.setHeader("Set-Cookie", "admin=; Path=/; Max-Age=0");
    return send(res, 200, { ok: true });
  }
  if (p === "/api/me") return send(res, 200, { admin: isAdmin(req) });

  // --- Tout ce qui suit est réservé au modérateur ---
  if (p.startsWith("/api/admin/") && !isAdmin(req)) return send(res, 401, { error: "Non connecté" });

  if (p === "/api/admin/site" && m === "PUT") {
    const { data } = await readJSONBody(req, 50 * 1024);
    for (const k of ["name", "subtitle", "tagline", "delivery", "cta", "whatsapp", "instagram", "tiktok", "announcement"])
      if (k in data) site[k] = clean(data[k], 200);
    if ("accent" in data && /^#[0-9a-f]{6}$/i.test(data.accent)) site.accent = data.accent;
    if ("deliveryFee" in data) site.deliveryFee = Math.max(0, parseInt(data.deliveryFee) || 0);
    if (Array.isArray(data.categories)) site.categories = data.categories.map((c) => clean(c, 40)).filter(Boolean).slice(0, 8);
    writeJSON(SITE_FILE, site);
    return send(res, 200, site);
  }

  if (p === "/api/admin/hero" && m === "POST") { // photo de page de garde (fond déjà supprimé dans le navigateur)
    const { data } = await readJSONBody(req);
    try { site.heroImages = [...(site.heroImages || []), saveDataUrl(data.image)].slice(-6); }
    catch (e) { return send(res, 400, { error: e.message }); }
    writeJSON(SITE_FILE, site);
    return send(res, 200, site);
  }
  if (p === "/api/admin/hero" && m === "DELETE") {
    const img = url.searchParams.get("img");
    site.heroImages = (site.heroImages || []).filter((x) => x !== img);
    deleteUpload(img); writeJSON(SITE_FILE, site);
    return send(res, 200, site);
  }
  if (p === "/api/admin/hero/ordre" && m === "PUT") {
    const { data } = await readJSONBody(req, 10 * 1024);
    const cur = site.heroImages || [];
    if (Array.isArray(data.order) && data.order.length === cur.length && data.order.every((x) => cur.includes(x)))
      site.heroImages = data.order;
    writeJSON(SITE_FILE, site);
    return send(res, 200, site);
  }

  if (p === "/api/admin/produit" && m === "POST") {
    const { data } = await readJSONBody(req);
    const prod = {
      id: data.id || "p" + Date.now().toString(36),
      name: clean(data.name, 80), price: Math.max(0, parseInt(data.price) || 0),
      category: clean(data.category, 40), description: clean(data.description, 500),
      badge: clean(data.badge, 20),
    };
    if (!prod.name || !prod.price) return send(res, 400, { error: "Nom et prix obligatoires" });
    site.products = site.products || [];
    const existing = site.products.find((x) => x.id === prod.id);
    try {
      prod.image = data.image?.startsWith("data:") ? saveDataUrl(data.image) : existing?.image || "";
    } catch (e) { return send(res, 400, { error: e.message }); }
    if (existing) { if (existing.image !== prod.image) deleteUpload(existing.image); Object.assign(existing, prod); }
    else site.products.unshift(prod);
    writeJSON(SITE_FILE, site);
    return send(res, 200, site);
  }
  if (p === "/api/admin/produit" && m === "DELETE") {
    const id = url.searchParams.get("id");
    const prod = (site.products || []).find((x) => x.id === id);
    if (prod) deleteUpload(prod.image);
    site.products = (site.products || []).filter((x) => x.id !== id);
    writeJSON(SITE_FILE, site);
    return send(res, 200, site);
  }

  if (p === "/api/admin/commandes" && m === "GET") return send(res, 200, readJSON(ORDERS_FILE, []));
  if (p === "/api/admin/commande" && m === "PUT") {
    const { data } = await readJSONBody(req, 10 * 1024);
    const allowed = ["en attente", "payée", "à payer à la livraison", "expédiée", "livrée", "annulée"];
    if (!allowed.includes(data.status)) return send(res, 400, { error: "Statut invalide" });
    updateOrder(data.id, (o) => (o.status = data.status));
    return send(res, 200, { ok: true });
  }

  return send(res, 404, { error: "Introuvable" });
}

/* ---------- 7. Serveur ---------- */
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, SITE_URL);
    if (url.pathname.startsWith("/api/")) return await api(req, res, url);

    // Fichiers du site (dossier public)
    let file = path.normalize(path.join(PUBLIC, decodeURIComponent(url.pathname)));
    if (!file.startsWith(PUBLIC)) return send(res, 403, "Interdit", "text/plain");
    if (url.pathname === "/" ) file = path.join(PUBLIC, "index.html");
    if (url.pathname === "/admin") file = path.join(PUBLIC, "admin.html");
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, "Page introuvable", "text/plain");
    res.writeHead(200, { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: e.message });
  }
});

if (!fs.existsSync(ORDERS_FILE)) writeJSON(ORDERS_FILE, []);
server.listen(PORT, () => {
  console.log(`\n  ✨ Site en ligne :        ${SITE_URL}`);
  console.log(`  🔐 Espace modérateur :    ${SITE_URL}/admin`);
  if (ADMIN_PASSWORD === "changemoi") console.log("  ⚠️  Change ADMIN_PASSWORD dans config.env !\n");
});
