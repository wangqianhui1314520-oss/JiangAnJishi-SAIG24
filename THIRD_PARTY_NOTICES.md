# 第三方组件与参考项目

本项目运行时只依赖 Node.js 内置模块（`node:http`、`node:sqlite`、`node:crypto`、`node:fs`、`node:path`），没有安装任何第三方 npm 包。

## 随交付分发的第三方代码

### qrcode-generator（MIT）

- 用途：生成报名页与海报上的二维码。
- 文件：`app/public/vendor/qrcode.js`（来自 `qrcode-generator` 2.0.4 的 `dist/qrcode.js`，未修改）。
- 版权：Copyright (c) 2009 Kazuhiko Arase

```
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

### event-rsvp-template（MIT）

- 用途：报名表 CSV 导出与日历 ICS 生成的思路来源。
- 改动：`app/lib/util.mjs` 中的 `toCsv` 与 `eventIcs` 按本项目的单文件 Node 服务重写为 ESM，字段与输出格式按本项目需要调整，属于改写而非原样复制。
- 版权：Copyright (c) 2026 Light Cloud

```
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## 外部服务

### DeepSeek API

- 用途：AI 助手（起草策划案、改写文案、整理小结、解析一句话描述）。
- 调用方式：`app/lib/ai.mjs` 通过 Node.js 内置 `fetch` 直接调用 OpenAI 兼容接口，没有使用任何 SDK。
- 发送内容：只包含活动信息（主题、时间、地点、名额、预算、受众、主办方），不包含报名人姓名、手机号、备注。
- 开关：设置 `AI_ENABLED=0` 后不再发起任何对外请求。

## 只作参考、未使用代码的项目

以下仓库保存在 `参考开源/` 目录，仅用于了解同类产品的功能与交互，本项目没有复制或改写其中的代码：

| 项目 | 许可 | 参考点 |
|---|---|---|
| eventkit | MIT | 活动、参与者、票号的数据模型 |
| poster-design（迅排设计） | v2.0 起 AGPL-3.0，v1.x 为 MIT | 海报的版式与配色思路 |

## 字体

海报使用运行环境的系统字体（微软雅黑、宋体等），未随交付分发字体文件。
