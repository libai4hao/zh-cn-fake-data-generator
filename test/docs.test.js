/**
 * 代码 ↔ 文档一致性检验
 *
 * 这些用例不测业务行为，只测「文档说的和代码做的是不是一回事」：
 * 文档里点名的符号必须真的存在、字段清单四处必须一致、校验类目和 CLI 选项不能只在一边出现。
 * 文档改动后跑一次 npm test 即可发现失配，不必靠人工逐段对照。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const CODE_MAP = read('docs/代码地图.md');
const GUIDE = read('docs/使用文档.md');
const README = read('README.md');
const GEN = read('generate.js');
const VER = read('verify.js');
const BUILD = read('build-regions.mjs');

/** 取某个「## N.」小节正文，直到下一个同级或更高级标题 */
function section(doc, heading) {
  const start = doc.indexOf(heading);
  assert.notEqual(start, -1, `文档缺少小节：${heading}`);
  const rest = doc.slice(start + heading.length);
  const end = rest.search(/\n## /);
  return end === -1 ? rest : rest.slice(0, end);
}

/** 表格第一列里反引号包裹的符号，`A / B`、`run(argv)`、`FIELDS[].generate` 都归一成标识符 */
function tableSymbols(markdown, columnIndex = 0) {
  const names = new Set();
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    const cell = cells[columnIndex];
    if (!cell || !cell.includes('`')) continue;
    for (const raw of cell.matchAll(/`([^`]+)`/g)) {
      for (const piece of raw[1].split(' / ')) {
        const identifier = piece.match(/^[A-Za-z_$][\w$]*/);
        if (identifier) names.add(identifier[0]);
      }
    }
  }
  return names;
}

/** 从代码里收集「声明过的名字」：function / const / let / class */
function declarations(source) {
  const names = new Set();
  for (const match of source.matchAll(/\b(?:function\s*\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/g)) {
    names.add(match[1]);
  }
  return names;
}

const GEN_DECLS = declarations(GEN);
const VER_DECLS = declarations(VER);

test('every symbol named in 代码地图 §5 exists in generate.js', () => {
  const named = [...tableSymbols(section(CODE_MAP, '## 5. 生成器关键位置'))];
  assert.ok(named.length >= 20, `解析到的符号太少：${named.length}`);
  // 必须是真实声明，不能只是文中出现过（`main().catch` 这种就是这么漏过去的）
  const missing = named.filter((name) => !GEN_DECLS.has(name));
  assert.deepEqual(missing, [], `代码地图 §5 提到了 generate.js 里没有声明的符号：${missing.join('、')}`);
});

test('every symbol named in 代码地图 §6 exists in verify.js', () => {
  const named = [...tableSymbols(section(CODE_MAP, '## 6. 校验器关键位置'))];
  assert.ok(named.length >= 10, `解析到的符号太少：${named.length}`);
  const missing = named.filter((name) => !VER_DECLS.has(name));
  assert.deepEqual(missing, [], `代码地图 §6 提到了 verify.js 里没有声明的符号：${missing.join('、')}`);
});

test('every symbol named in 代码地图 §7 exists in build-regions.mjs', () => {
  const named = [...tableSymbols(section(CODE_MAP, '## 7. 区划构建关键位置'), 1)];
  const missing = named.filter((name) => !BUILD.includes(name));
  assert.deepEqual(missing, [], `代码地图 §7 提到了 build-regions.mjs 里不存在的符号：${missing.join('、')}`);
});

test('every file row in 代码地图 §4 points at an existing file', () => {
  const rows = section(CODE_MAP, '## 4. 文件职责').split(/\r?\n/).filter((line) => line.startsWith('|'));
  const targets = rows.flatMap((line) => [...line.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]));
  assert.ok(targets.length >= 8, `解析到的文件引用太少：${targets.length}`);
  const missing = targets.filter((rel) => !existsSync(join(ROOT, 'docs', rel)) && !existsSync(join(ROOT, rel)));
  assert.deepEqual(missing, [], `代码地图 §4 引用了不存在的文件：${missing.join('、')}`);
});

test('the 16 output fields are worded identically in code, README and both docs', () => {
  const fromCode = GEN.match(/const COLUMNS = \[([\s\S]*?)\];/)[1]
    .match(/'([^']+)'/g).map((s) => s.slice(1, -1));
  assert.equal(fromCode.length, 16);

  const listed = (doc) => {
    const lines = doc.split(/\r?\n/);
    const start = lines.findIndex((line) => line.startsWith('序号、姓名、性别'));
    assert.notEqual(start, -1, '找不到字段清单行');
    let text = lines[start];
    let cursor = start + 1;
    while (/[、，]\s*$/.test(text) && cursor < lines.length) {
      text += lines[cursor];
      cursor += 1;
    }
    return text.match(/[^、\s]+/g);
  };

  for (const [name, doc] of [['README.md', README], ['代码地图 §8.4', CODE_MAP]]) {
    assert.deepEqual(listed(doc), fromCode, `${name} 的字段清单与 COLUMNS 不一致`);
  }

  // 使用文档用 JSON 示例表达字段顺序，键序就是契约
  const guideKeys = [...section(GUIDE, '## 6. 输出格式与字段').matchAll(/^\s+"([^"]+)":/gm)]
    .map((match) => match[1]);
  assert.deepEqual(guideKeys, fromCode, '使用文档 §6.2 JSON 示例的键序与 COLUMNS 不一致');
});

test('the exports claimed in 代码地图 §10 are a subset of what generate.js exports', () => {
  const exported = GEN.match(/export \{([\s\S]*?)\}/)[1]
    .split(',').map((s) => s.trim()).filter(Boolean);
  const invariant = section(CODE_MAP, '## 10. 关键不变量');
  const claim = invariant.split(/\r?\n/).find((line) => line.includes('只导出'));
  assert.ok(claim, '不变量里缺少导出面描述');
  const sentence = claim.slice(claim.indexOf('只导出'), claim.indexOf('等符号') + 3);
  const names = [...sentence.matchAll(/`([A-Za-z_$][\w$]*)`/g)].map((m) => m[1]);
  assert.ok(names.length >= 3, '导出面描述里几乎没有符号');
  const extra = names.filter((name) => !exported.includes(name));
  assert.deepEqual(extra, [], `文档声称导出但代码没导出的符号：${extra.join('、')}`);
  // 文档点名导出的符号必须在源码里真的出现，否则就是写了不存在的名字
  const missing = names.filter((name) => !GEN_DECLS.has(name));
  assert.deepEqual(missing, [], `文档声称导出的符号在 generate.js 里找不到：${missing.join('、')}`);
});

test('verifier categories in README and 使用文档 match the ones verify.js actually reports', () => {
  const failList = VER.match(/const failList = \[([\s\S]*?)\];/)[1];
  const categories = [...failList.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.equal(categories.length, 7);
  // README 用的是人话（“身份证地址码”），这里登记每类在 README 里的说法
  const readmeWords = {
    身份证: /身份证/, 区划码: /地址码|区划/, 性别标志: /性别/,
    银行卡: /银行卡/, 手机号: /手机号/, 日期列: /日期/, 唯一性: /唯一/,
  };
  for (const category of categories) {
    assert.ok(readmeWords[category], `新增校验类目「${category}」后要在这里登记 README 里的说法`);
    assert.match(README, readmeWords[category], `README 校验边界没有提到「${category}」类`);
  }
  const items = section(GUIDE, '校验项：').split(/\r?\n/).filter((line) => /^\d+\. /.test(line));
  assert.equal(items.length, 8, `使用文档校验项应为 8 条，实际 ${items.length}`);
});

test('the region counts quoted in 使用文档 match data/regions.meta.json', () => {
  const meta = JSON.parse(read('data/regions.meta.json'));
  const section9 = section(GUIDE, '## 9. 行政区划数据');
  assert.match(section9, new RegExp(`中国大陆 ${meta.counts.provinces} 个省级节点`));
  assert.match(section9, new RegExp(`${meta.counts.cities} 个城市节点`));
  assert.match(section9, new RegExp(`${meta.counts.districts} 个区县节点`));
  // 重建换了来源版本就该同步文档；没记录版本时文档要说明
  if (meta.sourceVersion) assert.match(section9, new RegExp(`china-division@${meta.sourceVersion.replace(/\./g, '\\.')}`));
  else assert.match(section9, /没有记录 `china-division` 版本/);
});

test('verifier options used in the docs are the ones parseArgs accepts', () => {
  const parseArgs = VER.slice(VER.indexOf('function parseArgs'), VER.indexOf('function parseArgs') + 1800);
  const accepted = new Set([...parseArgs.matchAll(/token === '(--[\w-]+)'/g)].map((m) => m[1]));
  assert.deepEqual([...accepted].sort(), ['--limit', '--refdate', '--unique']);

  const commands = [...GUIDE.matchAll(/node verify\.js[^\n`]*/g)].map((m) => m[0])
    .concat([...CODE_MAP.matchAll(/node verify\.js[^\n`]*/g)].map((m) => m[0]));
  assert.ok(commands.length >= 4, '文档里 verify 的示例太少');
  const unknown = new Set();
  for (const command of commands) {
    for (const flag of command.matchAll(/(--[\w-]+)/g)) {
      if (!accepted.has(flag[1])) unknown.add(`${flag[1]}（${command.trim()}）`);
    }
  }
  assert.deepEqual([...unknown.values()].map(String), [], `文档里的 verify 选项代码不认识：${[...unknown.values()].join('、')}`);
});

test('docs do not claim a stale generator entry point', () => {
  // 生成器的入口是 run()，不是 main()——这条曾经错过一次
  assert.ok(!/generate\.js[^\n]*main\(\)/.test(CODE_MAP), '代码地图把 generate.js 的入口写成了 main()');
  assert.match(GEN, /run\(\)\.catch/, 'generate.js 的入口应当仍是一层 run().catch');
});