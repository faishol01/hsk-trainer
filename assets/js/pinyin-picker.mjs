// Non-predictive toneless-pinyin -> exact-matching single-character picker
// for quiz Hanzi text fields. Never predicts prefixes or multi-character words.

const TRAILING_PINYIN_RE = /[a-zA-ZüÜ:]+$/;

/**
 * Normalizes a toneless pinyin token: lowercases, maps `ü`/tone-marked-`ü`/`u:` -> `v`
 * BEFORE stripping combining marks, and retains only `[a-zv]`.
 */
export function normalizeTonelessPinyin(raw) {
  let s = String(raw || "")
    .normalize("NFC")
    .toLowerCase();
  for (const ch of ["ü", "ǖ", "ǘ", "ǚ", "ǜ"]) {
    s = s.split(ch).join("v");
  }
  s = s.replace(/u:/g, "v");
  s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return s.replace(/[^a-zv]/g, "");
}

/**
 * Extracts the contiguous ASCII/ü pinyin token immediately preceding `caretPos`.
 * Returns `null` if there is no trailing pinyin token.
 */
export function extractTrailingPinyinToken(value, caretPos = null) {
  const str = String(value || "");
  const end =
    typeof caretPos === "number" && caretPos >= 0
      ? Math.min(str.length, caretPos)
      : str.length;
  const before = str.slice(0, end);
  const match = before.match(TRAILING_PINYIN_RE);
  if (!match) return null;
  const token = match[0];
  const start = end - token.length;
  return { token, start, end };
}

/**
 * Looks up ALL single Chinese characters matching the EXACT toneless pinyin
 * syllable (no prefix prediction, no multi-character completion).
 * Accepts either a plain JSON object `{ xue: "削学..." }` or a `Map`.
 */
export function lookupExactPinyinChars(pinyinMap, rawToken) {
  if (!pinyinMap || !rawToken) return [];
  const key = normalizeTonelessPinyin(rawToken);
  if (!key || key === "version") return [];
  const raw =
    pinyinMap instanceof Map ? pinyinMap.get(key) : pinyinMap[key];
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.slice();
  if (typeof raw === "string") return [...raw];
  return [];
}

/**
 * Replaces the substring `[start, end)` in `value` with `char` and returns
 * the updated text and caret position immediately after the inserted character.
 */
export function replaceTokenAtCaret(value, start, end, char) {
  const str = String(value || "");
  const safeStart = Math.max(0, Math.min(str.length, start));
  const safeEnd = Math.max(safeStart, Math.min(str.length, end));
  const nextValue = str.slice(0, safeStart) + char + str.slice(safeEnd);
  return { value: nextValue, caretPos: safeStart + char.length };
}

let cachedPinyinCharsPromise = null;

/** Lazily fetches and caches `data/pinyin-chars.json`. */
export function loadPinyinCharsMap(fetcher = fetch) {
  if (cachedPinyinCharsPromise && fetcher === fetch) {
    return cachedPinyinCharsPromise;
  }
  const url = new URL("../../data/pinyin-chars.json", import.meta.url);
  const promise = Promise.resolve()
    .then(() => fetcher(url))
    .then((res) => {
      if (!res?.ok) throw new Error("Could not load pinyin character map.");
      return res.json();
    })
    .catch((err) => {
      if (cachedPinyinCharsPromise === promise) cachedPinyinCharsPromise = null;
      throw err;
    });
  if (fetcher === fetch) cachedPinyinCharsPromise = promise;
  return promise;
}

/**
 * Attaches a delegated, non-predictive toneless-pinyin character picker to all
 * `<input>` / `<textarea>` elements matching `selector` inside `rootEl`.
 */
