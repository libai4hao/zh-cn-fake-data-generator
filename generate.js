/**
 * generate.js —— 中文测试数据生成器（Node 20.19+ / ESM）
 *
 * 组合来源：
 *   - 姓名语料来自 @faker-js/faker 10.6.0（zh_CN）；性别、行业词和邮箱域名使用项目内置词表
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
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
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
 * 4. 字段生成器与记录构造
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

/**
 * 模块入口入参校验。缺 refDate 时 old 实现会让 NaN 流进日期列，而校验器又不查这两列，
 * 结果是"脏数据 + 全部通过"，所以在入口就拦掉。
 */
function assertContextOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('makeContext 需要 options 对象：{ provinces, birthYearRange, refDate }');
  }
  if (!Array.isArray(options.provinces)) {
    throw new Error('makeContext 的 options.provinces 必须是字符串数组（空数组表示全部省级节点）');
  }
  const range = options.birthYearRange;
  if (!Array.isArray(range) || range.length !== 2 || !range.every((year) => Number.isInteger(year))) {
    throw new Error('makeContext 的 options.birthYearRange 必须是 [起始年, 结束年] 两项整数');
  }
  if (range[0] > range[1]) {
    throw new Error('makeContext 的 options.birthYearRange 起始年不能大于结束年');
  }
  if (options.refDate === undefined || options.refDate === null || options.refDate === '') {
    throw new Error('makeContext 的 options.refDate 必填（YYYY-MM-DD），缺省会生成 NaN 日期列');
  }
  return parseRefDate(options.refDate);
}

function makeContext(rng, regions, options) {
  const refDate = assertContextOptions(options);
  const provincePool = options.provinces.length
    ? regions.filter((p) => options.provinces.some((k) => p.name.includes(k)))
    : regions;
  if (!provincePool.length) throw new Error(`--province 未匹配到任何省份：${options.provinces.join(',')}`);

  return {
    rng,
    regions: provincePool,
    minYear: options.birthYearRange[0],
    maxYear: options.birthYearRange[1],
    refMs: refDate.getTime(),
  };
}

/**
 * 生成器之间的隐式依赖检查。FIELDS 顺序被改坏时给出可定位的报错，
 * 而不是让下游抛 Cannot read properties of undefined。
 */
function need(state, keys, name) {
  for (const key of keys) {
    if (state[key] === undefined) {
      throw new Error(`字段生成器 ${name} 依赖 state.${key}，请检查 FIELDS 中前置生成器是否存在及其顺序`);
    }
  }
}

/**
 * 字段生成器注册表。
 *
 * 契约：
 *   name      生成器名称，仅用于报错定位
 *   columns   该生成器负责写出的列，必须全部属于 COLUMNS，且不得与其他生成器重复
 *   generate  (ctx, state, record) => 该生成器负责的列
 *
 * state 用来在生成器之间传递中间值（区划节点、性别、生日 Date），不进输出；
 * record 是已生成的部分记录，便于后置字段读取前序结果。
 *
 * 执行顺序 = 随机数消耗顺序：调整 FIELDS 顺序会让固定种子的既有输出整体变化。
 * 新增字段时把生成器追加到数组末尾、再把列名插到 COLUMNS 的目标位置，
 * 就能在不打乱既有随机序列的前提下加列（只需重算一次快照）。
 */
