import { readInputText } from './json-input.js';
import { Command } from 'commander';
import { createReview, followUser, unfollowUser } from '../api/mutations.js';
import { ensureAuth } from '../auth/index.js';
import { withSpinner } from '../ui/spinner.js';
import { ACCOUNT_WRITE_GROUP } from '../ui/output.js';
import { CliArgumentError, withErrorHandler } from '../utils/error.js';
import { isNumericId } from '../utils/parsing.js';
import { parseDelaySeconds, sleep } from '../utils/timing.js';

export function registerSocialCommands(program: Command): void {
  program
    .command('review <movieId> <title> [content]')
    .helpGroup(ACCOUNT_WRITE_GROUP)
    .description('发布电影长评 [需登录]')
    .option('--file <path>', '从 UTF-8 文件读取长评内容')
    .option('--json', '以 JSON 输出')
    .action(withErrorHandler(([movieId]) => ({
      command: 'review', target: `电影ID: ${movieId}`,
      suggestion: '可尝试：douban review 1292052 "标题" "正文"'
    }), async (movieId, title, content, opts) => {
      const id = movieId.trim();
      if (!isNumericId(id)) throw new CliArgumentError('电影 ID 必须是纯数字');
      if (!title.trim()) throw new CliArgumentError('长评标题不能为空');
      if (opts.file !== undefined && content !== undefined) throw new CliArgumentError('--file 不能与 [content] 同时使用');
      if (opts.file !== undefined && !opts.file.trim()) throw new CliArgumentError('--file 路径不能为空');
      const body = (opts.file ? readInputText(opts.file) : content ?? '').trim();
      if (!body) throw new CliArgumentError('长评内容不能为空，请传 [content] 或 --file');

      const auth = await withSpinner('正在检查登录状态...', ensureAuth, !opts.json);
      const result = await withSpinner('正在发布长评...', () => createReview(id, title, body, auth.cookies, auth.ck), !opts.json);
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log('\n✅ 长评发布成功');
      console.log(`reviewId: ${result.id || '-'}`);
      console.log(`链接: ${result.url}`);
    }));

  for (const [command, label, submit] of [
    ['follow', '关注', followUser],
    ['unfollow', '取消关注', unfollowUser]
  ] as const) {
    program.command(`${command} <userId>`)
      .helpGroup(ACCOUNT_WRITE_GROUP)
      .description(`${label}用户 [需登录]`)
      .option('--delay <seconds>', '请求前延迟（秒）', '0')
      .option('--json', '以 JSON 输出')
      .action(withErrorHandler(([userId]) => ({
        command, target: `用户ID: ${userId}`, suggestion: `可尝试：douban ${command} USER_ID`
      }), async (userId, opts) => {
        const id = userId.trim();
        if (!id) throw new CliArgumentError('用户 ID 不能为空');
        const seconds = parseDelaySeconds(opts.delay, 0);
        const auth = await withSpinner('正在检查登录状态...', ensureAuth, !opts.json);
        if (seconds > 0) await withSpinner(`等待 ${seconds} 秒后提交...`, () => sleep(Math.round(seconds * 1000)), !opts.json);
        await withSpinner(`正在${label}用户...`, () => submit(id, auth.cookies, auth.ck), !opts.json);
        console.log(opts.json ? JSON.stringify({ ok: true, userId: id }, null, 2) : `✅ 已${label} ${id}`);
      }));
  }
}
