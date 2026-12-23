// Headless Chrome test for the Paste button and the search outcome box.
//
//   RIS_PPTR=/path/to/node_modules/puppeteer-core node tests/browser_outcome.mjs
//
// Env:
//   RIS_PPTR    puppeteer-core directory or entry file (default: normal lookup)
//   RIS_CHROME  Chrome binary (default: /Applications/Google Chrome.app)
//   RIS_SHOTS   directory for screenshots (default: none are saved)
//   RIS_ONLY    run only scenarios whose name contains this text
//
// Nothing leaves the machine: Chrome resolves no host except 127.0.0.1, in any
// tab. The clipboard and the share sheet are stubbed, so the real clipboard of
// the person running this is never read or written.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = process.env.RIS_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = process.env.RIS_SHOTS || "";
const ONLY = process.env.RIS_ONLY || "";
const GUIDE = "/reverse-image-search-no-results";
const ENGINES = ["Google Lens", "Yandex", "Bing Visual Search", "TinEye"];

async function loadPuppeteer() {
  const want = process.env.RIS_PPTR;
  try {
    let mod;
    if (want) {
      const entry = createRequire(import.meta.url).resolve(path.resolve(want));
      mod = await import(pathToFileURL(entry).href);
    } else {
      mod = await import("puppeteer-core");
    }
    return mod.launch ? mod : mod.default;
  } catch (err) {
    if (/Cannot find|MODULE_NOT_FOUND/.test(String(err.code) + err.message)) return null;
    throw err;
  }
}

const puppeteer = await loadPuppeteer();
if (!puppeteer) { console.log("SKIP: puppeteer-core not found. Set RIS_PPTR to its directory."); process.exit(0); }
if (!fs.existsSync(CHROME)) { console.log("SKIP: Chrome not found at " + CHROME + ". Set RIS_CHROME."); process.exit(0); }

