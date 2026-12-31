/**
 * app/empfangen.tsx: zeigt nur den Code der Wallet, die gerade offen ist, und nur
 * mit einem gueltigen Betrag; fragt nur auf einen Knopf nach der Wallet; nennt ein
 * vorlaeufiges Ergebnis nie endgueltig.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

let mockWallet: any;
let mockGeld: any;
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));
jest.mock('expo-router', () => ({ router: { canGoBack: () => true, back: jest.fn(), replace: jest.fn(), push: jest.fn() } }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('react-native-qrcode-svg', () => ({ __esModule: true, default: () => null }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string, p?: object) => (p ? `${k} ${JSON.stringify(p)}` : k), lang: 'de' }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => mockWallet }));
jest.mock('@/contexts/QuantengeldContext', () => ({ useQuantengeld: () => mockGeld }));

import QRCode from 'react-native-qrcode-svg';
import { setStringAsync } from 'expo-clipboard';
import { router } from 'expo-router';
import Empfangen from '../../app/empfangen';
import { HINTERGRUND_LEER } from '../quantenSHintergrund';
import { QuantenSFehler } from '../quantenS';
import { codeLesen, eigeneStelleMerken } from '../quantenSBezahlCode';
import { EMPFANG, type Empfang } from '../quantenSEmpfang';
import { stelle } from './hilfe/dienstWelt';

const RN = require('react-native');
const ICH = stelle('11');
const ANDERE = stelle('22');
const wege = (s: string) => ({ wallet: { entsperren: async () => ({ privateKey: '0x' + s.repeat(32) }) } });
const eintrag = (mehr: Partial<Empfang>): Empfang => ({ k: 'ab'.repeat(32), an: ICH.adresse, b: 0, von: ANDERE.adresse, deckung: 2_500_000, stand: 'laeuft', versuche: 1, fehl: 0, gesehen: true, zeit: 1_800_000_000, ...mehr });

let daten: Map<string, string>;
beforeEach(() => {
  daten = new Map();
  const ablage = { lesen: async (k: string) => daten.get(k) ?? null, schreiben: async (k: string, x: string) => void daten.set(k, x), loeschen: async (k: string) => void daten.delete(k) };
  mockWallet = { address: ICH.adresse, mode: 'local', balance: { is_human: true } };
  mockGeld = { stand: HINTERGRUND_LEER, u: { ablage }, wege: wege('11'), entsperren: jest.fn(async () => {}), anstossen: jest.fn() };
});

let r: any;
const fertig = () => act(async () => new Promise<void>((weiter) => setImmediate(weiter)));
async function zeigen() {
  await act(async () => void (r ? r.update(<Empfangen />) : (r = TestRenderer.create(<Empfangen />))));
  await fertig();
}
afterEach(async () => {
  await act(async () => r?.unmount());
  r = undefined;
});
const mitId = (id: string) => r.root.findAll((n: any) => n.props?.testID === id && typeof n.type !== 'string')[0];
const druecken = async (id: string) => {
  await act(async () => void mitId(id).props.onPress());
  await fertig();
};
const code = () => r.root.findAllByType(QRCode)[0]?.props.value;
const texte = () => r.root.findAllByType(RN.Text).map((x: any) => [x.props.children].flat().join('')).join('\n');

test('Der Code kommt erst auf den Knopf (einmal entsperren), danach ohne Abfrage; der Betrag steht darin', async () => {
  await zeigen();
  expect([code(), mockGeld.entsperren.mock.calls.length]).toEqual([undefined, 0]);
  await druecken('empfangen-code-zeigen');
  expect([codeLesen(code()), mockGeld.entsperren.mock.calls.length]).toEqual([{ an: ICH }, 1]);
  await act(async () => mitId('empfangen-betrag').props.onChangeText('12,5'));
  expect(codeLesen(code())).toEqual({ an: ICH, betrag: 12_500_000 });
  await druecken('empfangen-kopieren');
  expect(setStringAsync).toHaveBeenCalledWith(code());
  const teilen = jest.spyOn(RN.Share, 'share').mockResolvedValue({ action: 'sharedAction' });
  await druecken('empfangen-teilen');
  expect(teilen.mock.calls).toEqual([[{ message: code() }]]);
  await act(async () => r.unmount());
  r = undefined;
  await zeigen();
  expect([codeLesen(code()), mockGeld.entsperren.mock.calls.length]).toEqual([{ an: ICH }, 1]);
});

test('Unter dem Code steht der Betrag, der darin steht, nicht der eingetippte Text', async () => {
  await eigeneStelleMerken(mockGeld.u.ablage, ICH.adresse, wege('11').wallet);
  await zeigen();
  expect([codeLesen(code()), mitId('empfangen-code-betrag')]).toEqual([{ an: ICH }, undefined]);
  for (const [text, mikro, zeigt] of [['1.000', 1_000_000, '1 AEQ'], ['1.234', 1_234_000, '1,2340 AEQ'], ['1,234', 1_234_000, '1,2340 AEQ'], ['12,50', 12_500_000, '12,5 AEQ'], ['1000', 1_000_000_000, '1000 AEQ']] as const) {
    await act(async () => mitId('empfangen-betrag').props.onChangeText(text));
    expect([codeLesen(code())?.betrag, mitId('empfangen-code-betrag').props.children]).toEqual([mikro, zeigt]);
  }
});

test.each(['0', '0,9', '1,0000001', 'x', '-5', '1e9', '99999999999'])('Ein ungueltiger Betrag (%s): kein Code, auch keiner ohne Betrag', async (betrag) => {
  await eigeneStelleMerken(mockGeld.u.ablage, ICH.adresse, wege('11').wallet);
  await zeigen();
  await act(async () => mitId('empfangen-betrag').props.onChangeText(betrag));
  expect([code(), texte().includes('geld.betragFalsch')]).toEqual([undefined, true]);
});

test('Nach einem Wechsel der Wallet nie der Code der alten; ihre Eingaenge auch nicht', async () => {
  await eigeneStelleMerken(mockGeld.u.ablage, ICH.adresse, wege('11').wallet);
  daten.set(EMPFANG, JSON.stringify([eintrag({ stand: 'erhalten' })]));
  await zeigen();
  expect([codeLesen(code())?.an, !!mitId('empfangen-erhalten')]).toEqual([ICH, true]);
  mockWallet = { ...mockWallet, address: ANDERE.adresse };
  let weiter: () => void = () => {};
  const warten = new Promise<void>((ok) => (weiter = ok));
  const { ablage } = mockGeld.u;
  mockGeld = { ...mockGeld, wege: wege('22'), u: { ablage: { ...ablage, lesen: (k: string) => warten.then(() => ablage.lesen(k)) } } };
  await zeigen(); // Die Ablage hat noch nicht geantwortet.
  expect([code(), !!mitId('empfangen-erhalten')]).toEqual([undefined, false]);
  weiter();
  await fertig();
  expect([code(), !!mitId('empfangen-erhalten')]).toEqual([undefined, false]);
  await druecken('empfangen-code-zeigen');
  expect(codeLesen(code())?.an).toEqual(ANDERE);
});

test('Antwortet die Ablage zur alten Wallet erst nach dem Wechsel, bleibt der Code der neuen stehen', async () => {
  await eigeneStelleMerken(mockGeld.u.ablage, ICH.adresse, wege('11').wallet);
  const { ablage } = mockGeld.u;
  let weiter: () => void = () => {};
  const warten = new Promise<void>((ok) => (weiter = ok));
  const alt = await ablage.lesen([...daten.keys()][0]);
  mockGeld = { ...mockGeld, u: { ablage: { ...ablage, lesen: (k: string) => warten.then(() => (k === EMPFANG ? null : alt)) } } };
  await zeigen(); // Die Antwort zur alten Wallet steht noch aus.
  mockWallet = { ...mockWallet, address: ANDERE.adresse };
  mockGeld = { ...mockGeld, wege: wege('22'), u: { ablage } };
  await eigeneStelleMerken(ablage, ANDERE.adresse, wege('22').wallet);
  await zeigen();
  expect(codeLesen(code())?.an).toEqual(ANDERE);
  weiter();
  await fertig();
  expect(codeLesen(code())?.an).toEqual(ANDERE);
});

test('Passt der Schluessel nicht zur Wallet, oder lehnt die Person ab: kein Code, ein Grund', async () => {
  mockGeld = { ...mockGeld, wege: wege('22') };
  await zeigen();
  await druecken('empfangen-code-zeigen');
  expect([code(), !!mitId('empfangen-fehler')]).toEqual([undefined, true]);
  mockGeld = { ...mockGeld, wege: wege('11'), entsperren: jest.fn(async () => { throw new Error('abgelehnt'); }) };
  await zeigen();
  await druecken('empfangen-code-zeigen');
  expect([code(), texte().includes('abgelehnt')]).toEqual([undefined, true]);
});

test('Waehrend der Abfrage ist der Knopf gesperrt; ein Fehler gehoert zur Wallet, die da offen war', async () => {
  let nein: (e: Error) => void = () => {};
  mockGeld = { ...mockGeld, entsperren: jest.fn(() => new Promise<void>((_, n) => (nein = n))) };
  await zeigen();
  expect(mitId('empfangen-code-zeigen').props.disabled).toBe(false);
  await druecken('empfangen-code-zeigen');
  expect(mitId('empfangen-code-zeigen').props.disabled).toBe(true);
  mockWallet = { ...mockWallet, address: ANDERE.adresse };
  await zeigen();
  await act(async () => nein(new Error('abgelehnt')));
  expect([mitId('empfangen-code-zeigen').props.disabled, !!mitId('empfangen-fehler')]).toEqual([false, false]);
  mockWallet = { ...mockWallet, address: ICH.adresse };
  await zeigen();
  expect(texte()).toContain('abgelehnt');
});

test('Ein Fehler ohne Text hat trotzdem einen Satz, ein Fehler der Bibliothek den seiner Art', async () => {
  for (const [e, grund] of [[new Error(''), 'node.qtArtUnbekannt'], [new QuantenSFehler('Ablage voll', 'geraet'), 'node.qtArtGeraet (Ablage voll)']] as const) {
    mockGeld = { ...mockGeld, entsperren: jest.fn(async () => { throw e; }) };
    await zeigen();
    await druecken('empfangen-code-zeigen');
    expect([mitId('empfangen-fehler').props.children].flat().join('')).toBe(`geld.fehler ${JSON.stringify({ grund })}`);
  }
});

test('Eine fremde Wallet (WalletConnect) und eine ohne Registrierung zeigen keinen Code', async () => {
  await eigeneStelleMerken(mockGeld.u.ablage, ICH.adresse, wege('11').wallet);
  mockWallet = { ...mockWallet, mode: 'walletconnect' };
  await zeigen();
  expect([code(), !!mitId('empfangen-nur-lokal')]).toEqual([undefined, true]);
  await druecken('empfangen-holen');
  expect((router.push as jest.Mock).mock.calls).toEqual([['/wallet-holen']]);
  mockWallet = { ...mockWallet, mode: 'local', balance: { is_human: false } };
  await zeigen();
  expect([code(), !!mitId('empfangen-kein-mensch')]).toEqual([undefined, true]);
});

test('Die Liste: vorlaeufig heisst nie erhalten; Ungepruefte stehen dabei; ist die Wallet gesperrt, sagt es die Seite', async () => {
  const v = (stand: 'erhalten' | 'unklar' | 'abgewiesen') => ({ vorlaeufig: { stand, grund: 'ende' as const, seit: 1 } });
  daten.set(EMPFANG, JSON.stringify([
    eintrag({ k: '01'.repeat(32) }),
    eintrag({ k: '02'.repeat(32), ...v('erhalten') }),
    eintrag({ k: '03'.repeat(32), ...v('abgewiesen') }),
    eintrag({ k: '04'.repeat(32), stand: 'erhalten' }),
    eintrag({ k: '05'.repeat(32), stand: 'unklar' }),
    eintrag({ k: '06'.repeat(32), stand: 'abgewiesen' }),
    eintrag({ k: '08'.repeat(32), ...v('unklar') }),
    eintrag({ k: '09'.repeat(32), versuche: 0 }), // nie angemeldet
  ]));
  const offen = [{ k: '01'.repeat(32), von: ANDERE.adresse }, { k: '07'.repeat(32), von: ANDERE.adresse }];
  mockGeld = { ...mockGeld, stand: { ...HINTERGRUND_LEER, offen, gesperrt: { empfang: 'wallet' } } };
  await zeigen();
  const zeilen = r.root.findAllByType(RN.Text).map((x: any) => x.props.children).filter((x: unknown) => typeof x === 'string' && x.startsWith('2,5 AEQ'));
  expect(zeilen).toEqual(['geld.ePruefen', 'geld.ePruefen', 'geld.eAbgewiesen', 'geld.eUnklar', 'geld.eErhalten', 'geld.ePruefen', 'geld.eVorlaeufig', 'geld.eLaeuft'].map((x) => `2,5 AEQ · ${x}`));
  expect(r.root.findAll((n: any) => n.props?.testID === 'empfangen-offen' && typeof n.type === 'string')).toHaveLength(1);
  await druecken('empfangen-entsperren');
  expect(mockGeld.entsperren).toHaveBeenCalledTimes(1);
});

test('Laesst sich die Ablage nicht lesen, steht es da, und nicht mehr, sobald es wieder geht', async () => {
  const { ablage } = mockGeld.u;
  mockGeld = { ...mockGeld, u: { ablage: { ...ablage, lesen: async () => { throw new Error('Ablage zu'); } } } };
  await zeigen();
  expect([code(), texte().includes('Ablage zu')]).toEqual([undefined, true]);
  mockGeld = { ...mockGeld, u: { ablage } };
  await zeigen();
  expect(mitId('empfangen-fehler')).toBeUndefined();
});

test('Ein Fehler des Laufs steht mit seinem Grund da', async () => {
  mockGeld = { ...mockGeld, stand: { ...HINTERGRUND_LEER, fehler: { empfang: { text: 'x'.repeat(500) } } } };
  await zeigen();
  expect([mitId('empfangen-fehler').props.children].flat().join('')).toBe(`geld.fehler ${JSON.stringify({ grund: 'x'.repeat(200) })}`);
});
