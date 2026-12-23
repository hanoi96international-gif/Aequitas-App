/**
 * components/PhraseSichern.tsx: Die Phrase steht mit nummerierten Woertern da.
 * Kopiert bleibt sie 45 s in der Zwischenablage. Laesst sich die Ablage dann
 * nicht lesen (App im Hintergrund oder ohne Fokus), leert die App sie bei der
 * Rueckkehr. Was die Person inzwischen kopiert hat, bleibt.
 */
import React from 'react';
import { Alert, AppState, Platform } from 'react-native';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

let mockAblage = '';
// Wie Android ohne Fokus: Zu lesen ist die Ablage dann leer.
let mockLesbar = true;
const mockSchreiben = jest.fn(async (t: string) => void (mockAblage = t));
const mockLesen = jest.fn(async () => (mockLesbar ? mockAblage : ''));
jest.mock('expo-clipboard', () => ({ setStringAsync: (t: string) => mockSchreiben(t), getStringAsync: () => mockLesen() }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => (k === 'onboarding.kopiertFrist' ? 'nach {s} s' : k) }) }));

import PhraseSichern, { LEER_HOECHSTENS_MS, LEER_NACHFRIST_MS, LEER_VERSUCHE, LEER_VERSUCH_MS, ZWISCHENABLAGE_MS } from '../../components/PhraseSichern';

const PHRASE = Array.from({ length: 12 }, (_, i) => `wort${i + 1}`).join(' ');
const onGesichert = jest.fn();
let r: any;
const mitId = (id: string) => r.root.find((n: any) => n.props?.testID === id && n.props.onPress);
const kopieren = () => act(async () => void (await mitId('phrase-kopieren').props.onPress()));
const warte = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
// Wer gerade auf den Zustand der App hoert; melde setzt ihn und ruft alle auf wie das System.
let hoerer: [string, (stand?: any) => void][] = [];
const melde = (art: string, stand?: string) =>
  act(async () => {
    if (art === 'change') (AppState as any).currentState = stand;
    for (const [a, h] of [...hoerer]) if (a === art) h(stand);
    await jest.advanceTimersByTimeAsync(0);
  });
const system = Platform.OS;
const zeige = (gesichert: boolean) => <PhraseSichern phrase={PHRASE} warnung="warnung" bestaetigung="gesichert" kopiert="hinweis" gesichert={gesichert} onGesichert={onGesichert} testID="haken" />;