// ------------------------------------------------------------------ reporting
let passed = 0;
const failures = [];
let scope = "";
function check(name, ok, detail) {
  if (ok) { passed++; return true; }
  const line = `[${scope}] ${name}` + (detail === undefined ? "" : "\n       got: " + JSON.stringify(detail));
  failures.push(line);
  console.log("  FAIL " + line);
  return false;
}
const eq = (name, got, want) => check(`${name} (want ${JSON.stringify(want)})`, got === want, got);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --------------------------------------------------------------------- server
// index.html comes from the repo root. Fonts and icons live only in publish/.
const TYPES = { ".html": "text/html; charset=utf-8", ".jpg": "image/jpeg", ".png": "image/png",
  ".svg": "image/svg+xml", ".woff2": "font/woff2", ".js": "text/javascript", ".ico": "image/x-icon" };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const rel = p === "/" ? "index.html" : p.slice(1);
  for (const base of [ROOT, path.join(ROOT, "publish")]) {
    const f = path.resolve(base, rel);
    if (!f.startsWith(base + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) continue;
    res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": "no-store" });
    return res.end(fs.readFileSync(f));
  }
  res.writeHead(404); res.end("not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const ORIGIN = "http://127.0.0.1:" + server.address().port;

// ------------------------------------------------------------------- fixtures
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ris-outcome-"));
const FILE_A = path.join(TMP, "PrivateNameAlpha.jpg");
const FILE_B = path.join(TMP, "PrivateNameBravo.jpg");
fs.copyFileSync(path.join(ROOT, "test-exif.jpg"), FILE_A);
fs.copyFileSync(path.join(ROOT, "test-exif.jpg"), FILE_B);

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, userDataDir: path.join(TMP, "profile"),
  args: ["--no-first-run", "--no-default-browser-check", "--disable-background-networking",
    "--disable-component-update", "--disable-sync", "--mute-audio",
    "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"]
});
let closed = false;
async function cleanup() {
  if (closed) return;
  closed = true;
  const proc = browser.process();
  await Promise.race([browser.close().catch(() => {}), sleep(5000)]);
  if (proc && proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => cleanup().then(() => process.exit(130)));

// ------------------------------------------------- code that runs in the page
function inPage(opt) {
  if (window.top !== window) return;
  // The page's PostHog snippet reuses an existing window.posthog array, and it
  // only adds capture() on init, which never runs off the live hostname. So a
  // capture() put here receives exactly what the real risTrack sends.
  const ev = window.__events = [];
  window.posthog = [];
  window.posthog.capture = (name, props) => ev.push({ name, props: JSON.parse(JSON.stringify(props || {})) });

  // Visibility and clock.
  let vis = "visible", skew = 0;
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => vis });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => vis === "hidden" });
  const dateNow = Date.now.bind(Date), perfNow = performance.now.bind(performance);
  Date.now = () => dateNow() + skew;
  performance.now = () => perfNow() + skew;
  window.__setVis = (v, addMs) => {
    skew += addMs || 0;
    vis = v;
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  };

  // Smooth scrolling moves targets between measuring and tapping them.
  const siv = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (a) {
    return siv.call(this, a && typeof a === "object" ? Object.assign({}, a, { behavior: "instant" }) : a);
  };

  // What was opened, and whether a file picker was asked for.
  window.__opened = []; window.__picker = 0;
  const open = window.open.bind(window);
  // With opt.tabs set, the first that many windows "open" and the rest are blocked.
  // The stand-ins record where they were sent and whether the opener was cut first.
  window.__tabs = [];
  window.open = (u, ...r) => {
    window.__opened.push(String(u));
    if (opt.tabs === undefined) return open(u, ...r);
    if (window.__tabs.length >= opt.tabs) return null;
    const rec = { href: "", openerAtNav: null }, w = { opener: window, location: {} };
    Object.defineProperty(w.location, "href", { set: (h) => { rec.href = String(h); rec.openerAtNav = w.opener === null; } });
    window.__tabs.push(rec);
    return w;
  };
  let inClick = false;
  window.addEventListener("click", () => { inClick = true; setTimeout(() => { inClick = false; }, 0); }, true);
  window.addEventListener("click", (e) => {
    inClick = false;
    const a = e.target.closest && e.target.closest("a[href]");
    if (a && a.target === "_blank" && !e.defaultPrevented) window.__opened.push(a.href);
    // Stay on the page so the events can still be read.
    if (a && a.getAttribute("href").startsWith(opt.guide)) e.preventDefault();
  });
  const inputClick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () {
    if (this.type === "file") { window.__picker++; return; }
    return inputClick.call(this);
  };

  // Clipboard and share sheet stubs.
  window.__reads = []; window.__writes = 0; window.__shares = 0;
  const clip = {
    writeText: async () => {},
    write: async (items) => { window.__writes++; for (const i of items) for (const t of i.types) await i.getType(t); }
  };
  if (opt.clip !== "absent") clip.read = async () => {
    window.__reads.push(inClick);
    if (opt.clip === "deny") throw new DOMException("Read permission denied.", "NotAllowedError");
    if (opt.clip === "empty") return [];
    if (opt.clip === "text") return [new ClipboardItem({ "text/plain": new Blob(["hello"], { type: "text/plain" }) })];
    const c = document.createElement("canvas"); c.width = 64; c.height = 48;
    c.getContext("2d").fillRect(4, 4, 30, 20);
    const b = await new Promise((r) => c.toBlob(r, "image/png"));
    return [new ClipboardItem({ "image/png": b })];
  };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: clip });
  const share = opt.share === "none" ? undefined : async () => {
    window.__shares++;
    if (opt.share === "abort") throw new DOMException("Share canceled", "AbortError");
    if (opt.share === "late") await new Promise((r) => { window.__settleShare = r; });
    if (opt.share === "fail") throw new DOMException("Nope", "NotAllowedError");
  };
  Object.defineProperty(navigator, "share", { configurable: true, value: share });
  Object.defineProperty(navigator, "canShare", { configurable: true, value: share && (() => true) });

  // Contract 5: the two questions must never be painted together, not even for
  // one frame, so this watches every frame rather than sampling at checkpoints.
  window.__both = 0;
  const seen = (n) => !!n && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== "hidden";
  (function tick() {
    if (seen(document.getElementById("outcome")) && seen(document.querySelector(".fv-note"))) window.__both++;
    requestAnimationFrame(tick);
  })();
}

// ------------------------------------------------------------------- profiles
const PROFILES = {
  phone: { touch: true, viewport: { width: 390, height: 664, deviceScaleFactor: 2, isMobile: true, hasTouch: true } },
  desktop: { touch: false, viewport: { width: 1200, height: 900, deviceScaleFactor: 1 } }
};

