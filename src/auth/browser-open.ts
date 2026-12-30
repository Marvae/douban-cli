// Finding the default browser and opening the Douban login page.
import { spawnSync } from 'node:child_process';
import { type BrowserName, type LoginOptions, normalizeBrowserSource } from './browser-cookies.js';

// The login form, which then lands on the account page. The account page alone only says
// "no permission" when signed out. The redirect target stays unencoded: cmd's `start` would
// treat %XX as variables.
const DOUBAN_LOGIN_URL = 'https://accounts.douban.com/passport/login?redir=https://www.douban.com/mine/';
interface LoginLaunchCommand {
  command: string;
  args: string[];
}
const MAC_BROWSER_BUNDLE_IDS: Record<BrowserName, string> = {
  chrome: 'com.google.Chrome',
  dia: 'company.thebrowser.dia',
  edge: 'com.microsoft.edgemac',
  firefox: 'org.mozilla.firefox',
  safari: 'com.apple.Safari'
};
export function browserFromSystemIdentifier(identifier: string): BrowserName | undefined {
  const id = identifier.trim().toLowerCase().replace(/\.desktop$/, '');
  // Match the app, not the vendor: Arc and Dia share the same bundle prefix.
  for (const browser of Object.keys(MAC_BROWSER_BUNDLE_IDS) as BrowserName[]) {
    if (id === MAC_BROWSER_BUNDLE_IDS[browser].toLowerCase()) return browser;
  }
  if (/^(google-chrome(-stable)?|chromehtml(\..+)?)$/.test(id)) return 'chrome';
  if (/^(microsoft-edge(-stable)?|com\.microsoft\.edge|msedgehtm)$/.test(id)) return 'edge';
  if (/^(firefox(_firefox)?|firefoxurl(-.+)?)$/.test(id)) return 'firefox';
  return undefined;
}
function systemBrowserIdentifier(): string | undefined {
  const query = (command: string, args: string[]) => {
    const result = spawnSync(command, args, { encoding: 'utf8', timeout: 5000 });
    return result.status === 0 ? result.stdout.trim() : undefined;
  };
  if (process.platform === 'darwin') {
    // Ask the OS for the current HTTPS handler without opening a URL or reading preference history.
    return query('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `
      ObjC.import('AppKit');
      const url = $.NSURL.URLWithString('https://www.douban.com/');
      const app = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL(url);
      ObjC.unwrap($.NSBundle.bundleWithURL(app).bundleIdentifier);
    `]);
  }
  if (process.platform === 'linux') return query('xdg-settings', ['get', 'default-web-browser']);
  if (process.platform === 'win32') {
    return query('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-ItemProperty "HKCU:\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice").ProgId'
    ]);
  }
  return undefined;
}
export function detectDefaultBrowser(): BrowserName {
  const identifier = systemBrowserIdentifier();
  if (!identifier) throw new Error('无法识别系统默认浏览器，请使用 --browser 明确指定');
  const browser = browserFromSystemIdentifier(identifier);
  if (!browser) throw new Error(`暂不支持默认浏览器 ${identifier}，请使用 --browser 明确指定`);
  return browser;
}
export function resolveLoginLaunchCommand(
  platform: NodeJS.Platform,
  browser?: BrowserName
): LoginLaunchCommand {
  if (platform === 'darwin') {
    return {
      command: 'open',
      args: browser
        ? ['-b', MAC_BROWSER_BUNDLE_IDS[browser], DOUBAN_LOGIN_URL]
        : [DOUBAN_LOGIN_URL]
    };
  }

  if (platform === 'linux') {
    const commands: Partial<Record<BrowserName, string>> = {
      chrome: 'google-chrome',
      edge: 'microsoft-edge',
      firefox: 'firefox'
    };
    const command = browser ? commands[browser] : undefined;
    if (browser && !command) {
      throw new Error(`当前平台暂不支持自动打开 ${normalizeBrowserSource(browser)}`);
    }
    return command
      ? { command, args: [DOUBAN_LOGIN_URL] }
      : { command: 'xdg-open', args: [DOUBAN_LOGIN_URL] };
  }

  if (platform === 'win32') {
    const commands: Partial<Record<BrowserName, string>> = {
      chrome: 'chrome',
      edge: 'msedge',
      firefox: 'firefox'
    };
    const command = browser ? commands[browser] : undefined;
    if (browser && !command) {
      throw new Error(`当前平台暂不支持自动打开 ${normalizeBrowserSource(browser)}`);
    }
    return {
      command: 'cmd',
      args: command
        ? ['/c', 'start', '', command, DOUBAN_LOGIN_URL]
        : ['/c', 'start', '', DOUBAN_LOGIN_URL]
    };
  }

  throw new Error('当前平台暂不支持自动打开浏览器登录流程');
}
export function openLoginPage(options: LoginOptions): void {
  const { command, args } = resolveLoginLaunchCommand(process.platform, options.browser);

  const opened = spawnSync(command, args, { stdio: 'ignore' });
  if (opened.error || opened.status !== 0) {
    const message = opened.error?.message || `exit code ${opened.status ?? 'unknown'}`;
    throw new Error(`打开浏览器失败: ${message}`);
  }
}
