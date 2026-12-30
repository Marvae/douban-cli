# 登录、标记与备份

[查电影和书](commands.md) · [脚本和 Agent](scripting.md)

## 确认账号

```bash
douban login     # 在自己的终端运行
douban whoami    # 当前登录账号，修改记录时用这个账号
douban config    # 查看是否另设了默认用户
```

**`me`、`stats`、`export` 和 `calendar --watching` 优先读取 `config --user` 指定的用户。** 使用默认用户时，终端会显示用户 ID。设置默认用户不会切换登录账号，`sync` 和标记操作始终使用登录账号。备份也可以直接指定 `douban export USER_ID -o movies.json`。

登录时默认选系统浏览器。网页已登录就按回车，否则输入 `o` 打开登录页。临时换浏览器用 `douban login --browser firefox`；多配置用户可用 `--browser chrome --profile "Profile 2"`，不能同时用 `--open`。

- 支持 Chrome、Edge、Firefox，macOS 另支持 Dia 和 Safari。Safari 需要给终端完全磁盘访问权限。
- macOS 上 Chrome、Edge、Dia 的默认配置会先检查登录记录。若尚未保存，最多等 35 秒。一次读取仍可能出现多个钥匙串弹窗，不建议选“始终允许”。没读到登录不等于网页没登录，先核对浏览器和配置。
- `douban logout` 只清除本地登录，不会退出浏览器。登录过期或遇到验证时，见[排查](scripting.md#排查)。

## 备份和统计

```bash
douban export -o movies.json
douban export --watched -o watched.json    # 只导出看过，图书用 book export --read
douban book export -o books.md
douban book export --wish -o wishlist.csv
douban stats --year 2026          # 观影统计，读书用 book stats
```

默认导出三种状态，每种最多 1000 条，`-n` 可调至 3000。文件可能含私密短评，分享前先检查。`stats` 按标记年份统计，均分只算已评分的作品。JSON 中 `rated` 和 `unrated` 分别是已评分和未评分的数量。按时间从新到旧读取，翻到目标年份之前就停止；若提前达到上限会提示统计可能不全。

分享片单时，可以用 `douban export USER_ID --anonymous --brief -o movies.csv`。`--anonymous` 不使用登录态，只取匿名可见的记录，可能不全。`--brief` 从文件中省略用户 ID、短评和标记日期，仍保留作品名称、状态和个人评分。单用 `--brief` 不会排除私密条目。

导出前会检查目标文件的内容，不依赖扩展名。不会覆盖 `sync` 档案、同步进度或能识别出属于其他用户或类型的 JSON 备份。同一账号的普通导出仍会覆盖原文件，导出不同范围时请用不同文件名。

**只有退出码 `0` 才表示目标文件已更新。** 读取中断或条数被截断时，退出码为 `2`，结果另存为 `movies.partial.json` 等文件，原文件不动。备用路径已有文件时，只会更新能确认同账号、同类型的不完整 JSON 备份，否则报错，请换个文件名。退出码 `1` 表示失败。JSON 文件中可查 `metadata.partial` 和 `metadata.warnings`。

## 更新本地收藏

只备份一次用 `export`。想反复更新同一份文件，用 `sync`，第一次请选一个新文件名：

```bash
douban sync -o my-movies.json
douban book sync -o my-books.json
douban sync -o my-movies.json --full    # 重新核对所有页面
```

`sync` 只读 `whoami` 当前登录的账号，不用 `config --user`。文件含私密记录和短评，明文保存在指定位置。它反映最近一次成功同步的收藏，不保留历史版本。不会覆盖普通导出文件或其他账号的同步文件。

首次完整读取，以后先核对三种状态的首页。数量和顺序对得上时会沿用旧记录，`--json` 的 `reused` 是本次没重新读取的条数。较早的短评、评分和总数不变的增删可能不会立即反映；需要准确核对时使用 `--full`。

每次最多读取 200 页。分页时定期把进度写到同目录的 `*.pending.json`，强制退出会丢掉最近几页的进度，目标文件不动。稍后用原路径再运行，不加 `--full`，会先检查分页是否仍然对得上。退出码 `2` 表示只保存了进度。同步期间不要同时运行另一份同步。

## 离线查片单和书单

```bash
douban library movies.json --wish                      # 从想看里找片
douban library movies.json --year 2025 --min-rating 4  # 2025 年标记、自己打了四星以上
douban library books.json 科幻 --comments             # 搜标题和短评
```

直接读 `export` 或 `sync` 的 JSON，不联网，不需要登录。新导出的 JSON 用 `metadata.statuses` 记录实际读到的状态。确认读到空列表的状态会保留，读取失败且没拿到任何条目的状态不会列入。只导出了看过却查询想看时会报错；旧文件没有这个字段，查不到只表示文件里没有。电影和图书都用 `library`。默认只搜标题，短评需加 `--comments` 才会搜索和显示。精简版不含短评和标记日期。`--json` 返回匹配总数 `total` 和当前页，`hasMore` 为真时用 `--page` 翻页。来源文件不完整时仍可查，退出码为 `2`。

## 修改一条记录

```bash
douban edit 1292052               # 逐项编辑，图书用 book edit
douban mark 1292052 --wish --dry-run
douban rate 26302614 --watching --score 4 "还在追" --private --dry-run
douban book rate 9787536692930 --score 5 --dry-run
douban record 1292052             # 查看当前记录
```

新增标记默认仅自己可见，修改已有记录保留原可见性。`--private` 设为私密，`--public` 设为公开。两种都不发广播。

- `rate` 默认标为看过或读过。还没看完用 `--watching`，书没读完用 `--reading`。想看、想读不能评分。
- `comment` 保留原状态，未标记时按看过或读过处理。`--tags` 替换标签。`unmark` 连同评分、短评和标签一起删除。
- 在交互终端里，`mark` 不带状态会进入编辑。同名或近似匹配要先选编号，选择作品不等于提交。

**预览时**输入编号编辑，`-编号` 跳过或恢复，`q` 取消。评分输入 `0` 清除，短评或标签输入 `-` 清除。编辑菜单里回车返回预览；预览页上，只有私密修改时回车提交，涉及公开或删除必须输入 `y`。

单条修改也能用豆瓣条目链接。四位数字按名称查，指定 ID 用 `id:数字`；批量文件中的数字仍按 ID 或 ISBN 处理。按名称或链接修改需在终端确认，非交互时只能预览。`--dry-run` 永不提交。**`--json` 和管道不会询问确认**，`mark`、`rate`、`comment`、`unmark` 传 ID 或 ISBN 可直接写入。`review`、`follow` 和 `unfollow` 不走上述预览流程。

## 批量操作

同一批里有看过也有在看，可以把下面的内容保存为 `records.json`：

```json
[
  {"id":"1292052","status":"watched","score":5,"comment":"值得重看"},
  {"id":"26302614","status":"watching","score":4,"private":true}
]
```

```bash
douban edit --file records.json --dry-run --json   # 只预览
douban edit --file records.json                     # 在终端里编辑、确认
```

只接受 ID，图书也可用 `isbn`。`status` 必填：影视用 `wish / watching / watched`，图书用 `wish / reading / read`。可选 `score`（1–5，`null` 清除）、`comment`、`tags`（字符串数组）、`private`（布尔值）。`--private` 与单条设置冲突时不会提交。

只改同一个字段也可用文本文件，每行一条：`mark` 和 `unmark` 每行只填一个 ID，不要附加书名或其他列；图书也可用完整 ISBN（允许空格和连字符，会检查校验位）。`rate` 填 `ID,评分,短评`（短评可省略），`comment` 填 `ID,短评`。默认间隔 1–2 秒，`--delay` 可指定秒数。

批量文件请用 UTF-8。文本文件也支持制表符分列，评分列不能留空，短评内可保留逗号和制表符。提交前先检查整份文件，遇到格式错误、重复 ID 或 ISBN、短评超过 350 字，整批都不会提交。报错按文本行号或 JSON 条目序号定位。

交互提交前会重新读取，记录已变或提交失败就停止。已成功的不会回滚，**不要重跑整批**。需要接着处理时用[回执和剩余草稿](scripting.md#确认批量结果)。

## 隐私与本地文件

只在显式运行 `login` 时读取浏览器。手动导入选项见 `douban login --help`。不要把 Cookie 放进命令参数、环境变量、聊天、Issue 或 Git。导入文件、登录缓存、草稿和导出文件都应妥善保管。

登录缓存 30 天过期，使用 AES-256-GCM，文件权限 `0600`，目录 `0700`。密钥由本机用户、主机名和家目录推导，不能防止以你身份运行的程序读取。

默认位置：macOS `~/Library/Application Support/douban-cli/`；Linux 的 XDG 状态和配置目录；Windows 的 Local 和 Roaming 应用数据目录。可用 `DOUBAN_CLI_HOME` 指定绝对路径。旧版家目录下的 `.douban-cli-auth.json` 和 `.douban-cli.json` 会在迁移验证后删除。
