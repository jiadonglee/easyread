/* 改译文：双击一段或按 E，原地变成编辑框。草稿随手存在浏览器里，误关页面也能找回。 */
(function (PR) {
  "use strict";
  PR.editingKey = null;
  const draftKey = (key) => "pr-draft-" + PR.paperKey + "-" + key;

  PR.editOriginal = function (id, key, selection) {
    const block = document.getElementById("b-" + id);
    if (!block) return;
    PR.toggleEn(id, true);
    const source = block.querySelector('[data-key="' + CSS.escape(key + "#en") + '"]') ||
      block.querySelector('.en-main[data-key="' + CSS.escape(key) + '"]');
    if (source) PR.editZh(source, selection, key + "#en");
  };

  PR.editZh = function (zh, selection, editKey) {
    if (PR.editingKey) return;
    PR.hideBlockbar && PR.hideBlockbar();
    const key = editKey || zh.dataset.key;
    const source = key.endsWith("#en");
    const blockId = zh.closest(".blk").dataset.id;
    const current = PR.textFor(key);
    const draft = PR.ls.get(draftKey(key), null);
    const edited = !!PR.editOf(key);
    PR.editingKey = key;
    const wrapEl = PR.el("div", { class: "editor-wrap" });
    const ta = PR.el("textarea", { class: "editor", spellcheck: "false", "aria-label": (source ? PR.t("编辑原文") : PR.t("编辑译文")) });
    ta.value = draft != null && draft !== current ? draft : current;
    const bar = PR.el("div", { class: "editor-bar" },
      "<span>" + (draft != null && draft !== current ? PR.t("已恢复上次没保存的草稿 · ") : "") + PR.t("Ctrl+Enter 保存 · Esc 取消 · 支持 $公式$、**粗体**") + "</span>" +
      '<span class="grow"></span>' + (edited ? '<button data-e="revert">' + (source ? PR.t("恢复原文") : PR.t("恢复译者稿")) + "</button>" : "") +
      '<button data-e="cancel">' + PR.t("取消") + '</button><button data-e="save" class="primary">' + PR.t("保存") + "</button>");
    wrapEl.append(ta);
    if (PR.canAsk() && PR.state.paper.meta?.source_type !== "web") {
      const hint = PR.el("textarea", {class:"input", rows:"2", placeholder:PR.t("给 AI 的修改意见，可用中文")});
      const revise = PR.el("button", {class:"btn sm", type:"button"}, PR.t("按意见改写"));
      if (selection) {
        const excerpt = PR.el("div", {class:"hint"});
        excerpt.textContent = (selection.translated ? PR.t("选中的译文：") : PR.t("选中文字：")) + selection.quote;
        wrapEl.append(excerpt);
      }
      wrapEl.append(hint, revise);
      revise.onclick = async () => {
        if (!hint.value.trim()) { hint.focus(); return; }
        const start = ta.selectionStart, end = ta.selectionEnd;
        const part = start !== end;
        const text = part ? ta.value.slice(start, end) : ta.value;
        const focus = !part && selection ? PR.t("只改选中文字对应的部分：") + selection.quote + "\n" : "";
        revise.disabled = ta.readOnly = true;
        revise.textContent = PR.t("正在改写…");
        try {
          const result = await PR.api("/api/writing/revise", {method:"POST",body:{text, comment:focus + hint.value, suggestion:""}});
          if (!wrapEl.isConnected) return;
          if (part) ta.setRangeText(result.suggestion, start, end, "select");
          else ta.value = result.suggestion;
          ta.dispatchEvent(new Event("input"));
          PR.toast(PR.t("改写已填入，可继续编辑或保存"));
        } catch (err) { PR.toast(PR.esc(err.message)); }
        finally { ta.readOnly = revise.disabled = false; revise.textContent = PR.t("按意见改写"); }
      };
    }
    wrapEl.append(bar);
    const webMount = source ? null : PR.webEditorMount?.(key);
    (webMount || zh).replaceChildren(wrapEl);
    PR.autosize(ta);
    ta.focus();
    if (selection && !selection.translated) {
      const q = selection.quote;
      const at = ta.value.startsWith(q, selection.offset) ? selection.offset :
        (ta.value.indexOf(q) === ta.value.lastIndexOf(q) ? ta.value.indexOf(q) : -1);
      if (at >= 0) ta.setSelectionRange(at, at + q.length);
    }
    const saveDraft = PR.debounce(() => PR.ls.set(draftKey(key), ta.value), 400);
    ta.addEventListener("input", () => { PR.autosize(ta); saveDraft(); PR.layoutMargin(); });

    const finish = (action) => {
      saveDraft.cancel();
      PR.editingKey = null;
      PR.ls.del(draftKey(key));
      const agent = PR.agentText(key);
      if (action === "save") {
        const text = ta.value.replace(/\s+$/, "");
        if (text === agent) { if (edited) PR.commit({ op: "edit", block: key, zh: null }); }
        else if (text !== current || PR.isStale(key)) PR.commit({ op: "edit", block: key, zh: text, base: PR.hashText(agent) });
      } else if (action === "revert") PR.commit({ op: "edit", block: key, zh: null });
      PR.webEditorFinish?.(key);
      PR.renderBlock(blockId);
      PR.applyMarks(blockId);
      PR.renderMargin();
    };
    bar.addEventListener("click", (e) => { const b = e.target.closest("[data-e]"); if (b) finish(b.dataset.e); });
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); finish("cancel"); }
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finish("save"); }
    });
  };

  document.addEventListener("dblclick", (e) => {
    const zh = e.target.closest("#paper .en[data-key], #paper .en-title[data-key], #paper .zh[data-key]");
    if (!zh || e.target.closest("a, button, textarea") || zh.closest(".blk-references")) return;
    getSelection().removeAllRanges();
    PR.$("#selbar").classList.remove("open");
    PR.editZh(zh, null, PR.isEnEl(zh) && zh.classList.contains("en-main") ? zh.dataset.key + "#en" : undefined);
  });

  /* 我改过、译者稿后来又变了 */
  PR.showStale = function (zh) {
    const key = zh.dataset.key;
    const agent = PR.agentText(key);
    PR.popover(zh, '<div class="hd">' + PR.t("译者稿（更新后）") + '</div><div class="cap">' + PR.md(agent) + "</div>" +
      '<div class="hd" style="margin-top:10px">' + PR.t("你的版本") + '</div><div class="cap">' + PR.md(PR.textFor(key)) + "</div>" +
      '<div style="display:flex;gap:8px;margin-top:10px"><button class="btn sm line" data-st="agent">' + PR.t("换成译者稿") + '</button><button class="btn sm line" data-st="mine">' + PR.t("保留我的") + "</button></div>", { sticky: true, wide: true });
    PR.$("#popover").onclick = (ev) => {
      const b = ev.target.closest("[data-st]");
      if (!b) return;
      PR.hidePopover();
      if (b.dataset.st === "agent") PR.commit({ op: "edit", block: key, zh: null });
      else PR.commit({ op: "edit", block: key, zh: PR.textFor(key), base: PR.hashText(agent) });
      const id = key.split("#")[0];
      PR.renderBlock(id); PR.applyMarks(id);
    };
  };

  /* 术语一键替换：在我的版本里把旧译法换成新译法（写成我的修改，不动译者稿） */
  PR.replaceTerm = function (from, to, dryRun) {
    if (!from || from === to) return 0;
    const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const guard = to.startsWith(from) ? "(?!" + to.slice(from.length).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")" : "";
    const re = new RegExp(esc + guard, "g");
    let n = 0;
    for (const b of PR.state.paper.blocks || []) {
      for (const key of PR.blockKeys(b)) {
        const cur = PR.textFor(key);
        const parts = cur.split(/(\$[^$]*\$)/);  // 公式里不替换
        let hits = 0;
        const next = parts.map((p, i) => (i % 2 ? p : p.replace(re, () => { hits++; return to; }))).join("");
        if (!hits) continue;
        n += hits;
        if (!dryRun) PR.commit({ op: "edit", block: key, zh: next, base: PR.hashText(PR.agentText(key)) });
      }
    }
    if (!dryRun && n) PR.rerenderKeepingPlace();
    return n;
  };
})(window.PR);
