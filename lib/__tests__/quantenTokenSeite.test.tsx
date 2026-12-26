/**
 * app/quanten-token.tsx: die App als Inhaberin. Ohne Bestellung nur
 * "Bestellen"; mit Bestellung "Abholen"; mit Token "Einloesen" und danach die
 * Vorlage als QR. Fehler aus lib/quantenSInhaberin stehen sichtbar da; die
 * Seite prueft nichts selbst, sie reicht durch.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockZustand = jest.fn();
const mockNeu = jest.fn();
const mockAbholen = jest.fn();
const mockEinloesen = jest.fn();
const mockBestellung = jest.fn();
const mockAnnehmen = jest.fn();
const mockValidatorKennung = jest.fn();
// Weg B (4c-3c/d)
const mockNeuWegB = jest.fn();
const mockPaket = jest.fn();
const mockAnfordern = jest.fn();
const mockSammeln = jest.fn();
const mockAnnehmenB = jest.fn();
let mockAnnahmeB: any = null;
jest.mock('@/lib/quantenSInhaberinPaket', () => ({ paketAbholen: (...a: any[]) => mockPaket(...a) }));
jest.mock('@/lib/quantenSStelleWegB', () => ({
  ...jest.requireActual('@/lib/quantenSStelleWegB'),
  annahmeWegBStand: async () => mockAnnahmeB,
  oeffnungenAnfordern: (...a: any[]) => mockAnfordern(...a),
  oeffnungenSammeln: (...a: any[]) => mockSammeln(...a),
  annehmenWegB: (...a: any[]) => mockAnnehmenB(...a),
}));

jest.mock('expo-router', () => {
  const R = require('react');
  return { useFocusEffect: (f: any) => R.useEffect(f, [f]) };
});
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('react-native-qrcode-svg', () => (p: any) => require('react').createElement('QR', p));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
// Sprache der App; Deutsch, ausser ein Test stellt sie um (Nr. 140 Teil 2).
let mockLang = 'de';
// t gibt den Schluessel zurueck; nur qbPaketWarten traegt wie in den Sprachen
// die Stelle {grund}, damit der Test sieht, was die Seite dort einsetzt.
jest.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (k: string) => (k === 'node.qbPaketWarten' ? `${k}: {grund}` : k), lang: mockLang }),
}));
// Namen, deren Lesen SCHLUESSEL_WEG meldet (Schluessel nach einer Aenderung der
// Biometrie nicht mehr lesbar), bis unter dem Namen neu geschrieben wird.
const mockWeg = new Set<string>();
// Namen, deren Lesen mit einem anderen Fehler des Speichers scheitert.
const mockKaputt = new Set<string>();
const mockGeschrieben: string[] = [];
// quantenSInhaberin und quantenSStelle importieren sich im Kreis (ueber
// quantenSPraepAuftrag und quantenSPraeparieren). Ein Ersatz aus
// { ...requireActual(...) } gaebe quantenSStelle dann eine Kopie des halb
// geladenen Moduls, in der etwa STELLE_SCHLUESSEL noch undefined ist. Der Proxy
// liest jeden nicht ersetzten Namen erst beim Zugriff aus dem echten Modul.
// Der Eintrag einer Zahlung im Geraet (lib/quantenSZahlung.ts), oder keiner.
let mockLaufend: string | null = null;
jest.mock('@/lib/quantenSInhaberin', () => {
  const echt = jest.requireActual('@/lib/quantenSInhaberin');
  const ersatz: Record<string, unknown> = {
    standardUmgebung: () => {
      const m = new Map<string, string>();
      return {
        speicher: {
          lesen: async (k: string) => {
            if (k === 'aequitas.quantenS.zahlung') return mockLaufend;
            if (mockWeg.has(k)) throw new Error(echt.SCHLUESSEL_WEG);
            if (mockKaputt.has(k)) throw new Error('Schluesselbund nicht lesbar');
            return m.get(k) ?? null;
          },
          schreiben: async (k: string, v: string) => {
            mockGeschrieben.push(k);
            mockWeg.delete(k);
            m.set(k, v);
          },
          loeschen: async () => {},
        },
        zufall: (n: number) => new Uint8Array(n).fill(9),
      };
    },
    zustandAnzeigen: (...a: any[]) => mockZustand(...a),
    neu: (...a: any[]) => mockNeu(...a),
    neuWegB: (...a: any[]) => mockNeuWegB(...a),
    abholen: (...a: any[]) => mockAbholen(...a),
    einloesen: (...a: any[]) => mockEinloesen(...a),
    bestellungAnzeigen: (...a: any[]) => mockBestellung(...a),
    vergessen: (...a: any[]) => (mockVergessen as any)(...a),
    // P3/P5b: Pfand der Inhaberin.
    pfandVorBindung: (...a: any[]) => (mockPfandVor as any)(...a),
    pfaenderHolen: (...a: any[]) => (mockPfaender as any)(...a),
    pfandHolen: (...a: any[]) => (mockPfandHolen as any)(...a),
  };
  return new Proxy(ersatz, { get: (z, k: string) => (k in z ? z[k] : echt[k]) });
});
const mockVergessen = jest.fn(async (_u: any, _opt?: { verlorenAufraeumen?: boolean }) => {});
const mockPfandVor = jest.fn(async (_u: any): Promise<any> => ({ noetig: false, betrag: 0 }));
const mockPfaender = jest.fn(async (_u: any): Promise<any> => ({ geholt: [], offen: [] }));
const mockPfandHolen = jest.fn(async (_u: any, _k: string) => {});

jest.mock('@/lib/quantenSStelle', () => ({
  ...jest.requireActual('@/lib/quantenSStelle'),
  annehmenAlsStelle: (...a: any[]) => mockAnnehmen(...a),
  validatorKennung: (...a: any[]) => mockValidatorKennung(...a),
}));
const mockWalletDa = jest.fn(async () => true);
jest.mock('@/lib/wallet', () => ({ unlockWallet: async () => new (require('ethers').Wallet)('0x' + '81'.repeat(32)), hasStoredWallet: () => mockWalletDa() }));
const mockNachweis = jest.fn();
jest.mock('@/lib/quantenSNachweis', () => ({ nachweisAbwarten: (...a: any[]) => mockNachweis(...a) }));
// P5c: Faelschung nachweisen.
const mockAufraeumen = jest.fn(async (..._a: any[]): Promise<any[]> => []);
const mockFuehren = jest.fn(async (..._a: any[]): Promise<any> => ({ k: 'k', urteil: 'faelschung', pfand: 11_000_000 }));
jest.mock('@/lib/quantenSStelleNachweis', () => ({
  nachweiseAufraeumen: (...a: any[]) => mockAufraeumen(...a),
  nachweisFuehren: (...a: any[]) => mockFuehren(...a),
}));
jest.mock('@/components/QrScanner', () => ({ QrScanner: (p: any) => require('react').createElement('Scanner', p) }));

import QuantenToken from '../../app/quanten-token';
const RN = require('react-native');
const { ethers } = require('ethers');

const texte = (n: any) => n.findAllByType(RN.Text).map((x: any) => x.props.children).flat().map(String);
// Nur echte Knoepfe (TouchableOpacity), nicht ihre inneren Knoten.
const knoepfe = (n: any, text: string) => n.findAllByType(RN.TouchableOpacity).filter((x: any) => texte(x).includes(text));
const knopf = (n: any, text: string) => knoepfe(n, text)[0];
const stelle = (s: number) => {
  const w = new ethers.Wallet('0x' + s.toString(16).repeat(64).slice(0, 64));
  return w.address.toLowerCase() + '=' + w.signingKey.publicKey.slice(2);
};

async function zeigen() {
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<QuantenToken />);
  });
  return r.root;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockWeg.clear();
  mockKaputt.clear();
  mockGeschrieben.length = 0;
  mockLaufend = null;
});

describe('Laeuft eine Zahlung, ruehrt die Seite Bestellung und Token nicht an', () => {
  const zahlung = (stand: string, ergebnis?: string) => JSON.stringify({
    stand, ergebnis, id: 'cd'.repeat(16), an: { adresse: '0x' + '1'.repeat(40), schluessel: '04' }, deckung: 5_000_000, ausgeber: '0x' + '2'.repeat(40), zeit: 1, knoten: 1, versuche: 0,
    k: 'ab'.repeat(32), validatoren: [{ adresse: '0x' + '3'.repeat(40), api: 'https://v.test' }], seit: 1, gesendet: 1, ohneAntwort: 0,
  });
  /** Jeder Schritt von Hand einmal, wie die Seite ihn anbietet. */
  const alleSchritte = async () => {
    const alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => {});
    mockNeu.mockResolvedValue({ n: 1104, basen: ['0'], stellen: [] });
    mockPaket.mockResolvedValue({ stand: 'angenommen' });
    mockEinloesen.mockResolvedValue({ k: 'ab'.repeat(32), b: 0, x: '1', vorlage: '0x' });
    const druecken = async (zustand: object | null, tun: (r: any) => unknown) => {
      mockZustand.mockResolvedValue(zustand);
      mockBestellung.mockResolvedValue(null);
      const r = await zeigen();
      await act(async () => void tun(r));
      await act(async () => {});
      return r;
    };
    const token = { n: 10, v: 2, stellen: ['0x1', '0x2'], gebunden: false };
    mockZustand.mockResolvedValue(null);
    const r = await zeigen();
    const eingaben = r.findAllByType(RN.TextInput);
    await act(async () => { eingaben[2].props.onChangeText(stelle(3)); eingaben[3].props.onChangeText(stelle(5)); });
    await act(async () => knopf(r, 'node.qtAnlegen').props.onPress());
    await druecken({ ...token, wegB: true }, (x) => knopf(x, 'node.qbPaketAbholen').props.onPress());
    await druecken({ ...token, k: 'ab'.repeat(32) }, (x) => knopf(x, 'node.qtStelle').props.onPress());
    await druecken(token, (x) => x.findByProps({ testID: 'vergessen' }).props.onPress());
    await act(async () => (alert.mock.calls.at(-1) as any[])[2][1].onPress());
    await act(async () => {});
    mockZustand.mockResolvedValue(token);
    const a = await zeigen();
    const felder = a.findAllByType(RN.TextInput);
    await act(async () => { felder[0].props.onChangeText('ab'.repeat(32)); felder[1].props.onChangeText(`0x${'3'.repeat(40)}=https://v.test`); });
    await act(async () => knopf(a, 'node.qtAbholen').props.onPress());
    alert.mockRestore();
    return [mockNeu, mockPaket, mockEinloesen, mockVergessen, mockAbholen].map((f) => (f as jest.Mock).mock.calls.length);
  };
  test.each(['ausgabe', 'bezahlen', 'zugestellt', 'zurueckholen'])('Stand %s: kein Schritt von Hand', async (stand) => {
    mockLaufend = zahlung(stand);
    expect(await alleSchritte()).toEqual([0, 0, 0, 0, 0]);
  });
  test('Ein beschaedigter Eintrag gilt als laufend', async () => {
    mockLaufend = '{kaputt';
    expect(await alleSchritte()).toEqual([0, 0, 0, 0, 0]);
  });
  test.each([null, zahlung('beendet', 'eingeloest'), zahlung('aufgeben', 'abgebrochen')])('Ohne laufende Zahlung geht jeder', async (roh) => {
    mockLaufend = roh;
    expect(await alleSchritte()).toEqual([1, 1, 1, 1, 1]);
  });
});