beforeEach(async () => {
  jest.useFakeTimers();
  mockAblage = '';
  mockLesbar = true;
  hoerer = [];
  mockSchreiben.mockClear();
  mockLesen.mockClear();
  mockLesen.mockImplementation(async () => (mockLesbar ? mockAblage : ''));
  onGesichert.mockClear();
  (AppState as any).currentState = 'active';
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((art: string, h: any) => {
    const eintrag: [string, any] = [art, h];
    hoerer.push(eintrag);
    return { remove: () => void (hoerer = hoerer.filter((x) => x !== eintrag)) };
  }) as any);
  await act(async () => {
    r = TestRenderer.create(zeige(false));
  });
});
afterEach(async () => {
  act(() => r.unmount());
  // Ein noch wartendes Leeren zu Ende bringen: Es gilt fuer das ganze Modul.
  mockAblage = 'etwas anderes';
  mockLesbar = true;
  await warte(ZWISCHENABLAGE_MS + LEER_HOECHSTENS_MS + LEER_NACHFRIST_MS);
  expect(hoerer).toHaveLength(0);
  Platform.OS = system;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('zeigt Warnung und alle Woerter mit ihrer Nummer', () => {
  const texte = r.root.findAll((n: any) => n.type === 'Text').map((n: any) => [n.props.children].flat().join(''));
  for (const w of ['warnung', 'gesichert']) expect(texte).toContain(w);
  const ab = texte.indexOf('1');
  expect(texte.slice(ab, ab + 24)).toEqual(PHRASE.split(' ').flatMap((w, i) => [String(i + 1), w]));
});

it('das Haekchen ist ein Kaestchen mit Zustand; Tippen schaltet um, an wie aus', async () => {
  for (const an of [false, true]) {
    await act(async () => r.update(zeige(an)));
    const h = mitId('haken').props;
    expect(h.accessibilityRole).toBe('checkbox');
    expect(h.accessibilityState).toEqual({ checked: an });
    onGesichert.mockClear();
    await act(async () => h.onPress());
    expect(onGesichert).toHaveBeenCalledTimes(1);
  }
});

it('leert die Zwischenablage 45 s nach dem Kopieren, auch wenn die Seite dann weg ist', async () => {
  expect(ZWISCHENABLAGE_MS).toBe(45_000);
  await kopieren();
  expect(Alert.alert).toHaveBeenCalledWith('common.copied', 'hinweis nach 45 s');
  act(() => r.unmount());
  await warte(44_999);
  expect(mockAblage).toBe(PHRASE);
  await warte(1);
  expect(mockAblage).toBe('');
  expect(hoerer).toHaveLength(0);
});

it.each([
  ['Android mit dem Fokus', 'android', 'focus', undefined],
  ['Android beim Aktivwerden', 'android', 'change', 'active'],
  ['iOS beim Aktivwerden', 'ios', 'change', 'active'],
])('Missbrauch: ist die Ablage nach der Frist nicht lesbar, wird sie bei der Rueckkehr geleert (%s)', async (_name, os, art, stand) => {
  Platform.OS = os as any;
  await kopieren();
  mockLesbar = false;
  await melde('change', 'background');
  await warte(45_000);
  // Auf Android fehlt beim Aktivwerden manchmal noch der Fokus.
  if (os === 'android') await melde('change', 'active');
  mockLesbar = true;
  await melde('change', 'background');
  expect(mockAblage).toBe(PHRASE);
  await melde(art, stand);
  expect(mockAblage).toBe('');
  expect(hoerer).toHaveLength(0);
});

it('auf iOS gibt es kein Ereignis focus; die App hoert nur auf Android darauf', async () => {
  mockLesbar = false;
  await melde('change', 'background');
  for (const [os, arten] of [['ios', ['change']], ['android', ['change', 'focus']]] as const) {
    Platform.OS = os;
    await kopieren();
    await warte(45_000);
    expect(hoerer.map(([a]) => a)).toEqual(arten);
  }
});

it('scheitert das Lesen oder das Leeren, folgt der naechste Versuch', async () => {
  await kopieren();
  mockLesen.mockRejectedValueOnce(new Error('Zwischenablage'));
  await warte(45_000);
  mockSchreiben.mockRejectedValueOnce(new Error('Zwischenablage'));
  await melde('change', 'active');
  expect(mockAblage).toBe(PHRASE);
  await melde('change', 'active');
  expect(mockAblage).toBe('');
});

it('Grenze: nach zehn Versuchen hoert die App auf', async () => {
  expect(LEER_VERSUCHE).toBe(10);
  Platform.OS = 'android';
  mockLesbar = false;
  await kopieren();
  await warte(45_000);
  for (let i = 0; i < 20; i++) await melde('change', 'active');
  expect(mockLesen).toHaveBeenCalledTimes(10);
  expect(hoerer).toHaveLength(0);
});

it.each([['leer', async () => ''], ['haengt', () => new Promise<string>(() => {})]])('Grenze: spaetestens nach einer Stunde hoert die App auf (Lesen %s)', async (_name, lesen) => {
  expect(LEER_HOECHSTENS_MS + LEER_NACHFRIST_MS).toBe(3_605_000);
  Platform.OS = 'android';
  await kopieren();
  mockLesen.mockImplementation(lesen);
  await warte(45_000 + 3_604_999);
  expect(hoerer).toHaveLength(2);
  await warte(1);
  expect(hoerer).toHaveLength(0);
});

it('ist die Stunde bei der Rueckkehr schon um, leert die App noch, sobald sie den Fokus hat', async () => {
  Platform.OS = 'android';
  mockLesbar = false;
  await kopieren();
  await warte(45_000);
  await melde('change', 'active');
  await warte(3_600_000);
  mockLesbar = true;
  await melde('focus');
  expect(mockAblage).toBe('');
});

it('Missbrauch: Aktivwerden und Fokus zugleich leeren nur einmal; was die Person danach kopiert, bleibt', async () => {
  Platform.OS = 'android';
  mockLesbar = false;
  await kopieren();
  await warte(45_000);
  const lies: ((t: string) => void)[] = [];
  mockLesen.mockImplementation(() => new Promise<string>((gib) => lies.push(gib)));
  await melde('change', 'active');
  await melde('focus');
  await act(async () => lies[0](PHRASE));
  expect(mockAblage).toBe('');
  mockAblage = 'etwas anderes';
  await act(async () => lies.slice(1).forEach((l) => l(PHRASE)));
  expect(mockAblage).toBe('etwas anderes');
  expect(hoerer).toHaveLength(0);
});

it('kommt der Fokus, waehrend die App noch leer liest, liest sie gleich noch einmal', async () => {
  Platform.OS = 'android';
  mockLesbar = false;
  await kopieren();
  await warte(45_000);
  let lies: (t: string) => void = () => {};
  mockLesen.mockImplementationOnce(() => new Promise<string>((gib) => (lies = gib)));
  await melde('change', 'active');
  mockLesbar = true;
  await melde('focus');
  await act(async () => lies(''));
  expect(mockAblage).toBe('');
  expect(hoerer).toHaveLength(0);
});

it.each(['Lesen', 'Leeren'])('Missbrauch: haengt das %s, gibt die App den Versuch auf und leert beim naechsten; die spaete Antwort leert nichts mehr', async (was) => {
  expect(LEER_VERSUCH_MS).toBe(60_000);
  Platform.OS = 'android';
  await kopieren();
  let spaet: () => void = () => {};
  if (was === 'Lesen') mockLesen.mockImplementationOnce(() => new Promise<string>((gib) => (spaet = () => gib(PHRASE))));
  else mockSchreiben.mockImplementationOnce(() => new Promise<undefined>((gib) => (spaet = () => gib(undefined))));
  await warte(45_000 + 59_999);
  await melde('change', 'active');
  expect(mockAblage).toBe(PHRASE);
  await warte(1);
  expect(mockAblage).toBe('');
  expect(hoerer).toHaveLength(0);
  mockAblage = 'etwas anderes';
  await act(async () => spaet());
  await warte(1);
  expect(mockAblage).toBe('etwas anderes');
});

it('haengt das Lesen und kommt keine Rueckkehr dazwischen, leert die naechste', async () => {
  await kopieren();
  mockLesen.mockImplementationOnce(() => new Promise<string>(() => {}));
  await warte(45_000 + 60_000);
  expect(mockAblage).toBe(PHRASE);
  await melde('change', 'active');
  expect(mockAblage).toBe('');
});

it('Missbrauch: geht die App auf iOS waehrend des Lesens in den Hintergrund, gilt ein leeres Ergebnis nicht', async () => {
  Platform.OS = 'ios';
  await kopieren();
  for (const zurueck of [false, true]) {
    let lies: (t: string) => void = () => {};
    mockLesen.mockImplementationOnce(() => new Promise<string>((gib) => (lies = gib)));
    if (!zurueck) await warte(45_000);
    else await melde('change', 'active');
    await melde('change', 'inactive');
    await melde('change', 'background');
    if (!zurueck) {
      await act(async () => lies(''));
      expect(mockAblage).toBe(PHRASE);
    } else {
      // Schon wieder vorn, bevor die leere Antwort kommt.
      await melde('change', 'active');
      await act(async () => lies(''));
    }
  }
  expect(mockAblage).toBe('');
  expect(hoerer).toHaveLength(0);
});

it('auf iOS gilt ein leeres Ergebnis nach der Rueckkehr wieder; die App fragt nicht weiter', async () => {
  Platform.OS = 'ios';
  mockLesbar = false;
  await kopieren();
  await melde('change', 'background');
  await warte(45_000);
  expect(hoerer).toHaveLength(1);
  await melde('change', 'active');
  await melde('change', 'active');
  expect(mockLesen).toHaveBeenCalledTimes(2);
  expect(hoerer).toHaveLength(0);
});

it('Missbrauch: lehnt die Person auf iOS das Lesen ab, fragt die App nicht noch einmal', async () => {
  Platform.OS = 'ios';
  await kopieren();
  mockAblage = 'aus einer anderen App';
  let lies: (t: string) => void = () => {};
  mockLesen.mockImplementationOnce(() => new Promise<string>((gib) => (lies = gib)));
  await warte(45_000);
  // Die Frage des Systems macht die App kurz inaktiv.
  await melde('change', 'inactive');
  await melde('change', 'active');
  await act(async () => lies(''));
  await melde('change', 'active');
  expect(mockLesen).toHaveBeenCalledTimes(1);
  expect(mockAblage).toBe('aus einer anderen App');
  expect(hoerer).toHaveLength(0);
});

it('zweimal kopiert: Es gilt die Frist der letzten Kopie, und es bleibt ein Leeren', async () => {
  await kopieren();
  await warte(30_000);
  await kopieren();
  await warte(44_999);
  expect(mockAblage).toBe(PHRASE);
  await warte(1);
  expect(mockAblage).toBe('');
  expect(mockLesen).toHaveBeenCalledTimes(1);
});

it('scheitert ein zweites Kopieren, wird die erste Kopie trotzdem geleert', async () => {
  await kopieren();
  mockSchreiben.mockRejectedValueOnce(new Error('Zwischenablage'));
  await kopieren();
  await warte(45_000);
  expect(mockAblage).toBe('');
});

it('wer waehrend des Leerens neu kopiert, behaelt die neue Kopie bis zu ihrer Frist', async () => {
  await kopieren();
  let lies: (t: string) => void = () => {};
  mockLesen.mockImplementationOnce(() => new Promise<string>((gib) => (lies = gib)));
  await warte(45_000);
  await kopieren();
  await act(async () => lies(PHRASE));
  expect(mockAblage).toBe(PHRASE);
  await warte(45_000);
  expect(mockAblage).toBe('');
});

it('laesst stehen, was die Person inzwischen kopiert hat', async () => {
  await kopieren();
  mockAblage = 'etwas anderes';
  await warte(45_000);
  expect(mockAblage).toBe('etwas anderes');
  expect(mockSchreiben).toHaveBeenCalledTimes(1);
  expect(hoerer).toHaveLength(0);
});

it('scheitert das Kopieren, heisst es nicht "Kopiert"', async () => {
  mockSchreiben.mockRejectedValueOnce(new Error('Zwischenablage'));
  await kopieren();
  expect((Alert.alert as jest.Mock).mock.calls).toEqual([['common.failedTryAgain']]);
  await warte(45_000);
  expect(mockLesen).not.toHaveBeenCalled();
});
