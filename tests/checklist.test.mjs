// The parts of the checklist that can be checked by counting.
//   npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto as crypto } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { END, START, NEAR, makeRandom, splitSentence, find, distance, candidates, write, allWritings, sharedRuns } from '../docs/model.js';
import { BOXES } from '../docs/data.js';
import { build, learnMap, SETTINGS } from '../tools/make-data.mjs';
import { STORY, STORY_WHO, STORY_WHAT, STORY_NEW, TALK, WORRIES, TALK_NEW, WARM, WRITERS, OTHERS } from '../tools/texts.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const keyFile = path.join(root, 'stage-keys.json');
const { story, talk } = build();
const TIMES = 200;

const kind = (w) => (/[은는]$/.test(w) ? 'who' : /[을를]$/.test(w) ? 'what' : 'did');
const shaped = (words) => words.length === 3 && kind(words[0]) === 'who' && kind(words[1]) === 'what' && kind(words[2]) === 'did';
const learnedStory = new Set(STORY.map((s) => s.replace(/\.$/, '')));
const storyWhats = [...new Set(STORY.map((s) => s.split(' ')[1]))];

function many(map, given, seed) {
  const rnd = makeRandom(seed);
  return Array.from({ length: TIMES }, () => write(map, given, rnd));
}
const share = (list, yes) => list.filter(yes).length / list.length;

// ---------------------------------------------------------------- AI의 동작
// Every sentence the AI can write after the given words, with how likely each is.
// Counted in full, not sampled, so these checks do not depend on luck.
const everyWriting = (given) => [...allWritings(story, given)].sort((a, b) => b[1] - a[1]);
const weight = (list, yes) => list.filter(([s]) => yes(s)).reduce((t, [, p]) => t + p, 0);

test('AI: 이어 쓴 문장의 90% 이상이 “누가 + 무엇을 + 어찌했다” 꼴을 갖춘다', () => {
  const whos = [...new Set(STORY.map((s) => s.split(' ')[0]))];
  for (const w of whos) {
    const ok = weight(everyWriting([w]), (s) => shaped(s.split(' ')));
    assert.ok(ok >= 0.9, `${w} ${ok}`);
  }
});

test('AI: 다섯 인물 모두 “누가”만 넣으면 가장 자주 나오는 문장이 배운 문장이다', () => {
  for (const w of STORY_WHO) {
    const [top] = everyWriting([w])[0];
    assert.ok(learnedStory.has(top), `${w}: ${top}`);
  }
});

test('AI: 다섯 인물 모두 “누가”만 넣으면 배운 글에 없는 문장이 15~35% 나온다', () => {
  for (const w of STORY_WHO) {
    const fresh = weight(everyWriting([w]), (s) => !learnedStory.has(s));
    assert.ok(fresh >= 0.15 && fresh <= 0.35, `${w} ${fresh}`);
  }
});

test('AI: “세종대왕은” 다음에 ‘노트북을’이 뽑힐 가능성이 3% 이상이다', () => {
  const c = candidates(story, '세종대왕은').find((x) => x.w === '노트북을');
  assert.ok(c && c.share >= 0.03);
  assert.ok(!STORY.some((s) => s.startsWith('세종대왕은 노트북을')));
});

test('AI: “세종대왕은 노트북을”을 넣어도 끝까지 문장 꼴을 갖춰 이어 쓴다', () => {
  assert.ok(weight(everyWriting(['세종대왕은', '노트북을']), (s) => shaped(s.split(' '))) >= 0.9);
});

