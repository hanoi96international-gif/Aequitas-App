/**
 * app/(tabs)/wallet.tsx, Fach Konto (Tresor): Eine Wallet in der App mit
 * Tresor sendet nur aus dem Tresor (ausTresorSenden mit von = Tresor) und
 * empfaengt dort. Ohne Tresor sendet sie nicht und bekommt den Hinweis zum
 * Einrichten. Missbrauchsfaelle: Antwortet der Knoten nicht, sendet der
 * Tab nicht, auch nicht klassisch. Ist offen, ob es einen Tresor gibt (noch
 * nicht gelesen, Speicher nicht lesbar oder ohne Antwort binnen FRIST_MS, nach
 * einem Wechsel der Wallet), sendet und empfaengt er nicht; eine spaete Antwort
 * zur vorigen Wallet zaehlt nicht. Ohne Tresor rechnet er weder Hoechstbetrag
 * noch Gebuehr aus. Ein zweites Bestaetigen, waehrend ein Senden laeuft, tut nichts.
 * Mit WalletConnect sendet der Tab nicht: Die klassische Ueberweisung gibt es
 * in der App nicht mehr.
 *
 * Quantengeld: Bezahlen und Empfangen stehen oben; Adresse, Senden aus dem
 * Tresor und die Seiten fuer Fachleute erst nach dem Aufklappen. Der Tab sagt,
 * worauf der Lauf im Hintergrund wartet.
 *
 * Fach Token: Der Quanten-Token der App zaehlt zum Kontostand. Ist sein
 * Zustand im Geraet nicht lesbar oder sein Wert unbekannt, gibt es keine
 * Summe ("—"), nie eine zu kleine.
 */
import React from 'react';
import { Alert, AppState } from 'react-native';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const ALT = '0x' + '11'.repeat(20);
const ALT_B = '0x' + '33'.repeat(20);
const TRESOR = '0x' + '22'.repeat(20);
const AN = '0x' + 'AB'.repeat(20);

let mockWallet: any = {};
const mockGelesen = jest.fn();
const mockStand = jest.fn();
const mockSenden = jest.fn();
const mockKonten = new Map<string, any>();
const mockZustand = jest.fn();
const mockWStand = jest.fn();
let mockGeld: any;
const mockEntsperren = jest.fn();
/** Der sichere Speicher des Geraets, in dem der Eintrag der Zahlung liegt. */
const mockDaten = new Map<string, string>();
const mockU = { speicher: { lesen: async (k: string) => mockDaten.get(k) ?? null } };
let zurueckInDieApp: () => void;
/** Der Tab ist wieder zu sehen. */
let mockWiederDa: () => void;
let mockScanner: any;
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), canGoBack: () => false, back: jest.fn() },
  useFocusEffect: (cb: () => void) => {
    mockWiederDa = cb;
    require('react').useEffect(() => cb(), [cb]);
  },
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string, p?: { adresse?: string; grund?: string }) => [k, p?.adresse ?? p?.grund].filter(Boolean).join(' '), lang: 'de' }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => mockWallet }));
jest.mock('@/contexts/QuantengeldContext', () => ({ useQuantengeld: () => ({ stand: mockGeld, u: mockU, entsperren: mockEntsperren }) }));
// Die echte Frist (lib/signer.ts), damit die Fristen des Tabs mitgeprueft werden.
jest.mock('@/lib/signer', () => ({ withTimeout: (...a: [Promise<any>, number, string]) => jest.requireActual('@/lib/signer').withTimeout(...a) }));
jest.mock('@/lib/api', () => ({
  getWirtschaftKonto: jest.fn(async (a: string) => mockKonten.get(a) ?? null),
  getWirtschaftRegeln: jest.fn(async () => null),
  postFaucet: jest.fn(),
}));
jest.mock('@/lib/tresor', () => ({
  tresorAdresseGelesen: (w: string) => mockGelesen(w),
  tresorStand: (a: string) => mockStand(a),
  ausTresorSenden: (...a: unknown[]) => mockSenden(...a),
}));
jest.mock('@/lib/quantenSInhaberin', () => ({ ...jest.requireActual('@/lib/quantenSInhaberin'), standardUmgebung: () => ({}), zustandAnzeigen: () => mockZustand() }));
jest.mock('@/lib/quantenW', () => ({ ...jest.requireActual('@/lib/quantenW'), holeQuantenWStand: (k: string) => mockWStand(k) }));
jest.mock('react-native-qrcode-svg', () => () => null);
jest.mock('@/components/QrScanner', () => ({
  QrScanner: (p: any) => {
    mockScanner = p;
    return null;
  },
}));
jest.mock('@/components/Kasse', () => ({ Kasse: () => null }));
jest.mock('@/components/Verlauf', () => ({ Verlauf: () => null }));

import { router } from 'expo-router';
import Wallet from '../../app/(tabs)/wallet';
import { FRIST_MS } from '../frist';
import { QuantenSFehler } from '../quantenS';
import { ZAHLUNG, type Zahlung } from '../quantenSZahlung';
import { stelle } from './hilfe/dienstWelt';

function wallet(mode: string, address: string) {
  return { address, mode, balance: { balance: 5, tusd_balance: 0 }, signer: { address, sendTransaction: jest.fn(async () => '0x' + 'cd'.repeat(32)), signMessage: jest.fn() }, refreshBalance: jest.fn(), disconnectWallet: jest.fn() };
}
function aufschub<T>() {
  let weiter!: (v: T) => void;
  let fehler!: (e: Error) => void;
  const p = new Promise<T>((r, f) => {
    weiter = r;
    fehler = f;
  });
  return { p, weiter, fehler };
}

type Aufschub = ReturnType<typeof aufschub<string | null>>;

