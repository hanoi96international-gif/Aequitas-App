// Eine Runde des Laufs fuer den Vorrat: Token vorbereiten, Zahlungen weiterfuehren,
// Gescheitertes und Altes aufraeumen, gesperrte Wallet, Fehler eines Tokens.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { WalletGesperrt } from '../quantenSAutomatik';
import { AUSGABE_NICHT_MEHR, BEENDETE_MAX, FEST, bestandAufraeumen, bestandLesen, tokenBeginnen, tokenSichern, type ZahlToken } from '../quantenSZahlBestand';
import { vorratRunde, zahlungenRunde, type VorratLauf } from '../quantenSZahlLauf';
import { vorratSchalten, type VorratWege } from '../quantenSVorrat';
import { zahlenBeginnen, type ZahlSchritt } from '../quantenSZahlen';
import { adresseVon } from '../quantenS';
import { DECKUNG, WALLET, zahlWelt, type ZahlWelt } from './hilfe/zahlWelt';

const LADEN = '0x' + 'ab'.repeat(20);
const staende = async (w: ZahlWelt) => (await bestandLesen(w.u)).map((z) => z.stand);
const wege = (w: ZahlWelt): VorratWege => ({ ...w.w, validatoren: async () => w.f.validatoren });
const ICH = adresseVon(WALLET);
const vorrat = (w: ZahlWelt, wallet = ICH) => vorratRunde(w.u, wege(w), wallet);
const zahlungen = (w: ZahlWelt, wallet = ICH) => zahlungenRunde(w.u, wege(w), wallet);
/** Zwei Runden: einreichen, und wenn der Knoten den Token lange genug nennt, ist er bereit. */
async function vorbereiten(w: ZahlWelt, wallet = ICH): Promise<VorratLauf> {
  await vorrat(w, wallet);
  w.zeit += FEST + 1;
  return vorrat(w, wallet);
}

test('aus einer fertigen Messung wird ein bereiter Token, danach ist Ruhe', async () => {
  const w = zahlWelt(1);
  w.gemessen = () => false;
  await tokenBeginnen(w.u, w.w, w.f);
  expect(await vorrat(w)).toEqual({ gescheitert: [], mehr: true });
  w.gemessen = () => true;
  expect([await vorrat(w), await staende(w)]).toEqual([{ gescheitert: [], mehr: true }, ['eingereicht']]);
  w.zeit += FEST + 1;
  expect([await vorrat(w), await staende(w)]).toEqual([{ gescheitert: [], mehr: false }, ['bereit']]);
  const vorher = w.anfragen.length;
  expect([await vorrat(w), await zahlungen(w)]).toEqual([{ gescheitert: [], mehr: false }, []]);
  expect(w.anfragen).toHaveLength(vorher);
});

/** Ein bereiter Token, mit dem gerade bezahlt wird. */
async function zahlend(v = 1): Promise<ZahlWelt & { k: string }> {
  const w = zahlWelt(v);
  const { k } = await tokenBeginnen(w.u, w.w, w.f);
  await vorbereiten(w);
  await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: DECKUNG });
  return Object.assign(w, { k });
}

test('eine Zahlung laeuft in ihrer eigenen Runde zu Ende, bis das Urteil steht; danach steht sie nicht mehr darin', async () => {
  const w = await zahlend();
  const gemeldet: ZahlSchritt[][] = [];
  for (let i = 0; i < 3; i++) await zahlungenRunde(w.u, wege(w), ICH, (l) => gemeldet.push(l));
  w.zeit += FEST + 1;
  for (let i = 0; i < 2; i++) await zahlungenRunde(w.u, wege(w), ICH, (l) => gemeldet.push(l));
  expect(gemeldet.map((l) => l.map((z) => [z.token.k === w.k, z.lage]))).toEqual([[[true, 'ohne_vorlage']], [[true, 'offengelegt']], [[true, 'bezahlt']], [[true, 'bezahlt']], []]);
  expect(gemeldet.slice(2, 4).map((l) => l[0].weiter)).toEqual(['warten', 'fertig']);
  expect(w.gebucht).toEqual({ [LADEN]: DECKUNG });
});

test('zwei Zahlungen: Haengt eine, geht die andere weiter; der Fehler kommt am Ende', async () => {
  const w = await zahlend();
  const { k } = await tokenBeginnen(w.u, w.w, w.f);
  await vorbereiten(w);
  await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: DECKUNG - 1 });
  w.stoeren = (_, url) => (url.endsWith(`/note?k=${w.k}`) ? 'davor' : null);
  const gemeldet: ZahlSchritt[][] = [];
  for (let i = 0; i < 3; i++) await expect(zahlungenRunde(w.u, wege(w), ICH, (l) => gemeldet.push(l))).rejects.toThrow('Netz');
  expect(gemeldet.map((l) => l.map((z) => [z.token.k === k, z.lage]))).toEqual([[[true, 'ohne_vorlage']], [[true, 'offengelegt']], [[true, 'bezahlt']]]);
});

