/**
 * app/mitbestimmung.tsx: solange die Kette schlaeft, nur ansehen; nur ein
 * bestaetigter Mensch mit Wallet bekommt Knoepfe; neben jedem Abstimmknopf
 * steht "Deine Stimme ist oeffentlich"; eine Stimme wird unterschrieben und an
 * /mitbestimmung/stimme geschickt.
 */
import React from 'react';
const TestRenderer: any = require('react-test-renderer');
const { act } = TestRenderer;

const mockStand = jest.fn();
const mockPost = jest.fn();
let mockWallet: any = {};

jest.mock('expo-router', () => ({ router: { canGoBack: () => false, back: jest.fn(), replace: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: any) => children }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k, lang: 'de' }) }));
jest.mock('@/contexts/WalletContext', () => ({ useWallet: () => mockWallet }));
jest.mock('@/lib/signer', () => ({ withTimeout: (p: Promise<any>) => p }));
jest.mock('@/lib/api', () => ({
  getMitbestimmung: (...a: any[]) => mockStand(...a),
  postMitbestimmung: (...a: any[]) => mockPost(...a),
}));

import { ethers } from 'ethers';
import Mitbestimmung from '../../app/mitbestimmung';
const RN = require('react-native');

const ID = 'ab'.repeat(16);
const frage = {
  id: ID, von: '0x' + '1'.repeat(40), titel: 'Haltegebuehr senken?', text: '', art: 'janein', min: 0, max: 0, tage: 7,
  gestellt: 1, unterstuetzer: 10, beginn: 2, ende: 4_000_000_000, status: 'laufend', ergebnis: { ja: 1, nein: 0, enthaltung: 0, stimmen: 1 },
};

function walletMit(mensch: boolean) {
  const w = ethers.Wallet.createRandom();
  const signer = { address: w.address, kind: 'local', signMessage: jest.fn((m: string) => w.signMessage(m)) };
  return { address: w.address, signer, balance: { is_human: mensch } };
}

async function seite(aktivAb: number) {
  mockStand.mockReset();
  mockStand.mockResolvedValue({ aktiv_ab: aktivAb, schwelle: 10, fragen: [frage], gesamt: 1, seite: 0 });
  let r: any;
  await act(async () => { r = TestRenderer.create(<Mitbestimmung />); });
  await act(async () => {});
  return r;
}

const ids = (r: any) => r.root.findAll((n: any) => typeof n.props?.testID === 'string').map((n: any) => n.props.testID);

describe('Seite Mitbestimmen', () => {
  beforeEach(() => mockPost.mockReset());

  it('schlafend: Hinweis, keine Knoepfe', async () => {
    mockWallet = walletMit(true);
    const r = await seite(9223372036854775807);
    const t = ids(r);
    expect(t).toContain('mb-nicht-aktiv');
    expect(t).toContain('mb-frage-' + ID);
    expect(t.some((x: string) => x.startsWith('mb-wahl-'))).toBe(false);
    expect(t).not.toContain('mb-neu');
  });

  it('kein bestaetigter Mensch: keine Knoepfe', async () => {
    mockWallet = walletMit(false);
    const r = await seite(1);
    expect(ids(r).some((x: string) => x.startsWith('mb-wahl-') || x === 'mb-neu')).toBe(false);
  });

  it('Mensch: Hinweis "oeffentlich" neben den Knoepfen, Stimme wird unterschrieben und gesendet', async () => {
    mockWallet = walletMit(true);
    const r = await seite(1);
    const t = ids(r);
    expect(t).toContain('mb-oeffentlich-' + ID);
    expect(t).toContain('mb-neu');
    mockPost.mockResolvedValue({ ok: true, art: 'stimme', id: ID });
    const ja = r.root.find((n: any) => n.props?.testID === 'mb-wahl-ja-' + ID && n.props.onPress);
    await act(async () => { ja.props.onPress(); });
    await act(async () => {});
    expect(mockPost).toHaveBeenCalledTimes(1);
    const [pfad, k] = mockPost.mock.calls[0];
    expect(pfad).toBe('/mitbestimmung/stimme');
    expect(k).toMatchObject({ wallet: mockWallet.address.toLowerCase(), id: ID, wahl: 'ja' });
    expect(mockWallet.signer.signMessage.mock.calls[0][0]).toContain('Stimme (oeffentlich)');
    const texte = r.root.findAllByType(RN.Text).map((x: any) => [x.props.children].flat().join(''));
    expect(texte).toContain('mitbestimmung.abgestimmt');
  });
});
