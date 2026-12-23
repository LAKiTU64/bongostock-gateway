# Third-Party Notices

## stock-api

- Project: <https://github.com/zhangxiangliang/stock-api>
- Version used: `2.7.3`
- License: MIT

本网关使用 `stock-api` 获取报价、搜索证券和查询 K 线。支持指定腾讯、新浪或东方财富，也可选择 `auto` 由库处理。

## Trend providers

盯盘读取腾讯带时间戳的批量报价；分时和 5 日数据通过东方财富、腾讯行情接口获取。指数 K 线直接请求腾讯，部分沪深日 K 也使用腾讯接口补充。接口格式、可用性、限频和再分发许可可能变化；部署者应自行确认使用条款，不应将本服务宣传为官方数据接口。

## BongoStock protocol

外接协议由 BongoStock 项目定义，参考：<https://github.com/LAKiTU64/bongostock/blob/main/docs/EXTERNAL_MARKET_API_V1.md>。

## 哔哩哔哩与 V2EX

网关通过哔哩哔哩的网页接口获取视频列表、标题、作者、发布时间、简介、封面和播放流，并为已登录用户提供关注、稍后再看、历史、播放进度及收藏夹功能。V2EX 热门列表由 V2EX 提供。这些服务不是本项目的一部分，接口和访问条件可能变化。视频、图片和文字等内容的权利归各自权利人所有，不适用本仓库的代码许可证。

## 东方财富资讯

网关按需访问东方财富的[证券聚焦](https://finance.eastmoney.com/a/czqyw.html)、[股市直播](https://kuaixun.eastmoney.com/zhibo.html)、[全球快讯](https://kuaixun.eastmoney.com/7_24.html)、[证券详情页](https://quote.eastmoney.com/)关联资讯及相应原文和配图。网页数据接口不保证持续可用。文章和图片的权利归各自权利人所有，不适用本仓库的代码许可证。部署和使用时须遵守上游的访问与内容使用规则。

## 个股分析与 DeepSeek

网关整理腾讯行情、东方财富的公开财务数据和上市公司公告等材料。启用 AI 解读后，用户手动发起分析时，网关使用部署者配置的 DeepSeek 服务检索或解读相关公开资料。模型生成的解读与原始公告、财报分开展示。相关资料来源、服务配置及调用范围见[部署指南](docs/SERVER_DEPLOYMENT.md#配置个股分析可选)。

## 东方财富妙想资讯（旧客户端）

旧版检索通过部署者自行提供的 API Key 请求东方财富妙想 `news-search`。本仓库没有复制或重新发布妙想 Skill 包代码，也不包含任何 API Key。接口格式、额度、可用性、内容许可和使用条款可能变化，部署者应自行确认并遵守上游规则。

## Allo

- Project: <https://github.com/joshpuckett/allo>
- Copyright: 2026 Josh Puckett and 2016 The Inter Project Authors
- License: [SIL Open Font License 1.1](https://github.com/joshpuckett/allo/blob/main/OFL.txt)

Web 自选管理页的 BongoStock 字标使用 Allo 字形转换的 SVG 路径。

## sharp 0.35.6

网关使用 [sharp](https://github.com/lovell/sharp) 将过大的资讯配图转为 WebP。sharp 使用 [Apache-2.0](https://github.com/lovell/sharp/blob/v0.35.6/LICENSE) 许可证。平台二进制依赖由 [sharp-libvips](https://github.com/lovell/sharp-libvips) 提供，libvips 及其组件适用各自随包提供的许可证。

## parse5 7.3.0

解析资讯正文的 HTML。MIT。

```text
Copyright (c) 2013-2019 Ivan Nikulin (ifaaan@gmail.com, https://github.com/inikulin)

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

## entities 6.0.1

parse5 使用的 HTML 实体解析库。BSD-2-Clause。

```text
Copyright (c) Felix Böhm
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

THIS IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS,
EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```
