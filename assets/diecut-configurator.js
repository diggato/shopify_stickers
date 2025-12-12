/* diecut-configurator.js (StickerIt + Probo + OnlinePrinters op.connect) */
(() => {
  const $$ = (root, sel) => Array.from(root.querySelectorAll(sel));
  const fmt2 = (n) => (Number.isFinite(n) ? n.toFixed(2) : "—");

  const parseMoney = (x) => {
    if (x === null || x === undefined) return NaN;
    if (typeof x === "number") return x;
    const s = String(x).trim().replace(",", ".").replace(/[^0-9.-]/g, "");
    const n = parseFloat(s);
    return Number.isFinite(n) ? n : NaN;
  };

  const currencySymbolFromCode = (code, fallback) => {
    const c = String(code || "").toUpperCase();
    if (c === "EUR") return "€";
    if (c === "GBP") return "£";
    if (c === "USD") return "$";
    return fallback || "";
  };

  // StickerIt quote API supports: in | cm | mm
  const unitToApiUnit = (u) => (u === "in" ? "in" : u === "cm" ? "cm" : u === "mm" ? "mm" : "mm");

  const normalizeUrlish = (raw) => {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (/^https?:\/\//i.test(s)) return s;
    if (s.startsWith("//")) return `https:${s}`;
    if (/^www\./i.test(s)) return `https://${s}`;
    return s;
  };

  const getQueryParam = (name) => {
    try {
      return new URLSearchParams(window.location.search).get(name);
    } catch (_) {
      return null;
    }
  };

  // ISO2 -> ISO3 (op.connect pricing expects ISO-3166-1 alpha-3)
  const ISO2_TO_ISO3 = {
    NL: "NLD",
    DE: "DEU",
    BE: "BEL",
    FR: "FRA",
    ES: "ESP",
    IT: "ITA",
    GB: "GBR",
    IE: "IRL",
    US: "USA",
    CA: "CAN",
    AU: "AUS",
    AT: "AUT",
    CH: "CHE",
    DK: "DNK",
    SE: "SWE",
    NO: "NOR",
    FI: "FIN",
    PL: "POL",
    PT: "PRT",
    CZ: "CZE",
    HU: "HUN",
    RO: "ROU",
    BG: "BGR",
    GR: "GRC",
  };

  // NOTE: Probo requires a Web Component. You can self-host it.
  const PROBO_COMPONENT_SRC = "https://cdn.jsdelivr.net/npm/@probo/print-product-component@latest/dist/index.js";
  const loadScriptOnce = (() => {
    const seen = new Set();
    return (src) =>
      new Promise((resolve, reject) => {
        if (seen.has(src)) return resolve();
        const s = document.createElement("script");
        s.src = src;
        s.type = "module";
        s.onload = () => {
          seen.add(src);
          resolve();
        };
        s.onerror = reject;
        document.head.appendChild(s);
      });
  })();

  const debounce = (fn, ms = 250) => {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  };

  // Map UI material identifiers to Sticker it material SKUs
  const MATERIAL_SKU_MAP = {
    'vinyl-holographic': 'holographic',
    'vinyl-glitter': 'glitter',
    'vinyl-mirror-silver': 'mirror-silver',
    'vinyl-mirror-gold': 'mirror-gold',
  };


  class Configurator {
    constructor(root) {
      this.root = root;

      this.proxyBase = root.dataset.proxyBase;
      this.provider = (root.dataset.provider || "stickerit").toLowerCase();
      this.providerCode = (root.dataset.providerCode || "").trim(); // StickerIt: productSku
      this.cartAddUrl = root.dataset.cartAddUrl || "/cart/add.js";
      this.currencySymbol = root.dataset.currencySymbol || "€";
      this.currencyCode = (root.dataset.currencyCode || "").trim().toUpperCase();
      this.shipToCountry = (root.dataset.shipToCountry || "NL").toUpperCase(); // StickerIt expects ISO2
      this.opLandingUrl = root.dataset.opconnectLandingUrl || "";

      // Elements
      this.el = {
        // StickerIt steps
        sizeTiles: root.querySelector("[data-si-sizes]"),
        materialTiles: root.querySelector("[data-si-materials]"),
        shapeTiles: root.querySelector("[data-si-shapes]"),
        formatTiles: root.querySelector("[data-si-formats]"),
        qtyList: root.querySelector("[data-si-qtylist]"),
        customQtyInput: root.querySelector("[data-si-customqty]"),
        sizeW: root.querySelector("[data-si-w]"),
        sizeH: root.querySelector("[data-si-h]"),
        sizeUnit: root.querySelector("[data-si-unit]"),

        // Common
        fileInput: root.querySelector("[data-si-file]"),
        fileName: root.querySelector("[data-si-filename]"),
        cta: root.querySelector("[data-action='add-to-cart']"),
        ctaLabel: root.querySelector("[data-cta-label]"),
        err: root.querySelector("[data-si-error]"),
        sizeErr: root.querySelector("[data-si-size-error]"),
        qtyErr: root.querySelector("[data-si-qty-error]"),
        payload: root.querySelector("[data-si-payload]"),

        // Probo
        proboMount: root.querySelector("[data-probo-mount]"),

        // op.connect
        opconnectMount: root.querySelector("[data-opconnect-mount]"),
        opconnectErr: root.querySelector("[data-opc-err]"),
        opconnectSizeText: root.querySelector("[data-opc-current-size]"),
        opconnectSizeChangeLink: root.querySelector("[data-opc-change-size]"),
        opconnectSizeMapEl: root.querySelector("[data-opconnect-size-map]"),
      };

      this.steps = {
        size: root.querySelector("[data-step='size']"),
        material: root.querySelector("[data-step='material']"),
        shape: root.querySelector("[data-step='shape']"),
        format: root.querySelector("[data-step='format']"),
        options: root.querySelector("[data-step='options']"),
        qty: root.querySelector("[data-step='qty']"),
        artwork: root.querySelector("[data-step='artwork']"),
      };

      this.qtyRows = $$((this.el.qtyList || root), "[data-si-qty]");

      this.state = {
        // Common
        qty: null,
        customQty: null,
        file: null,
        artworkSkipped: false,

        // StickerIt
        size: null, // {w,h,unit}
        material: null, // materialSku
        shape: null, // UI selection
        format: null, // UI selection
        lastQuoteByQty: {},

        // Probo
        proboPayload: null,
        proboPrice: null,

        // op.connect
        opconnect: {
          // resolved per ?size=... OR provider_code fallback
          sizeKey: null,
          sizeLabel: null,
          articleNumber: null,
          deepLinkBase: null,

          // setparent pieces
          parentToken: null, // e.g. "NEO"
          delimiter: "...", // usually "..."
          language: null,

          // API-driven variations + selections
          variations: [],
          selectionsByParam: {},
          lastOptionsQty: null,
          lastPricingByQty: {},
          lastError: null,
        },
      };

      this.dbg = (...args) => console.log("[DIECUT]", ...args);

      // Step order + required steps
      if (this.provider === "probo") {
        this.order = ["options", "artwork"];
        this.required = ["options"];
      } else if (this.provider === "opconnect") {
        // IMPORTANT: qty first, then options; artwork optional
        this.order = ["qty", "options", "artwork"];
        this.required = ["qty", "options"];
      } else {
        this.order = ["size", "material", "shape", "format", "qty", "artwork"];
        this.required = ["size", "material", "shape", "format", "qty"];
      }

      this.bind();

      // Enable first step
      this.order.forEach((k) => this.setEnabled(k, k === this.order[0]));
      this.open(this.order[0]);

      // Provider init
      if (this.provider === "stickerit") {
        this.initStickerit().catch((e) => this.showError(e));
      } else if (this.provider === "probo") {
        this.initProbo().catch((e) => this.showError(e));
      } else if (this.provider === "opconnect") {
        this.initOpconnect().catch((e) => this.showError(e));
      }

      this.updateCTA();
      this.updatePayload();
    }

    bind() {
      const scheduleQuote = debounce(() => {
        if (this.provider === "stickerit") this.updateStickeritQuotes();
        if (this.provider === "opconnect") this.updateOpconnectQuotes();
      }, 350);

      // StickerIt size changes (quotes update after confirm; we keep your existing confirm flow)
      if (this.el.sizeW) this.el.sizeW.addEventListener("input", scheduleQuote);
      if (this.el.sizeH) this.el.sizeH.addEventListener("input", scheduleQuote);
      if (this.el.sizeUnit) this.el.sizeUnit.addEventListener("change", scheduleQuote);

      this.root.addEventListener("click", (e) => {
        const action = e.target.closest("[data-action]");
        if (action) {
          const a = action.dataset.action;
          if (a === "confirm-size") this.confirmSize();
          if (a === "confirm-custom-qty") this.confirmCustomQty();
          if (a === "skip-artwork") this.skipArtwork();
          if (a === "add-to-cart") this.addToCart();
          return;
        }

        // StickerIt tile selections
        const opt = e.target.closest("[data-si-select]");
        if (opt) return this.select(opt.dataset.step, opt.dataset.value, opt);

        // Quantity row
        const q = e.target.closest("[data-si-qty]");
        if (q) return this.selectQty(parseInt(q.dataset.siQty, 10), q);

        // op.connect option button
        const opc = e.target.closest("[data-opc-select]");
        if (opc) return this.selectOpconnectOption(opc);
      });

      this.root.addEventListener("change", (e) => {
        // op.connect <select>
        const sel = e.target.closest("[data-opc-select-field]");
        if (sel) return this.selectOpconnectSelect(sel);

        // Artwork upload
        if (e.target === this.el.fileInput) {
          const file = e.target.files && e.target.files[0];
          if (file) this.setArtwork(file);
        }
      });
    }

    setEnabled(step, on) {
      const d = this.steps[step];
      if (!d) return;
      d.toggleAttribute("data-disabled", !on);
      const sum = d.querySelector("summary");
      if (sum) sum.setAttribute("aria-disabled", on ? "false" : "true");
      if (!on) d.removeAttribute("data-complete");
    }

    setComplete(step, on) {
      const d = this.steps[step];
      if (!d) return;
      d.toggleAttribute("data-complete", !!on);
    }

    open(step) {
      const d = this.steps[step];
      if (!d) return;
      d.open = true;
      d.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    showError(err) {
      console.error(err);
      const msg = err?.message || String(err);
      if (this.el.err) {
        this.el.err.textContent = msg;
        this.el.err.hidden = false;
      } else {
        alert(msg);
      }
    }

    /* ---------------- Artwork (optional) ---------------- */
    skipArtwork() {
      this.state.artworkSkipped = true;
      this.state.file = null;
      if (this.el.fileName) this.el.fileName.textContent = "Upload later";
      this.setComplete("artwork", true); // purely UI
      this.updateCTA();
      this.updatePayload();
    }

    setArtwork(file) {
      this.state.file = file;
      this.state.artworkSkipped = false;
      if (this.el.fileName) this.el.fileName.textContent = file.name;
      this.setComplete("artwork", true); // UI only (optional step)
      this.updateCTA();
      this.updatePayload();
    }

    /* ---------------- StickerIt selection flow ---------------- */
    select(step, value, el) {
      if (this.provider !== "stickerit") return;

      $$((this.root), `[data-step='${step}'] [data-si-select]`).forEach((b) => b.classList.remove("is-selected"));
      el.classList.add("is-selected");

      this.state[step] = value;
      this.setComplete(step, true);

      const idx = this.order.indexOf(step);
      if (idx >= 0 && idx < this.order.length - 1) {
        const next = this.order[idx + 1];
        this.setEnabled(next, true);
        this.open(next);
      }

      // StickerIt: refresh quotes whenever a selection changes (material/shape/format)
      this.updateCTA();
      this.updatePayload();
      this.updateStickeritQuotes().catch((e) => this.showError(e));
    }

    confirmSize() {
      if (this.provider !== "stickerit") return;

      const w = parseFloat(this.el.sizeW?.value || "");
      const h = parseFloat(this.el.sizeH?.value || "");
      const unit = this.el.sizeUnit?.value || "cm";

      if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
        if (this.el.sizeErr) {
          this.el.sizeErr.textContent = "Enter valid width/height.";
          this.el.sizeErr.hidden = false;
        }
        return;
      }
      if (this.el.sizeErr) this.el.sizeErr.hidden = true;

      this.state.size = { w, h, unit };
      this.setComplete("size", true);
      this.setEnabled("material", true);
      this.open("material");

      this.updateCTA();
      this.updatePayload();
      this.updateStickeritQuotes().catch((e) => this.showError(e));
    }

    /* ---------------- Quantity (all providers) ---------------- */
    selectQty(qty, el) {
      if (!Number.isFinite(qty) || qty <= 0) return;

      this.state.qty = qty;
      this.state.customQty = null;
      if (this.el.customQtyInput) this.el.customQtyInput.value = "";

      this.qtyRows.forEach((r) => r.classList.remove("is-selected"));
      if (el) el.classList.add("is-selected");

      this.setComplete("qty", true);

      if (this.provider === "opconnect") {
        // qty FIRST -> enable options, then fetch options for qty
        this.setEnabled("options", true);
        this.open("options");
        this.opconnectFetchOptionsForQty(qty).catch((e) => this.showOpconnectError(e));
      } else {
        // StickerIt + Probo: unlock artwork step (optional)
        this.setEnabled("artwork", true);
        this.open("artwork");

        // StickerIt: ensure selected qty has a quote (covers fast-click before list finishes)
        if (this.provider === "stickerit" && !this.state.lastQuoteByQty[String(qty)]) {
          this.stickeritQuoteForQty(qty)
            .then((q) => {
              if (!q) return;
              this.state.lastQuoteByQty[String(qty)] = q;
              this.updateCTA();
              this.updatePayload();
            })
            .catch((e) => this.showError(e));
        }
      }

      this.updateCTA();
      this.updatePayload();
    }

    confirmCustomQty() {
      const v = parseInt(this.el.customQtyInput?.value || "", 10);
      if (!Number.isFinite(v) || v <= 0) {
        if (this.el.qtyErr) {
          this.el.qtyErr.textContent = "Enter a valid quantity.";
          this.el.qtyErr.hidden = false;
        }
        return;
      }
      if (this.el.qtyErr) this.el.qtyErr.hidden = true;

      this.state.qty = v;
      this.state.customQty = v;

      this.qtyRows.forEach((r) => r.classList.remove("is-selected"));
      this.setComplete("qty", true);

      if (this.provider === "opconnect") {
        this.setEnabled("options", true);
        this.open("options");
        this.opconnectFetchOptionsForQty(v).catch((e) => this.showOpconnectError(e));
      } else {
        this.setEnabled("artwork", true);
        this.open("artwork");

        // StickerIt: fetch quote for custom qty (not in the preset list)
        if (this.provider === "stickerit") {
          this.stickeritQuoteForQty(v)
            .then((q) => {
              if (!q) return;
              this.state.lastQuoteByQty[String(v)] = q;
              this.updateCTA();
              this.updatePayload();
            })
            .catch((e) => this.showError(e));
        }
      }

      this.updateCTA();
      this.updatePayload();
    }

    /* ---------------- StickerIt API (matches provided /v1/quote spec) ---------------- */
    async initStickerit() {
      if (!this.proxyBase) throw new Error("Missing data-proxy-base");
      if (!this.providerCode) throw new Error("Missing StickerIt productSku in provider code.");

      // Treat providerCode as productSku (example: STICKER-CUSTOM-DIE)
      this.stickeritProductSku = this.providerCode;
    }

    stickeritCurrencyCode() {
      const c = String(this.currencyCode || "").toUpperCase();
      if (c === "EUR" || c === "GBP" || c === "USD") return c;

      // Fallback based on symbol (only if currencyCode not provided)
      const sym = String(this.currencySymbol || "");
      if (sym === "€") return "EUR";
      if (sym === "£") return "GBP";
      if (sym === "$") return "USD";
      return "EUR";
    }

    currentStickeritQuoteParams(qty) {
      if (!Number.isFinite(qty) || qty <= 0) return null;
      if (!this.state.size || !this.state.material) return null;

      const sku = MATERIAL_SKU_MAP[this.state.material] || this.state.material;

      return {
        productSku: String(this.stickeritProductSku || ""),
        materialSku: sku,
        w: String(this.state.size.w),
        h: String(this.state.size.h),
        u: unitToApiUnit(this.state.size.unit),
        qty: String(qty),
        currencyCode: this.stickeritCurrencyCode(),
        shipToCountryCode: this.shipToCountry, // ISO2
      };
    }

    async stickeritQuoteForQty(qty) {
      if (this.provider !== "stickerit") return null;
      const paramsObj = this.currentStickeritQuoteParams(qty);
      if (!paramsObj) return null;

      const params = new URLSearchParams(paramsObj);
      const url = `${this.proxyBase}/stickers/quote?${params.toString()}`;

      const r = await fetch(url, { headers: { Accept: "application/json" } });
      const json = await r.json().catch(() => ({}));

      if (!r.ok) {
        const msg = json?.error || json?.message || `StickerIt quote failed (${r.status})`;
        throw new Error(msg);
      }

      return json;
    }

    async updateStickeritQuotes() {
      if (this.provider !== "stickerit") return;
      if (!this.state.size || !this.state.material) return;

      const runId = (this._quoteRunId = (this._quoteRunId || 0) + 1);

      const tasks = this.qtyRows.map(async (row) => {
        const qty = parseInt(row.dataset.siQty, 10);
        if (!Number.isFinite(qty) || qty <= 0) return;

        row.classList.add("is-loading");
        try {
          const q = await this.stickeritQuoteForQty(qty);
          if (runId !== this._quoteRunId) return;
          if (!q) return;

          this.state.lastQuoteByQty[String(qty)] = q;

          // Use priceIncTax (your API response field; “Prices include tax”)
          const total = parseMoney(q?.priceIncTax ?? q?.priceExTax);
          const code = q?.currencyCode || this.stickeritCurrencyCode();
          const sym = currencySymbolFromCode(code, this.currencySymbol);

          const priceEl = row.querySelector("[data-si-qtyprice]");
          if (priceEl) priceEl.textContent = Number.isFinite(total) ? `${sym}${fmt2(total)}` : "—";

          const unitEl = row.querySelector("[data-si-qtyunit]");
          if (unitEl) {
            unitEl.textContent = Number.isFinite(total) ? `${sym}${fmt2(total / qty)}/unit` : "—/unit";
          }
        } finally {
          row.classList.remove("is-loading");
        }
      });

      await Promise.allSettled(tasks);
      this.updateCTA();
      this.updatePayload();
    }

    /* ---------------- op.connect (OnlinePrinters) ---------------- */
    clearOpconnectError() {
      this.state.opconnect.lastError = null;
      if (this.el.opconnectErr) {
        this.el.opconnectErr.textContent = "";
        this.el.opconnectErr.hidden = true;
      }
    }

    showOpconnectError(err) {
      console.error(err);
      const msg = err?.message || String(err);
      this.state.opconnect.lastError = msg;
      if (this.el.opconnectErr) {
        this.el.opconnectErr.textContent = msg;
        this.el.opconnectErr.hidden = false;
      } else {
        this.showError(err);
      }
      this.updatePayload();
    }

    opconnectCountryIso3() {
      const c = (this.shipToCountry || "").toUpperCase();
      if (c.length === 3) return c;
      return ISO2_TO_ISO3[c] || c;
    }

    async opconnectGetJson(path, accept = "application/json") {
      if (!this.proxyBase) throw new Error("Missing data-proxy-base");
      const url = `${this.proxyBase}/opconnect${path.startsWith("/") ? path : `/${path}`}`;
      const r = await fetch(url, { headers: { Accept: accept } });

      const text = await r.text();
      let json = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch (_) {
        json = { raw: text };
      }

      if (!r.ok) {
        const detail = json?.detail || json?.message || json?.error || text || `HTTP ${r.status}`;
        throw new Error(`op.connect: ${detail}`);
      }
      return json;
    }

    parseOpconnectSizeMap() {
      const el = this.el.opconnectSizeMapEl;
      if (!el) return null;

      const raw = String(el.textContent || "").trim();
      if (!raw) return null;

      try {
        const map = JSON.parse(raw);

        // Normalize sizes into an object keyed by sizeKey/articleNumber
        let sizes = map?.sizes ?? null;

        if (Array.isArray(sizes)) {
          const obj = {};
          for (const it of sizes) {
            const key = String(it?.key || it?.articleNumber || "").trim().toUpperCase();
            if (!key) continue;
            obj[key] = it;
          }
          sizes = obj;
        }

        if (sizes && typeof sizes === "object") {
          const norm = {};
          for (const [k, v] of Object.entries(sizes)) {
            norm[String(k).trim().toUpperCase()] = v;
          }
          map.sizes = norm;
        }

        return map;
      } catch (e) {
        throw new Error("op.connect: Invalid size map JSON in section setting.");
      }
    }

    resolveOpconnectConfigFromQuery() {
      const map = this.parseOpconnectSizeMap();
      if (!map) return null;

      const requested = String(getQueryParam("size") || "").trim().toUpperCase();
      const sizes = map.sizes || {};
      const fallbackKey = String(map.defaultSize || "").trim().toUpperCase();

      const key = (requested && sizes[requested] ? requested : fallbackKey && sizes[fallbackKey] ? fallbackKey : requested) || "";
      const entry = sizes[key];

      if (!key || !entry) {
        // Hard fail: we must know deepLinkBase to price
        throw new Error("Select a size first (missing/unknown ?size=).");
      }

      const deepLinkBase = normalizeUrlish(entry.deepLinkBase || entry.deepLink || entry.url || "");
      if (!deepLinkBase) throw new Error(`Size ${key}: missing deepLinkBase in size map.`);

      const parentToken = String(entry.parentToken || map.parentToken || "NEO").trim();
      const delimiter = String(entry.delimiter || map.delimiter || "...").trim() || "...";
      const landingUrl = String(map.landingUrl || this.opLandingUrl || "").trim();

      const label = String(entry.label || key).trim();
      const dims = String(entry.dimensions || "").trim();
      const labelFull = dims ? `${label} (${dims})` : label;

      return {
        sizeKey: key,
        sizeLabel: labelFull,
        articleNumber: String(entry.articleNumber || key).trim(),
        deepLinkBase,
        parentToken,
        delimiter,
        landingUrl,
      };
    }

    updateOpconnectSizeUI() {
      if (this.el.opconnectSizeText) {
        this.el.opconnectSizeText.textContent = this.state.opconnect.sizeLabel || this.state.opconnect.sizeKey || "—";
      }
      const url = this.state.opconnect.landingUrl || this.opLandingUrl;
      if (this.el.opconnectSizeChangeLink && url) {
        this.el.opconnectSizeChangeLink.setAttribute("href", url);
      }
    }

    opconnectSetparentValue(qty) {
      const a = String(this.state.opconnect.articleNumber || "").trim();
      const token = String(this.state.opconnect.parentToken || "").trim();
      const delimiter = String(this.state.opconnect.delimiter || "...").trim() || "...";
      if (!a) throw new Error("op.connect: Missing articleNumber (size not resolved).");
      if (!qty) throw new Error("op.connect: Missing qty for depvar_index_setparent.");
      if (!token) throw new Error("op.connect: Missing parentToken for depvar_index_setparent.");

      // Pattern: <ARTICLE><ARTICLE.TOKEN...QTY>
      return `<${a}><${a}.${token}${delimiter}${qty}>`;
    }

    opconnectBuildDeepLink(qty) {
      const base = this.state.opconnect.deepLinkBase;
      if (!base) throw new Error("op.connect: Missing deepLinkBase for selected size.");

      let u;
      try {
        u = new URL(base);
      } catch (_) {
        throw new Error("op.connect: deepLinkBase must be a full URL (https://...).");
      }

      // REQUIRED: depvar_index_setparent (drives quantity + base variant)
      u.searchParams.set("depvar_index_setparent", this.opconnectSetparentValue(qty));

      // Apply chosen options from article_options response
      for (const sel of Object.values(this.state.opconnect.selectionsByParam)) {
        if (!sel?.urlParameter) continue;
        u.searchParams.set(sel.urlParameter, sel.value);
      }

      // IMPORTANT: do NOT add &quantity=... (working deep links don’t include it)
      return u.toString();
    }

    opconnectPruneSelectionsToCurrentVariations() {
      const vars = this.state.opconnect.variations || [];
      const selections = this.state.opconnect.selectionsByParam || {};

      const validParams = new Set();
      for (const v of vars) {
        const opts = Array.isArray(v?.options) ? v.options : [];
        if (!opts.length) continue;

        const param = opts[0]?.urlParameter;
        if (!param) continue;

        validParams.add(param);

        const sel = selections[param];
        if (sel && !opts.some((o) => o?.value === sel.value)) {
          delete selections[param];
        }
      }

      for (const p of Object.keys(selections)) {
        if (!validParams.has(p)) delete selections[p];
      }
    }

    opconnectIsOptionsComplete() {
      const vars = this.state.opconnect.variations || [];
      const selections = this.state.opconnect.selectionsByParam || {};
      if (!vars.length) return true;

      for (const v of vars) {
        const opts = Array.isArray(v?.options) ? v.options : [];
        if (!opts.length) continue;

        const param = opts[0]?.urlParameter;
        if (!param) continue;

        const sel = selections[param];
        if (!sel) return false;
        if (!opts.some((o) => o?.value === sel.value)) return false;
      }
      return true;
    }

    renderOpconnectOptions() {
      const mount = this.el.opconnectMount;
      if (!mount) return;

      const vars = this.state.opconnect.variations || [];
      if (!vars.length) {
        mount.innerHTML = `<div class="si-muted">No configurable options returned for this article.</div>`;
        return;
      }

      const selections = this.state.opconnect.selectionsByParam;

      const groupsHtml = vars
        .map((v, idx) => {
          const opts = v.options || [];
          if (!opts.length) return "";

          const param = opts[0].urlParameter;
          const picked = selections[param]?.optionName || "";

          if (opts.length > 7) {
            const optionsHtml =
              `<option value="">Choose…</option>` +
              opts
                .map((o) => {
                  const selected = selections[param]?.value === o.value ? ` selected` : "";
                  return `<option value="${escapeHtmlAttr(o.value)}"${selected}>${escapeHtml(o.name)}</option>`;
                })
                .join("");

            return `
              <div class="si-opc-group" data-opc-group="${escapeHtmlAttr(param)}">
                <div class="si-opc-group__head">
                  <div class="si-opc-group__label">${escapeHtml(v.name || `Option ${idx + 1}`)}</div>
                  <div class="si-opc-group__picked">${picked ? `Selected: ${escapeHtml(picked)}` : "Required"}</div>
                </div>
                <select class="si-opc-select" data-opc-select-field data-opc-param="${escapeHtmlAttr(param)}" data-opc-groupname="${escapeHtmlAttr(
              v.name || ""
            )}">
                  ${optionsHtml}
                </select>
              </div>
            `;
          }

          const buttons = opts
            .map((o) => {
              const isSel = selections[param]?.value === o.value;
              return `
                <button
                  type="button"
                  class="si-opc-choice ${isSel ? "is-selected" : ""}"
                  data-opc-select
                  data-opc-param="${escapeHtmlAttr(o.urlParameter)}"
                  data-opc-value="${escapeHtmlAttr(o.value)}"
                  data-opc-label="${escapeHtmlAttr(o.name)}"
                  data-opc-groupname="${escapeHtmlAttr(v.name || "")}"
                >${escapeHtml(o.name)}</button>
              `;
            })
            .join("");

          return `
            <div class="si-opc-group" data-opc-group="${escapeHtmlAttr(param)}">
              <div class="si-opc-group__head">
                <div class="si-opc-group__label">${escapeHtml(v.name || `Option ${idx + 1}`)}</div>
                <div class="si-opc-group__picked">${picked ? `Selected: ${escapeHtml(picked)}` : "Required"}</div>
              </div>
              <div class="si-opc-choices">${buttons}</div>
            </div>
          `;
        })
        .join("");

      mount.innerHTML = `<div class="si-opc-groups">${groupsHtml}</div>`;
    }

    updateOpconnectOptionsCompletion() {
      const ok = this.opconnectIsOptionsComplete();
      this.setComplete("options", ok);

      // enable artwork step once required stuff done (still optional)
      const qtyOk = this.steps.qty?.hasAttribute("data-complete");
      if (qtyOk) this.setEnabled("artwork", true);

      this.updateCTA();
      this.updatePayload();

      // Once options are complete, price can be fetched
      if (ok && qtyOk) {
        this.updateOpconnectSelectedQtyPrice(this.state.qty).catch(() => {});
        this.updateOpconnectQuotes().catch(() => {});
      }
    }

    selectOpconnectOption(btn) {
      this.clearOpconnectError();

      const param = btn.dataset.opcParam;
      const value = btn.dataset.opcValue;
      const label = btn.dataset.opcLabel;
      const groupName = btn.dataset.opcGroupname || "";

      if (!param || !value) return;

      this.state.opconnect.lastPricingByQty = {};

      this.state.opconnect.selectionsByParam[param] = {
        urlParameter: param,
        value,
        optionName: label || value,
        groupName,
      };

      const group = btn.closest("[data-opc-group]");
      if (group) $$((group), "[data-opc-select]").forEach((b) => b.classList.remove("is-selected"));
      btn.classList.add("is-selected");

      const pickedEl = group?.querySelector(".si-opc-group__picked");
      if (pickedEl) pickedEl.textContent = `Selected: ${label || value}`;

      this.updateOpconnectOptionsCompletion();
    }

    selectOpconnectSelect(selectEl) {
      this.clearOpconnectError();

      const param = selectEl.dataset.opcParam;
      const groupName = selectEl.dataset.opcGroupname || "";
      const value = selectEl.value;

      if (!param) return;

      this.state.opconnect.lastPricingByQty = {};

      if (!value) {
        delete this.state.opconnect.selectionsByParam[param];
        this.updateOpconnectOptionsCompletion();
        return;
      }

      const optionName = selectEl.options[selectEl.selectedIndex]?.textContent || value;

      this.state.opconnect.selectionsByParam[param] = {
        urlParameter: param,
        value,
        optionName,
        groupName,
      };

      const group = selectEl.closest("[data-opc-group]");
      const pickedEl = group?.querySelector(".si-opc-group__picked");
      if (pickedEl) pickedEl.textContent = `Selected: ${optionName}`;

      this.updateOpconnectOptionsCompletion();
    }

    async initOpconnect() {
      if (!this.el.opconnectMount) throw new Error("op.connect: Missing [data-opconnect-mount] container.");
      if (this.el.opconnectErr) this.el.opconnectErr.hidden = true;

      // Resolve size -> articleNumber + deepLinkBase (+ parentToken)
      const cfg = this.resolveOpconnectConfigFromQuery();
      this.state.opconnect.sizeKey = cfg.sizeKey;
      this.state.opconnect.sizeLabel = cfg.sizeLabel;
      this.state.opconnect.articleNumber = cfg.articleNumber;
      this.state.opconnect.deepLinkBase = cfg.deepLinkBase;
      this.state.opconnect.parentToken = cfg.parentToken;
      this.state.opconnect.delimiter = cfg.delimiter;
      this.state.opconnect.landingUrl = cfg.landingUrl;

      this.updateOpconnectSizeUI();

      // Initial qty: query param ?qty=..., else first button
      let initialQty = parseInt(getQueryParam("qty") || "", 10);
      if (!Number.isFinite(initialQty) || initialQty <= 0) {
        initialQty = this.qtyRows.length ? parseInt(this.qtyRows[0].dataset.siQty, 10) : 0;
      }
      if (!Number.isFinite(initialQty) || initialQty <= 0) {
        throw new Error("op.connect: No quantity buttons found.");
      }

      // Select + mark complete
      this.state.qty = initialQty;
      this.qtyRows.forEach((r) => r.classList.remove("is-selected"));
      const match = this.qtyRows.find((r) => parseInt(r.dataset.siQty, 10) === initialQty) || this.qtyRows[0];
      match.classList.add("is-selected");
      this.setComplete("qty", true);

      // Enable options (qty-first flow)
      this.setEnabled("options", true);

      await this.opconnectFetchOptionsForQty(initialQty);
      this.open("options");

      this.updateCTA();
      this.updatePayload();
    }

    async opconnectFetchOptionsForQty(qty) {
      if (!qty) return;

      this.clearOpconnectError();
      this.state.opconnect.lastPricingByQty = {};

      const params = new URLSearchParams({
        articleNumber: String(this.state.opconnect.articleNumber),
        quantity: String(qty),
      });

      try {
        const json = await this.opconnectGetJson(`/article_options?${params.toString()}`, "application/json");
        this.state.opconnect.language = json.language || null;
        this.state.opconnect.variations = Array.isArray(json.variations) ? json.variations : [];
        this.state.opconnect.lastOptionsQty = qty;

        // Double-confirm selections against API response
        this.opconnectPruneSelectionsToCurrentVariations();

        // Auto-select single-option variations
        for (const v of this.state.opconnect.variations) {
          const opts = v?.options || [];
          if (opts.length === 1 && opts[0]?.urlParameter) {
            const p = opts[0].urlParameter;
            if (!this.state.opconnect.selectionsByParam[p]) {
              this.state.opconnect.selectionsByParam[p] = {
                urlParameter: p,
                value: opts[0].value,
                optionName: opts[0].name,
                groupName: v.name || "",
              };
            }
          }
        }

        this.renderOpconnectOptions();
        this.updateOpconnectOptionsCompletion();
      } catch (e) {
        this.showOpconnectError(e);
        if (this.el.opconnectMount) this.el.opconnectMount.innerHTML = `<div class="si-errorbox">Failed to load options.</div>`;
      }
    }

    opconnectExtractPricingSummary(resp) {
      const totalObj = resp?.total || {};
      const total = totalObj?.total || totalObj?.gross || null;

      const totalAmount = parseMoney(total?.amount ?? total?.value ?? resp?.totalAmount ?? resp?.total?.amount);
      const currency = total?.currency || totalObj?.currency || resp?.currency || "EUR";

      const netAmount = parseMoney(totalObj?.net?.amount);
      const vatAmount = parseMoney(totalObj?.vat?.amount);
      const vatRate = totalObj?.vatRate ?? null;

      const shippingCosts = Array.isArray(resp?.shippingCosts) ? resp.shippingCosts : [];
      return { totalAmount, currency, netAmount, vatAmount, vatRate, shippingCosts };
    }

    async opconnectPricingForQty(qty) {
      const country = this.opconnectCountryIso3();
      const deepLink = this.opconnectBuildDeepLink(qty);

      const params = new URLSearchParams({
        country: String(country),
        articleDeepLink: deepLink,
      });

      const resp = await this.opconnectGetJson(`/pricing?${params.toString()}`, "application/json");
      return this.opconnectExtractPricingSummary(resp);
    }

    async updateOpconnectSelectedQtyPrice(qty) {
      if (this.provider !== "opconnect") return;
      if (!qty) return;
      if (!this.opconnectIsOptionsComplete()) return;

      try {
        const summary = await this.opconnectPricingForQty(qty);
        this.state.opconnect.lastPricingByQty[String(qty)] = summary;
        this.updateCTA();
        this.updatePayload();
      } catch (e) {
        this.showOpconnectError(e);
      }
    }

    async updateOpconnectQuotes() {
      if (this.provider !== "opconnect") return;
      if (!this.opconnectIsOptionsComplete()) return;
      if (!this.state.qty) return;

      const runId = (this._opcQuoteRunId = (this._opcQuoteRunId || 0) + 1);

      const tasks = this.qtyRows.map(async (row) => {
        const qty = parseInt(row.dataset.siQty, 10);
        if (!Number.isFinite(qty)) return;

        row.classList.add("is-loading");
        try {
          const summary = await this.opconnectPricingForQty(qty);
          if (runId !== this._opcQuoteRunId) return;

          this.state.opconnect.lastPricingByQty[String(qty)] = summary;

          const sym = currencySymbolFromCode(summary.currency, this.currencySymbol);
          const priceEl = row.querySelector("[data-si-qtyprice]");
          if (priceEl && Number.isFinite(summary.totalAmount)) {
            priceEl.textContent = `${sym}${fmt2(summary.totalAmount)}`;
          }
        } catch (e) {
          if (runId !== this._opcQuoteRunId) return;
          this.showOpconnectError(e);
        } finally {
          row.classList.remove("is-loading");
        }
      });

      await Promise.allSettled(tasks);
      this.updateCTA();
      this.updatePayload();
    }

    /* ---------------- Add to cart ---------------- */
    isComplete() {
      return this.required.every((k) => this.steps[k]?.hasAttribute("data-complete"));
    }

    updateCTA() {
      const ok = this.isComplete();
      if (this.el.cta) this.el.cta.disabled = !ok;

      let label = ok ? "Add to cart" : "Complete the steps";

      if (ok && this.provider === "stickerit") {
        const q = this.state.lastQuoteByQty[String(this.state.qty)];
        const total = parseMoney(q?.priceIncTax ?? q?.priceExTax ?? q?.data?.total_price);
        if (Number.isFinite(total)) {
          const sym = currencySymbolFromCode(q?.currencyCode, this.currencySymbol);
          label = `Add to cart — ${sym}${fmt2(total)}`;
        } else {
          label = "Add to cart — price loading…";
        }
      }

      if (ok && this.provider === "probo") {
        const total = parseMoney(this.state.proboPrice?.total_price);
        if (Number.isFinite(total)) label = `Add to cart — ${this.currencySymbol}${fmt2(total)}`;
      }

      if (ok && this.provider === "opconnect") {
        const s = this.state.opconnect.lastPricingByQty[String(this.state.qty)];
        if (s && Number.isFinite(s.totalAmount)) {
          const sym = currencySymbolFromCode(s.currency, this.currencySymbol);
          label = `Add to cart — ${sym}${fmt2(s.totalAmount)}`;
        } else {
          label = "Add to cart — price loading…";
        }
      }

      if (this.el.ctaLabel) this.el.ctaLabel.textContent = label;
    }

    updatePayload() {
      if (!this.el.payload) return;

      const data = {
        provider: this.provider,
        providerCode: this.providerCode,
        state: {
          qty: this.state.qty,
          file: this.state.file ? { name: this.state.file.name, size: this.state.file.size } : null,
          artworkSkipped: this.state.artworkSkipped,
          size: this.state.size,
          material: this.state.material,
          shape: this.state.shape,
          format: this.state.format,
        },
      };

      if (this.provider === "probo") {
        data.probo = { payload: this.state.proboPayload, price: this.state.proboPrice };
      }

      if (this.provider === "opconnect") {
        data.opconnect = {
          sizeKey: this.state.opconnect.sizeKey,
          sizeLabel: this.state.opconnect.sizeLabel,
          articleNumber: this.state.opconnect.articleNumber,
          deepLinkBase: this.state.opconnect.deepLinkBase,
          parentToken: this.state.opconnect.parentToken,
          delimiter: this.state.opconnect.delimiter,
          lastOptionsQty: this.state.opconnect.lastOptionsQty,
          language: this.state.opconnect.language,
          selectionsByParam: this.state.opconnect.selectionsByParam,
          lastPricingByQty: this.state.opconnect.lastPricingByQty,
          lastError: this.state.opconnect.lastError,
        };
      }

      this.el.payload.textContent = JSON.stringify(data, null, 2);
    }

    sanitizeLineItemProperties(props) {
      const out = {};
      for (const [k, v] of Object.entries(props || {})) {
        const key = String(k || "").slice(0, 255);
        const val = String(v ?? "").slice(0, 255);
        if (key && val) out[key] = val;
      }
      return out;
    }

    async addToCart() {
      if (!this.isComplete()) return;

      const properties = {};

      if (this.provider === "stickerit") {
        properties["Provider"] = "StickerIt";
        properties["StickerIt productSku"] = this.providerCode;

        properties["Material"] = this.state.material; // materialSku
        properties["Shape"] = this.state.shape;
        properties["Format"] = this.state.format;
        properties["Size"] = `${this.state.size.w}×${this.state.size.h} ${this.state.size.unit}`;
        properties["Qty"] = String(this.state.qty);

        const q = this.state.lastQuoteByQty[String(this.state.qty)];
        if (q?.currencyCode) properties["StickerIt currency"] = String(q.currencyCode);
        if (q?.priceIncTax != null) properties["StickerIt quoted total inc tax"] = String(q.priceIncTax);
      }

      if (this.provider === "probo") {
        properties["Provider"] = "Probo";
        properties["Probo articleCode"] = this.providerCode;
        properties["Qty"] = String(this.state.qty || 1);
        if (this.state.proboPrice?.total_price) properties["Probo quoted total"] = String(this.state.proboPrice.total_price);
      }

      if (this.provider === "opconnect") {
        properties["Provider"] = "op.connect";
        properties["OP size"] = this.state.opconnect.sizeLabel || this.state.opconnect.sizeKey || "";
        properties["OP articleNumber"] = this.state.opconnect.articleNumber;
        properties["Qty"] = String(this.state.qty);

        for (const sel of Object.values(this.state.opconnect.selectionsByParam)) {
          if (!sel?.groupName || !sel?.optionName) continue;
          properties[`OP ${sel.groupName}`] = sel.optionName;
        }

        const pricing = this.state.opconnect.lastPricingByQty[String(this.state.qty)];
        if (pricing && Number.isFinite(pricing.totalAmount)) {
          properties["OP currency"] = pricing.currency || "EUR";
          properties["OP total"] = String(pricing.totalAmount);
        }

        try {
          properties["_op_deeplink"] = this.opconnectBuildDeepLink(this.state.qty);
        } catch (_) {}
      }

      // Artwork optional
      if (this.state.file) {
        properties["Artwork"] = "Uploaded";
        properties["Artwork file"] = this.state.file.name;
      } else {
        properties["Artwork"] = "Upload later";
      }

      const body = {
        id: this.root.dataset.variantId,
        quantity: 1,
        properties: this.sanitizeLineItemProperties(properties),
      };

      this.el.cta.disabled = true;
      try {
        const r = await fetch(this.cartAddUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(body),
        });
        if (!r.ok) throw new Error(`Cart add failed (${r.status})`);
        window.location.href = "/cart";
      } catch (e) {
        this.showError(e);
      } finally {
        this.updateCTA();
      }
    }

    /* ---------------- Probo ---------------- */
    async initProbo() {
      if (!this.proxyBase) throw new Error("Missing data-proxy-base");
      if (!this.providerCode) throw new Error("Missing Probo articleCode in provider code.");
      if (!this.el.proboMount) throw new Error("Missing [data-probo-mount] container.");

      await loadScriptOnce(PROBO_COMPONENT_SRC);

      const comp = document.createElement("print-product-component");
      comp.setAttribute("article-code", this.providerCode);
      comp.setAttribute("api-base", `${this.proxyBase}/probo`);
      this.el.proboMount.appendChild(comp);

      comp.addEventListener("change", (ev) => this.handleProboChange(ev.detail));

      // options is required; artwork optional
      this.setEnabled("artwork", true);
    }

    handleProboChange(payload) {
      this.state.proboPayload = payload;
      this.setComplete("options", true);
      this.updateCTA();
      this.updatePayload();
      this.proboPrice(payload).catch((e) => this.showError(e));
    }

    async proboPrice(payload) {
      const r = await fetch(`${this.proxyBase}/probo/api/price`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(json?.detail || `Probo price failed (${r.status})`);
      this.state.proboPrice = json;
      this.updateCTA();
      this.updatePayload();
    }
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }
  function escapeHtmlAttr(s) {
    return escapeHtml(s).replaceAll("`", "&#96;");
  }

  function initDiecutConfigurator() {
    $$((document), "[data-diecut-configurator]").forEach((root) => {
      try {
        new Configurator(root);
      } catch (e) {
        console.error(e);
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initDiecutConfigurator);
  } else {
    initDiecutConfigurator();
  }
})();