test('ohne Bestellung: nur Bestellen; die Bestellung geht mit den gelesenen Stellen an neu', async () => {
  mockZustand.mockResolvedValue(null);
  mockNeu.mockResolvedValue({ n: 1104, basen: ['0'], inhaberin: '0x' + 'b'.repeat(40), inhaberin_schluessel: '04', stellen: [] });
  const root = await zeigen();
  expect(texte(root)).toContain('node.qtKeiner');
  expect(texte(root)).not.toContain('node.qtSchritt3');
  const eingaben = root.findAllByType(RN.TextInput);
  await act(async () => {
    eingaben[2].props.onChangeText(stelle(3));
    eingaben[3].props.onChangeText(stelle(5));
  });
  await act(async () => knopf(root, 'node.qtAnlegen').props.onPress());
  expect(mockNeu).toHaveBeenCalledTimes(1);
  const [, n, v, st] = mockNeu.mock.calls[0];
  expect([n, v, st.length]).toEqual([1104, 1, 2]);
  expect(texte(root)).toContain('node.qtAngelegt');
});

test('offene Bestellung: kein zweites Bestellen; die Bestellung wird gezeigt (QR), Abholen moeglich', async () => {
  const best = { n: 10, basen: ['01010', '10101'], inhaberin: '0x' + 'b'.repeat(40), inhaberin_schluessel: '04', stellen: [] };
  mockZustand.mockResolvedValue({ n: 10, v: 2, stellen: ['0x1', '0x2'], gebunden: false });
  mockBestellung.mockResolvedValue(best);
  const root = await zeigen();
  expect(knoepfe(root, 'node.qtAnlegen').length).toBe(0);
  expect(JSON.parse(root.findByType('QR' as any).props.value)).toEqual(best);
  expect(texte(root)).toContain('node.qtSchritt2');
});

test('eine Stelle ohne passenden Schluessel: sichtbarer Fehler, kein Aufruf', async () => {
  mockZustand.mockResolvedValue(null);
  const root = await zeigen();
  const eingaben = root.findAllByType(RN.TextInput);
  await act(async () => {
    eingaben[2].props.onChangeText(stelle(3).split('=')[0] + '=' + stelle(5).split('=')[1]);
    eingaben[3].props.onChangeText(stelle(5));
  });
  await act(async () => knopf(root, 'node.qtAnlegen').props.onPress());
  expect(mockNeu).not.toHaveBeenCalled();
  expect(texte(root).join(' ')).toContain('gehoert nicht zur Adresse');
});

test('mit Token: Einloesen fuer Stelle 1, danach die Vorlage als QR', async () => {
  mockZustand.mockResolvedValue({ n: 10, v: 2, k: 'ab'.repeat(32), stellen: ['0x1', '0x2'], gebunden: false });
  const vl = { k: 'ab'.repeat(32), b: 1, x: '1011001011', vorlage: '0x' + '1'.repeat(130) };
  mockEinloesen.mockImplementation(async (_u: any, _b: number, f: any) => {
    f('binden');
    f('waehlen');
    f('vorlage');
    return vl;
  });
  const root = await zeigen();
  expect(texte(root)).toContain('node.qtSchritt3');
  expect(texte(root)).not.toContain('node.qtSchritt1');
  const stelle1 = knoepfe(root, 'node.qtStelle')[1];
  await act(async () => stelle1.props.onPress());
  expect(mockEinloesen.mock.calls[0][1]).toBe(1);
  const qr = root.findByType('QR' as any);
  expect(JSON.parse(qr.props.value)).toEqual(vl);
  expect(texte(root)).toContain('node.qtVorlageFertig');
  // Die Vorlage wirkt bei der Stelle wie Bargeld: kein Kopieren in die Zwischenablage.
  expect(knoepfe(root, 'node.qtKopieren').length).toBe(0);
});

