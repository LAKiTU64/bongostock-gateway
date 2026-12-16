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

网关通过哔哩哔哩的网页接口获取视频列表、封面和播放流，并为已登录用户提供关注、稍后再看、历史、播放进度及收藏夹功能。V2EX 热门列表由 V2EX 提供。这些服务不是本项目的一部分，接口和访问条件可能变化。视频、图片和文字等内容的权利归各自权利人所有，不适用本仓库的代码许可证。

## 东方财富妙想资讯

可选资讯能力通过部署者自行提供的 API Key 请求东方财富妙想 `news-search`。本仓库没有复制或重新发布妙想 Skill 包代码，也不包含任何 API Key。接口格式、额度、可用性、内容许可和使用条款可能变化，部署者应自行确认并遵守上游规则。

## Allo

- Project: <https://github.com/joshpuckett/allo>
- Copyright: 2026 Josh Puckett and 2016 The Inter Project Authors
- License: [SIL Open Font License 1.1](https://github.com/joshpuckett/allo/blob/main/OFL.txt)

Web 自选管理页的 BongoStock 字标使用 Allo 字形转换的 SVG 路径。