const FIELDS = [
  {
    name: 'seq',
    columns: ['序号'],
    generate: (_ctx, state) => ({ 序号: state.seqNo }),
  },
  {
    name: 'region',
    columns: ['省份', '城市', '区县'],
    generate: (ctx, state) => {
      const prov = ctx.rng.pick(ctx.regions);
      if (!prov.cities.length) throw new Error(`区划数据缺少城市节点：${prov.name}`);
      const city = ctx.rng.pick(prov.cities);
      if (!city.districts.length) throw new Error(`区划数据缺少区县节点：${prov.name}/${city.name}`);
      const district = ctx.rng.pick(city.districts);
      Object.assign(state, { prov, city, district });
      return { 省份: prov.name, 城市: city.name, 区县: district.name };
    },
  },
  {
    name: 'identity',
    columns: ['姓名', '性别'],
    // 姓氏取常见姓氏表，名字取 faker zh_CN 语料并按性别选
    generate: (ctx, state) => {
      const sexRaw = ctx.rng.next() < 0.5 ? 'male' : 'female';
      const name = `${ctx.rng.pick(SURNAMES)}${fakerZH_CN.person.firstName(sexRaw)}`;
      state.sex = sexRaw === 'male' ? '男' : '女';
      return { 姓名: name, 性别: state.sex };
    },
  },
  {
    name: 'birthdate',
    columns: ['出生日期'],
    generate: (ctx, state) => {
      const startMs = new Date(ctx.minYear, 0, 1).getTime();
      const endMs = new Date(ctx.maxYear, 11, 31).getTime();
      state.birthday = ctx.rng.date(startMs, endMs);
      return { 出生日期: dash(state.birthday) };
    },
  },
  {
    name: 'idCard',
    columns: ['身份证号'],
    // 真实区划码 + 出生日期 + 顺序码(奇男偶女) + GB 11643 校验码
    generate: (ctx, state) => {
      need(state, ['district', 'sex', 'birthday'], 'idCard');
      const orderBase = ctx.rng.int(0, 499) * 2; // 偶数
      const order = pad(state.sex === '男' ? orderBase + 1 : orderBase, 3);
      const body = `${state.district.code}${ymd(state.birthday)}${order}`;
      return { 身份证号: body + idCheckCode(body) };
    },
  },
  {
    name: 'bankCard',
    columns: ['银行卡号', '发卡行'],
    // BIN + 随机位 + Luhn 校验位
    generate: (ctx) => {
      const bank = ctx.rng.pick(BANKS);
      const body = bank.bin + ctx.rng.digits(bank.len - bank.bin.length - 1);
      return { 银行卡号: body + luhnCheckDigit(body), 发卡行: bank.name };
    },
  },
  {
    name: 'mobile',
    columns: ['手机号'],
    generate: (ctx) => ({ 手机号: ctx.rng.pick(MOBILE_PREFIX) + ctx.rng.digits(8) }),
  },
  {
    name: 'address',
    columns: ['详细地址'],
    // 直辖市的省、市同名，拼地址时省去重复的城市名
    generate: (ctx, state) => {
      need(state, ['prov', 'city', 'district'], 'address');
      const { prov, city, district } = state;
      const streetNo = ctx.rng.int(1, 999);
      const street = ctx.rng.pick(STREETS);
      const building = ctx.rng.int(1, 12);
      const unit = ctx.rng.int(1, 4);
      const room = ctx.rng.int(1, 30);
      const label = city.name === prov.name ? `${prov.name}${district.name}` : `${prov.name}${city.name}${district.name}`;
      return { 详细地址: `${label}${street}${streetNo}号${building}栋${unit}单元${pad(room)}室` };
    },
  },
  {
    name: 'company',
    columns: ['公司名称'],
    generate: (ctx, state) => {
      need(state, ['city'], 'company');
      const industry = ctx.rng.pick(INDUSTRIES);
      const cityShort = state.city.name.replace(/(市|地区|盟|自治州|特别行政区)$/, '');
      return { 公司名称: `${cityShort}${industry}有限公司` };
    },
  },
  {
    name: 'openDate',
    columns: ['开户日期'],
    // 成年后 18~30 年，且不晚于时间基准
    generate: (ctx, state) => {
      need(state, ['birthday'], 'openDate');
      const { birthday } = state;
      const openStart = new Date(birthday.getFullYear() + 18, birthday.getMonth(), birthday.getDate()).getTime();
      const openEnd = Math.min(
        new Date(birthday.getFullYear() + 30, birthday.getMonth(), birthday.getDate()).getTime(),
        ctx.refMs
      );
      const openDate = openEnd > openStart ? ctx.rng.date(openStart, openEnd) : new Date(openEnd);
      return { 开户日期: dash(openDate) };
    },
  },
  {
    name: 'generatedAt',
    columns: ['数据生成时间'],
    generate: (ctx) => ({ 数据生成时间: dt(ctx.rng.date(new Date(2016, 0, 1).getTime(), ctx.refMs)) }),
  },
  {
    name: 'email',
    columns: ['邮箱'],
    generate: (ctx) => ({ 邮箱: `user${ctx.rng.digits(6)}@${ctx.rng.pick(EMAIL_PROVIDERS)}` }),
  },
];

