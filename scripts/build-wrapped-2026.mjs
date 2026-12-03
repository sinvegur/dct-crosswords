// Builds the static data snapshot behind /2026wrapped.
//
//   node --env-file=.env scripts/build-wrapped-2026.mjs
//
// Reads published puzzles and attempts with the public anon key (the same
// data any solver's browser can read) and writes src/data/wrapped2026.json.
// Re-run it before sharing the page to pick up the latest solves.

import { writeFileSync } from 'node:fs';

const URL_ = process.env.VITE_SUPABASE_URL;
const KEY = process.env.VITE_SUPABASE_ANON_KEY;
if (!URL_ || !KEY) throw new Error('VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY missing');

const YEAR = '2026';

// Never part of any stat: editor test solves, a shared name, AI runs.
const EXCLUDED = new Set([
  'editor', 'editor (eso)', 'eso', 'sahibi geldi',
  // Shared name used by several people, and AI test runs.
  'guest', 'claude opus 5.5', 'gemini 4 neon',
]);

// Same person under different spellings (lower-cased key -> canonical key).
// Only merged where the names never (or almost never) solved the same puzzle.
const MERGE = {
  'başake': 'basake',
  'başak': 'basake',
  fey: 'feycey',
  'tanık': 'gerçek can tanık',
};

async function get(path) {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const res = await fetch(`${URL_}/rest/v1/${path}`, {
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, Range: `${from}-${from + 999}` },
    });
    if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
    const rows = await res.json();
    all.push(...rows);
    if (rows.length < 1000) return all;
  }
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const puzzles = (await get('puzzles?select=id,title,slug,created_at,solution_grid,clues&order=created_at'))
  .filter((p) => p.created_at.startsWith(YEAR));
const puzzleIds = new Set(puzzles.map((p) => p.id));
const raw = (await get('attempts?select=puzzle_id,solver_name,elapsed_ms,completed_at'))
  .filter((a) => puzzleIds.has(a.puzzle_id) && a.completed_at.startsWith(YEAR));

// --- people -----------------------------------------------------------------
const keyOf = (name) => {
  const k = name.trim().toLocaleLowerCase('tr').replace(/\s+/g, ' ');
  return MERGE[k] ?? k;
};
const variants = new Map(); // key -> Map(rawName -> count)
const attempts = [];
for (const a of raw) {
  const key = keyOf(a.solver_name);
  if (!key || EXCLUDED.has(key)) continue;
  const v = variants.get(key) ?? new Map();
  const name = a.solver_name.trim();
  v.set(name, (v.get(name) ?? 0) + 1);
  variants.set(key, v);
  attempts.push({ ...a, key });
}
// Display the spelling used most often, with a capital first letter.
const display = (key) => {
  const name = [...variants.get(key)].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
  return name.charAt(0).toLocaleUpperCase('tr') + name.slice(1);
};

// Best solve per person per puzzle (some people solved a puzzle twice).
const best = new Map(); // puzzleId -> Map(key -> attempt)
for (const a of attempts) {
  const m = best.get(a.puzzle_id) ?? new Map();
  const prev = m.get(a.key);
  if (!prev || a.elapsed_ms < prev.elapsed_ms) m.set(a.key, a);
  best.set(a.puzzle_id, m);
}

const count = (fn) => {
  const c = new Map();
  for (const [pid, m] of best) {
    for (const k of fn(pid, [...m.values()])) c.set(k, (c.get(k) ?? 0) + 1);
  }
  return c;
};
const top = (c, n) =>
  [...c].sort((a, b) => b[1] - a[1] || display(a[0]).localeCompare(display(b[0]), 'tr'))
    .slice(0, n)
    .map(([k, v]) => ({ name: display(k), count: v }));

const ranked = (xs) => [...xs].sort((a, b) => a.elapsed_ms - b.elapsed_ms);
const solvedCount = count((_, xs) => xs.map((a) => a.key));
const wins = count((_, xs) => [ranked(xs)[0].key]);
const top10 = count((_, xs) => ranked(xs).slice(0, 10).map((a) => a.key));
const firstFinish = count((_, xs) => [
  [...xs].sort((a, b) => a.completed_at.localeCompare(b.completed_at))[0].key,
]);

// Loyal = everyone with the most puzzles solved (ideally all of them).
const maxSolved = Math.max(...solvedCount.values());
const loyal = [...solvedCount]
  .filter(([, v]) => v === maxSolved)
  .map(([k]) => display(k))
  .sort((a, b) => a.localeCompare(b, 'tr'));

