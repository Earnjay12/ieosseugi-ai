// The small AI: every word has a place (x, y) on a map and an arrow that points
// to where the next word should be. Writing means following arrows and picking
// one of the nearest words. Nothing here knows whether a sentence is true.

export const START = '시작';
export const END = '끝';
export const NEAR = 5; // how many nearby words can be picked
export const MAP_SIZE = 100; // the map runs from 0 to 100 both ways

// "세종대왕은 한글을 만들었다." -> ['세종대왕은', '한글을', '만들었다', END]
// The full stop becomes the END word, so the AI can pick it like any other word.
export function splitSentence(text) {
  return [...text.trim().replace(/\.$/, '').split(/\s+/), END];
}

// A worry and its answer are one line. Full stops stay on the words here,
// because an answer has two sentences and must not stop after the first.
export function splitTalk(worry, answer) {
  return [...worry.trim().split(/\s+/), ...answer.trim().split(/\s+/), END];
}

// For every word, the words that came right after it in the lines and how often,
// most often first: { 세종대왕은: [['책을', 2], ['한글을', 1]], ... }
// START holds the words that opened a line.
export function followers(lines) {
  const after = {};
  for (const line of lines) {
    const words = [START, ...line];
    for (let i = 0; i + 1 < words.length; i++) {
      const row = (after[words[i]] ||= {});
      row[words[i + 1]] = (row[words[i + 1]] || 0) + 1;
    }
  }
  return Object.fromEntries(Object.entries(after).map(([w, row]) => [w, Object.entries(row).sort((a, b) => b[1] - a[1])]));
}

export function makeRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ---------------------------------------------------------------- learning
// lines: arrays of words, each ending with END.
// Returns a learner; call step(n) until done, then toMap(learner).
// decay pulls every number a little toward the middle, so near words share the
// chance of being picked. apart keeps two words from sitting on the same spot,
// so the map stays readable.
export function makeLearner(lines, { seed = 1, decay = 0.0005, apart = 0.01, room = 0.45, rate = 1, push = 0.9 } = {}) {
  const names = [START];
  const index = new Map([[START, 0]]);
  const id = (w) => {
    if (!index.has(w)) {
      index.set(w, names.length);
      names.push(w);
    }
    return index.get(w);
  };
  const counts = new Map();
  let total = 0;
  for (const line of lines) {
    let prev = 0;
    for (const word of line) {
      const next = id(word);
      if (!counts.has(prev)) counts.set(prev, new Map());
      const row = counts.get(prev);
      row.set(next, (row.get(next) || 0) + 1);
      total += 1;
      prev = next;
    }
  }
  const V = names.length;
  const rnd = makeRandom(seed);
  const P = new Float64Array(V * 2);
  const A = new Float64Array(V * 2);
  for (let i = 0; i < V * 2; i++) P[i] = rnd() * 2 - 1;
  for (let i = 0; i < V * 2; i++) A[i] = rnd() * 2 - 1;
  const vP = new Float64Array(V * 2);
  const vA = new Float64Array(V * 2);
  const gP = new Float64Array(V * 2);
  const gA = new Float64Array(V * 2);
  const prob = new Float64Array(V);
  const rows = [...counts].map(([c, row]) => ({ c, row, sum: [...row.values()].reduce((a, b) => a + b, 0) }));

  function once() {
    gP.fill(0);
    gA.fill(0);
    for (const { c, row, sum } of rows) {
      const ax = A[c * 2];
      const ay = A[c * 2 + 1];
      let top = -Infinity;
      for (let w = 1; w < V; w++) {
        const dx = ax - P[w * 2];
        const dy = ay - P[w * 2 + 1];
        prob[w] = -(dx * dx + dy * dy);
        if (prob[w] > top) top = prob[w];
      }
      let z = 0;
      for (let w = 1; w < V; w++) {
        prob[w] = Math.exp(prob[w] - top);
        z += prob[w];
      }
      for (let w = 1; w < V; w++) {
        const g = ((prob[w] / z) * sum - (row.get(w) || 0)) / total;
        const dx = ax - P[w * 2];
        const dy = ay - P[w * 2 + 1];
        gA[c * 2] -= 2 * g * dx;
        gA[c * 2 + 1] -= 2 * g * dy;
        gP[w * 2] += 2 * g * dx;
        gP[w * 2 + 1] += 2 * g * dy;
      }
    }
    if (apart > 0) {
      for (let i = 1; i < V; i++) {
        for (let j = i + 1; j < V; j++) {
          const dx = P[i * 2] - P[j * 2];
          const dy = P[i * 2 + 1] - P[j * 2 + 1];
          const g = (apart * Math.exp(-(dx * dx + dy * dy) / (2 * room * room))) / (room * room);
          gP[i * 2] -= g * dx;
          gP[i * 2 + 1] -= g * dy;
          gP[j * 2] += g * dx;
          gP[j * 2 + 1] += g * dy;
        }
      }
    }
    for (let i = 2; i < V * 2; i++) {
      vP[i] = push * vP[i] - rate * (gP[i] + decay * P[i]);
      P[i] += vP[i];
    }
    for (let i = 0; i < V * 2; i++) {
      vA[i] = push * vA[i] - rate * (gA[i] + decay * A[i]);
      A[i] += vA[i];
    }
  }

  return {
    names,
    P,
    A,
    hasArrow: (i) => counts.has(i),
    step(n = 1) {
      for (let i = 0; i < n; i++) once();
    },
  };
}

