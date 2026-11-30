/* 导入：对话框（选文件 / 链接）+ 把 PDF 拖进窗口任何地方 + 在页面上直接粘贴链接。 */
(function (PR) {
  "use strict";
  const L = PR.lib;
  const dlg = PR.$("#importDlg");
  const SCOPES = [["all", "全文"], ["body", "正文（到参考文献为止）"], ["first", "前几页"]];

  const pref = () => Object.assign({ auto: true, scope: "all", first: 10 }, PR.ls.get("easyread-import", {}));
  const savePref = (p) => PR.ls.set("easyread-import", Object.assign(pref(), p));

  PR.openImport = function (ref) {
    const p = pref();
    const off = L.engine === "none";
    dlg.querySelector(".dialog").innerHTML =
      "<h2>导入论文</h2>" +
      '<div class="dropzone" id="pick">' + PR.icon("upload") + '<div class="big">选择 PDF，或拖到这里</div><div class="hint">可以一次选多个；同一个文件不会重复导入</div></div>' +
      '<div class="or">或者</div>' +
      '<label class="field"><span>链接、arXiv 编号、DOI 或论文标题</span><div class="inline"><input class="input" id="arxivRef" placeholder="2411.00640 · 10.18653/v1/N19-1423 · 论文网页链接 · 论文标题">' +
      '<button class="btn accent" id="arxivGo">导入</button></div></label>' +
      '<details id="githubImport"><summary>从 GitHub 导入</summary>' +
      '<label class="field"><span>GitHub 仓库</span><input class="input" id="githubRepo" placeholder="owner/repo 或仓库首页链接"></label>' +
      '<label class="field"><span>分支（可选）</span><input class="input" id="githubBranch" placeholder="默认分支"></label>' +
      '<button class="btn" id="githubFind">查找文件</button><p id="githubStatus" class="hint" role="status"></p>' +
      '<div id="githubFiles" hidden><label class="field" id="githubModeField"><span>导入来源</span>' +
      '<select class="input" id="githubMode"><option value="tex">从 LaTeX 编译</option><option value="pdf">使用仓库里的 PDF</option></select></label>' +
      '<label class="field" id="githubPdfField"><span>论文 PDF</span><select class="input" id="githubPdf"></select></label>' +
      '<label class="field" id="githubTexField"><span id="githubTexLabel">主 LaTeX 文件</span><select class="input" id="githubTex"></select></label></div></details>' +
      '<div class="imp-opts"><label class="check"><input type="checkbox" id="autoTr"' + (p.auto && !off ? " checked" : "") + (off ? " disabled" : "") + ">导入后翻译</label>" +
      '<div class="seg" id="scopeSeg">' + SCOPES.map(([k, l]) => '<button data-scope="' + k + '" class="' + (p.scope === k ? "on" : "") + '">' + l + "</button>").join("") + "</div>" +
      '<span class="first-n"' + (p.scope === "first" ? "" : " hidden") + '><input class="input" id="firstN" type="number" min="1" value="' + p.first + '"> 页</span></div>' +
      '<p class="hint" style="margin-top:8px">用 ' + PR.esc(L.engineLabel || "（未设置）") + ' 翻译 · <button class="linkish" id="impEngine">换引擎</button>。长论文可以先译正文，附录之后在详情里点“继续翻译”。</p>' +
      '<div class="actions import-actions"><button class="btn" id="impClose">关闭</button>' +
      '<button class="btn accent" id="githubGo" disabled hidden>导入 PDF</button></div>';
    const githubPanel = PR.$("#githubImport");
    const githubButton = PR.$("#githubGo");
    githubPanel.addEventListener("toggle", () => { githubButton.hidden = !githubPanel.open; });
    if (ref && /^https:\/\/github\.com\/[^/]+\/[^/]+\/?$/i.test(ref)) {
      githubPanel.open = true;
      PR.$("#githubRepo").value = ref;
      findGithub(PR.$("#githubFind"));
      ref = "";
    }
    dlg.classList.add("open");
    setTimeout(() => { const i = PR.$("#arxivRef"); if (ref) i.value = ref; i.focus(); }, 50);
  };
  const close = () => dlg.classList.remove("open");
  function opts() {
    const p = pref();
    const c = PR.$("#autoTr");
    const auto = c ? c.checked : p.auto && L.engine !== "none";
    const scope = p.scope === "first" ? "first:" + Math.max(1, +p.first || 10) : p.scope;
    return { translate: auto, scope };
  }

  dlg.addEventListener("click", (e) => {
    if (e.target === dlg || e.target.closest("#impClose")) close();
    if (e.target.closest("#pick")) PR.$("#fileInput").click();
    if (e.target.closest("#arxivGo")) importRef(PR.$("#arxivRef").value);
    if (e.target.closest("#githubFind")) findGithub(e.target.closest("#githubFind"));
    if (e.target.closest("#githubGo")) importGithub(e.target.closest("#githubGo"));
    if (e.target.closest("#impEngine")) { close(); PR.openSettings(); }
    const s = e.target.closest("[data-scope]");
    if (s) {
      savePref({ scope: s.dataset.scope });
      PR.$$("[data-scope]", dlg).forEach((b) => b.classList.toggle("on", b === s));
      PR.$(".first-n", dlg).hidden = s.dataset.scope !== "first";
    }
  });
  dlg.addEventListener("input", (e) => {
    if (e.target.matches("#githubRepo, #githubBranch")) {
      PR.$("#githubFiles").hidden = true;
      PR.$("#githubGo").disabled = true;
    }
  });
  dlg.addEventListener("change", (e) => {
    if (e.target.id === "githubMode") updateGithubMode();
    if (e.target.id === "autoTr") savePref({ auto: e.target.checked });
    if (e.target.id === "firstN") savePref({ first: +e.target.value || 10 });
  });
  dlg.addEventListener("keydown", (e) => { if (e.target.id === "arxivRef" && e.key === "Enter") importRef(e.target.value); if (e.key === "Escape") close(); });
  PR.$("#importBtn").onclick = () => PR.openImport();
  PR.$("#fileInput").addEventListener("change", (e) => { importFiles(Array.from(e.target.files)); e.target.value = ""; });

  let githubSource;
  async function findGithub(button) {
    const status = PR.$("#githubStatus");
    const filesBox = PR.$("#githubFiles");
    filesBox.hidden = true;
    const importButton = PR.$("#githubGo");
    importButton.disabled = true;
    button.disabled = true;
    status.textContent = "正在查找 GitHub 文件…";
    try {
      const repo = PR.$("#githubRepo");
      const branch = PR.$("#githubBranch");
      const query = {repo: repo.value, branch: branch.value};
      const result = await PR.api("/api/import-github/files", {method:"POST", body:query});
      if (!button.isConnected || repo.value !== query.repo || branch.value !== query.branch) return;
      githubSource = result;
      const options = extension => result.files.filter(f => f.path.toLowerCase().endsWith(extension))
        .map(f => new Option(f.path, f.blob));
      const pdfs = options(".pdf");
      const sources = options(".tex");
      PR.$("#githubPdf").replaceChildren(...pdfs);
      PR.$("#githubTex").replaceChildren(...(pdfs.length ? [new Option("暂不关联", "")] : []), ...sources);
      PR.$("#githubModeField").hidden = !(pdfs.length && sources.length);
      PR.$("#githubMode").value = sources.length ? "tex" : "pdf";
      filesBox.hidden = !result.files.length;
      importButton.disabled = !result.files.length;
      updateGithubMode();
    } catch (err) { status.textContent = err.message; }
    finally { button.disabled = false; }
  }

  function updateGithubMode() {
    const compiling = PR.$("#githubMode").value === "tex";
    const pdf = PR.$("#githubPdf");
    const tex = PR.$("#githubTex");
    const optional = tex.querySelector('option[value=""]');
    if (optional) {
      optional.hidden = optional.disabled = compiling;
      if (compiling && !tex.value) tex.selectedIndex = 1;
    }
    PR.$("#githubPdfField").hidden = compiling || !pdf.length;
    PR.$("#githubTexField").hidden = !tex.length;
    PR.$("#githubTexLabel").textContent = compiling ? "主 LaTeX 文件" : "关联 LaTeX 源文件（可选）";
    PR.$("#githubGo").textContent = compiling ? "导入 LaTeX" : "导入 PDF";
    PR.$("#githubStatus").textContent = (!githubSource.files.length ? "这个分支没有 PDF 或 LaTeX 文件。" :
      compiling ? "选择主 .tex，EasyRead 会自动编译并按下方设置翻译。" : "选择要导入的 PDF。") +
      (githubSource.truncated ? " GitHub 只返回了部分目录。" : "");
  }

  async function importGithub(button) {
    const status = PR.$("#githubStatus");
    const selected = id => {
      const option = PR.$(id).selectedOptions[0];
      return option && option.value ? {path:option.text, blob:option.value} : null;
    };
    const {repo, branch} = githubSource;
    const compiling = PR.$("#githubMode").value === "tex";
    const pdf = compiling ? null : selected("#githubPdf");
    const tex = selected("#githubTex");
    if (compiling ? !tex : !pdf) return;
    button.disabled = true;
    status.textContent = pdf ? "正在导入…" : "正在下载并编译 LaTeX…";
    try {
      const result = await PR.api("/api/import-github", {method:"POST", body:{repo, branch, pdf, tex, ...opts()}});
      if (button.isConnected) close();
      await L.load();
      L.select(result.id);
      const note = tex ? (result.linked ? "，已关联 LaTeX 源文件" : "，保留已有改稿") : "";
      PR.toast((result.new ? "已从 GitHub 导入" : "这篇已经在库里了") + note,
        {label:"打开", fn:() => L.openReader(result.id)}, 6000);
    } catch (err) { status.textContent = err.message; }
    finally { button.disabled = false; }
  }

  async function importFiles(files) {
    const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
    if (!pdfs.length) return PR.toast("只支持 PDF 文件");
    close();
    const o = opts();
    let last = null;
    for (const [k, f] of pdfs.entries()) {
      PR.toast("正在导入 " + (k + 1) + "/" + pdfs.length + "：" + PR.esc(f.name), null, 60000);
      try {
        const r = await PR.api("/api/import?translate=" + (o.translate ? 1 : 0) + "&scope=" + encodeURIComponent(o.scope) + "&name=" + encodeURIComponent(f.name), { method: "POST", body: f });
        last = r.id;
        if (!r.new) PR.toast("《" + PR.esc(f.name) + "》已经在库里了");
      } catch (e) { PR.toast("导入失败：" + PR.esc(e.message)); }
    }
    await L.load();
    if (last) { L.select(last); PR.toast("已导入 " + pdfs.length + " 篇" + (o.translate ? "，后台开始翻译" : ""), { label: "打开", fn: () => L.openReader(last) }, 6000); }
  }

  async function importRef(ref) {
    ref = (ref || "").trim();
    if (!ref) return;
    const btn = PR.$("#arxivGo");
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin"></span> 查找中'; }
    else PR.toast('<span class="spin"></span> 正在查找并下载 ' + PR.esc(ref), null, 60000);
    const o = opts();
    try {
      const r = await PR.api("/api/import-url", { method: "POST", body: { ref, translate: o.translate, scope: o.scope } });
      close();
      await L.load();
      L.select(r.id);
      PR.toast(r.new ? "已导入" + (o.translate ? "，后台开始翻译" : "") : "这篇已经在库里了", { label: "打开", fn: () => L.openReader(r.id) }, 6000);
    } catch (e) {
      PR.toast("导入失败：" + PR.esc(e.message), null, 8000);
      if (btn) { btn.disabled = false; btn.textContent = "导入"; }
    }
  }
  PR.importRef = importRef;

  /* 在文献库页面直接 Ctrl+V 一个链接或 arXiv 编号 */
  document.addEventListener("paste", (e) => {
    if (e.target.closest("input, textarea, [contenteditable]") || PR.$(".dialog-backdrop.open")) return;
    const files = Array.from(e.clipboardData.files || []);
    if (files.length) { e.preventDefault(); return importFiles(files); }
    const t = (e.clipboardData.getData("text") || "").trim();
    if (/^(https?:\/\/\S+|(arxiv:)?\d{4}\.\d{4,5}(v\d+)?|(doi:\s*)?10\.\d{4,9}\/\S+)$/i.test(t)) { e.preventDefault(); PR.openImport(t); }
  });

  /* 拖进窗口任何地方都能导入 */
  let depth = 0;
  const overlay = PR.$("#dropOverlay");
  const hasFiles = (e) => Array.from(e.dataTransfer && e.dataTransfer.types || []).includes("Files");
  window.addEventListener("dragenter", (e) => { if (!hasFiles(e)) return; depth++; overlay.classList.add("on"); });
  window.addEventListener("dragleave", () => { depth = Math.max(0, depth - 1); if (!depth) overlay.classList.remove("on"); });
  window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; overlay.classList.remove("on");
    importFiles(Array.from(e.dataTransfer.files));
  });
})(window.PR);