test('Fehler beim Abholen steht da, die Seite bleibt bedienbar', async () => {
  mockZustand.mockResolvedValue({ n: 10, v: 2, stellen: ['0x1', '0x2'], gebunden: false });
  mockBestellung.mockResolvedValue(null);
  mockAbholen.mockRejectedValue(new Error('Abschnitt 1 ist nicht von Validator 1 unterschrieben'));
  const root = await zeigen();
  const eingaben = root.findAllByType(RN.TextInput);
  await act(async () => {
    eingaben[0].props.onChangeText('ab'.repeat(32));
    eingaben[1].props.onChangeText('0x' + 'c'.repeat(40) + '=https://v.test/api');
  });
  await act(async () => knopf(root, 'node.qtAbholen').props.onPress());
  expect(mockAbholen).toHaveBeenCalledTimes(1);
  expect(texte(root).join(' ')).toContain('node.qtFehler Abschnitt 1 ist nicht von Validator 1 unterschrieben');
  expect(knopf(root, 'node.qtAbholen').props.disabled).toBe(false);
});


describe('Annahmestelle', () => {
  const ich = stelle(0x81);
  const C1 = { stelle: stelle(0x61), validator: '0x' + 'c1'.repeat(20) + '=https://knoten.test/api' };

  test('Bestellung: C1 und das eigene Konto als Stellen eintragen', async () => {
    mockZustand.mockResolvedValue(null);
    mockValidatorKennung.mockResolvedValue(C1);
    mockNeu.mockResolvedValue({ n: 1104, basen: [], inhaberin: '0x', inhaberin_schluessel: '04', stellen: [] });
    const r = await zeigen();
    const [c1Stelle] = knoepfe(r, 'node.qtC1');
    await act(async () => c1Stelle.props.onPress());
    await act(async () => knopf(r, 'node.qtMeinKonto').props.onPress());
    await act(async () => knopf(r, 'node.qtAnlegen').props.onPress());
    const [, , , stellen] = mockNeu.mock.calls[0];
    expect(stellen[0]).toEqual({ adresse: C1.stelle.split('=')[0], schluessel: C1.stelle.split('=')[1] });
    expect(stellen[1]).toEqual({ adresse: ich.split('=')[0], schluessel: ich.split('=')[1] });
  });

  test('ohne eigene Wallet: Mein Konto nimmt einen Schluessel des Geraets und sagt es', async () => {
    mockZustand.mockResolvedValue(null);
    mockWalletDa.mockResolvedValueOnce(false);
    const r = await zeigen();
    await act(async () => knopf(r, 'node.qtMeinKonto').props.onPress());
    expect(texte(r).join(' ')).toContain('node.qtGeraeteStelle');
    const w = new ethers.Wallet('0x' + '09'.repeat(32)); // Zufall des Geraets im Test: lauter 0x09
    const geraet = w.address.toLowerCase() + '=' + w.signingKey.publicKey.slice(2);
    const eingaben = r.findAllByType(RN.TextInput).map((x: any) => x.props.value);
    expect(eingaben).toContain(geraet);
  });

  describe('Nr. 135: eigener Schluessel des Geraets nicht mehr lesbar', () => {
    const { SCHLUESSEL_WEG, STELLE_SCHLUESSEL } = jest.requireActual('@/lib/quantenSInhaberin');
    let alert: jest.SpyInstance;
    beforeEach(() => {
      mockZustand.mockResolvedValue(null);
      mockWalletDa.mockResolvedValue(false);
      mockWeg.add(STELLE_SCHLUESSEL);
      alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => {});
    });
    afterEach(() => {
      mockWalletDa.mockResolvedValue(true);
      alert.mockRestore();
    });
    const rueckfrage = (r: any) => r.findAll((x: any) => x.props.testID === 'stelle-neu' && x.type === RN.TouchableOpacity);

    test.each(['node.qtMeinKonto', 'node.qtKennung'])('Missbrauch: %s legt keinen neuen an: Text der Sprache und Rueckfrage', async (knopfText) => {
      const r = await zeigen();
      expect(rueckfrage(r)).toHaveLength(0);
      await act(async () => knopf(r, knopfText).props.onPress());
      expect(alert).toHaveBeenCalledWith('node.qtFehler', 'node.qtSchluesselWeg');
      expect(texte(r).join(' ')).not.toContain(SCHLUESSEL_WEG);
      expect(texte(r)).toContain('node.qtStelleNeuHinweis');
      expect(rueckfrage(r)).toHaveLength(1);
      expect(mockGeschrieben).toEqual([]);
      expect(r.findAllByType('QR' as any)).toHaveLength(0);
      expect(r.findAllByType(RN.TextInput).map((x: any) => x.props.value).join()).not.toMatch(/=04/);
    });

    test('nur die Rueckfrage legt einen neuen an; danach ist sie weg und die Kennung steht da', async () => {
      const r = await zeigen();
      await act(async () => knopf(r, 'node.qtMeinKonto').props.onPress());
      await act(async () => rueckfrage(r)[0].props.onPress());
      expect(mockGeschrieben).toEqual([STELLE_SCHLUESSEL]);
      expect(rueckfrage(r)).toHaveLength(0);
      expect(texte(r).join(' ')).toContain('node.qtGeraeteStelle');
      const w = new ethers.Wallet('0x' + '09'.repeat(32)); // Zufall des Geraets im Test: lauter 0x09
      const qrs = r.findAllByType('QR' as any).map((q: any) => q.props.value);
      expect(qrs).toContain(w.address.toLowerCase() + '=' + w.signingKey.publicKey.slice(2));
      // Mein Konto nimmt danach den neuen, ohne weitere Rueckfrage.
      await act(async () => knopf(r, 'node.qtMeinKonto').props.onPress());
      expect(mockGeschrieben).toEqual([STELLE_SCHLUESSEL]);
      expect(rueckfrage(r)).toHaveLength(0);
    });

    test('Missbrauch: SCHLUESSEL_WEG aus einem anderen Schritt (Schluessel der Inhaberin) zeigt keine Rueckfrage der Annahmestelle', async () => {
      mockWeg.clear();
      mockBestellung.mockResolvedValue(null);
      mockZustand.mockResolvedValue({ n: 10, v: 2, stellen: ['0x1', '0x2'], gebunden: false });
      mockAbholen.mockRejectedValueOnce(new Error(SCHLUESSEL_WEG));
      const r = await zeigen();
      const eingaben = r.findAllByType(RN.TextInput);
      await act(async () => {
        eingaben[0].props.onChangeText('ab'.repeat(32));
        eingaben[1].props.onChangeText('0x' + 'c'.repeat(40) + '=https://v.test/api');
      });
      await act(async () => knopf(r, 'node.qtAbholen').props.onPress());
      expect(mockAbholen).toHaveBeenCalledTimes(1);
      expect(alert).toHaveBeenCalledWith('node.qtFehler', 'node.qtSchluesselWeg');
      expect(rueckfrage(r)).toHaveLength(0);
      expect(mockGeschrieben).toEqual([]);
    });

    test('Missbrauch: ein anderer Fehler beim Lesen des Schluessels zeigt keine Rueckfrage und legt nichts an', async () => {
      mockWeg.clear();
      mockKaputt.add(STELLE_SCHLUESSEL);
      const r = await zeigen();
      await act(async () => knopf(r, 'node.qtMeinKonto').props.onPress());
      expect(alert).toHaveBeenCalledWith('node.qtFehler', 'Schluesselbund nicht lesbar');
      expect(rueckfrage(r)).toHaveLength(0);
      expect(mockGeschrieben).toEqual([]);
    });
  });

  test('Fehler beim Eintragen: als Fenster, nicht nur unten auf der Seite', async () => {
    mockZustand.mockResolvedValue(null);
    mockValidatorKennung.mockRejectedValueOnce(new Error('Validator-Dienst: keine Antwort'));
    const alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => {});
    const r = await zeigen();
    await act(async () => knoepfe(r, 'node.qtC1')[0].props.onPress());
    expect(alert).toHaveBeenCalledWith('node.qtFehler', 'Validator-Dienst: keine Antwort');
    alert.mockRestore();
  });

  test('eigene Kennung zeigen: QR mit adresse=schluessel (nichts Geheimes)', async () => {
    mockZustand.mockResolvedValue(null);
    const r = await zeigen();
    await act(async () => knopf(r, 'node.qtKennung').props.onPress());
    const qrs = r.findAllByType('QR' as any).map((q: any) => q.props.value);
    expect(qrs).toContain(ich);
    expect(qrs.join()).not.toContain('81'.repeat(32));
  });

  test('Vorlage scannen: erst mit Validatoren; der gescannte Text geht unveraendert an die Annahme', async () => {
    mockZustand.mockResolvedValue(null);
    mockValidatorKennung.mockResolvedValue(C1);
    mockAnnehmen.mockResolvedValue({ k: 'ab'.repeat(32), stelle_nummer: 1, stelle: ich.split('=')[0], inhaberin: '0x', stichprobe: 552, treffer: 290, fehler: 2, vorab: 'besteht', urteil: 'eingeloest',
      wurzel: 'cd'.repeat(32), proben: ['ee'.repeat(32), 'ff'.repeat(32)] });
    const r = await zeigen();
    expect(knopf(r, 'node.qtScannen').props.disabled).toBe(true);
    const c1Knoepfe = knoepfe(r, 'node.qtC1');
    await act(async () => c1Knoepfe[c1Knoepfe.length - 1].props.onPress()); // Validatoren der Annahmestelle
    expect(knopf(r, 'node.qtScannen').props.disabled).toBe(false);
    await act(async () => knopf(r, 'node.qtScannen').props.onPress());
    const scanner = r.findByType('Scanner' as any);
    expect(scanner.props.visible).toBe(true);
    await act(async () => scanner.props.onScanned('{"k":"…"}'));
    const [, schluessel, text, validatoren] = mockAnnehmen.mock.calls[0];
    expect(schluessel).toBe('81'.repeat(32));
    expect(text).toBe('{"k":"…"}');
    expect(validatoren).toEqual([{ adresse: '0x' + 'c1'.repeat(20), api: 'https://knoten.test/api' }]);
    expect(texte(r).join(' ')).toContain('node.qtAErgebnis');
    expect(r.findByType('Scanner' as any).props.visible).toBe(false);
    // Nach dem Einloesen: Nachweis pruefen -- gegen Wurzel und Proben aus der Annahme.
    mockNachweis.mockResolvedValue({ n: 1104, fehler: 5, treffer: 580, fehler_stelle: 2, treffer_stelle: 290 });
    await act(async () => knopf(r, 'node.qtNachweis').props.onPress());
    const [, k, vs, wurzel, proben] = mockNachweis.mock.calls[0];
    expect([k, wurzel, proben]).toEqual(['ab'.repeat(32), 'cd'.repeat(32), ['ee'.repeat(32), 'ff'.repeat(32)]]);
    expect(vs).toEqual([{ adresse: '0x' + 'c1'.repeat(20), api: 'https://knoten.test/api' }]);
    expect(texte(r).join(' ')).toContain('node.qtNachweisOk');
  });

  test('Annahme abgebrochen (z. B. Vorlage fuer die andere Stelle): Fehler steht da', async () => {
    mockZustand.mockResolvedValue(null);
    mockValidatorKennung.mockResolvedValue(C1);
    mockAnnehmen.mockRejectedValue(new Error('die Vorlage ist fuer Stelle 0, das ist nicht dieses Konto'));
    const r = await zeigen();
    const c1Knoepfe = knoepfe(r, 'node.qtC1');
    await act(async () => c1Knoepfe[c1Knoepfe.length - 1].props.onPress());
    await act(async () => knopf(r, 'node.qtScannen').props.onPress());
    await act(async () => r.findByType('Scanner' as any).props.onScanned('x'));
    expect(texte(r).join(' ')).toContain('nicht dieses Konto');
  });
});

