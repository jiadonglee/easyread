"use strict";
const el = id => document.getElementById(id);
let token, version, github, listedSource, remoteVersion, dirty = false;
const githubSync = "/api/writing/github/sync";
const paperId = new URLSearchParams(location.search).get("paper");
const endpoint = "/api/writing" + (paperId ? "?paper=" + encodeURIComponent(paperId) : "");
const fields = ["text", "comment", "suggestion"];
function render() {
  el("sync").hidden = !github;
  el("remote").hidden = !remoteVersion;
  if (github) el("source").textContent = github.repo + " · " + github.branch + " · " + github.path;
  el("preview").hidden = !el("suggestion").value;
}
async function post(path, data) {
  const response = await fetch(path, {method:"POST", headers:{"Content-Type":"application/json","X-Token":token},body:JSON.stringify(data)});
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}
function draft() {
  return Object.fromEntries(fields.map(key => [key, el(key).value]));
}
async function save(data) {
  const result = await post(endpoint, {...data, version, github});
  version = result.version;
  dirty = false;
}
async function run(action) {
  el("editor").disabled = true;
  try { await action(); }
  catch (err) { el("status").textContent = err.message; }
  finally { el("editor").disabled = false; render(); }
}
el("editor").oninput = event => {
  if (el("github").contains(event.target)) {
    if (event.target.id !== "texFile") el("picker").hidden = true;
    return;
  }
  dirty = true;
  el("suggestion").value = "";
  render();
  el("status").textContent = PR.t("有未保存的改动");
};
window.addEventListener("beforeunload", event => {
  if (dirty) { event.preventDefault(); event.returnValue = ""; }
});
el("save").onclick = () => run(async () => {
  await save(draft());
  el("status").textContent = PR.t("草稿已保存");
});
el("revise").onclick = () => run(async () => {
  const data = draft();
  if (!data.text.trim() || !data.comment.trim()) throw Error(PR.t("请填写正文和修改意见"));
  await save(data);
  el("status").textContent = PR.t("草稿已保存，正在改稿……");
  const result = await post("/api/writing/revise", data);
  el("suggestion").value = result.suggestion;
  dirty = true;
  await save(draft());
  el("status").textContent = PR.t("建议稿已保存，请审阅");
});
el("accept").onclick = () => run(async () => {
  const data = {text:el("suggestion").value, comment:"", suggestion:""};
  await save(data);
  fields.forEach(key => el(key).value = data[key]);
  el("status").textContent = PR.t("已采用，可以继续写或添加下一条意见");
});
(async () => {
  try {
    const response = await fetch(endpoint);
    if (!response.ok) throw Error(PR.t("无法打开草稿"));
    const data = await response.json();
    token = data.token;
    version = data.version || 0;
    github = data.github;
    fields.forEach(key => el(key).value = data[key] || "");
    if (paperId) {
      el("back").href = "/read/" + encodeURIComponent(paperId);
      el("back").textContent = PR.t("← 阅读原文");
      document.querySelector("h1").textContent = PR.t("PDF 改稿");
      el("paperTitle").textContent = data.title;
      el("paperTitle").hidden = el("notes").hidden = el("print").hidden = false;
    }
    render();
    el("editor").disabled = false;
    el("status").textContent = paperId && !data.version && !data.text ? PR.t("PDF 未提取到文字，可以粘贴正文或导入对应的 LaTeX。") : "";
  } catch (err) { el("status").textContent = err.message; }
})();

el("listTex").onclick = () => run(async () => {
  el("picker").hidden = true;
  el("status").textContent = PR.t("正在读取仓库……");
  const {files, truncated, repo, branch} = await post("/api/writing/github", {repo: el("repo").value, branch: el("branch").value});
  listedSource = {repo, branch};
  el("texFile").replaceChildren(...files.map(file => new Option(file.path, file.blob)));
  el("picker").hidden = !files.length;
  el("status").textContent = (files.length ? PR.t("请选择要编辑的源文件") : PR.t("没有找到 .tex 文件")) +
    (truncated ? PR.t("（GitHub 只返回了部分目录）") : "");
});
el("loadTex").onclick = () => run(async () => {
  const file = el("texFile").selectedOptions[0];
  if (fields.some(key => el(key).value) && !confirm(PR.t("用 {path} 替换并保存当前正文、批注和建议稿？", {path:file.text}))) return;
  el("status").textContent = PR.t("正在读取源文件……");
  const {text} = await post("/api/writing/github", {repo: listedSource.repo, blob: file.value});
  github = {...listedSource, path: file.text, blob: file.value};
  remoteVersion = null;
  el("text").value = text;
  el("comment").value = el("suggestion").value = "";
  dirty = true;
  el("github").open = false;
  await save(draft());
  el("status").textContent = PR.t("已导入并关联 {path}", {path:file.text});
});

el("notes").onclick = () => run(async () => {
  const response = await fetch(endpoint);
  if (!response.ok) throw Error(PR.t("无法读取批注"));
  const data = await response.json();
  const extra = data.notes.filter(note => !el("comment").value.split("\n\n").includes(note));
  if (extra.length) {
    el("comment").value = [el("comment").value, ...extra].filter(Boolean).join("\n\n");
    el("comment").dispatchEvent(new Event("input", {bubbles:true}));
  }
  el("status").textContent = extra.length ? PR.t("已加入阅读页批注，请核对后改稿") : PR.t("没有可加入的新批注");
});
el("print").onclick = () => {
  el("printText").textContent = el("text").value;
  window.print();
};

async function applyRemote(replaceText) {
  const next = remoteVersion;
  if (replaceText) el("text").value = next.text;
  github = next.source;
  el("suggestion").value = "";
  dirty = true;
  await save(draft());
  remoteVersion = null;
  el("status").textContent = replaceText ? PR.t("已拉取 GitHub 正文") : PR.t("已保留当前正文，下一次推送将基于远端版本");
}
el("pull").onclick = () => run(async () => {
  el("status").textContent = PR.t("正在读取 GitHub…");
  const result = await post(githubSync, {action:"pull", source:github});
  if (result.source.blob === github.blob) {
    remoteVersion = null;
    el("status").textContent = PR.t("GitHub 上没有新版本");
    return;
  }
  remoteVersion = result;
  const current = el("text").value;
  if (current === result.baseText || current === result.text) return applyRemote(true);
  el("remoteText").value = result.text;
  el("status").textContent = PR.t("两边都有修改。请对照远端版本，合并到正文后再选用哪个版本。");
});
el("takeRemote").onclick = () => run(async () => {
  if (confirm(PR.t("用 GitHub 上的版本替换当前正文？"))) await applyRemote(true);
});
el("merge").onclick = () => run(async () => {
  if (confirm(PR.t("确认保留当前正文？下次推送会用它更新 GitHub 文件。"))) await applyRemote(false);
});
el("push").onclick = () => run(async () => {
  if (!confirm(PR.t("提交当前正文到 {repo} 的 {branch} 分支？", github))) return;
  await save(draft());
  el("status").textContent = PR.t("正在推送到 GitHub…");
  const result = await post(githubSync, {action:"push", source:github, text:el("text").value});
  github = result.source;
  remoteVersion = null;
  dirty = true;
  await save(draft());
  el("status").textContent = result.commit ? PR.t("已推送 · {commit}", {commit:result.commit.slice(0, 7)}) : PR.t("正文已与 GitHub 一致");
});
