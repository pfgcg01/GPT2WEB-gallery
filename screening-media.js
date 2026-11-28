/* A small, disposable cache of exact image bytes for the active screening view. */
(() => {
  const MAX_BYTES = 24 * 1024 * 1024,
    MAX_PIXELS = 24_000_000,
    MAX_AHEAD_BYTES = 8 * 1024 * 1024,
    MAX_AHEAD_PIXELS = 8_000_000;
  const stopped = () =>
    new DOMException("Image request cancelled", "AbortError");
  function create({ resolve }) {
    const cache = new Map();
    let focus = null,
      upcoming = [],
      epoch = 0;
    const key = (item, quality) => item.id + ":" + quality;
    function dispose(e) {
      e.controller.abort();
      if (e.probe) e.probe.src = "";
      if (e.url) URL.revokeObjectURL(e.url);
      if (cache.get(e.key) === e) cache.delete(e.key);
    }
    function totals() {
      return [...cache.values()].reduce(
        (a, e) => ({
          bytes: a.bytes + (e.bytes || 0),
          pixels: a.pixels + (e.pixels || 0),
        }),
        { bytes: 0, pixels: 0 },
      );
    }
    function trim(extraBytes = 0, extraPixels = 0) {
      for (const e of [...cache.values()].sort((a, b) => a.used - b.used)) {
        const t = totals();
        if (
          cache.size <= 6 &&
          t.bytes + extraBytes <= MAX_BYTES &&
          t.pixels + extraPixels <= MAX_PIXELS
        )
          break;
        if (e.id !== focus?.id) dispose(e);
      }
    }
    function setFocus(item, next = [], quality = "original") {
      epoch++;
      focus = item;
      upcoming = next.slice(0, 2);
      const keep = new Set([item?.id, ...upcoming.map((x) => x.id)]);
      for (const e of cache.values())
        if (
          (!e.ready &&
            (!keep.has(e.id) ||
              (e.id === item?.id &&
                quality === "thumb" &&
                e.quality === "original"))) ||
          (e.quality === "thumb" && e.id !== item?.id)
        )
          dispose(e);
      trim();
    }
    function peek(item, quality) {
      const e = cache.get(key(item, quality));
      return e?.ready ? e : null;
    }
    function get(item, quality, { retry = false, prefetch = false } = {}) {
      const k = key(item, quality);
      let e = cache.get(k);
      if (retry && e) {
        dispose(e);
        e = null;
      }
      if (e) {
        e.used = performance.now();
        return e.promise;
      }
      e = {
        key: k,
        id: item.id,
        quality,
        controller: new AbortController(),
        used: performance.now(),
        bytes: quality === "original" ? Number(item.bytes) || 0 : 0,
        pixels:
          quality === "original"
            ? (Number(item.width) || 0) * (Number(item.height) || 0)
            : 0,
      };
      cache.set(k, e);
      const signal = e.controller.signal;
      const timer = setTimeout(
        () => e.controller.abort(),
        prefetch ? 25000 : 90000,
      );
      e.promise = (async () => {
        const route = `/api/images/${item.id}/${quality}`;
        const source = await resolve(route, { refresh: retry, signal });
        if (signal.aborted) throw stopped();
        const response = await fetch(source, {
          credentials: "same-origin",
          redirect: "error",
          signal,
          priority: prefetch ? "low" : "high",
        });
        if (!response.ok) throw Error("圖片來源暫時無法讀取。");
        const blob = await response.blob();
        if (signal.aborted) throw stopped();
        e.bytes = blob.size;
        e.url = URL.createObjectURL(blob);
        e.probe = new Image();
        e.probe.decoding = "async";
        e.probe.src = e.url;
        await Promise.race([
          e.probe.decode(),
          new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(stopped()), {
              once: true,
            }),
          ),
        ]);
        if (signal.aborted || cache.get(k) !== e) throw stopped();
        e.pixels = e.probe.naturalWidth * e.probe.naturalHeight;
        e.ready = true;
        trim();
        return e;
      })()
        .catch((error) => {
          dispose(e);
          throw error;
        })
        .finally(() => clearTimeout(timer));
      return e.promise;
    }
    async function warm(
      quality,
      { enabled = true, onProgress = () => {} } = {},
    ) {
      const ticket = ++epoch,
        targets = upcoming.slice(0, 2);
      if (
        !enabled ||
        navigator.connection?.saveData ||
        /^(slow-)?2g$/u.test(navigator.connection?.effectiveType || "")
      ) {
        for (const e of cache.values())
          if (!e.ready && e.id !== focus?.id) dispose(e);
        onProgress({
          disabled: true,
          saveData: !!navigator.connection?.saveData,
        });
        return;
      }
      let ready = 0,
        skipped = 0;
      onProgress({ ready, total: targets.length });
      for (const item of targets) {
        if (ticket !== epoch) return;
        const pixels = (Number(item.width) || 0) * (Number(item.height) || 0),
          bytes = Number(item.bytes) || 0;
        if (
          quality === "original" &&
          (!bytes ||
            bytes > MAX_AHEAD_BYTES ||
            !pixels ||
            pixels > MAX_AHEAD_PIXELS)
        ) {
          skipped++;
          continue;
        }
        if (!peek(item, quality)) {
          trim(
            quality === "original" ? bytes : 0,
            quality === "original" ? pixels : 0,
          );
          const t = totals();
          if (
            t.bytes + (quality === "original" ? bytes : 0) > MAX_BYTES ||
            t.pixels + (quality === "original" ? pixels : 0) > MAX_PIXELS
          ) {
            skipped++;
            continue;
          }
        }
        try {
          await get(item, quality, { prefetch: true });
          if (ticket !== epoch) return;
          ready++;
          onProgress({ ready, total: targets.length, skipped });
        } catch {
          if (ticket !== epoch) return;
          skipped++;
        }
      }
      if (ticket === epoch)
        onProgress({ ready, total: targets.length, skipped, done: true });
    }
    function stop() {
      epoch++;
      focus = null;
      upcoming = [];
      for (const e of cache.values()) dispose(e);
    }
    return { get, peek, setFocus, warm, stop };
  }
  globalThis.GPT2WEBScreeningMedia = { create };
})();
