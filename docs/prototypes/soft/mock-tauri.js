// PM preview harness, not shipped: a fake Tauri bridge with a small seeded library, so the real app
// renders a real chat in a plain browser under `npx vite`. Every command answers from memory; nothing
// leaves the page. Load it before /src/main.tsx (see app.html).
(() => {
  const ROOT = "/Users/me/Documents/Grapple";
  const now = Date.now();
  const iso = (minAgo) => new Date(now - minAgo * 60000).toISOString();

  const receipt = (id, threadId, inT, outT, cents, minAgo, extra = {}) => ({
    id, provider: "anthropic", model: "claude-haiku-5-5", threadId,
    startedAt: iso(minAgo), finishedAt: iso(minAgo - 0.18),
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "content-type": "application/json", "anthropic-version": "2026-10-21" },
      body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 4096, stream: true, messages: [{ role: "user", content: "…" }] }),
    },
    response: { status: 200, requestId: "req_011Chc8X" + id, stopReason: "end_turn" },
    usage: { inputTokens: inT, outputTokens: outT },
    cost: { actualCents: cents, priceFileDate: "2026-12-01" },
    ...extra,
  });

  const outline = {
    grapple: 2, id: "c-outline", title: "Literature review outline", createdAt: iso(60), updatedAt: iso(2),
    threads: [
      { id: "main", name: "main", head: "m4", forkedFrom: null, model: { provider: "anthropic", id: "claude-haiku-5-5" }, createdAt: iso(60), updatedAt: iso(2) },
      { id: "t-db", name: "Two databases for naps", head: "m6", forkedFrom: "m2", model: { provider: "anthropic", id: "claude-haiku-5-5" }, createdAt: iso(20), updatedAt: iso(19) },
    ],
    messages: [
      { id: "m1", parentId: null, role: "user", text: "Tighten my outline so each section answers one question. Keep the three themes from my notes.", createdAt: iso(30) },
      { id: "m2", parentId: "m1", role: "assistant", receiptId: "r1", createdAt: iso(29.8),
        text: "Here is the outline with one question per section:\n\n- **Why sleep and memory?** The gap your study fills.\n- **What do we know about naps?** The 2019 to 2024 trials, grouped by length.\n- **What is still unclear?** Dose, timing and age, which sets up your methods.\n\nI moved the `n = 40` pilot into the methods section." },
      { id: "m3", parentId: "m2", role: "user", text: "Good. Can you suggest two databases for the naps section?", createdAt: iso(3) },
      { id: "m4", parentId: "m3", role: "assistant", receiptId: "r2", createdAt: iso(2.8),
        text: "Two that cover nap trials well:\n\n1. **PubMed** for the clinical trials. Search `(nap OR \"daytime sleep\") AND memory`.\n2. **PsycINFO** for the cognitive studies, which PubMed indexes thinly.\n\nBoth let you filter by year, so you can keep to 2019 to 2024." },
      { id: "m5", parentId: "m2", role: "user", text: "Which two databases?", createdAt: iso(20) },
      { id: "m6", parentId: "m5", role: "assistant", receiptId: "r3", createdAt: iso(19.8), text: "PubMed and PsycINFO." },
    ],
    receipts: {
      r1: receipt("r1", "main", 32, 315, 0.0161, 29.8),
      r2: receipt("r2", "main", 380, 120, 0.0098, 2.8),
      r3: receipt("r3", "t-db", 340, 12, 0.004, 19.8),
    },
  };
  const short = (id, title, minAgo) => ({
    grapple: 2, id, title, createdAt: iso(minAgo), updatedAt: iso(minAgo),
    threads: [{ id: "main", name: "main", head: "m2", forkedFrom: null, model: { provider: "anthropic", id: "claude-haiku-5-5" }, createdAt: iso(minAgo), updatedAt: iso(minAgo) }],
    messages: [
      { id: "m1", parentId: null, role: "user", text: title + "?", createdAt: iso(minAgo) },
      { id: "m2", parentId: "m1", role: "assistant", receiptId: "r1", createdAt: iso(minAgo - 0.1), text: "A short answer about " + title.toLowerCase() + "." },
    ],
    receipts: { r1: receipt("r1", "main", 20, 40, 0.002, minAgo - 0.1) },
  });


  // Failed replies, for the error-state prototype (stage 66 prep).
  const failed = (id, title, minAgo, kind, message, status, text = "") => {
    const c = short(id, title, minAgo);
    c.messages[1].text = text;
    c.receipts.r1 = receipt("r1", "main", 20, text ? 40 : 0, text ? 0.002 : 0, minAgo - 0.1, {
      response: { status, requestId: "req_err" + id, error: { kind, message } } });
    return c;
  };

  const ok = (meta, payload) => `status: ok\nmeta: ${meta}\n---\n${payload}`;
  const tooled = {
    grapple: 2, id: "c-tools", title: "Sources for the naps section", createdAt: iso(12), updatedAt: iso(9),
    threads: [{ id: "main", name: "main", head: "m2", forkedFrom: null, model: { provider: "anthropic", id: "claude-haiku-5-5" }, createdAt: iso(12), updatedAt: iso(9) }],
    messages: [
      { id: "m1", parentId: null, role: "user", text: "Look through this folder and start a sources file for the naps section.", createdAt: iso(12) },
      { id: "m2", parentId: "m1", role: "assistant", receiptId: "r1", createdAt: iso(9),
        rounds: [
          { text: "", calls: [
            { id: "t1", name: "list_files", input: { path: "Thesis" }, result: { content: ok("5 items", "about.md\nstudy-guide.md"), isError: false }, state: "done" },
          ] },
          { text: "", calls: [
            { id: "t2", name: "read_file", input: { path: "Thesis/about.md" }, result: { content: ok("read", "# Thesis"), isError: false }, state: "done" },
            { id: "t3", name: "read_file", input: { path: "Thesis/Advisor email draft.grapple.json" }, result: { content: "status: error\ncode: not_allowed\nreason: Chats aren't open to tools.", isError: true }, state: "error" },
          ] },
          { text: "", calls: [
            { id: "t4", name: "write_file", input: { path: "Thesis/naps-sources.md", content: "# Naps: sources\n\n- PubMed\n- PsycINFO\n" }, result: { content: ok("created", ""), isError: false }, state: "done", undoId: "u1" },
          ] },
        ],
        text: "I looked through **Thesis** and started `naps-sources.md` with the two databases. Your chats aren't open to tools, so I skipped the advisor email." },
    ],
    receipts: { r1: receipt("r1", "main", 1850, 240, 0.021, 9.18, { startedAt: iso(9.18), finishedAt: iso(9), steps: [
      { kind: "input", at: iso(9.18), chars: 72, images: 0 },
      { kind: "call", index: 0, startedAt: iso(9.18), finishedAt: iso(9.155) },
      { kind: "tool", callId: "t1", name: "list_files", path: "Thesis", startedAt: iso(9.155), finishedAt: iso(9.154), state: "done" },
      { kind: "call", index: 1, startedAt: iso(9.154), finishedAt: iso(9.13) },
      { kind: "tool", callId: "t2", name: "read_file", path: "Thesis/about.md", startedAt: iso(9.13), finishedAt: iso(9.129), state: "done" },
      { kind: "tool", callId: "t3", name: "read_file", path: "Thesis/Advisor email draft.grapple.json", reason: "Chats aren't open to tools.", startedAt: iso(9.129), finishedAt: iso(9.128), state: "error" },
      { kind: "call", index: 2, startedAt: iso(9.128), finishedAt: iso(9.09) },
      { kind: "wait", callId: "t4", startedAt: iso(9.09), finishedAt: iso(9.05), outcome: "allowed" },
      { kind: "tool", callId: "t4", name: "write_file", path: "Thesis/naps-sources.md", startedAt: iso(9.05), finishedAt: iso(9.049), state: "done" },
      { kind: "call", index: 3, startedAt: iso(9.049), finishedAt: iso(9) },
    ] }) },
  };

  const files = {
    "Thesis/about.md": "# Thesis\n\nSleep and memory in college students.",
    "Thesis/Literature review outline.grapple.json": JSON.stringify(outline),
    "Thesis/Advisor email draft.grapple.json": JSON.stringify(short("c-adv", "Advisor email draft", 40)),
    "Thesis/Methods sample size.grapple.json": JSON.stringify(short("c-met", "Methods sample size", 600)),
    "Thesis/Sources for the naps section.grapple.json": JSON.stringify(tooled),
    "Thesis/naps-sources.md": "# Naps: sources\n\n- PubMed\n- PsycINFO\n",
    "Thesis/study-guide.md": "# Sleep and memory: study guide\n\nThree questions carry the whole review.\n\n## 1. Why do sleep and memory matter?\n\nConsolidation happens mostly in slow-wave sleep.\n",
    "Trip/Pick a Lisbon hotel.grapple.json": JSON.stringify(short("c-lis", "Pick a Lisbon hotel", 5)),
    "Chats/What is a z-score.grapple.json": JSON.stringify(short("c-z", "What is a z-score", 1500)),
    "Chats/Out of credits.grapple.json": JSON.stringify(failed("c-e402", "Out of credits", 3, "openrouter_402", "Insufficient credits", 402)),
    "Chats/No connection.grapple.json": JSON.stringify(failed("c-enet", "No connection", 4, "network", "error sending request", 0)),
    "Chats/Wrong key.grapple.json": JSON.stringify(failed("c-ekey", "Wrong key", 6, "authentication_error", "invalid x-api-key", 401)),
    "Chats/Cut off.grapple.json": JSON.stringify(failed("c-ecut", "Cut off", 7, "incomplete", "stream ended", 200, "The three main sources are PubMed, PsycINFO and")),
  };
  const folders = new Set(["Thesis", "Trip", "Chats", "Grapple site"]);
  const kindOf = (name) => (name.endsWith(".grapple.json") ? "chat" : name === "about.md" ? "about" : "other");
  const list = (dir) => {
    const prefix = dir ? dir.replace(/\/$/, "") + "/" : "";
    const out = new Map();
    for (const f of folders) if (f.startsWith(prefix) && !f.slice(prefix.length).includes("/") && f !== dir) out.set(f.slice(prefix.length), "folder");
    for (const p of Object.keys(files)) if (p.startsWith(prefix)) {
      const rest = p.slice(prefix.length);
      const head = rest.split("/")[0];
      out.set(head, rest.includes("/") ? "folder" : kindOf(head));
    }
    return [...out].map(([name, kind]) => ({ name, kind, modified: now - 60000 }));
  };

  const settings = { "grapple.appearance.v1": "dark", "grapple.lastModel.v1": JSON.stringify({ provider: "anthropic", id: "claude-haiku-5-5" }) };
  const profiles = { version: 1, active: "personal", profiles: [{ id: "personal", name: "Personal", avatar: "grapple_hookling", root: ROOT }] };
  const desktop = { version: 1, pins: [{ path: "Thesis", x: 60, y: 60 }, { path: "Trip", x: 170, y: 60 }, { path: "Grapple site", x: 280, y: 60 }, { path: "Chats", x: 60, y: 200 }, { path: "Thesis/Literature review outline.grapple.json", x: 170, y: 200 }], boxes: [{ id: "b1", name: "Active", x: 30, y: 20, w: 360, h: 140 }] };

  const answer = {
    app_info: () => ({ name: "Grapple", version: "0.61.0" }),
    setup_status: () => ({ needed: new URLSearchParams(location.search).has("setup"), saveProfiles: false }),
    profiles_read: () => JSON.stringify(profiles),
    profiles_write: () => null,
    settings_read: () => JSON.stringify(settings),
    settings_write: () => null,
    library_root: () => ROOT,
    library_list: ({ dir }) => list(dir ?? ""),
    library_read: ({ path }) => { if (path in files) return files[path]; throw new Error("not found: " + path); },
    library_size: ({ path }) => (files[path] ?? "").length,
    library_write: ({ path, contents }) => { files[path] = contents; return null; },
    library_desktop_read: () => JSON.stringify(desktop),
    library_desktop_write: () => null,
    library_layout_read: () => "",
    library_layout_write: () => null,
    library_trash_list: () => [{ trashName: "t1-old notes.md", name: "old notes.md", kind: "other", originalPath: "Thesis/old notes.md", trashedAt: now - 3600000 }],
    key_status: ({ provider }) => provider === "anthropic",
    ollama_models: () => { throw new Error("Ollama is not running"); },
    openrouter_models: () => JSON.stringify({ data: [] }),
    memory_read: () => "- I write in American English.\n- My thesis is on sleep and naps in college students.\n",
    memory_write: () => null,
    project_links: () => [{ name: "Survey data from the fall 2026 cohort with all raw exports", mode: "read", exists: true }],
    link_list: () => [
      { name: "Robin_Field-Day_UT_2026-12-19T21_53_26_transcript_page_one.png", kind: "other", modified: now - 60000 },
      { name: "responses_by_question_and_cohort_with_free_text_answers_v3.csv", kind: "other", modified: now - 120000 },
      { name: "a very long folder name that should slide when hovered", kind: "folder", modified: now - 180000 },
    ],
    undo_get: () => "",
    undo_put: () => null,
    whisper_models: () => [],
    library_trash_purge: () => null,
  };

  const callbacks = new Map();
  let nextId = 1;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback(cb) { const id = nextId++; callbacks.set(id, cb); window["_" + id] = cb; return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc: (p) => p,
    async invoke(cmd, args = {}) {
      if (cmd.startsWith("plugin:")) return null;
      const fn = answer[cmd];
      if (!fn) { console.warn("[mock-tauri] no answer for", cmd, args); return null; }
      return fn(args);
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__GRAPPLE_MOCK__ = { files, answer };
})();
