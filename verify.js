/**
 * verify.js —— 校验生成结果的“国标正确性”（CSV / JSON 双格式）
 *
 * 与 generate.js 使用相互独立的实现（不复用同一套函数），避免自证自洽。
 * 检查项：
 *   1. 身份证号 18 位、校验码符合 GB 11643、出生日期合法且与“出生日期”列一致
 *   2. 身份证前 6 位地址码在真实区划表中存在，且与“省份/城市/区县”列一致
 *   3. 身份证第 17 位性别标志与“性别”列一致（奇男偶女）
 *   4. 银行卡号为 62 开头、长度合法、Luhn 校验通过
 *   5. 手机号为 11 位且符合 1[3-9] 号段格式
 *   6. 出生日期 / 开户日期 / 数据生成时间格式合法，开户日期不早于出生后 18 年，
 *      数据生成时间不早于 2016-01-01（日期列曾被 NaN-NaN-NaN 整列漏过）
 *
 * 输入格式按内容判断：以 `[` 开头视为 JSON 对象数组，其他按 CSV 解析。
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
// 这些列必须以字符串出现：数字会丢前导零（手机号）或末位精度（身份证号、银行卡号）
const STRING_ONLY_COLUMNS = ['手机号', '身份证号', '银行卡号'];
// 加了 --unique 才查的列：查重需要额外内存，默认不付这个代价
// 邮箱池子最小，实测 2 万条量级就会撞（身份证 / 手机号 / 银行卡同期仍是 0），所以它必须在内
const UNIQUE_COLUMNS = ['身份证号', '手机号', '银行卡号', '邮箱'];

function startOfToday() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function parseArgs(argv) {
  let file = null;
  let limit = Infinity;
  let refDate = null;
  let refDateSource = null;
  let unique = false;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--limit') {
      const value = argv[i + 1];
      if (value === undefined || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) {
        throw new Error('--limit 必须是正整数');
      }
      limit = Number(value);
      i += 1;
    } else if (token === '--unique') {
      unique = true;
    } else if (token === '--refdate') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('-')) throw new Error('--refdate 缺少值');
      if (value === 'today') {
        refDate = startOfToday();
        refDateSource = 'today';
      } else if (value === 'auto') {
        refDate = 'auto';
        refDateSource = 'auto';
      } else {
        const ymd = parseYmd(value);
        if (!ymd) throw new Error(`--refdate 必须是合法日期 YYYY-MM-DD、today 或 auto，收到：${value}`);
        refDate = new Date(ymd.year, ymd.month - 1, ymd.day);
        refDateSource = 'value';
      }
      if (refDate !== 'auto' && refDate < new Date(2016, 0, 1)) throw new Error('--refdate 不能早于 2016-01-01');
      i += 1;
    } else if (token.startsWith('-')) {
      throw new Error(`未知选项：${token}`);
    } else if (file === null) {
      file = token;
    } else {
      throw new Error(`只能指定一个待校验文件，收到额外参数：${token}`);
    }
  }
  return { file: file ?? 'fake-data.csv', limit, refDate, refDateSource, unique };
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

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;

/** 解析 YYYY-MM-DD，日历不合法（如 2026-02-30）也返回 null */
function parseYmd(text) {
  const match = DATE_RE.exec(String(text).trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidDate(year, month, day)) return null;
  return { year, month, day };
}

