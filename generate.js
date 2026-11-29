/**
 * generate.js —— 中文测试数据生成器（Node 18+ / ESM）
 *
 * 组合来源：
 *   - 姓名、性别、公司行业词、邮箱域名等“语料”来自 @faker-js/faker 8.3.1（zh_CN 语料）
 *   - 身份证号：GB 11643 校验码（ISO 7064:1983 MOD 11-2），地址码取真实行政区划
 *   - 银行卡号：62 开头国内 BIN + Luhn 校验位
 *   - 手机号：真实运营商号段
 *   - 省/市/区：data/regions.json（由 build-regions.mjs 从权威区划数据生成）
 *
 * 用法：
 *   node generate.js                          # 默认 100 条
 *   node generate.js -n 1000 --seed 42        # 1000 条，固定种子（可复现）
 *   node generate.js -n 100000 -o big.csv     # 10 万条
 *   node generate.js --config config.json     # 读取配置文件
 *   node generate.js --format json -o out.json
 */
import { createWriteStream, readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakerZH_CN } from '@faker-js/faker';

const __dirname = dirname(fileURLToPath(import.meta.url));

/* ------------------------------------------------------------------ *
 * 1. 静态数据
 * ------------------------------------------------------------------ */

// 银行卡 BIN（可自行增删；只保证 Luhn 校验通过，不保证与真实卡 BIN 完全一致）
const BANKS = [
  { name: '中国工商银行', bin: '622202', len: 19 },
  { name: '中国农业银行', bin: '622848', len: 19 },
  { name: '中国银行', bin: '621661', len: 19 },
  { name: '中国建设银行', bin: '622700', len: 19 },
  { name: '交通银行', bin: '622262', len: 19 },
  { name: '中国邮政储蓄银行', bin: '621799', len: 19 },
  { name: '招商银行', bin: '622588', len: 16 },
  { name: '上海浦东发展银行', bin: '622521', len: 16 },
  { name: '光大银行', bin: '622666', len: 16 },
  { name: '广发银行', bin: '622568', len: 16 },
  { name: '华夏银行', bin: '622630', len: 16 },
  { name: '中国民生银行', bin: '622622', len: 16 },
  { name: '中信银行', bin: '622690', len: 16 },
  { name: '平安银行', bin: '622155', len: 16 },
  { name: '兴业银行', bin: '622909', len: 16 },
];

// 手机号真实号段（移动/联通/电信 + 部分虚拟运营商）
const MOBILE_PREFIX = [
  '130', '131', '132', '133', '134', '135', '136', '137', '138', '139',
  '145', '146', '147', '148', '149', '150', '151', '152', '153', '155',
  '156', '157', '158', '159', '162', '165', '166', '167', '170', '171',
  '172', '173', '175', '176', '177', '178', '180', '181', '182', '183',
  '184', '185', '186', '187', '188', '189', '191', '192', '193', '195',
  '196', '197', '198', '199',
];

// 常见姓氏（按全国人口比例近似加权：高频姓重复出现）
const SURNAMES = [
  '王', '王', '王', '李', '李', '李', '张', '张', '张', '刘', '刘', '刘', '陈', '陈', '杨', '杨', '黄', '黄',
  '赵', '吴', '周', '徐', '孙', '马', '朱', '胡', '郭', '何', '高', '林', '罗', '郑', '梁', '谢', '宋', '唐',
  '许', '韩', '冯', '邓', '曹', '彭', '曾', '萧', '田', '董', '袁', '潘', '于', '蒋', '蔡', '余', '杜', '叶',
  '程', '苏', '魏', '吕', '丁', '任', '沈', '姚', '卢', '姜', '崔', '钟', '谭', '陆', '汪', '范', '金', '石',
  '廖', '贾', '夏', '韦', '傅', '方', '白', '邹', '孟', '熊', '秦', '邱', '江', '尹', '薛', '闫', '段', '雷',
  '侯', '龙', '史', '陶', '黎', '贺', '顾', '毛', '郝', '龚', '邵', '万', '钱', '严', '覃', '武', '戴', '莫',
  '孔', '向', '汤', '常',
];

