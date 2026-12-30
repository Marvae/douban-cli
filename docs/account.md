# 登录、写入与导出

## 登录

首次使用账号功能时运行：

```bash
douban login
douban whoami
```

直接运行 `douban login` 即可。每次登录都跟随当前系统默认浏览器，不沿用上次的浏览器或配置目录。`--browser` 只覆盖本次选择。无法识别或不支持默认浏览器时，CLI 会提示你手动指定，不会扫描其他浏览器。

`login` 会先显示选中的浏览器。网页已经登录就按回车；需要登录时输入 `o` 打开登录页，完成后再按回车。CLI 只读取一次登录信息（只取 `dbcl2` / `ck`），验证账号后加密保存到本机。没读到登录信息不等于网页未登录，CLI 不会自动重新打开网页或反复请求授权。

```bash
douban login --browser firefox                     # 临时指定：chrome、edge、firefox，macOS 还支持 safari、dia
douban login --browser chrome --profile "Profile 2"
douban login --open                                # 直接打开豆瓣登录页，不再询问
douban login --cookie-timeout 120                  # 钥匙串授权较慢时延长等待（1-300 秒，默认 60）
```

- 需要在交互式终端里运行。
- macOS 上使用 Chrome、Edge、Dia 的默认配置时，CLI 先只读检查是否有豆瓣登录记录，不请求钥匙串授权。已知没有记录时，登录后按回车会等待浏览器保存（最多 35 秒），超时直接退出，不申请授权。记录存在不代表仍有效，要经豆瓣验证才能确认。若浏览器配置无法预检，请自行确认网页已登录后再按回车。
- macOS 上 Chrome、Edge、Dia 在一次读取中仍可能触发多个系统钥匙串弹窗。请按需确认，不建议为了减少弹窗而选择“始终允许”。如果网页已经登录但 CLI 读不到，请先确认选择的浏览器和配置是否正确，不必反复授权。
- Safari 和 Dia 仅支持 macOS。读取 Safari 需要在“系统设置 → 隐私与安全性 → 完全磁盘访问权限”中允许你的终端。
- `--profile` 需要同时指定 `--browser`，且不能与 `--open` 同用。选择了配置目录时，请自行打开对应的浏览器窗口登录。
- 最终保存的账号以验证结果为准，可用 `douban whoami` 确认。
- Arc 桌面版已停用，旧配置中的浏览器偏好会被忽略，不影响已保存的豆瓣登录态。

读取浏览器失败时，可以手动导入（二选一，不会自动切换）：

```bash
pbpaste | douban login --cookie-stdin              # macOS：粘贴开发者工具里复制的 Cookie 请求头
Get-Clipboard | douban login --cookie-stdin        # Windows PowerShell
douban login --cookie-file /path/to/cookies.txt    # 浏览器扩展导出的 Netscape cookies.txt
```

不要把 Cookie 写进命令行参数、环境变量、聊天或 Issue；导入用的文件也是登录凭据，用完请删除。`login --json` 不会输出任何 Cookie。

### 登录过期

- 本地保存的登录 30 天后过期；剩 3 天时，账号命令会提醒你。`douban doctor` 也能看到剩余天数。
- 在浏览器里退出豆瓣或修改密码后，本地登录也会失效。账号命令会提示重新运行 `douban login`；搜索和片单会自动改用匿名请求并提示。

## 标记、评分、短评与标签（电影和图书）

以下操作会修改当前豆瓣账号。电影命令在根目录，图书命令在 `book` 下，用法一致：

```bash
douban mark 1292052 --wish                  # 电影：--wish / --watched / --watching
douban book mark 2567698 --read             # 图书：--wish / --read / --reading
douban rate 1292052 --score 5 "值得重看"    # 短评可选，一次写入
douban book comment 2567698 "值得重读" --tags 科幻,经典 --private
douban book mark 9787544269506 --read      # 图书也可以直接用 ISBN
douban mark 沙丘 --wish --dry-run           # 按名称：先预览匹配到的条目
douban record 1292052                       # 查看自己对该条目的状态、评分、短评、标签和可见性
douban book unmark 2567698 --dry-run        # 先预览，确认后去掉 --dry-run
douban review 1292052 "标题" --file review.md  # 长评（仅电影）
```

- 按名称修改时，会先显示匹配到的《名称》(ID) 和版本信息，在终端里确认后才写入。同一名称有多个版本或同名影视时会列出评分、年份/出版社，选编号即写入该条，不必再确认一次。脚本和 `--json` 遇到多个版本会返回 `AMBIGUOUS` 并列候选项，不会自动选第一条；请改用 ID 或 ISBN。
- 每次写入都会先读取当前记录，只修改你指定的字段，提交后再读回核对；评分、短评、标签和“仅自己可见”不会被意外清空，也从不勾选“分享到广播”。
- **不发广播不等于仅自己可见。** 不指定可见性时新增记录默认私密，已有记录保持原可见性。`--private` 设为仅自己可见，`--public` 设为公开。用 `--dry-run` 核对修改前后的可见性，不提交。`--tags` 会覆盖原有标签。
- `rate` 会把条目标为看过/读过，短评可选，和评分一次写入；`comment` 只改短评，保留原状态（未标记时标为看过/读过）；`unmark` 会删除整条记录（含评分、短评、标签）。
- 写入失败不会自动重试；读回结果与预期不一致时会报错并提示用 `record` 核对。

