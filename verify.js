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
const REQUIRED_COLUMNS = [
  '序号', '姓名', '性别', '出生日期', '手机号', '邮箱', '省份', '城市', '区县',
  '详细地址', '身份证号', '银行卡号', '发卡行', '开户日期', '公司名称', '数据生成时间',
];
const PLACEHOLDER_CITY_NAMES = new Set(['市辖区', '县', '省直辖县级行政区划', '自治区直辖县级行政区划']);

function parseArgs(argv) {
  let file = null;
  let limit = Infinity;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--limit') {
      const value = argv[i + 1];
      if (value === undefined || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) {
        throw new Error('--limit 必须是正整数');
      }
      limit = Number(value);
      i += 1;
    } else if (token.startsWith('-')) {
      throw new Error(`未知选项：${token}`);
    } else if (file === null) {
      file = token;
    } else {
      throw new Error(`只能指定一个待校验文件，收到额外参数：${token}`);
    }
  }
  return { file: file ?? 'fake-data.csv', limit };
}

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
  if (quoted) throw new Error('CSV 存在未闭合的引号');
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

function main() {
  const { file: fileArg, limit } = parseArgs(process.argv.slice(2));
  const path = resolve(process.cwd(), fileArg);
  const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  const trimmed = raw.trimStart();
  if (!trimmed) throw new Error('CSV 文件为空');
  if (/^[\[{]/.test(trimmed)) throw new Error('verify.js 只支持 CSV，不能校验 JSON 输出');

  const rows = parseCsv(raw);
  const header = rows.shift();
  if (!header || header.length === 0) throw new Error('CSV 缺少表头');
  if (new Set(header).size !== header.length) throw new Error('CSV 表头包含重复列名');
  const missingColumns = REQUIRED_COLUMNS.filter((column) => !header.includes(column));
  if (missingColumns.length) throw new Error(`CSV 缺少必要列：${missingColumns.join(',')}`);

  const stat = {
    total: 0, checked: 0,
    idBad: [], cardBad: [], phoneBad: [], addressBad: [], sexBad: [],
  };

  for (const row of rows) {
    if (!row.length || row.every((cell) => cell.trim() === '')) continue;
    stat.total += 1;
    if (stat.checked >= limit) continue;
    if (row.length !== header.length) {
      throw new Error(`第 ${stat.total} 行列数异常：期望 ${header.length} 列，实际 ${row.length} 列`);
    }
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
      else if (PLACEHOLDER_CITY_NAMES.has(addr.city)) {
        stat.addressBad.push(`${where} 地址包含区划聚合名称 ${id.slice(0, 6)} → ${addr.province}/${addr.city}/${addr.district}`);
      } else if (addr.province !== rec['省份'] || addr.city !== rec['城市'] || (addr.district && addr.district !== rec['区县'])) {
        stat.addressBad.push(`${where} 地址与区划码不匹配 ${id.slice(0, 6)} → ${addr.province}/${addr.city}/${addr.district}`);
      }
      const flag = Number(id[16]);
      if (!['男', '女'].includes(rec['性别'])) stat.sexBad.push(`${where} 性别列异常 ${rec['性别']}`);
      else if ((flag % 2 === 1) !== (rec['性别'] === '男')) stat.sexBad.push(`${where} 性别标志与性别列不一致 ${id} ${rec['性别']}`);
    }

    // 4. 银行卡
    const card = rec['银行卡号'];
    if (!/^62\d{14,17}$/.test(card) || !luhnValid(card)) stat.cardBad.push(`${where} 卡号 Luhn 失败 ${card}`);

    // 5. 手机号
    if (!/^1[3-9]\d{9}$/.test(rec['手机号'])) stat.phoneBad.push(`${where} 手机号异常 ${rec['手机号']}`);
  }

  if (stat.total === 0) throw new Error('CSV 没有可校验的数据行');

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
}

try {
  main();
} catch (err) {
  console.error(`✘ 校验失败：${err.message}`);
  process.exitCode = 1;
}
