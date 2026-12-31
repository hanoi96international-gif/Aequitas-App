/**
 * app/bezahlen.tsx und components/ZahlungKarte.tsx: Freigegeben wird nur, was die
 * Person gesehen und einmal bestaetigt hat; jede Handlung, die Geld kostet, fragt
 * vorher; ohne einen Knopf fragt die Seite nie nach der Wallet.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

let mockWallet: any;
let mockGeld: any;
const mockSenden = jest.fn();
const mockAblauf = { angebotHolen: jest.fn(), freigeben: jest.fn(), pfandAngebot: jest.fn(), nachfuellen: jest.fn(), zahlungAufgeben: jest.fn() };
const mockZahlung = { zahlungErneuern: jest.fn(), zahlungZurueckholen: jest.fn(), zahlungAbbrechen: jest.fn() };
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));
jest.mock('expo-router', () => ({ router: { canGoBack: () => true, back: jest.fn(), replace: jest.fn(), push: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('@/components/QrScanner', () => ({ QrScanner: () => null }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: mockT, lang: 'de' }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => mockWallet }));
jest.mock('@/contexts/QuantengeldContext', () => ({ useQuantengeld: () => mockGeld }));
jest.mock('@/hooks/use-tresor-senden', () => ({ useTresorSenden: () => ({ senden: mockSenden }) }));
jest.mock('@/lib/quantenSGeraet', () => ({ deckungWege: () => ({}) }));
jest.mock('@/lib/quantenSBezahlAblauf', () => ({ ...jest.requireActual('@/lib/quantenSBezahlAblauf'), ...mockFaul(() => mockAblauf, ['angebotHolen', 'freigeben', 'pfandAngebot', 'nachfuellen', 'zahlungAufgeben']) }));
jest.mock('@/lib/quantenSZahlung', () => ({ ...jest.requireActual('@/lib/quantenSZahlung'), ...mockFaul(() => mockZahlung, ['zahlungErneuern', 'zahlungZurueckholen', 'zahlungAbbrechen']) }));
function mockT(k: string, p?: object) {
  return p ? `${k} ${JSON.stringify(p)}` : k;
}
/** Beim Laden der Module gibt es die Funktionen noch nicht; gesucht werden sie erst beim Aufruf. */
function mockFaul(f: () => Record<string, jest.Mock>, namen: string[]) {
  return Object.fromEntries(namen.map((n) => [n, (...a: any[]) => f()[n](...a)]));
}

import { router } from 'expo-router';
import { QrScanner } from '@/components/QrScanner';
import Bezahlen from '../../app/bezahlen';
import { HINTERGRUND_LEER } from '../quantenSHintergrund';
import { AngebotVeraltet } from '../quantenSBezahlAblauf';
import { codeText } from '../quantenSBezahlCode';
import { Hindernis } from '../quantenSDeckung';
import { AusgabeVerloren } from '../quantenSDienstAusgabe';
import { QuantenSFehler } from '../quantenS';
import { ZAHLUNG, ZahlungVerloren, type Zahlung } from '../quantenSZahlung';
import { stelle } from './hilfe/dienstWelt';

const RN = require('react-native');
const ICH = stelle('11');
const LADEN = stelle('22');
const ANDERE = stelle('33');
const K = 'ab'.repeat(32);
const plan = (mehr: object = {}) => ({ ausgeber: ICH.adresse, deckung: 5_000_000, bedarf: 10_500_000, ziel: 10_500_000, ausTresor: null, ...mehr });
const angebot = (mehr: object = {}) => ({ an: LADEN, deckung: 5_000_000, pfand: 5_500_000, plan: plan(), laeuftAb: false, ...mehr });
/** Sekunden */
const HEUTE = Math.floor(Date.now() / 1000);
const TRESOR = { von: '0x' + 'cc'.repeat(20), mikro: 7_000_000, wei: 7n * 10n ** 18n, gebuehr: 7_000 };
const laufend = (mehr: Partial<Zahlung>): Zahlung => ({
  stand: 'ausgabe', id: 'cd'.repeat(16), an: LADEN, deckung: 5_000_000, ausgeber: ICH.adresse, zeit: 1, knoten: 1, versuche: 0, k: K, seit: 1, gesendet: 1, ohneAntwort: 0,
  validatoren: [{ adresse: ANDERE.adresse, api: 'https://v.test' }], ...mehr,
});

let daten: Map<string, string>;
let alert: jest.SpyInstance;
beforeEach(() => {
  daten = new Map();
  const speicher = { lesen: async (k: string) => daten.get(k) ?? null, schreiben: async (k: string, x: string) => void daten.set(k, x), loeschen: async (k: string) => void daten.delete(k) };
  mockWallet = { address: ICH.adresse, mode: 'local' };
  mockGeld = { stand: HINTERGRUND_LEER, u: { speicher }, wege: {}, entsperren: jest.fn(async () => {}), anstossen: jest.fn() };
  for (const f of [mockSenden, ...Object.values(mockAblauf), ...Object.values(mockZahlung)]) f.mockReset().mockResolvedValue(undefined);
  mockAblauf.angebotHolen.mockImplementation(async (_b: unknown, a: any) => angebot(a));
  (router.push as jest.Mock).mockClear();
  alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => {});
});

