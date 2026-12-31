/**
 * components/PhraseVerborgen.tsx: Solange eine Seite mit einer Phrase oder einem
 * Wiederherstellungscode offen ist, bleibt der Bildschirm vertraulich, danach
 * nicht mehr. Klappt das nicht, steht eine Warnung da. Dass der Schutz auf jeder
 * Seite wirklich gezeichnet wird, pruefen die Tests der Seiten.
 */
import fs from 'fs';
import path from 'path';
import React, { useLayoutEffect } from 'react';
import { Platform } from 'react-native';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockVerbergen = jest.fn(async (_an: boolean) => {});
jest.mock('phrasen-schutz', () => ({ verbergen: (an: boolean) => mockVerbergen(an) }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));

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
  expect(rufe()).toEqual([true, true]);
  await zweites();
  expect(rufe()).toEqual([true, true, false]);
  await (await zeige())();
  expect(rufe()).toEqual([true, true, false, true, false]);
});

it('neu gezeichnet ruft es nichts; beim Wechsel der Seite bleibt der Schutz an', async () => {
  let r: any;
  await act(async () => void (r = TestRenderer.create(<PhraseVerborgen key="a" />)));
  await act(async () => r.update(<PhraseVerborgen key="a" />));
  expect(rufe()).toEqual([true]);
  await act(async () => r.update(<PhraseVerborgen key="b" />));
  expect(rufe().at(-1)).toBe(true);
  await act(async () => r.unmount());
  expect(rufe().at(-1)).toBe(false);
});

it('scheitert der Schutz, steht eine Warnung da; die naechste Stelle versucht es wieder, auch wenn die erste noch offen ist', async () => {
  mockVerbergen.mockRejectedValueOnce(new Error('kein Modul'));
  let a: any, b: any;
  await act(async () => void (a = TestRenderer.create(<PhraseVerborgen />)));
  expect(JSON.stringify(a.toJSON())).toContain('common.nichtVerborgen');
  await act(async () => void (b = TestRenderer.create(<PhraseVerborgen />)));
  expect(b.toJSON()).toBeNull();
  expect(rufe()).toEqual([true, true]);
  // Scheitert das Ausschalten, ist das keine Meldung wert und kein Absturz.
  mockVerbergen.mockRejectedValueOnce(new Error('kein Modul'));
  await act(async () => {
    a.unmount();
    b.unmount();
  });
  expect(rufe()).toEqual([true, true, false]);
});

it('der Schutz ist angefordert, bevor das Geheimnis gezeichnet wird', async () => {
  // Der Layout-Effekt der Seite laeuft nach denen ihrer Kinder, aber vor dem
  // Zeichnen und vor jedem gewoehnlichen Effekt.
  let vorDemZeichnen: boolean[] = [];
  const Seite = () => {
    useLayoutEffect(() => void (vorDemZeichnen = rufe()), []);
    return <PhraseVerborgen />;
  };
  let r: any;
  await act(async () => void (r = TestRenderer.create(<Seite />)));
  expect(vorDemZeichnen).toEqual([true]);
  await act(async () => r.unmount());
});

it('keine Seite wird eingefroren, sonst gaebe sie unter einer anderen den Schutz ab', () => {
  const wurzel = path.join(__dirname, '..', '..');
  const dateien = ['app', 'components', 'contexts', 'lib', 'hooks', 'src', 'modules', 'store'].filter((d) => fs.existsSync(path.join(wurzel, d))).flatMap((d) =>
    (fs.readdirSync(path.join(wurzel, d), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__')).map((f) => path.join(wurzel, d, f))
  );
  expect(dateien.length).toBeGreaterThan(50);
  expect(dateien.filter((f) => /enableFreeze|freezeOnBlur|react-freeze/.test(fs.readFileSync(f, 'utf8')))).toEqual([]);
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
  // Bekannte Muster: Eingabefelder (Platzhaltertext oder Name des Werts) und
  // Anzeigen. Gezaehlt wird jedes Vorkommen. Aendert sich eine Zahl, ist die neue
  // Stelle anzusehen und zu schuetzen, bevor die Zahl hier steht. Wer Namen und
  // Texte benutzt, die hier fehlen, muss selbst daran denken.
  const zeichen = /onboarding\.importPlaceholder|pq\.phrasePlatzhalter|firma\.phraseEingeben|umzug\.codeEingabe|value=\{(\w+\.)?(phrase|mnemonic|seed|code|eingabe)\}|(?<![=\w])\{(\w+\.)?(phrase|mnemonic|seed)\}|codeAnzeige\(|(phrase|mnemonic)\.split\(/g;
  const treffer = dateien
    .map((f) => [f, fs.readFileSync(path.join(wurzel, f), 'utf8')] as const)
    .map(([f, text]) => [f, text.match(zeichen)?.length ?? 0, text.match(/<PhraseVerborgen \/>/g)?.length ?? 0] as const)
    .filter(([, phrasen, schutz]) => phrasen || schutz);
  expect(treffer.map(([f, phrasen, schutz]) => `${f} ${phrasen} ${schutz}`).sort()).toEqual([
    'app/onboarding.tsx 1 1',
    'app/quantenschutz.tsx 2 1',
    'app/schluessel-wiederherstellen.tsx 2 1',
    'app/tresor.tsx 2 1',
    'app/umzug.tsx 2 1',
    'app/unternehmen.tsx 2 1',
    'app/wallet-holen.tsx 2 1',
    'app/wiederherstellungscode.tsx 3 1',
    'components/PhraseSichern.tsx 1 1',
  ]);
});
