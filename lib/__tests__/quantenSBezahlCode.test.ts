/** lib/quantenSBezahlCode.ts: Der Code kommt aus einem QR-Code oder der Zwischenablage. Er gilt als feindlich. */
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));
import { ethers } from 'ethers';
import { DECKUNG_MIN } from '../quantenSAusgeber';
import { WalletGesperrt } from '../quantenSAutomatik';
import { CODE_MAX, EIGENER_SCHLUESSEL, aeqGenau, betragLesen, codeLesen, codeText, eigeneStelle, eigeneStelleMerken } from '../quantenSBezahlCode';

const wallet = (n: number) => {
  const privat = '0x' + String(n).repeat(64).slice(0, 64);
  const pub = new ethers.SigningKey(privat).publicKey;
  return { privat, stelle: { adresse: ethers.computeAddress(pub).toLowerCase(), schluessel: pub.slice(2) } };
};
const [A, B] = [wallet(1), wallet(2)];
const speicher = () => {
  const daten = new Map<string, string>();
  return { daten, lesen: async (k: string) => daten.get(k) ?? null, schreiben: async (k: string, w: string) => void daten.set(k, w), loeschen: async (k: string) => void daten.delete(k) };
};

test('Hin und zurueck: mit und ohne Betrag, auch mit Leerraum darum', () => {
  expect(codeLesen(codeText({ an: A.stelle }))).toEqual({ an: A.stelle });
  expect(codeLesen(` ${codeText({ an: A.stelle, betrag: 2_500_000 })}\n`)).toEqual({ an: A.stelle, betrag: 2_500_000 });
  expect(codeText({ an: A.stelle, betrag: Number.MAX_SAFE_INTEGER }).length).toBeLessThan(CODE_MAX);
});

test('Ein Code mit falschem Schluessel oder unmoeglichem Betrag entsteht gar nicht erst', () => {
  expect(() => codeText({ an: { adresse: A.stelle.adresse, schluessel: B.stelle.schluessel } })).toThrow('gehoert nicht');
  for (const betrag of [0, -1, 1.5, NaN, DECKUNG_MIN - 1, Number.MAX_SAFE_INTEGER + 1]) expect(() => codeText({ an: A.stelle, betrag })).toThrow('Betrag');
});

test('Adresse und Schluessel gehoeren nicht zusammen: kein Code. Jedes einzelne geaenderte Zeichen faellt auf', () => {
  const gut = codeText({ an: A.stelle });
  const [, , adresse, schluessel] = gut.split(':');
  const fremd = codeText({ an: B.stelle }).split(':');
  expect(codeLesen(`aequitas-zahlung:1:${adresse}:${fremd[3]}`)).toBeNull();
  expect(codeLesen(`aequitas-zahlung:1:${fremd[2]}:${schluessel}`)).toBeNull();
  for (let i = 0; i < gut.length; i++) {
    const c = gut[i] === '3' ? '4' : '3';
    expect([i, codeLesen(gut.slice(0, i) + c + gut.slice(i + 1))]).toEqual([i, null]);
  }
});

