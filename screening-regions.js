/* Normalized image coordinates; no canvas readback or media copies. */
(() => {
  const ns = "http://www.w3.org/2000/svg";
  const colors = {
    人臉: "#d13737",
    髮型: "#8649b8",
    場景: "#14804c",
    服飾: "#2468cb",
    銀飾: "#bf650b",
    姿勢: "#b52e77",
    構圖: "#087c86",
    配色: "#6150c6",
    光線: "#8a7600",
    道具: "#58636b",
  };
  const color = (tag) => {
    if (colors[tag]) return colors[tag];
    let h = 2166136261;
    for (const c of tag) h = Math.imul(h ^ c.codePointAt(0), 16777619);
    return `hsl(${(h >>> 0) % 360} 66% 38%)`;
  };
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const svgNode = (name, attrs = {}) => {
    const n = document.createElementNS(ns, name);
    for (const [key, value] of Object.entries(attrs))
      n.setAttribute(key, String(value));
    return n;
  };
  function create({
    image,
    wrap,
    layer,
    list,
    tool,
    category,
    onChange,
    onError,
  }) {
    let regions = [],
      selected = null,
      enabled = false,
      gesture = null,
      draft = null;
    const point = (e) => {
      const r = image.getBoundingClientRect();
      return {
        x: clamp((e.clientX - r.left) / r.width, 0, 1),
        y: clamp((e.clientY - r.top) / r.height, 0, 1),
      };
    };
    function sync() {
      const r = image.getBoundingClientRect(),
        p = wrap.getBoundingClientRect();
      layer.style.left = r.left - p.left + "px";
      layer.style.top = r.top - p.top + "px";
      layer.style.width = r.width + "px";
      layer.style.height = r.height + "px";
      const w = image.naturalWidth || 1,
        h = image.naturalHeight || 1;
      layer.setAttribute("viewBox", `0 0 ${w} ${h}`);
      layer.style.pointerEvents =
        enabled && tool.value !== "browse" ? "auto" : "none";
      layer.dataset.tool = tool.value;
      layer.replaceChildren();
      if (!r.width || !r.height) return;
      const scale = w / r.width;
      for (const region of [...regions, ...(draft ? [draft] : [])]) {
        const x = region.x * w,
          y = region.y * h,
          rw = region.width * w,
          rh = region.height * h;
        const shape = svgNode(
          region.shape === "ellipse" ? "ellipse" : "rect",
          region.shape === "ellipse"
            ? { cx: x + rw / 2, cy: y + rh / 2, rx: rw / 2, ry: rh / 2 }
            : { x, y, width: rw, height: rh },
        );
        shape.setAttribute("stroke", color(region.tag));
        shape.setAttribute(
          "fill",
          region.id === selected ? color(region.tag) : "transparent",
        );
        shape.setAttribute(
          "fill-opacity",
          region.id === selected ? "0.12" : "0",
        );
        shape.setAttribute("vector-effect", "non-scaling-stroke");
        shape.setAttribute("stroke-width", "2.5");
        shape.dataset.region = region.id;
        shape.classList.add("screening-region-shape");
        const title = svgNode("title");
        title.textContent = region.tag;
        shape.append(title);
        layer.append(shape);
        const label = svgNode("text", {
          x: x + 4 * scale,
          y: Math.max(16 * scale, y - 5 * scale),
          "font-size": 14 * scale,
          fill: color(region.tag),
          "stroke-width": 3 * scale,
          stroke: "white",
          "paint-order": "stroke",
          "font-weight": 700,
        });
        label.textContent = region.tag;
        label.style.pointerEvents = "none";
        layer.append(label);
        if (region.id === selected && enabled && tool.value === "select") {
          for (const [corner, cx, cy] of [
            ["nw", x, y],
            ["ne", x + rw, y],
            ["sw", x, y + rh],
            ["se", x + rw, y + rh],
          ]) {
            const handle = svgNode("rect", {
              x: cx - 6 * scale,
              y: cy - 6 * scale,
              width: 12 * scale,
              height: 12 * scale,
              fill: "white",
              stroke: color(region.tag),
              "stroke-width": 2,
              "vector-effect": "non-scaling-stroke",
            });
            handle.dataset.region = region.id;
            handle.dataset.corner = corner;
            handle.classList.add("screening-region-handle");
            layer.append(handle);
          }
        }
      }
    }
    function renderList() {
      list.replaceChildren();
      if (!regions.length) {
        const p = document.createElement("p");
        p.textContent = "尚未框選；也可以只用用途標籤儲存。";
        list.append(p);
        return;
      }
      for (const r of regions) {
        const row = document.createElement("div");
        row.className = "screening-region-row";
        const b = document.createElement("button");
        b.type = "button";
        b.className = "secondary screening-region-select";
        b.textContent = `${r.tag} · ${r.shape === "rect" ? "矩形" : "圈選"}`;
        b.style.setProperty("--region-color", color(r.tag));
        b.setAttribute("aria-pressed", String(r.id === selected));
        b.disabled = !enabled;
        b.onclick = () => {
          selected = r.id;
          category.value = r.tag;
          tool.value = "select";
          sync();
          renderList();
        };
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "secondary";
        remove.textContent = "移除";
        remove.setAttribute("aria-label", "移除 " + r.tag + " 標註");
        remove.disabled = !enabled;
        remove.onclick = () => {
          regions = regions.filter((v) => v.id !== r.id);
          if (selected === r.id) selected = null;
          sync();
          renderList();
          onChange(clone(regions));
        };
        row.append(b, remove);
        list.append(row);
      }
    }
    function cancel() {
      if (gesture?.before) regions = gesture.before;
      gesture = null;
      draft = null;
      sync();
      renderList();
    }
    layer.addEventListener("pointerdown", (e) => {
      if (!enabled || tool.value === "browse" || e.button !== 0) return;
      if (gesture) {
        cancel();
        return;
      }
      const p = point(e),
        target = e.target.closest("[data-region]");
      if (tool.value === "select") {
        selected = target?.dataset.region || null;
        const r = regions.find((v) => v.id === selected);
        if (r)
          gesture = {
            pointer: e.pointerId,
            start: p,
            original: clone(r),
            before: clone(regions),
            corner: target.dataset.corner,
          };
      } else {
        if (regions.length >= 80)
          return onError(Error("每張圖片最多 80 個框／圈。"));
        if (!category.value) return onError(Error("請先選擇要標記的用途。"));
        draft = {
          id: crypto.randomUUID(),
          shape: tool.value,
          tag: category.value,
          x: p.x,
          y: p.y,
          width: 0,
          height: 0,
        };
        gesture = {
          pointer: e.pointerId,
          start: p,
          before: clone(regions),
          draw: true,
        };
        selected = draft.id;
      }
      e.preventDefault();
      e.stopPropagation();
      layer.focus({ preventScroll: true });
      if (gesture) layer.setPointerCapture(e.pointerId);
      sync();
      renderList();
    });
    layer.addEventListener("pointermove", (e) => {
      if (!gesture || gesture.pointer !== e.pointerId) return;
      const p = point(e),
        s = gesture.start;
      if (gesture.draw) {
        draft.x = Math.min(s.x, p.x);
        draft.y = Math.min(s.y, p.y);
        draft.width = Math.abs(p.x - s.x);
        draft.height = Math.abs(p.y - s.y);
      } else {
        const o = gesture.original,
          r = regions.find((v) => v.id === o.id);
        if (gesture.corner) {
          const left = gesture.corner.includes("w"),
            top = gesture.corner.includes("n");
          const x = left ? clamp(p.x, 0, o.x + o.width - 0.005) : o.x,
            y = top ? clamp(p.y, 0, o.y + o.height - 0.005) : o.y;
          r.x = x;
          r.y = y;
          r.width = left ? o.x + o.width - x : clamp(p.x, o.x + 0.005, 1) - o.x;
          r.height = top
            ? o.y + o.height - y
            : clamp(p.y, o.y + 0.005, 1) - o.y;
        } else {
          r.x = clamp(o.x + p.x - s.x, 0, 1 - o.width);
          r.y = clamp(o.y + p.y - s.y, 0, 1 - o.height);
        }
      }
      sync();
    });
    layer.addEventListener("pointerup", (e) => {
      if (!gesture || gesture.pointer !== e.pointerId) return;
      if (draft) {
        if (draft.width >= 0.005 && draft.height >= 0.005) regions.push(draft);
        else selected = null;
      }
      gesture = null;
      draft = null;
      sync();
      renderList();
      onChange(clone(regions));
    });
    layer.addEventListener("pointercancel", cancel);
    layer.addEventListener("lostpointercapture", () => {
      if (gesture) cancel();
    });
    layer.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && gesture) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    });
    tool.onchange = () => {
      cancel();
      sync();
    };
    category.onchange = () => {
      if (!enabled || tool.value !== "select" || !selected) return;
      const r = regions.find((v) => v.id === selected);
      if (!r) return;
      r.tag = category.value;
      sync();
      renderList();
      onChange(clone(regions));
    };
    new ResizeObserver(sync).observe(image);
    new ResizeObserver(sync).observe(wrap);
    return {
      sync,
      set(value) {
        gesture = null;
        draft = null;
        selected = null;
        regions = clone(value || []);
        sync();
        renderList();
      },
      enabled(value) {
        if (enabled === value) return;
        enabled = value;
        if (!enabled && gesture) cancel();
        sync();
        renderList();
      },
      removeTag(tag) {
        regions = regions.filter((r) => r.tag !== tag);
        selected = null;
        sync();
        renderList();
        onChange(clone(regions));
      },
    };
  }
  globalThis.GPT2WEBRegionEditor = { create, color };
})();
