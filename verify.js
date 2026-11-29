/**
 * verify.js —— 校验生成结果的“国标正确性”
 *
 * 与 generate.js 使用相互独立的实现（不复用同一套函数），避免自证自洽。
 * 检查项：
 *   1. 身份证号 18 位、校验码符合 GB 11643、出生日期合法且与“出生日期”列一致
 *   2. 身份证前 6 位地址码在真实区划表中存在，且与“省份/城市/区县”列一致
 *   3. 身份证第 17 位性别标志与“性别”列一致（奇男偶女）
 *   4. 银行卡号为 62 开头、长度合法、Luhn 校验通过
 *   5. 手机号为 11 位且符合 1[3-9] 号段格式
 *
 * 用法：node verify.js [文件路径] [--limit 5000]
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const fileArg = process.argv.slice(2).find((a) => !a.startsWith('-')) || 'fake-data.csv';
const limitArgIndex = process.argv.indexOf('--limit');
const limit = limitArgIndex > 0 ? Number(process.argv[limitArgIndex + 1]) : Infinity;

/* ---------- 独立实现的校验算法 ---------- */

function gb11643Check(first17) {
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const m = '10X98765432';
  let total = 0;
  for (let i = 0; i < 17; i += 1) total += parseInt(first17.charAt(i), 10) * w[i];
  return m.charAt(total % 11);
}

function luhnValid(digits) {
  let total = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = parseInt(digits.charAt(i), 10);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    total += d;
    double = !double;
  }
  return total % 10 === 0;
}

function isValidDate(y, mo, d) {
  const date = new Date(y, mo - 1, d);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d;
}

/* ---------- CSV 解析（支持引号包裹） ---------- */

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1; } else { quoted = false; }
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/* ---------- 区划索引 ---------- */

const regions = JSON.parse(readFileSync(join(__dirname, 'data', 'regions.json'), 'utf8'));
const index = new Map();
for (const p of regions) {
  for (const c of p.cities) {
    for (const d of c.districts) {
      index.set(d.code, { province: p.name, city: c.name, district: d.name });
    }
  }
}

/* ---------- 主流程 ---------- */

const path = resolve(process.cwd(), fileArg);
const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
const rows = parseCsv(raw);
const header = rows.shift();

const stat = {
  total: 0, checked: 0,
  idBad: [], cardBad: [], phoneBad: [], addressBad: [], sexBad: [],
};

for (const row of rows) {
  if (!row.length || !row[0]) continue;
  stat.total += 1;
  if (stat.checked >= limit) continue;
  stat.checked += 1;

  const rec = Object.fromEntries(header.map((h, i) => [h, row[i] ?? '']));
  const id = rec['身份证号'];
  const where = `第 ${rec['序号']} 行`;

  // 1/2/3. 身份证
  if (!/^\d{17}[\dX]$/.test(id)) stat.idBad.push(`${where} 格式异常 ${id}`);
  else {
    if (gb11643Check(id.slice(0, 17)) !== id[17]) stat.idBad.push(`${where} 校验码错 ${id}`);
    const y = Number(id.slice(6, 10));
    const mo = Number(id.slice(10, 12));
    const d = Number(id.slice(12, 14));
    if (!isValidDate(y, mo, d)) stat.idBad.push(`${where} 出生日期非法 ${id}`);
    const expectBirth = rec['出生日期'];
    if (expectBirth !== `${id.slice(6, 10)}-${id.slice(10, 12)}-${id.slice(12, 14)}`) {
      stat.idBad.push(`${where} 出生日期与身份证不一致 ${expectBirth} vs ${id}`);
    }
    const addr = index.get(id.slice(0, 6));
    if (!addr) stat.addressBad.push(`${where} 地址码不存在 ${id.slice(0, 6)}`);
    else if (addr.province !== rec['省份'] || addr.city !== rec['城市'] || (addr.district && addr.district !== rec['区县'])) {
      stat.addressBad.push(`${where} 地址与区划码不匹配 ${id.slice(0, 6)} → ${addr.province}/${addr.city}/${addr.district}`);
    }
    const flag = Number(id[16]);
    if ((flag % 2 === 1) !== (rec['性别'] === '男')) stat.sexBad.push(`${where} 性别标志与性别列不一致 ${id} ${rec['性别']}`);
  }

  // 4. 银行卡
  const card = rec['银行卡号'];
  if (!/^62\d{14,17}$/.test(card) || !luhnValid(card)) stat.cardBad.push(`${where} 卡号 Luhn 失败 ${card}`);

  // 5. 手机号
  if (!/^1[3-9]\d{9}$/.test(rec['手机号'])) stat.phoneBad.push(`${where} 手机号异常 ${rec['手机号']}`);
}

const failList = [
  ['身份证', stat.idBad], ['区划码', stat.addressBad], ['性别标志', stat.sexBad],
  ['银行卡', stat.cardBad], ['手机号', stat.phoneBad],
];

console.log(`文件：${path}`);
console.log(`总行数 ${stat.total}，校验 ${stat.checked} 行`);
let failed = 0;
for (const [name, list] of failList) {
  failed += list.length;
  const mark = list.length === 0 ? '✔' : '✘';
  console.log(`${mark} ${name}：${list.length ? `${list.length} 处异常` : '全部通过'}`);
  list.slice(0, 5).forEach((msg) => console.log(`    - ${msg}`));
  if (list.length > 5) console.log(`    … 其余 ${list.length - 5} 处略`);
}

if (failed > 0) {
  console.error(`\n✘ 共 ${failed} 处异常`);
  process.exitCode = 1;
} else {
  console.log('\n✔ 所有校验项通过（GB 11643 校验码 / Luhn / 区划码 / 性别标志 / 手机号格式）');
}
