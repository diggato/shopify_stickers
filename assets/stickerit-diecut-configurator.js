(() => {
  const root = document.querySelector('[data-si-configurator]');
  if (!root) return;

  const cfg = {
    apiEndpoint: root.dataset.apiEndpoint,
    authHeader: root.dataset.authHeader,
    productSku: root.dataset.productSku,
    currencyCode: root.dataset.currencyCode || 'GBP',
    shipToCountryCode: root.dataset.shipTo || 'NL',
    languageCode: root.dataset.languageCode || 'en-GB',
    materialSkus: {
      white: root.dataset.materialWhite,
      clear: root.dataset.materialClear,
      holo: root.dataset.materialHolo,
      glitter: root.dataset.materialGlitter,
      "mirror-silver": root.dataset.materialMirrorSilver,
      "mirror-gold": root.dataset.materialMirrorGold
    }
  };

  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));

  const form = $('[data-si-form]', root);
  const errBox = $('[data-si-error]', root);
  const cta = $('[data-si-cta]', root);
  const ctaPrice = $('[data-si-cta-price]', root);

  const size = {
    width: $('[data-si-width]', root),
    height: $('[data-si-height]', root),
    units: $('[data-si-units]', root),
    confirm: $('[data-si-confirm-size]', root),
    wHelp: $('[data-si-width-help]', root),
    hHelp: $('[data-si-height-help]', root)
  };

  const customQty = {
    input: $('[data-si-custom-qty]', root),
    confirm: $('[data-si-confirm-custom-qty]', root),
    unit: $('[data-si-custom-unit]', root),
    total: $('[data-si-custom-total]', root)
  };

  const uploadWrap = $('[data-si-upload]', root);
  const skipWrap = $('[data-si-skip]', root);
  const fileInput = $('[data-si-file]', root);
  const fileName = $('[data-si-file-name]', root);

  const prop = Object.fromEntries(
    $$('[data-si-prop]', root).map(el => [el.dataset.siProp, el])
  );

  const steps = Object.fromEntries(
    $$('[data-si-step]', root).map(el => [el.dataset.siStep, el])
  );

  const presetQtys = [50, 100, 500, 1000, 5000, 10000];

  const state = {
    units: 'cm',
    width: null,
    height: null,
    sizeConfirmed: false,

    materialName: null,
    materialSku: null,

    shape: null,
    format: null,

    stickerQty: null,
    quote: null,

    artworkOption: null,

    quotesByQty: new Map(),
    quoteRequestToken: 0
  };

  function setError(msg) {
    if (!msg) {
      errBox.hidden = true;
      errBox.textContent = '';
      return;
    }
    errBox.hidden = false;
    errBox.textContent = msg;
  }

  function symbolFor(ccy) {
    const m = { GBP: '£', EUR: '€', USD: '$' };
    return m[ccy] || '';
  }

  function fmtMoney(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num)) return `${symbolFor(cfg.currencyCode)}0.00`;
    // Match StickerIt style: symbol + 2 decimals
    return `${symbolFor(cfg.currencyCode)}${num.toFixed(2)}`;
  }

  function unitConstraints(u) {
    // From StickerIt page: width 2cm..70cm, height 2cm..500cm. :contentReference[oaicite:1]{index=1}
    // Convert if needed.
    const cm = {
      minW: 2, maxW: 70,
      minH: 2, maxH: 500
    };

    if (u === 'cm') return cm;
    if (u === 'mm') return {
      minW: cm.minW * 10, maxW: cm.maxW * 10,
      minH: cm.minH * 10, maxH: cm.maxH * 10
    };
    // inches
    const toIn = (v) => v / 2.54;
    return {
      minW: toIn(cm.minW), maxW: toIn(cm.maxW),
      minH: toIn(cm.minH), maxH: toIn(cm.maxH)
    };
  }

  function updateConstraintText() {
    const u = state.units;
    const c = unitConstraints(u);
    const unitLabel = u;
    const round = (n) => (u === 'in' ? Number(n.toFixed(2)) : n);

    size.wHelp.textContent = `Min ${round(c.minW)}${unitLabel}, Max ${round(c.maxW)}${unitLabel}`;
    size.hHelp.textContent = `Min ${round(c.minH)}${unitLabel}, Max ${round(c.maxH)}${unitLabel}`;
  }

  function parseNum(str) {
    const s = String(str || '').trim().replace(',', '.');
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  function validateSize() {
    const w = parseNum(size.width.value);
    const h = parseNum(size.height.value);
    if (w == null || h == null) return { ok: false, msg: 'Please enter a valid width and height.' };

    const c = unitConstraints(state.units);
    const wMin = c.minW, wMax = c.maxW, hMin = c.minH, hMax = c.maxH;

    if (w < wMin || w > wMax) return { ok: false, msg: `Width must be between ${wMin}${state.units} and ${wMax}${state.units}.` };
    if (h < hMin || h > hMax) return { ok: false, msg: `Height must be between ${hMin}${state.units} and ${hMax}${state.units}.` };

    return { ok: true, w, h };
  }

  function setStepDisabled(key, disabled) {
    const el = steps[key];
    if (!el) return;
    el.dataset.disabled = disabled ? 'true' : 'false';
  }

  function setStepOpen(key, open) {
    const el = steps[key];
    if (!el) return;
    el.dataset.open = open ? 'true' : 'false';
    const btn = $('[data-si-step-toggle]', el);
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function setStepDone(key, done, metaText = '') {
    const el = steps[key];
    if (!el) return;
    el.dataset.done = done ? 'true' : 'false';
    const meta = $('[data-si-step-meta]', el);
    if (meta) meta.textContent = metaText || '';
  }

  function resetDownstream(fromKey) {
    // When an earlier step changes, clear anything after it
    const order = ['size', 'material', 'shape', 'format', 'quantity', 'artwork'];
    const idx = order.indexOf(fromKey);
    if (idx === -1) return;

    const clear = order.slice(idx + 1);

    if (clear.includes('material')) {
      state.materialName = null;
      state.materialSku = null;
      $$('[data-si-choice="material"]', root).forEach(b => b.setAttribute('aria-pressed', 'false'));
      prop.materialName.value = '';
      prop.materialSku.value = '';
      state.quotesByQty.clear();
    }

    if (clear.includes('shape')) {
      state.shape = null;
      $$('[data-si-choice="shape"]', root).forEach(b => b.setAttribute('aria-pressed', 'false'));
      prop.shape.value = '';
    }

    if (clear.includes('format')) {
      state.format = null;
      $$('[data-si-choice="format"]', root).forEach(b => b.setAttribute('aria-pressed', 'false'));
      prop.format.value = '';
    }

    if (clear.includes('quantity')) {
      state.stickerQty = null;
      state.quote = null;
      $$('[data-si-qty-choice]', root).forEach(b => b.setAttribute('aria-pressed', 'false'));
      customQty.input.value = '';
      customQty.unit.textContent = fmtMoney(0);
      customQty.total.textContent = fmtMoney(0);
      prop.stickerQty.value = '';
      prop.quoteIncTax.value = '';
      prop.quoteExTax.value = '';
    }

    if (clear.includes('artwork')) {
      state.artworkOption = null;
      $$('[data-si-choice="artwork"]', root).forEach(b => b.setAttribute('aria-pressed', 'false'));
      prop.artworkOption.value = '';
      uploadWrap.hidden = true;
      skipWrap.hidden = true;
      if (fileInput) fileInput.value = '';
      if (fileName) fileName.textContent = '';
    }

    clear.forEach(k => {
      setStepDone(k, false, '');
      setStepDisabled(k, true);
      setStepOpen(k, false);
    });

    updateCTA();
  }

  async function fetchQuote(quantity) {
    const params = new URLSearchParams({
      currencyCode: cfg.currencyCode,
      languageCode: cfg.languageCode,
      productSku: cfg.productSku,
      materialSku: state.materialSku,
      quantity: String(quantity),
      shipToCountryCode: cfg.shipToCountryCode,
      u: state.units,
      w: String(state.width),
      h: String(state.height)
    });

    const url = `${cfg.apiEndpoint}?${params.toString()}`;

    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'Authorization': cfg.authHeader
      }
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Quote failed (${res.status}). ${text}`.trim());
    }
    return res.json();
  }

  function setQtyCardLoading(qty, loading) {
    const unitEl = $(`[data-si-qty-unit="${qty}"]`, root);
    const totalEl = $(`[data-si-qty-total="${qty}"]`, root);
    if (!unitEl || !totalEl) return;
    if (loading) {
      unitEl.textContent = '…';
      totalEl.textContent = '…';
      return;
    }
  }

  function renderQtyQuote(qty, quote) {
    const unitEl = $(`[data-si-qty-unit="${qty}"]`, root);
    const totalEl = $(`[data-si-qty-total="${qty}"]`, root);
    if (!unitEl || !totalEl) return;

    const total = Number(quote.priceIncTax);
    unitEl.textContent = fmtMoney(total / qty);
    totalEl.textContent = fmtMoney(total);
  }

  async function updatePresetQuotes() {
    if (!state.sizeConfirmed || !state.materialSku) return;

    const token = ++state.quoteRequestToken;
    setError('');

    presetQtys.forEach(q => setQtyCardLoading(q, true));

    const jobs = presetQtys.map(async (qty) => {
      const quote = await fetchQuote(qty);
      return { qty, quote };
    });

    try {
      const results = await Promise.allSettled(jobs);
      if (token !== state.quoteRequestToken) return;

      results.forEach((r) => {
        if (r.status !== 'fulfilled') return;
        const { qty, quote } = r.value;
        state.quotesByQty.set(qty, quote);
        renderQtyQuote(qty, quote);
      });

      // Refresh CTA price if a quantity already selected
      if (state.stickerQty) {
        const q = state.quotesByQty.get(state.stickerQty);
        if (q) setSelectedQuote(q);
      }
    } catch (e) {
      // If CORS/blocked, this is where it will land in most browsers.
      setError('Quote service failed. If this is CORS-related, use a server-side proxy for the StickerIt API.');
      presetQtys.forEach(q => {
        const unitEl = $(`[data-si-qty-unit="${q}"]`, root);
        const totalEl = $(`[data-si-qty-total="${q}"]`, root);
        if (unitEl) unitEl.textContent = '—';
        if (totalEl) totalEl.textContent = '—';
      });
    }
  }

  function setSelectedQuote(quote) {
    state.quote = quote;
    prop.quoteIncTax.value = quote.priceIncTax ?? '';
    prop.quoteExTax.value = quote.priceExTax ?? '';

    const total = Number(quote.priceIncTax);
    ctaPrice.textContent = fmtMoney(total);
    updateCTA();
  }

  async function ensureQuoteForQty(qty) {
    if (!state.sizeConfirmed || !state.materialSku) return;

    const cached = state.quotesByQty.get(qty);
    if (cached) {
      setSelectedQuote(cached);
      return;
    }

    try {
      setError('');
      const quote = await fetchQuote(qty);
      state.quotesByQty.set(qty, quote);
      setSelectedQuote(quote);
    } catch (e) {
      setError('Could not fetch a price quote for that quantity.');
    }
  }

  function updateCTA() {
    const ready =
      state.sizeConfirmed &&
      !!state.materialSku &&
      !!state.shape &&
      !!state.format &&
      !!state.stickerQty &&
      !!state.artworkOption &&
      !!state.quote;

    cta.disabled = !ready;
  }

  // --- UI events ---
  updateConstraintText();

  size.units.addEventListener('change', () => {
    state.units = size.units.value;
    prop.units.value = state.units;
    updateConstraintText();
    if (state.sizeConfirmed) {
      // Size confirmed, but units changed => reset and require reconfirm
      state.sizeConfirmed = false;
      setStepDone('size', false, '');
      resetDownstream('size');
      setStepDisabled('material', true);
      setStepOpen('material', false);
      setStepOpen('size', true);
    }
  });

  size.confirm.addEventListener('click', async () => {
    setError('');
    const v = validateSize();
    if (!v.ok) {
      setError(v.msg);
      return;
    }

    state.width = v.w;
    state.height = v.h;
    state.sizeConfirmed = true;

    prop.width.value = `${state.width}`;
    prop.height.value = `${state.height}`;
    prop.units.value = state.units;

    setStepDone('size', true, `${state.width}×${state.height}${state.units}`);
    setStepDisabled('material', false);
    setStepOpen('size', false);
    setStepOpen('material', true);

    // If we already picked a material earlier (after editing), refresh quotes
    if (state.materialSku) await updatePresetQuotes();
  });

  // Accordion toggle (disabled steps won't open)
  $$('[data-si-step-toggle]', root).forEach(btn => {
    btn.addEventListener('click', () => {
      const stepEl = btn.closest('[data-si-step]');
      if (!stepEl) return;
      if (stepEl.dataset.disabled === 'true') return;
      const key = stepEl.dataset.siStep;
      const openNow = stepEl.dataset.open !== 'true';
      setStepOpen(key, openNow);
    });
  });

  // Choice buttons (material/shape/format/artwork)
  $$('[data-si-choice]', root).forEach(btn => {
    btn.addEventListener('click', async () => {
      setError('');

      const type = btn.dataset.siChoice;
      const stepKey = type === 'material' ? 'material' : type;

      if (type === 'material') {
        if (!state.sizeConfirmed) {
          setError('Please confirm your size first.');
          setStepOpen('size', true);
          return;
        }

        const skuKey = btn.dataset.skuKey;
        const materialSku =
          skuKey === 'white' ? cfg.materialSkus.white :
          skuKey === 'clear' ? cfg.materialSkus.clear :
          skuKey === 'holo' ? cfg.materialSkus.holo :
          skuKey === 'glitter' ? cfg.materialSkus.glitter :
          skuKey === 'mirror-silver' ? cfg.materialSkus['mirror-silver'] :
          cfg.materialSkus['mirror-gold'];

        if (!materialSku) {
          setError('This material SKU is not set in the section settings yet.');
          return;
        }

        // Selecting a new material resets downstream pricing + quantity in a predictable way
        if (state.materialSku && state.materialSku !== materialSku) resetDownstream('material');

        state.materialName = btn.dataset.name;
        state.materialSku = materialSku;

        prop.materialName.value = state.materialName;
        prop.materialSku.value = state.materialSku;

        $$('[data-si-choice="material"]', root).forEach(b => b.setAttribute('aria-pressed', 'false'));
        btn.setAttribute('aria-pressed', 'true');

        setStepDone('material', true, state.materialName);
        setStepDisabled('shape', false);
        setStepOpen('material', false);
        setStepOpen('shape', true);

        await updatePresetQuotes();
        return;
      }

      if (type === 'shape') {
        state.shape = btn.dataset.value;
        prop.shape.value = state.shape;

        $$('[data-si-choice="shape"]', root).forEach(b => b.setAttribute('aria-pressed', 'false'));
        btn.setAttribute('aria-pressed', 'true');

        setStepDone('shape', true, state.shape);
        setStepDisabled('format', false);
        setStepOpen('shape', false);
        setStepOpen('format', true);
        return;
      }

      if (type === 'format') {
        state.format = btn.dataset.value;
        prop.format.value = state.format;

        $$('[data-si-choice="format"]', root).forEach(b => b.setAttribute('aria-pressed', 'false'));
        btn.setAttribute('aria-pressed', 'true');

        setStepDone('format', true, state.format);
        setStepDisabled('quantity', false);
        setStepOpen('format', false);
        setStepOpen('quantity', true);
        return;
      }

      if (type === 'artwork') {
        state.artworkOption = btn.dataset.value;
        prop.artworkOption.value = state.artworkOption;

        $$('[data-si-choice="artwork"]', root).forEach(b => b.setAttribute('aria-pressed', 'false'));
        btn.setAttribute('aria-pressed', 'true');

        uploadWrap.hidden = state.artworkOption !== 'Upload artwork';
        skipWrap.hidden = state.artworkOption !== 'Skip & send later';

        setStepDone('artwork', true, state.artworkOption);
        updateCTA();
        return;
      }
    });
  });

  // Quantity preset cards
  $$('[data-si-qty-choice]', root).forEach(btn => {
    btn.addEventListener('click', async () => {
      setError('');
      if (!state.sizeConfirmed || !state.materialSku) {
        setError('Please confirm size and select a material first.');
        return;
      }

      $$('[data-si-qty-choice]', root).forEach(b => b.setAttribute('aria-pressed', 'false'));
      btn.setAttribute('aria-pressed', 'true');

      const qty = Number(btn.dataset.siQtyChoice);
      state.stickerQty = qty;
      prop.stickerQty.value = String(qty);

      setStepDone('quantity', true, String(qty));
      setStepDisabled('artwork', false);
      setStepOpen('quantity', false);
      setStepOpen('artwork', true);

      await ensureQuoteForQty(qty);
    });
  });

  // Custom quantity confirm (StickerIt page says no minimum order. :contentReference[oaicite:2]{index=2})
  customQty.confirm.addEventListener('click', async () => {
    setError('');
    if (!state.sizeConfirmed || !state.materialSku) {
      setError('Please confirm size and select a material first.');
      return;
    }

    const qty = Number(String(customQty.input.value || '').trim());
    if (!Number.isInteger(qty) || qty <= 0) {
      setError('Please enter a valid custom quantity (1 or more).');
      return;
    }

    await ensureQuoteForQty(qty);

    if (state.quote) {
      customQty.unit.textContent = fmtMoney(Number(state.quote.priceIncTax) / qty);
      customQty.total.textContent = fmtMoney(Number(state.quote.priceIncTax));
    }

    // Mark quantity as selected using custom qty
    state.stickerQty = qty;
    prop.stickerQty.value = String(qty);

    $$('[data-si-qty-choice]', root).forEach(b => b.setAttribute('aria-pressed', 'false'));
    setStepDone('quantity', true, String(qty));
    setStepDisabled('artwork', false);
    setStepOpen('quantity', false);
    setStepOpen('artwork', true);
  });

  // File name display (demo-quality)
  if (fileInput) {
    fileInput.addEventListener('change', () => {
      if (!fileName) return;
      const f = fileInput.files && fileInput.files[0];
      fileName.textContent = f ? f.name : '';
    });
  }

  // Prevent add-to-cart if not ready
  form.addEventListener('submit', (e) => {
    setError('');
    if (cta.disabled) {
      e.preventDefault();
      setError('Please complete the configurator before adding to cart.');
    }
  });
})();
