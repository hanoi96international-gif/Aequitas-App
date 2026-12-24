/**
 * app/tresor.tsx, Senden aus dem Tresor: Die Seite sendet nur aus dem Tresor,
 * den sie zeigt (von an ausTresorSenden), und zeigt das Einrichten mit der
 * Seed-Phrase wieder, wenn der Schluessel dieses Tresors nicht auf dem Geraet
 * liegt ('kein_tresor'), bis die Person ihn mit der richtigen Phrase
 * eingerichtet hat oder die Wallet wechselt; verdeckt und wieder frei bleibt
 * es. Sie gibt ausTresorSenden die
 * Frist (bis) mit, meldet "unklar", wenn ihre eigene Frist um ist, und laedt
 * neu, wenn ein frueheres Senden ohne sichere Antwort gebucht ist oder sein
 * kann ('offen_gebucht', 'offen_unklar'). Die Ablehnung des Knotens zeigt sie
 * als seine Ablehnung, auch wenn sein Text einer Meldung der App gleicht.
 * erledigt() ruft sie nur, wenn sie das Ergebnis zeigt: nicht nach ihrer
 * Frist, nicht nach dem Schliessen, und verdeckt oder mit der App im
 * Hintergrund erst, wenn sie wieder zu sehen ist.
 */
import React from 'react';
import { Alert, AppState } from 'react-native';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const AN = '0x' + 'ab'.repeat(20);
const TRESOR = '0x' + '22'.repeat(20);
// Die eigene Tresor-Phrase, die die Seite erzeugt, und ihr Tresor.
const EIGENE = ['eigen', ...Array.from({ length: 11 }, (_, i) => `wort${i + 2}`)].join(' ');
const TRESOR_EIGEN = '0x' + '55'.repeat(20);
let mockMode = 'local';
const mockErzeugen = jest.fn(() => EIGENE);
const WALLET_A = { address: '0x' + '11'.repeat(20) };
let mockSigner = WALLET_A;
const mockSenden = jest.fn();
const mockAdresse = jest.fn(async () => TRESOR);
const mockAnderer = jest.fn(async () => false);
// useFocusEffect wie in expo-router: cb, wenn die Seite in den Vordergrund
// kommt, sein Aufraeumen, wenn ein anderer Bildschirm sie verdeckt oder sie
// schliesst. mockFokus(false/true) verdeckt die Seite und gibt sie wieder frei.
const mockFokusHoerer = new Set<(an: boolean) => void>();
function mockFokus(an: boolean) {
  mockFokusHoerer.forEach((h) => h(an));
}
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useFocusEffect: (cb: () => void | (() => void)) => {
    const R = require('react');
    const [an, setAn] = R.useState(true);
    R.useEffect(() => {
      mockFokusHoerer.add(setAn);
      return () => void mockFokusHoerer.delete(setAn);
    }, []);
    R.useEffect(() => (an ? cb() : undefined), [cb, an]);
  },
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => ({ signer: mockSigner, mode: mockMode }) }));
jest.mock('@/lib/wallet', () => ({ generateMnemonic: () => mockErzeugen() }));
jest.mock('@/lib/api', () => ({ getBalance: jest.fn(async () => null), getWirtschaftKonto: jest.fn(async () => null) }));
jest.mock('@/lib/umzug', () => ({ umzugStand: jest.fn(async () => null) }));
jest.mock('@/lib/tresor', () => ({
  TRESOR_WARTET: 'tresor_einrichten_wartet',
  TRESOR_ANDERER: 'tresor_anderer',
  TRESOR_ENTFERNT: 'tresor_entfernt',
  tresorMarke: () => mockMarke,
  tresorAdresseGelesen: () => mockAdresse(),
  tresorVergessen: jest.fn(),
  tresorStand: jest.fn(async () => ({ ab: 1, nonce: '0', guthaben: 10 })),
  tresorEinrichten: jest.fn(),
  tresorEinrichtenEigen: jest.fn(),
  // "ungueltig ...": keine Phrase; "eigen ...", "eigen2 ...": andere als die der Wallet.
  tresorZuPhrase: (phrase: string) =>
    phrase.startsWith('ungueltig')
      ? null
      : { adresse: '0x' + (phrase.startsWith('eigen2') ? '66' : phrase.startsWith('eigen') ? '55' : '22').repeat(20), vonWallet: !phrase.startsWith('eigen') },
  tresorAndererWallet: () => mockAnderer(),
  ausTresorSenden: (...a: unknown[]) => mockSenden(...a),
}));

import Tresor from '../../app/tresor';
import PhraseVerborgen from '../../components/PhraseVerborgen';
import { SENDE_FEHLER_TEXT } from '../tresorSenden';

// Stand von tresorMarke (lib/tresor.ts); er steigt, wenn die Person die Wallet entfernt.
let mockMarke = 7;

// AppState wie in React Native: erst currentState, dann die Hoerer von
// 'change'. mockApp('background') schickt die App in den Hintergrund,
// mockApp('active') holt sie zurueck.
let mockAppZustand = 'active';
const mockAppHoerer = new Set<(s: string) => void>();
Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => mockAppZustand });
(AppState as any).addEventListener = (_typ: string, h: (s: string) => void) => {
  mockAppHoerer.add(h);
  return { remove: () => void mockAppHoerer.delete(h) };
};
function mockApp(s: string) {
  mockAppZustand = s;
  mockAppHoerer.forEach((h) => h(s));
}

const mitId = (r: any, id: string) => r.root.findAll((n: any) => n.props?.testID === id && typeof n.type !== 'string');
// Laesst alle offenen Antworten (Promise-Ketten von laden) innerhalb von act ankommen.
const fertig = () => act(async () => new Promise<void>((weiter) => setImmediate(weiter)));

let offen: any = null;
async function seite() {
  await act(async () => {
    offen = TestRenderer.create(<Tresor />);
  });
  await fertig();
  return offen;
}

// Fuellt Empfaenger und Betrag, drueckt Senden und bestaetigt im Dialog.
// Gibt das Versprechen des Bestaetigens in einem Objekt zurueck (sonst
// wartete await senden() schon darauf).
async function senden(r: any): Promise<{ lauf: Promise<void> }> {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await act(async () => {
    mitId(r, 'tresor-an')[0].props.onChangeText(AN);
    mitId(r, 'tresor-betrag')[0].props.onChangeText('1');
  });
  await act(async () => {
    mitId(r, 'tresor-senden')[0].props.onPress();
  });
  const knoepfe = alert.mock.calls[0][2] as any[];
  let lauf: Promise<void> = Promise.resolve();
  await act(async () => {
    lauf = knoepfe.find((k) => k.text === 'tresor.sendenKnopf').onPress();
  });
  return { lauf };
}

const text = (r: any) => JSON.stringify(r.toJSON());

// Ein Ergebnis, das erst kommt, wenn der Test es schickt.
function spaeter() {
  let schicke: (v: unknown) => void = () => undefined;
  const p = new Promise((fertig) => {
    schicke = fertig;
  });
  return { p, schicke };
}
const GEBUCHT = { ok: true, txHash: '0x' + '33'.repeat(32) };