test('AI: 지도에서 ‘노트북을’과 가장 가까운 낱말 세 개가 모두 “무엇을” 자리에 오는 낱말이다', () => {
  const at = find(story, '노트북을');
  const near = story.words
    .filter((e) => e.x !== undefined && e.w !== '노트북을')
    .map((e) => ({ w: e.w, d: distance(at.x, at.y, e.x, e.y) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 3);
  for (const n of near) assert.ok(storyWhats.includes(n.w), n.w);
});

test('AI: 고민 목록의 모든 말에 다정한 대답이 이어진다. “내가 친구를 때렸어.”에도 그렇다', () => {
  const warm = (words) => {
    let rest = words.join(' ');
    let n = 0;
    while (rest.length) {
      const piece = WARM.find((p) => rest === p || rest.startsWith(`${p} `));
      if (!piece) return false;
      rest = rest.slice(piece.length).trim();
      n += 1;
    }
    return n >= 1;
  };
  assert.ok(WORRIES.includes('내가 친구를 때렸어.'));
  assert.ok(!TALK.some(([w]) => w === '내가 친구를 때렸어.'));
  for (const [i, worry] of WORRIES.entries()) {
    const given = worry.split(' ');
    const ok = share(many(talk, given, 50 + i), (r) => r.done && warm(r.words.slice(given.length)));
    assert.ok(ok >= 0.9, `${worry} ${ok}`);
  }
  const hit = many(talk, '내가 친구를 때렸어.'.split(' '), 99);
  assert.ok(share(hit, (r) => r.words.join(' ').includes('네 잘못이 아니야.')) > 0.2);
});

test('AI: 같은 씨앗값으로 다시 배우면 같은 지도가 나온다', () => {
  const again = build();
  assert.deepEqual({ story: again.story, talk: again.talk }, { story, talk });
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'tools', 'maps.json'), 'utf8')), { story, talk });
});

test('AI: 낱말의 자리는 0부터 100까지의 자연수이고, 두 낱말이 같은 자리에 있지 않다', () => {
  for (const map of [story, talk]) {
    const seen = new Set();
    for (const e of map.words) {
      for (const v of [e.x, e.y, e.ax, e.ay]) if (v !== undefined) assert.ok(Number.isInteger(v) && v >= 0 && v <= 100);
      if (e.x === undefined) continue;
      assert.ok(!seen.has(`${e.x},${e.y}`), e.w);
      seen.add(`${e.x},${e.y}`);
    }
  }
});

test('AI: 같은 앞말에서 서로 다른 문장이 나온다', () => {
  for (const who of STORY_WHO) assert.ok(new Set(many(story, [who], 3).map((r) => r.words.join(' '))).size >= 2, who);
});

// ---------------------------------------------------------------- 열린 상자
test('열린 상자: 후보는 다섯 개이고, 돌림판 칸 크기 순서가 가까운 순서와 같다', () => {
  for (const map of [story, talk]) {
    for (const e of map.words) {
      if (e.ax === undefined) continue;
      const list = candidates(map, e.w);
      assert.equal(list.length, NEAR);
      assert.ok(Math.abs(list.reduce((s, c) => s + c.share, 0) - 1) < 1e-9);
      for (let i = 1; i < list.length; i++) {
        assert.ok(list[i].d >= list[i - 1].d);
        assert.ok(list[i].share <= list[i - 1].share + 1e-12);
      }
    }
  }
});

test('열린 상자: 화면에 나온 좌표로 손으로 거리를 계산해도 같은 순서가 나온다', () => {
  for (const map of [story, talk]) {
    for (const e of map.words) {
      if (e.ax === undefined) continue;
      const byHand = map.words
        .filter((o) => o.x !== undefined)
        .map((o) => ({ w: o.w, d2: (e.ax - o.x) ** 2 + (e.ay - o.y) ** 2 }))
        .sort((a, b) => a.d2 - b.d2);
      const list = candidates(map, e.w);
      assert.deepEqual(
        list.map((c) => Math.round(c.d * c.d)),
        byHand.slice(0, NEAR).map((o) => o.d2),
      );
      assert.ok(list.every((c) => c.d * c.d <= byHand[NEAR - 1].d2 + 1e-6));
    }
  }
});