const fertig = () => act(async () => new Promise<void>((weiter) => setImmediate(weiter)));
const offen: any[] = [];
/** auf: mit aufgeklapptem Teil „Erweitert“. */
async function tab(auf = true) {
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<Wallet />);
  });
  offen.push(r);
  await fertig();
  if (auf) await tippe(r, 'wallet-erweitert');
  return r;
}
async function tippe(r: any, id: string) {
  await act(async () => {
    mitId(r, id)[0].props.onPress();
  });
}
const mitId = (r: any, id: string) => r.root.findAll((n: any) => n.props?.testID === id && typeof n.type !== 'string');
const sendeKnopf = (r: any) => mitId(r, 'wallet-senden')[0];
const texte = (r: any): string[] =>
  r.root.findAll((n: any) => n.type === 'Text').map((n: any) => [].concat(n.props.children).filter((c) => typeof c === 'string').join(''));
async function eingeben(r: any, an: string, betrag: string) {
  const feld = (ph: string) => r.root.find((n: any) => n.props?.placeholder === ph && n.props.onChangeText);
  await act(async () => {
    feld('wallet.recipientPlaceholder').props.onChangeText(an);
    feld('wallet.amountPlaceholder').props.onChangeText(betrag);
  });
}
// Drueckt Senden; gibt den Knopf zum Bestaetigen des Dialogs zurueck (oder null ohne Dialog).
async function senden(r: any, alert: jest.SpyInstance) {
  const vorher = alert.mock.calls.length;
  await act(async () => {
    sendeKnopf(r).props.onPress();
  });
  if (alert.mock.calls.length === vorher) return null;
  const knoepfe = alert.mock.calls[alert.mock.calls.length - 1][2] as any[];
  return knoepfe.find((k) => k.style !== 'cancel');
}

let alert: jest.SpyInstance;
// Uhren der Tests: Das Neuladen 3 s nach einem Senden laeuft im Test, nicht danach.
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
  mockGelesen.mockReset();
  mockStand.mockReset().mockImplementation(async () => ({ ab: 1, nonce: '0', guthaben: 100 }));
  mockSenden.mockReset().mockImplementation(async () => ({ ok: true, txHash: '0x' + 'ef'.repeat(32) }));
  mockKonten.clear();
  mockZustand.mockReset().mockImplementation(async () => null);
  mockWStand.mockReset();
  mockGeld = { offen: [], zahlung: null, gesperrt: {}, fehler: {} };
  mockDaten.clear();
  const horcher = new Set<(s: any) => void>();
  zurueckInDieApp = () => horcher.forEach((h) => h('active'));
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, h: (s: any) => void) => {
    horcher.add(h);
    return { remove: () => horcher.delete(h) };
  }) as any);
  mockEntsperren.mockReset().mockImplementation(async () => {});
  (router.push as jest.Mock).mockClear();
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => {
    jest.runOnlyPendingTimers();
  });
  for (const r of offen.splice(0)) {
    await act(async () => {
      r.unmount();
    });
  }
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('Wallet-Tab mit Tresor', () => {
  it('sendet aus dem Tresor, nie klassisch, und laedt danach neu', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => TRESOR);
    const r = await tab();
    expect(mitId(r, 'wallet-summe')[0].props.children).toBe('105');
    await eingeben(r, AN, '1');
    const los = await senden(r, alert);
    expect(los.text).toBe('tresor.sendenKnopf');
    await act(async () => {
      await los.onPress();
    });
    await fertig();
    expect(mockSenden).toHaveBeenCalledTimes(1);
    const [an, wei, opts] = mockSenden.mock.calls[0];
    expect([an, wei, opts.von]).toEqual([AN.toLowerCase(), 10n ** 18n, TRESOR]);
    expect(mockWallet.signer.sendTransaction).not.toHaveBeenCalled();
    expect(texte(r)).toContain('wallet.sentTx0xefefefefef…');
    const gelesen = mockGelesen.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    await fertig();
    expect(mockWallet.refreshBalance).toHaveBeenCalled();
    expect(mockGelesen.mock.calls.length).toBe(gelesen + 1);
  });

  it.each([TRESOR, ALT])('Missbrauch: an eine eigene Adresse (%s) geht aus dem Tresor nichts', async (an) => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => TRESOR);
    const r = await tab();
    await eingeben(r, an, '1');
    expect(await senden(r, alert)).toBeNull();
    expect(texte(r)).toContain('✗ wallet.sendToSelf');
    expect(mockSenden).not.toHaveBeenCalled();
  });

  it('zeigt "unklar", wenn das Senden ohne sichere Antwort endet, und laedt neu, wenn ein frueheres gebucht ist', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => TRESOR);
    mockSenden.mockImplementation(async () => {
      throw new Error('kaputt');
    });
    const r = await tab();
    await eingeben(r, AN, '1');
    let los = await senden(r, alert);
    await act(async () => {
      await los.onPress();
    });
    expect(texte(r)).toContain('✗ wallet.unklar');
    mockSenden.mockImplementation(async () => ({ ok: false, meldung: 'offen_gebucht' }));
    const gelesen = mockGelesen.mock.calls.length;
    los = await senden(r, alert);
    await act(async () => {
      await los.onPress();
    });
    await fertig();
    expect(texte(r)).toContain('✗ tresor.offenGebucht');
    expect(mockGelesen.mock.calls.length).toBe(gelesen + 1);
    expect(mockWallet.signer.sendTransaction).not.toHaveBeenCalled();
  });

  it('Missbrauch: antwortet der Knoten nicht, sendet der Tab nicht, auch nicht klassisch', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => TRESOR);
    mockStand.mockImplementation(async () => null);
    const r = await tab();
    expect(mitId(r, 'wallet-summe')[0].props.children).toBe('—');
    await eingeben(r, AN, '1');
    expect(await senden(r, alert)).toBeNull();
    expect(texte(r)).toContain('✗ wallet.err_netz');
    expect(mockSenden).not.toHaveBeenCalled();
    expect(mockWallet.signer.sendTransaction).not.toHaveBeenCalled();
  });

  it('Missbrauch: nimmt die Kette aus dem Tresor noch nicht an, ist Senden aus', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => TRESOR);
    mockStand.mockImplementation(async () => ({ ab: 0, nonce: '0', guthaben: 100 }));
    const r = await tab();
    expect(sendeKnopf(r).props.disabled).toBe(true);
    expect(texte(r)).toContain('tresor.inaktiv');
    await eingeben(r, AN, '1');
    expect(await senden(r, alert)).toBeNull();
    expect(mockSenden).not.toHaveBeenCalled();
    expect(mockWallet.signer.sendTransaction).not.toHaveBeenCalled();
  });

  it('empfaengt im Tresor; liegt das Menschsein noch auf der alten Adresse und ist der Tresor frei, dort', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => TRESOR);
    const r = await tab();
    await tippe(r, 'wallet-adresse');
    const empfang = () => mitId(r, 'empfangsadresse')[0]?.props.children;
    expect(empfang()).toBe(TRESOR);
    mockKonten.set(ALT, { aktiv: true, art: 'mensch' });
    mockKonten.set(TRESOR, { aktiv: true, art: 'frei', grenze: 250 });
    await act(async () => {
      r.update(<Wallet />);
    });
    mockWallet = { ...mockWallet, balance: { balance: 6, tusd_balance: 0 } };
    await act(async () => {
      r.update(<Wallet />);
    });
    await fertig();
    expect(empfang()).toBe(ALT);
  });

  it('Missbrauch: ein zweites Bestaetigen, waehrend ein Senden laeuft, sendet nicht noch einmal', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => TRESOR);
    const d = aufschub<any>();
    mockSenden.mockImplementation(() => d.p);
    const r = await tab();
    await eingeben(r, AN, '1');
    const erster = await senden(r, alert);
    const zweiter = await senden(r, alert);
    await act(async () => {
      void erster.onPress();
    });
    await act(async () => {
      void zweiter.onPress();
    });
    expect(mockSenden).toHaveBeenCalledTimes(1);
    await act(async () => {
      d.weiter({ ok: false, meldung: 'abgebrochen' });
    });
    await fertig();
    // Danach geht ein gewolltes neues Senden wieder.
    mockSenden.mockImplementation(async () => ({ ok: false, meldung: 'abgebrochen' }));
    const dritter = await senden(r, alert);
    await act(async () => {
      await dritter.onPress();
    });
    expect(mockSenden).toHaveBeenCalledTimes(2);
  });
});

