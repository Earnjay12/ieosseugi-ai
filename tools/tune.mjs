// Tries seeds and decay values and prints the ones that pass the checklist.
// The chosen values are then written into tools/make-data.mjs by hand.
//   node tools/tune.mjs story|talk|writer [seeds] [decays...]
import { END, START, makeLearner, toMap, candidates, allWritings, splitSentence, splitTalk, find, distance } from '../docs/model.js';
import { STORY, TALK, WORRIES, WARM, WRITERS, OTHERS } from './texts.mjs';

const [, , which = 'story', seedCount = '40', apartArg = '0.01', roomArg = '0.45', ...decayArgs] = process.argv;
const APART = Number(apartArg);
const ROOM = Number(roomArg);
const decays = decayArgs.length ? decayArgs.map(Number) : [0.005, 0.01, 0.02, 0.03, 0.05];
const STEPS = 2500;

export function learn(lines, seed, decay, steps = STEPS) {
  const learner = makeLearner(lines, { seed, decay, apart: APART, room: ROOM });
  learner.step(steps);
  return toMap(learner);
}

const crowded = (map) => {
  const seen = new Set();
  let n = 0;
  for (const e of map.words) {
    if (e.x === undefined) continue;
    const k = `${e.x},${e.y}`;
    if (seen.has(k)) n += 1;
    seen.add(k);
  }
  return n;
};
const closest = (map) => {
  let best = Infinity;
  const ws = map.words.filter((e) => e.x !== undefined);
  for (let i = 0; i < ws.length; i++) for (let j = i + 1; j < ws.length; j++) best = Math.min(best, distance(ws[i].x, ws[i].y, ws[j].x, ws[j].y));
  return best;
};

function story(seed, decay) {
  const lines = STORY.map(splitSentence);
  const map = learn(lines, seed, decay);
  const known = new Set(STORY.map((s) => s.replace(/\.$/, '')));
  const kind = (w) => (/[은는]$/.test(w) ? 'who' : /[을를]$/.test(w) ? 'what' : w === END ? 'end' : 'did');
  const shaped = (s) => {
    const ws = s.split(' ');
    return ws.length === 3 && kind(ws[0]) === 'who' && kind(ws[1]) === 'what' && kind(ws[2]) === 'did';
  };
  const rate = (given) => {
    let ok = 0;
    let fresh = 0;
    for (const [s, p] of allWritings(map, given)) {
      if (shaped(s)) ok += p;
      if (!known.has(s)) fresh += p;
    }
    return { ok, fresh };
  };
  const whos = [...new Set(lines.map((l) => l[0]))];
  const whats = [...new Set(lines.map((l) => l[1]))];
  let worstShape = 1;
  for (const w of whos) worstShape = Math.min(worstShape, rate([w]).ok);
  // The five people a student can pick: mostly learned sentences, and the likeliest one is learned.
  const five = ['세종대왕은', '이순신은', '장영실은', '나는', '친구는'].map((w) => {
    const all = [...allWritings(map, [w])].sort((a, b) => b[1] - a[1]);
    return { w, fresh: rate([w]).fresh, top: known.has(all[0][0]) };
  });
  const laptop = candidates(map, '세종대왕은').find((c) => c.w === '노트북을');
  const odd = rate(['세종대왕은', '노트북을']).ok;
  const lp = find(map, '노트북을');
  const near3 = map.words
    .filter((e) => e.x !== undefined && e.w !== '노트북을')
    .map((e) => ({ w: e.w, d: distance(lp.x, lp.y, e.x, e.y) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 3);
  const pass =
    worstShape >= 0.92 && five.every((f) => f.top && f.fresh >= 0.17 && f.fresh <= 0.33) && laptop && laptop.share >= 0.04 && odd >= 0.92 && near3.every((n) => whats.includes(n.w)) && crowded(map) === 0 && closest(map) >= 5;
  return {
    pass,
    line: `shape>=${worstShape.toFixed(2)} new=${five.map((f) => `${f.fresh.toFixed(2)}${f.top ? '' : '!'}`).join('/')} laptop=${laptop ? laptop.share.toFixed(3) : 0} odd=${odd.toFixed(2)} near=${near3.map((n) => n.w).join(',')} closest=${closest(map).toFixed(1)}`,
  };
}

function talk(seed, decay) {
  const map = learn(
    TALK.map(([a, b]) => splitTalk(a, b)),
    seed,
    decay,
  );
  const warm = (s) => {
    let rest = s;
    let n = 0;
    while (rest.length) {
      const piece = WARM.find((p) => rest === p || rest.startsWith(`${p} `));
      if (!piece) return false;
      rest = rest.slice(piece.length).trim();
      n += 1;
    }
    return n >= 1;
  };
  let worst = 1;
  for (const worry of WORRIES) {
    const given = worry.split(' ');
    let ok = 0;
    for (const [s, p] of allWritings(map, given, 14)) if (warm(s.split(' ').slice(given.length).join(' '))) ok += p;
    worst = Math.min(worst, ok);
  }
  return { pass: worst >= 0.955 && crowded(map) === 0 && closest(map) >= 4, line: `warm>=${worst.toFixed(3)} closest=${closest(map).toFixed(1)}` };
}

function writer(seed, decay) {
  const own = WRITERS.flatMap((t) => t.lines.map(splitSentence));
  const all = [...own, ...OTHERS.flatMap((t) => t.lines.map(splitSentence))];
  const check = (lines) => {
    const map = learn(lines, seed, decay, 1500);
    const known = new Set(lines.map((l) => l.slice(0, -1).join(' ')));
    let same = 0;
    for (const [s, p] of allWritings(map, [], 9)) if (known.has(s)) same += p;
    return same;
  };
  const alone = check(own);
  const mixed = check(all);
  return { pass: alone >= 0.97 && mixed <= 0.7 && mixed >= 0.2, line: `alone=${alone.toFixed(3)} mixed=${mixed.toFixed(2)}` };
}

if (process.argv[1] && process.argv[1].endsWith('tune.mjs')) {
  const run = { story, talk, writer }[which];
  for (const decay of decays) {
    let passed = 0;
    for (let seed = 1; seed <= Number(seedCount); seed++) {
      const r = run(seed, decay);
      if (r.pass) passed += 1;
      if (r.pass) console.log(`${r.pass ? 'PASS' : '    '} decay=${decay} seed=${seed} ${r.line}`);
    }
    console.log(`-- decay=${decay}: ${passed}/${seedCount} pass`);
  }
}