test.each([
  ['nichts', ''],
  ['kein Text', { an: 1 }],
  ['null', null],
  ['nur eine Adresse', A.stelle.adresse],
  ['ein Link fuer eine gewoehnliche Ueberweisung', `ethereum:${A.stelle.adresse}@1926?value=1`],
  ['eine andere Fassung', codeText({ an: A.stelle }).replace(':1:', ':2:')],
  ['der lange Schluessel', `aequitas-zahlung:1:${A.stelle.adresse}:${A.stelle.schluessel}`],
  ['kein Punkt der Kurve', `aequitas-zahlung:1:${A.stelle.adresse}:02${'f'.repeat(64)}`],
  ['Betrag 0', codeText({ an: A.stelle }) + ':0'],
  ['Betrag unter dem Kleinsten', codeText({ an: A.stelle }) + ':' + (DECKUNG_MIN - 1)],
  ['Betrag mit Komma', codeText({ an: A.stelle }) + ':1.5'],
  ['Betrag mit Vorzeichen', codeText({ an: A.stelle }) + ':-1000000'],
  ['Betrag mit fuehrender Null', codeText({ an: A.stelle }) + ':01000000'],
  ['Betrag ohne Zahl', codeText({ an: A.stelle }) + ':'],
  ['Betrag, den eine Zahl nicht mehr genau fasst', codeText({ an: A.stelle }) + ':9999999999999999'],
  ['Betrag viel zu lang', codeText({ an: A.stelle }) + ':1' + '0'.repeat(16)],
  ['etwas dahinter', codeText({ an: A.stelle, betrag: DECKUNG_MIN }) + ':1'],
  ['eine zweite Zeile', codeText({ an: A.stelle }) + '\n' + codeText({ an: B.stelle })],
  ['sehr lang', ' '.repeat(CODE_MAX) + codeText({ an: A.stelle })],
])('Kein Code: %s', (_, roh) => {
  expect(codeLesen(roh)).toBeNull();
});

test('Der eigene Schluessel: einmal aus der entsperrten Wallet, danach ohne Abfrage; geheim ist daran nichts', async () => {
  const s = speicher();
  expect(await eigeneStelle(s, A.stelle.adresse)).toBeNull();
  const entsperren = jest.fn(async () => ({ privateKey: A.privat }));
  expect(await eigeneStelleMerken(s, A.stelle.adresse, { entsperren })).toEqual(A.stelle);
  expect(await eigeneStelle(s, ethers.getAddress(A.stelle.adresse))).toEqual(A.stelle);
  expect(entsperren).toHaveBeenCalledTimes(1);
  expect([...s.daten]).toEqual([[EIGENER_SCHLUESSEL, A.stelle.schluessel]]);
});

test('Nie ein fremder Schluessel: nicht nach einem Wechsel der Wallet, nicht beschaedigt, nicht aus einer anderen Wallet', async () => {
  const s = speicher();
  await s.schreiben(EIGENER_SCHLUESSEL, A.stelle.schluessel);
  expect(await eigeneStelle(s, B.stelle.adresse)).toBeNull();
  await s.schreiben(EIGENER_SCHLUESSEL, A.stelle.schluessel.slice(0, -1));
  expect(await eigeneStelle(s, A.stelle.adresse)).toBeNull();
  s.daten.clear();
  await expect(eigeneStelleMerken(s, A.stelle.adresse, { entsperren: async () => ({ privateKey: B.privat }) })).rejects.toThrow('gehoert nicht');
  await expect(eigeneStelleMerken(s, A.stelle.adresse, { entsperren: async () => { throw new WalletGesperrt(); } })).rejects.toThrow(WalletGesperrt);
  expect(s.daten.size).toBe(0);
});

test('Ein eingetippter Betrag wird genau gelesen und gezeigt, nie gerundet', () => {
  const gut: [string, number, string][] = [['1', 1_000_000, '1 AEQ'], [' 12,5 ', 12_500_000, '12.5 AEQ'], ['1.000001', 1_000_001, '1.000001 AEQ'], ['0100.10', 100_100_000, '100.1 AEQ'], ['999999999.999999', 999_999_999_999_999, '999999999.999999 AEQ']];
  for (const [text, mikro, zeigt] of gut) expect([betragLesen(text), aeqGenau(mikro)]).toEqual([mikro, zeigt]);
  for (const x of ['', ' ', '0', '0,999999', '1,0000001', '1.', '.5', '1,2,3', '1.000,5', '1e3', '+1', '-1', '١', '1 0', '1000000000', 'NaN', '9'.repeat(400)]) expect([x, betragLesen(x)]).toEqual([x, null]);
  // Jeder gelesene Betrag passt in den Code und kommt genauso wieder heraus.
  for (const [, mikro] of gut) expect(codeLesen(codeText({ an: A.stelle, betrag: mikro }))).toEqual({ an: A.stelle, betrag: mikro });
});
