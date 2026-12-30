import { detectAuthSession, sessionExpiry } from '../auth/index.js';
import { getDisplayWidth, padDisplayEnd } from '../ui/text.js';

const COMMON_COMMANDS: Array<[string, string]> = [
  ['douban trending', '豆瓣实时热门（每小时更新）'],
  ['douban now', '正在热映'],
  ['douban top250', '豆瓣电影 Top250'],
  ['douban movie 1889243', '查《星际穿越》评分、在哪看和相似推荐'],
  ['douban comments 1889243', '热门短评'],
  ['douban book info 9787536692930', '用 ISBN 查《三体》'],
  ['douban calendar --watching', '在看的剧哪天更新（参考 TVmaze 排期）'],
  ['douban list 240962', '读取豆列'],
  ['douban export -o me.json', '备份自己的看过/想看/在看（需登录）']
];

async function loginStatus(): Promise<string> {
  const session = await detectAuthSession().catch(() => null);
  if (!session) return '未登录 · 运行 douban login 后可以标记、评分、写短评，并导出自己的记录';
  const { daysLeft, expiringSoon } = sessionExpiry(session.updatedAt);
  const who = session.accountName || session.accountId || '已登录';
  return `已登录：${who}${expiringSoon ? ` · ${daysLeft} 天内过期，到时运行 douban login` : ''}`;
}

/** Shown when `douban` runs without arguments; reads only the local login cache. */
export async function printWelcome(version: string): Promise<void> {
  const width = Math.max(...COMMON_COMMANDS.map(([command]) => getDisplayWidth(command))) + 4;
  console.log(`douban-cli ${version} · 在终端和 AI 里用豆瓣\n`);
  console.log('常用命令');
  for (const [command, description] of COMMON_COMMANDS) {
    console.log(`  ${padDisplayEnd(command, width)}${description}`);
  }
  console.log('\n有电影或图书链接？输入 douban 加空格，再粘贴豆瓣条目链接。');
  console.log(await loginStatus());
  console.log('全部命令：douban --help');
}
