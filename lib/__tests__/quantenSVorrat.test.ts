// Vorrat an Token fuer Zahlungen: was fehlt, wann nichts zu tun ist, und der Schalter.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { QuantenSFehler, adresseVon } from '../quantenS';
import { AUSGABE_NICHT_MEHR, BEENDETE_MAX, bestandAufraeumen, bestandLesen, tokenAufgeben, tokenBeginnen, tokenSchritt, tokenSichern, type ZahlToken } from '../quantenSZahlBestand';
import { VORRAT_REST, vorratAn, vorratFehlt, vorratNachfuellen, vorratSchalten } from '../quantenSVorrat';
import { REST_MIN } from '../quantenSZahlen';
import { JETZT, WALLET, zahlWelt, type ZahlWelt } from './hilfe/zahlWelt';

const ICH = adresseVon(WALLET);
const A = 1_000_000;
const SPAET = JETZT + VORRAT_REST + 1;
const t = (aeq: number, stand: ZahlToken['stand'] = 'bereit', laeuftAb = SPAET) => ({ deckung: aeq * A, stand, laeuftAb }) as ZahlToken;
const fehlt = (guthaben: number, ...liste: ZahlToken[]) => {
  const x = vorratFehlt(guthaben * A, liste, JETZT);
  return x === null ? null : x / A;
};

describe('was fehlt', () => {
  test('erst der kleine, dann der mittlere, dann der grosse; dann nichts', () => {
    expect(fehlt(996)).toBe(31);
    expect(fehlt(965, t(31))).toBe(124);
    expect(fehlt(841, t(31), t(124))).toBe(498);
    expect(fehlt(343, t(31), t(124), t(498))).toBeNull();
  });
  test('was unterwegs ist, zaehlt mit und ist noch im Guthaben', () => {
    expect(fehlt(996, t(31, 'vormerken'))).toBe(124);
    expect(fehlt(996, t(31, 'vormerken'), t(124, 'beauftragt'))).toBe(498);
    expect(fehlt(996, t(31, 'beantwortet'), t(124, 'eingereicht'), t(498, 'vormerken'))).toBeNull();
  });
  test('nie mehr, als frei ist', () => {
    expect(fehlt(100, t(900))).toBe(31);
    expect(fehlt(30, t(970))).toBeNull(); // 1/32 waere 31
    expect(fehlt(31, t(969))).toBe(31);
    expect(fehlt(60, t(500), t(400, 'vormerken'))).toBeNull();
  });
  test('nennt die Kette einen eingereichten schon, steht er nicht mehr im Guthaben', () => {
    const da = { ...t(400, 'eingereicht'), sagt: 'lebt' } as ZahlToken;
    expect([fehlt(60, t(500), da), fehlt(60, t(500), { ...da, sagt: 'fehlt' })]).toEqual([30, null]);
    expect(fehlt(965, { ...t(31, 'eingereicht'), sagt: 'lebt' } as ZahlToken)).toBe(124);
    // Kommt er in keinen Block mehr, geht sein Betrag nicht mehr ab.
    const alt = (vor: number) => ({ ...da, sagt: 'fehlt', zeit: JETZT - vor }) as ZahlToken;
    expect([fehlt(60, t(500), alt(AUSGABE_NICHT_MEHR)), fehlt(60, t(500), alt(AUSGABE_NICHT_MEHR + 1))]).toEqual([null, 17]);
  });
  test('ein Token gilt zwischen der Haelfte (ausschliesslich) und dem Doppelten', () => {
    // Zusammen 640: gesucht 20, 80, 320.
    expect(fehlt(630, t(10))).toBe(20);
    expect(fehlt(629, t(11))).toBe(80);
    expect(fehlt(600, t(40))).toBe(80);
    expect(fehlt(599, t(41))).toBe(20);
  });
  test('kleine Betraege: ganze AEQ, nie unter dem Mindestwert', () => {
    expect(fehlt(1.9)).toBeNull();
    expect(fehlt(2)).toBe(1);
    expect(fehlt(1, t(1))).toBeNull();
    expect(fehlt(9)).toBe(1);
    expect(fehlt(8, t(1))).toBe(4);
    expect(fehlt(0)).toBeNull();
  });
  test('kurz vor dem Ende zaehlt ein Token nicht mehr; eine Zahlung und beendete zaehlen nie', () => {
    expect(VORRAT_REST).toBeGreaterThan(REST_MIN);
    expect(fehlt(965, t(31, 'bereit', JETZT + VORRAT_REST))).toBe(31);
    expect(fehlt(965, t(31, 'vorgelegt'))).toBe(30);
    expect(fehlt(965, t(31, 'beendet'))).toBe(30);
  });
});

