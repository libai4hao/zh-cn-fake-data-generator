import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GENERATE = join(ROOT, 'generate.js');
const VERIFY = join(ROOT, 'verify.js');
const COLUMNS = [
  '序号', '姓名', '性别', '出生日期', '手机号', '邮箱', '省份', '城市', '区县',
  '详细地址', '身份证号', '银行卡号', '发卡行', '开户日期', '公司名称', '数据生成时间',
];

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-data-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function splitCsvRow(line) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { cells.push(cell); cell = ''; }
    else cell += ch;
  }
  cells.push(cell);
  return cells;
}

function run(script, args, cwd = ROOT, env = process.env) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env,
  });
}

function generate(dir, args) {
  return run(GENERATE, args, dir);
}

test('valid CSV generation passes independent verification', (t) => {
  const dir = tempDir(t);
  const out = join(dir, 'valid.csv');
  const generated = generate(dir, ['-n', '20', '--seed', '42', '--refdate', '2026-01-01', '-o', out]);
  assert.equal(generated.status, 0, generated.stderr);

  const verified = run(VERIFY, [out], dir);
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /所有校验项通过/);
});

test('JSON output uses the same ordered schema as CSV', (t) => {
  const dir = tempDir(t);
  const out = join(dir, 'valid.json');
  const generated = generate(dir, ['-n', '1', '--seed', '42', '--refdate', '2026-01-01', '--format', 'json', '-o', out]);
  assert.equal(generated.status, 0, generated.stderr);

  const rows = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(Object.keys(rows[0]), COLUMNS);
});

test('fixed seed and refDate reproduce byte-identical output', (t) => {
  const dir = tempDir(t);
  const first = join(dir, 'first.csv');
  const second = join(dir, 'second.csv');
  for (const out of [first, second]) {
    const result = generate(dir, ['-n', '20', '--seed', '42', '--refdate', '2026-01-01', '-o', out]);
    assert.equal(result.status, 0, result.stderr);
  }
  assert.deepEqual(readFileSync(first), readFileSync(second));
});

test('invalid count values are rejected without creating output', (t) => {
  const cases = [
    ['--count', '0'],
    ['--count', '-1'],
    ['--count', 'nope'],
    ['--count'],
  ];
  for (const [index, args] of cases.entries()) {
    const dir = tempDir(t);
    const out = join(dir, `invalid-${index}.csv`);
    const result = generate(dir, [...args, '-o', out]);
    assert.notEqual(result.status, 0, `${args.join(' ')} should fail`);
    assert.equal(existsSync(out), false, `${args.join(' ')} should not create output`);
  }
});

test('invalid birth year ranges are rejected without creating output', (t) => {
  const cases = [
    ['--birth-from', '2001', '--birth-to', '2000'],
    ['--birth-from', 'nope'],
    ['--birth-from', '99'],
  ];
  for (const [index, args] of cases.entries()) {
    const dir = tempDir(t);
    const out = join(dir, `invalid-birth-${index}.csv`);
    const result = generate(dir, [...args, '--seed', '42', '--refdate', '2026-01-01', '-o', out]);
    assert.notEqual(result.status, 0, `${args.join(' ')} should fail`);
    assert.equal(existsSync(out), false, `${args.join(' ')} should not create output`);
  }
});

test('refDate before 2016 is rejected', (t) => {
  const dir = tempDir(t);
  const out = join(dir, 'old-ref.csv');
  const result = generate(dir, ['-n', '1', '--refdate', '2015-12-31', '-o', out]);
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(out), false);
});

test('birth dates after refDate are rejected', (t) => {
  const dir = tempDir(t);
  const out = join(dir, 'future-birth.csv');
  const result = generate(dir, [
    '-n', '1', '--birth-from', '2027', '--birth-to', '2027', '--refdate', '2026-01-01', '-o', out,
  ]);
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(out), false);
});

test('missing out value is rejected instead of writing a file named true', (t) => {
  const dir = tempDir(t);
  const result = generate(dir, ['-n', '1', '-o']);
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(join(dir, 'true')), false);
});

