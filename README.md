# douban-cli · 在终端和 AI 助手里用豆瓣

[![npm version](https://img.shields.io/npm/v/%40marvae24%2Fdouban-cli.svg)](https://www.npmjs.com/package/@marvae24/douban-cli)
[![npm downloads](https://img.shields.io/npm/dm/%40marvae24%2Fdouban-cli.svg)](https://www.npmjs.com/package/@marvae24/douban-cli)
[![Agent Skill](https://img.shields.io/badge/skills.sh-douban--cli-111111)](https://www.skills.sh/marvae/douban-cli/douban-cli)
[![CI](https://github.com/Marvae/douban-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/Marvae/douban-cli/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

查豆瓣评分、找电影和书，也能把自己的片单、书单和短评备份到本地。不需要 API key。

Unofficial Douban CLI & Agent Skill. Find movies and books, get recommendations from your own ratings, and back up your watchlist and reading history to JSON, CSV or Markdown.

## 先试一次，不用登录

用 Node.js 22.13 或更高版本，看看这周口碑最好的华语剧集：

```bash
npx -y @marvae24/douban-cli weekly --tv
```

## 在本机用 AI 助手

在 Claude Code、Codex 等支持 Agent Skills 的工具里，安装 [douban-cli Skill](skills/douban-cli/SKILL.md)：

```bash
npx skills add Marvae/douban-cli --skill douban-cli
```

装好后，试着让助手用豆瓣选片：

> 我好喜欢《星际穿越》里那对父女的故事。还有什么科幻片也这么戳人？

登录后，还可以这样问：

- 今晚就俩小时，帮我从豆瓣「想看」里挑一部吧。
- 帮我看看豆瓣上正在追的剧，这周哪天有更新？
- 帮我把豆瓣上的片单和书单备份一下，顺便看看我今年给了几个五星。
- 这是我在微信读书看完的书，帮我补到豆瓣上。版本拿不准的先问我。

第一次用账号功能，在自己的终端运行 `npx -y @marvae24/douban-cli login`。**不要把 Cookie 发给 AI。**

## 在终端直接使用

```bash
npm install -g @marvae24/douban-cli

douban movie 星际穿越            # 评分、播放平台和相似推荐
douban book info 9787536692930  # 用 ISBN 查《三体》
douban login
douban export -o movies.json    # 备份片单
douban book export -o books.csv # 备份书单
douban library movies.json --wish # 离线查备份里的想看
```

### 批量补标：AI 整理，你来确认

用 `douban edit --file records.json` 打开[标记草稿](docs/account.md#批量操作)，图书用 `douban book edit`。

```text
1. 《肖申克的救赎》(1292052)  未标记 → 看过 · ★★★★★ · 仅自己可见
2. 《请回答1988》(26302614)   未标记 → 在看 · ★★★★ · 仅自己可见

回车提交 2 条私密记录  ·  编号编辑  -编号跳过/恢复  q 取消：
```

`edit` 新增标记默认私密，修改时沿用原可见性。v0.9.0 及更早版本没有 `edit`，私密标记要加 `--private`。脚本预览用 `--dry-run`，**`--json` 不会阻止写入**。

## 使用文档

- [查电影和书](docs/commands.md)：榜单、分集、海报、豆列、[追剧日历](docs/commands.md#追剧日历)（排期来自 TVmaze）
- [登录、标记与备份](docs/account.md)：账号切换、私密短评、批量操作、[同步本地收藏](docs/account.md#更新本地收藏)
- [脚本和 Agent](docs/scripting.md)：匹配版本、翻页、处理不完整结果和限流

## 反馈与贡献

有什么想在豆瓣上做、但现在还不方便的事？欢迎[开个 Issue 聊聊](https://github.com/Marvae/douban-cli/issues/new)，不写代码也可以。想动手改一改，看看[贡献指南](CONTRIBUTING.md)。