const EMAIL_PROVIDERS = ['qq.com', '163.com', '126.com', 'sina.com', 'foxmail.com', 'outlook.com', 'icloud.com'];

const STREETS = [
  '中山路', '人民路', '建设路', '解放路', '新华路', '长江路', '黄河路', '文化路',
  '幸福路', '光明路', '复兴路', '迎宾大道', '学府路', '科技路', '工业路', '朝阳路',
  '和平路', '南京路', '北京路', '香港路', '民主路', '青年路', '滨江路', '花园路',
  '东风路', '胜利路', '广场路', '环城路', '振兴路', '迎宾路',
];

const INDUSTRIES = [
  '科技', '信息技术', '网络科技', '电子商务', '贸易', '实业', '物流', '供应链管理',
  '餐饮管理', '文化传媒', '建筑工程', '医疗器械', '生物科技', '新能源', '环保科技', '人力资源',
];

// GB 11643 加权因子与校验码映射
const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECK_CODES = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];

/* ------------------------------------------------------------------ *
 * 2. 随机源（与 faker.seed 同源，保证可复现）
 * ------------------------------------------------------------------ */

function createRng(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => Math.floor(next() * (max - min + 1)) + min,
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    digits: (n) => Array.from({ length: n }, () => Math.floor(next() * 10)).join(''),
    date: (startMs, endMs) => new Date(startMs + Math.floor(next() * (endMs - startMs))),
  };
}

/* ------------------------------------------------------------------ *
 * 3. 校验码算法
 * ------------------------------------------------------------------ */

/** 身份证校验码（GB 11643-1999，ISO 7064:1983 MOD 11-2） */
function idCheckCode(first17) {
  let sum = 0;
  for (let i = 0; i < 17; i += 1) sum += Number(first17[i]) * ID_WEIGHTS[i];
  return ID_CHECK_CODES[sum % 11];
}