test('output stream failures are reported without an unhandled error event', (t) => {
  const dir = tempDir(t);
  const out = join(dir, 'missing', 'out.csv');
  const result = generate(dir, ['-n', '1', '-o', out]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /生成失败/);
  assert.doesNotMatch(result.stderr, /Unhandled 'error' event/i);
});

test('invalid input does not overwrite an existing output file', (t) => {
  const dir = tempDir(t);
  const out = join(dir, 'existing.csv');
  writeFileSync(out, 'keep-me', 'utf8');
  const result = generate(dir, ['--count', '0', '-o', out]);
  assert.notEqual(result.status, 0);
  assert.equal(readFileSync(out, 'utf8'), 'keep-me');
});

test('verifier rejects empty and header-only CSV files', (t) => {
  const cases = ['', `${COLUMNS.join(',')}\n`];
  for (const [index, content] of cases.entries()) {
    const dir = tempDir(t);
    const file = join(dir, `empty-${index}.csv`);
    writeFileSync(file, content, 'utf8');
    const result = run(VERIFY, [file], dir);
    assert.notEqual(result.status, 0, `case ${index} should fail`);
  }
});

test('verifier rejects invalid limit values', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'valid.csv');
  const generated = generate(dir, ['-n', '2', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  for (const limit of ['0', '-1', 'nope']) {
    const result = run(VERIFY, [file, '--limit', limit], dir);
    assert.notEqual(result.status, 0, `--limit ${limit} should fail`);
  }
});

test('verifier accepts file argument after limit option', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'valid.csv');
  const generated = generate(dir, ['-n', '2', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const result = run(VERIFY, ['--limit', '1', file], dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /校验 1 行/);
});

test('verifier rejects a JSON file whose top level is not an array', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'compact.json');
  writeFileSync(file, '{"序号":1,"姓名":"示例"}', 'utf8');
  const result = run(VERIFY, [file], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /对象数组/);
});

test('valid JSON generation passes independent verification', (t) => {
  const dir = tempDir(t);
  const out = join(dir, 'valid.json');
  const generated = generate(dir, ['-n', '20', '--seed', '42', '--refdate', '2026-01-01', '--format', 'json', '-o', out]);
  assert.equal(generated.status, 0, generated.stderr);

  const verified = run(VERIFY, [out], dir);
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /格式：JSON/);
  assert.match(verified.stdout, /所有校验项通过/);
});

test('verifier flags tampered values in JSON output', (t) => {
  const dir = tempDir(t);
  const out = join(dir, 'tampered.json');
  const generated = generate(dir, ['-n', '5', '--seed', '42', '--refdate', '2026-01-01', '--format', 'json', '-o', out]);
  assert.equal(generated.status, 0, generated.stderr);

  const rows = JSON.parse(readFileSync(out, 'utf8'));
  rows[0]['手机号'] = '12345';
  const id = rows[1]['身份证号'];
  rows[1]['身份证号'] = `${id.slice(0, 17)}${id[17] === 'X' ? '0' : 'X'}`;
  writeFileSync(out, JSON.stringify(rows, null, 2), 'utf8');

  const result = run(VERIFY, [out], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /手机号/);
  assert.match(result.stdout, /身份证/);
});

test('verifier rejects JSON objects with missing or unknown fields', (t) => {
  for (const mode of ['missing', 'unknown']) {
    const dir = tempDir(t);
    const out = join(dir, `${mode}.json`);
    const generated = generate(dir, ['-n', '2', '--seed', '42', '--refdate', '2026-01-01', '--format', 'json', '-o', out]);
    assert.equal(generated.status, 0, generated.stderr);

    const rows = JSON.parse(readFileSync(out, 'utf8'));
    if (mode === 'missing') delete rows[0]['银行卡号'];
    else rows[0]['备注'] = '多出来的字段';
    writeFileSync(out, JSON.stringify(rows, null, 2), 'utf8');

    const result = run(VERIFY, [out], dir);
    assert.notEqual(result.status, 0, `${mode} fields should fail`);
    assert.match(result.stderr, mode === 'missing' ? /缺少字段/ : /未知字段/);
  }
});