describe('Wallet-Tab, solange offen ist, ob es einen Tresor gibt', () => {
  it('Missbrauch: Speicher nicht lesbar: kein Senden, keine Adresse, Hinweis zum Neu-Einrichten', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => {
      throw new Error('Schluesselbund gesperrt');
    });
    const r = await tab();
    expect(sendeKnopf(r).props.disabled).toBe(true);
    expect(mitId(r, 'konto-unlesbar')).toHaveLength(1);
    expect(texte(r)).not.toContain('0x11111111...111111');
    await eingeben(r, AN, '1');
    expect(await senden(r, alert)).toBeNull();
    expect(mockSenden).not.toHaveBeenCalled();
    expect(mockWallet.signer.sendTransaction).not.toHaveBeenCalled();
    await tippe(r, 'wallet-adresse');
    expect(mitId(r, 'empfangsadresse')).toHaveLength(0);
  });

  it('Missbrauch: noch nicht gelesen: kein Senden', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(() => new Promise(() => {}));
    const r = await tab();
    expect(sendeKnopf(r).props.disabled).toBe(true);
    await eingeben(r, AN, '1');
    expect(await senden(r, alert)).toBeNull();
    expect(mockSenden).not.toHaveBeenCalled();
    expect(mockWallet.signer.sendTransaction).not.toHaveBeenCalled();
  });

  // Laesst das Lesen des Speichers haengen, bis die Frist um ist; gibt die spaete Antwort zurueck.
  async function bisZurFrist(r: any) {
    expect(mitId(r, 'konto-unlesbar')).toHaveLength(0);
    expect(texte(r)).not.toContain('wallet.sendenErstKonto');
    await act(async () => {
      jest.advanceTimersByTime(FRIST_MS);
    });
    await fertig();
    expect(mitId(r, 'konto-unlesbar')).toHaveLength(1);
    expect(mitId(r, 'konto-keiner')).toHaveLength(0);
    expect(texte(r)).toContain('wallet.sendenErstKonto');
    expect(sendeKnopf(r).props.disabled).toBe(true);
  }

  it.each([
    ['der Tresor', (a: Aufschub) => a.weiter(TRESOR), 'da'],
    ['kein Tresor', (a: Aufschub) => a.weiter(null), 'keiner'],
    ['ein Fehler', (a: Aufschub) => a.fehler(new Error('gesperrt')), 'unlesbar'],
  ])('Missbrauch: der Speicher antwortet nicht: nach FRIST_MS nicht lesbar; danach gilt die spaete Antwort: %s', async (_, antworte, art) => {
    const spaet = aufschub<string | null>();
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(() => spaet.p);
    const r = await tab();
    await bisZurFrist(r);
    await act(async () => {
      antworte(spaet);
    });
    await fertig();
    expect(mitId(r, 'konto-unlesbar')).toHaveLength(art === 'unlesbar' ? 1 : 0);
    expect(mitId(r, 'konto-keiner')).toHaveLength(art === 'keiner' ? 1 : 0);
    expect(sendeKnopf(r).props.disabled).toBe(art !== 'da');
  });

  it('Missbrauch: eine spaete Antwort fuer die vorige Wallet zaehlt nach einem Wechsel nicht', async () => {
    const spaet = aufschub<string | null>();
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(() => spaet.p);
    const r = await tab();
    await bisZurFrist(r);
    mockWallet = wallet('local', ALT_B);
    mockGelesen.mockImplementation(async () => null);
    await act(async () => {
      r.update(<Wallet />);
    });
    await fertig();
    expect(mitId(r, 'konto-keiner')).toHaveLength(1);
    await act(async () => {
      spaet.weiter(TRESOR);
    });
    await fertig();
    expect(mitId(r, 'konto-keiner')).toHaveLength(1);
    expect(sendeKnopf(r).props.disabled).toBe(true);
  });

  it('Missbrauch: nach einem Wechsel der Wallet gilt der Tresor der vorigen nicht', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => TRESOR);
    const r = await tab();
    expect(sendeKnopf(r).props.disabled).toBe(false);
    mockWallet = wallet('local', ALT_B);
    mockGelesen.mockImplementation(() => new Promise(() => {}));
    await act(async () => {
      r.update(<Wallet />);
    });
    await fertig();
    expect(sendeKnopf(r).props.disabled).toBe(true);
    await eingeben(r, AN, '1');
    expect(await senden(r, alert)).toBeNull();
    expect(mockSenden).not.toHaveBeenCalled();
  });

  it('Missbrauch: eine spaete Antwort zur vorigen Wallet zaehlt nicht', async () => {
    const spaet = aufschub<string | null>();
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(() => spaet.p);
    const r = await tab();
    mockWallet = wallet('local', ALT_B);
    mockGelesen.mockImplementation(async () => null);
    await act(async () => {
      r.update(<Wallet />);
    });
    await fertig();
    await act(async () => {
      spaet.weiter(TRESOR);
    });
    await fertig();
    expect(mitId(r, 'konto-keiner')).toHaveLength(1);
    await eingeben(r, AN, '1');
    expect(sendeKnopf(r).props.disabled).toBe(true);
    expect(await senden(r, alert)).toBeNull();
    expect(mockSenden).not.toHaveBeenCalled();
    expect(mockWallet.signer.sendTransaction).not.toHaveBeenCalled();
  });
});

