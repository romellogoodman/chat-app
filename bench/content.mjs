// Deterministic markdown that looks like a long model reply: prose, lists, tables and code.
// Each scenario gets its own seed so the held-out one never shares text with the tuning ones.

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const WORDS =
  "the a render stream token state store message reply model server buffer chunk parse markdown table list code block function value request response cache memo effect layout scroll thread sidebar update commit frame browser network latency throughput batch queue worker index array object string number boolean promise async await signal".split(
    " ",
  );

function sentence(r, n = 8 + Math.floor(r() * 14)) {
  const w = Array.from({ length: n }, () => WORDS[Math.floor(r() * WORDS.length)]);
  w[0] = w[0][0].toUpperCase() + w[0].slice(1);
  if (r() < 0.25) w[Math.floor(r() * n)] = "`" + WORDS[Math.floor(r() * WORDS.length)] + "()`";
  if (r() < 0.2) w[Math.floor(r() * n)] = "**" + WORDS[Math.floor(r() * WORDS.length)] + "**";
  return w.join(" ") + ".";
}

const CODE = {
  ts: (r) =>
    Array.from({ length: 6 + Math.floor(r() * 10) }, (_, i) =>
      i % 3 === 0
        ? `export function ${WORDS[i % WORDS.length]}${i}(input: string[]): number {`
        : i % 3 === 1
          ? `  const total = input.reduce((n, s) => n + s.length * ${i}, 0); // ${WORDS[(i * 7) % WORDS.length]}`
          : `  return total > ${i * 10} ? total : -1;\n}`,
    ).join("\n"),
  python: (r) =>
    Array.from({ length: 6 + Math.floor(r() * 10) }, (_, i) =>
      i % 2 === 0
        ? `def ${WORDS[i % WORDS.length]}_${i}(items: list[str]) -> dict:`
        : `    return {k: len(k) * ${i} for k in items if "${WORDS[(i * 3) % WORDS.length]}" in k}`,
    ).join("\n"),
  "": (r) =>
    Array.from(
      { length: 5 + Math.floor(r() * 6) },
      (_, i) => `${WORDS[i % WORDS.length]} = ${Math.floor(r() * 1000)}; print(${WORDS[(i + 3) % WORDS.length]})`,
    ).join("\n"),
};

/** A markdown reply of about `tokens` tokens (one token ~ 4 characters). */
export function makeReply(seed, tokens, { tables = false } = {}) {
  const r = rng(seed);
  const parts = [];
  let len = 0;
  const target = tokens * 4;
  while (len < target) {
    const k = r();
    let p;
    if (k < 0.4) p = Array.from({ length: 2 + Math.floor(r() * 4) }, () => sentence(r)).join(" ");
    else if (k < 0.55) p = Array.from({ length: 3 + Math.floor(r() * 4) }, () => "- " + sentence(r, 6)).join("\n");
    else if (k < 0.62) p = "## " + sentence(r, 4).slice(0, -1);
    else if (tables && k < 0.75) {
      const cols = 3 + Math.floor(r() * 2);
      const row = () => "| " + Array.from({ length: cols }, () => WORDS[Math.floor(r() * WORDS.length)]).join(" | ") + " |";
      p = [row(), "|" + " --- |".repeat(cols), ...Array.from({ length: 4 + Math.floor(r() * 4) }, row)].join("\n");
    } else {
      const langs = Object.keys(CODE);
      const lang = langs[Math.floor(r() * langs.length)];
      p = "```" + lang + "\n" + CODE[lang](r) + "\n```";
    }
    parts.push(p);
    len += p.length + 2;
  }
  return parts.join("\n\n");
}

/** Split text into ~4-character tokens, the way a model streams it. */
export function tokenize(text) {
  return text.match(/[\s\S]{1,4}/g) ?? [];
}

/** A chat with `n` messages alternating user/assistant, assistant ones full of markdown. */
export function makeHistory(seed, n, tokensPerReply = 300) {
  const r = rng(seed);
  const now = Date.now();
  const messages = [];
  for (let i = 0; i < n; i++) {
    const user = i % 2 === 0;
    messages.push({
      id: `h${seed}-${i}`,
      role: user ? "user" : "assistant",
      content: user ? sentence(r) : makeReply(seed * 1000 + i, tokensPerReply, { tables: i % 4 === 1 }),
      createdAt: now - (n - i) * 1000,
      ...(user ? {} : { model: "bench" }),
    });
  }
  return messages;
}

export const END = "Zqx end of reply.";

/** `n` saved chats of mixed size, newest first: most a few short turns, every tenth a longer one.
 *  Titles and text come from the seed, so two scenarios with different seeds share no chat. */
export function makeChats(seed, n) {
  const r = rng(seed);
  const now = Date.now();
  return Array.from({ length: n }, (_, i) => {
    const turns = i % 10 === 0 ? 12 + Math.floor(r() * 12) : 2 + Math.floor(r() * 6);
    const at = now - (i + 1) * 3_600_000;
    const messages = makeHistory(seed * 7919 + i, turns, 60 + Math.floor(r() * 200)).map((m, j) => ({
      ...m,
      id: `c${seed}-${i}-${j}`,
      createdAt: at - (turns - j) * 1000,
    }));
    return { id: `c${seed}-${i}`, title: sentence(r, 3 + Math.floor(r() * 4)).slice(0, -1), messages, createdAt: at - 60_000, updatedAt: at };
  });
}