// Turn what was learned into a map with whole-number places from 0 to 100.
// The AI writes with these rounded numbers, so anyone can check its choices
// by measuring the map.
export function toMap(learner, margin = 6) {
  const { names, P, A, hasArrow } = learner;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const see = (x, y) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (let i = 0; i < names.length; i++) {
    if (i > 0) see(P[i * 2], P[i * 2 + 1]);
    if (hasArrow(i)) see(A[i * 2], A[i * 2 + 1]);
  }
  const scale = (MAP_SIZE - margin * 2) / Math.max(maxX - minX, maxY - minY, 1e-9);
  const offX = (MAP_SIZE - (maxX - minX) * scale) / 2 - minX * scale;
  const offY = (MAP_SIZE - (maxY - minY) * scale) / 2 - minY * scale;
  const words = names.map((w, i) => {
    const entry = { w };
    if (i > 0) {
      entry.x = Math.round(P[i * 2] * scale + offX);
      entry.y = Math.round(P[i * 2 + 1] * scale + offY);
    }
    if (hasArrow(i)) {
      entry.ax = Math.round(A[i * 2] * scale + offX);
      entry.ay = Math.round(A[i * 2 + 1] * scale + offY);
    }
    return entry;
  });
  return { words, spread: Math.round(scale * scale * 100) / 100 };
}

// What the learner looks like right now, in the same 0..100 frame (not rounded).
export function snapshot(learner, margin = 6) {
  const { names, P } = learner;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 1; i < names.length; i++) {
    minX = Math.min(minX, P[i * 2]);
    maxX = Math.max(maxX, P[i * 2]);
    minY = Math.min(minY, P[i * 2 + 1]);
    maxY = Math.max(maxY, P[i * 2 + 1]);
  }
  const scale = (MAP_SIZE - margin * 2) / Math.max(maxX - minX, maxY - minY, 1e-9);
  const offX = (MAP_SIZE - (maxX - minX) * scale) / 2 - minX * scale;
  const offY = (MAP_SIZE - (maxY - minY) * scale) / 2 - minY * scale;
  return names.slice(1).map((w, k) => ({ w, x: P[(k + 1) * 2] * scale + offX, y: P[(k + 1) * 2 + 1] * scale + offY }));
}

// ---------------------------------------------------------------- writing
export const find = (map, w) => map.words.find((e) => e.w === w);
export const distance = (x1, y1, x2, y2) => Math.hypot(x1 - x2, y1 - y2);