test('zwei Token: Haengt einer, geht der andere weiter; der Fehler kommt am Ende', async () => {
  const w = zahlWelt(1);
  const { k } = await tokenBeginnen(w.u, w.w, w.f);
  await tokenBeginnen(w.u, w.w, w.f);
  let erste = true;
  w.stoeren = (_, url) => {
    if (!erste || !url.endsWith('/vormerken')) return null;
    erste = false;
    return 'davor';
  };
  const gemeldet: VorratLauf[] = [];
  await expect(vorratRunde(w.u, wege(w), ICH, (l) => gemeldet.push(l))).rejects.toThrow('Vormerken: Netz');
  expect(gemeldet).toEqual([{ gescheitert: [], mehr: true }]);
  expect((await bestandLesen(w.u)).map((z) => [z.k === k, z.stand])).toEqual([[true, 'vormerken'], [false, 'eingereicht']]);
});

test('gesperrte Wallet: Offenlegen braucht sie nicht; vorlegen und vorbereiten warten auf sie', async () => {
  const w = await zahlend();
  w.gesperrt = true;
  await expect(zahlungen(w)).rejects.toThrow(WalletGesperrt);
  w.gesperrt = false;
  await zahlungen(w); // die Vorlage steht auf der Kette
  await tokenBeginnen(w.u, w.w, w.f);
  w.gesperrt = true;
  await zahlungen(w);
  expect(await zahlungen(w)).toMatchObject([{ lage: 'bezahlt' }]);
  await expect(vorrat(w)).rejects.toThrow(WalletGesperrt);
  expect((await staende(w)).sort()).toEqual(['beendet', 'vormerken']);
});

test('die Sperre geht vor einem anderen Fehler', async () => {
  const w = zahlWelt(1);
  await tokenBeginnen(w.u, w.w, w.f);
  await tokenBeginnen(w.u, w.w, w.f);
  let erste = true;
  w.stoeren = (_, url) => {
    if (!url.endsWith('/vormerken') || !erste) return null;
    erste = false;
    w.gesperrt = true;
    return 'davor';
  };
  await expect(vorrat(w)).rejects.toThrow(WalletGesperrt);
});

test('ein gescheiterter Token wird aufgegeben und genannt, gebunden ist nichts', async () => {
  const w = zahlWelt(1);
  const { k } = await tokenBeginnen(w.u, w.w, w.f);
  w.fehlerProzent = 6;
  const e = await vorrat(w);
  expect(e).toMatchObject({ gescheitert: [{ k }], mehr: false });
  expect(e.gescheitert[0].grund).not.toBe('');
  expect([await staende(w), w.ausgaben, [...w.u.ablage.daten.keys()].filter((x) => x.includes('antwort'))]).toEqual([[], [], []]);
});

describe('Andere Wallet', () => {
  const ANDERE = adresseVon('98'.repeat(32));
  test('ihre Token bleiben liegen, eine laufende Zahlung geht ohne ihren Schluessel zu Ende', async () => {
    const w = await zahlend();
    await zahlungen(w);
    await tokenBeginnen(w.u, w.w, w.f);
    w.schluessel = '98'.repeat(32);
    const vorher = w.anfragen.length;
    expect(await zahlungen(w, ANDERE)).toMatchObject([{ lage: 'offengelegt' }]);
    expect(await zahlungen(w, ANDERE)).toMatchObject([{ lage: 'bezahlt' }]);
    expect(await vorrat(w, ANDERE)).toEqual({ gescheitert: [], mehr: false });
    expect(w.anfragen.slice(vorher).filter((x) => x.includes('vormerken'))).toEqual([]);
    // Zurueck in der ersten: Der begonnene Token geht weiter.
    w.schluessel = WALLET;
    await vorbereiten(w);
    expect((await staende(w)).sort()).toEqual(['beendet', 'bereit']);
  });

  test('noch nicht vorgelegt: Sie wartet auf ihre Wallet, ohne Fehler; andere Fehler kommen durch', async () => {
    const w = await zahlend();
    w.schluessel = '98'.repeat(32);
    expect(await zahlungen(w, ANDERE)).toEqual([]);
    await expect(zahlungen(w)).rejects.toThrow('nicht die, mit der');
    w.gesperrt = true;
    expect(await zahlungen(w, ANDERE)).toEqual([]);
    await expect(zahlungen(w, ICH.toUpperCase().replace('0X', '0x'))).rejects.toThrow(WalletGesperrt);
    w.stoeren = (_, url) => (url.includes('/note?') ? 'davor' : null);
    await expect(zahlungen(w, ANDERE)).rejects.toThrow('Netz');
    expect(w.vorlagen).toEqual([]);
  });
});