// --- puzzles ----------------------------------------------------------------
const perPuzzle = puzzles.map((p) => {
  const xs = [...(best.get(p.id)?.values() ?? [])];
  return {
    title: p.title,
    slug: p.slug,
    date: p.created_at.slice(0, 10),
    solvers: xs.length,
    medianMin: xs.length ? +(median(xs.map((a) => a.elapsed_ms)) / 60000).toFixed(1) : null,
  };
});
const withTimes = perPuzzle.filter((p) => p.solvers >= 5);
const byMedian = [...withTimes].sort((a, b) => a.medianMin - b.medianMin);
const mostSolved = [...perPuzzle].sort((a, b) => b.solvers - a.solvers)[0];

// Closest finish between 1st and 2nd.
let closest = null;
for (const p of puzzles) {
  const r = ranked(best.get(p.id)?.values() ?? []);
  if (r.length < 2) continue;
  const gap = r[1].elapsed_ms - r[0].elapsed_ms;
  if (!closest || gap < closest.gapMs) {
    closest = { title: p.title, slug: p.slug, gapMs: gap, winner: display(r[0].key), runnerUp: display(r[1].key) };
  }
}

// --- grid & clue trivia -----------------------------------------------------
const letters = new Map();
let blacks = 0;
let words = 0;
let longest = '';
const fullLength = []; // answers spanning a whole row/column
const answerPuzzles = new Map(); // answer -> Set(puzzle title)
for (const p of puzzles) {
  const g = p.solution_grid.map((row) => [...row]);
  for (const row of g) for (const ch of row) {
    if (ch === '#' || ch === '.') blacks++;
    else if (ch.trim()) letters.set(ch, (letters.get(ch) ?? 0) + 1);
  }
  const lines = [...g.map((r) => r.join('')), ...g[0].map((_, c) => g.map((r) => r[c]).join(''))];
  for (const line of lines) for (const w of line.split(/[#.\s]+/)) {
    if (w.length >= 2) {
      words++;
      if (w.length > longest.length) longest = w;
      if (w.length === g.length) fullLength.push({ answer: w, title: p.title });
      if (w.length >= 3) {
        const set = answerPuzzles.get(w) ?? new Set();
        set.add(p.title);
        answerPuzzles.set(w, set);
      }
    }
  }
}
let clueCount = 0;
for (const p of puzzles) for (const dir of ['across', 'down']) {
  clueCount += Object.values(p.clues?.[dir] ?? {}).filter((c) => typeof c === 'string' && c.trim()).length;
}
const letterRank = [...letters].sort((a, b) => b[1] - a[1]);
const turkish = ['Ç', 'Ğ', 'İ', 'Ö', 'Ş', 'Ü'].map((l) => ({ letter: l, count: letters.get(l) ?? 0 }));

const out = {
  generatedAt: new Date().toISOString(),
  totals: {
    puzzles: puzzles.length,
    solves: attempts.length,
    solvers: variants.size,
    hours: Math.round(attempts.reduce((s, a) => s + a.elapsed_ms, 0) / 3.6e6),
    clues: clueCount,
    letters: [...letters.values()].reduce((a, b) => a + b, 0),
    blackSquares: blacks,
  },
  loyal: { solved: maxSolved, of: puzzles.length, names: loyal },
  wins: top(wins, 5),
  top10: top(top10, 5),
  firstFinish: top(firstFinish, 5),
  mostSolved,
  hardest: byMedian.at(-1),
  easiest: byMedian[0],
  closest,
  curve: perPuzzle,
  trivia: {
    topLetter: { letter: letterRank[0][0], count: letterRank[0][1] },
    rarest: letterRank.slice(-3).reverse().map(([letter, c]) => ({ letter, count: c })),
    turkish,
    longestWord: longest,
    fullLength,
    // Answers that showed up in 3+ different puzzles.
    favourites: [...answerPuzzles]
      .filter(([, t]) => t.size >= 3)
      .map(([answer, t]) => ({ answer, puzzles: t.size }))
      .sort((a, b) => b.puzzles - a.puzzles || a.answer.localeCompare(b.answer, 'tr')),
  },
};

writeFileSync(new URL('../src/data/wrapped2026.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out, (k, v) => (k === 'curve' ? `[${v.length} puzzles]` : v), 2));