describe('Wallet-Tab ohne klassisches Senden', () => {
  it('Missbrauch: eine Wallet in der App ohne Tresor sendet nicht, auch nicht klassisch, und bekommt den Hinweis zum Einrichten', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => null);
    const r = await tab();
    expect(mitId(r, 'konto-keiner')).toHaveLength(1);
    expect(texte(r)).toContain('wallet.kontoEinrichten');
    await eingeben(r, AN, '1');
    expect(sendeKnopf(r).props.disabled).toBe(true);
    expect(await senden(r, alert)).toBeNull();
    expect(mockWallet.signer.sendTransaction).not.toHaveBeenCalled();
    expect(mockSenden).not.toHaveBeenCalled();
  });

  it('Missbrauch: mit WalletConnect gibt es kein Senden, auch nicht nach dem Scannen einer Adresse; der Hinweis steht oben', async () => {
    mockWallet = wallet('walletconnect', ALT);
    const zu = await tab(false);
    expect(mitId(zu, 'wallet-fremd')).toHaveLength(1);
    expect(texte(zu)).toContain('wallet.wcHinweis');
    // Der Weg zum Bezahlen steht gleich darunter (app/wallet-holen.tsx).
    await tippe(zu, 'wallet-holen-oeffnen');
    expect(router.push).toHaveBeenLastCalledWith('/wallet-holen');
    const r = await tab();
    expect(mockGelesen).not.toHaveBeenCalled();
    expect(mitId(r, 'konto-keiner')).toHaveLength(0);
    const ohneSenden = () => [mitId(r, 'wallet-senden').length, mitId(r, 'wallet-alles').length, r.root.findAll((n: any) => n.props?.placeholder === 'wallet.recipientPlaceholder').length];
    expect(ohneSenden()).toEqual([0, 0, 0]);
    await tippe(r, 'wallet-scannen');
    expect(mockScanner.visible).toBe(true);
    await act(async () => mockScanner.onScanned(AN));
    expect(texte(r)).toContain('✗ wallet.wcHinweis');
    expect(ohneSenden()).toEqual([0, 0, 0]);
    expect(mockWallet.signer.sendTransaction).not.toHaveBeenCalled();
  });

  it('steht nach dem Holen noch die alte Verbindung, sagt es der Tab und fuehrt zum Trennen; sonst nicht', async () => {
    mockGelesen.mockImplementation(async () => null);
    mockWallet = wallet('local', ALT);
    expect(mitId(await tab(false), 'wallet-verbindung-offen')).toHaveLength(0);
    mockWallet = { ...wallet('local', ALT), verbindungSteht: true };
    const r = await tab(false);
    expect(mitId(r, 'wallet-verbindung-offen')).toHaveLength(1);
    expect(texte(r)).toContain('wallet.holenOffen');
    await tippe(r, 'wallet-verbindung-trennen');
    expect(router.push).toHaveBeenLastCalledWith('/wallet-holen');
    mockWallet = { ...wallet('walletconnect', ALT), verbindungSteht: true };
    expect(mitId(await tab(false), 'wallet-verbindung-offen')).toHaveLength(0);
  });

  it('Missbrauch: ohne Tresor rechnet der Tab nicht mit der alten Adresse: kein ALLES, keine Gebuehr und Summe, dafuer der Hinweis', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => null);
    const r = await tab();
    await eingeben(r, AN, '1');
    expect(texte(r)).toContain('wallet.sendenErstKonto');
    expect(mitId(r, 'wallet-alles')).toHaveLength(0);
    expect(mitId(r, 'wallet-gebuehr')).toHaveLength(0);
    expect(texte(r)).not.toContain('wallet.totalLabel');
  });

  it('mit einem Tresor stehen ALLES, Gebuehr und Summe da, ohne den Hinweis', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => TRESOR);
    mockKonten.set(ALT, { aktiv: true, art: 'mensch', gleichgewicht: true });
    mockKonten.set(TRESOR, { aktiv: true, art: 'mensch', gleichgewicht: true });
    const r = await tab();
    await act(async () => {
      mitId(r, 'wallet-alles')[0].props.onPress();
    });
    expect(r.root.find((n: any) => n.props?.placeholder === 'wallet.amountPlaceholder' && n.props.onChangeText).props.value).toBe('100');
    expect(mitId(r, 'wallet-gebuehr')).toHaveLength(1);
    expect(texte(r)).not.toContain('wallet.sendenErstKonto');
  });

  it('Missbrauch: Wechsel zu WalletConnect bei offener Rueckfrage: Das Ja gilt dem Tresor der gefragten Wallet, die fremde unterschreibt nichts', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => TRESOR);
    const r = await tab();
    await eingeben(r, AN, '1');
    const los = await senden(r, alert);
    mockWallet = wallet('walletconnect', ALT_B);
    await act(async () => {
      r.update(<Wallet />);
    });
    await fertig();
    expect(mitId(r, 'wallet-senden')).toHaveLength(0);
    await act(async () => {
      await los.onPress();
    });
    expect(mockSenden.mock.calls.map((c) => c[2].von)).toEqual([TRESOR]);
    expect(mockWallet.signer.sendTransaction).not.toHaveBeenCalled();
  });
});

