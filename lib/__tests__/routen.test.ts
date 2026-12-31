/**
 * Jede Seite unter app/ steht in app/_layout.tsx im richtigen Block: onboarding
 * nur ohne Wallet, alle anderen nur mit Wallet. Eine Seite, die dort fehlt,
 * oeffnet der Router trotzdem, aber ohne diese Bedingung.
 */
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

test('app/_layout.tsx nennt jede Seite, und zwar im Block mit Wallet', () => {
  const app = join(__dirname, '../../app');
  const seiten = readdirSync(app).filter((d) => d !== '_layout.tsx').map((d) => d.replace('.tsx', ''));
  const layout = readFileSync(join(app, '_layout.tsx'), 'utf8');
  const block = (bedingung: string) => {
    const teile = layout.split(`<Stack.Protected guard={${bedingung}}>`);
    expect(teile).toHaveLength(2);
    return [...teile[1].split('</Stack.Protected>')[0].matchAll(/<Stack\.Screen name="([^"]+)"/g)].map((m) => m[1]);
  };
  expect(block('!address')).toEqual(['onboarding']);
  expect(block('!!address').sort()).toEqual(seiten.filter((s) => s !== 'onboarding').sort());
});
