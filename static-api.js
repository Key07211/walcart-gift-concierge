// The static showcase's stand-in for the server. The page is the same page; its /api/ requests are answered here from
// static/demo-data.js (made by scripts/record-static.mjs), so the three stories play with no server, no keys and no
// calls to Claude or Walmart. Nothing is kept: a reload starts again from the recorded end state.
//
// What works: the home page, the gift home, the three stories from first question to sent card, their chats and
// preference cards, the calendar, My data, QA, signing out and in. Everything that would change data, start a new
// chat, search or send email is refused with one line saying why.
(() => {
  const D = window.__WALCART_DEMO__;
  if (!D) return;
  const NOTE = "This static copy only plays the three stories. New chats, changes and email need the full app, which the repository explains how to run.";
  const stories = Object.values(D.story);
  const bySession = new Map(stories.map(s => [String(s.sessionId), s]));
  const byRecipient = new Map(stories.map(s => [String(s.recipientId), s]));
  // Where each story's chat stands: "final" (as recorded at the end), or part-way through a replay.
  const stage = new Map(stories.map(s => [String(s.sessionId), "final"]));
  let signedIn = true;

  const ok = (body, status = 200) => ({ status, body });
  const refuse = (message = NOTE) => ({ status: 403, body: { code: "STATIC", message } });
  const missing = () => ({ status: 404, body: { code: "NOT_FOUND" } });
  const sessionNow = s => ({ final: s.sent, chosen: s.choose.response, presented: s.presented })[stage.get(String(s.sessionId))];
  const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

  function calendar(query) {
    const c = D.calendar, isIso = v => /^\d{4}-\d{2}-\d{2}$/.test(v ?? "");
    const from = isIso(query.get("from")) ? query.get("from") : `${c.today.slice(0, 7)}-01`;
    const to = isIso(query.get("to")) && query.get("to") >= from ? query.get("to") : addDays(from, 41);
    const within = d => d >= from && d <= to;
    return { today: c.today, from, to, seasonalOn: c.seasonalOn, seasonal: c.seasonal, comingUp: c.comingUp, people: c.people, hasOwn: c.hasOwn,
      holidays: c.holidays.filter(h => within(h.date)), dates: c.dates.filter(p => within(p.date)),
      gifts: c.gifts.filter(g => { const day = String(g.chosenAt).slice(0, 10); return day >= addDays(from, -2) && day <= addDays(to, 2); }) };
  }

  /** Every product object inside a chat's picks, by id. */
  function productsOf(session) {
    const found = new Map();
    (function walk(v) {
      if (Array.isArray(v)) return v.forEach(walk);
      if (!v || typeof v !== "object") return;
      if (v.id != null && v.name && "price" in v) found.set(String(v.id), v);
      Object.values(v).forEach(walk);
    })(session.recommendations);
    return found;
  }

  function answer(method, pathname, query, body) {
    const m = (pattern) => pathname.match(pattern);
    let hit;
    if (pathname === "/api/me" && method === "GET") return ok(signedIn ? D.me : D.signedOut);
    if (pathname === "/api/login" && method === "POST") { signedIn = true; return ok(D.login); }
    if (pathname === "/api/logout" && method === "POST") { signedIn = false; return ok({ ok: true }); }
    if (method === "GET") {
      const fixed = { "/api/questionnaire": D.questionnaire, "/api/fields": D.fields, "/api/themes": D.themes, "/api/stories": D.stories, "/api/home": D.home }[pathname];
      if (fixed) return ok(fixed);
    }
    if (!signedIn) return { status: 401, body: { code: "SIGN_IN" } };
    if (method === "GET") {
      if (pathname === "/api/recipients") return ok(D.recipients);
      if (pathname === "/api/sessions") return ok(D.sessions);
      if (pathname === "/api/me/card") return ok(D.meCard);
      if (pathname === "/api/calendar") return ok(calendar(query));
      if ((hit = m(/^\/api\/stories\/([^/]+)\/script$/))) return D.story[hit[1]] ? ok(D.story[hit[1]].script) : missing();
      if ((hit = m(/^\/api\/recipients\/(\d+)$/))) return D.recipient[hit[1]] ? ok(D.recipient[hit[1]]) : missing();
      if ((hit = m(/^\/api\/sessions\/(\d+)$/))) return bySession.has(hit[1]) ? ok(sessionNow(bySession.get(hit[1]))) : missing();
      if ((hit = m(/^\/api\/sessions\/(\d+)\/items\/([^/]+)$/))) {
        // The details drawer asks for reviews. The recorded data keeps the rating and the count, not customers' words.
        const s = bySession.get(hit[1]), p = s && productsOf(sessionNow(s).session).get(decodeURIComponent(hit[2]));
        if (!p) return missing();
        return ok({ product: p, reviews: p.rating ? { average: p.rating, total: p.reviews ?? 0, reviews: [] } : null });
      }
      return missing();
    }
    // A story starts again: its chat goes back to the moment the picks arrive.
    if (pathname === "/api/sessions" && method === "POST") {
      const s = body?.story && D.story[body.story];
      if (!s) return refuse();
      stage.set(String(s.sessionId), "presented");
      return ok(s.create, 201);
    }
    if ((hit = m(/^\/api\/sessions\/(\d+)\/(choose|greeting|sent|send-card)$/)) && method === "POST" && bySession.has(hit[1])) {
      const s = bySession.get(hit[1]), at = stage.get(hit[1]);
      if (hit[2] === "choose") {
        // Only the story's own choice is recorded.
        const want = s.choose.body, same = want.itemId != null ? String(body?.itemId) === String(want.itemId) : body?.bundleIndex === want.bundleIndex && body?.itemId == null;
        if (!same) return refuse("This static copy only has the story's own choice. Choosing another gift needs the full app.");
        if (at === "presented") stage.set(hit[1], "chosen");
        return ok(at === "final" ? s.sent : s.choose.response);
      }
      if (at === "presented") return refuse();
      if (hit[2] === "greeting") {
        // The card as it is being shown: the page's own wording, picture and From line, on the recorded card. Not kept.
        const g = s.greeting.greeting, pick = (key, fallback) => (body && key in body ? body[key] : fallback);
        return ok({ greeting: { ...g, text: pick("text", g.text), card: pick("cardKey", g.card), frame: pick("frame", g.frame), sticker: pick("sticker", g.sticker), from: pick("from", g.from), style: pick("style", g.style) } });
      }
      if (hit[2] === "sent") { stage.set(hit[1], "final"); return ok(s.sent); }
      return refuse("This static copy sends no email. You can copy or download the card instead.");
    }
    if ((hit = m(/^\/api\/recipients\/(\d+)\/confirm$/)) && method === "POST") {
      if (byRecipient.has(hit[1])) return ok(byRecipient.get(hit[1]).confirm);
      return D.recipient[hit[1]] ? ok(D.recipient[hit[1]]) : missing();
    }
    return refuse();
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    const at = url.pathname.indexOf("/api/");
    if (url.origin !== location.origin || at < 0) return realFetch(input, init);
    let body = null;
    try { body = init.body ? JSON.parse(init.body) : null; } catch { /* not JSON: treated as empty */ }
    const { status, body: out } = answer((init.method ?? "GET").toUpperCase(), url.pathname.slice(at), url.searchParams, body);
    // A short wait, so the page's "working" states show as they do against a server.
    await new Promise(resolve => setTimeout(resolve, init.method && init.method !== "GET" ? 180 : 40));
    return new Response(JSON.stringify(out), { status, headers: { "content-type": "application/json" } });
  };
  // Live progress comes over an event stream; the recorded chats are finished, so a stream stays silent.
  const RealEventSource = window.EventSource;
  window.EventSource = function (url, options) {
    if (!String(url).includes("/api/")) return new RealEventSource(url, options);
    return { url: String(url), readyState: 1, onmessage: null, onerror: null, close() { this.readyState = 2; }, addEventListener() {}, removeEventListener() {} };
  };
})();
