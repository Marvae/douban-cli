import { Command } from 'commander';
import { afterEach, expect, it, vi } from 'vitest';
import { registerCalendarCommand } from '../commands/calendar.ts';

vi.mock('../commands/collection.js', () => ({
  resolveCollectionTarget: async () => ({ userId: 'fixture-user', cookies: 'fixture-session' })
}));
vi.mock('../api/collection.js', () => ({
  getUserCollectionPageWithSession: async () => ({ items: [{ id: '123' }], nextStart: null, warnings: [] })
}));
vi.mock('../utils/timing.js', () => ({ sleep: async () => {} }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

async function run(premiere: string, { secondTime = '2024-12-30T13:00:00Z', omit, detail }: {
  secondTime?: string | null; omit?: number; detail?: Record<string, unknown>
} = {}) {
  const show = { id: 7, name: 'Example', network: { name: 'TV', country: { code: 'KR' } } };
  const fetchMock = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ id: '123', title: '示例剧', type: 'tv', countries: ['韩国'],
      aka: ['Example Part 2'], pubdate: [`${premiere}(韩国)`], episodes_info: '更新至2集', episodes_count: 3, ...detail }))
    .mockResolvedValueOnce(Response.json([{ show: { ...show, id: 8, network: { country: { code: 'CN' } } } }, { show }]))
    .mockResolvedValueOnce(Response.json({ ...show, _embedded: { episodes: [
      { season: 1, number: 1, airdate: '2024-12-29', airstamp: '2024-12-29T11:00:00Z' },
      { season: 2, number: 1, airdate: '2024-12-30', airstamp: '2024-12-30T13:00:00Z' },
      { season: 2, number: 2, airdate: '2024-12-30', airstamp: secondTime },
      { season: 2, number: 3, airdate: '2025-01-01', airstamp: '2024-12-31T16:30:00Z' }
    ].filter(ep => ep.number !== omit) } }));
  vi.stubGlobal('fetch', fetchMock);
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const cli = new Command();
  registerCalendarCommand(cli);
  await cli.parseAsync(['node', 'douban', 'calendar', '--watching', '--from', '2024-12-29', '--days', '4', '--json']);
  return { data: JSON.parse(String(stdout.mock.calls[0][0])), calls: fetchMock.mock.calls };
}

it('isolates the matched season, groups double releases and handles Beijing midnight without filling gaps', async () => {
  const { data, calls } = await run('2024-12-30');
  expect(data.items[0]).toMatchObject({ schedule_status: 'available', season: 2, airings: [
    { date: '2024-12-30', time: '21:00', episodes: [1, 2] },
    { date: '2025-01-01', time: '00:30', episodes: [3] }
  ] });
  expect(String(calls[2][0])).toContain('/shows/7?');
  for (const [input, init] of calls) {
    expect(String(input)).not.toContain('fixture-user');
    expect(new Headers(init?.headers).has('cookie')).toBe(false);
  }
});

it('keeps dated episodes but marks a missing time as incomplete even when the finale has a date', async () => {
  const { data } = await run('2024-12-30', { secondTime: null });
  expect(data.partial).toBe(true);
  expect(data.items[0].schedule_status).toBe('partial');
  expect(data.items[0].airings.map((slot: { episodes: number[] }) => slot.episodes)).toEqual([[1], [3]]);
  expect(data.items[0].final_date).toBeUndefined();
  expect(process.exitCode).toBe(2);
});

it('flags an internal gap but not an unlisted future tail', async () => {
  const { data } = await run('2024-12-30', { omit: 2 });
  expect(data.partial).toBe(true);
  expect(data.items[0].airings).toHaveLength(2);
  expect(data.items[0].final_date).toBeUndefined();
  expect(process.exitCode).toBe(2);
});

it('does not infer gaps beyond the last announced episode', async () => {
  const { data } = await run('2024-12-30', { omit: 3 });
  expect(data.partial).toBe(false);
  expect(data.items[0].final_date).toBeUndefined();
});

it('keeps Douban progress but withholds the schedule when the season premiere does not match', async () => {
  const { data, calls } = await run('2024-12-31', { detail: {
    episodes_info: '', last_episode_number: 2, genres: ['真人秀', null], vendors: [{ title: '示例平台' }]
  } });
  expect(data).toMatchObject({ partial: true, items: [{
    episodes_info: '', last_episode_number: 2, genres: ['真人秀'], vendors: ['示例平台'],
    schedule_status: 'unavailable', airings: []
  }] });
  expect(calls).toHaveLength(3);
  expect(process.exitCode).toBe(2);
});