async function withPage(profile, opt, fn) {
  const prof = PROFILES[profile];
  const ctx = await browser.createBrowserContext();
  const errors = [], external = [];
  let popups = 0;
  try {
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(String((e && e.stack) || e)));
    await page.setViewport(prof.viewport);
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: opt.scheme || "light" }]);
    await page.setRequestInterception(true);
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (/^https?:$/.test(u.protocol) && u.hostname !== "127.0.0.1") { external.push(r.url()); return r.abort(); }
      r.continue();
    });
    ctx.on("targetcreated", async (t) => {
      if (t.type() !== "page") return;
      const p = await t.page().catch(() => null);
      if (!p || p === page) return;
      popups++;
      await p.close().catch(() => {});
    });
    await page.evaluateOnNewDocument(inPage, Object.assign({ clip: "image", share: "none", guide: GUIDE }, opt));
    await page.goto(ORIGIN + "/", { waitUntil: "load" });

    const t = {
      page, profile, popups: () => popups,
      has: (sel) => page.evaluate((s) => !!document.querySelector(s), sel),
      // Present, rendered and not hidden.
      visible: (sel) => page.evaluate((s) => {
        const n = document.querySelector(s);
        return !!n && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== "hidden";
      }, sel),
      text: (sel) => page.evaluate((s) => { const n = document.querySelector(s); return n ? n.innerText : null; }, sel),
      state: () => page.evaluate(() => { const n = document.getElementById("outcome"); return n ? n.dataset.state : null; }),
      events: (name) => page.evaluate((n) => window.__events.filter((e) => !n || e.name === n), name),
      until: async (f, ms = 1500) => {
        const end = Date.now() + ms;
        for (;;) { const v = await f(); if (v || Date.now() > end) return v; await sleep(40); }
      },
      // A real tap or click at the element's center, refused if it is covered.
      press: async (sel) => {
        const pt = await page.evaluate((s) => {
          const n = document.querySelector(s);
          if (!n) return { error: "missing" };
          n.scrollIntoView({ block: "center" });
          // First line box: the middle of a link that wraps is not on the link.
          const r = n.getClientRects()[0];
          if (!r || !r.width) return { error: "not rendered" };
          const x = r.left + r.width / 2, y = r.top + r.height / 2;
          const top = document.elementFromPoint(x, y);
          if (!top || !(n === top || n.contains(top))) return { error: "covered by " + (top && (top.id || top.className || top.tagName)) };
          return { x, y };
        }, sel);
        if (pt.error) throw new Error(`cannot press ${sel}: ${pt.error}`);
        if (prof.touch) await page.touchscreen.tap(pt.x, pt.y); else await page.mouse.click(pt.x, pt.y);
        await sleep(80);
      },
      pressText: async (label) => {
        const ok = await page.evaluate((l) => {
          document.querySelectorAll("[data-t]").forEach((n) => n.removeAttribute("data-t"));
          const b = [...document.querySelectorAll("#results button")].find((n) => n.textContent.trim() === l);
          if (b) b.setAttribute("data-t", "1");
          return !!b;
        }, label);
        if (!ok) throw new Error("no button labelled " + label);
        await t.press('[data-t="1"]');
      },
      engine: async (name) => {
        await page.evaluate((n) => {
          document.querySelectorAll("[data-e]").forEach((x) => x.removeAttribute("data-e"));
          const a = [...document.querySelectorAll("#engines .engine")].find((x) => x.querySelector(".name").textContent === n);
          if (a) a.setAttribute("data-e", "1");
        }, name);
        await t.press('[data-e="1"]');
      },
      load: async (file = FILE_A) => {
        const before = (await t.events("image_loaded")).length;
        await (await page.$("#file")).uploadFile(file);
        const ok = await t.until(async () => (await t.events("image_loaded")).length > before && t.visible("#results"), 5000);
        if (!ok) throw new Error("image did not load");
        await sleep(150);
      },
      loadUrl: async () => {
        await page.evaluate((u) => { document.getElementById("url").value = u; }, ORIGIN + "/test-exif.jpg");
        await t.press("#urlForm button");
        if (!await t.until(() => t.visible("#results"), 5000)) throw new Error("image URL did not load");
        await sleep(150);
      },
      away: async (ms, real) => {
        await page.evaluate(() => window.__setVis("hidden", 0));
        if (real) await sleep(ms);
        await page.evaluate((m) => window.__setVis("visible", m), real ? 0 : ms);
      },
      asks: () => t.until(async () => (await t.state()) === "ask"),
      noBox: async (name) => { await sleep(700); check(name, !(await t.has("#outcome")), await t.state()); },
      answer: async (a) => { await t.press(`#outcome [data-outcome="${a}"]`); await sleep(120); },
      fits: async (w) => {
        const r = await page.evaluate((width) => ({
          scroll: document.documentElement.scrollWidth, body: document.body.scrollWidth, inner: window.innerWidth,
          out: [...document.querySelectorAll("#outcome, #outcome *")].filter((n) => {
            const b = n.getBoundingClientRect();
            return b.width && (b.right > width + 0.5 || b.left < -0.5 || n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0 && getComputedStyle(n).display !== "inline");
          }).map((n) => n.className || n.tagName)
        }), w);
        check(`no horizontal overflow at ${w}px`, r.scroll <= w && r.body <= w && r.inner === w && !r.out.length, r);
      },
      shot: async (name, sel) => {
        if (!SHOTS) return;
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.evaluate((s) => {
          if (s) document.querySelector(s).scrollIntoView({ block: "center" }); else window.scrollTo(0, 0);
        }, sel || "");
        await page.evaluate(() => document.fonts.ready.then(() => {}));
        await sleep(350);
        await page.screenshot({ path: path.join(SHOTS, name + ".png") });
      }
    };

    await fn(t);

    // Checks that hold for every scenario, whatever it did.
    await sleep(100);
    check("no page errors", errors.length === 0, errors);
    const end = await page.evaluate(() => ({
      both: window.__both, events: window.__events,
      exif: [...document.querySelectorAll("#exifTable td.v")].map((n) => n.textContent.trim()).filter((s) => s.length >= 4)
    }));
    eq("frames showing both #outcome and .fv-note", end.both, 0);
    if (opt.exif) check("EXIF values were found, so the privacy check means something", end.exif.length > 2, end.exif);
    const secrets = ["privatename", "test-exif", "127.0.0.1", "http:", "https:", "blob:", ".jpg", ...end.exif.map((s) => s.toLowerCase())];
    const leaks = end.events.flatMap((e) => {
      const s = JSON.stringify(e.props).toLowerCase();
      return secrets.filter((x) => s.includes(x)).map((x) => `${e.name}: ${x}`);
    });
    check("no event carries a file name, URL or EXIF value", leaks.length === 0, leaks);
    check("nothing on the page requested another host", external.length === 0, external);
  } finally {
    await ctx.close().catch(() => {});
  }
}

