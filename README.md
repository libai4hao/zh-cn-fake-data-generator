# zh-cn-fake-data-generator

一个面向开发自测的中文假数据 CLI：基于 `@faker-js/faker 10.6.0` 的 zh_CN 姓名语料、内置行政区划数据和 GB 11643 / Luhn 算法，批量生成字段格式一致的中文测试数据。

## 功能

- 生成 16 个字段，覆盖姓名、身份证、手机号、地址、银行卡、开户日期和公司名称。
- 支持 CSV / JSON 输出，CSV 默认写入 UTF-8 BOM，便于 Excel 打开。
- 支持固定随机种子、省份筛选、出生年份区间和时间基准，结果可复现。
- 流式写入临时文件，全部成功后原子替换目标文件，避免失败时留下半成品。
- 提供独立校验器，CSV 与 JSON 输出都能复核身份证、区划、性别标志、银行卡、手机号和日期列格式。
- 字段生成器按注册表拆分，新增列只需在注册表、列清单、校验器白名单各加一处，不必改生成逻辑；`generate.js` 被 `import` 时不会触发 CLI，可作为模块复用。
- 随仓库提供中国大陆 31 个省级节点、342 个城市节点、2978 个区县节点，无需首次重建。

## 快速开始

要求 Node.js 20.19+、22.13+、23.5+ 或 24+，以及 npm 10+，与 Faker 10.6.0 的支持范围一致。

```bash
npm ci
node generate.js
node verify.js fake-data.csv
```

常用示例：

```bash
# 生成 1000 条 CSV，固定随机种子
node generate.js -n 1000 --seed 42

# 生成 JSON
node generate.js -n 1000 --format json -o users.json

# 校验输出（CSV / JSON 都可，按内容自动识别）
node verify.js users.json

# 仅生成上海、江苏的数据
node generate.js --province 上海,江苏

# 使用配置文件
node generate.js --config config.json

# 校验前 5000 行
node verify.js fake-data.csv --limit 5000
```

也可以使用 npm scripts：

```bash
npm run gen -- -n 1000 --seed 42
npm run verify -- fake-data.csv
```

开发门禁：

```bash
npm run lint
npm test
npm run build
```

`build` 使用 `npm pack --dry-run` 检查打包内容，不会生成 tarball。上述三项由 GitHub Actions 在 Node 20 / 22 / 24（含一个 Windows runner）上自动执行，并额外跑一遍 CSV 与 JSON 的端到端生成 + 校验，见 [.github/workflows/ci.yml](.github/workflows/ci.yml)。

## 配置与输出

示例配置见 [config.json](config.json)；内置默认值与 CLI 优先级见使用文档。CLI 参数优先于配置文件，配置文件优先于内置默认值。

输出字段：

```text
序号、姓名、性别、出生日期、手机号、邮箱、省份、城市、区县、
详细地址、身份证号、银行卡号、发卡行、开户日期、公司名称、数据生成时间
```

## 校验边界

`verify.js` 会检查：

- 身份证格式、GB 11643 校验码、出生日期及其与身份证的一致性；
- 身份证地址码是否存在，以及与省 / 市 / 区县列是否一致；
- 身份证第 17 位与性别列是否一致；
- 银行卡是否为 62 开头、长度合法并通过 Luhn 校验；
- 手机号是否为 11 位且匹配 `1[3-9]` 格式；
- 出生日期 / 开户日期 / 数据生成时间的格式与区间（开户日期不早于出生后 18 年，数据生成时间不早于 2016-01-01）；加 `--refdate 2026-01-01`（或 `today` / `auto`）时还检查两列不晚于该时间基准；
- 身份证 / 手机号 / 银行卡 / 邮箱是否重复（**默认不查**，加 `--unique` 才查，查重会把值驻留内存；邮箱在 2 万条量级就会撞）。查重范围随 `--limit` 收缩，输出里会写明是“全文件”还是“前 N 行”，要全域唯一性证明就别给 `--limit`。

默认口径要留意：生成器的 `refdate` 缺省是“当天 00:00”，而校验器缺省**不查上界**（否则历史数据会被今天判死）。要验上界就显式给 `--refdate`，`auto` 会从数据里最大的生成时间反推。

校验通过只表示格式和内部一致性符合规则，**不表示身份真实、数据唯一或可用于真实业务**。校验器接受 CSV 和 JSON 两种输出（按文件内容自动识别，JSON 需为对象数组）；空文件、仅表头、零数据行和 `--limit 0` 等零校验场景会报错退出。

## 文档

- [使用文档](docs/使用文档.md)：安装、参数、配置、输出字段、复现、校验、区划重建与排错。
- [代码地图](docs/代码地图.md)：目录结构、文件职责、关键符号、调用链、数据结构和扩展点。

## 许可证

项目使用 [MIT License](LICENSE)。

## 使用限制

仅用于开发自测、压测、演示和 UI 填充。不要用于实名认证、支付、开户、短信或其他真实业务风控。生成的身份证号、银行卡号、手机号和邮箱不保证唯一，也可能与真实在册数据重合。
