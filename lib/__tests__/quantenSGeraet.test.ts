/** lib/quantenSGeraet.ts: Was Bezahlen und Empfangen im echten Geraet vom Knoten und von der Wallet nehmen. Jede Antwort gilt als feindlich. */
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));
const mockBalance = jest.fn();
const mockKonto = jest.fn();
jest.mock('../api', () => ({ getBalance: (a: string) => mockBalance(a), getWirtschaftKonto: (a: string) => mockKonto(a) }));
const mockTresor = jest.fn();
jest.mock('../tresor', () => ({ tresorAdresseGelesen: (a: string) => mockTresor(a) }));
const mockEntsperrt = jest.fn();
const mockUnlock = jest.fn();
jest.mock('../wallet', () => ({ entsperrterSchluessel: () => mockEntsperrt(), unlockWallet: () => mockUnlock() }));
import { ethers } from 'ethers';
import { WalletGesperrt } from '../quantenSAutomatik';
import { deckungWege, zahlungWege } from '../quantenSGeraet';
import type { Umgebung } from '../quantenSInhaberin';

const W = '0x' + 'a'.repeat(40);
const API = 'https://knoten.test/api';
const k = new ethers.SigningKey('0x' + '11'.repeat(32));
const V = ethers.computeAddress(k.publicKey).toLowerCase();
const umgebung = (antwort: unknown, status = 200) => {
  const rufe: string[] = [];
  const fetchFn = (async (url: string) => {
    rufe.push(url);
    return { ok: status === 200, status, headers: { get: () => null }, text: async () => JSON.stringify(antwort) };
  }) as unknown as typeof fetch;
  return { rufe, u: { fetchFn, apiBasis: API } as unknown as Umgebung };
};
const wege = () => zahlungWege(umgebung({}).u);

beforeEach(() => jest.resetAllMocks());

test('Die Wallet wird nie entsperrt: gesperrt heisst WalletGesperrt, sonst der Schluessel im Speicher', async () => {
  mockEntsperrt.mockReturnValue(null);
  const w = wege();
  await expect(w.wallet.entsperren()).rejects.toThrow(WalletGesperrt);
  mockEntsperrt.mockReturnValue({ privateKey: '0x1' });
  await expect(w.wallet.entsperren()).resolves.toEqual({ privateKey: '0x1' });
  expect(mockUnlock).not.toHaveBeenCalled();
});

test.each([['5', null], [NaN, null], [Infinity, null], [undefined, null], [null, null], [0, 0], [1.5, 1.5]])('Guthaben %p vom Knoten heisst %p', async (balance, soll) => {
  mockBalance.mockResolvedValue({ balance });
  await expect(deckungWege().guthaben(W)).resolves.toBe(soll);
  const stand = wege().kontostand(W);
  if (soll === null) await expect(stand).rejects.toThrow('Guthaben nicht lesbar');
  else await expect(stand).resolves.toBe(soll * 1_000_000);
  expect(mockBalance).toHaveBeenCalledWith(W);
});

test.each([[true, true], [false, false], ['true', false], [1, false], [undefined, false]])('Ein Mensch ist nur, wen der Knoten eindeutig so nennt: is_human %p', async (is_human, soll) => {
  mockBalance.mockResolvedValue({ balance: 1, is_human });
  await expect(wege().istMensch(W)).resolves.toBe(soll);
});

test('Tresor und Konto fragt es fuer genau diese Adresse', async () => {
  mockTresor.mockResolvedValue('0xt');
  mockKonto.mockResolvedValue({ art: 'mensch' });
  await expect(deckungWege().tresor(W)).resolves.toBe('0xt');
  await expect(deckungWege().konto(W)).resolves.toEqual({ art: 'mensch' });
  expect([mockTresor.mock.calls, mockKonto.mock.calls]).toEqual([[[W]], [[W]]]);
});

test('Der Validator ist der des eigenen Knotens, an dessen eigener Adresse', async () => {
  const { u, rufe } = umgebung({ validator: V, schluessel: k.publicKey.slice(2), api: 'https://fremd.test/api' });
  await expect(zahlungWege(u).validatoren()).resolves.toEqual([{ adresse: V, api: API }]);
  expect(rufe).toEqual([`${API}/quanten-w/validator/schluessel`]);
  // Ein Schluessel, der nicht zur Adresse gehoert, oder kein Dienst: kein Validator.
  await expect(zahlungWege(umgebung({ validator: W, schluessel: k.publicKey.slice(2) }).u).validatoren()).rejects.toThrow('gehoert nicht');
  await expect(zahlungWege(umgebung({}, 404).u).validatoren()).rejects.toThrow('Validator-Dienst');
});