describe('nachfuellen', () => {
  const bereit = async (): Promise<ZahlWelt> => {
    const w = zahlWelt(1);
    w.guthaben = 996 * A;
    await vorratSchalten(w.u, ICH, true);
    return w;
  };
  const los = (w: ZahlWelt, wallet = ICH) => vorratNachfuellen(w.u, { ...w.w, validatoren: async () => w.f.validatoren }, wallet);

  test('je Aufruf ein Token, bis nichts mehr fehlt', async () => {
    const w = await bereit();
    expect([await los(w), await los(w), await los(w), await los(w)]).toEqual([true, true, true, false]);
    expect((await bestandLesen(w.u)).map((z) => [z.stand, z.deckung / A])).toEqual([['vormerken', 31], ['vormerken', 124], ['vormerken', 498]]);
  });

  test('ohne Schalter, fuer eine andere Wallet oder vor dem Stichtag: nichts', async () => {
    const ohne = zahlWelt(1);
    expect(await los(ohne)).toBe(false);
    const w = await bereit();
    expect(await los(w, '0x' + '12'.repeat(20))).toBe(false);
    expect(w.anfragen).toEqual([]);
    for (const ab of [null, JETZT + 1]) {
      w.zahlungAb = ab;
      expect(await los(w)).toBe(false);
    }
    await vorratSchalten(w.u, ICH, false);
    w.zahlungAb = JETZT;
    expect(await los(w)).toBe(false);
    expect(await bestandLesen(w.u)).toEqual([]);
    await vorratSchalten(w.u, ICH.toUpperCase().replace('0X', '0x'), true);
    expect([await vorratAn(w.u, ICH), await los(w)]).toEqual([true, true]);
  });

  test.each([NaN, Infinity, 1.5, '1000000000' as unknown as number])('unlesbares Guthaben (%p): nichts beginnen', async (guthaben) => {
    const w = await bereit();
    w.guthaben = guthaben;
    await expect(los(w)).rejects.toThrow('Guthaben der Wallet unlesbar');
    expect(await bestandLesen(w.u)).toEqual([]);
  });

  test('ohne Platz bei den Validatoren: nichts, auch wenn dort nur ein aufgegebener liegt', async () => {
    const w = await bereit();
    for (let i = 0; i < 3; i++) await tokenBeginnen(w.u, w.w, w.f);
    const { k } = await tokenBeginnen(w.u, w.w, w.f);
    expect(await los(w)).toBe(false);
    await tokenSchritt(w.u, w.w, k); // beauftragt
    await tokenAufgeben(w.u, k);
    expect([await los(w), (await bestandLesen(w.u)).length]).toEqual([false, 3]);
    // Das Aufraeumen vergisst ihn nicht.
    for (let i = 0; i <= BEENDETE_MAX; i++) await tokenSichern(w.u, { k: `7a61686c${String(i).padStart(56, '0')}`, stand: 'beendet', y: '', urteil: 'bezahlt' } as ZahlToken);
    await bestandAufraeumen(w.u);
    expect([(await bestandLesen(w.u)).length, await los(w)]).toEqual([3 + BEENDETE_MAX, false]);
    w.zeit += AUSGABE_NICHT_MEHR + 1;
    expect(await los(w)).toBe(true);
  });

  test('Token einer anderen Wallet zaehlen nicht mit', async () => {
    const w = await bereit();
    await los(w);
    const ANDERE = '98'.repeat(32);
    w.schluessel = ANDERE;
    await vorratSchalten(w.u, adresseVon(ANDERE), true);
    expect(await los(w, adresseVon(ANDERE))).toBe(true);
    expect((await bestandLesen(w.u)).map((z) => [z.ausgeber === ICH, z.deckung / A])).toEqual([[true, 31], [false, 31]]);
  });

  test('die Wallet wechselt, waehrend es laeuft: Es beginnt kein Token', async () => {
    const w = await bereit();
    w.schluessel = '98'.repeat(32);
    await expect(los(w)).rejects.toThrow('eine andere');
    expect(await bestandLesen(w.u)).toEqual([]);
  });

  test('Guthaben unlesbar: Fehler, kein Token', async () => {
    const w = await bereit();
    w.guthaben = NaN;
    await expect(los(w)).rejects.toThrow(QuantenSFehler);
    expect(await bestandLesen(w.u)).toEqual([]);
  });

  test('ohne Ablage: Der Schalter meldet es, statt still nichts zu tun', async () => {
    await expect(vorratSchalten({}, ICH, true)).rejects.toThrow('keine Ablage');
    expect(await vorratAn({}, ICH)).toBe(false);
  });
});