describe('Weg B (4c-3c/d)', () => {
  const K = 'c7'.repeat(32);
  const LOS = Array.from({ length: 7 }, (_, i) => '0x' + (i + 1).toString(16).repeat(40));
  const vorlage = (mit: boolean) => JSON.stringify({ k: K, b: 1, x: '0101', vorlage: '0xab', ...(mit ? { validatoren: LOS } : {}) });
  beforeEach(() => {
    [mockNeu, mockNeuWegB, mockPaket, mockAnfordern, mockSammeln, mockAnnehmenB, mockAnnehmen].forEach((m) => m.mockReset());
    mockAnnahmeB = null;
  });

  test('Bestellung in Weg B: erst mit K (64 hex), dann neuWegB mit n, K und den Stellen; kein v, kein neu', async () => {
    mockZustand.mockResolvedValue(null);
    mockNeuWegB.mockResolvedValue({ n: 2822, basen_verschluesselt: [], inhaberin: '0x', inhaberin_schluessel: '', stellen: [] });
    const r = await zeigen();
    const schalter = r.findAllByType(RN.Switch).find((x: any) => x.props.accessibilityLabel === 'node.qbWegB');
    await act(async () => schalter.props.onValueChange(true));
    expect(texte(r)).not.toContain('v');
    expect(texte(r)).toContain('node.qbWegBText');
    const felder = r.findAllByType(RN.TextInput);
    const kFeld = felder.find((f: any) => f.props.placeholder === 'K');
    const [s0, s1] = felder.filter((f: any) => f.props.placeholder === '0x…=04…');
    await act(async () => { s0.props.onChangeText(stelle(2)); s1.props.onChangeText(stelle(3)); });
    await act(async () => kFeld.props.onChangeText('C7'.repeat(31)));
    expect(knopf(r, 'node.qtAnlegen').props.disabled).toBe(true);
    await act(async () => kFeld.props.onChangeText('C7'.repeat(32) + 'zz'));
    expect(knopf(r, 'node.qtAnlegen').props.disabled).toBe(false);
    await act(async () => knopf(r, 'node.qtAnlegen').props.onPress());
    expect(mockNeu).not.toHaveBeenCalled();
    const [, n, k, stellen] = mockNeuWegB.mock.calls[0];
    expect([n, k]).toEqual([2822, K]);
    expect(stellen.map((x: any) => x.adresse)).toEqual([stelle(2).split('=')[0], stelle(3).split('=')[0]]);
  });

  test('offene Bestellung in Weg B: Paket abholen statt K und Validatoren; Warten mit Grund', async () => {
    mockZustand.mockResolvedValue({ n: 2822, v: 7, stellen: ['0x1', '0x2'], gebunden: false, wegB: true });
    mockBestellung.mockResolvedValue(null);
    mockPaket.mockResolvedValue({ stand: 'warten', warten: 'kette', abgewiesen: [] });
    const r = await zeigen();
    expect(knopf(r, 'node.qtAbholen')).toBeUndefined();
    await act(async () => knopf(r, 'node.qbPaketAbholen').props.onPress());
    expect(mockPaket).toHaveBeenCalledTimes(1);
    expect(mockAbholen).not.toHaveBeenCalled();
    expect(texte(r)).toContain('node.qbPaketWarten: node.qbWartenKette');
  });

  test('Nr. 140 Teil 2b: der Grund des Wartens erscheint im Text der Sprache, nie als Text der Bibliothek', async () => {
    mockZustand.mockResolvedValue({ n: 2822, v: 7, stellen: ['0x1', '0x2'], gebunden: false, wegB: true });
    mockBestellung.mockResolvedValue(null);
    const r = await zeigen();
    for (const [warten, text] of [
      ['kette', 'node.qbWartenKette'],
      ['ungueltig', 'node.qbWartenUngueltig'],
      ['keins', 'node.qbWartenKeins'],
    ]) {
      mockPaket.mockResolvedValue({ stand: 'warten', warten, abgewiesen: [] });
      await act(async () => knopf(r, 'node.qbPaketAbholen').props.onPress());
      expect(texte(r)).toContain(`node.qbPaketWarten: ${text}`);
    }
    // Missbrauch: ein unbekannter Wert, ein Name aus dem Prototyp oder ein
    // deutscher Text der Bibliothek wählt keinen Text und erscheint nicht.
    for (const warten of ['der Token steht noch nicht auf der Kette', 'toString', '__proto__', 'constructor', undefined]) {
      mockPaket.mockResolvedValue({ stand: 'warten', warten, grund: 'roher Grund', abgewiesen: ['roh'] });
      await act(async () => knopf(r, 'node.qbPaketAbholen').props.onPress());
      const alle = texte(r).join(' ');
      expect(texte(r)).toContain('node.qbPaketWarten: ');
      for (const roh of ['der Token steht', 'toString', '__proto__', 'constructor', 'roher Grund', 'undefined']) expect(alle).not.toContain(roh);
    }
  });

  test('Annahmestelle: Weg-B-Scan nimmt nur Vorlagen mit Gelosten, fordert Öffnungen an, sammelt, nimmt an', async () => {
    mockZustand.mockResolvedValue(null);
    const r = await zeigen();
    // Weg-B-Scan ohne Validatoren der Stelle möglich; eine Vorlage aus Weg A wird abgewiesen.
    await act(async () => knopf(r, 'node.qbScannen').props.onPress());
    await act(async () => r.findByType('Scanner' as any).props.onScanned(vorlage(false)));
    expect(mockAnfordern).not.toHaveBeenCalled();
    expect(mockAnnehmen).not.toHaveBeenCalled();
    expect(texte(r).join(' ')).toContain('node.qbKeineWegB');
    // Unlesbar: abgewiesen, nichts angefordert.
    await act(async () => knopf(r, 'node.qbScannen').props.onPress());
    await act(async () => r.findByType('Scanner' as any).props.onScanned('x'));
    expect(mockAnfordern).not.toHaveBeenCalled();
    // Gut: der Text geht unverändert an oeffnungenAnfordern.
    mockAnfordern.mockResolvedValue({ gesendet: [1, 2, 3, 4, 5, 6, 7] });
    mockAnnahmeB = { k: K, b: 1, v: 7 };
    await act(async () => knopf(r, 'node.qbScannen').props.onPress());
    await act(async () => r.findByType('Scanner' as any).props.onScanned(vorlage(true)));
    const [, schl, text] = mockAnfordern.mock.calls[0];
    expect(schl).toBe('81'.repeat(32));
    expect(text).toBe(vorlage(true));
    expect(mockAnnehmen).not.toHaveBeenCalled();
    // Annehmen erst nach einem Sammeln.
    expect(knopf(r, 'node.qbAnnehmen').props.disabled).toBe(true);
    mockSammeln.mockResolvedValue({ fehlen: [4], neu: [1, 2, 3, 5, 6, 7], abgewiesen: [], paket: true });
    await act(async () => knopf(r, 'node.qbSammeln').props.onPress());
    expect(texte(r).join(' ')).toContain('node.qbFehlen');
    expect(knopf(r, 'node.qbAnnehmen').props.disabled).toBe(false);
    mockAnnehmenB.mockResolvedValue({ k: K, stelle_nummer: 1, stelle: '0x', inhaberin: '0x', stichprobe: 552, treffer: 290, fehler: 2, vorab: 'besteht', urteil: 'eingeloest', wurzel: 'cd'.repeat(32), proben: ['ee'.repeat(32), 'ff'.repeat(32)] });
    await act(async () => knopf(r, 'node.qbAnnehmen').props.onPress());
    expect(mockAnnehmenB).toHaveBeenCalledTimes(1);
    expect(mockAnnehmenB.mock.calls[0][1]).toBe('81'.repeat(32));
    expect(texte(r).join(' ')).toContain('node.qtAErgebnis');
  });
});