const scenarios = [];
const scenario = (name, profiles, opt, fn) => {
  for (const p of profiles) scenarios.push({ name: `${p}: ${name}`, p, opt, fn });
};
const BOTH = ["phone", "desktop"];

// The properties every search_outcome must have.
function outcomeEvent(list, want) {
  if (!eq("search_outcome count", list.length, want.count || 1)) return;
  const p = list[list.length - 1].props;
  eq("search_outcome outcome", p.outcome, want.outcome);
  if (want.engine) eq("search_outcome engine", p.engine, want.engine);
  else check("search_outcome engine is set", typeof p.engine === "string" && p.engine.length > 0, p);
  check("search_outcome tried is a number", typeof p.tried === "number", p);
  if (want.tried !== undefined) eq("search_outcome tried", p.tried, want.tried);
  eq("search_outcome check", p.check, want.check || "general");
  eq("search_outcome phone", p.phone, want.phone);
}

// ---------------------------------------------------------------- 1. paste
scenario("paste button and hint", ["phone"], {}, async (t) => {
  check("emulation gives a coarse pointer", await t.page.evaluate(() => matchMedia("(pointer: coarse)").matches));
  check("#pasteBtn is a button", await t.page.evaluate(() => document.getElementById("pasteBtn")?.tagName === "BUTTON"));
  check("#pasteBtn has no hidden attribute", await t.page.evaluate(() => document.getElementById("pasteBtn")?.hasAttribute("hidden") === false));
  check("#pasteBtn is displayed", await t.visible("#pasteBtn"));
  check(".paste-hint is not displayed", !(await t.visible(".paste-hint")));
  check("no Ctrl/Cmd wording is displayed", !/ctrl|cmd/i.test(await t.page.evaluate(() => document.getElementById("drop").innerText)));
  await t.fits(390);
  await t.press("#pasteBtn");
  check("#results becomes visible", await t.until(() => t.visible("#results"), 4000));
  const reads = await t.page.evaluate(() => window.__reads);
  check("the clipboard is read once, synchronously inside the tap", reads.length === 1 && reads[0] === true, reads);
  eq("file picker opened by the Paste tap", await t.page.evaluate(() => window.__picker), 0);
  const ev = await t.events("paste_button");
  check("one paste_button event, result ok", ev.length === 1 && ev[0].props.result === "ok", ev);
  eq("image_loaded events", (await t.events("image_loaded")).length, 1);
});
for (const [clip, result] of [["empty", "empty"], ["text", "empty"], ["deny", "blocked"]]) {
  scenario(`paste with clipboard "${clip}"`, ["phone"], { clip }, async (t) => {
    await t.press("#pasteBtn");
    await sleep(300);
    check("a message shows in #toast", (await t.page.evaluate(() => {
      const n = document.getElementById("toast"); const s = getComputedStyle(n);
      return n.textContent.trim().length > 0 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0;
    })), await t.text("#toast"));
    const ev = await t.events("paste_button");
    check(`one paste_button event, result ${result}`, ev.length === 1 && ev[0].props.result === result, ev);
    check("#results stays hidden", !(await t.visible("#results")));
    eq("file picker opened by the Paste tap", await t.page.evaluate(() => window.__picker), 0);
  });
}
const pasteHidden = async (t) => {
  check("#pasteBtn exists", await t.has("#pasteBtn"));
  check("#pasteBtn has the hidden attribute", await t.page.evaluate(() => document.getElementById("pasteBtn")?.hasAttribute("hidden") === true));
  check("#pasteBtn is not displayed", !(await t.visible("#pasteBtn")));
};
scenario("paste hidden without clipboard.read", ["phone"], { clip: "absent" }, pasteHidden);
scenario("paste hidden, hint shown", ["desktop"], {}, async (t) => {
  await pasteHidden(t);
  check(".paste-hint is displayed", await t.visible(".paste-hint"));
  check(".paste-hint names the V key", /V/.test(await t.text(".paste-hint") || ""), await t.text(".paste-hint"));
});

