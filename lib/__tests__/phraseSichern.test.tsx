/**
 * components/PhraseSichern.tsx: Die Phrase steht mit nummerierten Woertern da.
 * Kopiert bleibt sie 45 s in der Zwischenablage. iOS loescht sie dann selbst;
 * auf Android leert die App sie, notfalls erst bei der Rueckkehr (App im
 * Hintergrund oder ohne Fokus). Was die Person inzwischen kopiert hat, bleibt.
 * In ein Log geraet die Phrase in keinem dieser Faelle.
 */
import React from 'react';
import { Alert, AppState, Platform } from 'react-native';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

let mockAblage = '';
// Wie Android ohne Fokus: Zu lesen ist die Ablage dann nicht.
let mockLesbar = true;
// Wie modules/phrasen-schutz auf Android: vergleicht und leert in einem Schritt.
const leere = async (t: string): Promise<string> => {
  if (!mockLesbar || !mockAblage) return 'unlesbar';
  if (mockAblage !== t) return 'fremd';
  mockAblage = '';
  return 'geleert';
};
const mockKopieren = jest.fn(async (t: string, _ms: number) => void (mockAblage = t));
const mockLeeren = jest.fn(leere);
jest.mock('phrasen-schutz', () => ({ kopieren: (t: string, ms: number) => mockKopieren(t, ms), leerenWennNoch: (t: string) => mockLeeren(t), verbergen: async () => undefined }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => (k === 'onboarding.kopiertFrist' ? 'nach {s} s' : k) }) }));

import PhraseVerborgen from '../../components/PhraseVerborgen';
import PhraseSichern, { LEER_HOECHSTENS_MS, LEER_NACHFRIST_MS, LEER_VERSUCHE, LEER_VERSUCH_MS, ZWISCHENABLAGE_MS } from '../../components/PhraseSichern';