test('Pfand der Inhaberin (P5b): vor der Bindung genannt, nur nach Bestaetigung; Rueckgabe nach der Frist', async () => {
  const K = 'ab'.repeat(32);
  mockZustand.mockResolvedValue({ n: 10, v: 2, k: K, stellen: ['0x1', '0x2'], gebunden: false });
  mockEinloesen.mockReset();
  mockEinloesen.mockResolvedValue({ k: K, b: 0, x: '1', vorlage: '0x' + '1'.repeat(130) });
  mockPfandVor.mockResolvedValue({ noetig: true, betrag: 11_000_000 });
  let antwort = 0; // 0 = abbrechen, 1 = Pfand geben
  const alert = jest.spyOn(RN.Alert, 'alert').mockImplementation((_t: any, _m: any, k: any) => k?.[antwort]?.onPress?.());
  let root = await zeigen();
  await act(async () => knoepfe(root, 'node.qtStelle')[0].props.onPress());
  expect(alert.mock.calls.some((c: any[]) => c[0] === 'node.qtPfandTitel' && String(c[1]).includes('node.qtPfandText'))).toBe(true);
  expect(mockEinloesen).not.toHaveBeenCalled(); // abgebrochen: keine Bindung
  antwort = 1;
  await act(async () => knoepfe(root, 'node.qtStelle')[0].props.onPress());
  const pfand = mockEinloesen.mock.calls[0][3];
  expect(pfand.betrag).toBe(11_000_000);
  expect(pfand.geber.adresse).toBe(new (require('ethers').Wallet)('0x' + '81'.repeat(32)).address);
  expect(typeof (await pfand.geber.unterschreiben('x'))).toBe('string');
  alert.mockRestore();
  act(() => root.unmount?.());
  // Ohne Pfand (vor dem Stichtag): keine Frage, kein Pfandgeber.
  mockEinloesen.mockClear();
  mockPfandVor.mockResolvedValue({ noetig: false, betrag: 0 });
  root = await zeigen();
  await act(async () => knoepfe(root, 'node.qtStelle')[0].props.onPress());
  expect(mockEinloesen.mock.calls[0][3]).toBeUndefined();
  // Pfaender liegen: Frist noch offen -> nur Anzeige; vorbei -> auch von Hand, mit K.
  const offen = (k: string, nach: number) => ({ k, betrag: 10_000_000, nach, zuletzt: 1, leer: 0, geholt: false });
  mockPfaender.mockResolvedValue({ geholt: [], offen: [offen(K, 0), offen('c1'.repeat(32), Math.floor(Date.now() / 1000) + 3600)] });
  root = await zeigen();
  expect(texte(root)).toEqual(expect.arrayContaining(['node.qtPfandTitel', 'node.qtPfandLaeuft', 'node.qtPfandNach']));
  expect(texte(root)).not.toContain('node.qtPfandZurueckOk');
  expect(knoepfe(root, 'node.qtPfandZurueckBtn').length).toBe(0);
  mockPfaender.mockResolvedValue({ geholt: [], offen: [offen(K, 1000)] });
  root = await zeigen();
  await act(async () => knoepfe(root, 'node.qtPfandZurueckBtn')[0].props.onPress());
  expect(mockPfandHolen.mock.calls[0][1]).toBe(K);
  // Von allein zurueckgeholt: Die Seite sagt es, auch ohne Token im Geraet.
  mockZustand.mockResolvedValue(null);
  mockPfaender.mockResolvedValue({ geholt: [K], offen: [] });
  root = await zeigen();
  expect(texte(root)).toEqual(expect.arrayContaining(['node.qtPfandTitel', 'node.qtPfandZurueckOk']));
  // Nicht lesbar: kein Pfand, und die Seite bleibt benutzbar.
  mockPfaender.mockRejectedValue(new Error('Ablage'));
  root = await zeigen();
  expect(texte(root)).not.toContain('node.qtPfandTitel');
  mockPfaender.mockResolvedValue({ geholt: [], offen: [] });
  mockPfandVor.mockResolvedValue({ noetig: false, betrag: 0 });
});

