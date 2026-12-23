import { expect, it } from 'vitest';
import { isLookBeingSaved, lookSavesSettled, lookTurn, queueLookSave } from './lookSaves';

const settle = () => new Promise((r) => setTimeout(r, 0));

it('a turn keeps later saves waiting until its block ends, also by a throw', async () => {
  const log: string[] = [];
  const act = async (): Promise<void> => {
    using _turn = await lookTurn('a');
    log.push('read');
    await settle();
    log.push('write');
    throw new Error('no');
  };
  const acting = act().catch(() => log.push('failed'));
  const saving = queueLookSave('a', async () => log.push('save'));
  await Promise.all([acting, saving]);
  expect(log.slice(0, 2)).toEqual(['read', 'write']);
  expect(log).toContain('save');
  await lookSavesSettled('a');
  expect(isLookBeingSaved('a')).toBe(false);
});

it('a failed save does not stop what waits behind it', async () => {
  const failing = queueLookSave('a', async () => {
    await settle();
    throw new Error('disk full');
  });
  const next = queueLookSave('a', async () => 'saved');
  await expect(failing).rejects.toThrow('disk full');
  await expect(next).resolves.toBe('saved');
});

it('turns over overlapping looks, asked for in opposite orders, both come', async () => {
  const log: string[] = [];
  const act = async (name: string, ...looks: string[]): Promise<void> => {
    using _turn = await lookTurn(...looks);
    log.push(`${name} in`);
    await settle();
    log.push(`${name} out`);
  };
  await Promise.all([act('1', 'a', 'b'), act('2', 'b', 'a', 'a')]);
  expect(log).toEqual(['1 in', '1 out', '2 in', '2 out']);
});
