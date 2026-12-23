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
 * Klassisch sendet nur WalletConnect.
 *
 * Fach Token: Der Quanten-Token der App zaehlt zum Kontostand. Ist sein
 * Zustand im Geraet nicht lesbar oder sein Wert unbekannt, gibt es keine
 * Summe ("—"), nie eine zu kleine.
 */
import React from 'react';
import { Alert } from 'react-native';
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
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), canGoBack: () => false, back: jest.fn() },
  useFocusEffect: (cb: () => void) => require('react').useEffect(() => cb(), [cb]),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k, lang: 'de' }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => mockWallet }));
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
jest.mock('@/lib/quantenSInhaberin', () => ({ standardUmgebung: () => ({}), zustandAnzeigen: () => mockZustand() }));
jest.mock('@/lib/quantenW', () => ({ holeQuantenWStand: (k: string) => mockWStand(k) }));
jest.mock('react-native-qrcode-svg', () => () => null);
jest.mock('@/components/QrScanner', () => ({ QrScanner: () => null }));
jest.mock('@/components/Kasse', () => ({ Kasse: () => null }));
jest.mock('@/components/Verlauf', () => ({ Verlauf: () => null }));

import Wallet from '../../app/(tabs)/wallet';
import { FRIST_MS } from '../frist';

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
async function tab() {
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<Wallet />);
  });
  offen.push(r);
  await fertig();
  return r;
}
const mitId = (r: any, id: string) => r.root.findAll((n: any) => n.props?.testID === id && typeof n.type !== 'string');
const sendeKnopf = (r: any) => mitId(r, 'wallet-senden')[0];
// Drueckt den Knopf mit diesem Text (etwa "Empfangen").
async function druecke(r: any, text: string) {
  const knopf = r.root.findAll((n: any) => typeof n.type !== 'string' && n.props?.onPress && n.findAll((m: any) => m.type === 'Text' && m.props.children === text).length > 0)[0];
  await act(async () => {
    knopf.props.onPress();
  });
}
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
    await druecke(r, 'wallet.receive');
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
    await druecke(r, 'wallet.receive');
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

describe('Wallet-Tab, klassisch', () => {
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

  it('WalletConnect sendet klassisch, liest keinen Tresor und zeigt den Hinweis', async () => {
    mockWallet = wallet('walletconnect', ALT);
    const r = await tab();
    expect(mockGelesen).not.toHaveBeenCalled();
    expect(texte(r)).toContain('wallet.wcHinweis');
    expect(mitId(r, 'konto-keiner')).toHaveLength(0);
    await eingeben(r, AN, '1');
    const los = await senden(r, alert);
    await act(async () => {
      await los.onPress();
    });
    expect(mockWallet.signer.sendTransaction.mock.calls).toEqual([[{ to: AN, value: 10n ** 18n }]]);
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

  it.each([
    ['einem Tresor', 'local', '100'],
    ['WalletConnect', 'walletconnect', '5'],
  ] as const)('mit %s stehen ALLES, Gebuehr und Summe da, ohne den Hinweis', async (_name, mode, guthaben) => {
    mockWallet = wallet(mode, ALT);
    mockGelesen.mockImplementation(async () => TRESOR);
    mockKonten.set(ALT, { aktiv: true, art: 'mensch', gleichgewicht: true });
    mockKonten.set(TRESOR, { aktiv: true, art: 'mensch', gleichgewicht: true });
    const r = await tab();
    await act(async () => {
      mitId(r, 'wallet-alles')[0].props.onPress();
    });
    expect(r.root.find((n: any) => n.props?.placeholder === 'wallet.amountPlaceholder' && n.props.onChangeText).props.value).toBe(guthaben);
    expect(mitId(r, 'wallet-gebuehr')).toHaveLength(1);
    expect(texte(r)).not.toContain('wallet.sendenErstKonto');
  });

  it('Missbrauch: Wechsel von WalletConnect zu einer Wallet ohne Tresor bei offener Rueckfrage: der lokale Schluessel unterschreibt nichts', async () => {
    mockWallet = wallet('walletconnect', ALT);
    const vorher = mockWallet;
    mockGelesen.mockImplementation(async () => null);
    const r = await tab();
    await eingeben(r, AN, '1');
    const los = await senden(r, alert);
    expect(los).not.toBeNull();
    mockWallet = wallet('local', ALT_B);
    await act(async () => {
      r.update(<Wallet />);
    });
    await fertig();
    expect(mitId(r, 'konto-keiner')).toHaveLength(1);
    expect(sendeKnopf(r).props.disabled).toBe(true);
    expect(await senden(r, alert)).toBeNull();
    // Das Ja gilt der Wallet, die gefragt wurde.
    await act(async () => {
      await los.onPress();
    });
    expect(vorher.signer.sendTransaction.mock.calls).toEqual([[{ to: AN, value: 10n ** 18n }]]);
    expect(mockWallet.signer.sendTransaction).not.toHaveBeenCalled();
    expect(mockSenden).not.toHaveBeenCalled();
  });

  it('Missbrauch: ein zweites Bestaetigen, waehrend ein klassisches Senden laeuft, sendet nicht noch einmal', async () => {
    mockWallet = wallet('walletconnect', ALT);
    const d = aufschub<string>();
    mockWallet.signer.sendTransaction.mockImplementation(() => d.p);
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
    expect(mockWallet.signer.sendTransaction).toHaveBeenCalledTimes(1);
    await act(async () => {
      d.weiter('0x' + 'cd'.repeat(32));
    });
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