test('P5c: Nachweise erst auf Knopfdruck pruefen; Faelschung nachweisen erst nach Bestaetigung', async () => {
  mockZustand.mockResolvedValue(null);
  const alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => {});
  const root = await zeigen();
  expect(mockAufraeumen).not.toHaveBeenCalled(); // kein Entsperren beim Oeffnen der Seite
  expect(knoepfe(root, 'node.qfFuehren').length).toBe(0);
  const K1 = 'c1'.repeat(32);
  mockAufraeumen.mockResolvedValueOnce([{ k: K1, lage: { art: 'moeglich', bis: 1_900_000_000, fehl: 0 } }]);
  await act(async () => knopf(root, 'node.qfPruefen').props.onPress());
  expect(mockAufraeumen).toHaveBeenCalledTimes(1);
  expect(texte(root)).toContain('node.qfGefunden');
  await act(async () => knopf(root, 'node.qfFuehren').props.onPress());
  expect(mockFuehren).not.toHaveBeenCalled();
  const [titel, , wahl] = alert.mock.calls.at(-1) as any[];
  expect(titel).toBe('node.qfTitel');
  await act(async () => wahl[1].onPress());
  await act(async () => {});
  expect(mockFuehren).toHaveBeenCalledTimes(1);
  expect(mockFuehren.mock.calls[0][2]).toBe(K1);
  expect(texte(root)).toContain('node.qfOk');
  expect(knoepfe(root, 'node.qfFuehren').length).toBe(0); // erledigt
  alert.mockRestore();
});

