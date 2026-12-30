import { debug } from '../utils/debug.js';
import { cleanText, fetchHtml, fetchHtmlPage } from './common.js';

const HOME = 'https://www.douban.com/';

export interface CurrentUserProfile {
  id: string;
  name: string;
  url: string;
}

function profile(id: string, name: string): CurrentUserProfile {
  return { id, name: name || id, url: `${HOME}people/${id}/` };
}

/** Only the account navigation link identifies the viewer; other links can be friends. */
function parseMineAnchor(html: string) {
  const match = html.match(/<a[^>]*class=["'][^"']*\blnk-mine\b[^"']*["'][^>]*href=["']https:\/\/www\.douban\.com\/people\/([^/"']+)\/["'][^>]*>([\s\S]*?)<\/a>/i)
    ?? html.match(/<a[^>]*href=["']https:\/\/www\.douban\.com\/people\/([^/"']+)\/["'][^>]*class=["'][^"']*\blnk-mine\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
  return match ? profile(match[1], cleanText(match[2])) : null;
}

function profileName(html: string) {
  const heading = cleanText(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1])
    .replace(/\s*[（(]\s*(?:添加签名档|编辑)\s*[）)]\s*$/, '').trim();
  return heading || cleanText(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1])
    .replace(/\s*的豆瓣\s*$/, '').trim();
}

export async function getCurrentUserProfile(cookies: string): Promise<CurrentUserProfile> {
  const headers = { Referer: HOME, Cookie: cookies };
  const { url, html } = await fetchHtmlPage(`${HOME}mine/`, headers);
  const target = URL.parse(url);
  if (target?.protocol === 'https:' && target.hostname === 'www.douban.com') {
    const id = target.pathname.match(/^\/people\/([^/]+)\/?$/)?.[1];
    if (id) return profile(id, profileName(html));
  }

  const account = parseMineAnchor(html);
  if (account) return account;
  debug('account', '/mine/ 页面未提供可靠的当前账号标记');
  const fallback = parseMineAnchor(await fetchHtml(HOME, headers));
  if (!fallback) throw new Error('无法识别当前登录用户，请重新登录后重试');
  return fallback;
}