test('CSV and JSON outputs carry identical values for the same seed', (t) => {
  const dir = tempDir(t);
  const csv = join(dir, 'parity.csv');
  const json = join(dir, 'parity.json');
  const args = ['-n', '10', '--seed', '42', '--refdate', '2026-01-01'];
  assert.equal(generate(dir, [...args, '-o', csv]).status, 0);
  assert.equal(generate(dir, [...args, '--format', 'json', '-o', json]).status, 0);

  const lines = readFileSync(csv, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const header = splitCsvRow(lines[0]);
  const rows = JSON.parse(readFileSync(json, 'utf8'));
  assert.equal(rows.length, lines.length - 1);
  rows.forEach((row, index) => {
    const cells = splitCsvRow(lines[index + 1]);
    assert.equal(cells.length, header.length, `第 ${index + 1} 行列数应与表头一致`);
    assert.deepEqual(header.map((column) => String(row[column])), cells);
  });
});

test('importing generate.js does not run the CLI', (t) => {
  const dir = tempDir(t);
  const url = JSON.stringify(pathToFileURL(GENERATE).href);
  const result = spawnSync(process.execPath, ['-e', `import(${url})`], {
    cwd: dir,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(dir), [], 'import 不应生成任何文件');
});

test('buildRecord is reusable through the module interface', async () => {
  const mod = await import(pathToFileURL(GENERATE).href);
  const regions = JSON.parse(readFileSync(join(ROOT, 'data', 'regions.json'), 'utf8'));
  const ctx = mod.makeContext(mod.createRng(7), regions, {
    provinces: ['上海'],
    birthYearRange: [1980, 2000],
    refDate: '2026-01-01',
  });
  const record = mod.buildRecord(ctx, 1);
  assert.deepEqual(Object.keys(record), mod.COLUMNS);
  assert.equal(record['序号'], 1);
  assert.equal(record['省份'], '上海市');
});

test('verifier rejects CSV files with unknown columns', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'extra-column.csv');
  const generated = generate(dir, ['-n', '3', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const rows = [lines[0] + ',备注', ...lines.slice(1).map((line) => `${line},x`)];
  writeFileSync(file, `${rows.join('\n')}\n`, 'utf8');

  const result = run(VERIFY, [file], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /未知列/);
});

test('verifier rejects JSON numeric identity fields', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'numeric.json');
  const generated = generate(dir, ['-n', '2', '--seed', '42', '--refdate', '2026-01-01', '--format', 'json', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const rows = JSON.parse(readFileSync(file, 'utf8'));
  rows[0]['手机号'] = 13800138000;
  writeFileSync(file, JSON.stringify(rows, null, 2), 'utf8');

  const result = run(VERIFY, [file], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /字符串/);
});

test('structure errors are reported even beyond --limit', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'structure.csv');
  const generated = generate(dir, ['-n', '3', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  lines[3] += ',x';
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');

  const result = run(VERIFY, ['--limit', '1', file], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /列数/);
});

test('verifier rejects gender values outside the male/female enum', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'valid.csv');
  const generated = generate(dir, ['-n', '20', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const lines = readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const rowIndex = lines.findIndex((line, index) => index > 0 && line.split(',')[2] === '女');
  assert.ok(rowIndex > 0);
  const cells = lines[rowIndex].split(',');
  cells[2] = '未知';
  lines[rowIndex] = cells.join(',');
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');

  const result = run(VERIFY, [file], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /性别/);
});

test('fixed seed output matches a stable snapshot in a fixed timezone', (t) => {
  const dir = tempDir(t);
  const out = join(dir, 'snapshot.csv');
  const result = run(
    GENERATE,
    ['-n', '5', '--seed', '42', '--refdate', '2026-01-01', '-o', out],
    dir,
    { ...process.env, TZ: 'Asia/Shanghai' },
  );
  assert.equal(result.status, 0, result.stderr);
  const hash = createHash('sha256').update(readFileSync(out)).digest('hex');
  assert.equal(hash, '27140ab2c0fd235d11dfc63ae378d17790dd1cf79316f7588a1abc8a8787be25');
});

test('unknown options and unexpected positional arguments are rejected', (t) => {
  for (const [index, args] of [['--unknown', '1'], ['extra'], ['-n', '1', 'extra']].entries()) {
    const dir = tempDir(t);
    const result = generate(dir, [...args, '-o', join(dir, `unknown-${index}.csv`)]);
    assert.notEqual(result.status, 0, `${args.join(' ')} should fail`);
  }
});

test('invalid seed values are rejected', (t) => {
  for (const [index, seed] of ['-1', '1.5', 'nope'].entries()) {
    const dir = tempDir(t);
    const out = join(dir, `seed-${index}.csv`);
    const result = generate(dir, ['-n', '1', '--seed', seed, '-o', out]);
    assert.notEqual(result.status, 0, `--seed ${seed} should fail`);
    assert.equal(existsSync(out), false);
  }
});

test('bom false omits the UTF-8 BOM and bom true writes it', (t) => {
  for (const bom of ['false', 'true']) {
    const dir = tempDir(t);
    const out = join(dir, `bom-${bom}.csv`);
    const result = generate(dir, ['-n', '1', '--bom', bom, '-o', out]);
    assert.equal(result.status, 0, result.stderr);
    const bytes = readFileSync(out);
    assert.equal(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), bom === 'true');
  }
});

test('CLI values override config values and invalid config is rejected', (t) => {
  const dir = tempDir(t);
  const config = join(dir, 'config.json');
  writeFileSync(config, JSON.stringify({ count: 2, seed: 42, refDate: '2026-01-01', out: 'config.csv' }), 'utf8');
  const cliOut = join(dir, 'cli.csv');
  const result = generate(dir, ['--config', config, '-n', '3', '-o', cliOut]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(cliOut, 'utf8').trim().split(/\r?\n/).length, 4);
  assert.equal(existsSync(join(dir, 'config.csv')), false);

  writeFileSync(config, '{bad json', 'utf8');
  const invalid = generate(dir, ['--config', config, '-o', join(dir, 'invalid.csv')]);
  assert.notEqual(invalid.status, 0);
});

test('province filtering keeps every row within the requested provinces', (t) => {
  const dir = tempDir(t);
  const out = join(dir, 'provinces.csv');
  const result = generate(dir, ['-n', '20', '--seed', '42', '--refdate', '2026-01-01', '--province', '上海,江苏', '-o', out]);
  assert.equal(result.status, 0, result.stderr);
  const lines = readFileSync(out, 'utf8').trim().split(/\r?\n/).slice(1);
  for (const line of lines) assert.ok(['上海市', '江苏省'].includes(line.split(',')[6]));
});

test('verifier rejects unknown options and multiple input files', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'valid.csv');
  const generated = generate(dir, ['-n', '1', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  assert.notEqual(run(VERIFY, [file, '--unknown'], dir).status, 0);
  assert.notEqual(run(VERIFY, [file, file], dir).status, 0);
});

test('verifier does not skip rows only because the sequence cell is blank', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'valid.csv');
  const generated = generate(dir, ['-n', '2', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const lines = readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const cells = lines[1].split(',');
  cells[0] = '';
  cells[4] = 'invalid-phone';
  lines[1] = cells.join(',');
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');

  const result = run(VERIFY, [file], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /总行数 2/);
  assert.match(result.stdout, /手机号/);
});

test('province values are trimmed before matching', (t) => {
  const dir = tempDir(t);
  const out = join(dir, 'province.csv');
  const result = generate(dir, ['-n', '5', '--seed', '42', '--refdate', '2026-01-01', '--province', ' 上海 ', '-o', out]);
  assert.equal(result.status, 0, result.stderr);
  const lines = readFileSync(out, 'utf8').trim().split(/\r?\n/).slice(1);
  for (const line of lines) assert.equal(line.split(',')[6], '上海市');
});

test('config province values are trimmed before matching', (t) => {
  const dir = tempDir(t);
  const config = join(dir, 'config.json');
  const out = join(dir, 'province.csv');
  writeFileSync(config, JSON.stringify({
    count: 1,
    seed: 42,
    refDate: '2026-01-01',
    provinces: [' 上海 '],
    out,
  }), 'utf8');
  const result = generate(dir, ['--config', config]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(out, 'utf8'), /上海市/);
});

test('verifier rejects an unclosed quote instead of swallowing later rows', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'unclosed.csv');
  const generated = generate(dir, ['-n', '2', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const lines = readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const second = lines[2].split(',');
  second[4] = 'invalid-phone';
  lines[2] = second.join(',');
  lines[1] += '"';
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');

  const result = run(VERIFY, [file], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /未闭合|引号/);
});

test('verifier rejects rows with too many or too few columns', (t) => {
  for (const mode of ['extra', 'missing']) {
    const dir = tempDir(t);
    const file = join(dir, `${mode}.csv`);
    const generated = generate(dir, ['-n', '1', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
    assert.equal(generated.status, 0, generated.stderr);

    const lines = readFileSync(file, 'utf8').trim().split(/\r?\n/);
    const cells = lines[1].split(',');
    if (mode === 'extra') cells.push('extra');
    else cells.pop();
    lines[1] = cells.join(',');
    writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');

    const result = run(VERIFY, [file], dir);
    assert.notEqual(result.status, 0, `${mode} columns should fail`);
    assert.match(result.stderr, /列数/);
  }
});

test('config shape errors surface as validation messages instead of TypeErrors', (t) => {
  const cases = [
    { body: '{ "count": 2, "birthYearRange": "1990-2000" }', args: ['--birth-from', '1980'], pattern: /birthYearRange 必须是/ },
    { body: '{ "count": 2, "birthYearRange": null }', args: ['--birth-to', '1999'], pattern: /birthYearRange 必须是/ },
    { body: '{ "count": 2, "birthYearRange": [1990] }', args: ['--birth-from', '1980'], pattern: /birthYearRange 必须是/ },
    { body: '{ "count": 2, "provinces": "上海" }', args: ['--province', '江苏'], pattern: /provinces 必须是/ },
  ];
  for (const [index, item] of cases.entries()) {
    const dir = tempDir(t);
    const config = join(dir, 'config.json');
    const out = join(dir, `shape-${index}.csv`);
    writeFileSync(config, item.body, 'utf8');

    const result = generate(dir, ['--config', config, ...item.args, '-o', out]);
    assert.notEqual(result.status, 0, `${item.body} 应直接报错，不能被 CLI 覆盖掩盖`);
    assert.match(result.stderr, item.pattern);
    assert.doesNotMatch(result.stderr, /Cannot assign to read only property|Cannot set properties of/);
    assert.equal(existsSync(out), false);
  }
});

test('makeContext validates options instead of emitting NaN dates', async () => {
  const mod = await import(pathToFileURL(GENERATE).href);
  const regions = JSON.parse(readFileSync(join(ROOT, 'data', 'regions.json'), 'utf8'));
  const rng = mod.createRng(7);
  const base = { provinces: [], birthYearRange: [1980, 2000], refDate: '2026-01-01' };

  assert.throws(() => mod.makeContext(rng, regions, { ...base, refDate: undefined }), /refDate/);
  assert.throws(() => mod.makeContext(rng, regions, { ...base, provinces: undefined }), /provinces/);
  assert.throws(() => mod.makeContext(rng, regions, { ...base, provinces: '上海' }), /provinces/);
  assert.throws(() => mod.makeContext(rng, regions, { ...base, birthYearRange: '1990-2000' }), /birthYearRange/);
  assert.throws(() => mod.makeContext(rng, regions, { ...base, birthYearRange: [2000, 1980] }), /birthYearRange/);
});

test('verifier flags malformed date columns that used to pass silently', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'nan-dates.csv');
  const generated = generate(dir, ['-n', '3', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const cells = lines[1].split(',');
  cells[13] = 'NaN-NaN-NaN';
  cells[15] = 'NaN-NaN-NaN NaN:NaN:NaN';
  lines[1] = cells.join(',');
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');

  const result = run(VERIFY, [file], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /日期列：2 处异常/);
});

test('verifier rejects an open date earlier than 18 years after birth', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'young-open.csv');
  const generated = generate(dir, ['-n', '1', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const cells = lines[1].split(',');
  const [birthYear] = cells[3].split('-');
  cells[13] = `${Number(birthYear) + 10}-01-01`;
  lines[1] = cells.join(',');
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');

  const result = run(VERIFY, [file], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /开户日期早于出生后 18 年/);
});

test('verifier rejects calendar-invalid birth dates', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'invalid-date.csv');
  const generated = generate(dir, ['-n', '1', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const cells = lines[1].split(',');
  cells[3] = '2026-02-30';
  lines[1] = cells.join(',');
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');

  const result = run(VERIFY, [file], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /出生日期格式异常/);
});

test('column-count errors report the physical CSV line number', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'line-number.csv');
  const generated = generate(dir, ['-n', '3', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  assert.equal(lines.length, 4, '表头 + 3 条数据');
  const cells = lines[3].split(',');
  cells.pop();
  lines[3] = cells.join(',');
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');

  const result = run(VERIFY, [file], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /CSV 第 4 行/);
});

test('verifier enforces the ref-date ceiling on open dates when --refdate is given', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'open-after-ref.csv');
  const generated = generate(dir, ['-n', '1', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const cells = lines[1].split(',');
  cells[13] = '2026-06-01';
  lines[1] = cells.join(',');
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');

  const withoutRef = run(VERIFY, [file], dir);
  assert.equal(withoutRef.status, 0, '不给 --refdate 时不查上界');
  assert.match(withoutRef.stdout, /时间基准 未指定/);

  const withRef = run(VERIFY, [file, '--refdate', '2026-01-01'], dir);
  assert.notEqual(withRef.status, 0);
  assert.match(withRef.stdout, /开户日期晚于时间基准 2026-06-01 > 2026-01-01/);
});

test('verifier enforces the ref-date ceiling on generated timestamps', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'generated-after-ref.csv');
  const generated = generate(dir, ['-n', '1', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const cells = lines[1].split(',');
  cells[15] = '2026-03-01 08:00:00';
  lines[1] = cells.join(',');
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');

  const result = run(VERIFY, [file, '--refdate', '2026-01-01'], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /数据生成时间晚于时间基准/);
});

test('verifier rejects an unparsable or too-early --refdate', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'plain.csv');
  const generated = generate(dir, ['-n', '1', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const bad = run(VERIFY, [file, '--refdate', '2026-02-30'], dir);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /--refdate 必须是合法日期/);

  const missing = run(VERIFY, [file, '--refdate'], dir);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /--refdate 缺少值/);

  const tooEarly = run(VERIFY, [file, '--refdate', '2015-12-31'], dir);
  assert.notEqual(tooEarly.status, 0);
  assert.match(tooEarly.stderr, /不能早于 2016-01-01/);
});

test('verifier passes a freshly generated file with --refdate', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'clean.csv');
  const generated = generate(dir, ['-n', '5', '--seed', '42', '--refdate', '2026-01-01', '-o', file]);
  assert.equal(generated.status, 0, generated.stderr);

  const result = run(VERIFY, [file, '--refdate', '2026-01-01'], dir);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /日期列：全部通过/);
  assert.match(result.stdout, /时间基准 2026-01-01/);
});