// Where the next word should be. A word that was put on the map by hand has
// no arrow of its own, so it borrows from its three nearest neighbours:
// the nearer the neighbour, the more it counts.
export function arrowOf(map, w) {
  const e = find(map, w);
  if (!e) return null;
  if (e.ax !== undefined) return { x: e.ax, y: e.ay };
  if (e.x === undefined) return null;
  const near = map.words
    .filter((o) => o !== e && o.x !== undefined && o.ax !== undefined)
    .map((o) => ({ o, d: distance(e.x, e.y, o.x, o.y) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 3);
  if (!near.length) return null;
  let sum = 0;
  let x = 0;
  let y = 0;
  for (const { o, d } of near) {
    const weight = 1 / (d + 1);
    sum += weight;
    x += o.ax * weight;
    y += o.ay * weight;
  }
  return { x: Math.round(x / sum), y: Math.round(y / sum) };
}

// The five words nearest to where the arrow points, nearest first.
// "share" is how big each word's slice of the wheel is; the slices add up to 1.
export function candidates(map, w) {
  const at = arrowOf(map, w);
  if (!at) return [];
  const list = map.words
    .filter((e) => e.x !== undefined)
    .map((e, i) => ({ w: e.w, x: e.x, y: e.y, d: distance(at.x, at.y, e.x, e.y), i }))
    .sort((a, b) => a.d - b.d || a.i - b.i)
    .slice(0, NEAR);
  let sum = 0;
  for (const c of list) {
    c.share = Math.exp(-(c.d * c.d - list[0].d * list[0].d) / map.spread);
    sum += c.share;
  }
  for (const c of list) {
    c.share /= sum;
    delete c.i;
  }
  return list;
}

export function pickOne(list, rnd = Math.random) {
  let r = rnd();
  for (const c of list) {
    r -= c.share;
    if (r < 0) return c;
  }
  return list[list.length - 1];
}

// Carry on from the given words until END is picked.
// Returns every step so the screen can show how each word was chosen.
export function write(map, given, rnd = Math.random, limit = 14) {
  const words = [...given];
  const steps = [];
  let now = words.length ? words[words.length - 1] : START;
  let done = false;
  while (words.length < limit) {
    const list = candidates(map, now);
    if (!list.length) break;
    const picked = pickOne(list, rnd);
    steps.push({ from: now, at: arrowOf(map, now), list, picked: picked.w });
    if (picked.w === END) {
      done = true;
      break;
    }
    words.push(picked.w);
    now = picked.w;
  }
  return { words, steps, done };
}

// Every sentence the AI can write from the given words, with how likely each is.
// Used to check the map, not by the screen.
export function allWritings(map, given, limit = 8) {
  const out = new Map();
  const walk = (words, now, p) => {
    if (words.length >= limit) {
      const key = `${words.join(' ')} …`;
      out.set(key, (out.get(key) || 0) + p);
      return;
    }
    for (const c of candidates(map, now)) {
      if (p * c.share < 1e-6) continue; // too rare to matter
      if (c.w === END) {
        const key = words.join(' ');
        out.set(key, (out.get(key) || 0) + p * c.share);
      } else walk([...words, c.w], c.w, p * c.share);
    }
  };
  walk([...given], given.length ? given[given.length - 1] : START, 1);
  return out;
}

// Which neighbouring words of a sentence also sit side by side in the texts.
// Returns runs as [first, last] positions, each at least two words long.
export function sharedRuns(words, texts) {
  const pairs = new Set();
  for (const line of texts) for (let i = 0; i + 1 < line.length; i++) pairs.add(`${line[i]}\u0001${line[i + 1]}`);
  const runs = [];
  let from = 0;
  for (let i = 0; i < words.length; i++) {
    const joined = i + 1 < words.length && pairs.has(`${words[i]}\u0001${words[i + 1]}`);
    if (!joined) {
      if (i > from) runs.push([from, i]);
      from = i + 1;
    }
  }
  return runs;
}