let r: any;
const fertig = () => act(async () => new Promise<void>((weiter) => setImmediate(weiter)));
async function zeigen() {
  await act(async () => void (r ? r.update(<Bezahlen />) : (r = TestRenderer.create(<Bezahlen />))));
  await fertig();
}
afterEach(async () => {
  await act(async () => r?.unmount());
  r = undefined;
  alert.mockRestore();
});
const mitId = (id: string) => r.root.findAll((n: any) => n.props?.testID === id && typeof n.type !== 'string')[0];
const druecken = async (id: string) => {
  await act(async () => void mitId(id).props.onPress());
  await fertig();
};
const tippen = (id: string, x: string) => act(async () => mitId(id).props.onChangeText(x));
const text = (id: string) => [mitId(id)?.props.children].flat().join('');
/** Das letzte Fenster: ja, nein oder weggetippt. */
const antworten = async (wie: 'ja' | 'nein' | 'weg') => {
  const [, , knoepfe, opt] = alert.mock.calls[alert.mock.calls.length - 1];
  await act(async () => (wie === 'weg' ? opt.onDismiss() : knoepfe[wie === 'ja' ? 1 : 0].onPress()));
  await fertig();
};
const knopfTexte = () => alert.mock.calls[alert.mock.calls.length - 1][2].map((k: { text: string }) => k.text);
const texte = (): string[] => r.root.findAllByType(RN.Text).map((x: any) => [x.props.children].flat().join(''));
const bisAngebot = async () => {
  await zeigen();
  await tippen('bezahlen-code', codeText({ an: LADEN, betrag: 5_000_000 }));
  await druecken('bezahlen-weiter');
};
async function mitZahlung(z: Partial<Zahlung>, stand: object = {}) {
  const ganz = laufend(z);
  daten.set(ZAHLUNG, JSON.stringify(ganz));
  mockGeld = { ...mockGeld, stand: { ...HINTERGRUND_LEER, zahlung: { stand: ganz.stand, weiter: 'warten', k: K }, ...stand } };
  await zeigen();
}