function duplicateRows(dir, source, name) {
  const lines = readFileSync(source, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const file = join(dir, name);
  writeFileSync(file, `${[...lines, lines[lines.length - 1]].join('\n')}\n`, 'utf8');
  return file;
}

test('--unique reports duplicated id cards, phones, bank cards and emails', (t) => {
  const dir = tempDir(t);
  const clean = join(dir, 'clean.csv');
  assert.equal(generate(dir, ['-n', '3', '--seed', '42', '--refdate', '2026-01-01', '-o', clean]).status, 0);
  const file = duplicateRows(dir, clean, 'dup.csv');

  const result = run(VERIFY, [file, '--unique'], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /✘ 唯一性：4 处异常/);
  assert.match(result.stdout, /身份证号 与第/);
  assert.match(result.stdout, /手机号 与第/);
  assert.match(result.stdout, /银行卡号 与第/);
  assert.match(result.stdout, /邮箱 与第/);
});

test('--unique catches an email duplicated while the other columns differ', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'dup-email.csv');
  assert.equal(generate(dir, ['-n', '3', '--seed', '42', '--refdate', '2026-01-01', '-o', file]).status, 0);

  const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const columns = lines[0].split(',');
  const emailAt = columns.indexOf('邮箱');
  const first = lines[1].split(',');
  const third = lines[3].split(',');
  assert.notEqual(third[emailAt], first[emailAt], '前提：三条数据的邮箱本来不同');
  third[emailAt] = first[emailAt];
  lines[3] = third.join(',');
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');

  const result = run(VERIFY, [file, '--unique'], dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /✘ 唯一性：1 处异常/);
  assert.match(result.stdout, new RegExp(`第 3 行 邮箱 与第 1 行重复 ${first[emailAt]}`));

  const skipped = run(VERIFY, [file], dir);
  assert.equal(skipped.status, 0, '不开 --unique 时不该报邮箱重复');
});