/** 启动时自检：COLUMNS、FIELDS 声明必须一一对应，避免加字段时漏改一处而静默产出空列 */
function assertFieldCoverage() {
  const declared = new Map();
  for (const field of FIELDS) {
    if (!Array.isArray(field.columns) || field.columns.length === 0) {
      throw new Error(`字段生成器 ${field.name} 未声明 columns`);
    }
    for (const column of field.columns) {
      if (!COLUMNS.includes(column)) throw new Error(`字段生成器 ${field.name} 声明了输出列之外的列：${column}`);
      if (declared.has(column)) throw new Error(`输出列被重复声明：${column}（${declared.get(column)} / ${field.name}）`);
      declared.set(column, field.name);
    }
  }
  const missing = COLUMNS.filter((column) => !declared.has(column));
  if (missing.length) throw new Error(`以下输出列没有生成器负责：${missing.join(',')}`);
}

function buildRecord(ctx, seqNo) {
  const state = { seqNo };
  const record = {};
  for (const field of FIELDS) {
    Object.assign(record, field.generate(ctx, state, record));
  }

  const ordered = {};
  for (const column of COLUMNS) ordered[column] = record[column];
  return ordered;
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
  provinces: [], // 例：["上海", "江苏"]，空数组 = 中国大陆 31 个省级节点
  refDate: null, // 时间基准（默认取运行当天 00:00），固定后才能保证跨天也可复现
};

const OPTION_ALIASES = {
  n: 'count', s: 'seed', o: 'out', f: 'format', c: 'config',
  count: 'count', seed: 'seed', out: 'out', format: 'format', config: 'config',
  bom: 'bom', province: 'province', 'birth-from': 'birth-from', 'birth-to': 'birth-to', refdate: 'refdate',
};
const NUMERIC_OPTIONS = new Set(['count', 'seed', 'birth-from', 'birth-to']);

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('-')) throw new Error(`无法识别的参数：${token}`);

    const raw = token.replace(/^-+/, '');
    const eqIndex = raw.indexOf('=');
    const key = eqIndex === -1 ? raw : raw.slice(0, eqIndex);
    const alias = OPTION_ALIASES[key];
    if (!alias) throw new Error(`未知选项：${token}`);

    let value = eqIndex === -1 ? undefined : raw.slice(eqIndex + 1);
    if (alias === 'bom') {
      if (value === undefined) {
        const nextToken = argv[i + 1];
        if (nextToken !== undefined && /^(true|false)$/i.test(nextToken)) {
          value = nextToken;
          i += 1;
        } else {
          value = 'true';
        }
      }
    } else if (value === undefined) {
      const nextToken = argv[i + 1];
      if (nextToken === undefined) throw new Error(`${token} 缺少值`);
      if (nextToken.startsWith('-') && !(NUMERIC_OPTIONS.has(alias) && /^-\d+(?:\.\d+)?$/.test(nextToken))) {
        throw new Error(`${token} 缺少值`);
      }
      value = nextToken;
      i += 1;
    }

    if (value === '') throw new Error(`${token} 缺少值`);
    args[alias] = value;
  }
  return args;
}

function parseRefDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (!match) throw new Error(`refDate 必须是 YYYY-MM-DD 格式，收到：${value}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    throw new Error(`refDate 不是合法日期：${value}`);
  }
  return date;
}

/**
 * 配置形状校验。必须在 CLI 覆盖之前执行：CLI 会按数组下标写 birthYearRange，
 * 若配置文件里是字符串或 null，下标写入会先抛裸 TypeError，把原本写好的中文提示顶掉。
 */
function assertConfigShape(source, cfg) {
  if (!Array.isArray(cfg.birthYearRange) || cfg.birthYearRange.length !== 2) {
    throw new Error(`${source} birthYearRange 必须是 [起始年, 结束年] 两项数组，例如 [1990, 2000]`);
  }
  if (!Array.isArray(cfg.provinces) || cfg.provinces.some((province) => typeof province !== 'string' || !province.trim())) {
    throw new Error(`${source} provinces 必须是非空字符串组成的数组，例如 ["上海","江苏"]`);
  }
}

function loadConfig(argv) {
  const args = parseArgs(argv);
  const cfg = {
    ...DEFAULT_CONFIG,
    birthYearRange: [...DEFAULT_CONFIG.birthYearRange],
    provinces: [...DEFAULT_CONFIG.provinces],
  };

  if (args.config !== undefined) {
    const cfgPath = resolve(__dirname, String(args.config));
    if (!existsSync(cfgPath)) throw new Error(`配置文件不存在：${cfgPath}`);
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(cfgPath, 'utf8'));
    } catch (err) {
      throw new Error(`配置文件不是合法 JSON：${cfgPath}（${err.message}）`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('配置文件顶层必须是 JSON 对象');
    }
    Object.assign(cfg, parsed);
    assertConfigShape(`配置文件 ${cfgPath}`, cfg);
  }

  if (args.count !== undefined) cfg.count = Number(args.count);
  if (args.seed !== undefined) cfg.seed = Number(args.seed);
  if (args.out !== undefined) cfg.out = String(args.out);
  if (args.format !== undefined) cfg.format = String(args.format).toLowerCase();
  if (args.bom !== undefined) {
    const value = String(args.bom).toLowerCase();
    if (!['true', 'false'].includes(value)) throw new Error('--bom 仅支持 true / false');
    cfg.bom = value === 'true';
  }
  if (args.province !== undefined) {
    cfg.provinces = String(args.province).split(/[,，、]+/).map((value) => value.trim()).filter(Boolean);
    if (!cfg.provinces.length) throw new Error('--province 至少需要一个省份名称');
  }
  // 整体赋值而不是下标写入：任何形状问题都只会走到下面的校验分支，不会抛裸 TypeError
  if (args['birth-from'] !== undefined) {
    cfg.birthYearRange = [Number(args['birth-from']), cfg.birthYearRange[1]];
  }
  if (args['birth-to'] !== undefined) {
    cfg.birthYearRange = [cfg.birthYearRange[0], Number(args['birth-to'])];
  }
  if (args.refdate !== undefined) cfg.refDate = String(args.refdate);

  if (!Number.isSafeInteger(cfg.count) || cfg.count < 1) {
    throw new Error(`--count 必须是正整数，收到：${cfg.count}`);
  }
  if (cfg.seed !== null && (!Number.isSafeInteger(cfg.seed) || cfg.seed < 0)) {
    throw new Error(`--seed 必须是非负整数或 null，收到：${cfg.seed}`);
  }
  if (typeof cfg.out !== 'string' || !cfg.out.trim()) throw new Error('--out 必须是非空路径');
  cfg.format = String(cfg.format).toLowerCase();
  if (!['csv', 'json'].includes(cfg.format)) throw new Error(`--format 仅支持 csv / json，收到：${cfg.format}`);
  if (typeof cfg.bom !== 'boolean') throw new Error('--bom 仅支持 true / false');
  if (!Array.isArray(cfg.provinces) || cfg.provinces.some((p) => typeof p !== 'string' || !p.trim())) {
    throw new Error('provinces 配置必须是非空字符串组成的数组');
  }
  cfg.provinces = cfg.provinces.map((province) => province.trim());
  if (!Array.isArray(cfg.birthYearRange) || cfg.birthYearRange.length !== 2) {
    throw new Error('birthYearRange 配置必须是 [起始年, 结束年]');
  }
  const [minYear, maxYear] = cfg.birthYearRange;
  if (!Number.isInteger(minYear) || !Number.isInteger(maxYear) || minYear < 1000 || maxYear > 9999) {
    throw new Error('出生年份必须是 1000 到 9999 之间的整数');
  }
  if (minYear > maxYear) throw new Error('出生年份起始值不能大于结束值');

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const refDate = cfg.refDate === null ? today : parseRefDate(cfg.refDate);
  if (refDate < new Date(2016, 0, 1)) throw new Error('refDate 不能早于 2016-01-01');
  if (refDate < new Date(maxYear + 18, 11, 31)) {
    throw new Error('refDate 不能早于出生年份区间结束年份加 18 年后的 12 月 31 日');
  }
  cfg.refDate = dash(refDate);
  return cfg;
}

/* ------------------------------------------------------------------ *
 * 6. 输出（流式，支持百万级）
 * ------------------------------------------------------------------ */

function csvCell(value) {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function* outputChunks(ctx, cfg) {
  if (cfg.format === 'csv') {
    if (cfg.bom) yield '\uFEFF';
    yield COLUMNS.map(csvCell).join(',') + '\n';
  } else {
    yield '[\n';
  }

  for (let i = 1; i <= cfg.count; i += 1) {
    const row = buildRecord(ctx, i); // 已按 COLUMNS 排序
    if (cfg.format === 'csv') {
      yield COLUMNS.map((column) => csvCell(row[column])).join(',') + '\n';
    } else {
      yield (i > 1 ? ',\n' : '') + JSON.stringify(row);
    }
    if (i % 10000 === 0) process.stderr.write(`\r已生成 ${i}/${cfg.count}`);
  }

  if (cfg.format === 'json') yield '\n]\n';
}

async function writeOutput(outPath, ctx, cfg) {
  const tempPath = join(dirname(outPath), `.${basename(outPath)}.tmp-${process.pid}-${Date.now()}`);
  try {
    await pipeline(
      Readable.from(outputChunks(ctx, cfg), { objectMode: false }),
      createWriteStream(tempPath, { encoding: 'utf8' }),
    );
    await rename(tempPath, outPath);
  } catch (err) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * 生成入口。参数与 CLI 一致，可显式传入，便于在脚本里复用（不会读取调用方的 process.argv）。
 */
async function run(argv = process.argv.slice(2)) {
  assertFieldCoverage();
  const cfg = loadConfig(argv);

  const regions = JSON.parse(readFileSync(join(__dirname, 'data', 'regions.json'), 'utf8'));
  const seed = cfg.seed ?? Math.floor(Math.random() * 1e9);
  fakerZH_CN.seed(seed);
  const rng = createRng(seed);
  const ctx = makeContext(rng, regions, cfg);

  const outPath = resolve(process.cwd(), cfg.out);
  const startedAt = Date.now();
  await writeOutput(outPath, ctx, cfg);

  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(2);
  process.stderr.write(`\r${' '.repeat(24)}\r`);
  console.log(`✔ 已生成 ${cfg.count} 条 → ${outPath}`);
  console.log(`  seed=${seed}  用时 ${elapsed}s  字段：${COLUMNS.join(' / ')}`);
}

/**
 * 判断当前模块是否被直接执行（node generate.js），而不是被 import。
 * 不用 import.meta.main：它在 Node 22.13 / 23.5 上还不存在，而本项目的支持范围包含这些版本。
 */
function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  const normalize = (p) => {
    const resolved = resolve(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return normalize(entry) === normalize(fileURLToPath(import.meta.url));
}

export {
  COLUMNS,
  FIELDS,
  assertFieldCoverage,
  buildRecord,
  createRng,
  loadConfig,
  makeContext,
  outputChunks,
  run,
};

if (isDirectRun()) {
  run().catch((err) => {
    console.error(`✘ 生成失败：${err.message}`);
    process.exitCode = 1;
  });
}