function shuffleArray(arr, rng = Math.random) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function attachPinyinPicker(
  rootEl,
  {
    selector = "[data-pinyin-picker]",
    loadMap = loadPinyinCharsMap,
    rng = Math.random,
  } = {},
) {
  if (!rootEl || typeof document === "undefined") {
    return { hide: () => {}, destroy: () => {} };
  }

  let mapData = null;
  let loadPromise = null;
  let activeInput = null;
  let activeToken = null;
  let candidates = [];
  let activeIndex = 0;

  const bar = document.createElement("div");
  bar.className = "pinyin-picker-bar";
  bar.setAttribute("role", "listbox");
  bar.setAttribute("aria-label", "Exact pinyin character matches");
  bar.hidden = true;

  function ensureMapLoaded() {
    if (mapData) return Promise.resolve(mapData);
    if (!loadPromise) {
      loadPromise = Promise.resolve()
        .then(() => loadMap())
        .then((data) => {
          mapData = data || {};
          return mapData;
        })
        .catch(() => {
          loadPromise = null;
          return null;
        });
    }
    return loadPromise;
  }

  function hide() {
    bar.hidden = true;
    bar.innerHTML = "";
    activeToken = null;
    candidates = [];
    activeIndex = 0;
  }

  function positionBar(inputEl) {
    if (!inputEl) return;
    if (bar.parentNode !== document.body && document.body?.appendChild) {
      document.body.appendChild(bar);
    }
    if (typeof inputEl.getBoundingClientRect !== "function") return;
    const rect = inputEl.getBoundingClientRect();
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    const vw = vv?.width || window?.innerWidth || 1024;
    const vh = vv?.height || window?.innerHeight || 768;
    const offsetLeft = vv?.offsetLeft || 0;
    const offsetTop = vv?.offsetTop || 0;
    const margin = 8;
    const gap = 6;
    const maxWidth = Math.max(220, vw - margin * 2);
    const width = Math.min(Math.max(rect.width, 280), maxWidth);
    const left = Math.max(
      offsetLeft + margin,
      Math.min(rect.left, offsetLeft + vw - width - margin),
    );

    bar.style.width = `${Math.round(width)}px`;
    bar.style.left = `${Math.round(left)}px`;

    // Measure height while visible to flip above input if space below is tight.
    const estHeight = bar.offsetHeight || 160;
    const spaceBelow = offsetTop + vh - rect.bottom - gap - margin;
    const spaceAbove = rect.top - offsetTop - gap - margin;
    if (spaceBelow < estHeight && spaceAbove > spaceBelow) {
      bar.style.top = `${Math.max(offsetTop + margin, Math.round(rect.top - estHeight - gap))}px`;
    } else {
      bar.style.top = `${Math.round(rect.bottom + gap)}px`;
    }
  }

  function render() {
    if (!activeInput || !activeToken || !candidates.length) {
      hide();
      return;
    }
    positionBar(activeInput);
    const keyLabel = normalizeTonelessPinyin(activeToken.token);
    const meta = document.createElement("span");
    meta.className = "pinyin-picker-meta";
    meta.textContent = `${keyLabel} (${candidates.length})`;

    const list = document.createElement("div");
    list.className = "pinyin-picker-list";

    candidates.forEach((ch, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        "pinyin-picker-candidate" + (idx === activeIndex ? " active" : "");
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", String(idx === activeIndex));
      btn.setAttribute("lang", "zh-Hans");
      btn.dataset.pinyinIdx = String(idx);
      if (idx < 9) {
        const keyBadge = document.createElement("span");
        keyBadge.className = "pinyin-picker-key";
        keyBadge.textContent = String(idx + 1);
        btn.appendChild(keyBadge);
      }
      const glyph = document.createElement("span");
      glyph.className = "pinyin-picker-char";
      glyph.textContent = ch;
      btn.appendChild(glyph);
      list.appendChild(btn);
    });

    bar.innerHTML = "";
    bar.appendChild(meta);
    bar.appendChild(list);
    bar.hidden = false;
    positionBar(activeInput);
  }

  function applyCandidate(idx) {
    if (!activeInput || !activeToken || !candidates[idx]) return false;
    const ch = candidates[idx];
    const { value, caretPos } = replaceTokenAtCaret(
      activeInput.value,
      activeToken.start,
      activeToken.end,
      ch,
    );
    activeInput.value = value;
    try {
      activeInput.setSelectionRange(caretPos, caretPos);
    } catch {
      // ignore if unsupported
    }
    hide();
    activeInput.dispatchEvent(new Event("input", { bubbles: true }));
    activeInput.focus();
    return true;
  }

  function refreshFromInput(inputEl) {
    if (!inputEl?.matches?.(selector) || inputEl.disabled) {
      if (inputEl === activeInput) hide();
      return;
    }
    activeInput = inputEl;
    const caret =
      typeof inputEl.selectionStart === "number"
        ? inputEl.selectionStart
        : inputEl.value.length;
    const tokenInfo = extractTrailingPinyinToken(inputEl.value, caret);
    if (!tokenInfo) {
      hide();
      return;
    }
    if (!mapData) {
      ensureMapLoaded().then((data) => {
        if (data && activeInput === inputEl) refreshFromInput(inputEl);
      });
      return;
    }
    const matches = lookupExactPinyinChars(mapData, tokenInfo.token);
    if (!matches.length) {
      hide();
      return;
    }
    const prevKey = activeToken ? normalizeTonelessPinyin(activeToken.token) : "";
    const nextKey = normalizeTonelessPinyin(tokenInfo.token);
    activeToken = tokenInfo;
    if (prevKey !== nextKey || candidates.length !== matches.length) {
      candidates = shuffleArray(matches, rng);
      activeIndex = 0;
    }
    render();
  }

  const onFocusIn = (e) => {
    const target = e.target;
    if (target?.matches?.(selector)) {
      activeInput = target;
      ensureMapLoaded();
      refreshFromInput(target);
    }
  };
  const onInput = (e) => {
    if (e.target?.matches?.(selector)) refreshFromInput(e.target);
  };
  const onClick = (e) => {
    if (e.target?.matches?.(selector)) refreshFromInput(e.target);
  };
  const onKeyDown = (e) => {
    if (!e.target?.matches?.(selector)) return;
    if (bar.hidden || !candidates.length) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      hide();
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      activeIndex = (activeIndex + 1) % candidates.length;
      render();
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      activeIndex = (activeIndex - 1 + candidates.length) % candidates.length;
      render();
      return;
    }
    if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      applyCandidate(activeIndex);
      return;
    }
    if (
      /^[1-9]$/.test(e.key) &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    ) {
      const idx = Number(e.key) - 1;
      if (idx < candidates.length) {
        e.preventDefault();
        e.stopPropagation();
        applyCandidate(idx);
      }
    }
  };
  const onFocusOut = (e) => {
    if (!e.target?.matches?.(selector)) return;
    if (bar.contains(e.relatedTarget)) return;
    hide();
  };
  const onBarMouseDown = (e) => {
    const btn = e.target.closest?.("[data-pinyin-idx]");
    if (!btn) return;
    e.preventDefault(); // Keep focus inside input field
    applyCandidate(Number(btn.dataset.pinyinIdx));
  };

  const onReposition = () => {
    if (!bar.hidden && activeInput) positionBar(activeInput);
  };

  rootEl.addEventListener("focusin", onFocusIn);
  rootEl.addEventListener("input", onInput);
  rootEl.addEventListener("click", onClick);
  rootEl.addEventListener("keydown", onKeyDown, true); // capture so Enter inserts before form submit
  rootEl.addEventListener("focusout", onFocusOut);
  bar.addEventListener("mousedown", onBarMouseDown);
  window.addEventListener?.("resize", onReposition);
  window.addEventListener?.("scroll", onReposition, true);
  window.visualViewport?.addEventListener?.("resize", onReposition);
  window.visualViewport?.addEventListener?.("scroll", onReposition);

  return {
    hide,
    destroy: () => {
      hide();
      rootEl.removeEventListener("focusin", onFocusIn);
      rootEl.removeEventListener("input", onInput);
      rootEl.removeEventListener("click", onClick);
      rootEl.removeEventListener("keydown", onKeyDown, true);
      rootEl.removeEventListener("focusout", onFocusOut);
      bar.removeEventListener("mousedown", onBarMouseDown);
      window.removeEventListener?.("resize", onReposition);
      window.removeEventListener?.("scroll", onReposition, true);
      window.visualViewport?.removeEventListener?.("resize", onReposition);
      window.visualViewport?.removeEventListener?.("scroll", onReposition);
      bar.remove();
    },
  };
}
