import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const regions = JSON.parse(readFileSync(join(ROOT, 'data', 'regions.json'), 'utf8'));
const meta = JSON.parse(readFileSync(join(ROOT, 'data', 'regions.meta.json'), 'utf8'));
const placeholderCityNames = new Set(['市辖区', '县', '省直辖县级行政区划', '自治区直辖县级行政区划']);

test('region meta records the same node counts as regions.json', () => {
  const counts = {
    provinces: regions.length,
    cities: regions.reduce((sum, p) => sum + p.cities.length, 0),
    districts: regions.reduce((sum, p) => sum + p.cities.reduce((t, c) => t + c.districts.length, 0), 0),
  };
  assert.deepEqual(meta.counts, counts, 'data/regions.meta.json 的节点数与 regions.json 不一致，重新跑一次 node build-regions.mjs');
  assert.equal(meta.source, 'china-division');
});

test('region data contains no aggregate placeholder city names', () => {
  const placeholders = [];
  for (const province of regions) {
    for (const city of province.cities) {
      if (placeholderCityNames.has(city.name)) placeholders.push(`${province.name}/${city.name}`);
    }
  }
  assert.deepEqual(placeholders, []);
});

test('aggregate city nodes use the province display name without changing codes', () => {
  const aggregateCodes = new Map([
    ['4190', '河南省'],
    ['4290', '湖北省'],
    ['4690', '海南省'],
    ['5002', '重庆市'],
    ['6590', '新疆维吾尔自治区'],
  ]);
  for (const province of regions) {
    for (const city of province.cities) {
      if (aggregateCodes.has(city.code)) assert.equal(city.name, aggregateCodes.get(city.code));
    }
  }
});

test('region codes are unique and preserve hierarchy prefixes', () => {
  const provinceCodes = new Set();
  const cityCodes = new Set();
  const districtCodes = new Set();

  for (const province of regions) {
    assert.match(province.code, /^\d{2}$/);
    assert.equal(provinceCodes.has(province.code), false, `duplicate province code ${province.code}`);
    provinceCodes.add(province.code);
    assert.ok(province.name);
    assert.ok(province.cities.length > 0);

    for (const city of province.cities) {
      assert.match(city.code, /^\d{4}$/);
      assert.equal(city.code.startsWith(province.code), true, `${city.code} does not start with ${province.code}`);
      assert.equal(cityCodes.has(city.code), false, `duplicate city code ${city.code}`);
      cityCodes.add(city.code);
      assert.ok(city.name);
      assert.ok(city.districts.length > 0);

      for (const district of city.districts) {
        assert.match(district.code, /^\d{6}$/);
        assert.equal(district.code.startsWith(city.code), true, `${district.code} does not start with ${city.code}`);
        assert.equal(districtCodes.has(district.code), false, `duplicate district code ${district.code}`);
        districtCodes.add(district.code);
        assert.ok(district.name);
      }
    }
  }

  assert.equal(provinceCodes.size, 31);
  assert.equal(cityCodes.size, 342);
  assert.equal(districtCodes.size, 2978);
});