const PHRASE = Array.from({ length: 12 }, (_, i) => `wort${i + 1}`).join(' ');
const onGesichert = jest.fn();
let r: any;
const LOGS = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;
let geloggt: string[] = [];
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
  mockKopieren.mockClear();
  mockLeeren.mockClear();
  mockLeeren.mockImplementation(leere);
  Platform.OS = 'android';
  onGesichert.mockClear();
  (AppState as any).currentState = 'active';
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  geloggt = [];
  for (const art of LOGS) jest.spyOn(console, art).mockImplementation((...was: unknown[]) => void geloggt.push(was.map((w) => (w instanceof Error ? w.message : typeof w === 'string' ? w : (JSON.stringify(w) ?? ''))).join(' ')));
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
  expect(geloggt.filter((z) => /wort\d/.test(z))).toEqual([]); // auch kein einzelnes Wort
  Platform.OS = system;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('zeigt Warnung und alle Woerter mit ihrer Nummer', () => {
  const texte = r.root.findAll((n: any) => n.type === 'Text').map((n: any) => [n.props.children].flat().join(''));
  for (const w of ['warnung', 'gesichert']) expect(texte).toContain(w);
  // Schutz vor Bildschirmfotos neben den Woertern.
  expect(r.root.findAllByType(PhraseVerborgen)).toHaveLength(1);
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

it('Android: leert die Zwischenablage 45 s nach dem Kopieren, auch wenn die Seite dann weg ist', async () => {
  expect(ZWISCHENABLAGE_MS).toBe(45_000);
  await kopieren();
  expect(Alert.alert).toHaveBeenCalledWith('common.copied', 'hinweis nach 45 s onboarding.kopiertOffen');
  act(() => r.unmount());
  await warte(44_999);
  expect(mockAblage).toBe(PHRASE);
  await warte(1);
  expect(mockAblage).toBe('');
  expect(hoerer).toHaveLength(0);
});

it('iOS: gibt dem System die Frist mit und liest die Zwischenablage nie', async () => {
  Platform.OS = 'ios';
  await kopieren();
  expect(mockKopieren.mock.calls).toEqual([[PHRASE, 45_000]]);
  expect(Alert.alert).toHaveBeenCalledWith('common.copied', 'hinweis nach 45 s');
  await warte(45_000 + LEER_HOECHSTENS_MS);
  await melde('change', 'active');
  expect(mockLeeren).not.toHaveBeenCalled();
  expect(hoerer).toHaveLength(0);
});

it.each([
  ['dem Fokus', 'focus', undefined],
  ['dem Aktivwerden', 'change', 'active'],
])('Missbrauch: ist die Ablage nach der Frist nicht lesbar, wird sie bei der Rueckkehr geleert (mit %s)', async (_name, art, stand) => {
  await kopieren();
  mockLesbar = false;
  await melde('change', 'background');
  await warte(45_000);
  // Beim Aktivwerden fehlt manchmal noch der Fokus.
  await melde('change', 'active');
  mockLesbar = true;
  await melde('change', 'background');
  expect(mockAblage).toBe(PHRASE);
  await melde(art, stand);
  expect(mockAblage).toBe('');
  expect(hoerer).toHaveLength(0);
});

it('scheitert das Leeren, folgt der naechste Versuch', async () => {
  await kopieren();
  mockLeeren.mockRejectedValueOnce(new Error(`Zwischenablage: ${PHRASE}`));
  await warte(45_000);
  expect(mockAblage).toBe(PHRASE);
  await melde('change', 'active');
  expect(mockAblage).toBe('');
});

it('Grenze: nach zehn Versuchen hoert die App auf', async () => {
  expect(LEER_VERSUCHE).toBe(10);
  mockLesbar = false;
  await kopieren();
  await warte(45_000);
  for (let i = 0; i < 20; i++) await melde('change', 'active');
  expect(mockLeeren).toHaveBeenCalledTimes(10);
  expect(hoerer).toHaveLength(0);
});

it.each([['unlesbar', async () => 'unlesbar'], ['haengt', () => new Promise<string>(() => {})]])('Grenze: spaetestens nach einer Stunde hoert die App auf (%s)', async (_name, antwort) => {
  expect(LEER_HOECHSTENS_MS + LEER_NACHFRIST_MS).toBe(3_605_000);
  await kopieren();
  mockLeeren.mockImplementation(antwort);
  await warte(45_000 + 3_604_999);
  expect(hoerer).toHaveLength(2);
  await warte(1);
  expect(hoerer).toHaveLength(0);
});

it('ist die Stunde bei der Rueckkehr schon um, leert die App noch, sobald sie den Fokus hat', async () => {
  mockLesbar = false;
  await kopieren();
  await warte(45_000);
  await melde('change', 'active');
  await warte(3_600_000);
  mockLesbar = true;
  await melde('focus');
  expect(mockAblage).toBe('');
});

it('kommt der Fokus, waehrend ein Versuch noch laeuft, folgt gleich noch einer, nie zwei zugleich', async () => {
  mockLesbar = false;
  await kopieren();
  await warte(45_000);
  let antworte: (t: string) => void = () => {};
  mockLeeren.mockImplementationOnce(() => new Promise<string>((gib) => (antworte = gib)));
  await melde('change', 'active');
  mockLesbar = true;
  await melde('focus');
  expect(mockLeeren).toHaveBeenCalledTimes(2);
  expect(mockAblage).toBe(PHRASE);
  await act(async () => antworte('unlesbar'));
  expect(mockAblage).toBe('');
  expect(hoerer).toHaveLength(0);
});

it('haengt das Leeren, gibt die App den Versuch nach 60 s auf und leert bei der naechsten Rueckkehr', async () => {
  expect(LEER_VERSUCH_MS).toBe(60_000);
  await kopieren();
  mockLeeren.mockImplementationOnce(() => new Promise<string>(() => {}));
  await warte(45_000 + 59_999);
  expect(mockLeeren).toHaveBeenCalledTimes(1);
  await warte(1);
  expect(mockAblage).toBe(PHRASE);
  await melde('change', 'active');
  expect(mockAblage).toBe('');
});

it('zweimal kopiert: Es gilt die Frist der letzten Kopie, und es bleibt ein Leeren', async () => {
  await kopieren();
  await warte(30_000);
  await kopieren();
  await warte(44_999);
  expect(mockAblage).toBe(PHRASE);
  await warte(1);
  expect(mockAblage).toBe('');
  expect(mockLeeren).toHaveBeenCalledTimes(1);
});

it('scheitert ein zweites Kopieren, wird die erste Kopie trotzdem geleert', async () => {
  await kopieren();
  mockKopieren.mockRejectedValueOnce(new Error('Zwischenablage'));
  await kopieren();
  await warte(45_000);
  expect(mockAblage).toBe('');
});

it.each(['geleert', 'unlesbar'])('wer waehrend des Leerens neu kopiert, behaelt die neue Frist (Antwort %s)', async (antwort) => {
  await kopieren();
  let antworte: (t: string) => void = () => {};
  mockLeeren.mockImplementationOnce(() => new Promise<string>((gib) => (antworte = gib)));
  await warte(45_000);
  // Der Fokus dazwischen verlangt noch einen Versuch; der alte gilt nicht mehr.
  await melde('focus');
  await kopieren();
  await act(async () => antworte(antwort));
  expect(mockAblage).toBe(PHRASE);
  await warte(45_000);
  expect(mockAblage).toBe('');
  expect(hoerer).toHaveLength(0);
});

it('laesst stehen, was die Person inzwischen kopiert hat, und sieht nicht noch einmal nach', async () => {
  await kopieren();
  mockAblage = 'etwas anderes';
  await warte(45_000);
  expect(mockAblage).toBe('etwas anderes');
  expect(mockLeeren).toHaveBeenCalledTimes(1);
  expect(hoerer).toHaveLength(0);
});

it('scheitert das Kopieren, heisst es nicht "Kopiert", und die Meldung nennt den Grund nicht', async () => {
  mockKopieren.mockRejectedValueOnce(new Error(`Zwischenablage: ${PHRASE}`));
  await kopieren();
  expect((Alert.alert as jest.Mock).mock.calls).toEqual([['common.failedTryAgain']]);
  await warte(45_000);
  expect(mockLeeren).not.toHaveBeenCalled();
});
