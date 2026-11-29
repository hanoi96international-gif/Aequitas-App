/**
 * components/Kasse.tsx: Betrag anfordern fuer jede Adresse (Unternehmen und eigenes
 * Menschenkonto im Wallet). Der Code ist ein EIP-681-Link auf die Adresse mit dem
 * Betrag in wei und der Chain-ID, die der Knoten meldet. Ohne gueltigen Betrag oder
 * ohne Aequitas-Chain-ID entsteht KEIN Code; ein Eingang zaehlt nur, wenn er nach
 * dem Anzeigen kam und genau den Betrag hat.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

jest.mock('react-native-qrcode-svg', () => (p: any) => require('react').createElement('QR', p));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k, lang: 'de' }) }));
const mockVerlauf = jest.fn();
jest.mock('@/lib/api', () => ({
  getVerlauf: (...a: any[]) => mockVerlauf(...a),
  getWirtschaftKonto: async () => ({ art: 'mensch' }),
}));
const mockChainId = jest.fn();
jest.mock('@/lib/ketteLive', () => ({ signierChainId: () => mockChainId() }));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));

import { Kasse } from '@/components/Kasse';

const ADRESSE = '0x' + 'ab'.repeat(20);

function texte(r: any): string {
  return r.root.findAll((n: any) => typeof n.children?.[0] === 'string').map((n: any) => n.children.join('')).join('|');
}

async function aufbauen() {
  const fehler: string[] = [];
  let r: any;
  await act(async () => {
    r = TestRenderer.create(<Kasse adresse={ADRESSE} setFehler={(s: string) => fehler.push(s)} />);
  });
  return { r, fehler };
}

async function betragUndZeigen(r: any, betrag: string) {
  const eingabe = r.root.findByType(require('react-native').TextInput);
  await act(async () => eingabe.props.onChangeText(betrag));
  const knopf = r.root.findAll((n: any) => n.props?.onPress && n.props.activeOpacity === 0.85)[0];
  await act(async () => knopf.props.onPress());
}

beforeEach(() => {
  jest.useFakeTimers();
  mockVerlauf.mockReset();
  mockVerlauf.mockResolvedValue({ adresse: ADRESSE, eintraege: [] });
  mockChainId.mockReset();
  mockChainId.mockResolvedValue(19260930);
});
afterEach(() => jest.useRealTimers());

test('Gutfall: Code mit Adresse, Chain-ID und Betrag in wei', async () => {
  const { r, fehler } = await aufbauen();
  await betragUndZeigen(r, '12,5');
  const qr = r.root.findByType('QR');
  expect(qr.props.value).toBe(`ethereum:${require('ethers').ethers.getAddress(ADRESSE)}@19260930?value=12500000000000000000`);
  expect(fehler.filter(Boolean)).toEqual([]);
});

test('Missbrauch: Betrag 0, leer oder unsinnig ergibt keinen Code', async () => {
  for (const b of ['0', '', '0,0', '.']) {
    const { r, fehler } = await aufbauen();
    await betragUndZeigen(r, b);
    expect(r.root.findAllByType('QR')).toHaveLength(0);
    expect(fehler).toContain('firma.betragUngueltig');
  }
});

test('Missbrauch: Eingabe filtert alles ausser Ziffern, Punkt und Komma', async () => {
  const { r } = await aufbauen();
  const eingabe = r.root.findByType(require('react-native').TextInput);
  await act(async () => eingabe.props.onChangeText('-5e3 AEQ'));
  expect(r.root.findByType(require('react-native').TextInput).props.value).toBe('53');
});

test('Missbrauch: fremde Chain-ID vom Knoten ergibt keinen Code', async () => {
  mockChainId.mockResolvedValue(1);
  const { r, fehler } = await aufbauen();
  await betragUndZeigen(r, '5');
  expect(r.root.findAllByType('QR')).toHaveLength(0);
  expect(fehler.some((f) => f === 'firma.betragUngueltig')).toBe(true);
});

test('Fehler: Knoten nennt keine Chain-ID -> kein Code, Fehler sichtbar', async () => {
  mockChainId.mockRejectedValue(new Error('nicht erreichbar'));
  const { r, fehler } = await aufbauen();
  await betragUndZeigen(r, '5');
  expect(r.root.findAllByType('QR')).toHaveLength(0);
  expect(fehler.some((f) => f.startsWith('firma.fehler'))).toBe(true);
});

test('Eingang: nur passender Betrag nach dem Anzeigen zaehlt als bezahlt', async () => {
  const { r } = await aufbauen();
  await betragUndZeigen(r, '7');
  const seit = Math.floor(Date.now() / 1000);
  // alter Eingang mit gleichem Betrag und neuer mit falschem Betrag: kein "bezahlt"
  mockVerlauf.mockResolvedValue({
    adresse: ADRESSE,
    eintraege: [
      { zeit: seit - 3600, betrag: 7, richtung: 'ein', gegenpartei: '0x1', tx_hash: 'alt' },
      { zeit: seit + 1, betrag: 6.99, richtung: 'ein', gegenpartei: '0x2', tx_hash: 'falsch' },
    ],
  });
  await act(async () => { jest.advanceTimersByTime(3100); });
  expect(texte(r)).not.toContain('firma.bezahlt');
  expect(r.root.findAllByType('QR')).toHaveLength(1);
  // jetzt der richtige Eingang
  mockVerlauf.mockResolvedValue({
    adresse: ADRESSE,
    eintraege: [{ zeit: seit + 2, betrag: 7, richtung: 'ein', gegenpartei: '0x3', tx_hash: 'richtig' }],
  });
  await act(async () => { jest.advanceTimersByTime(3100); });
  expect(texte(r)).toContain('firma.bezahlt');
  expect(r.root.findAllByType('QR')).toHaveLength(0);
});

test('Grenze: nach WARTEN_MS wird nicht mehr abgefragt', async () => {
  const { r } = await aufbauen();
  await betragUndZeigen(r, '7');
  const vorher = mockVerlauf.mock.calls.length;
  await act(async () => { jest.advanceTimersByTime(5 * 60_000 + 10_000); });
  const nachGrenze = mockVerlauf.mock.calls.length;
  await act(async () => { jest.advanceTimersByTime(60_000); });
  expect(mockVerlauf.mock.calls.length).toBe(nachGrenze);
  expect(nachGrenze).toBeGreaterThan(vorher);
  expect(nachGrenze - vorher).toBeLessThanOrEqual(5 * 20 + 2); // alle 3 s, hoechstens 5 min
  await act(async () => r.unmount());
});