## 统计与备份

```bash
douban stats --year 2026                    # 某一年看过多少、平均几星、每月几部
douban book stats --year 2026               # 读书统计
douban export -o my-movies.json             # 备份自己的看过/想看/在看
douban book export -o my-books.md           # 备份自己的读过/想读/在读
douban book export USER_ID --reading -o reading.csv   # 别人的在读书单
```

- 不写用户 ID 时，统计和导出的是 `config --user` 指定的用户或当前登录账号。会自动复用本地登录态，所以“仅自己可见”的条目也会包含在内，分享文件前请检查。
- 导出默认包含三种状态；`--wish`、`--doing`（图书是 `--reading`）只导出其中一种。格式按 `-o` 的扩展名选择 `.json`、`.csv` 或 `.md`，也可以用 `--format` 指定。
- `-n` 是每种状态最多读取的条数（默认 1000，上限 3000）；读满时会提示还有更多。每页请求之间默认等 1 秒（`--delay`）。
- **不完整的导出不会覆盖指定文件。** 后续页面读取失败、跨页重复、登录失效退回匿名读取，或 `--limit` 截断记录时，已取得的数据另存到同目录，例如 `movies.json` → `movies.partial.json`、`books.csv` → `books.partial.csv`。即使是第一次导出，也只写这个文件。错误详情见 stderr；JSON 还包含 `metadata.partial` 和 `metadata.warnings`。
- 退出码 `0` 表示完整导出，`2` 表示已另存部分结果，`1` 表示失败。若第一页就读取失败，不写文件。

## 关注与退出

```bash
douban follow USER_ID
douban unfollow USER_ID
douban logout
```

## 批量操作

电影和图书的标记、取消标记、评分和短评都支持 `--file`。默认在每次写入之间随机等待 1–2 秒，也可以通过 `--delay` 指定固定间隔。

```bash
douban mark --file ids.txt --wish
douban unmark --file ids.txt --delay 1.5
douban rate --file ratings.csv
douban comment --file comments.tsv --delay 1.5
```

文件格式：

- `mark` / `unmark`：每行一个 ID；图书也可以是 ISBN。批量文件不接受名称。
- `rate`：每行 `<id>,<score>`，`score` 为 1–5；短评可写在后面。
- `comment`：每行 `<id>,<comment>`，逗号或制表符分隔。
- 空行和以 `#` 开头的注释会被忽略。

批量任务会逐项继续执行；如果部分条目失败，结果会同时给出成功和失败明细，并以非零退出码结束。

## 隐私与本地文件

- 公开只读命令不会隐式读取浏览器 Cookie。浏览器登录只在显式运行 `douban login` 时发生；手动导入只在显式传入 `--cookie-stdin` 或 `--cookie-file` 时发生，浏览器失败不会自动切换来源。
- CLI 不接受包含 Cookie 内容的命令行参数或环境变量，也不会自行读取剪贴板。Netscape `cookies.txt` 属于敏感登录凭据，不要提交到 Git、上传到公开服务或长期保留。
- 登录缓存使用 AES-256-GCM 加密、文件权限 `0600`，应用目录权限为 `0700`，并按缓存内的 `updatedAt` 在 30 天后失效。密钥由当前用户名、主机名和家目录推导，避免缓存文件被直接读出 Cookie；能同时拿到该文件和这些本机信息的人可以解密。这不是登录口令，也不能防止本机上以你身份运行的程序读取。`douban logout` 会删除本地缓存，不会退出浏览器中的豆瓣账号。
- macOS 将登录缓存和配置保存在 `~/Library/Application Support/douban-cli/`；Linux 分别使用 `$XDG_STATE_HOME/douban-cli/` 和 `$XDG_CONFIG_HOME/douban-cli/`（未设置时使用标准默认目录）；Windows 分别使用 `%LOCALAPPDATA%\douban-cli\` 和 `%APPDATA%\douban-cli\`。
- 可将 `DOUBAN_CLI_HOME` 设为绝对路径，让登录缓存和配置统一存放到指定目录。旧的 `~/.douban-cli-auth.json` 与 `~/.douban-cli.json` 会在验证迁移结果后自动删除。
- 多浏览器登录不同账号时，请使用 `--browser` 和 `--profile` 明确选择，避免操作错误账号。
- 导出文件可能包含用户 ID、收藏、评分和短评。请保存到合适的位置，不要误提交到 Git 或上传到公开服务。
