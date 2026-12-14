// Keyword search over chats: titles and message text, in the page. Every word of the query has to
// start a word somewhere in the chat (so "reg iso" finds "Regex for ISO dates"). A chat whose title
// holds the words ranks above one where they're only in the messages; newer wins ties. A plain scan
// is quick enough for a few thousand chats. No embeddings: what people type here is words they
// remember from the chat, which keywords find.
import type { Chat } from "./types";

export type SearchEntry = { chat: Chat; title: string; body: string };
export type SearchHit = {
  chat: Chat;
  /** Where the words were found. */
  inTitle: boolean;
  /** Message text around the first match (missing when the title matched and no message did). */
  snippet?: { text: string; marks: [number, number][] };
};

/** Lower-cased text for a chat, made once per open of the search box. Long chats are capped. */
const BODY_CAP = 400_000;
export function indexChats(chats: Chat[]): SearchEntry[] {
  return chats.map((chat) => {
    let body = "";
    for (const m of chat.messages) {
      if (body.length > BODY_CAP) break;
      if (m.content) body += m.content.replace(/\s+/g, " ") + "   ";
    }
    return { chat, title: chat.title.toLowerCase(), body };
  });
}

export function queryTerms(q: string) {
  return [...new Set(q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean))];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A term at the start of a word. */
const termRe = (t: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(t)}`, "iu");

export function searchChats(entries: SearchEntry[], q: string, limit = 50): SearchHit[] {
  const terms = queryTerms(q);
  if (!terms.length) return [];
  const res = terms.map(termRe);
  const scored: { hit: SearchHit; score: number }[] = [];
  for (const e of entries) {
    let score = 0;
    let titleAll = true;
    let firstBody = -1;
    let ok = true;
    for (const re of res) {
      const inTitle = re.test(e.title);
      const m = re.exec(e.body);
      if (!inTitle && !m) {
        ok = false;
        break;
      }
      if (inTitle) score += 10;
      else titleAll = false;
      if (m) {
        score += 1;
        if (firstBody < 0 || m.index < firstBody) firstBody = m.index;
      }
    }
    if (!ok) continue;
    if (titleAll) score += 20;
    scored.push({
      score,
      hit: {
        chat: e.chat,
        inTitle: titleAll,
        snippet: firstBody >= 0 ? snippet(e.body, firstBody, terms) : undefined,
      },
    });
  }
  scored.sort((a, b) => b.score - a.score || b.hit.chat.updatedAt - a.hit.chat.updatedAt);
  return scored.slice(0, limit).map((s) => s.hit);
}

/** About 140 characters of message text around `at`, with every term's matches marked. */
function snippet(body: string, at: number, terms: string[]) {
  let start = Math.max(0, at - 40);
  let end = Math.min(body.length, at + 110);
  // Stay inside one message.
  const before = body.lastIndexOf(" ", at);
  if (before >= start) start = before + 2;
  const after = body.indexOf(" ", at);
  if (after >= 0 && after < end) end = after - 1;
  // Start and end on word boundaries.
  if (start > 0 && body[start - 1] !== " " && body[start - 1] !== " ") {
    const sp = body.indexOf(" ", start);
    if (sp >= 0 && sp < at) start = sp + 1;
  }
  if (end < body.length) {
    const sp = body.lastIndexOf(" ", end);
    if (sp > at) end = sp;
  }
  const lead = start > 0 && body[start - 2] !== " " ? "…" : "";
  const tail = end < body.length && body[end + 1] !== " " ? "…" : "";
  const raw = body.slice(start, end).trim();
  const text = lead + raw + tail;
  const marks: [number, number][] = [];
  for (const t of terms) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escape(t)}`, "giu");
    for (const m of raw.matchAll(re)) marks.push([m.index + lead.length, m.index + lead.length + t.length]);
  }
  marks.sort((a, b) => a[0] - b[0]);
  return { text, marks };
}