test('duplicates stay unreported without --unique', (t) => {
  const dir = tempDir(t);
  const clean = join(dir, 'clean.csv');
  assert.equal(generate(dir, ['-n', '3', '--seed', '42', '--refdate', '2026-01-01', '-o', clean]).status, 0);
  const file = duplicateRows(dir, clean, 'dup.csv');

  const result = run(VERIFY, [file], dir);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /- 唯一性：跳过/);
});

test('a clean file passes the uniqueness check', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'clean.csv');
  assert.equal(generate(dir, ['-n', '3', '--seed', '42', '--refdate', '2026-01-01', '-o', file]).status, 0);

  const result = run(VERIFY, [file, '--unique'], dir);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /✔ 唯一性：全部通过/);
  assert.match(result.stdout, /唯一性）/);
});

test('--refdate auto derives the ceiling from the largest generated timestamp', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'auto.csv');
  assert.equal(generate(dir, ['-n', '3', '--seed', '42', '--refdate', '2026-01-01', '-o', file]).status, 0);

  const ok = run(VERIFY, [file, '--refdate', 'auto'], dir);
  assert.equal(ok.status, 0, '同一天 00:00 的生成时间不应被判越界\n' + ok.stdout);
  assert.match(ok.stdout, /时间基准 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}（由数据里最大的生成时间反推）/);

  const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const cells = lines[1].split(',');
  cells[13] = '2099-01-01';
  lines[1] = cells.join(',');
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');

  const bad = run(VERIFY, [file, '--refdate', 'auto'], dir);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout, /开户日期晚于时间基准/);
});