describe('Nr. 138: Zustand nicht lesbar', () => {
  const REST = 'Zustand im Geraet nicht lesbar: Anker fehlt, Chiffrat liegt noch in der Ablage';
  const { SCHLUESSEL_WEG } = jest.requireActual('@/lib/quantenSInhaberin');
  let alert: jest.SpyInstance;
  beforeEach(() => {
    alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => alert.mockRestore());

  test('Missbrauch: Anker fehlt, Rest liegt -- „nicht lesbar“ mit Grund, nie „keine Bestellung“, keine neue Bestellung', async () => {
    mockZustand.mockRejectedValue(new Error(REST));
    const root = await zeigen();
    expect(texte(root)).toContain('node.qtUnlesbar');
    expect(texte(root)).toContain(REST);
    expect(texte(root)).not.toContain('node.qtKeiner');
    expect(texte(root)).not.toContain('node.qtSchritt1');
    expect(knoepfe(root, 'node.qtAnlegen').length).toBe(0);
    expect(mockBestellung).not.toHaveBeenCalled();
    // Pfaender frueherer Token haengen nicht an diesem Zustand (Nr. 224).
    expect(mockPfaender).toHaveBeenCalled();
  });

  test('Missbrauch: Vergessen ohne lesbaren Zustand nur nach eigener Rückfrage; Abbrechen löscht nichts', async () => {
    mockZustand.mockRejectedValue(new Error(REST));
    const root = await zeigen();
    await act(async () => root.findByProps({ testID: 'vergessen' }).props.onPress());
    expect(mockVergessen).not.toHaveBeenCalled();
    const [titel, text, wahl] = alert.mock.calls.at(-1) as any[];
    expect(titel).toBe('node.qtVergessen');
    expect(text).toBe('node.qtVergessenUnlesbarFrage');
    expect(wahl.map((w: any) => w.text)).toEqual(['common.cancel', 'node.qtVergessenEndgueltig']);
    expect(wahl[1].style).toBe('destructive');
    // Abbrechen: der Knopf hat kein onPress, es geschieht nichts.
    expect(wahl[0].onPress).toBeUndefined();
    expect(mockVergessen).not.toHaveBeenCalled();
    // Bestätigt: vergessen räumt auf, danach zeigt die Seite „keine Bestellung“.
    mockZustand.mockResolvedValue(null);
    await act(async () => wahl[1].onPress());
    await act(async () => {});
    expect(mockVergessen).toHaveBeenCalledTimes(1);
    // Nur nach dieser Rückfrage löscht vergessen einen Rest ohne Anker.
    expect(mockVergessen.mock.calls[0][1]).toEqual({ verlorenAufraeumen: true });
    expect(texte(root)).toContain('node.qtKeiner');
    expect(texte(root)).not.toContain('node.qtUnlesbar');
    expect(root.findAllByProps({ testID: 'vergessen' }).length).toBe(0);
  });

  test('lesbarer Zustand: Vergessen mit der bisherigen Rückfrage (vergessen prüft die Kette selbst), ohne verlorenAufraeumen', async () => {
    mockZustand.mockResolvedValue({ n: 10, v: 2, stellen: ['0x1', '0x2'], gebunden: false });
    mockBestellung.mockResolvedValue(null);
    const root = await zeigen();
    await act(async () => root.findByProps({ testID: 'vergessen' }).props.onPress());
    const [, text, wahl] = alert.mock.calls.at(-1) as any[];
    expect(text).toBe('node.qtVergessenFrage');
    expect(wahl[1].text).toBe('node.qtVergessen');
    await act(async () => wahl[1].onPress());
    await act(async () => {});
    expect(mockVergessen).toHaveBeenCalledTimes(1);
    expect(mockVergessen.mock.calls[0][1]).toBeUndefined();
  });

  test('scheitert vergessen (etwa ein gesperrter Schlüsselbund), steht der Fehler da und die Seite bleibt „nicht lesbar“', async () => {
    mockZustand.mockRejectedValue(new Error('Schluesselbund gesperrt'));
    mockVergessen.mockRejectedValueOnce(new Error('Schluesselbund gesperrt'));
    const root = await zeigen();
    await act(async () => root.findByProps({ testID: 'vergessen' }).props.onPress());
    const [, , wahl] = alert.mock.calls.at(-1) as any[];
    await act(async () => wahl[1].onPress());
    await act(async () => {});
    expect(texte(root).join(' ')).toContain('node.qtFehler Schluesselbund gesperrt');
    expect(texte(root)).toContain('node.qtUnlesbar');
    expect(texte(root)).not.toContain('node.qtKeiner');
  });

  test('Lesefehler der Bestellung: der Zustand bleibt stehen, der Grund steht da, kein Schritt 1', async () => {
    mockZustand.mockResolvedValue({ n: 10, v: 2, stellen: ['0x1', '0x2'], gebunden: false });
    mockBestellung.mockRejectedValue(new Error(SCHLUESSEL_WEG));
    const root = await zeigen();
    expect(texte(root)).toContain('node.qtBestellt');
    expect(texte(root)).toContain('node.qtSchluesselWeg');
    expect(texte(root)).not.toContain('node.qtKeiner');
    expect(texte(root)).not.toContain('node.qtUnlesbar');
    expect(knoepfe(root, 'node.qtAnlegen').length).toBe(0);
    expect(knoepfe(root, 'node.qtVergessen').length).toBe(1);
  });

  test('Netzfehler bei den Pfändern: der Token bleibt stehen, nur kein Pfand', async () => {
    const K = 'ab'.repeat(32);
    mockZustand.mockResolvedValue({ n: 10, v: 2, k: K, stellen: ['0x1', '0x2'], gebunden: false });
    mockPfaender.mockRejectedValueOnce(new Error('Netz'));
    const root = await zeigen();
    expect(texte(root)).toContain('node.qtToken');
    expect(texte(root)).toContain('node.qtSchritt3');
    expect(texte(root)).not.toContain('node.qtKeiner');
    expect(texte(root)).not.toContain('node.qtUnlesbar');
    expect(texte(root)).not.toContain('node.qtPfandTitel');
  });
});

// Nr. 140 Teil 1: Gruende mit festem Code (QuantenSFehler.code) erscheinen im
// Text der Sprache, nicht als deutsche Meldung der Bibliothek. Fehler ohne
// bekannten Code zeigen ihre Meldung wie bisher.
describe('Nr. 140 Teil 1: Gründe in der Sprache der App', () => {
  const { QuantenSFehler } = jest.requireActual('@/lib/quantenS');
  const GRUENDE: [string, string, string][] = [
    ['anker_beschaedigt', 'node.qtGrundAnker', 'Zustand im Geraet beschaedigt (Anker)'],
    ['chiffrat_ausgetauscht', 'node.qtGrundChiffrat', 'Zustand im Geraet beschaedigt oder ausgetauscht'],
    ['rest_ohne_anker', 'node.qtGrundRest', 'Zustand im Geraet nicht lesbar: Anker fehlt, Chiffrat liegt noch in der Ablage'],
    ['zustand_unlesbar', 'node.qtGrundForm', 'Zustand im Geraet unlesbar'],
    ['keine_ablage', 'node.qtGrundAblage', 'Zustand liegt in der Ablage, aber keine Ablage'],
    ['kein_schluessel', 'node.qtGrundSchluessel', 'kein Schluessel der Inhaberin im Geraet'],
  ];
  let alert: jest.SpyInstance;
  beforeEach(() => {
    alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => alert.mockRestore());

  test.each(GRUENDE)('Zustand nicht lesbar (%s): Text der Sprache statt der Meldung', async (code, schluessel, meldung) => {
    mockZustand.mockRejectedValue(new QuantenSFehler(meldung, code));
    const root = await zeigen();
    expect(texte(root)).toContain('node.qtUnlesbar');
    expect(texte(root)).toContain(schluessel);
    expect(texte(root).join(' ')).not.toContain(meldung);
    expect(texte(root)).not.toContain('node.qtKeiner');
  });

  test('Bestellung nicht lesbar (kein_schluessel): Text der Sprache, der Zustand bleibt stehen', async () => {
    mockZustand.mockResolvedValue({ n: 10, v: 2, stellen: ['0x1', '0x2'], gebunden: false });
    mockBestellung.mockRejectedValue(new QuantenSFehler('kein Schluessel der Inhaberin im Geraet', 'kein_schluessel'));
    const root = await zeigen();
    expect(texte(root)).toContain('node.qtBestellt');
    expect(texte(root)).toContain('node.qtGrundSchluessel');
    expect(texte(root).join(' ')).not.toContain('kein Schluessel der Inhaberin');
    expect(texte(root)).not.toContain('node.qtUnlesbar');
  });

  test('ein Schritt scheitert mit Code: Meldung und Fenster in der Sprache', async () => {
    mockBestellung.mockResolvedValue(null);
    mockZustand.mockResolvedValue({ n: 10, v: 2, stellen: ['0x1', '0x2'], gebunden: false });
    mockAbholen.mockRejectedValueOnce(new QuantenSFehler('kein Schluessel der Inhaberin im Geraet', 'kein_schluessel'));
    const r = await zeigen();
    const eingaben = r.findAllByType(RN.TextInput);
    await act(async () => {
      eingaben[0].props.onChangeText('ab'.repeat(32));
      eingaben[1].props.onChangeText('0x' + 'c'.repeat(40) + '=https://v.test/api');
    });
    await act(async () => knopf(r, 'node.qtAbholen').props.onPress());
    expect(alert).toHaveBeenCalledWith('node.qtFehler', 'node.qtGrundSchluessel');
    expect(texte(r).join(' ')).toContain('node.qtFehler node.qtGrundSchluessel');
  });

  test('Missbrauch: ein Code an einem fremden Fehler gilt nicht -- die Meldung steht da, kein Text der Sprache', async () => {
    const fremd = Object.assign(new Error('fremde Meldung'), { code: 'anker_beschaedigt' });
    mockZustand.mockRejectedValue(fremd);
    const root = await zeigen();
    expect(texte(root)).toContain('fremde Meldung');
    expect(texte(root)).not.toContain('node.qtGrundAnker');
  });

  test.each(['toString', '__proto__', 'constructor', 'unbekannt'])(
    'Missbrauch: unbekannter Code (%s) -- die Meldung steht da, nie ein fehlender Schlüssel',
    async (code) => {
      mockZustand.mockRejectedValue(new QuantenSFehler('Meldung ohne Text der Sprache', code));
      const root = await zeigen();
      expect(texte(root)).toContain('node.qtUnlesbar');
      expect(texte(root)).toContain('Meldung ohne Text der Sprache');
      expect(texte(root).filter((x: string) => x.startsWith('node.qtGrund'))).toEqual([]);
      expect(texte(root)).not.toContain('undefined');
    },
  );
});

// Nr. 140 Teil 2a: Ein Fehler ohne Code erscheint in jeder Sprache ausser
// Deutsch mit dem Text seiner Art und darunter der Meldung als technische
// Angabe; auf Deutsch mit der Meldung wie bisher. Ohne Meldung erscheint nur
// der Text der Art, in jeder Sprache.
describe('Nr. 140 Teil 2a: Art des Fehlers in der Sprache der App', () => {
  const { QuantenSFehler } = jest.requireActual('@/lib/quantenS');
  const { SCHLUESSEL_WEG } = jest.requireActual('@/lib/quantenSInhaberin');
  const { LOCALES } = jest.requireActual('@/lib/i18n/languages');
  const OHNE_DEUTSCH: string[] = LOCALES.filter((l: string) => l !== 'de');
  const ARTEN: [string, string][] = [
    ['netz', 'node.qtArtNetz'],
    ['antwort', 'node.qtArtAntwort'],
    ['eingabe', 'node.qtArtEingabe'],
    ['reihenfolge', 'node.qtArtReihenfolge'],
    ['kette', 'node.qtArtKette'],
    ['pruefung', 'node.qtArtPruefung'],
    ['geraet', 'node.qtArtGeraet'],
  ];
  let alert: jest.SpyInstance;
  beforeEach(() => {
    mockLang = 'en';
    alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => {});
    mockBestellung.mockResolvedValue(null);
    mockZustand.mockResolvedValue({ n: 10, v: 2, stellen: ['0x1', '0x2'], gebunden: false });
  });
  afterEach(() => {
    mockLang = 'de';
    alert.mockRestore();
  });

  // Laesst "Abholen" mit dem Fehler e scheitern; gibt die Seite und den Text des Fensters zurueck.
  async function abholenScheitert(e: unknown): Promise<{ r: any; fenster: string }> {
    mockAbholen.mockRejectedValueOnce(e);
    const r = await zeigen();
    const eingaben = r.findAllByType(RN.TextInput);
    await act(async () => {
      eingaben[0].props.onChangeText('ab'.repeat(32));
      eingaben[1].props.onChangeText('0x' + 'c'.repeat(40) + '=https://v.test/api');
    });
    await act(async () => knopf(r, 'node.qtAbholen').props.onPress());
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toBe('node.qtFehler');
    return { r, fenster: alert.mock.calls[0][1] };
  }

  test('jede Sprache ausser Deutsch wird geprueft (elf Sprachen)', () => {
    expect(OHNE_DEUTSCH).toHaveLength(11);
  });

  describe.each(OHNE_DEUTSCH)('Sprache %s', (sprache) => {
    beforeEach(() => {
      mockLang = sprache;
    });

    test.each(ARTEN)('Art %s: Text der Art und die Meldung als technische Angabe, im Fenster und auf der Seite', async (art, schluessel) => {
      const { r, fenster } = await abholenScheitert(new QuantenSFehler('Meldung der Bibliothek', art));
      expect(fenster).toBe(`${schluessel}\nnode.qtTechnisch Meldung der Bibliothek`);
      expect(texte(r)).toContain(`node.qtFehler ${schluessel}\nnode.qtTechnisch Meldung der Bibliothek`);
    });
  });

  test.each(['de', ...OHNE_DEUTSCH])('Art bekannt, Meldung leer (%s): nur der Text der Art, keine technische Angabe', async (sprache) => {
    mockLang = sprache;
    const { r, fenster } = await abholenScheitert(new QuantenSFehler('', 'netz'));
    expect(fenster).toBe('node.qtArtNetz');
    expect(texte(r)).toContain('node.qtFehler node.qtArtNetz');
    expect(texte(r).join(' ')).not.toContain('node.qtTechnisch');
  });

  test('auf Deutsch: die Meldung der Bibliothek wie bisher, kein Text der Art', async () => {
    mockLang = 'de';
    const { r, fenster } = await abholenScheitert(new QuantenSFehler('erst eine Bestellung anlegen', 'reihenfolge'));
    expect(fenster).toBe('erst eine Bestellung anlegen');
    expect(texte(r).join(' ')).not.toContain('node.qtArt');
    expect(texte(r).join(' ')).not.toContain('node.qtTechnisch');
  });

  test('ein Code geht der Art vor: nur der Text des Codes, keine technische Angabe', async () => {
    const { fenster } = await abholenScheitert(new QuantenSFehler('kein Schluessel der Inhaberin im Geraet', 'kein_schluessel'));
    expect(fenster).toBe('node.qtGrundSchluessel');
  });

  test('SCHLUESSEL_WEG bleibt der feste Text der Sprache', async () => {
    const { fenster } = await abholenScheitert(new Error(SCHLUESSEL_WEG));
    expect(fenster).toBe('node.qtSchluesselWeg');
  });

  test('ohne Art (anderer Fehler, QuantenSFehler ohne Art): qtArtUnbekannt und die Meldung; ohne Meldung leer', async () => {
    expect((await abholenScheitert(new Error('Network request failed'))).fenster).toBe('node.qtArtUnbekannt\nnode.qtTechnisch Network request failed');
    alert.mockClear();
    expect((await abholenScheitert(new QuantenSFehler('Bits: Form'))).fenster).toBe('node.qtArtUnbekannt\nnode.qtTechnisch Bits: Form');
    alert.mockClear();
    expect((await abholenScheitert(new Error(''))).fenster).toBe('');
  });

  test('Zustand nicht lesbar mit Art: der Text der Art unter qtUnlesbar', async () => {
    mockZustand.mockRejectedValue(new QuantenSFehler('Netz oder Antwort nicht lesbar', 'netz'));
    const root = await zeigen();
    expect(texte(root)).toContain('node.qtUnlesbar');
    expect(texte(root)).toContain('node.qtArtNetz\nnode.qtTechnisch Netz oder Antwort nicht lesbar');
  });

  test('Missbrauch: eine Art an einem fremden Fehler gilt nicht -- qtArtUnbekannt und die Meldung', async () => {
    const fremd = Object.assign(new Error('fremde Meldung'), { art: 'netz' });
    const { fenster } = await abholenScheitert(fremd);
    expect(fenster).toBe('node.qtArtUnbekannt\nnode.qtTechnisch fremde Meldung');
  });

  test.each(['toString', '__proto__', 'constructor', 'hasOwnProperty', 'unbekannt'])(
    'Missbrauch: nachträglich gesetzte unbekannte Art (%s) -- qtArtUnbekannt, nie ein fehlender Schlüssel',
    async (art) => {
      const f = new QuantenSFehler('Meldung mit verbogener Art', 'netz');
      Object.defineProperty(f, 'art', { value: art });
      const { r, fenster } = await abholenScheitert(f);
      expect(fenster).toBe('node.qtArtUnbekannt\nnode.qtTechnisch Meldung mit verbogener Art');
      expect(texte(r).join(' ')).not.toContain('undefined');
    },
  );

  test('Missbrauch: Art oder Code, die kein Text sind (Objekt mit passendem toString), gelten nicht', async () => {
    const f = new QuantenSFehler('Meldung mit Objekt als Art', 'netz');
    Object.defineProperty(f, 'art', { value: { toString: () => 'netz' } });
    expect((await abholenScheitert(f)).fenster).toBe('node.qtArtUnbekannt\nnode.qtTechnisch Meldung mit Objekt als Art');
    alert.mockClear();
    const g = new QuantenSFehler('Meldung mit Objekt als Code');
    Object.defineProperty(g, 'code', { value: { toString: () => 'kein_schluessel' } });
    expect((await abholenScheitert(g)).fenster).toBe('node.qtArtUnbekannt\nnode.qtTechnisch Meldung mit Objekt als Code');
  });
});