/** Luhn 校验位（mod 10） */
function luhnCheckDigit(digitsWithoutCheck) {
  let sum = 0;
  const reversed = [...digitsWithoutCheck].reverse();
  for (let i = 0; i < reversed.length; i += 1) {
    let d = Number(reversed[i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return String((10 - (sum % 10)) % 10);
}

/* ------------------------------------------------------------------ *
 * 4. 表单行生成
 * ------------------------------------------------------------------ */

const pad = (n, w = 2) => String(n).padStart(w, '0');

// 输出列顺序（也是 CSV 表头）
const COLUMNS = [
  '序号', '姓名', '性别', '出生日期', '手机号', '邮箱', '省份', '城市', '区县',
  '详细地址', '身份证号', '银行卡号', '发卡行', '开户日期', '公司名称', '数据生成时间',
];
const ymd = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
const dash = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dt = (d) => `${dash(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

function makeContext(rng, regions, options) {
  const provincePool = options.provinces.length
    ? regions.filter((p) => options.provinces.some((k) => p.name.includes(k)))
    : regions;
  if (!provincePool.length) throw new Error(`--province 未匹配到任何省份：${options.provinces.join(',')}`);

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const refDate = options.refDate ? new Date(options.refDate) : today;
  if (Number.isNaN(refDate.getTime())) throw new Error(`refDate 不是合法日期：${options.refDate}`);

  return {
    rng,
    regions: provincePool,
    minYear: options.birthYearRange[0],
    maxYear: options.birthYearRange[1],
    refMs: refDate.getTime(),
  };
}

function buildRecord(ctx, seqNo) {
  const { rng } = ctx;

  // 行政区划
  const prov = rng.pick(ctx.regions);
  const city = rng.pick(prov.cities.length ? prov.cities : [{ code: prov.code, name: prov.name, districts: [] }]);
  const district = city.districts.length ? rng.pick(city.districts) : { code: `${city.code}00`, name: '' };

  // 性别 + 姓名（姓氏取常见姓氏表，名字取 faker zh_CN 语料并按性别选）
  const sexRaw = rng.next() < 0.5 ? 'male' : 'female';
  const sex = sexRaw === 'male' ? '男' : '女';
  const name = `${rng.pick(SURNAMES)}${fakerZH_CN.person.firstName(sexRaw)}`;

  // 出生日期
  const startMs = new Date(ctx.minYear, 0, 1).getTime();
  const endMs = new Date(ctx.maxYear, 11, 31).getTime();
  const birthday = rng.date(startMs, endMs);

  // 身份证：真实区划码 + 出生日期 + 顺序码(奇男偶女) + 校验码
  const orderBase = rng.int(0, 499) * 2; // 偶数
  const order = pad(sex === '男' ? orderBase + 1 : orderBase, 3);
  const idBody = `${district.code}${ymd(birthday)}${order}`;
  const idCard = idBody + idCheckCode(idBody);

  // 银行卡：BIN + 随机位 + Luhn 校验位
  const bank = rng.pick(BANKS);
  const body = bank.bin + rng.digits(bank.len - bank.bin.length - 1);
  const bankCard = body + luhnCheckDigit(body);

  // 手机号
  const phone = rng.pick(MOBILE_PREFIX) + rng.digits(8);

  // 地址（直辖市的省、市同名，拼地址时省去重复的城市名）
  const streetNo = rng.int(1, 999);
  const regionLabel = city.name === prov.name ? `${prov.name}${district.name}` : `${prov.name}${city.name}${district.name}`;
  const detail = `${regionLabel}${rng.pick(STREETS)}${streetNo}号${rng.int(1, 12)}栋${rng.int(1, 4)}单元${pad(rng.int(1, 30))}室`;

  // 公司
  const cityShort = city.name.replace(/(市|地区|盟|自治州|特别行政区)$/, '');
  const company = `${cityShort}${rng.pick(INDUSTRIES)}有限公司`;

  // 日期：开户日期（成年后 18~30 年，不晚于今天）、注册时间
  const openStart = new Date(birthday.getFullYear() + 18, birthday.getMonth(), birthday.getDate()).getTime();
  const openEnd = Math.min(
    new Date(birthday.getFullYear() + 30, birthday.getMonth(), birthday.getDate()).getTime(),
    ctx.refMs
  );
  const openDate = openEnd > openStart ? rng.date(openStart, openEnd) : new Date(openEnd);
  const signupAt = rng.date(new Date(2016, 0, 1).getTime(), ctx.refMs);

  // 邮箱
  const localPart = `user${rng.digits(6)}`;
  const email = `${localPart}@${rng.pick(EMAIL_PROVIDERS)}`;

  return {
    序号: seqNo,
    姓名: name,
    性别: sex,
    出生日期: dash(birthday),
    手机号: phone,
    邮箱: email,
    省份: prov.name,
    城市: city.name,
    区县: district.name,
    详细地址: detail,
    身份证号: idCard,
    银行卡号: bankCard,
    发卡行: bank.name,
    开户日期: dash(openDate),
    公司名称: company,
    数据生成时间: dt(signupAt),
  };
}

/* ------------------------------------------------------------------ *
 * 5. 参数与配置
 * ------------------------------------------------------------------ */

const DEFAULT_CONFIG = {
  count: 100,
  seed: null, // null = 随机种子
  out: 'fake-data.csv',
  format: 'csv',
  bom: true,
  birthYearRange: [1960, 2005],
  provinces: [], // 例：["上海", "江苏"]，空数组 = 全国
  refDate: null, // 时间基准（默认取运行当天 00:00），固定后才能保证跨天也可复现
};

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('-')) continue;
    const key = token.replace(/^-+/, '');
    const alias = { n: 'count', s: 'seed', o: 'out', f: 'format', c: 'config' }[key] || key;
    const nextToken = argv[i + 1];
    if (nextToken === undefined || nextToken.startsWith('-')) {
      args[alias] = true;
    } else {
      args[alias] = nextToken;
      i += 1;
    }
  }
  return args;
}

function loadConfig(argv) {
  const args = parseArgs(argv);
  const cfg = { ...DEFAULT_CONFIG };

  if (args.config) {
    const cfgPath = resolve(__dirname, String(args.config));
    if (!existsSync(cfgPath)) throw new Error(`配置文件不存在：${cfgPath}`);
    Object.assign(cfg, JSON.parse(readFileSync(cfgPath, 'utf8')));
  }

  if (args.count !== undefined) cfg.count = Number(args.count);
  if (args.seed !== undefined) cfg.seed = Number(args.seed);
  if (args.out !== undefined) cfg.out = String(args.out);
  if (args.format !== undefined) cfg.format = String(args.format).toLowerCase();
  if (args.bom !== undefined) cfg.bom = String(args.bom) !== 'false';
  if (args.province !== undefined) cfg.provinces = String(args.province).split(/[,，、\s]+/).filter(Boolean);
  if (args['birth-from'] !== undefined) cfg.birthYearRange[0] = Number(args['birth-from']);
  if (args['birth-to'] !== undefined) cfg.birthYearRange[1] = Number(args['birth-to']);
  if (args.refdate !== undefined) cfg.refDate = String(args.refdate);

  if (!Number.isInteger(cfg.count) || cfg.count < 1) throw new Error(`--count 必须是正整数，收到：${cfg.count}`);
  if (!['csv', 'json'].includes(cfg.format)) throw new Error(`--format 仅支持 csv / json，收到：${cfg.format}`);
  if (!Array.isArray(cfg.provinces)) throw new Error('provinces 配置必须是数组');
  if (!Array.isArray(cfg.birthYearRange) || cfg.birthYearRange.length !== 2) {
    throw new Error('birthYearRange 配置必须是 [起始年, 结束年]');
  }
  return cfg;
}

/* ------------------------------------------------------------------ *
 * 6. 输出（流式，支持百万级）
 * ------------------------------------------------------------------ */

function csvCell(value) {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function writeStream(stream, text) {
  if (!stream.write(text)) {
    await new Promise((res) => stream.once('drain', res));
  }
}

async function main() {
  const cfg = loadConfig(process.argv.slice(2));

  const regions = JSON.parse(readFileSync(join(__dirname, 'data', 'regions.json'), 'utf8'));
  const seed = cfg.seed ?? Math.floor(Math.random() * 1e9);
  fakerZH_CN.seed(seed);
  const rng = createRng(seed);
  const ctx = makeContext(rng, regions, cfg);
  const columns = COLUMNS;
  const headers = columns;

  const outPath = resolve(process.cwd(), cfg.out);
  const stream = createWriteStream(outPath, { encoding: 'utf8' });
  const startedAt = Date.now();

  try {
    if (cfg.format === 'csv') {
      if (cfg.bom) await writeStream(stream, '\uFEFF'); // Excel 打开中文不乱码
      await writeStream(stream, headers.map(csvCell).join(',') + '\n');
    } else {
      await writeStream(stream, '[\n');
    }

    for (let i = 1; i <= cfg.count; i += 1) {
      const row = buildRecord(ctx, i);
      if (cfg.format === 'csv') {
        await writeStream(stream, columns.map((c) => csvCell(row[c])).join(',') + '\n');
      } else {
        await writeStream(stream, (i > 1 ? ',\n' : '') + JSON.stringify(row));
      }
      if (i % 10000 === 0) process.stderr.write(`\r已生成 ${i}/${cfg.count}`);
    }

    if (cfg.format === 'json') await writeStream(stream, '\n]\n');
  } finally {
    await new Promise((res) => stream.end(res));
  }

  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(2);
  process.stderr.write(`\r${' '.repeat(24)}\r`);
  console.log(`✔ 已生成 ${cfg.count} 条 → ${outPath}`);
  console.log(`  seed=${seed}  用时 ${elapsed}s  字段：${columns.join(' / ')}`);
}

main().catch((err) => {
  console.error(`✘ 生成失败：${err.message}`);
  process.exitCode = 1;
});
