// A local stand-in for the Claude API, so tests exercise the real SDK path over HTTP
// with no key and no cost. It proves our plumbing, not the model's design quality.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeControls {
  requests: any[];
  headers: Record<string, string | string[] | undefined>[];
  /** Replies queued for the next interpret calls, overriding the default. */
  interpretReplies: unknown[];
  /** Number of upcoming render calls that should get an HTTP 400. */
  failRenders: number;
  /** Number of upcoming note-selection calls that should get an HTTP 400. */
  failPlans: number;
  /** Replies queued for the next suggestion calls. */
  suggestReplies: unknown[];
  delayMs: number;
  port?: number;
  url: string;
  close: () => Promise<void>;
}

const palettes = [
  ["#0f3d3e", "#f2f7f2", "#e2a93b"],
  ["#ffffff", "#17212b", "#2f6fed"],
  ["#23104f", "#efe9ff", "#ff6fb5"],
  ["#000000", "#ffffff", "#ffffff"],
];

function fakeDraft(label: string, index: number) {
  const [bg, fg, accent] = palettes[index % palettes.length]!;
  return `<!doctype html><html><head><style>
    body{margin:0;background:${bg};color:${fg};font:17px/1.4 -apple-system,Helvetica,sans-serif;padding:64px 24px;min-height:100vh;box-sizing:border-box}
    h1{font-size:${index === 3 ? 96 : 34}px;line-height:1.05;margin:0 0 16px}
    p{opacity:.8}.bar{height:10px;background:${accent};margin:24px 0;width:${40 + index * 18}%}
    body{position:relative}.week{position:absolute;top:400px;left:24px;right:24px;display:flex;gap:8px}.week span{flex:1;height:120px;background:${accent};opacity:.5}
    </style></head><body><h1 data-mark="amount">You have $${1240 + index * 311} safe to spend</h1><div class="bar"></div>
    <p>${label}. Rent clears Thursday, and Maya's birthday is covered.</p>
    <section class="week" id="week" data-mark="week"><span></span><span></span><span></span></section>
    <div style="height:${index === 0 ? 2000 : 200}px"></div><footer>Last synced 9:41</footer></body></html>`;
}

/** The goals a request was sent in its <thread_goals> block. */
function goalsSent(body: any): string[] {
  const text = (body.messages[0].content as any[]).map((b) => b.text ?? "").join("\n");
  const block = text.match(/<goals>\n([\s\S]*?)\n<\/goals>/)?.[1] ?? "";
  return block.split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2));
}

