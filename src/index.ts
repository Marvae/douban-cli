#!/usr/bin/env node
import { Command, Help } from 'commander';
import { createRequire } from 'node:module';
import { registerBookCommands } from './commands/book.js';
import { registerAgentCommands } from './commands/agent.js';
import { registerCalendarCommand } from './commands/calendar.js';
import { registerLibraryCommand } from './commands/library.js';
import { registerListCommands } from './commands/list.js';
import { parseSubjectLink } from './commands/resolve.js';
import { registerMovieCommands } from './commands/movie.js';
import { registerCollectionCommands } from './commands/collection.js';
import { registerConfigCommand } from './commands/config.js';
import { registerSyncCommands } from './commands/sync.js';
import { registerExportCommands } from './commands/export.js';
import { registerMarkCommands } from './commands/mark.js';
import { registerAuthCommands } from './commands/auth.js';
import { registerSocialCommands } from './commands/social.js';
import { registerDoctorCommand } from './commands/doctor.js';
import { printWelcome } from './commands/welcome.js';
import { handleProgramError } from './utils/error.js';
import { ACCOUNT_WRITE_GROUP } from './ui/output.js';

const [nodeMajor = 0, nodeMinor = 0] = process.versions.node.split('.').map(Number);
if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 13)) {
  console.error(`douban-cli 需要 Node.js 22.13 或更高版本，当前为 ${process.versions.node}。请升级 Node.js 后重试：https://nodejs.org/`);
  process.exit(1);
}

const require = createRequire(import.meta.url);
const pkg = require('../package.json') as { version?: string };

const program = new Command();

program
  .name('douban')
  .description('豆瓣命令行工具（电影 / 图书 / 豆列 / 账号）')
  .helpCommand(false)
  .version(pkg.version || '0.0.0', '-V, --version', '显示版本')
  .helpOption('-h, --help', '显示帮助')
  .exitOverride()
  .configureOutput({
    // Commander errors are rendered by the shared CLI error handler below.
    outputError: () => undefined
  });

// Registration order sets the order of the help groups.
registerMovieCommands(program);
registerCalendarCommand(program);
const bookCommand = registerBookCommands(program);
registerCollectionCommands(program, bookCommand);
registerConfigCommand(program);
registerListCommands(program);
registerLibraryCommand(program);
registerAuthCommands(program);
registerMarkCommands(program, bookCommand);
registerExportCommands(program, bookCommand);
registerSyncCommands(program, bookCommand);
registerSocialCommands(program);
registerDoctorCommand(program);
registerAgentCommands(program, bookCommand);

const defaultHelp = new Help();
program.configureHelp({
  visibleCommands: (command) => {
    const visibleCommands = defaultHelp.visibleCommands(command);
    if (command !== program) return visibleCommands;
    // List `book` subcommands at the root. Book writes follow the movie writes
    // (which end with `unmark`) so 写入操作 reads movie, book, then reviews and follows.
    const bookCommands = defaultHelp.visibleCommands(bookCommand).filter((sub) => sub.name() !== 'help');
    const bookWrites = bookCommands.filter((sub) => sub.helpGroup() === ACCOUNT_WRITE_GROUP);
    const flattened = visibleCommands.flatMap((sub) => (
      sub === bookCommand ? bookCommands.filter((bookSub) => !bookWrites.includes(bookSub)) : [sub]
    ));
    const lastMovieWrite = flattened.findIndex((sub) => sub.name() === 'unmark');
    flattened.splice(lastMovieWrite + 1, 0, ...bookWrites);
    return flattened;
  },
  subcommandTerm: (command) => (
    command.parent === bookCommand
      ? `book ${defaultHelp.subcommandTerm(command)}`
      : defaultHelp.subcommandTerm(command)
  )
});

program.addHelpText('beforeAll', () => `douban - 豆瓣命令行工具 v${program.version()}\n`);
program.addHelpText('after', () => `
示例:
  douban now                     正在热映
  douban movie 1889243          电影详情（也可用片名或直接粘贴豆瓣条目链接）
  douban book info 三体          图书详情（ID、豆瓣链接、ISBN 或书名）
  douban list 240962             读取豆列
  douban login                   登录后可标记、评分、写短评
  douban <命令> --help           查看某个命令的完整参数
  文档: https://github.com/Marvae/douban-cli#readme
`);

if (process.argv.length <= 2) {
  await printWelcome(program.version() ?? '');
} else {
  // A bare subject link is always a detail lookup, never a write.
  const args = process.argv.slice(2);
  const link = parseSubjectLink(args[0]);
  if (link) args.splice(0, 1, ...(link.kind === 'movie' ? ['movie'] : ['book', 'info']), link.id);
  else if (args[0] === 'book' && args[1] && parseSubjectLink(args[1])) args.splice(1, 0, 'info');
  program.parseAsync(args, { from: 'user' }).catch((error) => {
    handleProgramError(error);
  });
}
