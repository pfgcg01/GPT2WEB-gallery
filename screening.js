/* Metadata-only review workflow. Images retain their original gallery locations. */
(() => {
  const ui = () => globalThis.GPT2WEBGalleryUI;
  const $ = (id) => document.getElementById(id);
  const presets = [
    "人臉",
    "髮型",
    "場景",
    "服飾",
    "銀飾",
    "姿勢",
    "構圖",
    "配色",
    "光線",
    "道具",
  ];
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  let catalog,
    initialized = false,
    recoveryChecked = false,
    locked = false,
    setupMode,
    setupEpoch = 0;
  let state = null,
    pending = null,
    sending = false,
    openEpoch = 0,
    imageId = "",
    loaded = false,
    zoomed = false;
  let regions = [],
    regionEditor,
    mediaLoader,
    tags = [],
    notes = "",
    allTags = [...presets],
    draftVersion = 0,
    retryTimer,
    backoff = 1500;
  const storeKey = (kind) =>
    "gpt2web-screening-" + catalog?.instanceId + "-" + kind;
  function readStore(kind) {
    try {
      return JSON.parse(localStorage.getItem(storeKey(kind)));
    } catch {
      return null;
    }
  }
  function writeStore(kind, value) {
    try {
      if (value === null) localStorage.removeItem(storeKey(kind));
      else localStorage.setItem(storeKey(kind), JSON.stringify(value));
    } catch {
      /* Server receipts remain authoritative. */
    }
  }
  function setError(error) {
    $("screening-error").textContent = error?.message || String(error || "");
    $("screening-error").hidden = !error;
  }
  const modeName = (mode) => (mode === "coarse" ? "粗篩" : "細分");
  function currentScope() {
    const query = { ...ui().getQuery() };
    for (const field of [
      "paged",
      "status",
      "sort",
      "cursor",
      "revision",
      "instance",
    ])
      delete query[field];
    if (!["image", "gif"].includes(query.media)) query.media = "";
    return query;
  }
  function scopeText(query) {
    const parts = [];
    if (query.category) {
      const c = catalog.categories?.find((c) => c.id === query.category);
      parts.push(
        query.category === "uncategorized" ? "未分類" : c?.name || "指定主題",
      );
    }
    if (query.source) parts.push(query.source);
    if (query.workspace) parts.push(query.workspace);
    if (query.batch)
      parts.push(
        catalog.batches?.find((b) => b.id === query.batch)?.label || "指定批次",
      );
    if (query.search) parts.push("搜尋：" + query.search);
    if (query.device)
      parts.push(
        catalog.devices?.find((d) => d.id === query.device)?.label ||
          "指定裝置",
      );
    if (query.round) parts.push("第 " + query.round + " 輪");
    if (query.media)
      parts.push(query.media === "gif" ? "GIF 動圖" : "靜態圖片");
    if (query.referenceState)
      parts.push(query.referenceState === "done" ? "已細分" : "待細分");
    if (query.referenceTag) parts.push(query.referenceTag);
    return parts.length ? parts.join(" · ") : "全部主題與來源";
  }
  function updateTags(next) {
    allTags = [...new Set([...presets, ...next, ...tags])];
    const filter = $("referenceTag");
    if (filter) {
      const chosen = filter.value;
      filter.replaceChildren(
        new Option("所有參考用途", ""),
        ...allTags.map((t) => new Option(t, t)),
      );
      if (allTags.includes(chosen)) filter.value = chosen;
    }
  }
  function init() {
    if (initialized) return;
    initialized = true;
    const start = el("div", undefined, "screening-launchers");
    for (const [mode, label] of [
      ["coarse", "粗篩"],
      ["fine", "細分"],
    ]) {
      const b = el(
        "button",
        label,
        mode === "coarse" ? "primary" : "secondary",
      );
      b.type = "button";
      b.id = "start-" + mode;
      b.onclick = () => void openSetup(mode);
      start.append(b);
    }
    document.querySelector(".header-actions").prepend(start);
    const filters = $("filter-extra");
    for (const [id, label, options] of [
      [
        "referenceState",
        "細分進度",
        [
          ["", "所有細分進度"],
          ["todo", "已保留 · 待細分"],
          ["done", "已保留 · 已細分"],
        ],
      ],
      ["referenceTag", "參考用途", [["", "所有參考用途"]]],
    ]) {
      const labelNode = el("label", undefined, "select-filter");
      labelNode.append(el("span", label));
      const select = el("select");
      select.id = id;
      for (const [value, text] of options)
        select.append(new Option(text, value));
      select.onchange = () => ui().filterChanged();
      labelNode.append(select);
      filters.append(labelNode);
    }
    const setup = el("dialog", undefined, "screening-setup");
    setup.id = "screening-setup";
    setup.setAttribute("aria-labelledby", "screening-setup-title");
    setup.innerHTML =
      '<header class="screening-heading"><div><p class="eyebrow">整理圖片</p><h2 id="screening-setup-title"></h2></div><button type="button" id="screening-setup-close" class="secondary">關閉</button></header><p id="screening-setup-description"></p><p id="screening-scope" class="screening-scope"></p><label class="screening-check" id="screening-only-todo-label"><input type="checkbox" id="screening-only-todo" checked>只整理尚未完成細分的圖片</label><button type="button" id="screening-create" class="primary">依目前範圍開始</button><p id="screening-setup-error" role="status"></p><section class="screening-resume"><h3>接續已保存的進度</h3><div id="screening-session-list"></div></section>';
    document.body.append(setup);
    const dialog = el("dialog", undefined, "screening-dialog");
    dialog.id = "screening-dialog";
    dialog.setAttribute("aria-labelledby", "screening-title");
    dialog.innerHTML =
      '<div class="screening-shell"><header class="screening-heading"><div><p class="eyebrow" id="screening-scope-label"></p><h2 id="screening-title">粗篩</h2></div><button type="button" class="screening-exit secondary" id="screening-exit">保存進度並關閉</button></header><div class="screening-progress"><span id="screening-position"></span><progress id="screening-bar" value="0" max="1"></progress><span id="screening-counts"></span></div><p id="screening-error" role="alert" hidden></p><div class="screening-content"><section class="screening-visual"><div class="screening-image-stage" id="screening-stage"><div class="screening-image-wrap" id="screening-image-wrap"><img id="screening-image" alt="" draggable="false"><svg id="screening-region-layer" xmlns="http://www.w3.org/2000/svg" tabindex="0" role="group" aria-label="圖片局部標註"></svg><span class="screening-swipe-label" id="screening-swipe-label" aria-hidden="true"></span></div><p id="screening-image-status" role="status"></p><div id="screening-finished" hidden><span class="screening-finished-mark" aria-hidden="true">✓</span><h3>這一批整理完成</h3><p>選擇的結果與進度已保存；略過的圖片可在新一批繼續整理。</p><button type="button" id="screening-next-stage" class="primary">接著細分保留的圖片</button></div></div><p id="screening-prefetch-status" class="screening-detail" role="status"></p><div class="screening-image-meta"><span id="screening-filename"></span><span id="screening-image-quality"></span><button type="button" class="secondary" id="screening-zoom" aria-pressed="false">放大看原圖</button><button type="button" class="secondary" id="screening-image-retry" hidden>重新載入圖片</button></div></section><aside class="screening-annotations" id="screening-annotations"><h3>這張圖片可以參考什麼？</h3><p>可選多項，也能新增自己的用途。</p><div id="screening-tags" class="screening-tags" role="group" aria-label="參考用途"></div><form id="screening-tag-form"><label for="screening-new-tag">新增用途</label><div class="screening-tag-entry"><input id="screening-new-tag" maxlength="40" autocomplete="off" placeholder="例如：項鍊紋理"><button type="submit" class="secondary">加入</button></div></form><section class="screening-region-tools"><h3>框選／圈選參考區域</h3><label for="screening-region-tag">標註用途</label><select id="screening-region-tag"></select><label for="screening-region-tool">操作工具</label><select id="screening-region-tool"><option value="browse">瀏覽圖片</option><option value="rect">矩形框選</option><option value="ellipse">橢圓圈選</option><option value="select">選取／移動／調整大小</option></select><p>先選用途和工具，再在圖片上拖曳。選取後可拖曳移動、拉四角調整範圍，或更改用途。</p><div id="screening-region-list"></div></section><label for="screening-notes">備註</label><textarea id="screening-notes" rows="4" maxlength="4000" placeholder="例如：喜歡左邊人物的手鍊細節"></textarea><p id="screening-draft-status" class="screening-detail" role="status"></p></aside></div><footer class="screening-footer"><div class="screening-decisions" id="screening-decisions"><button type="button" id="screening-dislike" class="screening-dislike"><span aria-hidden="true">×</span>不喜歡</button><button type="button" id="screening-skip" class="secondary">略過</button><button type="button" id="screening-like" class="screening-like"><span aria-hidden="true">♥</span>喜歡</button><button type="button" id="screening-save" class="primary" hidden>儲存並下一張</button></div><div class="screening-secondary-actions"><button type="button" id="screening-undo" class="secondary">復原上一張</button><button type="button" id="screening-retry" class="secondary" hidden>重試保存</button><span id="screening-save-status" role="status"></span></div><p class="screening-detail" id="screening-help">左滑封存，右滑保留；方向鍵也能操作。空白鍵略過，Z 復原。</p></footer></div>';
    document.body.append(dialog);
    mediaLoader = GPT2WEBScreeningMedia.create({
      resolve: (route, options) =>
        globalThis.GPT2WEBGalleryTransport?.imageUrl(route, options) ||
        Promise.resolve(route),
    });
    regionEditor = GPT2WEBRegionEditor.create({
      image: $("screening-image"),
      wrap: $("screening-image-wrap"),
      layer: $("screening-region-layer"),
      list: $("screening-region-list"),
      tool: $("screening-region-tool"),
      category: $("screening-region-tag"),
      onError: setError,
      onChange(value) {
        const nextTags = [...new Set([...tags, ...value.map((r) => r.tag)])];
        if (nextTags.length > 24) {
          setError(Error("每張最多 24 種用途，請先移除其他用途。"));
          regionEditor.set(regions);
          return;
        }
        regions = value;
        tags = nextTags;
        updateTags(allTags);
        renderTags();
        saveDraft();
      },
    });
    window.addEventListener("gpt2web-image-quality", () => {
      if ($("screening-dialog").open) loadImage(true);
    });
    $("screening-setup-close").onclick = () => setup.close();
    $("screening-create").onclick = () => void createSession();
    $("screening-exit").onclick = () => dialog.close();
    $("screening-retry").onclick = () => void sendPending();
    $("screening-dislike").onclick = () => void decide("dislike");
    $("screening-like").onclick = () => void decide("like");
    $("screening-skip").onclick = () => void decide("skip");
    $("screening-save").onclick = () => void decide("save");
    $("screening-undo").onclick = () => void undo();
    $("screening-image-retry").onclick = () => loadImage(true);
    $("screening-zoom").onclick = () => {
      zoomed = !zoomed;
      loadImage();
      $("screening-stage").classList.toggle("is-zoomed", zoomed);
      updateImageLabel();
      requestAnimationFrame(() => regionEditor?.sync());
    };
    $("screening-next-stage").onclick = () => {
      dialog.close();
      void openSetup("fine");
    };
    $("screening-notes").oninput = () => {
      notes = $("screening-notes").value;
      saveDraft();
    };
    $("screening-tag-form").onsubmit = (e) => {
      e.preventDefault();
      const value = $("screening-new-tag").value.trim();
      if (!value || /[\u0000-\u001f\u007f]/u.test(value)) return;
      if (!tags.includes(value) && tags.length >= 24)
        return setError(Error("一次最多選擇 24 個用途。"));
      tags = [...new Set([...tags, value])];
      updateTags(allTags);
      $("screening-new-tag").value = "";
      renderTags();
      saveDraft();
    };
    dialog.addEventListener("close", () => {
      openEpoch++;
      imageId = "";
      loaded = false;
      zoomed = false;
      $("screening-image").removeAttribute("src");
      delete $("screening-image").dataset.media;
      mediaLoader.stop();
      saveDraft();
      void ui()
        .refresh(true)
        .catch(() => {});
    });
    dialog.addEventListener("cancel", () => saveDraft());
    document.addEventListener("keydown", (e) => {
      if (
        e.repeat ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.target.matches("input,textarea,select,[contenteditable=true]") ||
        [...document.querySelectorAll("dialog[open]")].at(-1) !== dialog
      )
        return;
      if (
        state?.mode === "coarse" &&
        ["ArrowLeft", "ArrowRight"].includes(e.key)
      ) {
        e.preventDefault();
        void decide(e.key === "ArrowLeft" ? "dislike" : "like");
      } else if (e.key === " ") {
        e.preventDefault();
        void decide("skip");
      } else if (e.key.toLowerCase() === "z") {
        e.preventDefault();
        void undo();
      }
    });
    let gesture;
    const stage = $("screening-image-wrap");
    stage.addEventListener("pointerdown", (e) => {
      if (
        state?.mode !== "coarse" ||
        sending ||
        pending ||
        zoomed ||
        !loaded ||
        e.button !== 0
      )
        return;
      gesture = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0 };
      stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener("pointermove", (e) => {
      if (!gesture || gesture.id !== e.pointerId) return;
      const dx = e.clientX - gesture.x,
        dy = e.clientY - gesture.y;
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 24) {
        cancelGesture();
        return;
      }
      gesture.dx = dx;
      stage.style.setProperty("--swipe-x", dx + "px");
      stage.style.setProperty(
        "--swipe-angle",
        Math.max(-12, Math.min(12, dx / 18)) + "deg",
      );
      $("screening-swipe-label").textContent = dx > 0 ? "保留" : "封存";
      stage.dataset.swiping =
        Math.abs(dx) > 20 ? (dx > 0 ? "like" : "dislike") : "";
    });
    const cancelGesture = () => {
      gesture = null;
      stage.style.removeProperty("--swipe-x");
      stage.style.removeProperty("--swipe-angle");
      delete stage.dataset.swiping;
    };
    stage.addEventListener("pointerup", (e) => {
      if (!gesture || gesture.id !== e.pointerId) return;
      const dx = gesture.dx;
      cancelGesture();
      if (Math.abs(dx) >= Math.min(110, stage.clientWidth * 0.24))
        void decide(dx > 0 ? "like" : "dislike");
    });
    stage.addEventListener("pointercancel", cancelGesture);
    stage.addEventListener("lostpointercapture", cancelGesture);
    window.addEventListener("online", () => {
      if (pending) void sendPending();
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && pending) void sendPending();
    });
  }
  async function openSetup(mode) {
    if (locked) return;
    const saved = readStore("pending");
    if (saved?.requestId) {
      pending = saved;
      setupMode = mode;
      await openPending();
      return;
    }
    const epoch = ++setupEpoch;
    setupMode = mode;
    $("screening-setup-title").textContent = "開始" + modeName(mode);
    $("screening-setup-description").textContent =
      mode === "coarse"
        ? "從尚未篩選的圖片開始。右滑保留，左滑封存，拿不定主意可以略過。"
        : "整理已保留的圖片，記下人臉、場景、服飾等參考用途。";
    $("screening-scope").textContent = "範圍：" + scopeText(currentScope());
    $("screening-only-todo-label").hidden = mode !== "fine";
    $("screening-only-todo").checked = true;
    $("screening-setup-error").textContent = "";
    $("screening-session-list").textContent = "正在讀取進度…";
    $("screening-create").disabled = false;
    if (!$("screening-setup").open) $("screening-setup").showModal();
    try {
      const value = await ui().api("/api/screening/sessions?mode=" + mode);
      if (epoch !== setupEpoch) return;
      updateTags((value.tags || []).map((t) => t.name));
      $("screening-session-list").replaceChildren();
      for (const session of value.sessions || []) {
        const b = el("button", undefined, "screening-session secondary");
        b.type = "button";
        b.append(
          el(
            "strong",
            `${session.cursor}/${session.total} 張 · ${session.cursor === session.total ? "已完成" : modeName(mode) + "進度"}`,
          ),
          el("span", scopeText(session.query)),
          el("small", new Date(session.updated_at).toLocaleString()),
        );
        b.onclick = () => void openSession(session.id);
        $("screening-session-list").append(b);
      }
      if (!value.sessions?.length)
        $("screening-session-list").textContent = "目前沒有保存的進度。";
    } catch (e) {
      if (epoch === setupEpoch)
        $("screening-session-list").textContent = e.message;
    }
  }
  async function createSession(ids) {
    if (sending || locked) return;
    const unresolved = pending || readStore("pending");
    if (unresolved?.requestId) {
      pending = unresolved;
      await openPending();
      return;
    }
    const query = currentScope();
    if (setupMode === "fine" && !ids)
      query.referenceState = $("screening-only-todo").checked ? "todo" : "";
    const payload = {
      requestId: crypto.randomUUID(),
      id: crypto.randomUUID(),
      operation: "create",
      mode: setupMode,
      query,
      ...(ids ? { ids } : {}),
    };
    $("screening-create").disabled = true;
    pending = payload;
    writeStore("pending", pending);
    $("screening-setup").close();
    openDialog();
    state = null;
    setError(null);
    render();
    await sendPending();
  }
  function openDialog() {
    if (!$("screening-dialog").open) $("screening-dialog").showModal();
  }
  async function openPending() {
    $("screening-setup").close();
    openDialog();
    state = null;
    setError(null);
    render();
    await sendPending();
  }
  async function openSession(id) {
    if (sending) return;
    $("screening-setup").close();
    openDialog();
    state = null;
    imageId = "";
    loaded = false;
    setError(null);
    render();
    const epoch = ++openEpoch;
    try {
      const result = await ui().api("/api/screening/" + id);
      if (epoch !== openEpoch) return;
      accept(result);
    } catch (e) {
      if (epoch === openEpoch) {
        setError(e);
        $("screening-save-status").textContent =
          "未能讀取進度，關閉後可重新開啟。";
      }
    }
  }
  function accept(value) {
    state = value;
    writeStore("last-" + state.mode, state.id);
    backoff = 1500;
    imageId = "";
    loaded = false;
    zoomed = false;
    const draft = readStore("draft-" + state.current?.id),
      reference = state.current?.reference || {
        tags: [],
        notes: "",
        version: 0,
      };
    draftVersion = reference.version;
    tags = [...reference.tags];
    regions = reference.regions || [];
    notes = reference.notes;
    if (draft && draft.version === draftVersion) {
      tags = draft.tags;
      notes = draft.notes;
      regions = draft.regions || regions;
    }
    updateTags(allTags);
    $("screening-notes").value = notes;
    $("screening-region-tool").value = "browse";
    regionEditor?.set(regions);
    renderTags();
    render();
  }
  function saveDraft() {
    if (state?.mode !== "fine" || !state.current) return;
    writeStore("draft-" + state.current.id, {
      tags,
      notes,
      regions,
      version: draftVersion,
    });
    $("screening-draft-status").textContent =
      "尚未送出的標註草稿已保存在此瀏覽器。";
    renderButtons();
  }
  function renderTags() {
    const group = $("screening-tags");
    group.replaceChildren();
    const choices = [...new Set([...allTags, ...tags])],
      select = $("screening-region-tag"),
      chosen = select.value;
    select.replaceChildren(...choices.map((t) => new Option(t, t)));
    select.value = choices.includes(chosen) ? chosen : tags[0] || choices[0];
    for (const name of choices) {
      const b = el("button", name, "screening-tag");
      b.type = "button";
      b.style.setProperty("--region-color", GPT2WEBRegionEditor.color(name));
      b.setAttribute("aria-pressed", String(tags.includes(name)));
      b.disabled = sending || !!pending;
      b.onclick = () => {
        if (tags.includes(name)) {
          if (regions.some((r) => r.tag === name)) {
            if (!confirm("移除此用途會一併移除其框選／圈選標註，是否繼續？"))
              return;
            regionEditor.removeTag(name);
          }
          tags = tags.filter((v) => v !== name);
        } else {
          if (tags.length >= 24)
            return setError(Error("一次最多選擇 24 個用途。"));
          tags.push(name);
        }
        renderTags();
        saveDraft();
      };
      group.append(b);
    }
  }
  function loadImage(force = false) {
    const item = state?.current;
    if (!item || !$("screening-dialog").open) return;
    const quality = zoomed ? "original" : ui().getImageQuality(),
      key = item.id + ":" + quality;
    if (!force && imageId === key) return;
    imageId = key;
    loaded = false;
    mediaLoader.setFocus(item, state.upcoming || [], quality);
    const image = $("screening-image"),
      status = $("screening-image-status");
    image.onload = null;
    image.onerror = null;
    image.removeAttribute("src");
    delete image.dataset.media;
    image.alt = item.sources?.[0]?.filename || "目前篩選圖片";
    $("screening-stage").classList.toggle("is-zoomed", zoomed);
    updateImageLabel();
    status.hidden = false;
    status.textContent =
      quality === "original" ? "正在準備原圖，先顯示預覽…" : "正在載入縮圖…";
    $("screening-image-retry").hidden = true;
    $("screening-prefetch-status").textContent = "";
    let originalReady = false,
      originalFailed = false;
    const show = (entry, preview) => {
      if (
        imageId !== key ||
        !$("screening-dialog").open ||
        (preview && originalReady)
      )
        return;
      if (!preview) originalReady = true;
      image.dataset.quality = preview ? "preview" : quality;
      $("screening-image-quality").textContent = preview
        ? "縮圖預覽"
        : quality === "original"
          ? "原圖已載入"
          : "縮圖已載入";
      image.onerror = () => {
        if (imageId !== key || preview) return;
        loaded = false;
        status.hidden = false;
        status.textContent = "圖片未能顯示，請重試或略過。";
        $("screening-image-retry").hidden = false;
        renderButtons();
      };
      image.onload = () => {
        if (imageId !== key) return;
        loaded = !preview;
        status.hidden = !preview;
        if (preview)
          status.textContent = originalFailed
            ? "原圖未能確認載入，預覽仍可查看。請重試、略過，或到圖庫設定切換畫質。"
            : "目前顯示縮圖，原圖載入中；清晰原圖確認後才開放取捨與標註。";
        regionEditor?.sync();
        renderButtons();
        if (!preview)
          void mediaLoader.warm(ui().getImageQuality(), {
            enabled: ui().getImagePrefetch(),
            onProgress(p) {
              if (imageId !== key || !$("screening-dialog").open) return;
              $("screening-prefetch-status").textContent = p.disabled
                ? p.saveData
                  ? "省流量模式：已暫停背景預載。"
                  : "背景預載已關閉。"
                : p.total
                  ? `後續圖片已準備 ${p.ready}／${p.total} 張${p.skipped ? "；較大或未完成的檔案切換時再載入" : ""}`
                  : "這批沒有後續圖片。";
            },
          });
      };
      image.src = entry.url;
    };
    const ready = mediaLoader.peek(item, quality);
    if (ready) show(ready, false);
    else {
      if (quality === "original")
        void mediaLoader
          .get(item, "thumb")
          .then((entry) => show(entry, true))
          .catch(() => {});
      void mediaLoader
        .get(item, quality, { retry: force })
        .then((entry) => show(entry, false))
        .catch((e) => {
          if (imageId !== key) return;
          originalFailed = true;
          loaded = false;
          status.hidden = false;
          status.textContent =
            "原圖或縮圖未能確認載入，預覽仍可查看。請重試、略過，或到圖庫設定切換畫質。";
          $("screening-image-retry").hidden = false;
          renderButtons();
        });
    }
    renderButtons();
  }
  function updateImageLabel() {
    $("screening-zoom").setAttribute("aria-pressed", String(zoomed));
    $("screening-zoom").textContent = zoomed
      ? "縮回適合畫面"
      : ui().getImageQuality() === "original"
        ? "1:1 檢視原圖"
        : "放大看原圖";
  }
  function renderButtons() {
    const finished = state && state.cursor >= state.total,
      item = state?.current,
      working = sending || !!pending;
    regionEditor?.enabled(
      state?.mode === "fine" && loaded && !!item?.eligible && !working,
    );
    $("screening-region-layer").toggleAttribute(
      "hidden",
      state?.mode !== "fine" || !loaded,
    );
    $("screening-like").disabled = $("screening-dislike").disabled =
      working || !loaded || !item?.eligible;
    $("screening-save").disabled =
      working || !loaded || !item?.eligible || !tags.length;
    $("screening-skip").disabled = working || !state || finished;
    $("screening-undo").disabled = working || !state?.canUndo;
    $("screening-zoom").disabled = working || !item;
    $("screening-retry").hidden = !pending || sending;
    for (const input of $("screening-annotations").querySelectorAll(
      "input,textarea,button,select",
    ))
      input.disabled = working;
  }
  function render() {
    const mode = state?.mode || pending?.mode || setupMode || "coarse",
      fine = mode === "fine",
      finished = !!state && state.cursor >= state.total,
      item = state?.current;
    $("screening-title").textContent = fine ? "細分參考用途" : "粗篩圖片";
    $("screening-dialog").dataset.mode = mode;
    $("screening-scope-label").textContent = state
      ? scopeText(state.query)
      : "正在準備整理範圍";
    $("screening-position").textContent = state
      ? `已處理 ${state.cursor}／${state.total} 張`
      : "正在讀取進度…";
    $("screening-bar").max = state?.total || 1;
    $("screening-bar").value = state?.cursor || 0;
    const c = state?.counts || {};
    $("screening-counts").textContent = fine
      ? `已細分 ${c.saved || 0} · 略過 ${c.skipped || 0}`
      : `保留 ${c.liked || 0} · 封存 ${c.archived || 0} · 略過 ${c.skipped || 0}`;
    $("screening-finished").hidden = !finished;
    $("screening-image-wrap").hidden = finished || !item;
    $("screening-annotations").hidden = !fine || finished || !item;
    $("screening-like").hidden = $("screening-dislike").hidden =
      fine || finished;
    $("screening-save").hidden = !fine || finished;
    $("screening-skip").hidden = finished;
    $("screening-zoom").hidden = finished || !item;
    $("screening-next-stage").hidden = fine;
    $("screening-filename").textContent = item?.sources?.[0]?.filename || "";
    $("screening-help").textContent = fine
      ? "選擇用途，可框選／圈選後儲存。空白鍵略過，Z 復原。"
      : "左滑封存，右滑保留；方向鍵也能操作。空白鍵略過，Z 復原。";
    if (item && !item.eligible)
      setError(Error("這張圖片的狀態已變更。請確認後略過；不會覆蓋其他操作。"));
    if (state?.unavailable) {
      $("screening-image-status").hidden = false;
      $("screening-image-status").textContent =
        "原圖片已無法使用，可略過繼續。";
    }
    if (finished) {
      $("screening-image-status").hidden = true;
      $("screening-image-retry").hidden = true;
    }
    $("screening-save-status").textContent = sending
      ? "正在保存…"
      : pending
        ? "變更尚未確認，會自動重試。"
        : state
          ? "進度已保存到網站。"
          : "";
    if (item) loadImage();
    else {
      imageId = "";
      loaded = false;
      mediaLoader.stop();
    }
    renderButtons();
  }
  async function decide(action) {
    if (!state || pending || sending || state.cursor >= state.total) return;
    const item = state.current;
    if (action !== "skip" && (!loaded || !item?.eligible)) return;
    if (action === "save" && !tags.length) return;
    const payload = {
      requestId: crypto.randomUUID(),
      id: state.id,
      operation: "act",
      expectedVersion: state.version,
      hash: item?.id || state.unavailableHash,
      action,
      expectedReviewVersion: item?.reviewVersion,
      expectedReferenceVersion: item?.reference?.version,
      ...(action === "save" ? { tags: [...tags], notes, regions } : {}),
    };
    saveDraft();
    pending = payload;
    writeStore("pending", pending);
    setError(null);
    render();
    await sendPending();
  }
  async function undo() {
    if (!state?.canUndo || pending || sending) return;
    saveDraft();
    pending = {
      requestId: crypto.randomUUID(),
      id: state.id,
      operation: "undo",
      expectedVersion: state.version,
    };
    writeStore("pending", pending);
    setError(null);
    render();
    await sendPending();
  }
  async function sendPending() {
    if (!pending || sending) return;
    clearTimeout(retryTimer);
    sending = true;
    renderButtons();
    $("screening-save-status").textContent = "正在保存…";
    const operation = pending;
    try {
      const result = await ui().api("/api/screening", operation);
      if (pending?.requestId !== operation.requestId) return;
      if (operation.action === "save")
        writeStore("draft-" + operation.hash, null);
      pending = null;
      writeStore("pending", null);
      setError(null);
      accept(result);
    } catch (e) {
      if (e.network || e.status >= 500) {
        setError(e);
        retryTimer = setTimeout(() => void sendPending(), backoff);
        backoff = Math.min(30000, backoff * 2);
      } else {
        pending = null;
        writeStore("pending", null);
        setError(e);
        if (operation.operation !== "create") {
          try {
            const fresh = await ui().api("/api/screening/" + operation.id);
            accept(fresh);
            setError(e);
          } catch {}
        }
      }
    } finally {
      sending = false;
      render();
      renderTags();
    }
  }
  globalThis.GPT2WEBScreeningUI = {
    render(data, context) {
      if (!data.cloud) return;
      catalog = data;
      init();
      locked = context.busy;
      $("start-coarse").disabled = $("start-fine").disabled = locked;
      updateTags((data.referenceTags || []).map((t) => t.name));
      if (!recoveryChecked) {
        recoveryChecked = true;
        const saved = readStore("pending");
        if (saved?.requestId) {
          pending = saved;
          void sendPending();
        }
      }
    },
    decorate(card, image) {
      if (image.kind !== "image" || image.status !== "favorite") return;
      const body = card.querySelector(".card-body");
      const note = el("div", undefined, "reference-preview");
      const tags = image.reference?.tags || [];
      note.append(
        el(
          "span",
          image.reference?.completed ? "已細分" : "待細分",
          "reference-state",
        ),
      );
      for (const tag of tags.slice(0, 3))
        note.append(el("span", tag, "reference-chip"));
      body.append(note);
      const button = el("button", "參考用途", "reference-edit");
      button.type = "button";
      button.onclick = () => {
        setupMode = "fine";
        void createSession([image.id]);
      };
      body.append(button);
    },
  };
})();