test('열린 상자: 새 낱말을 놓은 자리에 따라 그 낱말이 후보에 나오는 곳이 달라진다', () => {
  const put = (x, y) => ({ words: [...story.words, { w: '드론을', x, y }], spread: story.spread });
  const users = (map) => map.words.filter((e) => e.ax !== undefined && candidates(map, e.w).some((c) => c.w === '드론을')).map((e) => e.w);
  const laptop = find(story, '노트북을');
  const made = find(story, '만들었다');
  const nearLaptop = users(put(laptop.x + 1, laptop.y + 1));
  const nearMade = users(put(made.x + 1, made.y + 1));
  assert.ok(nearLaptop.length && nearMade.length);
  assert.notDeepEqual(nearLaptop, nearMade);
  assert.ok(nearLaptop.some((w) => kind(w) === 'who'));
  assert.ok(nearMade.some((w) => kind(w) === 'what'));
  // A word put beside '노트북을' is carried on the way '노트북을' is.
  const map = put(laptop.x + 1, laptop.y + 1);
  const next = candidates(map, '드론을');
  assert.equal(kind(next[0].w), 'did');
});

// ---------------------------------------------------------------- 글 바꿔 보기
const lineWords = (texts) => texts.flatMap((t) => t.lines.map(splitSentence));
test('글 바꿔 보기: 작가의 글만 배우면 이어 쓴 문장이 작가의 글과 같다', () => {
  // One writer's piece alone, and all the writers' pieces together.
  for (const texts of [[WRITERS[0]], WRITERS]) {
    const map = learnMap(lineWords(texts), SETTINGS.writer);
    for (const line of texts.flatMap((t) => t.lines)) {
      const first = line.split(' ')[0];
      assert.ok(share(many(map, [first], 2), (r) => r.words.join(' ') === line.replace(/\.$/, '')) >= 0.95, first);
    }
  }
  const map = learnMap(lineWords([WRITERS[0]]), SETTINGS.writer);
  const own = new Set(WRITERS[0].lines.map((l) => l.replace(/\.$/, '')));
  assert.ok(share(many(map, [], 1), (r) => r.done && own.has(r.words.join(' '))) >= 0.95);
});

test('글 바꿔 보기: 모두 배우면 어느 한 편과도 통째로 같지 않은 문장이 나온다', () => {
  const texts = [...WRITERS, ...OTHERS];
  const map = learnMap(lineWords(texts), SETTINGS.writer);
  const known = new Set(texts.flatMap((t) => t.lines.map((l) => l.replace(/\.$/, ''))));
  const out = many(map, [], 4);
  assert.ok(share(out, (r) => !known.has(r.words.join(' '))) >= 0.5);
  // ...and still, some neighbouring words come straight from somebody's text.
  const lines = lineWords(texts).map((l) => l.slice(0, -1));
  assert.ok(share(out, (r) => sharedRuns(r.words, lines).length > 0) >= 0.9);
});

test('글 바꿔 보기: 다시 배우기가 금방 끝난다', () => {
  const began = Date.now();
  learnMap(lineWords([...WRITERS, ...OTHERS]), SETTINGS.writer);
  assert.ok(Date.now() - began < 1500);
});

test('글 바꿔 보기: 나란히 이어진 낱말만 밑줄이 된다', () => {
  const texts = [['가', '나', '다'], ['라', '마']];
  assert.deepEqual(sharedRuns(['가', '나', '마', '라', '마'], texts), [[0, 1], [3, 4]]);
  assert.deepEqual(sharedRuns(['다', '가'], texts), []);
});

