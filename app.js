const CHINA_MIRRORS = { macosUrl: "", windowsUrl: "", panUrl: "", panCode: "" };
// 只需将上方引号内换成可信 HTTPS 链接及提取码，留空即隐藏。每次发版同步镜像与官方清单。
(() => {
  "use strict";
  const repo = "https://github.com/DK-berry/openFOLIO";
  const latest = "https://api.github.com/repos/DK-berry/openFOLIO/releases/latest";
  const one = s => document.querySelector(s);
  const all = s => Array.from(document.querySelectorAll(s));
  let lang, timer;
  const t = (zh, en) => lang === "zh" ? zh : en;
  const original = new Map(all("[data-en], [data-alt]").map(el => [el, el.hasAttribute("data-alt") ? el.alt : el.textContent]));
  function chooseLanguage(value) {
    lang = value === "zh" ? "zh" : "en";
    document.documentElement.lang = t("zh-CN", "en");
    document.title = t("openFOLIO · 本地优先的科研工作台", "openFOLIO · A local-first research workspace");
    one('meta[name="description"]').content = t("用 openFOLIO 追踪刊会、对照阅读、剪藏图表和演示。MIT 开源，支持 macOS 与 Windows。", "Follow venues, compare PDFs, clip figures and present with openFOLIO. Free and open source for macOS and Windows.");
    original.forEach((zh, el) => {
      if (el.hasAttribute("data-alt")) el.alt = t(zh, el.dataset.alt);
      else el.textContent = t(zh, el.dataset.en);
    });
    all("[data-lang]").forEach(el => el.setAttribute("aria-pressed", el.dataset.lang === lang));
    all(".screen").forEach(labelPreview);
    one("#toast").textContent = "";
    renderMirrors();
    try { localStorage.setItem("openfolio-language", lang); } catch {}
  }
  let initial;
  try { initial = localStorage.getItem("openfolio-language"); } catch {}
  if (!["zh","en"].includes(initial)) initial = /^zh/i.test(navigator.language) ? "zh" : "en";
  all("[data-lang]").forEach(el => el.onclick = () => chooseLanguage(el.dataset.lang));

  function mirrorURL(value) {
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && !url.username && !url.password) return url.href;
    } catch {}
  }
  function renderMirrors() {
    const box = one("#mirrors");
    box.replaceChildren();
    const { macosUrl, windowsUrl, panUrl, panCode } = CHINA_MIRRORS;
    const links = [[macosUrl,t("macOS 备用下载","Mac mirror")],[windowsUrl,t("Windows 备用下载","Windows mirror")],[panUrl,t("网盘下载","Shared folder")]];
    for (const [url, name] of links) {
      const href = mirrorURL(url);
      if (!href) continue;
      const link = document.createElement("a");
      link.href = href;
      link.textContent = name + " ↗";
      link.rel = "noreferrer";
      box.append(link);
    }
    box.hidden = !box.childElementCount;
    if (box.hidden) return;
    if (mirrorURL(panUrl) && panCode.trim()) {
      const copy = document.createElement("button");
      copy.textContent = t("复制提取码 ","Copy access code ") + panCode;
      copy.onclick = () => copyText(panCode.trim());
      box.append(copy);
    }
    const note = document.createElement("p");
    note.textContent = t("备用源可能稍晚更新。请确认版本，按对应版本的官方清单校验。", "Mirrors may lag. Check the version and use the matching official checksum list.");
    box.append(note);
  }

  // Only replace the complete, usable static release when all three files agree.
  async function refreshRelease() {
    if (!window.fetch || !window.AbortController) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4200);
    try {
      const res = await fetch(latest, {signal:controller.signal, credentials:"omit", referrerPolicy:"no-referrer"});
      if (!res.ok) return;
      const {tag_name:tag, draft, prerelease, assets} = await res.json();
      if (draft !== false || prerelease !== false || typeof tag !== "string" || !/^v\d+\.\d+\.\d+$/.test(tag) || !Array.isArray(assets)) return;
      const version = tag.slice(1);
      // A cached response must never roll back the complete static release.
      const floor = one("[data-version]").textContent.slice(1).split(".").map(Number);
      const parts = version.split(".").map(Number);
      if (!parts.every(Number.isSafeInteger) || parts.join(".") !== version) return;
      const changed = parts.findIndex((n, i) => n !== floor[i]);
      if (changed !== -1 && parts[changed] < floor[changed]) return;
      const files = {
        mac: "openFOLIO_" + version + "_arm64.dmg",
        windows: "openFOLIO-" + version + "-windows-x86_64-setup.exe",
        sums: "SHA256SUMS.txt"
      };
      const folder = repo + "/releases/download/" + tag + "/";
      const sizes = {};
      for (const [key, file] of Object.entries(files)) {
        const asset = assets.find(a => a.name === file && a.browser_download_url === folder + file);
        if (!asset || asset.state !== "uploaded" || !Number.isSafeInteger(asset.size) || asset.size <= 0) return;
        if (key !== "sums") {
          sizes[key] = (asset.size / 1048576).toFixed(1) + " MB";
        }
      }
      if (changed !== -1) all("[data-this-release]").forEach(node => node.hidden = true);
      all("[data-version]").forEach(node => node.textContent = tag);
      all("[data-tag]").forEach(link => link.href = repo + "/releases/tag/" + tag);
      for (const [key, file] of Object.entries(files)) {
        one("#" + key).href = folder + file;
        if (sizes[key]) one("#" + key + "-size").textContent = sizes[key];
      }
      one("#mac-hash").textContent = 'shasum -a 256 "' + files.mac + '"';
      one("#windows-hash").textContent = 'Get-FileHash -Algorithm SHA256 -LiteralPath ".\\' + files.windows + '"';
    } catch { /* The static release remains ready, even offline. */ }
    finally { clearTimeout(timeout); }
  }

  let selectedManually = false;
  const tabs = all('[role="tab"]');
  function guide(active) {
    tabs.forEach(tab => {
      const selected = active === tab;
      tab.setAttribute("aria-selected", selected);
      tab.tabIndex = selected ? 0 : -1;
      one("#" + tab.getAttribute("aria-controls")).hidden = !selected;
    });
  }
  tabs.forEach((tab,i) => {
    tab.onclick = () => { selectedManually = true; guide(tab); };
    tab.onkeydown = e => {
      if (!["ArrowLeft","ArrowRight","Home","End"].includes(e.key)) return;
      e.preventDefault();
      const next = tabs[e.key === "Home" ? 0 : e.key === "End" ? 1 : 1 - i];
      next.click();
      next.focus();
    };
  });
  function prefer(id) {
    for (const name of ["mac","windows"]) one("#" + name).classList.toggle("primary", id === name);
    if (id && !selectedManually) guide(one("#" + id + "-tab"));
  }
  async function detectPlatform() {
    const data = navigator.userAgentData;
    const agent = navigator.userAgent;
    const platform = data?.platform || navigator.platform || "";
    if (data?.mobile || /Android|iPhone|iPad|iPod/i.test(agent) || (/Mac/i.test(platform) && navigator.maxTouchPoints > 0)) return;
    const system = /Windows/i.test(agent) ? "windows" : /Macintosh/i.test(agent) ? "mac" :
      /Win/i.test(platform) ? "windows" : /Mac/i.test(platform) ? "mac" : "";
    if (!system) return;
    // Some browsers report Intel for every Mac. Keep the architecture label visible.
    prefer(system);
    if (!data?.getHighEntropyValues) return;
    try {
      const {architecture, bitness} = await data.getHighEntropyValues(["architecture","bitness"]);
      if (bitness === "32" || (architecture && architecture !== (system === "mac" ? "arm" : "x86"))) prefer("");
    } catch {}
  }

  async function copyText(value) {
    let success = false;
    try { await navigator.clipboard.writeText(value); success = true; }
    catch {
      const tmp = document.createElement("textarea");
      tmp.value = value;
      tmp.style.cssText = "position:fixed;top:0;opacity:0;font-size:16px";
      document.body.append(tmp);
      tmp.select();
      tmp.setSelectionRange(0, value.length);
      try { success = document.execCommand("copy"); } catch {}
      tmp.remove();
    }
    if (!success) {
      one("#copy-text").value = value;
      one("#manual").showModal();
      one("#copy-text").select();
      return;
    }
    clearTimeout(timer);
    one("#toast").textContent = t("已复制 ✓", "Copied ✓");
    timer = setTimeout(() => one("#toast").textContent = "", 2300);
  }
  one("#share").onclick = () => {
    const here = new URL(location.href);
    here.search = here.hash = "";
    const local = !/^https?:$/.test(here.protocol) || ["localhost","127.0.0.1","[::1]"].includes(here.hostname);
    copyText(local ? repo + "/releases/latest" : here.href);
  };
  all("[data-copy]").forEach(btn => btn.onclick = () => copyText(one("#" + btn.dataset.copy).textContent));
  function labelPreview(btn) {
    btn.setAttribute("aria-label", t("放大查看 · ", "Enlarge · ") + btn.querySelector("img:not([hidden])").alt);
  }
  all("[data-image]").forEach(btn => btn.onclick = () => {
    const group = btn.closest("article");
    const choices = Array.from(group.querySelectorAll("[data-image]"));
    const screen = group.querySelector(".screen");
    choices.forEach(el => el.setAttribute("aria-pressed", el === btn));
    screen.querySelectorAll("img").forEach((img,i) => img.hidden = choices[i] !== btn);
    screen.dataset.open = btn.dataset.image;
    labelPreview(screen);
  });
  const viewer = one("#lightbox");
  const enlarged = viewer.querySelector("img");
  all(".screen").forEach(btn => btn.onclick = () => {
    const img = btn.querySelector("img:not([hidden])");
    enlarged.classList.remove("large");
    enlarged.src = img.src;
    enlarged.alt = img.alt;
    viewer.setAttribute("aria-label", img.alt);
    viewer.showModal();
    viewer.querySelector("div").scrollTo(0,0);
  });
  enlarged.onclick = () => enlarged.classList.toggle("large");
  viewer.onclick = e => { if (e.target === viewer) viewer.close(); };
  chooseLanguage(initial);
  guide(one("#mac-tab"));
  detectPlatform();
  refreshRelease();
})();
