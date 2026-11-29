(function () {
  const DEFAULT_CACHE_MS = 60 * 1000;

  function toNumber(val, fallback = 0) {
    const num = parseFloat(String(val ?? "").replace(/,/g, "").trim());
    return Number.isFinite(num) ? num : fallback;
  }

  function roundByStep(amount, stepRaw) {
    const num = toNumber(amount, 0);
    const step = toNumber(stepRaw, 0);
    if (!step || step <= 0) {
      return Number(num.toFixed(2));
    }
    return Math.round(num / step) * step;
  }

  function readStateFromStorage() {
    const currency = String(
      window.STORE_CURRENCY ?? localStorage.getItem("store_currency") ?? ""
    ).trim();

    const secondaryEnabled =
      String(
        window.SECONDARY_CURRENCY_ENABLED ??
          localStorage.getItem("secondary_currency_enabled") ??
          "0"
      ) === "1" || window.SECONDARY_CURRENCY_ENABLED === true;

    const rateRaw = toNumber(
      window.ACTIVE_EXCHANGE_RATE ??
        localStorage.getItem("active_exchange_rate") ??
        1,
      1
    );
    const activeRate = rateRaw > 0 ? rateRaw : 1;

    const roundingStep = String(
      window.CURRENCY_ROUNDING_STEP ??
        localStorage.getItem("syp_rounding_step") ??
        "0"
    ).trim() || "0";

    return {
      currency,
      secondaryEnabled,
      activeRate,
      roundingStep
    };
  }

  function applyState(settings = {}) {
    const currency = String(settings.store_currency ?? "").trim();
    const secondaryEnabled =
      String(settings.secondary_currency_enabled ?? "0") === "1";
    const rateCandidate = toNumber(settings.active_exchange_rate, 1);
    const activeRate = rateCandidate > 0 ? rateCandidate : 1;
    const roundingStep =
      String(settings.syp_rounding_step ?? "0").trim() || "0";

    window.STORE_CURRENCY = currency;
    window.SECONDARY_CURRENCY_ENABLED = secondaryEnabled;
    window.ACTIVE_EXCHANGE_RATE = activeRate;
    window.CURRENCY_ROUNDING_STEP = roundingStep;

    localStorage.setItem("store_currency", currency);
    localStorage.setItem(
      "secondary_currency_enabled",
      secondaryEnabled ? "1" : "0"
    );
    localStorage.setItem("active_exchange_rate", String(activeRate));
    localStorage.setItem("syp_rounding_step", roundingStep);

    window.dispatchEvent(
      new CustomEvent("store:currency-ready", {
        detail: {
          currency,
          secondaryEnabled,
          activeRate,
          roundingStep
        }
      })
    );

    convertVisiblePricesInDOM();
  }

  window.convertStorePrice = function (amount) {
    const baseNum = toNumber(amount, 0);
    const state = readStateFromStorage();

    if (!state.secondaryEnabled) {
      return baseNum;
    }

    return roundByStep(baseNum * state.activeRate, state.roundingStep);
  };

  window.formatStorePrice = function (amount) {
    const state = readStateFromStorage();
    const converted = window.convertStorePrice(amount);
    const stepNum = toNumber(state.roundingStep, 0);

    const formattedNumber =
      state.secondaryEnabled && stepNum > 0
        ? String(Math.round(converted))
        : Number(converted || 0).toFixed(2);

    return state.currency
      ? `${formattedNumber} ${state.currency}`
      : formattedNumber;
  };

  function extractNumericPrice(text) {
    if (!text) return null;
    const cleaned = String(text).replace(/,/g, "").trim();
    const match = cleaned.match(/-?\d+(?:\.\d+)?/);
    if (!match) return null;
    const val = parseFloat(match[0]);
    return Number.isFinite(val) ? val : null;
  }

  function processPriceElement(el) {
    if (!el || el.nodeType !== 1) return;
    if (el.closest("script, style, textarea, input, select")) return;

    const state = readStateFromStorage();
    const rawText = (el.textContent || "").trim();
    if (!rawText) return;

    if (!el.dataset.basePrice) {
      const parsed = extractNumericPrice(rawText);
      if (parsed === null) return;
      el.dataset.basePrice = String(parsed);
    }

    const basePrice = toNumber(el.dataset.basePrice, NaN);
    if (!Number.isFinite(basePrice)) return;

    el.textContent = window.formatStorePrice(basePrice);
    el.dataset.currencyApplied = state.secondaryEnabled ? "secondary" : "primary";
  }

  function convertVisiblePricesInDOM(root = document.body) {
    if (!root) return;
    const candidates = root.querySelectorAll(
      "[data-price], [data-base-price], .price, .product-price, .price-large, #pmPrice, #pmTotalPrice"
    );
    candidates.forEach((el) => {
      if (el.children.length === 0 || el.hasAttribute("data-price") || el.hasAttribute("data-base-price")) {
        processPriceElement(el);
      }
    });
  }

  async function loadCurrencySettings(forceRefresh = false) {
    const lastFetch = toNumber(sessionStorage.getItem("currency_settings_ts"), 0);
    const now = Date.now();

    if (!forceRefresh && lastFetch > 0 && now - lastFetch < DEFAULT_CACHE_MS) {
      convertVisiblePricesInDOM();
      return readStateFromStorage();
    }

    try {
      const response = await fetch("/api/settings", { cache: "no-store" });
      if (!response.ok) return readStateFromStorage();

      const data = await response.json();
      if (data && data.ok === true && data.settings) {
        sessionStorage.setItem("currency_settings_ts", String(now));
        applyState(data.settings);
      }
    } catch (err) {
      console.error("تعذر تحميل إعدادات العملة:", err);
    }

    return readStateFromStorage();
  }

  window.refreshStoreCurrency = function () {
    return loadCurrencySettings(true);
  };

  function observeDomChanges() {
    if (!document.body || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === 1) {
            convertVisiblePricesInDOM(node);
          }
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function init() {
    convertVisiblePricesInDOM();
    observeDomChanges();
    loadCurrencySettings(false);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();