export async function startFakeAnthropic(defaults: Partial<FakeControls> = {}): Promise<FakeControls> {
  let renderIndex = 0;
  const checkCounts = new Map<string, number>();
  const controls: FakeControls = {
    requests: [], headers: [], interpretReplies: [], failRenders: 0, failPlans: 0, suggestReplies: [], delayMs: 0, url: "",
    close: () => new Promise<void>((done) => server.close(() => done())),
    ...defaults,
  };

  const reply = (body: any): string => {
    const schema = body.output_config?.format?.schema;
    const lastText = [...body.messages[0].content].reverse().find((b: any) => b.type === "text")?.text ?? "";
    const ids = (re: RegExp) => [...JSON.stringify(body.messages[0].content).matchAll(re)].map((m) => m[1]!);
    // The handoff brief: cites real ids from what it was sent, plus one invented id to drop.
    if (schema?.required?.includes("openQuestions")) {
      const all = JSON.stringify(body.messages[0].content);
      const cited = [...all.matchAll(/\[((?:note|goal|pick|reject|comment|point|nudge|answer|rule|setaside):[a-z0-9:]+)\]/g)].map((m) => m[1]!);
      const screens = [...all.matchAll(/<(?:screen|flow) id=\\"([a-f0-9]+)\\"/g)].map((m) => m[1]!);
      const cite = [...new Set(cited)].slice(0, 2).concat("note:deadbeef00");
      return JSON.stringify({
        concept: { text: "Money that speaks once a week: calm, never urgent.", cites: cite },
        strategy: [{ title: "Calm over complete", text: "Show what's safe to spend; hide the rest until asked.", cites: cite }, { title: "", text: "", cites: [] }],
        items: screens.map((id) => ({
          screenId: id,
          direction: { text: "One number leads; the rest explains it.", cites: cite },
          settled: [{ text: "The safe-to-spend number is the first read.", cites: cite }],
          open: [{ text: "How the week is shown.", cites: [] }],
        })),
        openQuestions: [{ text: "Does the app ever notify?", cites: [] }],
      });
    }
    // Reading a reaction: the first piece it's offered, disliked, plus an invented id to drop.
    if (schema?.required?.length === 1 && schema.required[0] === "reads") {
      const refs = [...lastText.matchAll(/^\[([a-z-]+(?::[a-z0-9]+)?)\]/gm)].map((m) => m[1]!);
      return JSON.stringify({ reads: refs.length ? [{ ref: refs[0], verdict: "dislike" }, { ref: "change:99", verdict: "like" }] : [] });
    }
    // Suggesting rules from repeated direction: one, from the first three items it's shown.
    if (schema?.required?.length === 1 && schema.required[0] === "suggestions") {
      const ids = [...lastText.matchAll(/^\[([a-f0-9]+)\]/gm)].map((m) => m[1]!);
      return JSON.stringify({ suggestions: ids.length >= 3 ? [{ text: "Keep the screen quiet: one thing at a time", polarity: "do", basedOn: ids.slice(0, 3) }, { text: "Too thin", polarity: "dont", basedOn: ids.slice(0, 1) }] : [] });
    }
    // Questions after a pick: two, one with an empty choice to drop, and one empty question to drop.
    if (schema?.required?.includes("questions")) {
      return JSON.stringify({
        questions: [
          { text: "Is the forecast line what made it closest, or the calm headline?", choices: ["The forecast", "The headline", ""] },
          { text: "Should the week stay visible, or fold away until asked?", choices: ["Stay visible", "Fold away"] },
          { text: "  ", choices: [] },
        ],
      });
    }
    if (schema?.required?.includes("concepts")) {
      if (controls.suggestReplies.length) return JSON.stringify(controls.suggestReplies.shift());
      const notes = ids(/(?:note|summary) id=\\"([a-f0-9]+)\\"/g);
      return JSON.stringify({
        concepts: [{ name: "Trust", noteIds: notes.slice(0, 3), question: "These seem to be about trust. Group them?" }],
        relationships: [
          { from: { kind: "note", id: notes[0] }, to: { kind: "note", id: notes[1] }, kind: "tension", question: "Are these two in tension?" },
          { from: { kind: "note", id: "deadbeef00" }, to: { kind: "note", id: notes[1] }, kind: "supports", question: "Invented?" },
          { from: { kind: "note", id: notes[2] }, to: { kind: "note", id: notes[3] }, kind: "example", question: "Is this an example of that?" },
          { from: { kind: "note", id: notes[1] }, to: { kind: "note", id: notes[3] }, kind: "supports", question: "Does this support that?" },
        ],
      });
    }
    if (schema?.required?.includes("letter") && schema?.required?.includes("reason")) {
      const goal = lastText.match(/This round's goal was: "([^"]*)"/)?.[1] ?? "";
      return JSON.stringify({ letter: "b", reason: `B answers "${goal}" best: the number leads and the rest explains it.` });
    }
    if (schema?.required?.length === 1 && schema.required[0] === "goals") {
      return JSON.stringify({ goals: ["One value leads; the rest explains it.", "Change shows through motion, not colour.", ""] });
    }
    if (schema?.required?.length === 1 && schema.required[0] === "steps") {
      return JSON.stringify({ steps: ["Decide what leads, and how it's phrased", "How change shows in the tickers", "The day as the screen's structure", ""] });
    }
    if (schema?.required?.length === 1 && schema.required[0] === "settled") {
      const task = lastText.match(/finished this task on the \*\*.+?\*\* screen:\n\n(.*)/)?.[1] ?? "the task";
      return JSON.stringify({ settled: `Settled for "${task}": the safe-to-spend amount leads, as a sentence.` });
    }
    if (schema?.required?.includes("baseline")) {
      const notes = ids(/note id=\\"([a-f0-9]+)\\"/g);
      const cite = (i: number) => [{ kind: "note", id: notes[i] ?? notes[0] ?? "", quote: "" }];
      const part = (p: any) => ({ id: "", layer: "", values: [], maxPasses: 0, options: [], generic: false, owner: "agent", detail: "", ...p });
      const layer = (key: string, include: boolean, goal: string) => ({ key, include, goal, cites: cite(0) });
      const current = lastText.match(/<current_process>\n([\s\S]*?)\n<\/current_process>/);
      const base = current
        ? (JSON.parse(current[1]!).parts as any[]).map((p) => ({ ...p, layer: p.layer ?? "", cites: [] }))
        : [
            part({ kind: "question", layer: "direction", title: "A moment or a stream?", detail: "Does it explain a point in time, or show the change?", cites: cite(0) }),
            part({ kind: "structure", layer: "states", title: "Across the trading day", detail: "The same screen at three points in the day.", values: ["Open", "Midday", "Close"], cites: cite(0) }),
            part({ kind: "fork", title: "Moment or stream", detail: "One family explains each moment; the other shows the change.", values: ["Snapshot", "Stream"], cites: cite(1) }),
            part({ kind: "gate", title: "No colour-only change", detail: "Fail if a change is shown by red or green alone.", cites: cite(0) }),
            part({ kind: "loop", layer: "states", title: "A theme emerges", detail: "Repeat until one theme leads.", maxPasses: 2, cites: cite(0) }),
            part({ kind: "check", title: "Accessible contrast", detail: "Text meets contrast.", layer: "correctness", cites: [], generic: true }),
            part({ kind: "check", layer: "ui", title: "Feels calm", detail: "Does it feel calm?", cites: cite(1), owner: "designer" }),
            part({ kind: "pause", title: "Which single number?", detail: "The notes don't say which.", options: ["P&L", "A rating", "A theme"], cites: cite(0) }),
            part({ kind: "ritual", title: "Not a kind", cites: [] }),
          ];
      const parts = current ? [...base, part({ kind: "gate", title: "From the revision", detail: "Added on request.", cites: cite(0) })] : base;
      const layers = [
        layer("direction", true, "Decide whether the dashboard explains a moment or shows the change."),
        layer("interaction", true, "How a ticker moves when its value changes."),
        layer("structure", false, "What leads."),
        layer("ui", true, "Calm type and motion on the tickers."),
        layer("states", true, "The day from open to close."),
        layer("correctness", true, "Realistic tickers and copy."),
        { key: "made-up", include: true, goal: "", cites: [] },
      ];
      const concept = { text: "A dashboard that tells one simple story about the trading day, through how its tickers move.", cites: cite(0) };
      const goals = current
        ? (JSON.parse(current[1]!).goals as any[]).filter((g) => g.source !== "designer").map((g) => ({ id: g.id, text: g.text, cites: [] }))
        : [
            { id: "", text: "One value leads, and the rest of the screen explains it.", cites: cite(0) },
            { id: "", text: "Change shows through motion in the tickers, not colour.", cites: cite(1) },
            { id: "", text: "", cites: [] },
          ];
      return JSON.stringify({ concept, goals, baseline: ["Research", "Wireframes", "Visual design", "Critique", "Polish"], thin: "The notes never say which number leads.", layers, parts });
    }
    if (schema?.required?.includes("takes")) {
      const count = Number(lastText.match(/Write (\d+) candidates/)?.[1] ?? 4);
      const wild = lastText.includes("Make exactly one of them a wildcard");
      const layer = lastText.match(/This round is the \*\*(.+?)\*\* layer/)?.[1] ?? "Layer";
      const round = (lastText.includes("Build on the draft") ? "built" : "fresh");
      return JSON.stringify({
        axis: "how much of the day is visible",
        takes: Array.from({ length: count }, (_, i) => ({
          label: `${layer} ${round} ${i + 1}`, rationale: `Answers "A moment or a stream?" one way (${i}).`, wildcard: wild && i === count - 1,
        })),
      });
    }
    if (schema?.required?.includes("worked")) {
      return JSON.stringify({
        summary: "It ended on a stream that pauses at each hour.",
        worked: ["A stream with hourly pauses"], rejected: ["Colour-coded tickers: too noisy"], open: ["Which number leads"],
      });
    }
    if (schema?.required?.includes("coverage")) {
      const label = lastText.match(/<design label="([^"]*)">/)?.[1] ?? body.messages[0].content.map((b: any) => b.text ?? "").join("").match(/<design label="([^"]*)">/)?.[1] ?? "";
      const seen = (checkCounts.get(`critique:${label}`) ?? 0) + 1;
      checkCounts.set(`critique:${label}`, seen);
      const partIds = [...lastText.matchAll(/^- \[([a-f0-9]+)\] (Gate|Loop|Check)/gm)].map((m) => m[1]!);
      const index = Number(label.match(/(\d+)$/)?.[1] ?? 1);
      return JSON.stringify({
        coverage: [
          { concept: "Time as a organizing principle", status: seen === 1 ? "partial" : "expressed", how: "The day runs left to right." },
          { concept: "Meaning through motion", status: "expressed", how: "Tickers shift, not recolour." },
        ],
        results: partIds.map((id) => ({ partId: id, pass: true, note: "Holds." })),
        problems: seen === 1 ? ["The leading number is too small to lead."] : [],
        score: 10 - index,
      });
    }
    if (schema?.required?.includes("results")) {
      const label = lastText.match(/in this state: (.*)/)?.[1] ?? "";
      const partIds = [...lastText.matchAll(/^- \[([a-f0-9]+)\] (Gate|Loop|Check)/gm)].map((m) => ({ id: m[1]!, kind: m[2]! }));
      const seen = (checkCounts.get(label) ?? 0) + 1;
      checkCounts.set(label, seen);
      // Designs at Close fail the gate the first time, so a rework happens.
      return JSON.stringify({
        results: partIds.map((p) => ({ partId: p.id, pass: !(p.kind === "Gate" && label.includes("Close") && seen === 1), note: `Checked ${label}.` })),
      });
    }
    if (schema?.required?.includes("aspects")) {
      const round = (lastText.match(/^- \(/gm) ?? []).length;
      return JSON.stringify({
        of: "A train timetable printed on a station wall",
        for: "Lets a hurried traveller find their next train in seconds.",
        aspects: [
          { category: "type", text: `Departure times are set huge and alone (${round}); everything else is small.`, region: { x: 0.05, y: 0.1, width: 0.4, height: 0.5 } },
          { category: "colour", text: `One yellow band marks the next train (${round}); the rest is black on white.`, region: { x: 0, y: 0.3, width: 1, height: 0.12 } },
          { category: "layout", text: `Rows run strictly by time (${round}), so position alone says what's next.`, region: { x: -0.2, y: 0.2, width: 5, height: 0.7 } },
          { category: "layout", text: `Rows run strictly by time (${round}), so position alone says what's next.`, region: { x: 0, y: 0, width: 1, height: 1 } },
          { category: "invented", text: "Not a real category", region: { x: 0, y: 0, width: 1, height: 1 } },
        ],
      });
    }
    if (schema?.required?.includes("tangents")) {
      const moves = (lastText.match(/each of these moves: ([a-z, ]+)\./)?.[1] ?? "").split(", ").filter(Boolean);
      return JSON.stringify({
        tangents: [
          ...moves.map((m: string) => ({ move: m, text: `What if (${m}) the balance were never shown at all?` })),
          { move: moves[0], text: "A duplicate of the first move" },
          { move: "invent", text: "Not a real move" },
        ],
      });
    }
    if (schema?.required?.includes("manifestations")) {
      return JSON.stringify({
        manifestations: [
          "Restraint: one number on the screen, everything else a tap away",
          "Slow motion: numbers settle in rather than snapping",
          "Plain words: no jargon in any label",
          "What's hidden: no red, ever",
        ],
      });
    }
    if (schema?.required?.includes("axis")) {
      const queued = controls.interpretReplies.shift();
      if (queued !== undefined) return JSON.stringify(queued);
      const count = Number(lastText.match(/Propose (\d+)/)?.[1] ?? 4);
      const noteIds = [...JSON.stringify(body.messages[0].content).matchAll(/note id=\\"([a-f0-9]+)\\"/g)].map((m) => m[1]);
      const labels = ["Forecast as one sentence", "Balance behind a tap", "Week as a shape", "No numbers at all"];
      const answers = ["One sentence, no number", "Balance hidden behind a tap", "The week drawn as a shape", "Nothing numeric at all"];
      return JSON.stringify({
        axis: "how much of the money is visible up front",
        // What it took from the designer: one real reading, and one empty to drop.
        understood: [{ heard: "Show what is safe to spend", took: "You want one number that answers whether you can spend." }, { heard: "", took: "" }],
        interpretations: Array.from({ length: count }, (_, i) => ({
          label: labels[i],
          answer: answers[i],
          rationale: "Tries leading with what is safe to spend, and accepts hiding the exact balance.",
          noteIds: noteIds.slice(0, 2),
          manifestationIds: [...ids(/\[manifestation ([a-f0-9]+)\]/g).slice(0, 1), "ffffffffff"],
          exaggerated: !lastText.includes("close variations") && i === count - 1,
        })),
      });
    }
    if (schema?.required?.includes("noteIds")) {
      const ids = [...JSON.stringify(body.messages[0].content).matchAll(/note id=\\"([a-f0-9]+)\\"/g)].map((m) => m[1]);
      return JSON.stringify({ noteIds: ids.slice(0, Math.max(1, ids.length - 1)) });
    }
    const label = lastText.match(/(?:Interpretation|Variation|Combination) to draw: (.*)/)?.[1] ?? "Draft";
    const firstNote = ids(/note id=\\"([a-f0-9]+)\\"/g)[0];
    const sources = {
      fromYou: [
        { what: "The amount that's safe to spend leads", because: firstNote ? [{ kind: "note", id: firstNote }] : [] },
        { what: "A green header", because: [{ kind: "note", id: "ffffffffff" }, { kind: "reaction", quote: "words nobody wrote" }] },
      ],
      fromModel: [{ what: "A bottom tab bar", why: "Nothing covers navigation.", at: ["tab-bar"] }],
      // One check per goal the round was given, with one made-up goal and one bad status to drop.
      goals: [
        ...goalsSent(body).map((goal, i) => ({ goal, status: i === 0 ? "met" : "partly", how: "Somewhere on the screen." })),
        { goal: "", status: "met", how: "" },
        { goal: "Bogus", status: "maybe", how: "" },
      ],
      // Two real trade-offs and one with nothing it favours, to drop.
      tradeoffs: [
        { favours: "one number that's enough to decide whether to spend", cost: "the breakdown, a tap away", at: ["amount", "Not A Label!"] },
        { favours: "a calm first screen", cost: "recent activity below the fold", against: { round: 1, said: "Not worth it. Something." } },
        { favours: "", cost: "nothing" },
      ],
      // Two real assumptions and one empty to drop.
      assumptions: [
        { question: "Should the amount update as soon as a payment clears?", assumed: "As soon as it clears", alternative: "Once a day" },
        { question: "Does the week matter more than the month?", assumed: "The week" },
        { question: "", assumed: "" },
      ],
      changes: JSON.stringify(body).includes("what you changed from the design this round started from") ? ["The amount moved into the header", "The tab bar is gone"] : [],
    };
    const parti = `<parti>\n<idea>${label}: one thing leads, the rest waits</idea>\n<svg viewBox="0 0 120 80" onload="alert(1)"><script>alert(1)</script><circle cx="60" cy="40" r="14" fill="red"/><rect x="10" y="60" width="100" height="6" fill="url(#g)" opacity="0.4"></rect><foreignObject><div>x</div></foreignObject></svg>\n</parti>`;
    if (lastText.includes("Reply with only its `<parti>` block")) return parti;
    // A grid, and interactions with one line that isn't in the asked-for shape, to be dropped.
    const structure = `<grid>4 columns,  16px margins, 12px gutters, 8px unit</grid>\n<interactions>\n- The amount [amount]: tap to edit it in place.\n- ${label} [week]: swipe left to send again.\nnot a line in the shape\n</interactions>`;
    // A flow is drawn as a strip of steps, wider than one device.
    const isFlow = JSON.stringify(body).includes("This is a flow, not a single screen");
    const html = isFlow
      ? `<!doctype html><html><head><style>body{margin:0;padding:40px;display:flex;align-items:flex-start;width:max-content;background:#eeeef0;font:14px system-ui}.frame{width:390px;height:844px;background:#fff;overflow:hidden}.move{width:120px;padding:300px 12px 0}</style></head><body>${[1, 2, 3].map((n) => `<section class="step"><p>${n} · Step ${n}</p><div class="frame"><h1>${label} ${n}</h1></div></section>`).join('<div class="move">taps Next →</div>')}</body></html>`
      : fakeDraft(label, renderIndex++);
    return "```html\n" + html + "\n```\n" + parti + "\n" + structure + "\n<sources>\n" + JSON.stringify(sources) + "\n</sources>";
  };

  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", async () => {
      const body = JSON.parse(raw);
      controls.requests.push(body);
      controls.headers.push(req.headers);
      await new Promise((r) => setTimeout(r, controls.delayMs));
      const isRender = !body.output_config?.format;
      const isPlan = !!body.output_config?.format?.schema?.required?.includes("noteIds");
      if ((isRender && controls.failRenders > 0) || (isPlan && controls.failPlans > 0)) {
        if (isRender) controls.failRenders--;
        else controls.failPlans--;
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "bad draft" } }));
        return;
      }
      const text = reply(body);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send("message_start", {
        message: {
          id: "msg_fake", type: "message", role: "assistant", model: body.model, content: [],
          stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 },
        },
      });
      send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
      send("content_block_stop", { index: 0 });
      send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
      send("message_stop", {});
      res.end();
    });
  });
  await new Promise<void>((done) => server.listen(controls.port ?? 0, "127.0.0.1", done));
  controls.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return controls;
}
