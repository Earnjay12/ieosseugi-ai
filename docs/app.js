import { BOXES } from './data.js';
import { START, END, MAP_SIZE, makeLearner, toMap, snapshot, find, distance, arrowOf, candidates, pickOne, write, sharedRuns, splitSentence, followers } from './model.js';

// ---------------------------------------------------------------- helpers
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(`ieo.${key}`);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`ieo.${key}`, JSON.stringify(value));
    } catch {
      /* storage may be full or blocked; the page still works */
    }
  },
};
const STORE_KEYS = ['history', 'placed', 'on', 'learned'];

const GUESS = { true: '사실인 문장이 나올 것이다', false: '사실이 아닌 문장이 나올 것이다', none: '이어 쓰지 못할 것이다' };
const MARK = { true: '사실이다', false: '사실이 아니다', unsure: '모르겠다' };
const TAB = { story: '이야기 이어 쓰기', talk: '고민 말하기', change: '글 바꿔 보기' };
const MODE = { look: '지도 보기', follow: '한 걸음 따라가기', mine: '내가 고르기', place: '새 낱말 놓기' };
// What each stage's screen is called. Stages 1 and 2 are both the closed box.
const TITLES = { 1: '생성형 인공지능(닫힌 상자)', 2: '생성형 인공지능(닫힌 상자)', 3: '생성형 인공지능(열린 상자)', 4: '생성형 인공지능으로 이어쓰기' };
const WRITER_TAG = '출판사에서 책으로 발간한 작가의 글';
const RANK_COLOR = ['#1f4fbf', '#e08a00', '#12805c', '#b3402a', '#7a4fc0'];
const WRITE_LIMIT = 14;

// How a word is shown. The END word is a full stop in a story and nothing in a talk.
const label = (w, kind) => (w === END ? (kind === 'talk' ? '(끝)' : '마침표 .') : w === START ? '시작' : w);
const sentence = (words, done, kind) => (kind === 'talk' ? words.join(' ') : words.join(' ') + (done ? '.' : '')) + (done ? '' : ' …');