/** 反序列化回 YYYY-MM-DD，仅用于报错文案 */
function formatYmd(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 反序列化回 YYYY-MM-DD HH:MM:SS，auto 基准带时分秒，文案不能只显示日期 */
function formatDateTime(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${formatYmd(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 解析 YYYY-MM-DD HH:MM:SS */
function parseDateTime(text) {
  const match = DATETIME_RE.exec(String(text).trim());
  if (!match) return null;
  const date = parseYmd(`${match[1]}-${match[2]}-${match[3]}`);
  if (!date) return null;
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (hour > 23 || minute > 59 || second > 59) return null;
  return new Date(date.year, date.month - 1, date.day, hour, minute, second);
}

/* ---------- 输入解析：CSV ---------- */

function parseCsv(text) {
  // 每行带上物理行号：报错文案是给人对着编辑器数的，必须与文件行号一致
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  const pushRow = () => {
    rows.push({ cells: row, line: rowLine });
    row = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1; } else { quoted = false; }
      } else {
        if (ch === '\n') line += 1;
        cell += ch;
      }
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') {
      row.push(cell);
      cell = '';
      pushRow();
      line += 1;
      rowLine = line;
    } else if (ch !== '\r') cell += ch;
  }
  if (cell.length || row.length) {
    row.push(cell);
    pushRow();
  }
  if (quoted) throw new Error('CSV 存在未闭合的引号');
  return rows;
}

function loadCsv(raw) {
  const rows = parseCsv(raw);
  const headerRow = rows.shift();
  const header = headerRow ? headerRow.cells : null;
  if (!header || header.length === 0) throw new Error('CSV 缺少表头');
  if (new Set(header).size !== header.length) throw new Error('CSV 表头包含重复列名');
  const missingColumns = REQUIRED_COLUMNS.filter((column) => !header.includes(column));
  if (missingColumns.length) throw new Error(`CSV 缺少必要列：${missingColumns.join(',')}`);
  const unknownColumns = header.filter((column) => !REQUIRED_COLUMNS.includes(column));
  if (unknownColumns.length) {
    const labels = unknownColumns.map((column) => (column === '' ? '(空列名)' : column));
    throw new Error(`CSV 含未知列：${labels.join(',')}（与 JSON 校验口径一致，不接受额外列）`);
  }

  const records = [];
  for (const { cells: row, line: lineNo } of rows) {
    if (!row.length || row.every((cell) => cell.trim() === '')) continue;
    if (row.length !== header.length) {
      throw new Error(`CSV 第 ${lineNo} 行列数异常：期望 ${header.length} 列，实际 ${row.length} 列`);
    }
    records.push(Object.fromEntries(header.map((h, i) => [h, row[i] ?? ''])));
  }
  return { kind: 'CSV', records };
}

/* ---------- 输入解析：JSON ---------- */

function loadJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`JSON 解析失败：${err.message}`);
  }
  if (!Array.isArray(data)) throw new Error('JSON 顶层必须是对象数组（单个对象无法逐条校验）');

  const records = data.map((item, index) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`JSON 第 ${index + 1} 个元素不是对象`);
    }
    return item;
  });

  for (const [index, record] of records.entries()) {
    const keys = Object.keys(record);
    const missing = REQUIRED_COLUMNS.filter((column) => !keys.includes(column));
    if (missing.length) throw new Error(`JSON 第 ${index + 1} 个对象缺少字段：${missing.join(',')}`);
    const extra = keys.filter((key) => !REQUIRED_COLUMNS.includes(key));
    if (extra.length) throw new Error(`JSON 第 ${index + 1} 个对象含未知字段：${extra.join(',')}`);
    for (const column of STRING_ONLY_COLUMNS) {
      if (typeof record[column] === 'number') {
        throw new Error(`JSON 第 ${index + 1} 个对象的「${column}」是数字，应以字符串保存（数字会丢前导零和末位精度）`);
      }
    }
  }
  return { kind: 'JSON', records };
}

/* ---------- 取值归一化：JSON 里的序号是数字，统一按字符串校验 ---------- */

const asText = (value) => (value === null || value === undefined ? '' : String(value));

