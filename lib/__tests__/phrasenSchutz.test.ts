/**
 * modules/phrasen-schutz: Die Bruecke zum nativen Teil gibt Text, Frist und
 * Schalter unveraendert weiter, meldet Fehler und laedt das Modul erst beim ersten Aufruf.
 */
const mockNativ = { kopieren: jest.fn(async (_t: string, _ms: number) => {}), leerenWennNoch: jest.fn(async (_t: string) => 'geleert'), verbergen: jest.fn(async (_an: boolean) => {}) };
const mockLade = jest.fn((_name: string) => mockNativ);
jest.mock('expo-modules-core', () => ({ requireNativeModule: (name: string) => mockLade(name) }));

import { kopieren, leerenWennNoch, verbergen } from 'phrasen-schutz';

it('laedt das Modul erst beim ersten Aufruf; fehlt es, scheitert das Kopieren als Promise', async () => {
  expect(mockLade).not.toHaveBeenCalled();
  mockLade.mockImplementationOnce(() => {
    throw new Error('Modul fehlt');
  });
  await expect(kopieren('a b', 1000)).rejects.toThrow('Modul fehlt');
  await kopieren('a b', 1000);
  expect(await leerenWennNoch('a b')).toBe('geleert');
  expect(mockLade.mock.calls).toEqual([['PhrasenSchutz'], ['PhrasenSchutz']]);
  expect(mockNativ.kopieren.mock.calls).toEqual([['a b', 1000]]);
  expect(mockNativ.leerenWennNoch.mock.calls).toEqual([['a b']]);
});

it('ein Fehler des Systems kommt beim Aufrufer an', async () => {
  mockNativ.leerenWennNoch.mockRejectedValueOnce(new Error('Zwischenablage'));
  await expect(leerenWennNoch('a b')).rejects.toThrow('Zwischenablage');
});

it('verbergen schaltet ein und aus; fehlt das Modul, scheitert es als Promise, nicht beim Zeichnen der Seite', async () => {
  await verbergen(true);
  await verbergen(false);
  expect(mockNativ.verbergen.mock.calls).toEqual([[true], [false]]);
  mockLade.mockImplementationOnce(() => {
    throw new Error('Modul fehlt');
  });
  let frisch!: typeof import('phrasen-schutz');
  jest.isolateModules(() => {
    frisch = require('phrasen-schutz');
  });
  await expect(frisch.verbergen(true)).rejects.toThrow('Modul fehlt');
});