test('--refdate today accepts data generated on an earlier day', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'today.csv');
  assert.equal(generate(dir, ['-n', '3', '--seed', '42', '--refdate', '2026-01-01', '-o', file]).status, 0);

  const result = run(VERIFY, [file, '--refdate', 'today'], dir);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /时间基准 \d{4}-\d{2}-\d{2}（今天）/);
});

test('--unique prints the scope it actually covered', (t) => {
  const dir = tempDir(t);
  const clean = join(dir, 'clean.csv');
  assert.equal(generate(dir, ['-n', '3', '--seed', '42', '--refdate', '2026-01-01', '-o', clean]).status, 0);
  const file = duplicateRows(dir, clean, 'dup.csv');

  const full = run(VERIFY, [file, '--unique'], dir);
  assert.match(full.stdout, /✘ 唯一性：4 处异常（范围：全文件）/);

  const narrow = run(VERIFY, [file, '--unique', '--limit', '1'], dir);
  assert.equal(narrow.status, 0, '重复在采样范围之外时不该报错\n' + narrow.stdout);
  assert.match(narrow.stdout, /✔ 唯一性：全部通过（范围：前 1 行，--limit 1）/);

  const wide = run(VERIFY, [file, '--unique', '--limit', '100'], dir);
  assert.match(wide.stdout, /（范围：全文件）/, '--limit 大于总行数时应按全文件算');
});