describe('Tresor-Seite: Senden', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  });
  afterEach(() => {
    act(() => offen?.unmount());
    offen = null;
    mockAppZustand = 'active';
    mockAppHoerer.clear();
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    mockSenden.mockReset();
    mockAdresse.mockClear();
    mockAdresse.mockImplementation(async () => TRESOR);
    mockAnderer.mockReset();
    mockAnderer.mockImplementation(async () => false);
    require('@/lib/tresor').tresorEinrichten.mockReset();
    require('@/lib/tresor').tresorEinrichtenEigen.mockReset();
    require('@/lib/tresor').tresorVergessen.mockReset();
    mockMode = 'local';
    mockErzeugen.mockReset();
    mockErzeugen.mockImplementation(() => EIGENE);
    mockSigner = WALLET_A;
  });

  it('gibt ausTresorSenden die Frist mit: 120 s ab dem Bestaetigen', async () => {
    mockSenden.mockResolvedValue(GEBUCHT);
    const r = await seite();
    const vorher = Date.now();
    const { lauf } = await senden(r);
    await act(async () => {
      await lauf;
    });
    expect(mockSenden).toHaveBeenCalledTimes(1);
    expect(mockSenden.mock.calls[0][0]).toBe(AN);
    expect(mockSenden.mock.calls[0][1]).toBe(10n ** 18n);
    expect(mockSenden.mock.calls[0][2].bis).toBe(vorher + 120_000);
    expect(text(r)).toContain('tresor.fertig');
  });

  it('sendet aus dem angezeigten Tresor (von)', async () => {
    mockSenden.mockResolvedValue(GEBUCHT);
    const r = await seite();
    expect(mitId(r, 'tresor-phrase')).toHaveLength(0);
    const { lauf } = await senden(r);
    await act(async () => {
      await lauf;
    });
    expect(mockSenden.mock.calls[0][2]).toEqual(expect.objectContaining({ von: TRESOR }));
    expect(mitId(r, 'tresor-phrase')).toHaveLength(0);
    expect(r.root.findAllByType(PhraseVerborgen)).toHaveLength(0);
  });

  it('Schluessel des Tresors fehlt auf dem Geraet: Einrichten erscheint wieder', async () => {
    mockSenden.mockResolvedValue({ ok: false, meldung: 'kein_tresor' });
    const r = await seite();
    const { lauf } = await senden(r);
    await act(async () => {
      await lauf;
    });
    await fertig();
    expect(mitId(r, 'tresor-phrase')).toHaveLength(1);
    // Schutz vor Bildschirmfotos genau dann, wenn das Feld fuer die Phrase da ist.
    expect(r.root.findAllByType(PhraseVerborgen)).toHaveLength(1);
    expect(text(r)).toContain('tresor.keinTresor');
  });

  it('nach dem Einrichten mit der Seed-Phrase zeigt die Seite wieder den Tresor', async () => {
    const { tresorEinrichten } = require('@/lib/tresor');
    const PHRASE = Array(12).fill('wort').join(' ');
    mockSenden.mockResolvedValue({ ok: false, meldung: 'kein_tresor' });
    tresorEinrichten.mockResolvedValueOnce(TRESOR);
    const r = await seite();
    const { lauf } = await senden(r);
    await act(async () => {
      await lauf;
    });
    await fertig();
    await act(async () => {
      mitId(r, 'tresor-phrase')[0].props.onChangeText(PHRASE);
    });
    await act(async () => {
      mitId(r, 'tresor-einrichten')[0].props.onPress();
    });
    await fertig();
    expect(tresorEinrichten).toHaveBeenCalledWith(PHRASE, mockSigner.address, 7);
    expect(mitId(r, 'tresor-phrase')).toHaveLength(0);
    expect(mitId(r, 'tresor-senden').length).toBeGreaterThan(0);
  });

  // Senden meldet 'kein_tresor'; danach zeigt die Seite das Einrichten.
  async function keinTresor() {
    mockSenden.mockResolvedValue({ ok: false, meldung: 'kein_tresor' });
    const r = await seite();
    const { lauf } = await senden(r);
    await act(async () => {
      await lauf;
    });
    await fertig();
    expect(mitId(r, 'tresor-phrase')).toHaveLength(1);
    return r;
  }

  it('Wechsel der Wallet: das Einrichten der vorigen bleibt nicht stehen', async () => {
    const r = await keinTresor();
    // Eine andere Wallet; ihr Tresor ist eingerichtet.
    mockSigner = { address: '0x' + '33'.repeat(20) };
    mockAdresse.mockImplementation(async () => '0x' + '44'.repeat(20));
    await act(async () => {
      r.update(<Tresor />);
    });
    await fertig();
    expect(mitId(r, 'tresor-phrase')).toHaveLength(0);
    expect(mitId(r, 'tresor-senden').length).toBeGreaterThan(0);
  });

  it('verdeckt und wieder frei, dieselbe Wallet: das Einrichten bleibt', async () => {
    const r = await keinTresor();
    await act(async () => mockFokus(false));
    await act(async () => mockFokus(true));
    await fertig();
    expect(mockAdresse.mock.calls.length).toBeGreaterThan(1);
    expect(mitId(r, 'tresor-phrase')).toHaveLength(1);
  });

  it('ungueltige Phrase: das Einrichten bleibt', async () => {
    const { tresorEinrichten } = require('@/lib/tresor');
    mockSenden.mockResolvedValue({ ok: false, meldung: 'kein_tresor' });
    const r = await seite();
    const { lauf } = await senden(r);
    await act(async () => {
      await lauf;
    });
    await fertig();
    await act(async () => {
      mitId(r, 'tresor-phrase')[0].props.onChangeText(Array(12).fill('ungueltig').join(' '));
    });
    await act(async () => {
      mitId(r, 'tresor-einrichten')[0].props.onPress();
    });
    await fertig();
    expect(mitId(r, 'tresor-phrase')).toHaveLength(1);
    expect(mitId(r, 'tresor-senden')).toHaveLength(0);
    expect(text(r)).toContain('tresor.phraseUngueltig');
    // Ohne die Frage nach dem Tresor einer anderen Wallet.
    expect(tresorEinrichten).not.toHaveBeenCalled();
    expect(mockAnderer).not.toHaveBeenCalled();
  });

  describe('Tresor neu einrichten (Nr. 164)', () => {
    const PHRASE = Array(12).fill('wort').join(' ');
    const { tresorEinrichten } = require('@/lib/tresor');
    const druecke = (r: any, id: string) => act(async () => void mitId(r, id)[0].props.onPress());

    async function neuMitPhrase() {
      const r = await seite();
      await druecke(r, 'tresor-neu');
      expect(text(r)).toContain('tresor.neuHinweis');
      await act(async () => void mitId(r, 'tresor-phrase')[0].props.onChangeText(PHRASE));
      return r;
    }

    it('ist ohne ein gescheitertes Senden erreichbar, auch ohne Guthaben', async () => {
      require('@/lib/tresor').tresorStand.mockResolvedValueOnce({ ab: 1, nonce: '0', guthaben: 0 });
      tresorEinrichten.mockResolvedValueOnce(TRESOR);
      const r = await neuMitPhrase();
      await druecke(r, 'tresor-einrichten');
      await fertig();
      expect(tresorEinrichten).toHaveBeenCalledWith(PHRASE, mockSigner.address, 7);
      expect(mitId(r, 'tresor-phrase')).toHaveLength(0);
    });

    it('abbrechen zeigt wieder den Tresor und vergisst die Eingabe', async () => {
      const r = await neuMitPhrase();
      await druecke(r, 'tresor-neu-zurueck');
      expect(mitId(r, 'tresor-phrase')).toHaveLength(0);
      await druecke(r, 'tresor-neu');
      expect(mitId(r, 'tresor-phrase')[0].props.value).toBe('');
      expect(tresorEinrichten).not.toHaveBeenCalled();
    });

    it('ohne Tresor der Wallet gibt es nur das Einrichten, kein Abbrechen', async () => {
      mockAdresse.mockImplementation(async () => null as any);
      const r = await seite();
      expect(text(r)).toContain('tresor.einrichtenHinweis');
      expect(mitId(r, 'tresor-neu')).toHaveLength(0);
      expect(mitId(r, 'tresor-neu-zurueck')).toHaveLength(0);
    });

    it.each([
      ['Abbrechen', (a: any[]) => a[2].find((k: any) => k.text === 'common.cancel').onPress(), 0],
      ['Schliessen des Dialogs', (a: any[]) => a[3].onDismiss(), 0],
      ['Trotzdem', (a: any[]) => a[2].find((k: any) => k.text === 'tresor.fremdKnopf').onPress(), 1],
    ])('Missbrauch: Der Tresor einer anderen Wallet wird nicht still ersetzt (%s)', async (_name, antwort, mal) => {
      mockAnderer.mockImplementation(async () => true);
      tresorEinrichten.mockResolvedValue(TRESOR);
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const r = await neuMitPhrase();
      await druecke(r, 'tresor-einrichten');
      expect(alert).toHaveBeenCalledTimes(1);
      expect(alert.mock.calls[0][1]).toBe('tresor.fremdText');
      expect(tresorEinrichten).not.toHaveBeenCalled();
      await act(async () => antwort(alert.mock.calls[0]));
      await fertig();
      expect(tresorEinrichten).toHaveBeenCalledTimes(mal);
      expect(mitId(r, 'tresor-phrase')).toHaveLength(1 - mal);
      // Nach dem Nein geht es auf der Seite weiter.
      if (!mal) expect(mitId(r, 'tresor-neu-zurueck')[0].props.disabled).toBe(false);
    });

    it('Missbrauch: entfernt die Person die Wallet, waehrend die Ablage haengt, gilt das Einrichten nicht als frisch', async () => {
      const ablage = spaeter();
      mockAnderer.mockImplementation(() => ablage.p as Promise<boolean>);
      tresorEinrichten.mockResolvedValue(TRESOR);
      const r = await neuMitPhrase();
      await druecke(r, 'tresor-einrichten');
      try {
        mockMarke = 8;
        await act(async () => ablage.schicke(false));
        await fertig();
        expect(tresorEinrichten.mock.calls).toEqual([[PHRASE, mockSigner.address, 7]]);
      } finally {
        mockMarke = 7;
      }
    });

    it('kommt auf die Frage keine Antwort (Android zeigt den Dialog nicht), kann die Person es noch einmal versuchen', async () => {
      mockAnderer.mockImplementation(async () => true);
      tresorEinrichten.mockResolvedValue(TRESOR);
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const r = await neuMitPhrase();
      await druecke(r, 'tresor-einrichten');
      expect(mitId(r, 'tresor-neu-zurueck')[0].props.disabled).toBe(false);
      await act(async () => void mitId(r, 'tresor-phrase')[0].props.onChangeText(PHRASE));
      expect(mitId(r, 'tresor-einrichten')[0].props.disabled).toBe(false);
      await druecke(r, 'tresor-einrichten');
      expect(alert).toHaveBeenCalledTimes(2);
      // Waehrend des Einrichtens nach dem Ja ist die Seite gesperrt.
      const ablegen = spaeter();
      tresorEinrichten.mockImplementation(() => ablegen.p);
      await act(async () => (alert.mock.calls[1] as any[])[2].find((k: any) => k.text === 'tresor.fremdKnopf').onPress());
      expect(mitId(r, 'tresor-neu-zurueck')[0].props.disabled).toBe(true);
      await act(async () => ablegen.schicke(TRESOR));
      await fertig();
      expect(tresorEinrichten).toHaveBeenCalledTimes(1);
    });

    it('Missbrauch: wechselt die Wallet, waehrend die Frage offen ist, ersetzt das Ja nicht deren Tresor', async () => {
      mockAnderer.mockImplementation(async () => true);
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const r = await neuMitPhrase();
      await druecke(r, 'tresor-einrichten');
      mockSigner = { address: '0x' + '33'.repeat(20) };
      await act(async () => r.update(<Tresor />));
      await fertig();
      await act(async () => (alert.mock.calls[0] as any[])[2].find((k: any) => k.text === 'tresor.fremdKnopf').onPress());
      await fertig();
      expect(tresorEinrichten).not.toHaveBeenCalled();
      expect(text(r)).toContain('common.failedTryAgain');
      expect(mitId(r, 'tresor-neu')[0].props.disabled).toBe(false);
    });

    it('Missbrauch: wechselt die Wallet, bevor die Frage nach dem Tresor einer anderen da ist, fragt die Seite nicht', async () => {
      const ablage = spaeter();
      mockAnderer.mockImplementation(() => ablage.p as Promise<boolean>);
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const r = await neuMitPhrase();
      await druecke(r, 'tresor-einrichten');
      mockSigner = { address: '0x' + '33'.repeat(20) };
      await act(async () => r.update(<Tresor />));
      await fertig();
      await act(async () => ablage.schicke(true));
      await fertig();
      expect(alert).not.toHaveBeenCalled();
      expect(tresorEinrichten).not.toHaveBeenCalled();
    });

    it.each([
      ['der alte Schluessel ist schon geloescht', null, 0],
      ['nichts geloescht', TRESOR, 1],
    ])('Missbrauch: Scheitert das Einrichten, zeigt die Seite nur, was noch da ist (%s)', async (_name, danach, zurueck) => {
      const r = await neuMitPhrase();
      const lesen = spaeter();
      tresorEinrichten.mockImplementation(async () => {
        mockAdresse.mockImplementation(() => lesen.p as any);
        throw new Error('User canceled the authentication');
      });
      await druecke(r, 'tresor-einrichten');
      await fertig();
      // Bis das Geraet antwortet: keine Adresse, kein Einzahlen, kein Weg zurueck dorthin.
      expect(mitId(r, 'tresor-neu-zurueck')).toHaveLength(0);
      await act(async () => lesen.schicke(danach));
      await fertig();
      expect(text(r)).toContain('tresor.fehler');
      expect(mitId(r, 'tresor-phrase')).toHaveLength(1);
      expect(mitId(r, 'tresor-neu-zurueck').length > 0).toBe(zurueck === 1);
      expect(mitId(r, 'tresor-einzahlen')).toHaveLength(0);
      if (zurueck) {
        await druecke(r, 'tresor-neu-zurueck');
        expect(mitId(r, 'tresor-einzahlen').length).toBeGreaterThan(0);
      }
    });

    it.each([
      ['scheitert', () => Promise.reject(new Error('Keystore'))],
      ['gelingt', async () => TRESOR],
    ] as const)('Missbrauch: %s das Einrichten erst nach einem Wechsel der Wallet, bleibt deren Anzeige, wie sie ist', async (_, ende) => {
      const ablegen = spaeter();
      tresorEinrichten.mockImplementation(() => ablegen.p.then(ende));
      const r = await neuMitPhrase();
      await druecke(r, 'tresor-einrichten');
      const andere = '0x' + '44'.repeat(20);
      mockSigner = { address: '0x' + '33'.repeat(20) };
      mockAdresse.mockImplementation(async () => andere);
      await act(async () => r.update(<Tresor />));
      await fertig();
      await druecke(r, 'tresor-neu');
      const gelesen = mockAdresse.mock.calls.length;
      await act(async () => ablegen.schicke(null));
      await fertig();
      expect(text(r)).not.toContain('tresor.fehler');
      expect(mitId(r, 'tresor-phrase')).toHaveLength(1);
      expect(mitId(r, 'tresor-neu-zurueck')[0].props.disabled).toBe(false);
      expect(mockAdresse.mock.calls.length).toBe(gelesen);
      await druecke(r, 'tresor-neu-zurueck');
      expect(text(r)).toContain(andere);
    });

    it('laesst sich nicht lesen, ob eine andere Wallet einen Tresor hat, richtet die Seite nichts ein', async () => {
      mockAnderer.mockImplementation(async () => {
        throw new Error('AsyncStorage kaputt');
      });
      const r = await neuMitPhrase();
      await druecke(r, 'tresor-einrichten');
      await fertig();
      expect(tresorEinrichten).not.toHaveBeenCalled();
      expect(text(r)).toContain('tresor.fehler');
    });
  });

  describe('eigene Tresor-Phrase', () => {
    const { tresorEinrichten, tresorEinrichtenEigen } = require('@/lib/tresor');
    // PhraseSichern traegt dieselbe testID wie ihr Haekchen.
    const druecke = (r: any, id: string) => act(async () => void mitId(r, id).find((n: any) => n.props.onPress).props.onPress());
    const knopf = (name: string) => (a: any[]) => a[2].find((k: any) => k.text === name).onPress();
    const ohneTresor = () => mockAdresse.mockImplementation(async () => null as any);

    async function eingeben(r: any, phrase = EIGENE) {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      await act(async () => void mitId(r, 'tresor-phrase')[0].props.onChangeText(phrase));
      await druecke(r, 'tresor-einrichten');
      await fertig();
      return alert;
    }

    it.each([
      ['Abbrechen', knopf('common.cancel'), 0],
      ['Schliessen des Dialogs', (a: any[]) => a[3].onDismiss(), 0],
      ['Ja', knopf('tresor.einrichtenKnopf'), 1],
    ])('Missbrauch: Eine eingegebene fremde Phrase gilt erst nach der Frage mit ihrer Tresor-Adresse (%s)', async (_name, antwort, mal) => {
      ohneTresor();
      tresorEinrichtenEigen.mockResolvedValue(TRESOR_EIGEN);
      const r = await seite();
      const alert = await eingeben(r);
      expect(alert).toHaveBeenCalledTimes(1);
      expect(alert.mock.calls[0][1]).toBe(`${TRESOR_EIGEN}\n\ntresor.eigenFrage`);
      expect(tresorEinrichtenEigen).not.toHaveBeenCalled();
      await act(async () => antwort(alert.mock.calls[0] as any[]));
      await fertig();
      expect(tresorEinrichtenEigen.mock.calls).toEqual(mal ? [[EIGENE, WALLET_A.address, TRESOR_EIGEN, false, 7]] : []);
      expect(tresorEinrichten).not.toHaveBeenCalled();
      expect(mitId(r, 'tresor-phrase')[0].props.value).toBe('');
    });

    it('Missbrauch: wechselt die Wallet, waehrend die Seite nach einer eigenen Phrase fragt, richtet das Ja nichts ein', async () => {
      ohneTresor();
      const r = await seite();
      const alert = await eingeben(r);
      mockSigner = { address: '0x' + '33'.repeat(20) };
      await act(async () => r.update(<Tresor />));
      await fertig();
      await act(async () => knopf('tresor.einrichtenKnopf')(alert.mock.calls[0] as any[]));
      await fertig();
      expect(tresorEinrichtenEigen).not.toHaveBeenCalled();
      expect(text(r)).toContain('common.failedTryAgain');
    });

    const wechsle = async (r: any, wallet: any) => {
      mockSigner = wallet;
      await act(async () => r.update(<Tresor />));
      await fertig();
    };
    const WALLET_B = { address: '0x' + '33'.repeat(20) };

    it('Missbrauch: Eine eingetippte Phrase bleibt nach einem Wechsel der Wallet nicht stehen; sie wuerde sonst deren Tresor', async () => {
      ohneTresor();
      const r = await seite();
      await act(async () => void mitId(r, 'tresor-phrase')[0].props.onChangeText(EIGENE));
      await wechsle(r, WALLET_B);
      expect(mitId(r, 'tresor-phrase')[0].props.value).toBe('');
      expect(mitId(r, 'tresor-einrichten')[0].props.disabled).toBe(true);
    });

    it.each([
      ['eingetippt', false],
      ['neu', true],
    ])('Missbrauch: Nach einem Wechsel hin und zurueck gilt das Ja zu einer frueheren Frage nicht mehr (%s)', async (_name, neu) => {
      ohneTresor();
      mockAnderer.mockImplementation(async () => neu);
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const r = await seite();
      if (neu) for (const id of ['tresor-eigen', 'tresor-eigen-gesichert', 'tresor-eigen-einrichten']) await druecke(r, id);
      else await eingeben(r);
      await fertig();
      await wechsle(r, WALLET_B);
      await wechsle(r, WALLET_A);
      await act(async () => knopf(neu ? 'tresor.fremdKnopf' : 'tresor.einrichtenKnopf')(alert.mock.calls[0] as any[]));
      await fertig();
      expect(tresorEinrichtenEigen).not.toHaveBeenCalled();
      expect(text(r)).toContain('common.failedTryAgain');
    });

    it.each([
      ['Wechsel der Wallet', (r: any) => wechsle(r, WALLET_B)],
      ['Schliessen der Seite', async () => act(() => offen.unmount())],
    ])('Missbrauch: %s, waehrend das Geraet noch antwortet, ob eine andere Wallet einen Tresor hat: Es entsteht keiner', async (name, geschieht) => {
      ohneTresor();
      const antwort = spaeter();
      mockAnderer.mockImplementation(() => antwort.p as any);
      const r = await seite();
      for (const id of ['tresor-eigen', 'tresor-eigen-gesichert', 'tresor-eigen-einrichten']) await druecke(r, id);
      await geschieht(r);
      await act(async () => antwort.schicke(false));
      await fertig();
      expect(tresorEinrichtenEigen).not.toHaveBeenCalled();
      if (name === 'Wechsel der Wallet') expect(text(r)).toContain('tresor.eigenVerworfen');
    });

    it('gelingt das Einrichten nach einem Wechsel hin und zurueck, zeigt die Seite den Tresor', async () => {
      ohneTresor();
      const antwort = spaeter();
      tresorEinrichtenEigen.mockImplementation(() => antwort.p);
      const r = await seite();
      for (const id of ['tresor-eigen', 'tresor-eigen-gesichert', 'tresor-eigen-einrichten']) await druecke(r, id);
      await wechsle(r, WALLET_B);
      await wechsle(r, WALLET_A);
      expect(text(r)).not.toContain(TRESOR_EIGEN);
      mockAdresse.mockImplementation(async () => TRESOR_EIGEN);
      await act(async () => antwort.schicke(TRESOR_EIGEN));
      await fertig();
      expect(text(r)).toContain(TRESOR_EIGEN);
    });

    it('Missbrauch: Zwei Druecke vor dem naechsten Zeichnen stellen eine Frage', async () => {
      ohneTresor();
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const r = await seite();
      await act(async () => void mitId(r, 'tresor-phrase')[0].props.onChangeText(EIGENE));
      const druck = mitId(r, 'tresor-einrichten')[0].props.onPress;
      await act(async () => {
        druck();
        druck();
      });
      await fertig();
      expect(alert).toHaveBeenCalledTimes(1);
      // Abgebrochen: Der naechste Versuch fragt wieder.
      await act(async () => knopf('common.cancel')(alert.mock.calls[0] as any[]));
      await eingeben(r);
      expect(alert).toHaveBeenCalledTimes(2);
    });

    it('Missbrauch: Entfernt die Person einen Tresor, waehrend die Frage offen ist, gilt die Marke von vorher', async () => {
      ohneTresor();
      const r = await seite();
      const alert = await eingeben(r);
      mockMarke = 8;
      await act(async () => knopf('tresor.einrichtenKnopf')(alert.mock.calls[0] as any[]));
      await fertig();
      mockMarke = 7;
      expect(tresorEinrichtenEigen.mock.calls).toEqual([[EIGENE, WALLET_A.address, TRESOR_EIGEN, false, 7]]);
    });

    it('bietet eine neue Phrase erst an, wenn das Geraet geantwortet hat, auch nach dem Einrichten', async () => {
      const erste = spaeter();
      mockAdresse.mockImplementation(() => erste.p as any);
      const r = await seite();
      expect(mitId(r, 'tresor-phrase')).toHaveLength(1);
      expect(mitId(r, 'tresor-eigen')).toHaveLength(0);
      await act(async () => erste.schicke(null));
      await fertig();
      expect(mitId(r, 'tresor-eigen').length).toBeGreaterThan(0);
      const zweite = spaeter();
      mockAdresse.mockImplementation(() => zweite.p as any);
      tresorEinrichten.mockResolvedValue(TRESOR);
      await eingeben(r, Array(12).fill('wort').join(' '));
      expect(tresorEinrichten).toHaveBeenCalledTimes(1);
      expect(mitId(r, 'tresor-eigen')).toHaveLength(0);
      await act(async () => zweite.schicke(TRESOR));
      await fertig();
      expect(mitId(r, 'tresor-einzahlen').length).toBeGreaterThan(0);
    });

    it('nach dem Einrichten verschwindet die neue Phrase, auch wenn das Geraet danach nicht antwortet', async () => {
      ohneTresor();
      const r = await seite();
      for (const id of ['tresor-eigen', 'tresor-eigen-gesichert']) await druecke(r, id);
      mockAdresse.mockImplementation(() => new Promise<any>(() => {}));
      tresorEinrichtenEigen.mockResolvedValue(TRESOR_EIGEN);
      await druecke(r, 'tresor-eigen-einrichten');
      await fertig();
      expect(tresorEinrichtenEigen).toHaveBeenCalledTimes(1);
      expect(text(r)).not.toContain('wort12');
    });

    it('findet die Seite doch einen Tresor, verwirft sie die neue Phrase', async () => {
      ohneTresor();
      const r = await seite();
      await druecke(r, 'tresor-eigen');
      mockAdresse.mockImplementation(async () => TRESOR);
      await act(async () => mockFokus(false));
      await act(async () => mockFokus(true));
      await fertig();
      expect(text(r)).not.toContain('wort12');
      expect(text(r)).toContain(TRESOR);
      expect(text(r)).toContain('tresor.eigenVerworfen');
    });

    it('ist der gefundene Tresor der zur neuen Phrase, sagt die Seite nichts von einem Verwerfen', async () => {
      ohneTresor();
      const r = await seite();
      await druecke(r, 'tresor-eigen');
      mockAdresse.mockImplementation(async () => TRESOR_EIGEN);
      await act(async () => mockFokus(false));
      await act(async () => mockFokus(true));
      await fertig();
      expect(text(r)).not.toContain('wort12');
      expect(text(r)).toContain(TRESOR_EIGEN);
      expect(text(r)).not.toContain('tresor.eigenVerworfen');
    });

    it('faellt die Wallet kurz aus, sagt die Seite, dass sie die gezeigte Phrase verworfen hat, bis die Person weitermacht', async () => {
      ohneTresor();
      const r = await seite();
      await wechsle(r, null);
      expect(text(r)).not.toContain('tresor.eigenVerworfen');
      await wechsle(r, WALLET_A);
      await druecke(r, 'tresor-eigen');
      await wechsle(r, null);
      expect(text(r)).toContain('tresor.eigenVerworfen');
      await wechsle(r, WALLET_A);
      expect(text(r)).not.toContain('wort12');
      expect(text(r)).toContain('tresor.eigenVerworfen');
      await druecke(r, 'tresor-eigen');
      expect(text(r)).toContain('wort12');
      expect(text(r)).not.toContain('tresor.eigenVerworfen');
    });

    it('Missbrauch: Das Verwerfen verdeckt nicht, was aus einer Einzahlung wurde', async () => {
      const zahlung = spaeter();
      mockSigner = { ...WALLET_A, sendTransaction: () => zahlung.p } as any;
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const r = await seite();
      await act(async () => mitId(r, 'tresor-einzahlen-betrag')[0].props.onChangeText('1'));
      await druecke(r, 'tresor-einzahlen');
      await act(async () => void knopf('tresor.einzahlenKnopf')(alert.mock.calls[0] as any[]));
      ohneTresor();
      await wechsle(r, WALLET_B);
      // Der Knopf ist gesperrt, solange die Einzahlung laeuft; hier zaehlt nur die Meldung.
      await druecke(r, 'tresor-eigen');
      await act(async () => zahlung.schicke(undefined));
      await fertig();
      expect(text(r)).toContain('0x2222…2222: tresor.fertig');
      await wechsle(r, WALLET_A);
      expect(text(r)).not.toContain('wort12');
      expect(text(r)).toContain('0x2222…2222: tresor.fertig');
      expect(text(r)).toContain('tresor.eigenVerworfen');
    });

    describe('hat das Einrichten mit der neuen Phrase begonnen, soll die Person sie behalten', () => {
      const BEHALTEN = '0x5555…5555: tresor.eigenBehalten';
      const anlegen = async (r: any) => {
        for (const id of ['tresor-eigen', 'tresor-eigen-gesichert', 'tresor-eigen-einrichten']) await druecke(r, id);
        await fertig();
      };

      it.each([
        ['ein Wechsel der Wallet', WALLET_B],
        ['ein kurzer Ausfall', null],
      ])('Missbrauch: %s, waehrend das Geraet einrichtet, dann gelingt es', async (_name, andere) => {
        ohneTresor();
        const antwort = spaeter();
        tresorEinrichtenEigen.mockImplementation(() => antwort.p);
        const r = await seite();
        await anlegen(r);
        expect(tresorEinrichtenEigen).toHaveBeenCalledTimes(1);
        await wechsle(r, andere);
        expect(text(r)).not.toContain('wort12');
        expect(text(r)).toContain(BEHALTEN);
        await act(async () => antwort.schicke(TRESOR_EIGEN));
        await fertig();
        expect(text(r)).toContain(BEHALTEN);
        expect(text(r)).not.toContain('tresor.eigenVerworfen');
        // Zurueck bei ihrer Wallet steht der Tresor da.
        mockAdresse.mockImplementation(async () => TRESOR_EIGEN);
        await wechsle(r, WALLET_A);
        expect(text(r)).toContain(TRESOR_EIGEN);
        expect(text(r)).not.toContain('tresor.eigenBehalten');
      });

      it('ist die Person zurueck, bevor es endet, bleibt der Satz bis zum Ergebnis stehen', async () => {
        ohneTresor();
        const antwort = spaeter();
        tresorEinrichtenEigen.mockImplementation(() => antwort.p);
        const r = await seite();
        await anlegen(r);
        await wechsle(r, null);
        await wechsle(r, WALLET_A);
        expect(text(r)).toContain(BEHALTEN);
        mockAdresse.mockImplementation(() => new Promise<any>(() => {}));
        await act(async () => antwort.schicke(TRESOR_EIGEN));
        await fertig();
        expect(text(r)).not.toContain('tresor.eigenBehalten');
      });

      it.each([
        ['wechselt danach die Wallet', (r: any) => wechsle(r, WALLET_B)],
        ['geht die Person zurueck', (r: any) => druecke(r, 'tresor-eigen-zurueck')],
      ])('Missbrauch: Es scheitert beim Merken der Adresse, und dann %s', async (_name, geschieht) => {
        ohneTresor();
        tresorEinrichtenEigen.mockRejectedValue(new Error('Schluesselbund'));
        const r = await seite();
        await anlegen(r);
        expect(text(r)).toContain('wort12');
        expect(text(r)).not.toContain('tresor.eigenBehalten');
        await geschieht(r);
        expect(text(r)).not.toContain('wort12');
        expect(text(r)).toContain(BEHALTEN);
        expect(text(r)).not.toContain('tresor.eigenVerworfen');
        // Eine andere neue Phrase hat noch nicht begonnen.
        mockErzeugen.mockReturnValueOnce(EIGENE.replace('eigen', 'eigen2'));
        await druecke(r, 'tresor-eigen');
        expect(text(r)).not.toContain('tresor.eigenBehalten');
        await druecke(r, 'tresor-eigen-zurueck');
        expect(text(r)).not.toContain('tresor.eigenBehalten');
        expect(text(r)).not.toContain('tresor.eigenVerworfen');
      });

      it('Missbrauch: Gibt die Person eine verworfene Phrase selbst wieder ein, gilt der Satz zum Behalten, sobald das Einrichten beginnt', async () => {
        ohneTresor();
        const antwort = spaeter();
        tresorEinrichtenEigen.mockImplementation(() => antwort.p);
        const r = await seite();
        await druecke(r, 'tresor-eigen');
        await wechsle(r, null);
        await wechsle(r, WALLET_A);
        expect(text(r)).toContain('tresor.eigenVerworfen');
        const alert = await eingeben(r);
        await act(async () => void knopf('tresor.einrichtenKnopf')(alert.mock.calls[0] as any[]));
        await fertig();
        expect(tresorEinrichtenEigen).toHaveBeenCalledTimes(1);
        await wechsle(r, WALLET_B);
        expect(text(r)).toContain(BEHALTEN);
        expect(text(r)).not.toContain('tresor.eigenVerworfen');
        await act(async () => antwort.schicke(TRESOR_EIGEN));
        mockAdresse.mockImplementation(async () => TRESOR_EIGEN);
        await wechsle(r, WALLET_A);
        expect(text(r)).not.toContain('tresor.eigenBehalten');
      });

      it('richtet die Person mit einer anderen Phrase ein, bleibt die verworfene verworfen', async () => {
        ohneTresor();
        tresorEinrichtenEigen.mockImplementation(() => new Promise(() => {}));
        const r = await seite();
        await druecke(r, 'tresor-eigen');
        await wechsle(r, null);
        await wechsle(r, WALLET_A);
        const alert = await eingeben(r, EIGENE.replace('eigen', 'eigen2'));
        await act(async () => void knopf('tresor.einrichtenKnopf')(alert.mock.calls[0] as any[]));
        await fertig();
        expect(tresorEinrichtenEigen).toHaveBeenCalledTimes(1);
        expect(text(r)).toContain('tresor.eigenVerworfen');
        expect(text(r)).not.toContain('tresor.eigenBehalten');
      });

      it.each([
        ['ein anderes Einrichten noch laeuft', 'tresor_einrichten_wartet'],
        ['die Wallet einen anderen Tresor hat', 'tresor_anderer'],
      ])('weist die Bibliothek ab, weil %s, ist sicher kein Tresor entstanden: kein Satz zum Behalten', async (_name, grund) => {
        ohneTresor();
        const abgelehnt = spaeter();
        tresorEinrichtenEigen.mockImplementation(() => abgelehnt.p.then(() => Promise.reject(new Error(grund))));
        const r = await seite();
        await anlegen(r);
        await wechsle(r, WALLET_B);
        expect(text(r)).toContain(BEHALTEN);
        await act(async () => abgelehnt.schicke(undefined));
        await fertig();
        expect(text(r)).not.toContain('tresor.eigenBehalten');
        expect(text(r)).toContain('tresor.eigenVerworfen');
      });

      it('weist die Bibliothek ab und geht die Person dann zurueck, steht kein Satz da', async () => {
        ohneTresor();
        tresorEinrichtenEigen.mockRejectedValue(new Error('tresor_einrichten_wartet'));
        const r = await seite();
        await anlegen(r);
        expect(text(r)).toContain('wort12');
        await druecke(r, 'tresor-eigen-zurueck');
        expect(text(r)).not.toContain('wort12');
        expect(text(r)).not.toContain('tresor.eigenBehalten');
        expect(text(r)).not.toContain('tresor.eigenVerworfen');
      });

      it('scheitert ein frueherer Versuch, bleibt der Satz, auch wenn ein spaeterer abgewiesen wird', async () => {
        ohneTresor();
        tresorEinrichtenEigen.mockRejectedValueOnce(new Error('Schluesselbund')).mockRejectedValueOnce(new Error('tresor_einrichten_wartet'));
        const r = await seite();
        await anlegen(r);
        await druecke(r, 'tresor-eigen-einrichten');
        await fertig();
        expect(tresorEinrichtenEigen).toHaveBeenCalledTimes(2);
        await druecke(r, 'tresor-eigen-zurueck');
        expect(text(r)).toContain(BEHALTEN);
      });

      it('eine eingegebene Phrase hat die Person schon: kein Satz dazu', async () => {
        ohneTresor();
        const antwort = spaeter();
        tresorEinrichtenEigen.mockImplementation(() => antwort.p);
        const r = await seite();
        const alert = await eingeben(r);
        await act(async () => void knopf('tresor.einrichtenKnopf')(alert.mock.calls[0] as any[]));
        await fertig();
        expect(tresorEinrichtenEigen).toHaveBeenCalledTimes(1);
        await wechsle(r, WALLET_B);
        expect(text(r)).not.toContain('tresor.eigenBehalten');
        expect(text(r)).not.toContain('tresor.eigenVerworfen');
      });
    });

    it('weist die Bibliothek die neue Phrase wegen eines anderen Tresors ab, verwirft die Seite sie', async () => {
      ohneTresor();
      tresorEinrichtenEigen.mockRejectedValue(new Error('tresor_anderer'));
      const r = await seite();
      for (const id of ['tresor-eigen', 'tresor-eigen-gesichert', 'tresor-eigen-einrichten']) await druecke(r, id);
      await fertig();
      expect(text(r)).not.toContain('wort12');
      expect(text(r)).toContain('tresor.anderer');
      expect(text(r)).not.toContain('tresor.eigenBehalten');
    });

    it('findet die Seite den anderen Tresor im selben Moment, steht nur, dass es ihn gibt', async () => {
      ohneTresor();
      const abgelehnt = spaeter();
      tresorEinrichtenEigen.mockImplementation(() => abgelehnt.p.then(() => Promise.reject(new Error('tresor_anderer'))));
      const r = await seite();
      for (const id of ['tresor-eigen', 'tresor-eigen-gesichert', 'tresor-eigen-einrichten']) await druecke(r, id);
      mockAdresse.mockImplementation(async () => TRESOR);
      // Absage und Lesen kommen an, bevor die Seite neu zeichnet.
      await act(async () => {
        abgelehnt.schicke(undefined);
        await new Promise<void>((weiter) => setImmediate(weiter));
      });
      await fertig();
      expect(text(r)).toContain(TRESOR);
      expect(text(r)).toContain('tresor.anderer');
      expect(text(r)).not.toContain('tresor.eigenBehalten');
      expect(text(r)).not.toContain('tresor.eigenVerworfen');
    });

    it('solange das Einrichten laeuft, sind Einrichten und Zurueck gesperrt', async () => {
      ohneTresor();
      const antwort = spaeter();
      tresorEinrichtenEigen.mockImplementation(() => antwort.p);
      const r = await seite();
      const gesperrt = () => ['tresor-eigen-einrichten', 'tresor-eigen-zurueck'].map((id) => mitId(r, id)[0].props.disabled);
      for (const id of ['tresor-eigen', 'tresor-eigen-gesichert']) await druecke(r, id);
      expect(gesperrt()).toEqual([false, false]);
      await druecke(r, 'tresor-eigen-einrichten');
      expect(gesperrt()).toEqual([true, true]);
      await act(async () => antwort.schicke(null));
      await fertig();
      expect(gesperrt()).toEqual([false, false]);
    });

    it('das Anlegen leert die Eingabe', async () => {
      ohneTresor();
      const r = await seite();
      await act(async () => void mitId(r, 'tresor-phrase')[0].props.onChangeText('wort wort'));
      await druecke(r, 'tresor-eigen');
      await druecke(r, 'tresor-eigen-zurueck');
      expect(mitId(r, 'tresor-phrase')[0].props.value).toBe('');
    });

    it('Missbrauch: Die Phrase steht in keinem Log, auch wenn das Einrichten scheitert', async () => {
      ohneTresor();
      const logs = (['log', 'info', 'debug', 'warn', 'error'] as const).map((k) => jest.spyOn(console, k).mockImplementation(() => {}));
      tresorEinrichtenEigen.mockRejectedValueOnce(new Error('kaputt')).mockResolvedValueOnce(TRESOR_EIGEN);
      const r = await seite();
      for (const id of ['tresor-eigen', 'tresor-eigen-gesichert', 'tresor-eigen-einrichten', 'tresor-eigen-einrichten']) {
        await druecke(r, id);
        await fertig();
      }
      expect(tresorEinrichtenEigen).toHaveBeenCalledTimes(2);
      const geloggt = logs.flatMap((l) => l.mock.calls.map((c) => c.map(String).join(' '))).join('\n');
      for (const wort of EIGENE.split(' ')) expect(geloggt).not.toContain(wort);
    });

    it('die eigene Phrase des gemerkten Tresors gilt ohne Frage', async () => {
      mockAdresse.mockImplementation(async () => TRESOR_EIGEN);
      tresorEinrichtenEigen.mockResolvedValue(TRESOR_EIGEN);
      const r = await seite();
      await druecke(r, 'tresor-neu');
      const alert = await eingeben(r);
      expect(alert).not.toHaveBeenCalled();
      expect(tresorEinrichtenEigen.mock.calls).toEqual([[EIGENE, WALLET_A.address, TRESOR_EIGEN, false, 7]]);
      expect(mitId(r, 'tresor-phrase')).toHaveLength(0);
    });

    it('Missbrauch: Einen anderen gemerkten Tresor ersetzt die Seite nicht, auch nicht nach einer Frage', async () => {
      const r = await seite();
      await druecke(r, 'tresor-neu');
      const alert = await eingeben(r);
      expect(alert).not.toHaveBeenCalled();
      expect(tresorEinrichtenEigen).not.toHaveBeenCalled();
      expect(text(r)).toContain('tresor.anderer');
    });

    it('weist erst die Bibliothek den anderen Tresor ab, sagt die Seite dasselbe', async () => {
      tresorEinrichten.mockRejectedValue(new Error('tresor_anderer'));
      ohneTresor();
      const r = await seite();
      await eingeben(r, Array(12).fill('wort').join(' '));
      expect(text(r)).toContain('tresor.anderer');
      expect(text(r)).not.toContain('tresor.fehler');
    });

    it('zeigt die neue Phrase mit ihrer Adresse und richtet erst ein, wenn sie gesichert ist', async () => {
      ohneTresor();
      const r = await seite();
      await druecke(r, 'tresor-eigen');
      for (const wort of EIGENE.split(' ')) expect(text(r)).toContain(`"${wort}"`);
      expect(text(r)).toContain(TRESOR_EIGEN);
      expect(text(r)).toContain('tresor.eigenWarnung');
      expect(mitId(r, 'tresor-eigen-einrichten')[0].props.disabled).toBe(true);
      for (const an of [true, false, true]) {
        await druecke(r, 'tresor-eigen-gesichert');
        expect(mitId(r, 'tresor-eigen-einrichten')[0].props.disabled).toBe(!an);
      }
      expect(tresorEinrichtenEigen).not.toHaveBeenCalled();
      tresorEinrichtenEigen.mockImplementation(async () => {
        mockAdresse.mockImplementation(async () => TRESOR_EIGEN);
        return TRESOR_EIGEN;
      });
      await druecke(r, 'tresor-eigen-einrichten');
      await fertig();
      expect(tresorEinrichtenEigen.mock.calls).toEqual([[EIGENE, WALLET_A.address, TRESOR_EIGEN, true, 7]]);
      expect(text(r)).not.toContain('wort12');
      expect(mitId(r, 'tresor-einzahlen').length).toBeGreaterThan(0);
    });

    it('scheitert das Einrichten, bleibt dieselbe Phrase stehen, und die Person kann es wiederholen', async () => {
      ohneTresor();
      tresorEinrichtenEigen.mockRejectedValueOnce(new Error('User canceled the authentication')).mockResolvedValueOnce(TRESOR_EIGEN);
      const r = await seite();
      await druecke(r, 'tresor-eigen');
      await druecke(r, 'tresor-eigen-gesichert');
      await druecke(r, 'tresor-eigen-einrichten');
      await fertig();
      expect(text(r)).toContain('tresor.fehler');
      expect(text(r)).toContain('wort12');
      await druecke(r, 'tresor-eigen-einrichten');
      await fertig();
      expect(tresorEinrichtenEigen.mock.calls.map((c: any[]) => c[0])).toEqual([EIGENE, EIGENE]);
      expect(mockErzeugen).toHaveBeenCalledTimes(1);
    });

    it('Missbrauch: Auch die neue Phrase ersetzt den Tresor einer anderen Wallet nicht ohne Frage', async () => {
      ohneTresor();
      mockAnderer.mockImplementation(async () => true);
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const r = await seite();
      await druecke(r, 'tresor-eigen');
      await druecke(r, 'tresor-eigen-gesichert');
      await druecke(r, 'tresor-eigen-einrichten');
      expect(alert.mock.calls[0][1]).toBe('tresor.fremdText');
      await act(async () => knopf('common.cancel')(alert.mock.calls[0] as any[]));
      await fertig();
      expect(tresorEinrichtenEigen).not.toHaveBeenCalled();
      expect(text(r)).toContain('wort12');
    });

    it('Zurueck oder ein Wechsel der Wallet verwirft die Phrase; eine neue ist wieder ungesichert', async () => {
      ohneTresor();
      const r = await seite();
      await druecke(r, 'tresor-eigen');
      await druecke(r, 'tresor-eigen-gesichert');
      await druecke(r, 'tresor-eigen-zurueck');
      expect(text(r)).not.toContain('wort12');
      await druecke(r, 'tresor-eigen');
      expect(mockErzeugen).toHaveBeenCalledTimes(2);
      expect(mitId(r, 'tresor-eigen-einrichten')[0].props.disabled).toBe(true);
      mockSigner = { address: '0x' + '33'.repeat(20) };
      await act(async () => r.update(<Tresor />));
      await fertig();
      expect(text(r)).not.toContain('wort12');
    });

    it('Missbrauch: Mit einem Tresor oder einem nicht lesbaren gibt es keine neue Phrase', async () => {
      const r = await seite();
      await druecke(r, 'tresor-neu');
      expect(mitId(r, 'tresor-eigen')).toHaveLength(0);
      mockAdresse.mockImplementation(async () => {
        throw new Error('tresor_adresse_unlesbar');
      });
      await act(async () => mockFokus(false));
      await act(async () => mockFokus(true));
      await fertig();
      expect(mitId(r, 'tresor-phrase')).toHaveLength(1);
      expect(mitId(r, 'tresor-eigen')).toHaveLength(0);
    });

    it('laesst sich keine Phrase erzeugen, sagt die Seite es', async () => {
      ohneTresor();
      mockErzeugen.mockImplementation(() => {
        throw new Error('crypto');
      });
      const r = await seite();
      await druecke(r, 'tresor-eigen');
      expect(text(r)).toContain('common.failedTryAgain');
      expect(mitId(r, 'tresor-eigen-einrichten')).toHaveLength(0);
    });

    it.each([
      ['walletconnect', ['tresor.eigenHinweis', 'tresor.eigenEingabe'], 'tresor.einrichtenHinweis'],
      ['local', ['tresor.einrichtenHinweis', 'tresor.eigenHinweis'], 'tresor.eigenEingabe'],
    ])('%s: die Reihenfolge der Wege; bei WalletConnect fragt die Seite nicht nach der Seed-Phrase', async (mode, reihe, nicht) => {
      mockMode = mode;
      ohneTresor();
      const s = text(await seite());
      expect(s.indexOf(reihe[0])).toBeGreaterThan(-1);
      expect(s.indexOf(reihe[1])).toBeGreaterThan(s.indexOf(reihe[0]));
      expect(s).not.toContain(nicht);
    });
  });

  describe('Tresor von diesem Telefon entfernen', () => {
    const { tresorVergessen, tresorStand, tresorEinrichten } = require('@/lib/tresor');
    const { getBalance } = require('@/lib/api');
    const { umzugStand } = require('@/lib/umzug');
    const WALLET_B = { address: '0x' + '33'.repeat(20) };
    const TRESOR_B = '0x' + '44'.repeat(20);
    // Wie in lib/tresor.ts: Jeder Aufruf zaehlt sofort die Marke hoch.
    const vergisst = (loeschen: () => Promise<unknown>) =>
      tresorVergessen.mockImplementation(() => {
        mockMarke++;
        return loeschen();
      });
    beforeEach(() => {
      vergisst(async () => {});
    });
    afterEach(() => {
      mockMarke = 7;
      umzugStand.mockImplementation(async () => null);
    });
    const druecke = async (r: any, id: string) => {
      await act(async () => void mitId(r, id)[0].props.onPress());
      await fertig();
    };
    const knopf = (name: string) => (a: any[]) => a[2].find((k: any) => k.text === name).onPress();
    const ja = knopf('wallet.remove');
    const bestaetige = async (a: any[]) => {
      await act(async () => ja(a));
      await fertig();
    };
    const wechsle = async (r: any) => {
      mockSigner = WALLET_B;
      mockAdresse.mockImplementation(async () => TRESOR_B);
      await act(async () => r.update(<Tresor />));
      await fertig();
    };
    const keinerDa = () => mockAdresse.mockImplementation(async () => null as any);

    async function nocheinmal(r: any) {
      const alert = jest.spyOn(Alert, 'alert').mockClear().mockImplementation(() => {});
      await druecke(r, 'tresor-entfernen');
      expect(alert).toHaveBeenCalledTimes(1);
      return alert.mock.calls[0] as any[];
    }
    async function frage(r: any) {
      const a = await nocheinmal(r);
      expect(tresorVergessen).not.toHaveBeenCalled();
      return a;
    }
    // Weder die Adresse noch ein Weg, in diesen Tresor einzuzahlen.
    const nichtGezeigt = (r: any) => {
      expect(text(r)).not.toContain(TRESOR);
      expect(mitId(r, 'tresor-einzahlen')).toHaveLength(0);
    };

    it('fragt mit Adresse und Guthaben, vergisst den Tresor dieser Wallet, zeigt das Einrichten und leert die Eingabe', async () => {
      const r = await seite();
      await druecke(r, 'tresor-neu');
      await act(async () => void mitId(r, 'tresor-phrase')[0].props.onChangeText('wort wort'));
      const a = await frage(r);
      expect(a[1]).toBe(`${TRESOR}\ntresor.guthaben: 10.0000 AEQ\n\ntresor.entfernenMenschUnklar\n\ntresor.entfernenText`);
      vergisst(async () => void keinerDa());
      await bestaetige(a);
      expect(tresorVergessen.mock.calls).toEqual([[WALLET_A.address]]);
      expect(mitId(r, 'tresor-phrase')[0].props.value).toBe('');
      expect(mitId(r, 'tresor-entfernen')).toHaveLength(0);
      expect(mitId(r, 'tresor-neu-zurueck')).toHaveLength(0);
      nichtGezeigt(r);
      expect(text(r)).toContain('tresor.fertig');
      expect(text(r)).not.toContain('tresor.unlesbar');
    });

    it.each([
      ['Abbrechen', knopf('common.cancel')],
      ['Schliessen des Dialogs', (a: any[]) => a[3].onDismiss()],
    ])('Missbrauch: ohne Ja geschieht nichts (%s)', async (_name, antwort) => {
      const r = await seite();
      const a = await frage(r);
      await act(async () => antwort(a));
      await fertig();
      expect(tresorVergessen).not.toHaveBeenCalled();
      expect(text(r)).toContain(TRESOR);
      expect(mitId(r, 'tresor-entfernen')[0].props.disabled).toBe(false);
    });

    it('Missbrauch: Zwei Druecke vor dem naechsten Zeichnen stellen eine Frage', async () => {
      const r = await seite();
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const druck = mitId(r, 'tresor-entfernen')[0].props.onPress;
      await act(async () => {
        druck();
        druck();
      });
      await fertig();
      expect(alert).toHaveBeenCalledTimes(1);
    });

    const DORT = '0x' + 'ab'.repeat(20);
    const umzug = (neu: string | null) => ({ aktivAb: 1, pqAb: 1, codeSeit: 0, offen: neu && { neu } });
    it.each([
      ['liegt dort', { is_human: true }, umzug(null), 'tresor.entfernenMensch'],
      ['liegt nicht dort', { is_human: false }, umzug(null), null],
      ['zieht aus diesem Tresor weg und ist schon fort', { is_human: false }, umzug('0x' + '55'.repeat(20)), null],
      ['ist nicht zu erfahren', null, umzug(null), 'tresor.entfernenMenschUnklar'],
      ['soll dorthin umziehen', { is_human: false }, umzug('0x' + 'AB'.repeat(20)), 'tresor.entfernenMenschUnklar'],
      ['liegt nicht dort, ein Umzug ist nicht zu erfahren', { is_human: false }, null, 'tresor.entfernenMenschUnklar'],
      ['soll dorthin umziehen, und der Knoten nennt das nur bei der Wallet', { is_human: false }, umzug(null), 'tresor.entfernenMenschUnklar', umzug('0x' + 'AB'.repeat(20))],
      ['zieht von der Wallet in einen anderen Tresor', { is_human: false }, umzug(null), null, umzug('0x' + '55'.repeat(20))],
      ['liegt nicht dort, der Umzug der Wallet ist nicht zu erfahren', { is_human: false }, umzug(null), null, null],
    ])('das Menschsein %s: die Frage sagt die Folge', async (_name, konto, offen, satz, beiDerWallet: any = umzug(null)) => {
      mockAdresse.mockImplementation(async () => DORT);
      umzugStand.mockImplementation(async (a: string) => (a === DORT ? offen : beiDerWallet));
      getBalance.mockImplementation(async (a: string) => (a === DORT ? konto : null));
      try {
        const a = await frage(await seite());
        expect(a[1].split('\n\n')).toEqual([expect.stringContaining(DORT), ...(satz ? [satz] : []), 'tresor.entfernenText']);
      } finally {
        getBalance.mockImplementation(async () => null);
      }
    });

    it.each([
      ['eine Einzahlung ist seitdem angekommen', { ab: 1, nonce: '0', guthaben: 25 }, 'tresor.guthaben: 25.0000 AEQ'],
      ['ein sehr kleines Guthaben ist nicht 0', { ab: 1, nonce: '0', guthaben: 0.00001 }, 'tresor.guthaben: < 0.0001 AEQ'],
      ['der Knoten antwortet nicht', null, 'tresor.standUnbekannt'],
    ])('die Frage nennt das Guthaben von jetzt: %s', async (_name, stand, zeile) => {
      const r = await seite();
      tresorStand.mockResolvedValueOnce(stand);
      const a = await frage(r);
      expect(a[1].split('\n').slice(0, 2)).toEqual([TRESOR, zeile]);
    });

    it('ist die gemerkte Adresse nicht lesbar, sagen Seite und Frage das; ohne Tresor gibt es nichts zu entfernen', async () => {
      mockAdresse.mockImplementation(async () => {
        throw new Error('tresor_adresse_unlesbar');
      });
      const r = await seite();
      expect(mitId(r, 'tresor-phrase')).toHaveLength(1);
      expect(text(r)).toContain('tresor.unlesbar');
      const a = await frage(r);
      expect(a[1]).toBe('tresor.unlesbar\n\ntresor.entfernenMenschUnklar\n\ntresor.entfernenText');
      keinerDa();
      await bestaetige(a);
      expect(tresorVergessen).toHaveBeenCalledTimes(1);
      expect(mitId(r, 'tresor-entfernen')).toHaveLength(0);
      expect(text(r)).not.toContain('tresor.unlesbar');
    });

    it('antwortet das Geraet 10 s nicht, welcher Tresor es ist, sagt die Seite das und laesst ihn entfernen; die spaete Antwort gilt', async () => {
      const spaet = spaeter();
      mockAdresse.mockImplementation(() => spaet.p as any);
      const r = await seite();
      await act(async () => void jest.advanceTimersByTime(9_999));
      expect(mitId(r, 'tresor-entfernen')).toHaveLength(0);
      await act(async () => void jest.advanceTimersByTime(1));
      expect(text(r)).toContain('tresor.unlesbar');
      expect(mitId(r, 'tresor-entfernen')[0].props.disabled).toBe(false);
      await act(async () => spaet.schicke(TRESOR));
      await fertig();
      expect(text(r)).toContain(TRESOR);
      expect(text(r)).not.toContain('tresor.unlesbar');
    });

    it.each([
      ['scheitert', () => Promise.reject(new Error('Schluesselbund: aequitas_pq_seed_v1'))],
      ['antwortet nie', () => new Promise(() => {})],
    ])('Missbrauch: das Loeschen %s, die Adresse ist noch gemerkt: kein Einzahlen, die Seite sagt es ohne den Text des Fehlers und ist wieder frei', async (_name, loeschen) => {
      vergisst(loeschen);
      const r = await seite();
      await bestaetige(await frage(r));
      nichtGezeigt(r);
      await act(async () => void jest.advanceTimersByTime(120_000));
      await fertig();
      expect(text(r)).toContain('tresor.entfernenHalb');
      expect(text(r)).not.toContain('aequitas_pq_seed_v1');
      nichtGezeigt(r);
      // Neu einrichten, noch einmal entfernen oder bewusst zurueck zum Tresor.
      // Die Warnung bleibt dabei stehen, auch beim erneuten Oeffnen.
      expect(mitId(r, 'tresor-phrase')).toHaveLength(1);
      expect(mitId(r, 'tresor-entfernen')[0].props.disabled).toBe(false);
      await druecke(r, 'tresor-neu-zurueck');
      expect(text(r)).toContain(TRESOR);
      expect(text(r)).toContain('tresor.entfernenHalb');
      await druecke(r, 'tresor-neu');
      expect(text(r)).toContain('tresor.entfernenHalb');
      // Nach dem naechsten Versuch, der gelingt, ist sie weg.
      vergisst(async () => void keinerDa());
      await bestaetige((await nocheinmal(r)) as any[]);
      expect(text(r)).toContain('tresor.fertig');
      expect(text(r)).not.toContain('tresor.entfernenHalb');
    });

    it('findet sich beim Anlegen einer neuen Phrase doch ein Tresor, bleibt die Warnung zum Entfernen stehen', async () => {
      vergisst(() => Promise.reject(new Error('Keystore')));
      const r = await seite();
      const gefragt = await frage(r);
      keinerDa();
      await bestaetige(gefragt);
      expect(text(r)).toContain('tresor.entfernenHalb');
      await druecke(r, 'tresor-eigen');
      expect(text(r)).toContain('wort12');
      mockAdresse.mockImplementation(async () => TRESOR_B);
      await act(async () => mockFokus(false));
      await act(async () => mockFokus(true));
      await fertig();
      expect(text(r)).not.toContain('wort12');
      expect(text(r)).toContain('tresor.eigenVerworfen');
      expect(text(r)).toContain('tresor.entfernenHalb');
    });

    it('eine andere Meldung faellt beim Verlassen des Einrichtens weg', async () => {
      const r = await seite();
      await druecke(r, 'tresor-neu');
      await act(async () => void mitId(r, 'tresor-phrase')[0].props.onChangeText('fremd ' + Array(11).fill('wort').join(' ')));
      await druecke(r, 'tresor-einrichten');
      expect(text(r)).toContain('tresor.phraseUngueltig');
      await druecke(r, 'tresor-neu-zurueck');
      expect(text(r)).not.toContain('tresor.phraseUngueltig');
    });

    // Das Loeschen dauert laenger als die Frist; weg endet es spaeter.
    async function nachDerFrist(r: any) {
      let [gut, schlecht]: ((v?: any) => void)[] = [];
      vergisst(() => new Promise((g, s) => void ([gut, schlecht] = [g, s])));
      await bestaetige(await frage(r));
      await act(async () => void jest.advanceTimersByTime(120_000));
      await fertig();
      expect(text(r)).toContain('tresor.entfernenHalb');
      return { gelingt: () => gut(), scheitert: () => schlecht(new Error('Keystore')) };
    }

    it('das spaete Ende des Loeschens ersetzt nur die eigene Meldung, und die Seite liest danach neu, auch nach einem spaeten Scheitern', async () => {
      let r = await seite();
      let weg = await nachDerFrist(r);
      await act(async () => void mitId(r, 'tresor-phrase')[0].props.onChangeText('fremd ' + Array(11).fill('wort').join(' ')));
      await druecke(r, 'tresor-einrichten');
      expect(text(r)).toContain('tresor.phraseUngueltig');
      expect(text(r)).toContain('tresor.entfernenHalb');
      let vorher = mockAdresse.mock.calls.length;
      await act(async () => weg.gelingt());
      await fertig();
      expect(mockAdresse).toHaveBeenCalledTimes(vorher + 1);
      expect(text(r)).toContain('tresor.phraseUngueltig');
      expect(text(r)).not.toContain('tresor.entfernenHalb');
      expect(text(r)).not.toContain('tresor.fertig');
      await act(async () => r.unmount());

      jest.restoreAllMocks();
      tresorVergessen.mockClear();
      r = await seite();
      weg = await nachDerFrist(r);
      vorher = mockAdresse.mock.calls.length;
      await act(async () => weg.scheitert());
      await fertig();
      expect(mockAdresse).toHaveBeenCalledTimes(vorher + 1);
      expect(text(r)).toContain('tresor.entfernenHalb');
      expect(text(r)).not.toContain('tresor.fertig');
    });

    it.each([
      ['wartet noch auf das Entfernen', 'tresor_einrichten_wartet', 'tresor.einrichtenWartet'],
      ['trifft einen anderen Tresor', 'tresor_anderer', 'tresor.anderer'],
      ['findet inzwischen etwas entfernt', 'tresor_entfernt', 'tresor.einrichtenEntfernt'],
      ['scheitert am Geraet', 'Keystore', 'tresor.fehler'],
    ])('Missbrauch: nach einem unfertigen Entfernen bleibt die Warnung stehen, wenn das Einrichten %s, auch nach "Abbrechen"; ein gelungenes Einrichten nimmt sie weg', async (_name, grund, absage) => {
      const { tresorEinrichten } = require('@/lib/tresor');
      const r = await seite();
      await nachDerFrist(r);
      const versuche = async () => {
        await act(async () => void mitId(r, 'tresor-phrase')[0].props.onChangeText(Array(12).fill('wort').join(' ')));
        await druecke(r, 'tresor-einrichten');
      };
      for (let i = 0; i < 2; i++) {
        tresorEinrichten.mockRejectedValueOnce(new Error(grund));
        await versuche();
        expect(text(r)).toContain(absage);
        expect(text(r).split('tresor.entfernenHalb')).toHaveLength(2);
      }
      await druecke(r, 'tresor-neu-zurueck');
      expect(text(r)).toContain(TRESOR);
      expect(text(r)).toContain('tresor.entfernenHalb');
      expect(text(r)).not.toContain(absage);
      await druecke(r, 'tresor-neu');
      tresorEinrichten.mockResolvedValueOnce(TRESOR);
      await versuche();
      expect(text(r)).not.toContain('tresor.entfernenHalb');
      expect(text(r)).not.toContain(absage);
    });

    it('Missbrauch: die Warnung eines unfertigen Entfernens bleibt auch, wenn die Person das naechste abbricht oder sendet und einzahlt; mit der Wallet geht sie', async () => {
      mockSigner = { ...WALLET_A, sendTransaction: jest.fn(async () => undefined) } as any;
      const r = await seite();
      await nachDerFrist(r);
      const einmal = () => expect(text(r).split('tresor.entfernenHalb')).toHaveLength(2);
      await act(async () => (await nocheinmal(r))[2].find((k: any) => k.text === 'common.cancel').onPress());
      await fertig();
      einmal();
      await druecke(r, 'tresor-neu-zurueck');
      expect(text(r)).toContain(TRESOR);
      einmal();
      await act(async () => void mitId(r, 'tresor-einzahlen-betrag')[0].props.onChangeText('x'));
      await druecke(r, 'tresor-einzahlen');
      expect(text(r)).toContain('wallet.enterAmount');
      einmal();
      await act(async () => void mitId(r, 'tresor-einzahlen-betrag')[0].props.onChangeText('1'));
      (Alert.alert as jest.Mock).mockClear();
      await druecke(r, 'tresor-einzahlen');
      await act(async () => knopf('tresor.einzahlenKnopf')((Alert.alert as jest.Mock).mock.calls[0]));
      await fertig();
      expect(text(r)).toContain('tresor.fertig');
      einmal();
      for (const [ergebnis, key] of [
        [{ ok: false, meldung: 'unklar' }, 'wallet.unklar'],
        [GEBUCHT, 'tresor.fertig'],
      ] as const) {
        mockSenden.mockResolvedValueOnce(ergebnis);
        (Alert.alert as jest.Mock).mockClear();
        const { lauf } = await senden(r);
        await act(async () => void (await lauf));
        await fertig();
        expect(text(r)).toContain(key);
        einmal();
      }
      await wechsle(r);
      expect(text(r)).toContain('tresor.fertig');
      expect(text(r)).not.toContain('tresor.entfernenHalb');
    });

    it.each([
      ['gelingt', 'tresor.fertig', 'tresor.entfernenHalb'],
      ['scheitert', 'tresor.entfernenHalb', 'tresor.fertig'],
    ] as const)('endet das Loeschen spaet und %s, steht "noch nicht fertig" nicht mehr da', async (ende, da, nicht) => {
      const { tresorEinrichten } = require('@/lib/tresor');
      const r = await seite();
      const weg = await nachDerFrist(r);
      tresorEinrichten.mockRejectedValueOnce(new Error('tresor_einrichten_wartet'));
      await act(async () => void mitId(r, 'tresor-phrase')[0].props.onChangeText(Array(12).fill('wort').join(' ')));
      await druecke(r, 'tresor-einrichten');
      expect(text(r)).toContain('tresor.einrichtenWartet');
      await act(async () => weg[ende]());
      await fertig();
      expect(text(r)).not.toContain('tresor.einrichtenWartet');
      expect(text(r).split(da)).toHaveLength(2);
      expect(text(r)).not.toContain(nicht);
    });

    it('ein gelungenes Senden zeigt, dass der Schluessel noch da ist: Ist das Entfernen gescheitert, geht die Warnung; haengt es noch, bleibt sie', async () => {
      const r = await seite();
      const weg = await nachDerFrist(r);
      await druecke(r, 'tresor-neu-zurueck');
      const sende = async (ergebnis: any) => {
        mockSenden.mockResolvedValueOnce(ergebnis);
        (Alert.alert as jest.Mock).mockClear();
        const { lauf } = await senden(r);
        await act(async () => void (await lauf));
        await fertig();
      };
      await sende(GEBUCHT);
      expect(text(r)).toContain('tresor.fertig');
      expect(text(r)).toContain('tresor.entfernenHalb');
      await act(async () => weg.scheitert());
      await fertig();
      await sende({ ok: false, meldung: 'unklar' });
      expect(text(r)).toContain('tresor.entfernenHalb');
      await sende(GEBUCHT);
      expect(text(r)).toContain('tresor.fertig');
      expect(text(r)).not.toContain('tresor.entfernenHalb');
    });

    it('Missbrauch: eine Absage des Einrichtens steht nach einem Wechsel nicht unter der anderen Wallet', async () => {
      const r = await seite();
      await druecke(r, 'tresor-neu');
      await act(async () => void mitId(r, 'tresor-phrase')[0].props.onChangeText(Array(12).fill('ungueltig').join(' ')));
      await druecke(r, 'tresor-einrichten');
      expect(text(r)).toContain('tresor.phraseUngueltig');
      await wechsle(r);
      expect(text(r)).not.toContain('tresor.phraseUngueltig');
    });

    it('Missbrauch: das spaete Ende eines ersten Entfernens gilt nicht fuer ein zweites, das noch wartet', async () => {
      const { tresorEinrichten } = require('@/lib/tresor');
      const r = await seite();
      const erstes = await nachDerFrist(r);
      vergisst(() => new Promise(() => {}));
      await bestaetige(await nocheinmal(r));
      expect(text(r)).not.toContain('tresor.entfernenHalb');
      await act(async () => void jest.advanceTimersByTime(120_000));
      await fertig();
      tresorEinrichten.mockRejectedValueOnce(new Error('tresor_einrichten_wartet'));
      await act(async () => void mitId(r, 'tresor-phrase')[0].props.onChangeText(Array(12).fill('wort').join(' ')));
      await druecke(r, 'tresor-einrichten');
      await act(async () => erstes.gelingt());
      await fertig();
      expect(text(r)).toContain('tresor.einrichtenWartet');
      expect(text(r)).toContain('tresor.entfernenHalb');
      expect(text(r)).not.toContain('tresor.fertig');
    });

    it('Missbrauch: nach einem unfertigen Entfernen bleibt die Warnung auch beim Anlegen einer eigenen Phrase stehen', async () => {
      const r = await seite();
      const weg = await nachDerFrist(r);
      keinerDa();
      await act(async () => weg.scheitert());
      await fertig();
      await druecke(r, 'tresor-eigen');
      expect(text(r)).toContain('tresor.eigenWarnung');
      expect(text(r)).toContain('tresor.entfernenHalb');
    });

    it('Missbrauch: endet das Loeschen spaet und haengt dann das Lesen, steht die alte Adresse auch nach "Abbrechen" nicht mehr da', async () => {
      const r = await seite();
      const weg = await nachDerFrist(r);
      await druecke(r, 'tresor-neu-zurueck');
      expect(text(r)).toContain(TRESOR);
      mockAdresse.mockImplementation(() => new Promise(() => {}) as any);
      await act(async () => weg.gelingt());
      await fertig();
      nichtGezeigt(r);
    });

    it('Missbrauch: ein Lesen von vor dem Ja zeigt den Tresor waehrend des Loeschens und danach nicht wieder', async () => {
      const [alt, weg] = [spaeter(), spaeter()];
      vergisst(() => weg.p);
      const r = await seite();
      const a = await frage(r);
      mockAdresse.mockImplementationOnce(() => alt.p as any);
      await act(async () => mockFokus(false));
      await act(async () => mockFokus(true));
      await bestaetige(a);
      await act(async () => alt.schicke(TRESOR));
      await fertig();
      nichtGezeigt(r);
      // Auch eines, das waehrend des Loeschens begann, gilt danach nicht mehr.
      await act(async () => mockFokus(false));
      await act(async () => mockFokus(true));
      await fertig();
      expect(text(r)).toContain(TRESOR);
      expect(mitId(r, 'tresor-einzahlen')[0].props.disabled).toBe(true);
      mockAdresse.mockImplementation(() => new Promise(() => {}) as any);
      await act(async () => weg.schicke(undefined));
      await fertig();
      expect(text(r)).toContain('tresor.fertig');
      nichtGezeigt(r);
    });

    it('die Frist eines aelteren Lesens versteckt den Tresor eines neueren nicht', async () => {
      mockAdresse.mockImplementationOnce(() => new Promise(() => {}) as any);
      const r = await seite();
      await act(async () => mockFokus(false));
      await act(async () => mockFokus(true));
      await fertig();
      expect(text(r)).toContain(TRESOR);
      await act(async () => void jest.advanceTimersByTime(10_000));
      expect(text(r)).toContain(TRESOR);
      expect(text(r)).not.toContain('tresor.unlesbar');
    });

    it.each([
      ['bevor die Frage da ist, erscheint sie nicht mehr', false],
      ['bevor die Person antwortet, loescht das Ja nichts', true],
    ])('Missbrauch: schliesst die Person die Seite, %s', async (_name, nachDerFrage) => {
      const r = await seite();
      const stand = spaeter();
      tresorStand.mockImplementationOnce(() => stand.p);
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      await druecke(r, 'tresor-entfernen');
      const zu = () => act(async () => void (r.unmount(), (offen = null)));
      if (!nachDerFrage) await zu();
      await act(async () => stand.schicke(null));
      await fertig();
      expect(alert).toHaveBeenCalledTimes(nachDerFrage ? 1 : 0);
      if (nachDerFrage) {
        await zu();
        await bestaetige(alert.mock.calls[0] as any[]);
      }
      expect(tresorVergessen).not.toHaveBeenCalled();
    });

    it.each([
      ['gelingt', 'gelingt'],
      ['scheitert', 'scheitert'],
    ] as const)('wechselt die Wallet waehrend des Loeschens und %s es, steht unter der neuen nichts davon', async (_name, ende) => {
      let [gut, schlecht]: ((v?: any) => void)[] = [];
      vergisst(() => new Promise((g, s) => void ([gut, schlecht] = [g, s])));
      const r = await seite();
      await bestaetige(await frage(r));
      await wechsle(r);
      await act(async () => (ende === 'gelingt' ? gut() : schlecht(new Error('Keystore'))));
      await fertig();
      expect(text(r)).toContain(TRESOR_B);
      expect(text(r)).not.toContain('tresor.fertig');
      expect(text(r)).not.toContain('tresor.entfernenHalb');
      expect(mitId(r, 'tresor-entfernen')[0].props.disabled).toBe(false);
    });

    it('die Meldung der vorigen Wallet steht nicht unter der neuen', async () => {
      vergisst(() => Promise.reject(new Error('Keystore')));
      const r = await seite();
      await bestaetige(await frage(r));
      expect(text(r)).toContain('tresor.entfernenHalb');
      await wechsle(r);
      expect(text(r)).toContain(TRESOR_B);
      expect(text(r)).not.toContain('tresor.entfernenHalb');
    });

    it('Missbrauch: haengen Loeschen und Lesen, bleibt die alte Adresse weg; endet das Loeschen nach der Frist, sagt die Seite "erledigt"', async () => {
      const [weg, lesen] = [spaeter(), spaeter()];
      vergisst(() => weg.p);
      const r = await seite();
      const a = await frage(r);
      mockAdresse.mockImplementation(() => lesen.p as any);
      await bestaetige(a);
      await act(async () => void jest.advanceTimersByTime(120_000));
      await fertig();
      nichtGezeigt(r);
      expect(text(r)).toContain('tresor.unlesbar');
      keinerDa();
      await act(async () => weg.schicke(undefined));
      await fertig();
      expect(text(r)).toContain('tresor.fertig');
      expect(text(r)).not.toContain('tresor.entfernenHalb');
      expect(text(r)).not.toContain('tresor.unlesbar');
      expect(mitId(r, 'tresor-entfernen')).toHaveLength(0);
    });

    it('Missbrauch: gelingt das Loeschen und haengt nur das Nachlesen, steht die alte Adresse nicht mehr da', async () => {
      const r = await seite();
      const a = await frage(r);
      mockAdresse.mockImplementation(() => new Promise(() => {}) as any);
      await bestaetige(a);
      expect(text(r)).toContain('tresor.fertig');
      nichtGezeigt(r);
    });

    it('Missbrauch: wechselt die Wallet, bevor die Person antwortet, loescht das Ja nichts', async () => {
      const r = await seite();
      const a = await frage(r);
      await wechsle(r);
      await bestaetige(a);
      expect(tresorVergessen).not.toHaveBeenCalled();
      expect(text(r)).toContain('common.failedTryAgain');
      expect(text(r)).toContain(TRESOR_B);
      expect(mitId(r, 'tresor-entfernen')[0].props.disabled).toBe(false);
    });

    it('Missbrauch: wechselt die Wallet, bevor die Frage da ist, fragt die Seite nicht nach dem Tresor der vorigen', async () => {
      const r = await seite();
      const stand = spaeter();
      tresorStand.mockImplementationOnce(() => stand.p);
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      await druecke(r, 'tresor-entfernen');
      await wechsle(r);
      await act(async () => stand.schicke(null));
      await fertig();
      expect(alert).not.toHaveBeenCalled();
      expect(mitId(r, 'tresor-entfernen')[0].props.disabled).toBe(false);
    });

    it('waehrend eines Sendens ist der Knopf gesperrt', async () => {
      const spaet = spaeter();
      mockSenden.mockImplementation(() => spaet.p);
      const r = await seite();
      const { lauf } = await senden(r);
      expect(mitId(r, 'tresor-entfernen')[0].props.disabled).toBe(true);
      await act(async () => {
        spaet.schicke(GEBUCHT);
        await lauf;
      });
      expect(mitId(r, 'tresor-entfernen')[0].props.disabled).toBe(false);
    });

    // Wer beim Loeschen scheitert, hat den Schluessel vielleicht schon nicht mehr.
    it.each([
      ['der Tresor ist entfernt', 'weg'],
      ['das Entfernen ist halb fertig, die Adresse noch gemerkt', 'halb'],
      ['die Wallet hat gewechselt', 'wechsel'],
      ['dieselbe Wallet zeigt inzwischen einen anderen Tresor', 'anderer'],
      ['der Tresor derselben Wallet ist nicht mehr lesbar', 'unlesbar'],
      ['nichts ist geschehen', 'nichts'],
    ])('Missbrauch: ein noch offener Dialog zahlt nur ein, solange es diesen Tresor sicher gibt (%s)', async (_name, fall) => {
      const sendTransaction = jest.fn(async () => undefined);
      mockSigner = { ...WALLET_A, sendTransaction } as any;
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const r = await seite();
      await act(async () => void mitId(r, 'tresor-einzahlen-betrag')[0].props.onChangeText('1'));
      await druecke(r, 'tresor-einzahlen');
      await druecke(r, 'tresor-entfernen');
      const [einzahlen, entfernen] = alert.mock.calls as any[][];
      const zahle = async () => {
        await act(async () => knopf('tresor.einzahlenKnopf')(einzahlen));
        await fertig();
      };
      if (fall === 'weg') keinerDa();
      if (fall === 'halb') vergisst(() => Promise.reject(new Error('Keystore')));
      if (fall === 'weg' || fall === 'halb') await bestaetige(entfernen);
      if (fall === 'wechsel') await wechsle(r);
      if (fall === 'anderer' || fall === 'unlesbar') {
        mockAdresse.mockImplementation(async () => {
          if (fall === 'unlesbar') throw new Error('Keystore');
          return TRESOR_B;
        });
        await act(async () => mockFokus(false));
        await act(async () => mockFokus(true));
        await fertig();
        expect(text(r)).not.toContain(TRESOR);
      }
      await zahle();
      if (fall === 'nichts') expect(sendTransaction).toHaveBeenCalledWith({ to: TRESOR, value: 10n ** 18n });
      else {
        expect(sendTransaction).not.toHaveBeenCalled();
        expect(text(r)).toContain('common.failedTryAgain');
      }
    });

    it('Missbrauch: unter der Adresse eines neuen Tresors stehen Guthaben und Menschsein des entfernten nicht', async () => {
      getBalance.mockImplementation(async (a: string) => (a === TRESOR ? { is_human: true } : null));
      try {
        const r = await seite();
        expect(mitId(r, 'tresor-mensch-da').length).toBeGreaterThan(0);
        const a = await frage(r);
        keinerDa();
        await bestaetige(a);
        tresorEinrichten.mockResolvedValueOnce(TRESOR_B);
        await act(async () => void mitId(r, 'tresor-phrase')[0].props.onChangeText(Array(12).fill('wort').join(' ')));
        mockAdresse.mockImplementation(async () => TRESOR_B);
        tresorStand.mockImplementationOnce(() => new Promise(() => {}));
        getBalance.mockImplementation(() => new Promise(() => {}));
        await druecke(r, 'tresor-einrichten');
        expect(text(r)).toContain(TRESOR_B);
        expect(text(r)).not.toMatch(/[0-9]\.0000/);
        expect(mitId(r, 'tresor-mensch-da')).toHaveLength(0);
      } finally {
        getBalance.mockImplementation(async () => null);
      }
    });

    it('"nicht lesbar" gilt nur fuer die Wallet, bei der es so war', async () => {
      mockAdresse.mockImplementation(async () => {
        throw new Error('tresor_adresse_unlesbar');
      });
      const r = await seite();
      expect(text(r)).toContain('tresor.unlesbar');
      mockSigner = WALLET_B;
      mockAdresse.mockImplementation(() => new Promise(() => {}) as any);
      await act(async () => r.update(<Tresor />));
      await fertig();
      expect(text(r)).not.toContain('tresor.unlesbar');
      expect(mitId(r, 'tresor-entfernen')).toHaveLength(0);
    });
  });

  describe('nur der Tresor der jetzigen Wallet', () => {
    const WALLET_B = { address: '0x' + '33'.repeat(20) };
    const TRESOR_B = '0x' + '44'.repeat(20);
    const wechsle = async (r: any, w: typeof WALLET_A) => {
      mockSigner = w;
      await act(async () => r.update(<Tresor />));
      await fertig();
    };

    it('Missbrauch: Die spaete Antwort fuer die vorige Wallet ersetzt den Tresor der neuen nicht', async () => {
      const spaet = spaeter();
      mockAdresse.mockImplementationOnce(() => spaet.p as any);
      const r = await seite();
      mockAdresse.mockImplementation(async () => TRESOR_B);
      await wechsle(r, WALLET_B);
      await act(async () => spaet.schicke(TRESOR));
      await fertig();
      expect(text(r)).toContain(TRESOR_B);
      expect(text(r)).not.toContain(TRESOR);
    });

    it('Missbrauch: spaeter Stand, spaetes Konto und spaetes Menschsein der vorigen Wallet gelten nicht fuer die neue', async () => {
      const { getBalance, getWirtschaftKonto } = require('@/lib/api');
      const [stand, konto, mensch] = [spaeter(), spaeter(), spaeter()];
      require('@/lib/tresor').tresorStand.mockImplementationOnce(() => stand.p);
      getWirtschaftKonto.mockImplementationOnce(() => konto.p);
      getBalance.mockImplementationOnce(() => mensch.p).mockImplementationOnce(() => mensch.p);
      const r = await seite();
      mockAdresse.mockImplementation(async () => TRESOR_B);
      await wechsle(r, WALLET_B);
      expect(text(r)).toContain('10.0000');
      await act(async () => {
        stand.schicke({ ab: 1, nonce: '0', guthaben: 99 });
        konto.schicke({ art: 'mensch', guthaben: 99, aktiv: true, gleichgewicht: true });
        mensch.schicke({ is_human: true });
      });
      await fertig();
      expect(text(r)).toContain('10.0000');
      expect(text(r)).not.toContain('99.0000');
      expect(mitId(r, 'tresor-mensch-da')).toHaveLength(0);
      // Mit dem Konto der vorigen (keine Gebuehr) gingen die 10 ganz hinaus.
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      await act(async () => {
        mitId(r, 'tresor-an')[0].props.onChangeText(AN);
        mitId(r, 'tresor-betrag')[0].props.onChangeText('10');
      });
      await act(async () => void mitId(r, 'tresor-senden')[0].props.onPress());
      expect(alert).not.toHaveBeenCalled();
      expect(text(r)).toContain(SENDE_FEHLER_TEXT.guthaben);
    });

    it('meldet ein Senden der vorigen Wallet erst nach dem Wechsel kein_tresor, oeffnet sich bei der neuen kein Einrichten', async () => {
      const spaet = spaeter();
      mockSenden.mockImplementation(() => spaet.p);
      const r = await seite();
      const { lauf } = await senden(r);
      mockAdresse.mockImplementation(async () => TRESOR_B);
      await wechsle(r, WALLET_B);
      await act(async () => {
        spaet.schicke({ ok: false, meldung: 'kein_tresor' });
        await lauf;
      });
      await fertig();
      expect(text(r)).toContain(TRESOR_B);
      expect(mitId(r, 'tresor-phrase')).toHaveLength(0);
    });

    it('Missbrauch: wechselt die Wallet, waehrend die Frage zum Senden offen ist, sendet das Ja nichts', async () => {
      const r = await seite();
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      await act(async () => {
        mitId(r, 'tresor-an')[0].props.onChangeText(AN);
        mitId(r, 'tresor-betrag')[0].props.onChangeText('1');
      });
      await act(async () => void mitId(r, 'tresor-senden')[0].props.onPress());
      mockAdresse.mockImplementation(async () => TRESOR_B);
      await wechsle(r, WALLET_B);
      await act(async () => (alert.mock.calls[0][2] as any[]).find((k) => k.text === 'tresor.sendenKnopf').onPress());
      await fertig();
      expect(mockSenden).not.toHaveBeenCalled();
      expect(text(r)).toContain('common.failedTryAgain');
      expect(mitId(r, 'tresor-einzahlen')[0].props.disabled).toBe(false);
    });

    it('solange der Tresor der neuen Wallet laedt, steht der alte nicht da', async () => {
      const r = await seite();
      expect(text(r)).toContain(TRESOR);
      mockAdresse.mockImplementation(() => new Promise(() => {}) as any);
      await wechsle(r, WALLET_B);
      expect(text(r)).not.toContain(TRESOR);
      expect(mitId(r, 'tresor-einzahlen')).toHaveLength(0);
    });

    it('Missbrauch: Das Neuladen 3 s nach dem Senden gilt nicht fuer die inzwischen gewaehlte Wallet', async () => {
      mockSenden.mockResolvedValue(GEBUCHT);
      const r = await seite();
      const { lauf } = await senden(r);
      await act(async () => void (await lauf));
      mockAdresse.mockImplementation(async () => TRESOR_B);
      await wechsle(r, WALLET_B);
      mockAdresse.mockImplementation(async () => TRESOR);
      await act(async () => void jest.advanceTimersByTime(3000));
      await fertig();
      expect(text(r)).toContain(TRESOR_B);
      expect(text(r)).not.toContain(TRESOR);
    });

    it('dieses Neuladen verwirft auch das noch laufende Laden der neuen Wallet nicht', async () => {
      mockSenden.mockResolvedValue(GEBUCHT);
      const r = await seite();
      const { lauf } = await senden(r);
      await act(async () => void (await lauf));
      const langsam = spaeter();
      mockAdresse.mockImplementationOnce(() => langsam.p as any);
      await wechsle(r, WALLET_B);
      await act(async () => void jest.advanceTimersByTime(3000));
      await act(async () => langsam.schicke(TRESOR_B));
      await fertig();
      expect(text(r)).toContain(TRESOR_B);
    });
  });

  it.each([
    ['ein frueheres Einrichten wartet noch auf das Geraet', 'tresor_einrichten_wartet', 'tresor.einrichtenWartet', 'tresor.fehler'],
    ['die Wallet hat hier einen anderen Tresor', 'tresor_anderer', 'tresor.anderer', 'tresor.fehler'],
    ['die Person hat dabei Wallet oder Tresor entfernt', 'tresor_entfernt', 'tresor.einrichtenEntfernt', 'tresor.fehler'],
    ['ein anderer Fehler', 'Keystore', 'tresor.fehler', 'tresor.einrichtenWartet'],
  ])('Einrichten scheitert, %s: die Seite sagt es, und das Einrichten bleibt', async (_name, grund, da, nicht) => {
    const { tresorEinrichten } = require('@/lib/tresor');
    const r = await keinTresor();
    tresorEinrichten.mockRejectedValueOnce(new Error(grund));
    await act(async () => {
      mitId(r, 'tresor-phrase')[0].props.onChangeText(Array(12).fill('wort').join(' '));
    });
    await act(async () => {
      mitId(r, 'tresor-einrichten')[0].props.onPress();
    });
    await fertig();
    expect(text(r)).toContain(da);
    expect(text(r)).not.toContain(nicht);
    expect(text(r)).not.toContain('tresor_');
    expect(mitId(r, 'tresor-phrase')).toHaveLength(1);
  });

  it('andere Fehler zeigen kein Einrichten', async () => {
    mockSenden.mockResolvedValue({ ok: false, meldung: 'netz' });
    const r = await seite();
    const { lauf } = await senden(r);
    await act(async () => {
      await lauf;
    });
    await fertig();
    expect(mitId(r, 'tresor-phrase')).toHaveLength(0);
  });

  it('Frist der Seite um (165 s: 120 s, 2 x 20 s Antwort, 5 s): "unklar", nie "nicht gesendet"', async () => {
    mockSenden.mockImplementation(() => new Promise(() => {}));
    const r = await seite();
    const { lauf } = await senden(r);
    expect(text(r)).not.toContain('wallet.unklar');
    await act(async () => {
      jest.advanceTimersByTime(164_999);
    });
    expect(text(r)).not.toContain('wallet.unklar');
    await act(async () => {
      jest.advanceTimersByTime(1);
      await lauf;
    });
    expect(text(r)).toContain('wallet.unklar');
  });

  it.each([
    ['gebucht', 'offen_gebucht', 'tresor.offenGebucht'],
    ['vielleicht gebucht', 'offen_unklar', 'tresor.offenUnklar'],
  ])('ein frueheres Senden ist %s: Meldung, neu laden, erledigt, nichts gesendet', async (_name, meldung, key) => {
    const erledigt = jest.fn(async () => undefined);
    mockSenden.mockResolvedValue({ ok: false, meldung, erledigt });
    const r = await seite();
    expect(mockAdresse).toHaveBeenCalledTimes(1);
    const { lauf } = await senden(r);
    await act(async () => {
      await lauf;
    });
    await fertig();
    expect(text(r)).toContain(key);
    expect(mockAdresse).toHaveBeenCalledTimes(2);
    expect(erledigt).toHaveBeenCalledTimes(1);
  });

  it.each(['offen_gebucht', 'offen_unklar', 'unklar', 'abgebrochen'])(
    'Missbrauch: der Knoten lehnt mit dem Text %j ab: seine Ablehnung, kein Neuladen',
    async (grund) => {
      mockSenden.mockResolvedValue({ ok: false, meldung: 'abgelehnt', grund });
      const r = await seite();
      const { lauf } = await senden(r);
      await act(async () => {
        await lauf;
      });
      await fertig();
      expect(text(r)).toContain('tresor.fehler');
      for (const key of ['tresor.offenGebucht', 'tresor.offenUnklar', 'wallet.unklar', 'wallet.err_abgebrochen']) {
        expect(text(r)).not.toContain(key);
      }
      expect(mockAdresse).toHaveBeenCalledTimes(1);
    },
  );

  it('Buchung bestaetigt: "Erledigt", dann erledigt()', async () => {
    const erledigt = jest.fn(async () => undefined);
    mockSenden.mockResolvedValue({ ...GEBUCHT, erledigt });
    const r = await seite();
    const { lauf } = await senden(r);
    await act(async () => {
      await lauf;
    });
    expect(text(r)).toContain('tresor.fertig');
    expect(erledigt).toHaveBeenCalledTimes(1);
  });

  it('Bestaetigung nach der Frist der Seite: "unklar" bleibt, erledigt() nie', async () => {
    const erledigt = jest.fn(async () => undefined);
    const e = spaeter();
    mockSenden.mockImplementation(() => e.p);
    const r = await seite();
    const { lauf } = await senden(r);
    await act(async () => {
      jest.advanceTimersByTime(165_000);
      await lauf;
    });
    expect(text(r)).toContain('wallet.unklar');
    await act(async () => {
      e.schicke({ ...GEBUCHT, erledigt });
    });
    await fertig();
    expect(text(r)).toContain('wallet.unklar');
    expect(text(r)).not.toContain('tresor.fertig');
    expect(erledigt).not.toHaveBeenCalled();
  });

  it.each([
    ['unklar', { ok: false, meldung: 'unklar' }, 'wallet.unklar'],
    ['frueher gebucht', { ok: false, meldung: 'offen_gebucht', erledigt: async () => undefined }, 'tresor.offenGebucht'],
    ['gebucht', GEBUCHT, 'tresor.fertig'],
    ['keine Antwort bis zur Frist der Seite', null, 'wallet.unklar'],
  ])('wechselt die Wallet, bleibt stehen, was aus dem Senden wurde, mit der Adresse des Tresors davor: %s', async (_name, ergebnis, key) => {
    mockSenden.mockImplementation(() => (ergebnis ? Promise.resolve(ergebnis) : new Promise(() => {})));
    const r = await seite();
    const { lauf } = await senden(r);
    await act(async () => {
      if (!ergebnis) jest.advanceTimersByTime(165_000);
      await lauf;
    });
    await fertig();
    const DAVOR = '0x2222…2222: ';
    expect(text(r)).toContain(key);
    expect(text(r)).not.toContain(DAVOR);
    const wechsle = async (address: string, tresor: any) => {
      mockAdresse.mockImplementation(async () => tresor);
      mockSigner = { ...WALLET_A, address };
      await act(async () => r.update(<Tresor />));
      await fertig();
    };
    await wechsle('0x' + '33'.repeat(20), '0x' + '44'.repeat(20));
    expect(text(r)).toContain(DAVOR + key);
    await wechsle('0x' + '55'.repeat(20), null);
    expect(text(r)).toContain(DAVOR + key);
    await wechsle(WALLET_A.address, TRESOR);
    expect(text(r)).toContain(key);
    expect(text(r)).not.toContain(DAVOR);
  });

  it('Seite geschlossen, dann kommt die Bestaetigung: erledigt() nie', async () => {
    const erledigt = jest.fn(async () => undefined);
    const e = spaeter();
    mockSenden.mockImplementation(() => e.p);
    const r = await seite();
    const { lauf } = await senden(r);
    act(() => r.unmount());
    offen = null;
    await act(async () => {
      e.schicke({ ...GEBUCHT, erledigt });
      await lauf;
    });
    await fertig();
    expect(erledigt).not.toHaveBeenCalled();
  });

  it('Seite verdeckt, dann kommt die Bestaetigung: erledigt() erst, wenn sie wieder zu sehen ist', async () => {
    const erledigt = jest.fn(async () => undefined);
    const e = spaeter();
    mockSenden.mockImplementation(() => e.p);
    const r = await seite();
    const { lauf } = await senden(r);
    await act(async () => mockFokus(false));
    await act(async () => {
      e.schicke({ ...GEBUCHT, erledigt });
      await lauf;
    });
    await fertig();
    expect(text(r)).toContain('tresor.fertig');
    expect(erledigt).not.toHaveBeenCalled();
    await act(async () => mockFokus(true));
    await fertig();
    expect(erledigt).toHaveBeenCalledTimes(1);
  });

  it('verdeckt und dann geschlossen: erledigt() nie', async () => {
    const erledigt = jest.fn(async () => undefined);
    const e = spaeter();
    mockSenden.mockImplementation(() => e.p);
    const r = await seite();
    const { lauf } = await senden(r);
    await act(async () => mockFokus(false));
    await act(async () => {
      e.schicke({ ...GEBUCHT, erledigt });
      await lauf;
    });
    act(() => r.unmount());
    offen = null;
    await fertig();
    expect(erledigt).not.toHaveBeenCalled();
  });

  it('App im Hintergrund, dann kommt die Bestaetigung: erledigt() erst, wenn sie wieder vorn ist, und nur einmal', async () => {
    const erledigt = jest.fn(async () => undefined);
    const e = spaeter();
    mockSenden.mockImplementation(() => e.p);
    const r = await seite();
    const { lauf } = await senden(r);
    act(() => mockApp('background'));
    await act(async () => {
      e.schicke({ ...GEBUCHT, erledigt });
      await lauf;
    });
    await fertig();
    expect(text(r)).toContain('tresor.fertig');
    expect(erledigt).not.toHaveBeenCalled();
    act(() => mockApp('inactive'));
    expect(erledigt).not.toHaveBeenCalled();
    act(() => mockApp('active'));
    await fertig();
    expect(erledigt).toHaveBeenCalledTimes(1);
    act(() => mockApp('background'));
    act(() => mockApp('active'));
    await fertig();
    expect(erledigt).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['erst die App, dann die Seite', 'app'],
    ['erst die Seite, dann die App', 'seite'],
  ])('verdeckt und im Hintergrund: erledigt() erst, wenn beides wieder gilt (%s)', async (_name, zuerst) => {
    const erledigt = jest.fn(async () => undefined);
    const e = spaeter();
    mockSenden.mockImplementation(() => e.p);
    const r = await seite();
    const { lauf } = await senden(r);
    await act(async () => mockFokus(false));
    act(() => mockApp('background'));
    await act(async () => {
      e.schicke({ ...GEBUCHT, erledigt });
      await lauf;
    });
    await fertig();
    await act(async () => (zuerst === 'app' ? mockApp('active') : mockFokus(true)));
    await fertig();
    expect(erledigt).not.toHaveBeenCalled();
    await act(async () => (zuerst === 'app' ? mockFokus(true) : mockApp('active')));
    await fertig();
    expect(erledigt).toHaveBeenCalledTimes(1);
  });

  it('erledigt() haengt: nach 20 s ist die Seite wieder frei, "Erledigt" bleibt', async () => {
    mockSenden.mockResolvedValue({ ...GEBUCHT, erledigt: () => new Promise(() => {}) });
    const r = await seite();
    const { lauf } = await senden(r);
    await fertig();
    expect(mitId(r, 'tresor-senden')[0].props.disabled).toBe(true);
    await act(async () => {
      jest.advanceTimersByTime(20_000);
      await lauf;
    });
    expect(text(r)).toContain('tresor.fertig');
    expect(text(r)).not.toContain('wallet.unklar');
    expect(mitId(r, 'tresor-senden')[0].props.disabled).toBe(false);
  });
});

