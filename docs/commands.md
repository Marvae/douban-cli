# 查电影和书

[登录、标记与备份](account.md) · [脚本和 Agent](scripting.md)

公开查询不用登录。`douban --help` 列出全部命令，`douban <命令> --help` 查看参数。

## 看榜单

```bash
douban trending             # 现在大家在看什么，每小时更新
douban weekly --tv          # 本周口碑最好的华语剧集
douban weekly --show --global
douban now                  # 正在热映，coming 看即将上映
douban rank 科幻             # 按类型找高分电影
douban tv 英剧
douban book chart 小说       # 热门图书，new 看新书
douban book top250 --page 2
```

不知道有什么分类？试试 `douban rank --help`、`douban tv --help` 或 `douban book chart --help`。

## 找到想看的那一版

有豆瓣链接就直接查：`douban 'https://movie.douban.com/subject/3001114/'`，也可以把链接用在 `movie`、`book info`、`comments` 等命令里。电影、剧集和图书支持电脑版和手机版的条目页，不跟随短链接。知道 ISBN 也可以直接查书。

同名电影可能是翻拍，书也可能有不同译本。拿不准时先搜索，再用 ID 查详情。单条查询里，`1984` 这样的四位数字按名称查。其他纯数字片名或书名加 `title:`，明确指定豆瓣 ID 用 `id:`。

```bash
douban search 沙丘
douban movie 3001114
douban comments 3001114 -n 5       # 短评，reviews 看长评
douban rating 3001114             # 评分分布
douban book info 9787536692930
douban book notes 2567698          # 读书笔记
```

- **读笔记和长评**：`book notes` 显示页码、章节、摘要和原文链接；`book reviews` 和 `reviews` 分别看书评和影评。笔记加 `--json` 可取得接口返回的全部文本，未必是原文全文。书评可能来自其他版本，比较译本时先核实评论里提到的版本。
- **多少人打分**：`movie --json` 的 `rating_count` 是评价人数，不是短评数。字段缺失表示豆瓣未提供。
- **在哪看**：`movie` 展示豆瓣收录的平台和付费方式。没有列出平台，不代表没地方看。
- **查单集**：`douban movie 26302614 --episode 20` 查《请回答1988》第 20 集。单集原名需要登录，缺失的资料在 JSON 里是 `null`。
- **做海报墙**：`douban movie 1889243 --json` 含海报 `cover`、演员 `actors`、预告页 `trailers`。用 `--media` 替代 `--json`，相似推荐也会附上可用的海报和主创摘要。图片可能无法外链，记得保留片名和详情链接。

ISBN 会打开豆瓣当前指向的版本，未必是评价人数最多的版本。找译本先用 `douban book search 罪与罚`，再用 `book info` 加对应 ID，对比译者、出版社和 ISBN。一次查多部作品，用 [resolve](scripting.md#批量核对片名和书名)，图书还可指定作者和出版社。

## 追剧日历

```bash
douban calendar --watching                 # 豆瓣「在看」里最近的 5 条
douban calendar 26302614 --days 3          # 指定剧名或豆瓣 ID，不读取片单
douban calendar --watching -n 3 --json     # 可用 --from YYYY-MM-DD 指定起始日
```

默认看今天起 7 天，按北京时间显示。`--watching` 和 `me` 使用同一用户，最多查 10 条。排期来自 [TVmaze](https://www.tvmaze.com/api)（[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)），查询会发送剧名和 TVmaze 条目 ID，不发送豆瓣账号、Cookie 或短评。

日历同时显示豆瓣的类型、播放平台和更新进度。没有「更新至」文案时，若豆瓣提供了最新集号或期号，就显示「豆瓣收录至」。这不是你的观看进度，也不代表所有会员都能看到。`--json` 中对应 `genres`、`vendors`、`episodes_info` 和可选的 `last_episode_number`。`platform` 仍是 TVmaze 的播出渠道。

每部作品的 `schedule_status` 单独说明排期情况：`available` 已匹配排期，`partial` 已知集号有缺口或缺少时间，`unavailable` 未查到可靠排期。后两种仍保留豆瓣信息，整体返回 `partial: true`，退出码为 `2`。

`airings` 只列查询时段内的排期。空数组不代表停更；`final_date` 表示本季末集的排期已过，不代表整部剧不再续订。日历不按星期推算，尚未公布的后续集数不算缺口。

## 看片单、书单和豆列

```bash
douban me --wish                  # 我的想看，不加参数看已看
douban user USER_ID --doing       # 对方在看的剧
douban book user USER_ID --reading
douban list 240962                # 也可以传豆列网址，不传则看热门豆列
```

`USER_ID` 是豆瓣主页地址 `/people/` 后的那一段。`me` 优先使用[配置的默认用户](account.md#确认账号)。搜索和收藏会复用本地登录态；匿名访问可能被限流或只能看到部分记录。

支持翻页的列表中，回车或 `n` 下一页，`p` 上一页，`g 3` 跳到第三页，`q` 退出。管道和 JSON 不会等待输入。