test('der Vorrat fuellt sich Runde um Runde, und nach einer Zahlung wieder', async () => {
  const w = zahlWelt(1);
  // Die Kette nimmt die Deckung vom Guthaben und schreibt das Wechselgeld gut.
  w.w.kontostand = async () => 996_000_000 - w.ausgaben.reduce((s, a) => s + a.quanten_w.deckung, 0) + (w.gebucht[ICH] ?? 0);
  await vorratSchalten(w.u, ICH, true);
  let runden = 0;
  while ((await vorrat(w)).mehr) {
    if (++runden > 6) throw new Error('kein Ende');
    w.zeit += FEST + 1;
  }
  expect((await bestandLesen(w.u)).map((z) => [z.stand, z.deckung])).toEqual([['bereit', 31_000_000], ['bereit', 124_000_000], ['bereit', 498_000_000]]);
  const z = await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: 5_000_000 });
  expect(z.deckung).toBe(31_000_000);
  for (let i = 0; i < 3; i++) await zahlungen(w);
  expect(w.gebucht).toEqual({ [LADEN]: 5_000_000, [ICH]: 26_000_000 });
  for (let i = 0; i < 2; i++) await vorbereiten(w);
  expect((await bestandLesen(w.u)).filter((x) => x.stand === 'bereit').map((x) => x.deckung).sort((a, b) => a - b)).toEqual([30_000_000, 124_000_000, 498_000_000]);
});

describe('Aufraeumen', () => {
  const alt = (i: number): ZahlToken => ({ k: `7a61686c${String(i).padStart(56, '0')}`, stand: 'beendet', y: '', urteil: 'bezahlt' }) as ZahlToken;
  test('ein abgelaufener bereiter Token wird beendet, wenn die Kette es sagt, und nur dann', async () => {
    const w = zahlWelt(1);
    const { k } = await tokenBeginnen(w.u, w.w, w.f);
    await vorbereiten(w);
    const { laeuftAb } = (await bestandLesen(w.u))[0];
    const lebt = w.kette.get(k)!;
    w.kette.set(k, { k, tot: true, urteil: 'abgelaufen' });
    w.zeit = laeuftAb!; // noch nicht vorbei: Die Kette wird nicht gefragt
    await bestandAufraeumen(w.u);
    expect(await staende(w)).toEqual(['bereit']);
    w.zeit += 1;
    w.kette.set(k, lebt);
    await bestandAufraeumen(w.u);
    w.kette.delete(k);
    await bestandAufraeumen(w.u);
    expect(await staende(w)).toEqual(['bereit']);
    w.kette.set(k, { k, tot: true, urteil: 'abgelaufen' });
    await bestandAufraeumen(w.u);
    const [z] = await bestandLesen(w.u);
    expect(z).toMatchObject({ stand: 'beendet', urteil: 'abgelaufen', y: '', ausgeber: adresseVon(WALLET) });
    expect(z.x).toBeUndefined();
  });

  test('hat die Kette sein Ende schon vergessen, wird er beendet, sobald das sicher ist', async () => {
    const w = zahlWelt(1);
    const { k } = await tokenBeginnen(w.u, w.w, w.f);
    await vorbereiten(w);
    const { laeuftAb } = (await bestandLesen(w.u))[0];
    w.kette.delete(k);
    w.zeit = laeuftAb! + AUSGABE_NICHT_MEHR;
    await bestandAufraeumen(w.u);
    w.zeit += 1;
    w.rueckstand = 1; // dem Knoten fehlt noch ein Block
    await bestandAufraeumen(w.u);
    expect(await staende(w)).toEqual(['bereit']);
    w.rueckstand = 0;
    await bestandAufraeumen(w.u);
    expect(await bestandLesen(w.u)).toMatchObject([{ stand: 'beendet', urteil: 'abgelaufen', y: '' }]);
  });

  test(`von den beendeten bleiben die neuesten ${BEENDETE_MAX}, alles andere bleibt`, async () => {
    const w = zahlWelt(1);
    const { k } = await tokenBeginnen(w.u, w.w, w.f);
    for (let i = 0; i < BEENDETE_MAX; i++) await tokenSichern(w.u, alt(i));
    const schreiben = w.schreibzahl;
    await bestandAufraeumen(w.u);
    expect([(await bestandLesen(w.u)).length, w.schreibzahl]).toEqual([BEENDETE_MAX + 1, schreiben]);
    for (let i = BEENDETE_MAX; i < BEENDETE_MAX + 3; i++) await tokenSichern(w.u, alt(i));
    await bestandAufraeumen(w.u);
    const rest = Array.from({ length: BEENDETE_MAX }, (_, i) => alt(i + 3).k);
    expect((await bestandLesen(w.u)).map((z) => z.k)).toEqual([k, ...rest]);
    // Der aelteste Token geht als letzter zu Ende: Er ist der neueste im Verlauf.
    await tokenSichern(w.u, { ...alt(0), k });
    await vorrat(w);
    expect((await bestandLesen(w.u)).map((z) => z.k)).toEqual([...rest.slice(1), k]);
  });
});