describe('Freigeben', () => {
  test('Code, Betrag, Angebot, eine Bestaetigung: freigegeben wird genau das Gezeigte, und der Lauf geht los', async () => {
    mockAblauf.angebotHolen.mockResolvedValue(angebot({ plan: plan({ ausTresor: TRESOR }) }));
    await bisAngebot();
    expect(mockAblauf.angebotHolen.mock.calls[0][1]).toEqual({ an: LADEN, deckung: 5_000_000 });
    expect([mockAblauf.freigeben.mock.calls.length, mockGeld.entsperren.mock.calls.length]).toEqual([0, 0]);
    expect(text('bezahlen-an')).toBe(LADEN.adresse);
    expect(text('bezahlen-pfand')).toContain('5,5 AEQ');
    expect(text('bezahlen-tresor')).toBe(`geld.ausTresorText ${JSON.stringify({ betrag: '7 AEQ', gebuehr: '0,0070 AEQ' })}`);
    await druecken('bezahlen-bestaetigen');
    expect(mockAblauf.freigeben.mock.calls.map((c) => c[1])).toEqual([angebot({ plan: plan({ ausTresor: TRESOR }) })]);
    expect(mockAblauf.freigeben.mock.calls[0][0]).toMatchObject({ wallet: ICH.adresse, anstossen: mockGeld.anstossen }); // angestossen wird nach dem Eintragen, in freigeben
    expect([!!mitId('bezahlen-angebot'), mitId('bezahlen-code').props.value]).toEqual([false, '']);
  });

  test.each([[false, 'geld.nieGeoeffnet'], [true, 'geld.nieGeoeffnetKommt']])('Die Warnung sagt, was geschieht, wenn niemand einloest (Laufzeit: %s)', async (laeuftAb, satz) => {
    mockAblauf.angebotHolen.mockResolvedValue(angebot({ laeuftAb }));
    await bisAngebot();
    expect(mitId('bezahlen-warnung').props.children).toBe(`geld.nichtZurueck ${satz}`);
  });

  test('Zweimal getippt, bevor die Seite neu gezeichnet ist: eine Freigabe', async () => {
    await bisAngebot();
    const { onPress } = mitId('bezahlen-bestaetigen').props;
    await act(async () => { onPress(); onPress(); });
    await fertig();
    expect(mockAblauf.freigeben).toHaveBeenCalledTimes(1);
  });

  test('Wechselt die Wallet oder aendert sich der Code, gilt das Angebot nicht mehr', async () => {
    await bisAngebot();
    expect(!!mitId('bezahlen-angebot')).toBe(true);
    mockWallet = { ...mockWallet, address: ANDERE.adresse };
    await act(async () => r.update(<Bezahlen />));
    expect([!!mitId('bezahlen-angebot'), !!mitId('bezahlen-bestaetigen')]).toEqual([false, false]);
    mockWallet = { ...mockWallet, address: ICH.adresse };
    await zeigen();
    await act(async () => r.root.findByType(QrScanner).props.onScanned(codeText({ an: ANDERE })));
    expect([!!mitId('bezahlen-angebot'), text('bezahlen-an')]).toEqual([false, ANDERE.adresse]);
  });

  test('Ein veraltetes Angebot: ein neues zur Ansicht, freigegeben ist nichts', async () => {
    await bisAngebot();
    mockAblauf.freigeben.mockRejectedValueOnce(new AngebotVeraltet());
    mockAblauf.angebotHolen.mockResolvedValueOnce(angebot({ plan: plan({ ausTresor: TRESOR }) }));
    await druecken('bezahlen-bestaetigen');
    expect([text('bezahlen-fehler'), text('bezahlen-tresor').includes('7 AEQ'), mockGeld.anstossen.mock.calls.length, mockAblauf.freigeben.mock.calls.length]).toEqual(['geld.veraltet', true, 0, 1]);
  });

  /** Haelt das naechste Angebot an, bis weiter() es liefert. */
  const angehalten = () => {
    let weiter: () => void = () => {};
    mockAblauf.angebotHolen.mockImplementationOnce((_b: unknown, a: any) => new Promise((fertig1) => (weiter = () => fertig1(angebot(a)))));
    return async () => {
      await act(async () => weiter());
      await fertig();
    };
  };
  /** Was die Seite waehrend der Rechnung noch annimmt: Tippen, Einfuegen und ein Scan, der gerade noch ankam. */
  const dazwischen = async () => {
    expect([mitId('bezahlen-code').props.editable, mitId('bezahlen-betrag').props.editable]).toEqual([false, false]);
    await tippen('bezahlen-betrag', '77');
    await tippen('bezahlen-code', codeText({ an: ANDERE, betrag: 9_000_000 }));
    await act(async () => r.root.findByType(QrScanner).props.onScanned(codeText({ an: ANDERE, betrag: 9_000_000 })));
    expect([text('bezahlen-an'), mitId('bezahlen-betrag').props.value]).toEqual([LADEN.adresse, '5']);
  };

  test('Waehrend ein Angebot gerechnet wird, aendern sich Code und Betrag nicht: Es erscheint nur zu dem, was dasteht', async () => {
    const weiter = angehalten();
    await bisAngebot();
    await dazwischen();
    await weiter();
    expect([!!mitId('bezahlen-angebot'), text('bezahlen-an')]).toEqual([true, LADEN.adresse]);
    await druecken('bezahlen-aendern');
    expect([mitId('bezahlen-code').props.editable, mitId('bezahlen-betrag').props.editable, mitId('bezahlen-betrag').props.value]).toEqual([true, true, '5']);
    await tippen('bezahlen-betrag', '6');
    expect(mitId('bezahlen-betrag').props.value).toBe('6');
  });

  test('Dasselbe, wenn ein veraltetes Angebot neu gerechnet wird', async () => {
    await bisAngebot();
    mockAblauf.freigeben.mockRejectedValueOnce(new AngebotVeraltet());
    const weiter = angehalten();
    await druecken('bezahlen-bestaetigen');
    await dazwischen();
    await weiter();
    expect([!!mitId('bezahlen-angebot'), text('bezahlen-an'), text('bezahlen-fehler')]).toEqual([true, LADEN.adresse, 'geld.veraltet']);
  });

  test('Die Kamera ist zu, waehrend ein Angebot gerechnet wird', async () => {
    await zeigen();
    await tippen('bezahlen-code', codeText({ an: LADEN, betrag: 5_000_000 }));
    const weiter = angehalten();
    const { onPress } = mitId('bezahlen-weiter').props;
    await druecken('bezahlen-scannen');
    expect(r.root.findByType(QrScanner).props.visible).toBe(true);
    await act(async () => onPress()); // getippt, bevor die Kamera aufging
    expect(r.root.findByType(QrScanner).props.visible).toBe(false);
    await weiter();
    expect(r.root.findByType(QrScanner).props.visible).toBe(false); // und bleibt es danach
  });

  test('Wer „Code scannen“ tippt, waehrend schon gerechnet wird, oeffnet die Kamera auch danach nicht', async () => {
    await zeigen();
    await tippen('bezahlen-code', codeText({ an: LADEN, betrag: 5_000_000 }));
    const weiter = angehalten();
    const scannen = mitId('bezahlen-scannen').props.onPress;
    await druecken('bezahlen-weiter');
    await act(async () => scannen()); // getippt, bevor der Knopf gesperrt aussah
    expect(r.root.findByType(QrScanner).props.visible).toBe(false);
    await weiter();
    expect(r.root.findByType(QrScanner).props.visible).toBe(false);
    await druecken('bezahlen-aendern');
    await druecken('bezahlen-scannen');
    expect(r.root.findByType(QrScanner).props.visible).toBe(true);
  });

  test('Der Betrag aus einem Code verschwindet mit diesem Code, ein selbst eingegebener bleibt', async () => {
    await zeigen();
    const nach = async (code: string) => {
      await tippen('bezahlen-code', code);
      return mitId('bezahlen-betrag')?.props.value;
    };
    expect(await nach(codeText({ an: LADEN, betrag: 5_000_000 }))).toBe('5');
    expect(await nach(codeText({ an: ANDERE }))).toBe('');
    expect(await nach(codeText({ an: LADEN, betrag: 5_000_000 }))).toBe('5');
    expect(await nach('kein Code')).toBeUndefined();
    expect(await nach(codeText({ an: ANDERE }))).toBe('');
    await tippen('bezahlen-betrag', '3');
    expect(await nach(codeText({ an: LADEN }))).toBe('3');
    expect(await nach(codeText({ an: LADEN, betrag: 5_000_000 }))).toBe('5');
    await tippen('bezahlen-betrag', '4');
    expect(await nach(codeText({ an: ANDERE }))).toBe('4');
  });

  test('Scheitert die Freigabe, stoesst sie nichts an; der Code bleibt fuer den naechsten Versuch', async () => {
    await bisAngebot();
    mockAblauf.freigeben.mockRejectedValueOnce(new Error('abgelehnt'));
    await druecken('bezahlen-bestaetigen');
    expect([text('bezahlen-fehler').includes('abgelehnt'), mockGeld.anstossen.mock.calls.length, !!mitId('bezahlen-angebot')]).toEqual([true, 0, false]);
    expect(text('bezahlen-an')).toBe(LADEN.adresse);
    // Der Fehler gehoert zu dieser Wallet, nicht zu einer anderen.
    mockWallet = { ...mockWallet, address: ANDERE.adresse };
    await zeigen();
    expect(!!mitId('bezahlen-fehler')).toBe(false);
    mockWallet = { ...mockWallet, address: ICH.adresse };
    await zeigen();
    expect(text('bezahlen-fehler')).toContain('abgelehnt');
  });

  test('Der Betrag aus dem Code steht mit dem Dezimalzeichen der Sprache im Feld und wird genauso gelesen', async () => {
    await zeigen();
    await tippen('bezahlen-code', codeText({ an: LADEN, betrag: 1_234_000 }));
    expect(mitId('bezahlen-betrag').props.value).toBe('1,2340');
    await druecken('bezahlen-weiter');
    expect([mockAblauf.angebotHolen.mock.calls[0][1].deckung, !!mitId('bezahlen-angebot')]).toEqual([1_234_000, true]);
  });

  test.each(['', 'x', LADEN.adresse, `ethereum:${LADEN.adresse}?value=1`, codeText({ an: LADEN }) + '9'.repeat(200)])('Kein Zahlungscode (%s): kein Weiter', async (roh) => {
    await zeigen();
    await tippen('bezahlen-code', roh);
    expect([!!mitId('bezahlen-weiter'), !!mitId('bezahlen-code-falsch')]).toEqual([false, roh !== '']);
  });

  test('Ohne gueltigen Betrag kein Weiter', async () => {
    await zeigen();
    await tippen('bezahlen-code', codeText({ an: LADEN }));
    for (const x of ['', '0,5', '1,0000001', '-3', 'viel']) {
      await tippen('bezahlen-betrag', x);
      expect([x, mitId('bezahlen-weiter').props.disabled]).toEqual([x, true]);
    }
    await tippen('bezahlen-betrag', '2,25');
    await druecken('bezahlen-weiter');
    expect(mockAblauf.angebotHolen.mock.calls.map((c) => c[1])).toEqual([{ an: LADEN, deckung: 2_250_000 }]);
  });

  test('Ein Hindernis steht in der Sprache der Person da; liegt ein Token von Hand da, fuehrt ein Knopf hin', async () => {
    mockAblauf.angebotHolen.mockRejectedValueOnce(new Hindernis('guthaben', 'x', 'kette'));
    await bisAngebot();
    expect([text('bezahlen-fehler'), !!mitId('bezahlen-zum-token')]).toEqual(['geld.hGuthaben', false]);
    mockAblauf.angebotHolen.mockRejectedValueOnce(new Hindernis('belegt', 'x', 'reihenfolge'));
    await druecken('bezahlen-weiter');
    await druecken('bezahlen-zum-token');
    expect((router.push as jest.Mock).mock.calls).toEqual([['/quanten-token']]);
  });

  /** Die Rueckfragen, die der Knopf nacheinander stellt; ein Nein beendet es. */
  const aufgebenFragt = (fragen: object[], ende: string) =>
    mockAblauf.zahlungAufgeben.mockImplementation(async (_u: unknown, fragen1: (f: unknown) => Promise<boolean>) => {
      for (const f of fragen) if (!(await fragen1(f))) return 'nein';
      return ende;
    });

  test.each([
    ['eine Ausgabe', new AusgabeVerloren('x', 'geraet')],
    ['eine Zahlung', new ZahlungVerloren('x', 'geraet')],
  ])('Ist %s beschaedigt, laesst sie sich wegraeumen; jeder moegliche Verlust ist eine eigene Rueckfrage', async (_was, fehler) => {
    aufgebenFragt([{ art: 'beschaedigt', verlust: false }, { art: 'verlust', k: K, deckung: 5_000_000, gesendet: false, pfand: 0, laeuftAb: null }], 'erledigt');
    mockAblauf.angebotHolen.mockRejectedValueOnce(fehler);
    await bisAngebot();
    await druecken('bezahlen-aufraeumen');
    expect(alert.mock.calls.map((c) => c[1])).toEqual(['geld.aufgebenBeschaedigt']);
    await antworten('ja');
    expect(alert.mock.calls.length).toBe(2);
    expect(alert.mock.calls[1][1]).toContain(K);
    await antworten('nein');
    await expect(mockAblauf.zahlungAufgeben.mock.results[0].value).resolves.toBe('nein');
    expect([mitId('bezahlen-weiter').props.disabled, !!mitId('bezahlen-fehler')]).toEqual([false, false]);
  });

  test('Aufgeraeumt: Der Lauf geht los (er holt einen geretteten Token zurueck)', async () => {
    aufgebenFragt([{ art: 'beschaedigt', verlust: false }], 'erledigt');
    mockAblauf.angebotHolen.mockRejectedValueOnce(new AusgabeVerloren('x', 'geraet'));
    await bisAngebot();
    await druecken('bezahlen-aufraeumen');
    expect(mockGeld.anstossen).not.toHaveBeenCalled();
    await antworten('ja');
    expect([mockGeld.anstossen.mock.calls.length, !!mitId('bezahlen-fehler')]).toEqual([1, false]);
  });

  test('Sperrt danach noch etwas im Geraet, steht das da, und ein Knopf fuehrt zur Token-Seite', async () => {
    aufgebenFragt([], 'belegt');
    mockAblauf.angebotHolen.mockRejectedValueOnce(new AusgabeVerloren('x', 'geraet'));
    await bisAngebot();
    await druecken('bezahlen-aufraeumen');
    expect(text('bezahlen-fehler')).toBe('geld.hBelegt');
    await druecken('bezahlen-zum-token');
    expect((router.push as jest.Mock).mock.calls).toEqual([['/quanten-token']]);
  });

  test('Eine Wallet aus einer anderen App kann hier nicht bezahlen; der Knopf fuehrt dazu, sie in die App zu holen', async () => {
    mockWallet = { ...mockWallet, mode: 'walletconnect' };
    await zeigen();
    expect([!!mitId('bezahlen-nur-lokal'), !!mitId('bezahlen-code')]).toEqual([true, false]);
    await druecken('bezahlen-holen');
    expect((router.push as jest.Mock).mock.calls).toEqual([['/wallet-holen']]);
    mockWallet = { ...mockWallet, mode: 'none', address: null };
    await zeigen();
    expect([!!mitId('bezahlen-nur-lokal'), !!mitId('bezahlen-holen')]).toEqual([true, false]);
  });
});