describe('Wallet-Tab, Quantengeld', () => {
  // Ein Knopf traegt seine testID an mehreren Bausteinen.
  const da1 = (r: any, id: string) => (mitId(r, id).length > 0 ? 1 : 0);
  const lokal = async (geld: object, art?: string) => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => TRESOR);
    if (art) mockKonten.set(ALT, { aktiv: true, art });
    mockGeld = { ...mockGeld, ...geld };
    return tab(false);
  };
  const TK = 'ab'.repeat(32);
  /** Legt den Eintrag der Zahlung ins Geraet. vor: Vor so vielen Sekunden nahm der Briefkasten den Brief an. */
  const eintrag = ({ vor, ...mehr }: Partial<Zahlung> & { vor?: number }) => {
    const jetzt = Math.floor(Date.now() / 1000);
    const z: Zahlung = {
      stand: 'ausgabe', id: 'cd'.repeat(16), an: stelle('22'), deckung: 5_000_000, ausgeber: ALT, zeit: 1, knoten: 1, versuche: 0, k: TK, seit: 1, gesendet: 1, ohneAntwort: 0,
      validatoren: [{ adresse: ALT_B, api: 'https://v.test' }], ...(vor === undefined ? {} : { angekommen: jetzt - vor }), ...mehr,
    };
    mockDaten.set(ZAHLUNG, JSON.stringify(z));
  };
  const schritt = (stand: string, weiter: string, mehr: object = {}) => ({ zahlung: { stand, weiter, k: TK, ...mehr } });
  const netz = { fehler: { zahlung: { text: 'x', art: 'netz' } } };
  const geraet = { fehler: { zahlung: { text: 'x', art: 'geraet' } } };
  /** Was der Tab zur Zahlung sagt; null: nichts. */
  const satz = (r: any) => {
    const karte = mitId(r, 'wallet-zahlung')[0];
    return karte ? karte.findAll((n: any) => n.type === 'Text').map((n: any) => n.props.children)[1] : null;
  };

  it('Bezahlen und Empfangen stehen oben; Adresse, Senden und die Seiten fuer Fachleute erst nach dem Aufklappen', async () => {
    const r = await lokal({});
    for (const [id, ziel] of [['wallet-bezahlen', '/bezahlen'], ['wallet-empfangen', '/empfangen']]) {
      await tippe(r, id);
      expect((router.push as jest.Mock).mock.calls.pop()).toEqual([ziel]);
    }
    const fachlich = ['wallet-adresse', 'wallet-senden', 'fach-token-leer', 'einstieg-tresor', 'einstieg-schluessel'];
    const da = () => fachlich.map((id) => da1(r, id));
    expect(da()).toEqual([0, 0, 0, 0, 0]);
    await tippe(r, 'wallet-erweitert');
    expect(da()).toEqual([1, 1, 1, 1, 1]);
    await tippe(r, 'wallet-erweitert');
    expect(da()).toEqual([0, 0, 0, 0, 0]);
    expect(['wallet-zahlung', 'wallet-eingang', 'wallet-gesperrt', 'wallet-fremd'].map((id) => da1(r, id))).toEqual([0, 0, 0, 0]);
  });

  it.each<[string, Parameters<typeof eintrag>[0], object, string | null]>([
    ['wird vorbereitet', { stand: 'ausgabe' }, {}, 'geld.sAusgabe'],
    ['wird bezahlt', { stand: 'bezahlen' }, schritt('bezahlen', 'sofort'), 'geld.sBezahlen'],
    ['kein Netz', { stand: 'bezahlen' }, netz, 'geld.sBezahlen'],
    // Bezahlt nur, solange der Brief im Briefkasten der anderen Person liegt.
    ['noch nicht im Briefkasten', { stand: 'zugestellt' }, schritt('zugestellt', 'warten'), 'geld.sZustellen'],
    ['im Briefkasten', { stand: 'zugestellt', vor: 60 }, schritt('zugestellt', 'spaeter'), 'geld.sZugestellt'],
    ['im Briefkasten, jetzt kein Netz', { stand: 'zugestellt', vor: 60 }, netz, 'geld.sZugestellt'],
    ['genau acht Tage alt', { stand: 'zugestellt', vor: 8 * 86400 }, netz, 'geld.sZustellen'],
    ['nach der Uhr erst morgen angekommen', { stand: 'zugestellt', vor: -86400 }, netz, 'geld.sZustellen'],
    ['das Ende wird geprueft', { stand: 'zugestellt', vor: 60 }, schritt('zugestellt', 'warten', { ergebnis: 'eingeloest' }), 'geld.sPruefen'],
    ['kommt zurueck', { stand: 'zurueckholen' }, schritt('zurueckholen', 'warten'), 'geld.sZurueckholen'],
    // Ohne die Person geht es nicht weiter.
    ['das Pfand fehlt', { stand: 'ausgabe' }, schritt('ausgabe', 'aufladen', { pfand: 1 }), 'geld.wartetAufDich'],
    ['die Freigabe ist abgelaufen', { stand: 'bezahlen' }, schritt('bezahlen', 'bestaetigen'), 'geld.wartetAufDich'],
    ['der Schritt einer frueheren Zahlung', { stand: 'bezahlen' }, schritt('bezahlen', 'bestaetigen', { k: 'ef'.repeat(32) }), 'geld.sBezahlen'],
    ['das Geraet kann nicht weiter', { stand: 'bezahlen' }, geraet, 'geld.wartetAufDich'],
    ['laesst sich nicht zurueckholen', { stand: 'zurueckholen', untauglich: 'offen' }, { ...schritt('zurueckholen', 'warten'), fehler: { zahlung: { text: 'x', art: 'pruefung' } } }, 'geld.wartetAufDich'],
    ['der Betrag ist aufgegeben', { stand: 'zurueckholen', untauglich: 'trotzdem' }, {}, 'geld.sZurueckholen'],
    // Eine andere Wallet der App ist offen: Mit ihr geht diese Zahlung nicht weiter.
    ['eine andere Wallet', { stand: 'bezahlen', ausgeber: ALT_B }, schritt('bezahlen', 'bestaetigen'), `geld.andereWallet ${ALT_B}`],
    ['eine andere Wallet, angekommen', { stand: 'zugestellt', vor: 60, ausgeber: ALT_B }, {}, `geld.andereWallet ${ALT_B}`],
    // Ein Ende, das nicht „bezahlt“ heisst, verschwindet nicht von selbst.
    ['bezahlt und angekommen', { stand: 'beendet', ergebnis: 'eingeloest' }, {}, null],
    ['gescheitert', { stand: 'beendet', ergebnis: 'gescheitert' }, {}, 'geld.rGescheitert'],
    ['abgelaufen', { stand: 'beendet', ergebnis: 'abgelaufen' }, {}, 'geld.rAbgelaufen'],
    ['tot', { stand: 'beendet', ergebnis: 'tot' }, {}, 'geld.rTot'],
    ['zurueck auf der anderen Wallet', { stand: 'beendet', ergebnis: 'zurueckgeholt', ausgeber: ALT_B }, {}, `geld.rZurueckgeholt geld.andereWallet ${ALT_B}`],
  ])('Die Zahlung in einem Satz (%s)', async (_was, z, geld, text) => {
    eintrag(z);
    const r = await lokal(geld);
    expect(satz(r)).toBe(text);
    if (!text) return;
    await tippe(r, 'wallet-zahlung');
    expect(router.push).toHaveBeenLastCalledWith('/bezahlen');
  });

  it('Ohne Zahlung steht nichts da, auch wenn der Empfang klemmt; ist ihr Eintrag beschaedigt, wartet er auf die Person', async () => {
    expect(satz(await lokal({ fehler: { empfang: { text: 'x', art: 'geraet' } } }))).toBeNull();
    mockDaten.set(ZAHLUNG, '{kaputt');
    expect(satz(await lokal(geraet))).toBe('geld.wartetAufDich');
  });

  it('Mit einer Wallet aus einer anderen App steht nichts von der Zahlung da', async () => {
    eintrag({ stand: 'bezahlen' });
    mockWallet = wallet('walletconnect', ALT);
    expect(satz(await tab(false))).toBeNull();
  });

  it('Nach jeder Runde des Laufs steht der neue Stand da', async () => {
    eintrag({ stand: 'bezahlen' });
    const r = await lokal({});
    expect(satz(r)).toBe('geld.sBezahlen');
    eintrag({ stand: 'zugestellt', vor: 0 });
    mockGeld = { ...mockGeld };
    await act(async () => r.update(<Wallet />));
    await fertig();
    expect(satz(r)).toBe('geld.sZugestellt');
  });

  it('Ist die Zahlung auf der Seite beendet, steht im Tab nichts mehr davon, sobald er wieder zu sehen ist', async () => {
    eintrag({ stand: 'beendet', ergebnis: 'gescheitert' });
    const r = await lokal({});
    expect(satz(r)).toBe('geld.rGescheitert');
    mockDaten.clear();
    await act(async () => mockWiederDa());
    await fertig();
    expect(satz(r)).toBeNull();
  });

  it('Laesst sich der Eintrag nicht lesen, steht der Grund da; wurde er schon gelesen, gilt der letzte Stand', async () => {
    const lesen = jest.spyOn(mockU.speicher, 'lesen').mockRejectedValue(new QuantenSFehler('gesperrt', 'geraet'));
    const r = await lokal({});
    expect(satz(r)).toBe('geld.fehler node.qtArtGeraet (gesperrt)');
    mockWallet = wallet('walletconnect', ALT);
    expect(satz(await tab(false))).toBeNull();
    lesen.mockRestore();
    eintrag({ stand: 'bezahlen' });
    const s = await lokal({});
    jest.spyOn(mockU.speicher, 'lesen').mockRejectedValue(new QuantenSFehler('gesperrt', 'geraet'));
    await act(async () => mockWiederDa());
    await fertig();
    expect(satz(s)).toBe('geld.sBezahlen');
  });

  it('Die eigene Zahlung erkennt er auch, wenn die Adresse Grossbuchstaben hat', async () => {
    eintrag({ stand: 'bezahlen', ausgeber: AN.toLowerCase() });
    mockWallet = wallet('local', AN);
    mockGelesen.mockImplementation(async () => null);
    expect(satz(await tab(false))).toBe('geld.sBezahlen');
  });

  it('Nach der Rueckkehr in die App heisst es nicht mehr „Bezahlt“, wenn der Brief inzwischen verfallen ist', async () => {
    eintrag({ stand: 'zugestellt', vor: 60 });
    const r = await lokal({});
    expect(satz(r)).toBe('geld.sZugestellt');
    jest.setSystemTime(Date.now() + 8 * 86400_000);
    await act(async () => zurueckInDieApp());
    await fertig();
    expect(satz(r)).toBe('geld.sZustellen');
  });

  it('Ein Eingang in Arbeit fuehrt zu Empfangen', async () => {
    const r = await lokal({ offen: [{ k: 'ab', von: ALT_B }] });
    await tippe(r, 'wallet-eingang');
    expect(router.push).toHaveBeenLastCalledWith('/empfangen');
  });

  it.each([
    ['die Zahlung', { gesperrt: { zahlung: 'schluessel', empfang: 'wallet' } }, undefined, 'geld.gesperrtZahlung'],
    ['den Empfang eines Menschen', { gesperrt: { empfang: 'wallet' } }, 'mensch', 'geld.gesperrtEmpfang'],
    ['den Empfang, wenn schon etwas da ist', { gesperrt: { empfang: 'wallet' }, offen: [{ k: 'ab', von: ALT_B }] }, 'frei', 'geld.gesperrtEmpfang'],
    ['nichts, wo nichts ankommen kann', { gesperrt: { empfang: 'wallet' } }, 'frei', null],
  ])('Gesperrt: der Tab bietet Entsperren an fuer %s; ein Nein bricht nichts', async (_n, geld, art, text) => {
    const r = await lokal(geld, art);
    expect(da1(r, 'wallet-gesperrt')).toBe(text ? 1 : 0);
    if (!text) return;
    expect(texte(r)).toContain(text);
    expect(mockEntsperren).not.toHaveBeenCalled();
    mockEntsperren.mockImplementation(async () => {
      throw new Error('abgelehnt');
    });
    await tippe(r, 'wallet-entsperren');
    expect(mockEntsperren).toHaveBeenCalledTimes(1);
    expect(da1(r, 'wallet-entsperren-fehler')).toBe(0);
  });

  it('Gehoert die Zahlung einer anderen Wallet, bietet der Tab dafuer kein Entsperren an, fuer den Empfang schon', async () => {
    eintrag({ stand: 'bezahlen', ausgeber: ALT_B });
    expect(da1(await lokal({ gesperrt: { zahlung: 'wallet' } }), 'wallet-gesperrt')).toBe(0);
    const r = await lokal({ gesperrt: { zahlung: 'wallet', empfang: 'wallet' } }, 'mensch');
    expect(texte(r)).toContain('geld.gesperrtEmpfang');
    expect(texte(r)).not.toContain('geld.gesperrtZahlung');
  });

  it('Antwortet das Geraet beim Entsperren nicht, steht das da, bis ein neuer Versuch beginnt', async () => {
    const r = await lokal({ gesperrt: { zahlung: 'wallet' } });
    mockEntsperren.mockRejectedValueOnce(new QuantenSFehler('App neu starten', 'geraet'));
    await tippe(r, 'wallet-entsperren');
    expect(da1(r, 'wallet-entsperren-fehler')).toBe(1);
    await tippe(r, 'wallet-entsperren');
    expect(da1(r, 'wallet-entsperren-fehler')).toBe(0);
  });
});

