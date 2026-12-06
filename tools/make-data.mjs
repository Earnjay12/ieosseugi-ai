// Teaches the AI from the fixed texts, writes the maps, and locks one box per
// stage. A box opens only with its stage word (the ?k= part of the address).
// The stage words live in stage-keys.json, which .gitignore keeps out of the
// repository.
//   node tools/make-data.mjs
import { webcrypto as crypto } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeLearner, toMap, splitSentence, splitTalk, followers } from '../docs/model.js';
import { STORY, STORY_WHO, STORY_WHAT, STORY_NEW, TALK, WORRIES, TALK_NEW, WRITERS, OTHERS } from './texts.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const keyFile = path.resolve(root, 'stage-keys.json');
const SITE = 'https://earnjay12.github.io/ieosseugi-ai/';

// The numbers below were found with tools/tune.mjs and are fixed here so the
// map is the same every time. tests/ checks that they pass the checklist.
export const SETTINGS = {
  story: { seed: 58, decay: 0.0005, steps: 2500 },
  talk: { seed: 28, decay: 0.00005, steps: 2500 },
  writer: { seed: 3, decay: 0.00001, steps: 2500 },
};

export function learnMap(lines, { seed, decay, steps }) {
  const learner = makeLearner(lines, { seed, decay });
  learner.step(steps);
  return toMap(learner);
}

export function build() {
  const storyLines = STORY.map(splitSentence);
  const talkLines = TALK.map(([worry, answer]) => splitTalk(worry, answer));
  return {
    story: learnMap(storyLines, SETTINGS.story),
    talk: learnMap(talkLines, SETTINGS.talk),
    // Which words came after which in the learned texts. Only the open box (stage 3 on) gets these.
    after: { story: followers(storyLines), talk: followers(talkLines) },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { story, talk, after } = build();
  writeFileSync(path.join(here, 'maps.json'), JSON.stringify({ story, talk }, null, 1) + '\n');

  let keys;
  if (existsSync(keyFile)) keys = JSON.parse(readFileSync(keyFile, 'utf8'));
  else {
    const word = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
    keys = { 1: word(), 2: word(), 3: word(), 4: word() };
    writeFileSync(keyFile, JSON.stringify(keys, null, 1) + '\n');
    console.log('made new stage words in', keyFile);
  }

  const storyPart = { map: story, who: STORY_WHO, what: STORY_WHAT };
  const talkPart = { map: talk, worries: WORRIES };
  const openStory = { ...storyPart, fresh: STORY_NEW, after: after.story };
  const openTalk = { ...talkPart, fresh: TALK_NEW, after: after.talk };
  const contents = {
    1: { stage: 1, story: storyPart },
    2: { stage: 2, story: storyPart, talk: talkPart },
    3: { stage: 3, story: openStory, talk: openTalk },
    4: {
      stage: 4,
      story: openStory,
      talk: openTalk,
      texts: [...WRITERS, ...OTHERS],
      learn: SETTINGS.writer,
    },
  };

  const b64 = (buf) => Buffer.from(buf).toString('base64');
  const boxes = [];
  for (const n of [1, 2, 3, 4]) {
    const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ieosseugi-ai:${keys[n]}`));
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(contents[n])));
    boxes.push(`${b64(iv)}.${b64(ct)}`);
  }
  writeFileSync(path.join(root, 'docs', 'data.js'), `// Made by tools/make-data.mjs. Do not edit by hand.\nexport const BOXES = ${JSON.stringify(boxes, null, 1)};\n`);

  // Stage 1 (the closed box without talk) still opens with its word but is not handed out.
  const stages = [
    [2, '생성형 인공지능(닫힌 상자)', '이야기 이어 쓰기와 고민 말하기'],
    [3, '생성형 인공지능(열린 상자)', '말 지도가 보임'],
    [4, '생성형 인공지능으로 이어쓰기', '글 바꿔 보기'],
  ];
  const note = [
    '이어 쓰는 AI: 교사용 주소',
    '',
    '학생에게는 그때 쓸 단계의 주소만 나눠 줍니다. 이 파일은 저장소에 올라가지 않습니다.',
    '',
    ...stages.flatMap(([n, name, what]) => [`${n}단계: ${name} - ${what}`, `${SITE}?k=${keys[n]}`, '']),
    '내 컴퓨터에서 열어 볼 때는 주소 앞부분을 http://localhost:8518/ 로 바꿉니다.',
    '',
  ].join('\n');
  writeFileSync(path.join(root, '교사용 주소.txt'), note);
  console.log('wrote docs/data.js, tools/maps.json and 교사용 주소.txt');
}