describe('Aus dem Tresor', () => {
  const holen = async (ergebnis: unknown) => {
    await bisAngebot();
    mockSenden.mockImplementation(async (_an: string, _wei: bigint, _von: string, zeigenDort: (x: unknown) => void) => zeigenDort(ergebnis));
    await druecken('bezahlen-bestaetigen');
    return mockAblauf.freigeben.mock.calls[0][0].ausTresor(TRESOR, ICH.adresse);
  };
  test.each([[{ ok: true }], ['unklar'], [{ ok: false, meldung: 'unklar' }]])('Vielleicht gesendet (%j): kein Fehler, es wartet auf das Guthaben', async (x) => {
    await expect(holen(x)).resolves.toBeUndefined();
    expect(mockSenden.mock.calls.map((c) => c.slice(0, 3))).toEqual([[ICH.adresse, TRESOR.wei, TRESOR.von]]);
  });
  test.each(['offen_gebucht', 'offen_unklar', 'abgebrochen', 'kein_tresor', 'speicher'])('Sicher nicht gesendet (%s): ein Fehler', async (meldung) => {
    await expect(holen({ ok: false, meldung })).rejects.toThrow(/^(tresor|wallet)\./);
  });
});

describe('Die laufende Zahlung', () => {
  test('Sie ersetzt das Formular; geht alles von allein, fragt nichts', async () => {
    await mitZahlung({ stand: 'zugestellt' });
    expect([!!mitId('zahlung-zugestellt'), !!mitId('bezahlen-code')]).toEqual([true, false]);
    for (const id of ['entsperren', 'nachfuellen', 'nochmal', 'untauglich', 'aufgeben', 'nicht-bezahlen', 'fertig']) expect([id, !!mitId(`zahlung-${id}`)]).toEqual([id, false]);
  });

  test.each([
    ['noch nie gesendet', { gesendet: 0, ohneAntwort: 0 }, false],
    ['gesendet, der Briefkasten antwortet nicht', { gesendet: 5, ohneAntwort: 1 }, false],
    ['der Briefkasten hat ihn', { gesendet: 5, ohneAntwort: 0, angekommen: HEUTE }, true],
    ['er hat ihn, nur die Wiederholung blieb ohne Antwort', { gesendet: 50_000, ohneAntwort: 1, angekommen: HEUTE }, true],
    ['der Brief ist verfallen', { gesendet: 5, ohneAntwort: 0, angekommen: HEUTE - 8 * 86400 }, false],
  ] as [string, Partial<Zahlung>, boolean][])('„Bezahlt“ steht erst da, wenn der Briefkasten den Brief hat; bis dahin auch, dass die App offen bleiben muss (%s)', async (_was, mehr, da) => {
    await mitZahlung({ stand: 'zugestellt', ...mehr });
    expect(['geld.sZugestellt', 'geld.sZustellen', 'geld.laeuftWeiter'].map((x) => texte().includes(x))).toEqual([da, !da, !da]);
  });

  describe('Die Zahlung gehoert zu einer anderen Wallet', () => {
    const genannt = `geld.andereWallet ${JSON.stringify({ adresse: ANDERE.adresse })}`;

    test.each([
      ['entsperren', { stand: 'bezahlen' }, { gesperrt: { zahlung: 'wallet' } }],
      ['nachfuellen', { stand: 'bezahlen' }, { zahlung: { stand: 'bezahlen', weiter: 'aufladen', k: K, pfand: 5_500_000 } }],
      ['nochmal', { stand: 'bezahlen' }, { zahlung: { stand: 'bezahlen', weiter: 'bestaetigen', k: K } }],
    ] as const)('Sie wird genannt; der Knopf, der ihren Schluessel oder ihr Guthaben braucht, fehlt (%s)', async (knopf, z, stand) => {
      await mitZahlung(z, stand);
      expect([!!mitId(`zahlung-${knopf}`), !!mitId('zahlung-andere-wallet')]).toEqual([true, false]);
      await act(async () => r.unmount());
      r = undefined;
      await mitZahlung({ ...z, ausgeber: ANDERE.adresse }, stand);
      expect([!!mitId(`zahlung-${knopf}`), text('zahlung-andere-wallet')]).toEqual([false, `${genannt} geld.andereWalletWeiter`]);
      // Nicht bezahlen braucht keinen Schluessel.
      expect(!!mitId('zahlung-nicht-bezahlen')).toBe(true);
    });

    test('Beendet: Sie wird genannt, damit niemand das Geld auf der offenen Wallet sucht', async () => {
      await mitZahlung({ stand: 'beendet', ergebnis: 'zurueckgeholt', ausgeber: ANDERE.adresse });
      expect([text('zahlung-andere-wallet'), !!mitId('zahlung-fertig')]).toEqual([genannt, true]);
    });
  });

  test('Gesperrt: ein Knopf entsperrt; fehlt danach noch der Schluessel des Tokens, bleibt er stehen', async () => {
    await mitZahlung({}, { gesperrt: { zahlung: 'wallet' } });
    expect(mockGeld.entsperren).not.toHaveBeenCalled();
    await druecken('zahlung-entsperren');
    expect(mockGeld.entsperren).toHaveBeenCalledTimes(1);
    await mitZahlung({}, { gesperrt: { zahlung: 'schluessel' } });
    await druecken('zahlung-entsperren');
    expect(mockGeld.entsperren).toHaveBeenCalledTimes(2);
  });

  test.each(['nein', 'weg', 'ja'] as const)('Nicht bezahlen fragt vorher (%s)', async (wie) => {
    await mitZahlung({ stand: 'bezahlen' });
    await druecken('zahlung-nicht-bezahlen');
    expect(mockZahlung.zahlungZurueckholen).not.toHaveBeenCalled();
    // Auch das Zurueckholen bindet das Pfand. „Abbrechen“ hiesse hier fuer viele: die Zahlung abbrechen.
    expect(alert.mock.calls[0][1]).toBe(`geld.nichtBezahlenFrage ${JSON.stringify({ betrag: '5 AEQ', pfand: '5,5 AEQ' })}`);
    expect(knopfTexte()).toEqual(['geld.weiterBezahlen', 'geld.nichtBezahlen']);
    await antworten(wie);
    expect(mockZahlung.zahlungZurueckholen.mock.calls).toEqual(wie === 'ja' ? [[mockGeld.u]] : []);
  });

  test.each(['nein', 'weg', 'ja'] as const)('Abgelaufen: erneuert erst nach der Rueckfrage mit Betrag und Adresse und nach dem Entsperren (%s)', async (wie) => {
    await mitZahlung({ stand: 'bezahlen' }, { zahlung: { stand: 'bezahlen', weiter: 'bestaetigen', k: K } });
    await druecken('zahlung-nochmal');
    expect(alert.mock.calls[0][1]).toBe(`geld.nochmalFrage ${JSON.stringify({ betrag: '5 AEQ', adresse: LADEN.adresse })}`);
    await antworten(wie);
    expect([mockGeld.entsperren.mock.calls.length, mockZahlung.zahlungErneuern.mock.calls.length]).toEqual(wie === 'ja' ? [1, 1] : [0, 0]);
  });

  test('Lehnt die Person das Entsperren ab, ist nichts erneuert', async () => {
    mockGeld.entsperren.mockRejectedValue(new Error('abgelehnt'));
    await mitZahlung({ stand: 'bezahlen' }, { zahlung: { stand: 'bezahlen', weiter: 'bestaetigen', k: K } });
    await druecken('zahlung-nochmal');
    await antworten('ja');
    expect([mockZahlung.zahlungErneuern.mock.calls.length, text('bezahlen-fehler').includes('abgelehnt')]).toEqual([0, true]);
  });

  test('Laeuft der Token bald ab, sagt die Seite, dass es dafuer zu spaet ist', async () => {
    mockZahlung.zahlungErneuern.mockRejectedValue(new Hindernis('laeuftAb', 'x', 'reihenfolge'));
    await mitZahlung({ stand: 'bezahlen' }, { zahlung: { stand: 'bezahlen', weiter: 'bestaetigen', k: K } });
    await druecken('zahlung-nochmal');
    await antworten('ja');
    expect([text('bezahlen-fehler'), !!mitId('bezahlen-zum-token')]).toEqual(['geld.hLaeuftAb', false]);
  });

  test('Ist der Token schon fuer die andere Person gewaehlt, gibt es kein Zurueck mehr', async () => {
    await mitZahlung({ stand: 'bezahlen', zurueck: true }, { zahlung: { stand: 'bezahlen', weiter: 'bestaetigen', k: K } });
    expect([!!mitId('zahlung-nochmal'), !!mitId('zahlung-nicht-bezahlen')]).toEqual([true, false]);
  });

  test('Der Schritt einer frueheren Zahlung zeigt nichts an', async () => {
    await mitZahlung({ stand: 'bezahlen' }, { zahlung: { stand: 'bezahlen', weiter: 'bestaetigen', k: 'ef'.repeat(32) } });
    expect(!!mitId('zahlung-nochmal')).toBe(false);
  });

  test.each(['nein', 'ja'] as const)('Fehlt das Pfand: aus dem Tresor erst nach der Rueckfrage mit Betrag und Gebuehr (%s)', async (wie) => {
    mockAblauf.pfandAngebot.mockResolvedValue(plan({ ausTresor: TRESOR }));
    await mitZahlung({ stand: 'bezahlen' }, { zahlung: { stand: 'bezahlen', weiter: 'aufladen', k: K, pfand: 5_500_000 } });
    await druecken('zahlung-nachfuellen');
    expect(alert.mock.calls[0][1]).toBe(`geld.ausTresorText ${JSON.stringify({ betrag: '7 AEQ', gebuehr: '0,0070 AEQ' })}`);
    await antworten(wie);
    expect(mockAblauf.nachfuellen.mock.calls.map((c) => c[1])).toEqual(wie === 'ja' ? [plan({ ausTresor: TRESOR })] : []);
    // Die Abfrage des Tresors sperrt die Wallet: Danach geht es nur entsperrt von allein weiter.
    expect(mockGeld.entsperren).toHaveBeenCalledTimes(wie === 'ja' ? 1 : 0);
    if (wie === 'ja') expect(mockGeld.entsperren.mock.invocationCallOrder[0]).toBeGreaterThan(mockAblauf.nachfuellen.mock.invocationCallOrder[0]);
  });

  test('Reicht das Guthaben inzwischen, holt der Knopf nichts und stoesst nur an', async () => {
    mockAblauf.pfandAngebot.mockResolvedValue(plan());
    await mitZahlung({ stand: 'bezahlen' }, { zahlung: { stand: 'bezahlen', weiter: 'aufladen', k: K, pfand: 5_500_000 } });
    await druecken('zahlung-nachfuellen');
    expect([alert.mock.calls.length, mockAblauf.nachfuellen.mock.calls.length, mockGeld.anstossen.mock.calls.length]).toEqual([0, 0, 1]);
  });

  test.each(['nein', 'ja'] as const)('Untauglich: den Betrag aufgeben erst nach der Rueckfrage, und nur diesen Token (%s)', async (wie) => {
    await mitZahlung({ stand: 'zurueckholen', untauglich: 'offen' });
    await druecken('zahlung-untauglich');
    expect(knopfTexte()).toEqual(['geld.nichtAufgeben', 'geld.untauglichKnopf']);
    await antworten(wie);
    expect(mockZahlung.zahlungZurueckholen.mock.calls).toEqual(wie === 'ja' ? [[mockGeld.u, { trotzdem: K }]] : []);
  });

  test('M1 der Pruefung von #268: Kommt das Geld auch ohne Zutun zurueck, steht das mit Datum dabei, auf der Karte und in der Rueckfrage', async () => {
    const laeuftAb = Date.UTC(2027, 2, 15, 12) / 1000;
    const warten = ` geld.wartenKommt ${JSON.stringify({ datum: '15.03.2027' })}`;
    for (const ab of [laeuftAb, undefined]) {
      const dazu = ab === undefined ? '' : warten;
      alert.mockClear();
      await mitZahlung({ stand: 'zurueckholen', untauglich: 'offen', laeuftAb: ab });
      expect(texte()).toContain(`geld.untauglich${dazu}`);
      await druecken('zahlung-untauglich');
      expect(alert.mock.calls[0][1]).toBe(`geld.untauglichFrage ${JSON.stringify({ betrag: '5 AEQ' })}${dazu}`);
      await antworten('nein');
      for (const [zurueck, satz] of [[true, 'geld.zuSpaet'], [undefined, 'geld.bestaetigenNeu']] as const) {
        await mitZahlung({ stand: 'bezahlen', zurueck }, { zahlung: { stand: 'bezahlen', weiter: 'bestaetigen', k: K, laeuftAb: ab } });
        expect(texte()).toContain(`${satz}${dazu}`);
      }
    }
  });

  /** Was die Rueckfrage der Person zu r sagt. Weggetippt heisst Nein. */
  const gefragt = async (r1: object) => {
    mockAblauf.zahlungAufgeben.mockImplementation(async (_u: unknown, fragen: (f: unknown) => Promise<boolean>) => ((await fragen(r1)) ? 'erledigt' : 'nein'));
    await mitZahlung({ stand: 'bezahlen' }, { fehler: { zahlung: { text: 'x', art: 'geraet' } } });
    await druecken('zahlung-aufgeben');
    const frage: string = alert.mock.calls[0][1];
    expect(knopfTexte()).toEqual(['geld.nichtAufgeben', 'geld.aufgeben']);
    await antworten('weg');
    await expect(mockAblauf.zahlungAufgeben.mock.results[0].value).resolves.toBe('nein');
    return frage;
  };

  test('Aufgeben gibt es nur, wenn das Geraet nicht weiterkann', async () => {
    await mitZahlung({ stand: 'bezahlen' }, { fehler: { zahlung: { text: 'x', art: 'netz' } } });
    expect([!!mitId('zahlung-fehler'), !!mitId('zahlung-aufgeben')]).toEqual([true, false]);
  });

  test.each([
    ['Token, zugestellt, mit Pfand', { gesendet: true, pfand: 5_500_000 }, [' geld.aufgebenGesendet', ` geld.aufgebenPfand ${JSON.stringify({ betrag: '5,5 AEQ' })}`]],
    ['nur der Token', { gesendet: false, pfand: 0 }, []],
  ])('Der Verlust steht mit Betrag und K in der Rueckfrage (%s)', async (_was, mehr, dazu) => {
    expect(await gefragt({ art: 'verlust', k: K, deckung: 5_000_000, laeuftAb: null, ...mehr })).toBe(`geld.aufgebenVerlust ${JSON.stringify({ betrag: '5 AEQ' })}${dazu.join('')}\n\n${K}`);
  });

  test('Laeuft der Token ab, sagt die Rueckfrage, ab wann der Wert und das Pfand zurueckkommen', async () => {
    const ab = Date.UTC(2027, 2, 15, 12) / 1000;
    expect(await gefragt({ art: 'verlust', k: K, deckung: 5_000_000, gesendet: false, pfand: 5_500_000, laeuftAb: ab })).toBe(
      `geld.aufgebenKommt ${JSON.stringify({ betrag: '5 AEQ', datum: '15.03.2027' })} geld.aufgebenPfandKommt ${JSON.stringify({ betrag: '5,5 AEQ' })}\n\n${K}`,
    );
  });

  test.each([
    ['nichts zu verlieren', { verlust: false }, ''],
    ['vielleicht ein Token', { verlust: true }, ' geld.aufgebenUnklar'],
    ['vielleicht ein Token, der Betrag ist bekannt', { verlust: true, deckung: 5_000_000 }, ` geld.aufgebenUnklar geld.aufgebenBetrag ${JSON.stringify({ betrag: '5 AEQ' })}`],
  ])('Beschaedigte Daten: Die Rueckfrage sagt, was verloren sein kann (%s)', async (_was, mehr, dazu) => {
    expect(await gefragt({ art: 'beschaedigt', ...mehr })).toBe(`geld.aufgebenBeschaedigt${dazu}`);
  });

  test('Bleibt nach dem Aufgeben etwas liegen, das sperrt, steht es da', async () => {
    mockAblauf.zahlungAufgeben.mockResolvedValue('belegt');
    await mitZahlung({ stand: 'bezahlen' }, { fehler: { zahlung: { text: 'x', art: 'geraet' } } });
    await druecken('zahlung-aufgeben');
    expect([text('bezahlen-fehler'), !!mitId('bezahlen-zum-token')]).toEqual(['geld.hBelegt', true]);
  });

  test('Ist der Eintrag beschaedigt, laesst er sich aufgeben; ein anderer Lesefehler zeigt weder Formular noch Aufgeben', async () => {
    daten.set(ZAHLUNG, '{kaputt');
    await zeigen();
    expect([!!mitId('zahlung-beschaedigt'), !!mitId('zahlung-aufgeben'), !!mitId('bezahlen-code')]).toEqual([true, true, false]);
    await act(async () => r.unmount());
    r = undefined;
    const { speicher } = mockGeld.u;
    mockGeld = { ...mockGeld, u: { speicher: { ...speicher, lesen: async () => { throw new QuantenSFehler('gesperrt', 'geraet'); } } } };
    await zeigen();
    expect([!!mitId('bezahlen-code'), !!mitId('zahlung-aufgeben'), !!mitId('bezahlen-fehler')]).toEqual([false, false, true]);
    daten.clear();
    mockGeld = { ...mockGeld, u: { speicher } }; // Es geht wieder.
    await zeigen();
    expect([!!mitId('bezahlen-code'), !!mitId('bezahlen-fehler')]).toEqual([true, false]);
  });

  test.each(['eingeloest', 'zurueckgeholt', 'tot', 'unbekannt', 'verloren', 'gescheitert', 'abgelaufen', 'abgebrochen'] as const)('Beendet (%s): erst Fertig macht Platz fuer die naechste', async (ergebnis) => {
    await mitZahlung({ stand: 'beendet', ergebnis, gesendet: undefined });
    expect([!!mitId(`zahlung-${ergebnis}`), !!mitId('bezahlen-code')]).toEqual([true, false]);
    mockZahlung.zahlungAbbrechen.mockImplementation(async () => void daten.delete(ZAHLUNG));
    await druecken('zahlung-fertig');
    expect([!!mitId(`zahlung-${ergebnis}`), !!mitId('bezahlen-code')]).toEqual([false, true]);
  });

  test('Noch in der Pruefung heisst ein Ergebnis nie endgueltig', async () => {
    await mitZahlung({ stand: 'zugestellt' }, { zahlung: { stand: 'zugestellt', weiter: 'warten', k: K, ergebnis: 'eingeloest' } });
    expect([texte().includes('geld.sPruefen'), texte().includes('geld.rEingeloest')]).toEqual([true, false]);
  });
});