const K = 'ab'.repeat(32);
const ST = ['0x' + '41'.repeat(20), '0x' + '42'.repeat(20)];
const sStand = (wertMikro: number) => ({
  ok: true,
  stand: { art: 's', k: K, aktiv: true, n: 8, t: 2, v: 3, tol: 10, inhaber: ALT, gebunden: true, gewaehlt: false, fehl: 0, wertMikro, stellen: ST, anmeldung: null, stichprobeNachBindung: true },
});

describe('Wallet-Tab, Fach Token', () => {
  it('der Wert des Tokens zaehlt zum Kontostand', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => TRESOR);
    mockZustand.mockImplementation(async () => ({ k: K, stellen: ST }));
    mockWStand.mockImplementation(async () => sStand(2_500_000));
    const r = await tab();
    expect(mitId(r, 'fach-token-token')).toHaveLength(1);
    expect(mitId(r, 'wallet-summe')[0].props.children).toBe('107.5');
    expect(mockWStand).toHaveBeenCalledWith(K);
    expect(texte(r)).toContain('wallet.fachToken');
  });
  it('ohne Bestellung und bestellt: kein Fach in der Summe, die Kette wird nicht gefragt', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => null);
    const r = await tab();
    expect(mitId(r, 'fach-token-leer')).toHaveLength(1);
    expect(mitId(r, 'wallet-summe')[0].props.children).toBe('5');
    mockZustand.mockImplementation(async () => ({ stellen: ST }));
    const r2 = await tab();
    expect(mitId(r2, 'fach-token-bestellt')).toHaveLength(1);
    expect(mitId(r2, 'wallet-summe')[0].props.children).toBe('5');
    expect(mockWStand).not.toHaveBeenCalled();
  });
  it('Missbrauch: Zustand im Geraet nicht lesbar: keine Summe, Hinweis', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => null);
    mockZustand.mockImplementation(async () => {
      throw new Error('Zustand im Geraet beschaedigt oder ausgetauscht');
    });
    const r = await tab();
    expect(mitId(r, 'fach-token-unlesbar')).toHaveLength(1);
    expect(mitId(r, 'wallet-summe')[0].props.children).toBe('—');
    expect(texte(r)).toContain('wallet.tokenUnlesbar');
  });
  it('Missbrauch: die Kette antwortet nicht oder zu einer anderen Kennung: keine Summe', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => null);
    mockZustand.mockImplementation(async () => ({ k: K, stellen: ST }));
    mockWStand.mockImplementation(async () => ({ ok: false, grund: 'netz' }));
    const r = await tab();
    expect(mitId(r, 'wallet-summe')[0].props.children).toBe('—');
    mockWStand.mockImplementation(async () => ({ ...sStand(1_000_000), stand: { ...sStand(1_000_000).stand, k: 'cd'.repeat(32) } }));
    const r2 = await tab();
    expect(mitId(r2, 'wallet-summe')[0].props.children).toBe('—');
  });
  it('Missbrauch: eine spaete Antwort einer frueheren Ladung zaehlt nicht', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => null);
    const frueh = aufschub<any>();
    mockZustand.mockImplementationOnce(() => frueh.p).mockImplementation(async () => null);
    const r = await tab();
    // Ein zweites Laden (Guthaben geaendert) ist schneller: keine Bestellung.
    mockWallet = { ...mockWallet, balance: { balance: 6, tusd_balance: 0 } };
    await act(async () => {
      r.update(<Wallet />);
    });
    await fertig();
    expect(mitId(r, 'fach-token-leer')).toHaveLength(1);
    // Jetzt kommt die erste Ladung mit einem Token -- sie zaehlt nicht mehr.
    mockWStand.mockImplementation(async () => sStand(50_000_000));
    await act(async () => {
      frueh.weiter({ k: K, stellen: ST });
    });
    await fertig();
    expect(mitId(r, 'fach-token-leer')).toHaveLength(1);
    expect(mitId(r, 'wallet-summe')[0].props.children).toBe('6');
  });
  it('WalletConnect zeigt den Token der App ebenso', async () => {
    mockWallet = wallet('walletconnect', ALT);
    mockZustand.mockImplementation(async () => ({ k: K, stellen: ST }));
    mockWStand.mockImplementation(async () => sStand(1_000_000));
    const r = await tab();
    expect(mitId(r, 'fach-token-token')).toHaveLength(1);
    expect(mitId(r, 'wallet-summe')[0].props.children).toBe('6');
  });
  it('Missbrauch: ein Token mit anderen Annahmestellen als im Geraet zaehlt nicht', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => null);
    mockZustand.mockImplementation(async () => ({ k: K, stellen: [ST[1], ST[0]] }));
    mockWStand.mockImplementation(async () => sStand(50_000_000));
    const r = await tab();
    expect(mitId(r, 'fach-token-token')).toHaveLength(1);
    expect(mitId(r, 'wallet-summe')[0].props.children).toBe('—');
  });
  it('Missbrauch: die Kette antwortet nicht: nach FRIST_MS ist der Wert unbekannt, eine spaete Antwort zaehlt nicht', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => null);
    mockZustand.mockImplementation(async () => ({ k: K, stellen: ST }));
    const spaet = aufschub<any>();
    mockWStand.mockImplementation(() => spaet.p);
    const r = await tab();
    expect(mitId(r, 'fach-token-laedt')).toHaveLength(1);
    await act(async () => {
      jest.advanceTimersByTime(FRIST_MS - 1);
    });
    await fertig();
    expect(mitId(r, 'fach-token-laedt')).toHaveLength(1);
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    await fertig();
    expect(mitId(r, 'fach-token-token')).toHaveLength(1);
    expect(texte(r)).toContain('node.qtToken —');
    expect(mitId(r, 'wallet-summe')[0].props.children).toBe('—');
    await act(async () => {
      spaet.weiter(sStand(50_000_000));
    });
    await fertig();
    expect(mitId(r, 'fach-token-token')).toHaveLength(1);
    expect(mitId(r, 'wallet-summe')[0].props.children).toBe('—');
  });
  it('Missbrauch: das Lesen des Zustands haengt: nach FRIST_MS nicht lesbar, die Kette wird nicht gefragt', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => null);
    const spaet = aufschub<any>();
    mockZustand.mockImplementation(() => spaet.p);
    const r = await tab();
    expect(mitId(r, 'fach-token-laedt')).toHaveLength(1);
    await act(async () => {
      jest.advanceTimersByTime(FRIST_MS);
    });
    await fertig();
    expect(mitId(r, 'fach-token-unlesbar')).toHaveLength(1);
    expect(mitId(r, 'wallet-summe')[0].props.children).toBe('—');
    await act(async () => {
      spaet.weiter({ k: K, stellen: ST });
    });
    await fertig();
    expect(mitId(r, 'fach-token-unlesbar')).toHaveLength(1);
    expect(mockWStand).not.toHaveBeenCalled();
  });
  it('der Knopf im Fach oeffnet die Token-Seite', async () => {
    mockWallet = wallet('local', ALT);
    mockGelesen.mockImplementation(async () => null);
    const r = await tab();
    expect(texte(r)).toContain('wallet.tokenOeffnen');
    expect(texte(r)).not.toContain('node.qtOeffnen');
    const knopf = mitId(r, 'fach-token-leer')[0].findAll((n: any) => typeof n.props?.onPress === 'function')[0];
    await act(async () => {
      knopf.props.onPress();
    });
    expect(require('expo-router').router.push).toHaveBeenCalledWith('/quanten-token');
  });
});