// ------------------------------------------------------- 2. when the box shows
scenario("box after an engine, 3 s threshold", BOTH, { exif: true }, async (t) => {
  await t.load();
  check("no box on load", !(await t.has("#outcome")));
  await t.engine("Yandex");
  check("no box before leaving", !(await t.has("#outcome")));
  await t.away(2500);
  await t.noBox("no box after 2.5 s away");
  await t.away(3100);
  check("box asks after 3.1 s away", await t.asks(), await t.state());
  for (const a of ["yes", "no", "skip"]) check(`button ${a} is displayed`, await t.visible(`#outcome button[data-outcome="${a}"]`));
  check("box is below the engine buttons", await t.page.evaluate(() =>
    document.getElementById("outcome").getBoundingClientRect().top >= document.getElementById("engines").getBoundingClientRect().bottom - 1));
  eq("search_outcome before any answer", (await t.events("search_outcome")).length, 0);
  eq("number of #outcome boxes", await t.page.evaluate(() => document.querySelectorAll("#outcome").length), 1);
  await t.away(5000);
  await sleep(200);
  eq("number of #outcome boxes after a second trip", await t.page.evaluate(() => document.querySelectorAll("#outcome").length), 1);
});
scenario("real clock, no faked time", ["phone"], {}, async (t) => {
  await t.load();
  await t.engine("TinEye");
  await t.away(1500, true);
  await t.noBox("no box after a real 1.5 s");
  await t.away(3300, true);
  check("box after a real 3.3 s", await t.asks());
});
scenario("no engine used", BOTH, {}, async (t) => {
  await t.away(8000);
  await t.noBox("no box with no image");
  await t.load();
  await t.away(8000);
  await t.noBox("no box with an image but no engine");
});
scenario("copy alone", BOTH, {}, async (t) => {
  await t.load();
  await t.pressText("Copy image to clipboard");
  check("copy_click fired", await t.until(async () => (await t.events("copy_click")).length === 1), await t.events("copy_click"));
  await t.away(8000);
  await t.noBox("no box after copying alone");
});
scenario("share succeeds", ["phone"], { share: "ok" }, async (t) => {
  await t.load();
  await t.pressText("Share image");
  await t.away(6000);
  check("box asks after a share", await t.asks());
  await t.answer("no");
  eq("state", await t.state(), "next");
  outcomeEvent(await t.events("search_outcome"), { outcome: "no", phone: true });
  check('text mentions "Exact matches"', /exact matches/i.test(await t.text("#outcome") || ""), await t.text("#outcome"));
  check("an engine is offered", await t.visible("#outcome .outcome-engine"));
});
scenario("share settles only after the return", ["phone"], { share: "late" }, async (t) => {
  await t.load();
  await t.pressText("Share image");
  await t.away(6000);
  check("no box while the share is unsettled", !(await t.has("#outcome")));
  await t.page.evaluate(() => window.__settleShare());
  check("box asks once the share succeeds", await t.asks());
});
for (const share of ["abort", "fail"]) {
  scenario(`share does not succeed (${share})`, ["phone"], { share }, async (t) => {
    await t.load();
    await t.pressText("Share image");
    eq("share attempts", await t.page.evaluate(() => window.__shares), 1);
    await t.away(6000);
    await t.noBox("no box after a share that did not go through");
  });
}