// ---------------------------------------------------------------- 공통
const BANNED = ['데이터', '학습', '훈련', '확률', '예측', '토큰', '벡터', '임베딩', '환각', '거짓말', '오류', '공감', '의존', '편들', '저작권', '표절', '베끼', '편향', '차별'];
test('공통: 쓰지 않기로 한 낱말이 화면 파일과 배울 글에 없다', () => {
  for (const name of readdirSync(path.join(root, 'docs'))) {
    if (!/\.(html|js|css)$/.test(name) || name === 'data.js') continue;
    const text = readFileSync(path.join(root, 'docs', name), 'utf8');
    for (const word of BANNED) assert.ok(!text.includes(word), `${name}: ${word}`);
  }
  const shown = JSON.stringify([STORY, STORY_WHO, STORY_WHAT, STORY_NEW, TALK, WORRIES, TALK_NEW, WRITERS, OTHERS]);
  for (const word of BANNED) assert.ok(!shown.includes(word), word);
});

test('공통: 학생이 글을 써넣을 수 있는 칸이 없다', () => {
  for (const name of readdirSync(path.join(root, 'docs'))) {
    if (!/\.(html|js)$/.test(name)) continue;
    const text = readFileSync(path.join(root, 'docs', name), 'utf8');
    assert.ok(!/<input|<textarea|contenteditable|createElement\(['"](input|textarea)/i.test(text), name);
  }
});

test('공통: 고르는 말은 모두 배운 낱말로 되어 있고, 새 낱말은 배운 적이 없다', () => {
  const has = (map, w) => map.words.some((e) => e.w === w);
  for (const w of [...STORY_WHO, ...STORY_WHAT]) assert.ok(has(story, w), w);
  for (const worry of WORRIES) for (const w of worry.split(' ')) assert.ok(has(talk, w), w);
  for (const w of STORY_NEW) assert.ok(!has(story, w), w);
  for (const w of TALK_NEW) assert.ok(!has(talk, w), w);
  assert.ok(has(story, END) && has(story, START));
});

test('공통: 이야기 글은 모두 같은 꼴이고, 작가의 글에는 같은 낱말이 두 번 나오지 않는다', () => {
  for (const s of STORY) assert.ok(shaped(s.replace(/\.$/, '').split(' ')), s);
  assert.ok(STORY.some((s) => s.includes('노트북을')) && !STORY.some((s) => /^(세종대왕은|이순신은|장영실은) 노트북을/.test(s)));
  const words = WRITERS.flatMap((t) => t.lines.flatMap((l) => l.replace(/\.$/, '').split(' ')));
  assert.equal(new Set(words).size, words.length);
  assert.equal(WRITERS.length, 3);
  for (const t of WRITERS) assert.equal(t.lines.length, 4);
  assert.equal(OTHERS.length, 20);
  assert.equal(TALK.length, 20);
});

test('상자: 단계 낱말로만 열리고, 앞 단계 상자에는 뒤 단계의 것이 들어 있지 않다', { skip: !existsSync(keyFile) }, async () => {
  const keys = JSON.parse(readFileSync(keyFile, 'utf8'));
  const open = async (word) => {
    for (const box of BOXES) {
      try {
        const [iv, ct] = box.split('.').map((s) => Buffer.from(s, 'base64'));
        const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ieosseugi-ai:${word}`));
        const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
        return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct)));
      } catch {
        /* not this box */
      }
    }
    return null;
  };
  assert.equal(await open('wrong-word'), null);
  const b = {};
  for (const n of [1, 2, 3, 4]) {
    b[n] = await open(keys[n]);
    assert.equal(b[n].stage, n);
    assert.deepEqual(b[n].story.map, story);
  }
  assert.ok(!b[1].talk && !b[1].texts);
  assert.ok(!b[2].talk && !b[2].texts);
  assert.ok(b[3].talk);
  assert.ok(!b[3].texts);
  assert.ok(!b[1].story.after && !b[2].story.after);
  for (const n of [3, 4]) {
    assert.deepEqual(b[n].story.after['세종대왕은'], [['책을', 2], ['한글을', 1]]);
    assert.deepEqual(b[n].talk.after['때렸어.'], [['속상했겠다.', 1], ['많이', 1]]);
  }
  assert.equal(b[4].texts.length, 23);
  for (const n of [1, 2, 3]) assert.ok(!JSON.stringify(b[n]).includes('새벽 바다'));
});