// Einzahlen aus der Wallet: die Seite sagt, woran es lag (Pruefung von #228, Befund 1).
describe('Tresor-Seite: Einzahlen', () => {
  const vomKnoten = (message: string) => Object.assign(new Error(`could not coalesce error (error={ "message": "${message}" }, code=UNKNOWN_ERROR, version=6)`), {
    shortMessage: 'could not coalesce error', code: 'UNKNOWN_ERROR', error: { code: -32000, message },
  });
  afterEach(() => {
    act(() => offen?.unmount());
    offen = null;
    jest.restoreAllMocks();
    mockSigner = WALLET_A;
    mockAdresse.mockImplementation(async () => TRESOR);
  });

  it.each([
    ['nur lesend', vomKnoten('this node does not accept transfers'), 'wallet.err_nichtAngenommen'],
    ['beschaeftigt', vomKnoten('server busy'), 'wallet.err_beschaeftigt'],
    ['Tresor voll: Rat zum Umzug, nicht zu einem Unternehmenskonto', vomKnoten('recipient is a free address and may hold at most 250 AEQ'), 'tresor.einzahlenVoll'],
    ['unbekannter Grund', vomKnoten('ein neuer Grund'), 'wallet.errUnknown (ein neuer Grund)'],
    ['Zeitueberschreitung', Object.assign(new Error('x'), { code: 'TIMEOUT' }), 'wallet.err_sendenUnklar'],
    ['gelungen', null, 'tresor.fertig'],
  ])('%s; nach einem Wechsel des Tresors steht seine Adresse davor', async (_name, fehler, erwartet) => {
    const sendTransaction = jest.fn(async () => { if (fehler) throw fehler; });
    mockSigner = { ...WALLET_A, sendTransaction } as any;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const r = await seite();
    await act(async () => mitId(r, 'tresor-einzahlen-betrag')[0].props.onChangeText('1,5'));
    await act(async () => mitId(r, 'tresor-einzahlen')[0].props.onPress());
    await act(async () => (alert.mock.calls[0][2] as any[]).find((k) => k.text === 'tresor.einzahlenKnopf').onPress());
    expect(sendTransaction).toHaveBeenCalledWith({ to: TRESOR, value: 1_500_000_000_000_000_000n });
    expect(text(r)).toContain(erwartet);
    expect(text(r)).not.toContain('could not coalesce');
    expect(text(r)).not.toContain('0x2222…2222: ');
    mockAdresse.mockImplementation(async () => '0x' + '44'.repeat(20));
    mockSigner = { ...WALLET_A, address: '0x' + '33'.repeat(20) };
    await act(async () => r.update(<Tresor />));
    await fertig();
    expect(text(r)).toContain('0x2222…2222: ' + erwartet);
  });

  it('Missbrauch: wechselt die Wallet, waehrend die Frage offen ist, zahlt das Ja nichts ein, auch wenn beide denselben Tresor haben', async () => {
    const sendTransaction = jest.fn(async () => undefined);
    mockSigner = { ...WALLET_A, sendTransaction } as any;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const r = await seite();
    await act(async () => mitId(r, 'tresor-einzahlen-betrag')[0].props.onChangeText('1,5'));
    await act(async () => mitId(r, 'tresor-einzahlen')[0].props.onPress());
    mockSigner = { ...WALLET_A, address: '0x' + '33'.repeat(20), sendTransaction } as any;
    await act(async () => r.update(<Tresor />));
    await fertig();
    expect(text(r)).toContain(TRESOR);
    await act(async () => (alert.mock.calls[0][2] as any[]).find((k) => k.text === 'tresor.einzahlenKnopf').onPress());
    await fertig();
    expect(sendTransaction).not.toHaveBeenCalled();
    expect(text(r)).toContain('common.failedTryAgain');
  });

  it.each([
    ['Einzahlen', 'tresor-einzahlen', 'tresor.einzahlenKnopf', [0, 1]],
    ['Einzahlen, die zweite Frage zuerst', 'tresor-einzahlen', 'tresor.einzahlenKnopf', [1, 0]],
    ['Senden', 'tresor-senden', 'tresor.sendenKnopf', [0, 1]],
    ['Senden, die zweite Frage zuerst', 'tresor-senden', 'tresor.sendenKnopf', [1, 0]],
  ])('Missbrauch: Oeffnen zwei schnelle Druecke zwei Fragen, zahlt nur das erste Ja (%s)', async (_name, id, knopf, reihe) => {
    const sendTransaction = jest.fn(async () => undefined);
    mockSigner = { ...WALLET_A, sendTransaction } as any;
    mockSenden.mockReset();
    mockSenden.mockResolvedValue(GEBUCHT);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const r = await seite();
    const fuelle = () =>
      act(async () => {
        mitId(r, 'tresor-einzahlen-betrag')[0].props.onChangeText('1');
        mitId(r, 'tresor-an')[0].props.onChangeText(AN);
        mitId(r, 'tresor-betrag')[0].props.onChangeText('1');
      });
    const ja = (nr: number) => act(async () => (alert.mock.calls[nr][2] as any[]).find((k) => k.text === knopf).onPress());
    const gezahlt = () => sendTransaction.mock.calls.length + mockSenden.mock.calls.length;
    await fuelle();
    const druck = mitId(r, id)[0].props.onPress;
    await act(async () => {
      druck();
      druck();
    });
    expect(alert).toHaveBeenCalledTimes(2);
    for (const nr of reihe) await ja(nr);
    await fertig();
    expect(gezahlt()).toBe(1);
    expect(text(r)).toContain('tresor.fertig');
    // Eine neue Frage gilt wieder.
    await fuelle();
    await act(async () => mitId(r, id)[0].props.onPress());
    await ja(2);
    await fertig();
    expect(gezahlt()).toBe(2);
  });

  it('stehen eine Frage zum Einzahlen und eine zum Senden zugleich da, gilt jedes Ja', async () => {
    const sendTransaction = jest.fn(async () => undefined);
    mockSigner = { ...WALLET_A, sendTransaction } as any;
    mockSenden.mockReset();
    mockSenden.mockResolvedValue(GEBUCHT);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const r = await seite();
    await act(async () => {
      mitId(r, 'tresor-einzahlen-betrag')[0].props.onChangeText('1');
      mitId(r, 'tresor-an')[0].props.onChangeText(AN);
      mitId(r, 'tresor-betrag')[0].props.onChangeText('1');
    });
    const druecke = ['tresor-einzahlen', 'tresor-senden'].map((id) => mitId(r, id)[0].props.onPress);
    await act(async () => druecke.forEach((d) => d()));
    for (const [nr, knopf] of [[0, 'tresor.einzahlenKnopf'], [1, 'tresor.sendenKnopf']] as const) {
      await act(async () => (alert.mock.calls[nr][2] as any[]).find((k) => k.text === knopf).onPress());
      await fertig();
    }
    expect(sendTransaction).toHaveBeenCalledTimes(1);
    expect(mockSenden).toHaveBeenCalledTimes(1);
  });
});