// ---------------------------------------------------------------- 3. answers
scenario("yes", BOTH, { exif: true }, async (t) => {
  await t.load(); await t.engine("Yandex"); await t.away(5000); await t.asks();
  await t.answer("yes");
  eq("state", await t.state(), "done");
  outcomeEvent(await t.events("search_outcome"), { outcome: "yes", engine: "Yandex", tried: 1, phone: t.profile === "phone" });
  // Long enough for a delayed "how did you find this tool?" note to collide.
  await sleep(3500);
  eq("search_outcome count later", (await t.events("search_outcome")).length, 1);
});
scenario("skip", BOTH, {}, async (t) => {
  await t.load(); await t.engine("TinEye"); await t.away(5000); await t.asks();
  await t.answer("skip");
  check("box is removed", !(await t.has("#outcome")), await t.state());
  outcomeEvent(await t.events("search_outcome"), { outcome: "skip", engine: "TinEye", tried: 1, phone: t.profile === "phone" });
});
scenario("no, then every engine in turn", BOTH, { exif: true }, async (t) => {
  await t.load();
  const tried = ["Google Lens"];
  await t.engine("Google Lens");
  // Baseline: what clicking the card itself reports and opens.
  const base = (await t.events("engine_click"))[0].props;
  for (let round = 1; round <= 4; round++) {
    await t.away(5000);
    if (!check(`round ${round}: box asks`, await t.asks(), await t.state())) return;
    await t.answer("no");
    eq(`round ${round}: state`, await t.state(), "next");
    outcomeEvent(await t.events("search_outcome"),
      { count: round, outcome: "no", engine: tried[tried.length - 1], tried: round, phone: t.profile === "phone" });
    const text = await t.text("#outcome") || "";
    if (round === 1) check('text mentions "Exact matches" after Google Lens', /exact matches/i.test(text), text);
    check(`round ${round}: crop is offered for a local file`, await t.visible("#outcome button.outcome-crop"));
    check(`round ${round}: guide link`, await t.visible(`#outcome a[href^="${GUIDE}"]`));
    if (round === 4) { check("no .outcome-engine once all four are tried", !(await t.has("#outcome .outcome-engine"))); break; }

    const label = await t.text("#outcome .outcome-engine") || "";
    const next = ENGINES.find((e) => label.includes(e)) || (/\bBing\b/.test(label) ? "Bing Visual Search" : /\bLens\b/.test(label) ? "Google Lens" : null);
    if (!check(`round ${round}: button names an untried engine`, next && !tried.includes(next), { label, tried })) return;
    const before = { open: await t.page.evaluate(() => window.__opened.length), pop: t.popups() };
    const href = await t.page.evaluate((n) => [...document.querySelectorAll("#engines .engine")].find((x) => x.querySelector(".name").textContent === n).href, next);
    await t.press("#outcome .outcome-engine");
    const opened = (await t.page.evaluate(() => window.__opened)).slice(before.open);
    check(`round ${round}: opens ${next} once, same address as its card`, opened.length === 1 && opened[0] === href, opened);
    check(`round ${round}: one real new tab`, await t.until(() => t.popups() === before.pop + 1), t.popups() - before.pop);
    check(`round ${round}: ${next} card is marked .used`, await t.page.evaluate((n) =>
      [...document.querySelectorAll("#engines .engine.used")].some((x) => x.querySelector(".name").textContent === n), next));
    const clicks = await t.events("engine_click");
    eq(`round ${round}: engine_click count`, clicks.length, round + 1);
    const want = Object.assign({}, base, { engine: next }), got = clicks[clicks.length - 1].props;
    check(`round ${round}: engine_click matches a card click`, Object.keys({ ...want, ...got }).every((k) => want[k] === got[k]), { want, got });
    const steps = await t.events("outcome_step");
    check(`round ${round}: outcome_step engine`, steps.length === round && steps[round - 1].props.step === "engine", steps);
    tried.push(next);
  }
});
scenario("no, then crop and guide", BOTH, { exif: true }, async (t) => {
  await t.load(); await t.engine("Yandex"); await t.away(5000); await t.asks();
  await t.answer("no");
  await t.press(`#outcome a[href^="${GUIDE}"]`);
  let s = await t.events("outcome_step");
  check("outcome_step guide", s.length === 1 && s[0].props.step === "guide", s);
  const dialogs = () => t.page.evaluate(() => [...document.querySelectorAll("[role=dialog], dialog")]
    .filter((n) => n.getClientRects().length > 0).length);
  eq("dialogs open before the crop button", await dialogs(), 0);
  await t.press("#outcome button.outcome-crop");
  eq("crop dialogs open", await dialogs(), 1);
  s = await t.events("outcome_step");
  check("outcome_step crop", s.length === 2 && s[1].props.step === "crop", s);
});
scenario("image by URL", BOTH, { exif: true }, async (t) => {
  await t.loadUrl();
  await t.engine("Google Lens"); await t.away(5000);
  check("box asks", await t.asks());
  await t.answer("no");
  outcomeEvent(await t.events("search_outcome"), { outcome: "no", engine: "Google Lens", tried: 1, phone: t.profile === "phone" });
  check("no .outcome-crop for a URL image", !(await t.has("#outcome .outcome-crop")));
  check("an engine is offered", await t.visible("#outcome .outcome-engine"));
  check("guide link is displayed", await t.visible(`#outcome a[href^="${GUIDE}"]`));
});
scenario("search all four", ["desktop"], {}, async (t) => {
  await t.loadUrl();
  await t.pressText("Search all four");
  eq("tabs asked for", await t.page.evaluate(() => window.__opened.length), 4);
  await t.away(5000);
  check("box asks", await t.asks());
  await t.answer("no");
  outcomeEvent(await t.events("search_outcome"), { outcome: "no", engine: "all", tried: 4, phone: t.profile === "phone" });
  check("Exact matches tip, since Lens was one of them", /Exact matches/.test(await t.text("#outcome")));
  check("no .outcome-engine once all four are tried", !(await t.has("#outcome .outcome-engine")));
});
// iPhone Safari opens one new tab per tap, so "Search all four" could only ever
// open Lens there (tested on Ben's iPhone 2026-12-22). Phones get the engine cards only.
scenario("no Search all four on a phone", ["phone"], {}, async (t) => {
  await t.loadUrl();
  const labels = await t.page.evaluate(() => [...document.querySelectorAll("button")].map((b) => b.textContent.trim()));
  check("no Search all four button", !labels.includes("Search all four"), labels);
  check("no 'Opens four tabs' note", !(await t.has(".allnote")));
  eq("all four engine cards still offered", await t.page.evaluate(() => document.querySelectorAll("#engines .engine").length), 4);
});
scenario("search all four sends each tab to its engine", ["desktop"], { tabs: 4 }, async (t) => {
  await t.loadUrl();
  const hrefs = await t.page.evaluate(() => [...document.querySelectorAll("#engines .engine")].map((a) => a.href));
  await t.pressText("Search all four");
  const tabs = await t.page.evaluate(() => window.__tabs);
  check("every tab got its engine address", JSON.stringify(tabs.map((x) => x.href).sort()) === JSON.stringify(hrefs.sort()), tabs);
  check("opener is cut before each tab leaves", tabs.length === 4 && tabs.every((x) => x.openerAtNav === true), tabs);
  eq("cards marked used", await t.page.evaluate(() => document.querySelectorAll("#engines .engine.used").length), 4);
});
scenario("search all four with some tabs blocked", ["desktop"], { tabs: 1 }, async (t) => {
  await t.loadUrl();
  await t.pressText("Search all four");
  eq("cards marked used", await t.page.evaluate(() => document.querySelectorAll("#engines .engine.used").length), 1);
  check("toast says how many opened", /Opened 1 of 4/.test(await t.text("#toast")), await t.text("#toast"));
  await t.away(5000); await t.asks(); await t.answer("no");
  outcomeEvent(await t.events("search_outcome"), { outcome: "no", engine: "all", tried: 1, phone: t.profile === "phone" });
  check("a blocked engine is offered", await t.visible("#outcome .outcome-engine"));
});
scenario("search all four with every tab blocked", ["desktop"], { tabs: 0 }, async (t) => {
  await t.loadUrl();
  await t.pressText("Search all four");
  check("toast says they were blocked", /blocked/.test(await t.text("#toast")), await t.text("#toast"));
  await t.away(5000);
  await t.noBox("no box when nothing opened");
});
scenario("applying and undoing a crop starts a new search", BOTH, {}, async (t) => {
  const crop = async () => {
    await t.press("#outcome button.outcome-crop");
    const r = await t.page.evaluate(() => { const b = document.querySelector(".crop-stage").getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
    const a = [r.x + r.w * 0.2, r.y + r.h * 0.2], b = [r.x + r.w * 0.8, r.y + r.h * 0.8];
    if (t.profile === "phone") {
      await t.page.touchscreen.touchStart(...a); await t.page.touchscreen.touchMove(...b); await t.page.touchscreen.touchEnd();
    } else {
      await t.page.mouse.move(...a); await t.page.mouse.down(); await t.page.mouse.move(...b, { steps: 4 }); await t.page.mouse.up();
    }
    await t.press(".crop-actions button.primary");
    check("crop applied", await t.until(async () => (await t.events("crop_apply")).length === 1));
  };
  await t.load(); await t.engine("Google Lens"); await t.away(5000); await t.asks(); await t.answer("no");
  await crop();
  check("box is gone after a crop", !(await t.has("#outcome")));
  await t.engine("Yandex"); await t.away(5000); await t.asks(); await t.answer("no");
  let list = await t.events("search_outcome");
  eq("tried restarts on the crop", list[list.length - 1].props.tried, 1);
  await t.press("#cropNote button");
  check("box is gone after Use full image", !(await t.has("#outcome")));
  await t.away(5000);
  await t.noBox("no box until the full image is searched again");
});
scenario("keyboard focus and announcements", BOTH, {}, async (t) => {
  const active = () => t.page.evaluate(() => {
    const a = document.activeElement, o = document.getElementById("outcome");
    return { inBox: !!o && o.contains(a), tag: a.tagName, engine: a.classList.contains("engine"), text: a.textContent };
  });
  const key = async (a) => { await t.page.focus(`#outcome [data-outcome="${a}"]`); await t.page.keyboard.press("Enter"); await sleep(120); };
  const status = () => t.page.evaluate(() => document.getElementById("ocStatus").textContent);
  await t.load(); await t.engine("Yandex"); await t.away(5000); await t.asks();
  check("the question is announced", /Did you find it/.test(await status()), await status());
  check("focus is not moved on return", !(await active()).inBox, await active());
  await key("no");
  let f = await active();
  check("after no, focus is on the new text", f.inBox && /Try this next/.test(f.text), f);
  await t.engine("TinEye"); await t.away(5000); await t.asks(); await key("skip");
  f = await active(); check("after skip, focus is on an engine card", f.engine, f);
  await t.engine("TinEye"); await t.away(5000); await t.asks(); await key("yes");
  f = await active(); check("after yes, focus is on the thanks", f.inBox, f);
  await t.until(async () => !(await t.has("#outcome")), 4000);
  f = await active(); check("when the thanks closes, focus is on an engine card", f.engine, f);
});
// "Search all four" does not ask how the tool was found, so the first engine
// card click can come while the box is already open.
scenario("first engine card click while the box is open", ["desktop"], {}, async (t) => {
  await t.loadUrl();
  await t.pressText("Search all four");
  await t.away(5000);
  check("box asks", await t.asks());
  await t.engine("Yandex");
  await sleep(400);
  check("box and .fv-note are not both visible", !((await t.visible("#outcome")) && (await t.visible(".fv-note"))));
});
scenario("check mode is reported", ["phone"], {}, async (t) => {
  await t.load();
  await t.press('#modePick [data-mode="dating"]');
  await t.engine("Yandex"); await t.away(5000); await t.asks();
  await t.answer("yes");
  outcomeEvent(await t.events("search_outcome"), { outcome: "yes", engine: "Yandex", tried: 1, check: "dating", phone: true });
});

// ------------------------------------------------------------------ 5. reset
scenario("a new image resets the box", BOTH, {}, async (t) => {
  for (const state of ["ask", "next", "done"]) {
    await t.load(FILE_A); await t.engine("Yandex"); await t.away(5000);
    if (!check(`box asks before testing ${state}`, await t.asks())) return;
    if (state !== "ask") await t.answer(state === "next" ? "no" : "yes");
    await t.load(FILE_B);
    check(`box in state ${state} is gone after a new image`, !(await t.has("#outcome")), await t.state());
    await t.away(5000);
    await t.noBox(`state ${state}: no box until an engine is used for the new image`);
  }
  await t.load(FILE_A); await t.engine("Yandex"); await t.load(FILE_B);
  await t.away(5000);
  await t.noBox("an engine click on the old image does not count for the new one");
  await t.engine("TinEye"); await t.away(5000); await t.asks();
  await t.answer("no");
  const list = await t.events("search_outcome");
  eq("tried counts only the new image", list[list.length - 1]?.props.tried, 1);
});

// ------------------------------------------------------- layout + screenshots
for (const scheme of ["light", "dark"]) {
  scenario(`layout, ${scheme}`, BOTH, { scheme }, async (t) => {
    if (t.profile === "phone") {
      await t.page.setViewport(Object.assign({}, PROFILES.phone.viewport, { width: 320 }));
      await sleep(250);
      scope += " (empty page)";
      await t.fits(320);
      scope = scope.replace(" (empty page)", "");
      await t.page.setViewport(PROFILES.phone.viewport);
      await sleep(250);
    }
    eq("dark scheme active", await t.page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches), scheme === "dark");
    await t.shot(`${t.profile}-${scheme}-empty`);
    if (t.profile === "phone") await t.shot(`phone-${scheme}-empty-paste`, "#pasteBtn");
    await t.load(); await t.engine("Google Lens"); await t.away(5000);
    check("box asks", await t.asks());
    await t.shot(`${t.profile}-${scheme}-ask`, "#outcome");
    if (t.profile === "phone") await t.fits(390);
    await t.answer("no");
    eq("state", await t.state(), "next");
    await t.shot(`${t.profile}-${scheme}-next`, "#outcome");
    if (t.profile !== "phone") return;
    await t.fits(390);
    await t.page.setViewport(Object.assign({}, PROFILES.phone.viewport, { width: 320 }));
    await sleep(250);
    await t.fits(320);
    await t.shot(`phone320-${scheme}-next`, "#outcome");
  });
}

// ----------------------------------------------------------------------- run
try {
  scope = "static";
  check("the guide page exists in publish/", fs.existsSync(path.join(ROOT, "publish", GUIDE.slice(1) + ".html")) ||
    fs.existsSync(path.join(ROOT, "publish", GUIDE.slice(1), "index.html")));
  for (const s of scenarios) {
    if (ONLY && !s.name.includes(ONLY)) continue;
    scope = s.name;
    const before = failures.length;
    try { await withPage(s.p, s.opt, s.fn); }
    catch (err) { check("scenario ran to the end", false, String(err.message || err)); }
    console.log((failures.length === before ? "ok   " : "FAIL ") + s.name);
  }
} finally {
  await cleanup();
}
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) console.log("\nFailures:\n" + failures.map((f) => "  " + f).join("\n"));
process.exit(failures.length ? 1 : 0);
