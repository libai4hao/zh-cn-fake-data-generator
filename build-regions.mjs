/**
 * build-regions.mjs
 * 从 china-division 数据集抽取“省-市-区县”三级行政区划（含真实 6 位行政代码），
 * 输出为项目内的 data/regions.json，供 generate.js 使用。
 *
 * 用法（仅首次或需要更新区划时需要跑一次）：
 *   npm i -D china-division
 *   node build-regions.mjs
 *   npm uninstall china-division
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, 'node_modules', 'china-division', 'dist', 'pcas-code.json');
const OUT_DIR = join(__dirname, 'data');
const OUT = join(OUT_DIR, 'regions.json');

const raw = JSON.parse(readFileSync(SRC, 'utf8'));
const AGGREGATE_CITY_NAMES = new Set(['市辖区', '县', '省直辖县级行政区划', '自治区直辖县级行政区划']);

const regions = raw.map((prov) => ({
  code: prov.code,
  name: prov.name,
  cities: (prov.children || []).map((city) => {
    // 聚合节点不是真实城市名，统一显示为所属省名，保留原有区划代码。
    const cityName = AGGREGATE_CITY_NAMES.has(city.name) ? prov.name : city.name;
    return {
      code: city.code,
      name: cityName,
      districts: (city.children || []).map((d) => ({ code: d.code, name: d.name })),
    };
  }),
}));

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(OUT, JSON.stringify(regions), 'utf8');

const provinces = regions.length;
const cities = regions.reduce((s, p) => s + p.cities.length, 0);
const districts = regions.reduce((s, p) => s + p.cities.reduce((t, c) => t + c.districts.length, 0), 0);

// 来源版本随数据一起落盘：下次重建换了 china-division 版本时，文档里的版本号会对不上，测试会红
let sourceVersion = null;
try {
  sourceVersion = JSON.parse(readFileSync(join(__dirname, 'node_modules', 'china-division', 'package.json'), 'utf8')).version;
} catch {
  sourceVersion = null;
}
writeFileSync(
  join(OUT_DIR, 'regions.meta.json'),
  `${JSON.stringify({
    source: 'china-division',
    sourceVersion,
    generatedAt: new Date().toISOString(),
    counts: { provinces, cities, districts },
  }, null, 2)}\n`,
  'utf8',
);

console.log(`regions.json 已生成：${provinces} 省 / ${cities} 市 / ${districts} 区县`);
console.log(`来源版本：${sourceVersion ?? '未知（node_modules 里没有 china-division）'}`);
console.log(`输出：${OUT}（${(readFileSync(OUT).length / 1024).toFixed(0)} KB）`);