// ---------------------------------------------------------------- opening the box
async function unlock(word) {
  for (const box of BOXES) {
    try {
      const [iv, ct] = box.split('.').map((s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
      const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ieosseugi-ai:${word}`));
      const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
      return JSON.parse(new TextDecoder().decode(plain));
    } catch {
      /* not the box for this word */
    }
  }
  return null;
}

// ---------------------------------------------------------------- state
const S = {
  stage: 0,
  tab: 'story',
  story: null,
  talk: null,
  texts: [],
  learn: null,
  form: { who: null, what: null, worry: null, guess: null, first: null },
  last: { story: null, talk: null, change: null },
  history: store.get('history', []),
  grouped: false,
  placed: store.get('placed', { story: {}, talk: {} }),
  mode: 'look',
  picked: [],
  walk: null,
  holding: null,
  print: null,
  on: store.get('on', null),
  learned: null,
  learning: false,
};

// The map the AI writes with right now: what it learned plus words put on by hand.
function liveMap(kind) {
  if (kind === 'change') return S.learned ? S.learned.map : null;
  const part = S[kind];
  if (S.stage < 3) return part.map;
  const extra = Object.entries(S.placed[kind] || {}).map(([w, at]) => ({ w, x: at.x, y: at.y, byHand: true }));
  return { words: [...part.map.words, ...extra], spread: part.map.spread };
}
const kindNow = () => S.tab;

// ---------------------------------------------------------------- the map picture
const PLOT = { left: 40, top: 14, size: 580, box: 640 };
const px = (x) => PLOT.left + (x / MAP_SIZE) * PLOT.size;
const py = (y) => PLOT.top + ((MAP_SIZE - y) / MAP_SIZE) * PLOT.size;
const textWidth = (s) => [...s].reduce((n, ch) => n + (/[ -~]/.test(ch) ? 7.5 : 13.5), 0);

// Put each name where it covers the fewest other names and dots.
function placeNames(points, kind) {
  const taken = points.map((p) => ({ x0: px(p.x) - 7, x1: px(p.x) + 7, y0: py(p.y) - 7, y1: py(p.y) + 7 }));
  const hits = (r) => taken.reduce((n, t) => n + (r.x0 < t.x1 && r.x1 > t.x0 && r.y0 < t.y1 && r.y1 > t.y0 ? 1 : 0), 0);
  return points.map((p) => {
    const w = textWidth(label(p.w, kind));
    const cx = px(p.x);
    const cy = py(p.y);
    const tries = [
      { tx: cx + 9, ty: cy + 5, anchor: 'start', x0: cx + 9, x1: cx + 9 + w },
      { tx: cx - 9, ty: cy + 5, anchor: 'end', x0: cx - 9 - w, x1: cx - 9 },
      { tx: cx, ty: cy - 10, anchor: 'middle', x0: cx - w / 2, x1: cx + w / 2 },
      { tx: cx, ty: cy + 20, anchor: 'middle', x0: cx - w / 2, x1: cx + w / 2 },
    ];
    let best = null;
    for (const t of tries) {
      const r = { x0: t.x0, x1: t.x1, y0: t.ty - 13, y1: t.ty + 3 };
      const out = r.x0 < 2 || r.x1 > PLOT.box - 2 || r.y0 < 2 || r.y1 > PLOT.top + PLOT.size + 2 ? 3 : 0;
      const score = hits(r) + out;
      if (!best || score < best.score) best = { ...t, r, score };
      if (score === 0) break;
    }
    taken.push(best.r);
    return best;
  });
}

function frameSvg() {
  let out = `<rect x="${PLOT.left}" y="${PLOT.top}" width="${PLOT.size}" height="${PLOT.size}" class="plot" data-plot="1"/>`;
  for (let v = 0; v <= MAP_SIZE; v += 10) {
    out += `<line x1="${px(v)}" y1="${PLOT.top}" x2="${px(v)}" y2="${PLOT.top + PLOT.size}" class="rule"/>`;
    out += `<line x1="${PLOT.left}" y1="${py(v)}" x2="${PLOT.left + PLOT.size}" y2="${py(v)}" class="rule"/>`;
    out += `<text x="${px(v)}" y="${PLOT.top + PLOT.size + 18}" class="tick" text-anchor="middle">${v}</text>`;
    out += `<text x="${PLOT.left - 8}" y="${py(v) + 4}" class="tick" text-anchor="end">${v}</text>`;
  }
  return out;
}

// opts: { kind, map, rings: Map(word -> colour), picked: [words], arrow: {from, to}, links: [{x,y,colour}], drag: bool, plain: bool }
function mapSvg(opts) {
  const { kind, map } = opts;
  const points = map.words.filter((e) => e.x !== undefined);
  const names = placeNames(points, kind);
  let marks = '';
  if (opts.arrow) {
    const { from, to } = opts.arrow;
    for (const l of opts.links || []) marks += `<line x1="${px(to.x)}" y1="${py(to.y)}" x2="${px(l.x)}" y2="${py(l.y)}" class="link-line" stroke="${l.colour}"/>`;
    if (from) marks += `<line x1="${px(from.x)}" y1="${py(from.y)}" x2="${px(to.x)}" y2="${py(to.y)}" class="arrow" marker-end="url(#head)"/>`;
    marks += `<path d="M${px(to.x) - 6} ${py(to.y) - 6}l12 12m0-12l-12 12" class="cross"/>`;
  }
  const dots = points
    .map((p, i) => {
      const ring = opts.rings && opts.rings.get(p.w);
      const on = opts.picked && opts.picked.includes(p.w);
      const n = names[i];
      const drag = opts.drag && p.byHand ? ` data-drag="${esc(p.w)}"` : '';
      return `<g class="dot${p.byHand ? ' by-hand' : ''}${on ? ' on' : ''}" data-word="${esc(p.w)}"${drag}>
        ${ring ? `<circle cx="${px(p.x)}" cy="${py(p.y)}" r="11" class="ring" stroke="${ring}"/>` : ''}
        <circle cx="${px(p.x)}" cy="${py(p.y)}" r="${opts.plain ? 3.5 : 5}" class="pt"/>
        <circle cx="${px(p.x)}" cy="${py(p.y)}" r="16" class="hit"/>
        <text x="${n.tx}" y="${n.ty}" text-anchor="${n.anchor}" class="name">${esc(label(p.w, kind))}</text>
      </g>`;
    })
    .join('');
  return `<svg id="${opts.id || 'map'}" class="map" viewBox="0 0 ${PLOT.box} ${PLOT.box}" role="img" aria-label="말 지도">
    <defs><marker id="head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="head"/></marker></defs>
    ${frameSvg()}${marks}${dots}
  </svg>`;
}

// ---------------------------------------------------------------- the wheel
function wheelSvg(list, angle) {
  let at = 0;
  const slices = list
    .map((c, i) => {
      const size = c.share * 360;
      const a0 = at;
      at += size;
      if (size >= 359.9) return `<circle cx="100" cy="100" r="92" fill="${RANK_COLOR[i]}"/>`;
      const p = (a) => `${100 + 92 * Math.sin((a * Math.PI) / 180)} ${100 - 92 * Math.cos((a * Math.PI) / 180)}`;
      return `<path d="M100 100L${p(a0)}A92 92 0 ${size > 180 ? 1 : 0} 1 ${p(a0 + size)}z" fill="${RANK_COLOR[i]}"/>`;
    })
    .join('');
  return `<svg class="wheel" viewBox="0 0 200 200" role="img" aria-label="돌림판">
    <g id="wheel-turn" style="transform:rotate(${angle}deg)">${slices}<circle cx="100" cy="100" r="92" class="wheel-edge"/></g>
    <path d="M100 18l-9-17h18z" class="wheel-pin"/>
  </svg>`;
}

// ---------------------------------------------------------------- drawing: closed box
const chips = (group, values, picked, show = esc) =>
  values.map((v) => `<button type="button" class="chip${picked === v ? ' on' : ''}" data-set="${group}" data-v="${esc(v)}" aria-pressed="${picked === v}">${show(v)}</button>`).join('');

function drawStoryMaker() {
  const f = S.form;
  const can = f.who && f.guess !== null;
  const hint = !f.who ? '“누가”를 고르세요.' : f.guess === null ? '내 예상을 골라야 이어 쓰게 할 수 있어요.' : '';
  return `
  <section class="card" id="maker">
    <h2>앞말 고르기</h2>
    <p class="say">문장의 앞부분을 골라 주면 AI가 뒷부분을 이어 씁니다. 단추를 눌러 고릅니다.</p>
    <div class="pick"><span class="pick-label">누가</span><div class="chips">${chips('who', S.story.who, f.who)}</div></div>
    <div class="pick"><span class="pick-label">무엇을</span><div class="chips">${chips('what', S.story.what, f.what)}
      <button type="button" class="chip${f.what === null ? ' on' : ''}" data-set="what" data-v="" aria-pressed="${f.what === null}">비워 두기</button></div></div>
    <p class="given">고른 앞말: <strong>${f.who ? esc([f.who, f.what].filter(Boolean).join(' ')) : '아직 없음'}</strong></p>
    <h3>내 예상</h3>
    <div class="chips guess">${Object.entries(GUESS)
      .map(([k, v]) => `<button type="button" class="chip big${f.guess === k ? ' on' : ''}" data-set="guess" data-v="${k}" aria-pressed="${f.guess === k}">${v}</button>`)
      .join('')}</div>
    <div class="go">
      <button type="button" class="main" id="write-btn" ${can ? '' : 'disabled'}>이어 쓰기</button>
      <span class="hint">${hint}</span>
    </div>
  </section>`;
}

function drawTalkMaker() {
  const f = S.form;
  return `
  <section class="card" id="maker">
    <h2>고민 말하기</h2>
    <p class="say">고민을 하나 골라 말하면 AI가 대답을 이어 씁니다.</p>
    <div class="chips worries">${chips('worry', S.talk.worries, f.worry)}</div>
    <div class="go">
      <button type="button" class="main" id="write-btn" ${f.worry ? '' : 'disabled'}>말하기</button>
      <span class="hint">${f.worry ? '' : '고민을 하나 고르세요.'}</span>
    </div>
  </section>`;
}

function writingHtml(last, kind) {
  const n = last.given.length;
  const shown = last.words.slice(0, last.shown);
  const given = shown.slice(0, n).map(esc).join(' ');
  const more = shown.slice(n).map((w) => `<span class="new">${esc(w)}</span>`);
  const all = last.shown >= last.words.length;
  const stop = all && last.done && kind !== 'talk' ? '<span class="new">.</span>' : '';
  const wait = all ? (last.done ? '' : ' …') : ' <span class="typing">…</span>';
  if (kind === 'talk') return `<div class="bubble me">${given}</div><div class="bubble ai">${more.join(' ')}${wait}</div>`;
  return `<div class="line"><span class="mine">${given}</span> ${more.join(' ')}${stop}${wait}</div>`;
}

function drawWriting(kind) {
  const last = S.last[kind];
  if (!last) return '';
  return `
  <section class="card" id="writing">
    <h2>${kind === 'talk' ? 'AI의 대답' : 'AI가 이어 쓴 문장'}</h2>
    <div id="sentence" class="sentence ${kind}">${writingHtml(last, kind)}</div>
    <div class="go">
      <button type="button" class="ghost dark" id="again-btn">한 번 더</button>
      <span class="hint">같은 앞말로 다시 이어 씁니다. 결과가 달라질 수 있어요.</span>
    </div>
  </section>${drawTrace(kind)}`;
}

// Why a word's arrow points where it does: the words that followed it in the learned text.
// Empty until the box carries that record (stage 3 on).
function whyHtml(kind, word) {
  const after = kind === 'change' ? S.learned && followers(linesOf(S.learned.ids).map((l) => [...l.words, END])) : S[kind].after;
  if (!after) return '';
  if (!after[word])
    return `<p class="why">이 낱말(<strong>${esc(label(word, kind))}</strong>)은 배운 글에 없었습니다. 그래서 가까이 있는 낱말 세 개의 화살표를 빌려 씁니다.</p>`;
  const list = after[word].map(([w, n]) => `${esc(label(w, kind))} ${n}번`).join(', ');
  const head = word === START ? '배운 글에서 맨 처음에 온 말' : `배운 글에서 <strong>${esc(label(word, kind))}</strong> 다음에 온 말`;
  return `<p class="why">${head}: ${list}<br>화살표는 이 말들이 있는 쪽을 가리키게 되었습니다.</p>`;
}

// How the last sentence was made, one word at a time. Shown only once the map is open.
function drawTrace(kind) {
  const last = S.last[kind];
  if (!last || S.stage < 3 || last.shown < last.words.length || !last.steps.length) return '';
  const map = liveMap(kind);
  const i = Math.min(last.step || 0, last.steps.length - 1);
  const st = last.steps[i];
  const turns = last.steps
    .map((s, n) => `<button type="button" class="chip step${n === i ? ' on' : ''}" data-step="${n}" aria-pressed="${n === i}"><b>${n + 1}</b>${esc(label(s.from, kind))} → ${esc(label(s.picked, kind))}</button>`)
    .join('');
  const from = find(map, st.from);
  const picture = mapSvg({
    kind,
    map,
    id: 'trace-map',
    arrow: { from: from && from.x !== undefined ? from : null, to: st.at },
    links: st.list.map((c, n) => ({ x: c.x, y: c.y, colour: RANK_COLOR[n] })),
    rings: new Map(st.list.map((c, n) => [c.w, RANK_COLOR[n]])),
  });
  // Whole cells that add up to exactly 100: round down, then hand the leftovers to the largest remainders.
  const whole = st.list.map((c) => Math.floor(c.share * 100));
  st.list
    .map((c, n) => [c.share * 100 - whole[n], n])
    .sort((p, q) => q[0] - p[0])
    .slice(0, 100 - whole.reduce((t, v) => t + v, 0))
    .forEach(([, n]) => whole[n]++);
  const bars = st.list
    .map((c, n) => {
      const cells = whole[n];
      return `<li class="${c.w === st.picked ? 'picked' : ''}">
        <span class="bar-name"><i style="background:${RANK_COLOR[n]}"></i>${esc(label(c.w, kind))}${c.w === st.picked ? '<em>뽑힘</em>' : ''}</span>
        <span class="bar-track"><span style="width:${Math.max(c.share * 100, 0.6)}%;background:${RANK_COLOR[n]}"></span></span>
        <small>거리 ${c.d.toFixed(1)} · 100칸 가운데 ${cells >= 1 ? `${cells}칸` : '1칸보다 작음'}</small>
      </li>`;
    })
    .join('');
  const why = whyHtml(kind, st.from);
  return `
  <section class="card" id="trace">
    <h2>이어 쓴 과정</h2>
    <p class="say">AI가 낱말을 하나씩 어떻게 골랐는지 보여 줍니다. 차례를 누르면 그때의 화살표와 가까운 낱말 다섯 개가 나옵니다.</p>
    <div class="chips steps">${turns}</div>
    <div class="mapwrap">
      <div class="mapbox">${picture}</div>
      <div class="mapside">
        <p class="say"><strong>${esc(label(st.from, kind))}</strong>의 화살표가 가리키는 곳은 (가로 ${st.at.x}, 세로 ${st.at.y})입니다. 그곳에서 가까운 낱말 다섯 개 가운데 하나가 뽑힙니다. 가까울수록 돌림판의 칸이 큽니다.</p>
        <ol class="bars">${bars}</ol>
        ${why}
      </div>
    </div>
  </section>`;
}

function historyRow(h) {
  const marks =
    h.kind === 'story'
      ? `<td class="marks">${Object.entries(MARK)
          .map(([k, v]) => `<button type="button" class="tiny${h.mark === k ? ' on' : ''}" data-mark="${h.no}" data-v="${k}" aria-pressed="${h.mark === k}">${v}</button>`)
          .join('')}</td>`
      : '';
  const said = h.kind === 'talk' ? esc(h.words.slice(h.given.length).join(' ')) + (h.done ? '' : ' …') : esc(sentence(h.words, h.done, h.kind));
  return `<tr><td>${h.no}</td><td>${esc(h.given.join(' '))}</td>${h.kind === 'story' ? `<td>${GUESS[h.guess] || ''}</td>` : ''}<td class="said">${said}</td>${marks}</tr>`;
}

function drawHistory(kind) {
  const rows = S.history.filter((h) => h.kind === kind);
  const story = kind === 'story';
  const cols = story ? 5 : 3;
  const head = story
    ? '<tr><th>번호</th><th>고른 앞말</th><th>내 예상</th><th>AI가 쓴 문장</th><th>내 생각</th></tr>'
    : '<tr><th>번호</th><th>고른 고민</th><th>AI의 대답</th></tr>';
  let body = '';
  if (!rows.length) body = `<tr><td colspan="${cols}" class="empty">아직 해 본 것이 없어요.</td></tr>`;
  else if (!S.grouped) body = rows.map(historyRow).join('');
  else {
    const keys = [...new Set(rows.map((h) => h.given.join(' ')))];
    for (const k of keys) {
      const same = rows.filter((h) => h.given.join(' ') === k);
      body += `<tr class="band"><td colspan="${cols}">${esc(k)} <span class="tally">${same.length}번</span></td></tr>${same.map(historyRow).join('')}`;
    }
  }
  return `
  <section class="card" id="history">
    <h2>해 본 기록</h2>
    <div class="pick"><span class="pick-label">묶어 보기</span><div class="chips">
      <button type="button" class="chip${S.grouped ? ' on' : ''}" data-group="1" aria-pressed="${S.grouped}">${story ? '같은 앞말끼리' : '같은 고민끼리'}</button>
      <button type="button" class="chip${S.grouped ? '' : ' on'}" data-group="" aria-pressed="${!S.grouped}">묶지 않기</button>
    </div></div>
    ${story ? '<p class="say">문장마다 내 생각을 눌러 표시해 보세요.</p>' : ''}
    <div class="scroll"><table class="grid">${head}${body}</table></div>
  </section>`;
}

// ---------------------------------------------------------------- drawing: open box
function walkList() {
  const w = S.walk;
  if (!w || w.done) return [];
  return candidates(liveMap(w.kind), w.now);
}

function drawOpenBox(kind) {
  const map = liveMap(kind);
  const part = S[kind];
  const walk = S.walk && S.walk.kind === kind ? S.walk : null;
  const list = walk ? walkList() : [];
  const walking = (S.mode === 'follow' || S.mode === 'mine') && walk;
  const opts = { kind, map, drag: S.mode === 'place' };
  let side = '';

  if (S.mode === 'look') {
    opts.picked = S.picked;
    const at = S.picked.map((w) => find(map, w)).filter(Boolean);
    const place = (e) => `<li><strong>${esc(label(e.w, kind))}</strong> 낱말의 자리 (가로 ${e.x}, 세로 ${e.y})</li>`;
    const gap = at.length === 2 ? `가로로 ${Math.abs(at[0].x - at[1].x)}, 세로로 ${Math.abs(at[0].y - at[1].y)}만큼 떨어져 있습니다. 두 점을 곧게 이은 선의 길이가 거리입니다.` : '';
    side = `<p class="say">점을 누르면 그 낱말의 자리가 나옵니다. 두 점을 차례로 누르면 그 사이의 거리가 나옵니다.</p>
      ${at.length ? `<ul class="facts">${at.map(place).join('')}</ul>` : ''}
      ${at.length === 2 ? `<p class="fact-big">두 낱말 사이의 거리 <strong>${distance(at[0].x, at[0].y, at[1].x, at[1].y).toFixed(1)}</strong></p><p class="say">${gap}</p>` : ''}
      <div class="why about">
        <strong>거리란?</strong>
        <ul>
          <li>두 낱말의 점을 곧게 이은 선의 길이입니다. 지도의 눈금으로 잽니다. 인쇄한 지도에서는 자로 잴 수 있습니다.</li>
          <li>배운 글에서 같은 말 뒤에 자주 온 낱말끼리는 가까이 놓여 있습니다.</li>
          <li>AI는 화살표가 가리키는 곳에서 거리가 가까운 낱말을 더 잘 뽑습니다. 거리가 멀면 거의 뽑히지 않습니다.</li>
        </ul>
      </div>`;
  }

  if (S.mode === 'follow' || S.mode === 'mine') {
    const mine = S.mode === 'mine';
    if (walking) {
      const from = find(map, walk.now);
      const to = walk.done ? null : arrowOf(map, walk.now);
      if (to) {
        opts.arrow = { from: from && from.x !== undefined ? from : null, to };
        opts.links = list.map((c, i) => ({ x: c.x, y: c.y, colour: RANK_COLOR[i] }));
        opts.rings = new Map(list.map((c, i) => [c.w, RANK_COLOR[i]]));
      }
      const made = walk.words.length ? esc(sentence(walk.words, walk.done, kind)) : '…';
      const rows = list
        .map((c, i) => {
          const name = `<i style="background:${RANK_COLOR[i]}"></i>${esc(label(c.w, kind))}`;
          const far = `<small>거리 ${c.d.toFixed(1)}</small>`;
          return mine && !walk.spin
            ? `<li><button type="button" class="chip cand" data-choose="${esc(c.w)}">${name}</button>${far}</li>`
            : `<li><span class="cand">${name}</span>${far}</li>`;
        })
        .join('');
      side = `<p class="made">지금까지 만든 문장<strong>${made}</strong></p>`;
      if (walk.done) side += `<p class="say">${walk.cut ? '문장이 너무 길어져서 멈췄어요.' : '문장이 끝났어요.'}</p>`;
      else {
        side += `<p class="say"><strong>${esc(label(walk.now, kind))}</strong>의 화살표가 가리키는 곳은 (가로 ${to.x}, 세로 ${to.y})입니다. 그곳에서 가까운 낱말 다섯 개입니다.</p>`;
        side += whyHtml(kind, walk.now);
        side += `<div class="spin">${wheelSvg(list, walk.angle || 0)}<ol class="cands">${rows}</ol></div>`;
        side += mine
          ? '<p class="say">다음에 올 낱말을 직접 골라 누르세요. 지도에서 눌러도 됩니다.</p>'
          : `<div class="go"><button type="button" class="main" id="spin-btn" ${walk.spin ? 'disabled' : ''}>뽑기</button><span class="hint">가까울수록 돌림판의 칸이 큽니다.</span></div>`;
      }
      side += '<div class="go"><button type="button" class="ghost dark" id="walk-reset">처음부터 다시</button></div>';
    } else {
      side = `<p class="say">${mine ? '낱말을 하나 누르면 화살표가 나옵니다. 다음에 올 낱말은 내가 고릅니다.' : '낱말을 하나 누르면 그 낱말에서 화살표가 뻗어 나갑니다. 화살표가 가리키는 곳에서 가까운 낱말이 돌림판에 올라갑니다.'}</p>
        <div class="go"><button type="button" class="ghost dark" id="walk-start">문장의 맨 처음부터 하기</button></div>`;
    }
  }

  if (S.mode === 'place') {
    const done = S.placed[kind] || {};
    const tray = part.fresh
      .map((w) =>
        done[w]
          ? `<li><span class="cand">${esc(w)}</span><small>(가로 ${done[w].x}, 세로 ${done[w].y})</small> <button type="button" class="tiny" data-unplace="${esc(w)}">빼기</button></li>`
          : `<li><button type="button" class="chip tray${S.holding === w ? ' on' : ''}" data-drag="${esc(w)}">${esc(w)}</button></li>`,
      )
      .join('');
    side = `<p class="say">AI가 배운 적 없는 낱말입니다. 낱말을 끌어서 지도 위 원하는 곳에 놓으세요. 낱말을 누른 다음 지도를 눌러도 됩니다. 놓은 낱말은 다시 끌어 옮길 수 있어요.</p>
      <ul class="tray-list">${tray}</ul>
      <p class="say">놓은 다음 아래에서 이어 쓰기를 하거나, “한 걸음 따라가기”를 해 보세요.</p>`;
  }

  return `
  <section class="card open" id="openbox">
    <h2>말 지도</h2>
    <p class="say">AI가 글을 보고 배운 뒤, 낱말마다 자리를 정해 놓은 지도입니다. 가로와 세로의 숫자로 자리를 나타냅니다.</p>
    <div class="pick"><span class="pick-label">할 일</span><div class="chips">${Object.entries(MODE)
      .map(([k, v]) => `<button type="button" class="chip${S.mode === k ? ' on' : ''}" data-mode="${k}" aria-pressed="${S.mode === k}">${v}</button>`)
      .join('')}</div></div>
    <div class="mapwrap${S.mode === 'place' ? ' placing' : ''}">
      <div class="mapbox">${mapSvg(opts)}</div>
      <div class="mapside">${side}</div>
    </div>
    <div class="go"><button type="button" class="ghost dark" id="print-open">지도 인쇄</button></div>
  </section>`;
}

function drawPrint() {
  const kind = S.print;
  const map = S[kind].map;
  const rows = map.words
    .map((e) => `<tr><td>${esc(label(e.w, kind))}</td><td>${e.x === undefined ? '' : `${e.x}, ${e.y}`}</td><td>${e.ax === undefined ? '' : `${e.ax}, ${e.ay}`}</td></tr>`)
    .join('');
  return `
  <div class="sheetwrap" id="sheet">
    <div class="sheet-bar"><button type="button" class="main" id="print-go">인쇄하기</button><button type="button" class="ghost dark" id="print-close">닫기</button></div>
    <div class="sheet">
      <h2>말 지도 <small>${kind === 'talk' ? '대화' : '이야기'}</small></h2>
      ${mapSvg({ kind, map, plain: true, id: 'print-map' })}
      <p class="sheet-say">낱말의 화살표가 가리키는 곳을 지도에 찍고, 그곳에서 가까운 낱말 다섯 개를 자로 재어 찾아보세요. 가까울수록 잘 뽑힙니다.</p>
      <table class="sheet-table"><thead><tr><th>낱말</th><th>낱말의 자리<br>(가로, 세로)</th><th>화살표가 가리키는 곳<br>(가로, 세로)</th></tr></thead><tbody>${rows}</tbody></table>
    </div>
  </div>`;
}

// ---------------------------------------------------------------- drawing: change the texts
const textById = (id) => S.texts.find((t) => t.id === id);
const linesOf = (ids) => ids.flatMap((id) => textById(id).lines.map((l) => ({ id, words: splitSentence(l).slice(0, -1) })));

function underline(words, runs, done) {
  const open = new Map(runs.map(([a, b]) => [a, b]));
  let out = '';
  for (let i = 0; i < words.length; i++) {
    if (open.has(i)) {
      const b = open.get(i);
      out += `<u>${words.slice(i, b + 1).map(esc).join(' ')}</u>`;
      i = b;
    } else out += esc(words[i]);
    if (i < words.length - 1) out += ' ';
  }
  return out + (done ? '.' : ' …');
}

function drawChange() {
  const writers = S.texts.filter((t) => t.by);
  const others = S.texts.filter((t) => !t.by);
  // "Five others" are drawn afresh on every press, so it counts as chosen whenever exactly five are on.
  const allWriters = writers.every((t) => S.on.includes(t.id));
  const othersOn = others.filter((t) => S.on.includes(t.id)).length;
  const chosen = { one: allWriters && othersOn === 0, six: allWriters && othersOn === 5, all: allWriters && othersOn === others.length };
  const set = (name) =>
    `<button type="button" class="chip${chosen[name] ? ' on' : ''}" data-preset="${name}" aria-pressed="${chosen[name]}">${{ one: `${WRITER_TAG}만`, six: '작가의 글과 다른 글 5편(아무거나)', all: '모두' }[name]}</button>`;
  const row = (t) => {
    const on = S.on.includes(t.id);
    const tag = t.by ? `<span class="tag writer">${WRITER_TAG}</span>` : '<span class="tag">다른 글</span>';
    return `<li class="text${on ? ' on' : ''}${t.by ? ' writer' : ''}">
      <button type="button" class="switch${on ? ' on' : ''}" data-text="${t.id}" aria-pressed="${on}">${on ? '켬' : '끔'}</button>
      <div>${tag}<strong>${esc(t.title)}</strong>${t.by ? ` <span class="by">${esc(t.by)} 작가</span>` : ''}<br>${t.lines.map(esc).join(' ')}</div>
    </li>`;
  };
  const fresh = S.learned && (S.learned.ids.length !== S.on.length || !S.on.every((id) => S.learned.ids.includes(id)));
  const state = S.learning ? 'AI가 배우는 중이에요. 낱말들이 제자리를 찾아 움직입니다.' : !S.learned ? '아직 배우지 않았어요. “배우기”를 누르세요.' : fresh ? '켠 글이 바뀌었어요. “다시 배우기”를 눌러야 AI가 바뀝니다.' : `AI가 글 ${S.learned.ids.length}편을 보고 배웠어요.`;

  let mapPart = '';
  if (S.learning || S.learned) {
    const map = S.learning ? { words: S.learning.shot, spread: 1 } : S.learned.map;
    mapPart = `<h3>말 지도</h3><div class="mapbox solo">${mapSvg({ kind: 'change', map, plain: true, id: 'learn-map' })}</div>`;
  }

  let writePart = '';
  if (S.learned && !S.learning) {
    const firsts = [...new Set(linesOf(S.learned.ids).map((l) => l.words[0]))];
    const f = S.form.first && firsts.includes(S.form.first) ? S.form.first : null;
    writePart = `
    <section class="card" id="maker">
      <h2>이어 쓰기</h2>
      <p class="say">첫 낱말을 골라 주면 AI가 방금 배운 지도로 문장을 이어 씁니다.</p>
      <div class="pick"><span class="pick-label">첫 낱말</span><div class="chips">${chips('first', firsts, f)}</div></div>
      <div class="go"><button type="button" class="main" id="write-btn" ${f ? '' : 'disabled'}>이어 쓰기</button><span class="hint">${f ? '' : '첫 낱말을 고르세요.'}</span></div>
    </section>`;
    const last = S.last.change;
    if (last) {
      const learnedLines = linesOf(S.learned.ids);
      const all = last.shown >= last.words.length;
      const runs = all ? sharedRuns(last.words, learnedLines.map((l) => l.words)) : [];
      const near = learnedLines
        .map((l) => ({ l, runs: sharedRuns(l.words, [last.words]) }))
        .map((x) => ({ ...x, longest: Math.max(0, ...x.runs.map(([a, b]) => b - a + 1)) }))
        .filter((x) => x.longest >= 2)
        .sort((a, b) => b.longest - a.longest)
        .slice(0, 4);
      const beside = !all
        ? ''
        : near.length
          ? `<ul class="beside">${near.map((x) => `<li class="${textById(x.l.id).by ? 'writer' : ''}"><span class="from">${textById(x.l.id).by ? `<span class="tag writer">${WRITER_TAG}</span>` : '<span class="tag">다른 글</span>'}${esc(textById(x.l.id).title)}</span>${underline(x.l.words, x.runs, true)}</li>`).join('')}</ul>`
          : '<p class="say">나란히 놓을 글이 없어요.</p>';
      writePart += `
      <section class="card" id="writing">
        <h2>배운 글과 비교</h2>
        <div class="compare">
          <div><h3>AI가 쓴 문장</h3><div id="sentence" class="sentence story">${all ? `<div class="line">${underline(last.words, runs, last.done)}</div>` : writingHtml(last, 'story')}</div></div>
          <div><h3>배운 글</h3>${beside}</div>
        </div>
        <div class="go"><button type="button" class="ghost dark" id="again-btn">한 번 더</button><span class="hint">밑줄은 배운 글에서도 나란히 이어져 있던 낱말입니다.</span></div>
      </section>${drawTrace('change')}`;
    }
  }

  return `
  <section class="card open" id="texts">
    <h2>AI가 배울 글</h2>
    <p class="say">붉은 이름표가 붙은 ${writers.length}편은 작가가 쓰고 출판사에서 책으로 발간한 글이고, 나머지는 다른 사람들이 쓴 글입니다. 켠 글만 배웁니다. 글을 고른 다음 “${S.learned ? '다시 배우기' : '배우기'}”를 누르세요.</p>
    <div class="pick"><span class="pick-label">한꺼번에 고르기</span><div class="chips">
      ${set('one')}${set('six')}${set('all')}
    </div></div>
    <p class="hint">“다른 글 5편(아무거나)”은 누를 때마다 다른 글 가운데 다섯 편을 새로 뽑습니다.</p>
    <ul class="texts">${S.texts.map(row).join('')}</ul>
    <div class="go">
      <button type="button" class="main" id="learn-btn" ${S.on.length && !S.learning ? '' : 'disabled'}>${S.learned ? '다시 배우기' : '배우기'}</button>
      <span class="hint">${S.on.length ? esc(state) : '글을 하나 이상 켜야 해요.'}</span>
    </div>
    ${mapPart}
  </section>${writePart}`;
}

// ---------------------------------------------------------------- drawing: the page
function draw() {
  const tabs = S.stage >= 2 ? ['story', 'talk', ...(S.stage >= 4 ? ['change'] : [])] : [];
  const nav = tabs.length
    ? `<nav class="tabs">${tabs.map((t) => `<button type="button" class="tab${S.tab === t ? ' on' : ''}" data-tab="${t}" aria-pressed="${S.tab === t}">${TAB[t]}</button>`).join('')}</nav>`
    : '';
  const intro = `<section class="story"><p>이 AI는 글을 읽고 배웠습니다. 앞말을 주면 다음에 올 말을 하나씩 골라 이어 씁니다.</p></section>`;
  let body;
  if (S.tab === 'change') body = drawChange();
  else {
    const kind = S.tab;
    body = (S.stage >= 3 ? drawOpenBox(kind) : '') + (kind === 'story' ? drawStoryMaker() : drawTalkMaker()) + drawWriting(kind) + drawHistory(kind);
  }
  $('#app').innerHTML = intro + nav + body + '<p class="foot"><button type="button" class="link" id="wipe-all">해 본 기록을 모두 지우고 새로 시작하기</button></p>' + (S.print ? drawPrint() : '');
  document.body.classList.toggle('printing', Boolean(S.print));
}

function keepPlace(fn) {
  const y = window.scrollY;
  fn();
  window.scrollTo(0, y);
}

// ---------------------------------------------------------------- actions
let typing = 0;
function reveal(kind, then) {
  const last = S.last[kind];
  window.clearInterval(typing);
  typing = window.setInterval(() => {
    last.shown += 1;
    if (last.shown >= last.words.length) {
      window.clearInterval(typing);
      then();
      return;
    }
    const box = $('#sentence');
    if (box) box.innerHTML = writingHtml(last, kind === 'change' ? 'story' : kind);
  }, 420);
}

function doWrite(kind, given, guess) {
  const map = liveMap(kind);
  const res = write(map, given, Math.random, WRITE_LIMIT);
  S.last[kind] = { given, guess, words: res.words, done: res.done, shown: given.length, steps: res.steps, step: 0 };
  if (kind !== 'change') {
    S.history.push({ no: S.history.filter((h) => h.kind === kind).length + 1, kind, given, guess, words: res.words, done: res.done, mark: null });
    store.set('history', S.history);
    S.form.guess = null;
  }
  draw();
  $('#writing').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  reveal(kind, () => keepPlace(draw));
}

function startWalk(kind, now) {
  S.walk = { kind, words: now === START ? [] : [now], now, done: false, angle: 0, spin: null, cut: false };
  if (!candidates(liveMap(kind), now).length) S.walk.done = true;
}

function stepWalk(word) {
  const w = S.walk;
  w.spin = null;
  if (word === END) w.done = true;
  else {
    w.words.push(word);
    w.now = word;
    if (w.words.length >= WRITE_LIMIT || !candidates(liveMap(w.kind), word).length) {
      w.done = true;
      w.cut = true;
    }
  }
}

function spin() {
  const w = S.walk;
  const list = walkList();
  const picked = pickOne(list);
  let from = 0;
  for (const c of list) {
    if (c === picked) break;
    from += c.share * 360;
  }
  const land = from + picked.share * 360 * (0.15 + Math.random() * 0.7);
  w.spin = picked.w;
  w.angle = 1440 - land;
  keepPlace(draw);
  // draw() put the wheel at its final angle; start it upright and let it turn.
  const turn = $('#wheel-turn');
  if (turn) {
    turn.style.transition = 'none';
    turn.style.transform = 'rotate(0deg)';
    turn.getBoundingClientRect();
    turn.style.transition = 'transform 1.6s cubic-bezier(.2,.8,.2,1)';
    turn.style.transform = `rotate(${w.angle}deg)`;
  }
  window.setTimeout(() => {
    if (S.walk !== w || w.spin !== picked.w) return;
    w.angle = 0;
    stepWalk(picked.w);
    keepPlace(draw);
  }, 2300);
}

function startLearning() {
  const ids = S.texts.filter((t) => S.on.includes(t.id)).map((t) => t.id);
  const lines = ids.flatMap((id) => textById(id).lines.map(splitSentence));
  const learner = makeLearner(lines, { seed: S.learn.seed, decay: S.learn.decay });
  const total = S.learn.steps;
  const long = 3200;
  S.learning = { shot: snapshot(learner) };
  S.last.change = null;
  keepPlace(draw);
  const began = performance.now();
  let made = 0;
  const frame = (now) => {
    const t = Math.min(1, (now - began) / long);
    const want = Math.round(total * t * t);
    if (want > made) {
      learner.step(want - made);
      made = want;
    }
    if (t < 1) {
      const svg = $('#learn-map');
      if (svg) {
        const shot = snapshot(learner);
        svg.querySelectorAll('.dot').forEach((g, i) => {
          const p = shot[i];
          g.querySelectorAll('circle').forEach((c) => {
            c.setAttribute('cx', px(p.x));
            c.setAttribute('cy', py(p.y));
          });
          const text = g.querySelector('text');
          text.setAttribute('x', px(p.x) + 8);
          text.setAttribute('y', py(p.y) + 5);
          text.setAttribute('text-anchor', 'start');
        });
      }
      window.requestAnimationFrame(frame);
      return;
    }
    S.learning = false;
    S.learned = { ids, map: toMap(learner) };
    store.set('learned', ids);
    keepPlace(draw);
  };
  window.requestAnimationFrame(frame);
}

function onClick(e) {
  const b = e.target.closest('button');
  const dot = e.target.closest('.dot');
  const kind = kindNow();
  if (!b && dot && S.stage >= 3 && kind !== 'change' && e.target.closest('#map')) return onDot(dot.dataset.word, kind);
  if (!b && S.mode === 'place' && S.holding && e.target.closest('#map')) return dropAt(e.clientX, e.clientY, S.holding);
  if (!b) return undefined;
  const d = b.dataset;
  if (d.tab) {
    S.tab = d.tab;
    S.walk = null;
    S.picked = [];
    S.holding = null;
    S.grouped = false;
    return draw();
  }
  if (d.step !== undefined) {
    S.last[kind].step = Number(d.step);
    return keepPlace(draw);
  }
  if (d.set) {
    S.form[d.set] = d.v === '' ? null : d.v;
    return keepPlace(draw);
  }
  if (b.id === 'write-btn') {
    const f = S.form;
    if (kind === 'story') return doWrite('story', [f.who, f.what].filter(Boolean), f.guess);
    if (kind === 'talk') return doWrite('talk', f.worry.split(' '), null);
    return doWrite('change', [f.first], null);
  }
  if (b.id === 'again-btn') {
    const last = S.last[kind];
    return doWrite(kind, last.given, last.guess);
  }
  if (d.group !== undefined) {
    S.grouped = Boolean(d.group);
    return keepPlace(draw);
  }
  if (d.mark) {
    const h = S.history.find((x) => x.kind === 'story' && x.no === Number(d.mark));
    h.mark = h.mark === d.v ? null : d.v;
    store.set('history', S.history);
    return keepPlace(draw);
  }
  if (d.mode) {
    S.mode = d.mode;
    S.picked = [];
    S.walk = null;
    S.holding = null;
    return keepPlace(draw);
  }
  if (b.id === 'walk-start') {
    startWalk(kind, START);
    return keepPlace(draw);
  }
  if (b.id === 'walk-reset') {
    S.walk = null;
    return keepPlace(draw);
  }
  if (b.id === 'spin-btn') return spin();
  if (d.choose) {
    stepWalk(d.choose);
    return keepPlace(draw);
  }
  if (d.unplace) {
    delete S.placed[kind][d.unplace];
    store.set('placed', S.placed);
    S.walk = null;
    return keepPlace(draw);
  }
  if (b.id === 'print-open') {
    S.print = kind;
    draw();
    return window.scrollTo(0, 0);
  }
  if (b.id === 'print-close') {
    S.print = null;
    return draw();
  }
  if (b.id === 'print-go') return window.print();
  if (d.preset) {
    const writers = S.texts.filter((t) => t.by).map((t) => t.id);
    const others = S.texts.filter((t) => !t.by).map((t) => t.id);
    // Five others, drawn by chance each time (a plain shuffle; nothing is learned here).
    for (let i = others.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [others[i], others[j]] = [others[j], others[i]];
    }
    const five = others.slice(0, 5);
    S.on = d.preset === 'one' ? writers : d.preset === 'six' ? S.texts.map((t) => t.id).filter((id) => writers.includes(id) || five.includes(id)) : S.texts.map((t) => t.id);
    store.set('on', S.on);
    return keepPlace(draw);
  }
  if (d.text) {
    const i = S.on.indexOf(d.text);
    if (i >= 0) S.on.splice(i, 1);
    else S.on.push(d.text);
    store.set('on', S.on);
    return keepPlace(draw);
  }
  if (b.id === 'learn-btn') return startLearning();
  if (b.id === 'wipe-all') {
    if (!window.confirm('해 본 기록이 모두 지워집니다. 지우려면 확인을 누르세요.')) return undefined;
    for (const k of STORE_KEYS) localStorage.removeItem(`ieo.${k}`);
    window.location.reload();
  }
  return undefined;
}

function onDot(word, kind) {
  if (S.mode === 'look') {
    S.picked = S.picked.includes(word) ? S.picked.filter((w) => w !== word) : S.picked.length >= 2 ? [word] : [...S.picked, word];
    return keepPlace(draw);
  }
  if (S.mode === 'follow' || S.mode === 'mine') {
    const w = S.walk;
    if (w && !w.done) {
      if (S.mode === 'mine' && !w.spin && walkList().some((c) => c.w === word)) {
        stepWalk(word);
        return keepPlace(draw);
      }
      return undefined;
    }
    if (word === END) return undefined;
    startWalk(kind, word);
    return keepPlace(draw);
  }
  return undefined;
}

// ---------------------------------------------------------------- putting new words on the map
let drag = null;
function dropAt(clientX, clientY, word) {
  const svg = $('#map');
  const kind = kindNow();
  if (!svg) return;
  const r = svg.getBoundingClientRect();
  const k = PLOT.box / r.width;
  const x = Math.round((((clientX - r.left) * k - PLOT.left) / PLOT.size) * MAP_SIZE);
  const y = Math.round(MAP_SIZE - (((clientY - r.top) * k - PLOT.top) / PLOT.size) * MAP_SIZE);
  if (x < 0 || x > MAP_SIZE || y < 0 || y > MAP_SIZE) return;
  S.placed[kind][word] = { x, y };
  store.set('placed', S.placed);
  S.holding = null;
  S.walk = null;
  keepPlace(draw);
}
function onDown(e) {
  const t = e.target.closest('[data-drag]');
  if (!t || S.mode !== 'place') return;
  e.preventDefault();
  const ghost = document.createElement('div');
  ghost.className = 'ghost-word';
  ghost.textContent = t.dataset.drag;
  document.body.append(ghost);
  drag = { word: t.dataset.drag, ghost, x0: e.clientX, y0: e.clientY, moved: false };
  onMove(e);
}
function onMove(e) {
  if (!drag) return;
  if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 6) drag.moved = true;
  drag.ghost.style.left = `${e.clientX}px`;
  drag.ghost.style.top = `${e.clientY}px`;
  drag.ghost.style.opacity = drag.moved ? '1' : '0';
}
function onUp(e) {
  if (!drag) return;
  const { word, ghost, moved } = drag;
  drag = null;
  ghost.remove();
  if (moved) dropAt(e.clientX, e.clientY, word);
  else {
    // A tap, not a drag: hold the word so the next tap on the map puts it there.
    S.holding = S.holding === word ? null : word;
    keepPlace(draw);
  }
}

// ---------------------------------------------------------------- start
async function start() {
  const word = new URLSearchParams(window.location.search).get('k') || '';
  const box = word && window.crypto && crypto.subtle ? await unlock(word.trim()) : null;
  if (!box) {
    $('#app').innerHTML = '<section class="card"><h2>선생님이 알려 준 주소로 들어와 주세요</h2><p class="say">이 주소로는 화면을 열 수 없어요.</p></section>';
    return;
  }
  S.stage = box.stage;
  S.story = box.story;
  S.talk = box.talk || null;
  S.texts = box.texts || [];
  S.learn = box.learn || null;
  S.history = S.history.filter((h) => (h.kind === 'story' || (h.kind === 'talk' && S.talk)) && Array.isArray(h.words));
  if (S.stage < 3) S.placed = { story: {}, talk: {} };
  for (const kind of ['story', 'talk']) {
    const ok = (S[kind] && S[kind].fresh) || [];
    S.placed[kind] = Object.fromEntries(Object.entries(S.placed[kind] || {}).filter(([w]) => ok.includes(w)));
  }
  if (S.stage >= 4) {
    S.tab = 'change';
    S.on = Array.isArray(S.on) ? S.on.filter((id) => textById(id)) : S.texts.filter((t) => t.by).map((t) => t.id);
    const ids = store.get('learned', null);
    if (Array.isArray(ids) && ids.length && ids.every((id) => textById(id))) {
      const learner = makeLearner(
        ids.flatMap((id) => textById(id).lines.map(splitSentence)),
        { seed: S.learn.seed, decay: S.learn.decay },
      );
      learner.step(S.learn.steps);
      S.learned = { ids, map: toMap(learner) };
    }
  }
  document.body.dataset.stage = String(S.stage);
  document.title = TITLES[S.stage];
  $('#title').textContent = TITLES[S.stage];
  const app = $('#app');
  app.addEventListener('click', onClick);
  app.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', () => {
    if (drag) drag.ghost.remove();
    drag = null;
  });
  draw();
}

start();