function normalize(record) {
  return Object.fromEntries(REQUIRED_COLUMNS.map((column) => [column, asText(record[column])]));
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

/* ---------- 单条记录校验 ---------- */

function checkRecord(rec, stat, refDate = null) {
  const where = `第 ${rec['序号']} 行`;

  // 1/2/3. 身份证
  const id = rec['身份证号'];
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

  // 6. 日期列
  const birth = parseYmd(rec['出生日期']);
  if (!birth) stat.dateBad.push(`${where} 出生日期格式异常 ${rec['出生日期']}`);

  const open = parseYmd(rec['开户日期']);
  const openDate = open ? new Date(open.year, open.month - 1, open.day) : null;
  if (!open) stat.dateBad.push(`${where} 开户日期格式异常 ${rec['开户日期']}`);
  else {
    if (birth) {
      const earliestOpen = new Date(birth.year + 18, birth.month - 1, birth.day);
      if (openDate < earliestOpen) {
        stat.dateBad.push(`${where} 开户日期早于出生后 18 年 ${rec['出生日期']} → ${rec['开户日期']}`);
      }
    }
    if (refDate && openDate > refDate) {
      stat.dateBad.push(`${where} 开户日期晚于时间基准 ${rec['开户日期']} > ${formatYmd(refDate)}`);
    }
  }

  const generatedAt = parseDateTime(rec['数据生成时间']);
  if (!generatedAt) stat.dateBad.push(`${where} 数据生成时间格式异常 ${rec['数据生成时间']}`);
  else if (generatedAt < new Date(2016, 0, 1)) {
    stat.dateBad.push(`${where} 数据生成时间早于 2016-01-01 ${rec['数据生成时间']}`);
  } else if (refDate && generatedAt > refDate) {
    stat.dateBad.push(`${where} 数据生成时间晚于时间基准 ${rec['数据生成时间']} > ${formatYmd(refDate)}`);
  }
}

/* ---------- 唯一性（--unique 才启用） ---------- */

function checkUnique(rec, stat, seen) {
  for (const column of UNIQUE_COLUMNS) {
    const value = rec[column];
    if (!value) continue;
    const key = `${column}\u0000${value}`;
    const first = seen.get(key);
    if (first === undefined) {
      seen.set(key, rec['序号']);
    } else {
      stat.dupBad.push(`第 ${rec['序号']} 行 ${column} 与第 ${first} 行重复 ${value}`);
    }
  }
}

/* ---------- 主流程 ---------- */

function main() {
  const {
    file: fileArg, limit, refDate: refArg, refDateSource, unique,
  } = parseArgs(process.argv.slice(2));
  const path = resolve(process.cwd(), fileArg);
  const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  const trimmed = raw.trimStart();
  if (!trimmed) throw new Error('文件为空');

  const isJson = trimmed.startsWith('[') || trimmed.startsWith('{');
  const source = isJson ? loadJson(trimmed) : loadCsv(raw);
  if (source.records.length === 0) throw new Error(`${source.kind} 没有可校验的数据行`);

  let refDate = refArg;
  let refNote = '';
  let refText = '';
  if (refArg === 'auto') {
    // 从数据自身反推上界：生成器的 refdate 默认是"当天"，历史数据不该被今天判死
    let max = null;
    for (const record of source.records) {
      const at = parseDateTime(normalize(record)['数据生成时间']);
      if (at && (max === null || at > max)) max = at;
    }
    // 基准取最大时间戳本身，截到当天 00:00 会把那条记录自己判成越界
    refDate = max;
    refNote = max ? '（由数据里最大的生成时间反推）' : '（数据里没有合法的生成时间）';
    refText = max ? formatDateTime(max) : '';
  } else if (refDateSource === 'today') {
    refNote = '（今天）';
  }
  if (refDate && !refText) refText = formatYmd(refDate);

  const stat = {
    total: 0, checked: 0,
    idBad: [], cardBad: [], phoneBad: [], addressBad: [], sexBad: [], dateBad: [], dupBad: [],
  };
  const seen = unique ? new Map() : null;

  for (const record of source.records) {
    stat.total += 1;
    if (stat.checked >= limit) continue;
    stat.checked += 1;
    const normalized = normalize(record);
    checkRecord(normalized, stat, refDate);
    if (unique) checkUnique(normalized, stat, seen);
  }

  const failList = [
    ['身份证', stat.idBad], ['区划码', stat.addressBad], ['性别标志', stat.sexBad],
    ['银行卡', stat.cardBad], ['手机号', stat.phoneBad], ['日期列', stat.dateBad],
    ['唯一性', unique ? stat.dupBad : null],
  ];

  // 查重只覆盖实际校验过的行，把这层范围写出来，免得把"前 5000 行唯一"当成全文件结论
  const uniqueScope = limit === Infinity || stat.checked >= stat.total
    ? '全文件'
    : `前 ${stat.checked} 行，--limit ${limit}`;

  console.log(`文件：${path}`);
  console.log(`格式：${source.kind}`);
  console.log(`总行数 ${stat.total}，校验 ${stat.checked} 行`);
  console.log(refDate
    ? `时间基准 ${refText}${refNote}（校验日期列上界）`
    : `时间基准 未指定${refNote || '（跳过日期列上界校验，加 --refdate 2026-01-01 可启用）'}`);
  let failed = 0;
  for (const [name, list] of failList) {
    const scope = name === '唯一性' && list !== null ? `（范围：${uniqueScope}）` : '';
    if (list === null) {
      console.log(`- ${name}：跳过（加 --unique 启用身份证 / 手机号 / 银行卡 / 邮箱查重）`);
      continue;
    }
    failed += list.length;
    const mark = list.length === 0 ? '✔' : '✘';
    console.log(`${mark} ${name}：${list.length ? `${list.length} 处异常` : '全部通过'}${scope}`);
    list.slice(0, 5).forEach((msg) => console.log(`    - ${msg}`));
    if (list.length > 5) console.log(`    … 其余 ${list.length - 5} 处略`);
  }

  if (failed > 0) {
    console.error(`\n✘ 共 ${failed} 处异常`);
    process.exitCode = 1;
  } else {
    const extras = `${unique ? ' / 唯一性' : ''}`;
    console.log(`\n✔ 所有校验项通过（GB 11643 校验码 / Luhn / 区划码 / 性别标志 / 手机号格式 / 日期列格式${extras}）`);
  }
}

try {
  main();
} catch (err) {
  console.error(`✘ 校验失败：${err.message}`);
  process.exitCode = 1;
}
