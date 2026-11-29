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

const regions = raw.map((prov) => ({
  code: prov.code,
  name: prov.name,
  cities: (prov.children || []).map((city) => {
    // 直辖市的市级节点名为“市辖区”，用省名替换，避免出现“市辖区”这种假地名
    const cityName = city.name === '市辖区' ? prov.name : city.name;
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
console.log(`regions.json 已生成：${provinces} 省 / ${cities} 市 / ${districts} 区县`);
console.log(`输出：${OUT}（${(readFileSync(OUT).length / 1024).toFixed(0)} KB）`);
