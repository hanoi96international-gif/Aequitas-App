/**
 * components/PhraseVerborgen.tsx: Solange eine Phrase oder ein
 * Wiederherstellungscode zu sehen ist, bleibt der Bildschirm vertraulich,
 * danach nicht mehr. Jede Seite damit hat eines.
 */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { Platform } from 'react-native';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockVerbergen = jest.fn(async (_an: boolean) => {});
jest.mock('phrasen-schutz', () => ({ verbergen: (an: boolean) => mockVerbergen(an) }));

import PhraseVerborgen from '../../components/PhraseVerborgen';

const rufe = () => mockVerbergen.mock.calls.map(([an]) => an);
const zeige = async () => {
  let r: any;
  await act(async () => void (r = TestRenderer.create(<PhraseVerborgen />)));
  return () => act(async () => r.unmount());
};

beforeEach(() => {
  mockVerbergen.mockClear();
  Platform.OS = 'android';
});

it('schuetzt vom ersten bis zum letzten, das zu sehen ist', async () => {
  const erstes = await zeige();
  expect(rufe()).toEqual([true]);
  const zweites = await zeige();
  await erstes();
  expect(rufe()).toEqual([true]);
  await zweites();
  expect(rufe()).toEqual([true, false]);
  await (await zeige())();
  expect(rufe()).toEqual([true, false, true, false]);
});

it('scheitert der Schutz, bleibt die Seite stehen; die naechste versucht es wieder', async () => {
  mockVerbergen.mockRejectedValueOnce(new Error('kein Modul'));
  await (await zeige())();
  await (await zeige())();
  expect(rufe()).toEqual([true, false, true, false]);
});

it('im Browser gibt es das Modul nicht', async () => {
  Platform.OS = 'web';
  await (await zeige())();
  expect(rufe()).toEqual([]);
});

it('Missbrauch: jede Seite, die eine Phrase oder einen Code zeigt oder annimmt, ist geschuetzt', () => {
  const wurzel = path.join(__dirname, '..', '..');
  const dateien = ['app', 'components'].flatMap((d) =>
    (fs.readdirSync(path.join(wurzel, d), { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx')).map((f) => path.join(d, f))
  );
  // Eingabefelder (Platzhaltertext) und Anzeigen einer Phrase; der Code steht
  // immer neben seinem Eingabefeld.
  const zeichen = /onboarding\.importPlaceholder|pq\.phrasePlatzhalter|firma\.phraseEingeben|umzug\.codeEingabe|\{(neu\.)?phrase\}\s*<\/Text>|phrase\.split\(' '\)\.map/g;
  const treffer = dateien
    .map((f) => [f, fs.readFileSync(path.join(wurzel, f), 'utf8')] as const)
    .map(([f, text]) => [f, text.match(zeichen)?.length ?? 0, text.match(/<PhraseVerborgen \/>/g)?.length ?? 0] as const)
    .filter(([, phrasen, schutz]) => phrasen || schutz);
  expect(treffer.map(([f, phrasen, schutz]) => `${f} ${phrasen} ${schutz}`).sort()).toEqual([
    'app/onboarding.tsx 1 1',
    'app/quantenschutz.tsx 1 1',
    'app/schluessel-wiederherstellen.tsx 1 1',
    'app/tresor.tsx 1 1',
    'app/umzug.tsx 1 1',
    'app/unternehmen.tsx 1 1',
    'app/wiederherstellungscode.tsx 1 1',
    'components/PhraseSichern.tsx 1 1',
  ]);
});
