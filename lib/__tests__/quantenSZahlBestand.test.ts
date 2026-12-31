// QK3/QA2: Token fuer Zahlungen holen und im Geraet verwahren, Ende zu Ende gegen einen
// nachgebauten Dienst und eine nachgebaute Kette (hilfe/zahlWelt.ts). Dazu: Abbruch an
// jeder Anfrage und an jedem Schreibvorgang, und die Angriffe.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { AblageVerloren, geheimAblage } from '../geheimAblage';
import { QuantenSFehler, adresseVon, bestuende } from '../quantenS';
import {
  ANTWORTEN_MAX, ANTWORT_MAX, AUSGABE_NICHT_MEHR, BESTAND_MAX, FEST, FremdeVorlage, OFFEN_MAX, TokenGescheitert, bestandLesen, bestandVerwerfen, tokenAufKette, tokenAufgeben, tokenBeginnen, tokenMessung,
  tokenSchritt, tokenSichern, type TokenStand, type ZahlToken,
} from '../quantenSZahlBestand';
import { drbg } from '../quantenSPraepTresor';
import { zahlungK } from '../quantenSVorlage';
import { DECKUNG, JETZT, VAL, WALLET, zahlWelt, type ZahlWelt } from './hilfe/zahlWelt';

const artVon = async (p: Promise<unknown>): Promise<string | undefined> => p.then(() => 'kein Fehler', (e) => (e instanceof TokenGescheitert ? 'gescheitert' : e instanceof QuantenSFehler ? e.art : `fremd: ${e}`));

/** Die Fristen, an denen Geld haengt, als Zahlen: aus quanten_s_zahlung.go (quantenSZahlungBehalten) und UMSTELLUNG.md 3.4. */
test('Fristen', () => expect([AUSGABE_NICHT_MEHR, FEST]).toEqual([7620, 600]));

/** Schritte bis bereit; ein Fehler zaehlt wie ein Neustart der App (hoechstens `erlaubt`). Eingereicht vergeht jedes Mal die Zeit, die der Knoten dasselbe sagen muss. */
async function durch(w: ZahlWelt, erlaubt = 0): Promise<ZahlToken> {
  let fehler = 0;
  for (let i = 0; i < 40; i++) {
    try {
      const k = (await bestandLesen(w.u))[0]?.k ?? (await tokenBeginnen(w.u, w.w, w.f)).k;
      const e = await tokenSchritt(w.u, w.w, k);
      if (e.weiter === 'fertig') return e.token;
      if (e.token.stand === 'eingereicht') w.zeit += FEST + 1;
    } catch (e) {
      if (++fehler > erlaubt) throw e;
    }
  }
  throw new Error('kein Ende');
}
async function bis(w: ZahlWelt, stand: TokenStand): Promise<ZahlToken> {
  let z = (await bestandLesen(w.u))[0] ?? (await tokenBeginnen(w.u, w.w, w.f));
  for (let i = 0; i < 6 && z.stand !== stand; i++) z = (await tokenSchritt(w.u, w.w, z.k)).token;
  expect(z.stand).toBe(stand);
  return z;
}
/** Eingereicht, der Token lebt, aber die Antwort darauf ging verloren. */
async function ohneAntwort(w: ZahlWelt): Promise<string> {
  const { k } = await bis(w, 'beantwortet');
  w.stoeren = (_, url) => (url.endsWith('s_ausgeben') ? 'danach' : null);
  expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('netz');
  w.stoeren = () => null;
  expect([w.kette.has(k), (await bestandLesen(w.u))[0].stand]).toEqual([true, 'eingereicht']);
  return k;
}
/** Was der Knoten zu einem K sagt, aendern. */
const note = (aendern: (o: any) => unknown): ZahlWelt['stoeren'] => (_, url) => (url.includes('/note?') ? aendern : null);
const alleWerte = (w: ZahlWelt): string => [...w.u.ablage.daten.values(), ...w.u.speicher.daten.values()].join('\n');
const reste = (w: ZahlWelt): string[] => [...w.u.ablage.daten.keys()].filter((k) => k.includes('.antwort.'));

/** Genau ein Token auf der Kette, genau wie gewuenscht, und bereit im Geraet; keine Antwort bleibt liegen. */
async function genauEiner(w: ZahlWelt, [n, t] = [1760, 3]): Promise<ZahlToken> {
  expect(w.ausgaben).toHaveLength(1);
  const [z, ...mehr] = await bestandLesen(w.u);
  expect(mehr).toEqual([]);
  expect(z).toMatchObject({ stand: 'bereit', k: w.ausgaben[0].quanten_w.k, ausgeber: adresseVon(WALLET), deckung: DECKUNG, n, t, tol: 2 });
  expect(z.k).toBe(zahlungK(z.ausgeber, z.kZufall));
  expect(reste(w)).toEqual([]);
  const { y, x } = tokenMessung(z);
  expect([y.length, x.length]).toEqual([n, n]);
  return z;
}

describe('Ablauf', () => {
  test('wartet auf alle Messungen, dann laeuft es durch', async () => {
    const w = zahlWelt();
    w.gemessen = (x) => x !== 3;
    const { k } = await tokenBeginnen(w.u, w.w, w.f);
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten', offen: 1, token: { stand: 'vormerken' } });
    expect(w.messungen).toBe(0);
    w.gemessen = () => true;
    w.zeit += 7200; // die Stunde der Ausgabe beginnt erst, wenn alle gemessen haben
    const staende: string[] = [];
    for (let e = await tokenSchritt(w.u, w.w, k); ; e = await tokenSchritt(w.u, w.w, k)) {
      staende.push(`${e.token.stand}:${e.weiter}`);
      if (e.weiter === 'fertig') break;
      if (e.token.stand === 'eingereicht') w.zeit += FEST + 1;
    }
    expect(staende).toEqual(['beauftragt:sofort', 'beantwortet:sofort', 'eingereicht:warten', 'bereit:fertig']);
    const z = await genauEiner(w);
    expect(z.laeuftAb).toBe(JETZT + 7200 + 90 * 86400);
    expect(w.messungen).toBe(4);
    // Noch ein Schritt aendert nichts und fragt niemanden.
    const vorher = w.anfragen.length;
    expect(await tokenSchritt(w.u, w.w, k)).toEqual({ token: z, weiter: 'fertig' });
    expect(w.anfragen).toHaveLength(vorher);
  });

  test('ein Validator allein', async () => {
    const w = zahlWelt(1);
    const z = await durch(w);
    expect(z).toMatchObject({ n: 552, t: 1 });
  });

  test('mehrere Token nebeneinander, jeder mit eigenem K, y und x', async () => {
    const w = zahlWelt(1);
    const alle: ZahlToken[] = [];
    for (let i = 0; i < 3; i++) alle.push(await tokenBeginnen(w.u, w.w, { ...w.f, deckung: DECKUNG + i }));
    for (let r = 0; r < 5; r++) {
      if (r === 4) w.zeit += FEST + 1;
      await Promise.all(alle.map((z) => tokenSchritt(w.u, w.w, z.k)));
    }
    const da = await bestandLesen(w.u);
    expect(da.map((z) => [z.stand, z.deckung])).toEqual([['bereit', DECKUNG], ['bereit', DECKUNG + 1], ['bereit', DECKUNG + 2]]);
    for (const feld of ['k', 'kZufall', 'y', 'x'] as const) expect(new Set(da.map((z) => z[feld])).size).toBe(3);
  });
});

describe('Abbrueche', () => {
  test('an jeder Anfrage, davor und danach: am Ende genau ein Token', async () => {
    const glatt = zahlWelt(2);
    const { n, t } = await durch(glatt);
    expect(glatt.anfragen.length).toBeGreaterThan(12);
    for (const wo of ['davor', 'danach'] as const) {
      for (let nr = 1; nr <= glatt.anfragen.length; nr++) {
        const w = zahlWelt(2);
        w.stoeren = (i) => (i === nr ? wo : null);
        await durch(w, 1);
        await genauEiner(w, [n, t]);
        expect(w.messungen).toBe(2);
      }
    }
  });

  test('an jedem Schreiben und Loeschen: am Ende genau ein Token', async () => {
    const glatt = zahlWelt(1);
    await durch(glatt);
    expect([glatt.schreibzahl > 8, glatt.loeschzahl]).toEqual([true, 2]);
    for (const danach of [false, true]) {
      for (let nr = 1; nr <= glatt.schreibzahl; nr++) {
        const w = zahlWelt(1);
        w.schreibfehler = nr;
        w.schreibenDanach = danach;
        await durch(w, 1);
        expect(w.ausgaben).toHaveLength(1);
        expect(await bestandLesen(w.u)).toHaveLength(1);
        expect(reste(w)).toEqual([]);
      }
    }
    for (let nr = 1; nr <= glatt.loeschzahl; nr++) {
      const w = zahlWelt(1);
      w.loeschfehler = nr;
      await durch(w, 1);
      expect(w.ausgaben).toHaveLength(1);
      expect(reste(w)).toEqual([]);
    }
  });

  test('gesperrte Wallet: nichts verloren', async () => {
    const w = zahlWelt();
    await bis(w, 'beauftragt');
    w.gesperrt = true;
    const { k } = (await bestandLesen(w.u))[0];
    await expect(tokenSchritt(w.u, w.w, k)).rejects.toThrow();
    w.gesperrt = false;
    await durch(w);
    await genauEiner(w);
  });
});

describe('Vor dem Beginn', () => {
  test('was Dienst oder Kette abwiesen, faengt gar nicht an', async () => {
    const faelle: [string, (w: ZahlWelt) => void, string][] = [
      ['Betrag zu klein', (w) => { w.f.deckung = 999_999; }, 'eingabe'],
      ['Betrag gebrochen', (w) => { w.f.deckung = 3_000_000.5; }, 'eingabe'],
      ['keine Validatoren', (w) => { w.f.validatoren = []; }, 'eingabe'],
      ['Schwelle zu hoch', (w) => { w.f.t = 5; }, 'eingabe'],
      ['sechs Validatoren', (w) => { w.f.validatoren = Array.from({ length: 6 }, (_, i) => ({ adresse: adresseVon(`7${i}`.repeat(32)), api: `https://v${i}.test/api` })); }, 'eingabe'],
      ['Validator doppelt', (w) => { w.f.validatoren[1].adresse = w.f.validatoren[0].adresse; }, 'eingabe'],
      ['zwei Validatoren, eine Schnittstelle', (w) => { w.f.validatoren[1].api = w.f.validatoren[0].api.toUpperCase().replace('HTTPS', 'https').replace('/API', ':443/api'); }, 'eingabe'],
      ['Validator ohne Adresse', (w) => { w.f.validatoren[1].adresse = '0x12'; }, 'eingabe'],
      ['Validator ohne https', (w) => { w.f.validatoren[1].api = 'http://v2.test/api'; }, 'eingabe'],
      ['kein Stichtag', (w) => { w.zahlungAb = null; }, 'kette'],
      ['vor dem Stichtag', (w) => { w.zahlungAb = JETZT + 1; }, 'kette'],
      ['kein Mensch', (w) => { w.mensch = false; }, 'kette'],
      ['zu wenig Guthaben', (w) => { w.guthaben = DECKUNG - 1; }, 'kette'],
      ['Guthaben unlesbar', (w) => { w.guthaben = NaN; }, 'kette'],
      ['eigene Wallet ist Validator', (w) => { w.schluessel = VAL[2]; }, 'eingabe'],
      ['Validator mit fremdem Schluessel', (w) => { w.stoeren = (_, url) => (url === 'https://v2.test/api/quanten-w/validator/schluessel' ? (o) => ({ ...o, schluessel: '04' + '11'.repeat(64) }) : null); }, 'antwort'],
    ];
    for (const [name, aendern, art] of faelle) {
      const w = zahlWelt();
      aendern(w);
      expect([name, await artVon(tokenBeginnen(w.u, w.w, w.f))]).toEqual([name, art]);
      expect(await bestandLesen(w.u)).toEqual([]);
      expect(w.anfragen.filter((x) => x.includes('vormerken'))).toEqual([]);
    }
    const w = zahlWelt();
    w.zahlungAb = JETZT; // am Stichtag selbst geht es
    w.guthaben = DECKUNG;
    await tokenBeginnen(w.u, w.w, w.f);
  });

  test('schlechter Zufall', async () => {
    const gut = drbg('3d'.repeat(32));
    // Bei den langen Abrufen (y: ein Byte je Stelle) auch, wenn die kurzen gut sind.
    const lang = (f: (n: number) => unknown) => (n: number) => (n > 500 ? f(n) : gut(n)) as Uint8Array;
    const faelle: ((n: number) => Uint8Array)[] = [
      () => new Uint8Array(0), (n) => new Uint8Array(n), lang((n) => gut(n - 1)), lang((n) => gut(n + 1)), lang((n) => Array.from(gut(n))), lang((n) => new Uint8Array(n)), lang((n) => new Uint8Array(n).fill(255)),
    ];
    for (const zufall of faelle) {
      const w = zahlWelt();
      w.u.zufall = zufall;
      expect(await artVon(tokenBeginnen(w.u, w.w, w.f))).toBe('geraet');
      expect(w.anfragen.filter((x) => x.includes('vormerken'))).toEqual([]);
    }
    const w = zahlWelt();
    w.u.zufall = lang((n) => gut(n)) as (n: number) => Uint8Array;
    await tokenBeginnen(w.u, w.w, w.f);
  });

  test('hoechstens vier unterwegs, und ihr Betrag zaehlt beim Guthaben mit', async () => {
    const w = zahlWelt(1);
    w.guthaben = 2 * DECKUNG;
    await tokenBeginnen(w.u, w.w, w.f);
    await tokenBeginnen(w.u, w.w, w.f);
    expect(await artVon(tokenBeginnen(w.u, w.w, w.f))).toBe('kette');
    // Die Person hat eine Wallet vor Augen: Ist es inzwischen eine andere, beginnt nichts.
    w.guthaben = 100 * DECKUNG;
    expect(await artVon(tokenBeginnen(w.u, w.w, { ...w.f, ausgeber: adresseVon('98'.repeat(32)) }))).toBe('reihenfolge');
    expect(await bestandLesen(w.u)).toHaveLength(2);
    // Was eine andere Wallet begonnen hat, bindet deren Guthaben.
    w.schluessel = '98'.repeat(32);
    w.guthaben = DECKUNG;
    await tokenBeginnen(w.u, w.w, w.f);
    expect(await artVon(tokenBeginnen(w.u, w.w, w.f))).toBe('kette');
    w.schluessel = WALLET;
    w.guthaben = 100 * DECKUNG;
    for (let i = 3; i < OFFEN_MAX; i++) await tokenBeginnen(w.u, w.w, w.f);
    expect(await artVon(tokenBeginnen(w.u, w.w, w.f))).toBe('reihenfolge');
    // Nennt der Knoten einen schon, steht sein Betrag nicht mehr im Guthaben. Der naechste ist noch darin.
    const x = zahlWelt(1);
    await bis(x, 'eingereicht');
    x.guthaben = DECKUNG;
    await tokenBeginnen(x.u, x.w, x.f);
    expect(await artVon(tokenBeginnen(x.u, x.w, x.f))).toBe('kette');
    // Nennt er ihn noch nicht, steht sein Betrag noch im Guthaben.
    const y = zahlWelt(1);
    await bis(y, 'beantwortet');
    y.annahme = 503;
    await tokenSchritt(y.u, y.w, (await bestandLesen(y.u))[0].k).catch(() => undefined);
    y.guthaben = 2 * DECKUNG - 1;
    expect([(await bestandLesen(y.u))[0].stand, await artVon(tokenBeginnen(y.u, y.w, y.f))]).toEqual(['eingereicht', 'kette']);
    y.guthaben += 1;
    await tokenBeginnen(y.u, y.w, y.f);
    // Ein bereiter Token macht seinen Platz frei.
    await durch(w);
    await tokenBeginnen(w.u, w.w, w.f);
    expect(await bestandLesen(w.u)).toHaveLength(OFFEN_MAX + 1);
  });

  test('ein aufgegebener Auftrag belegt seinen Platz, bis ihn auch die Validatoren vergessen; ohne Auftrag keinen', async () => {
    const w = zahlWelt(1);
    const aufgeben = async (stand: TokenStand) => tokenAufgeben(w.u, (await bis(w, stand)).k);
    for (let i = 0; i < OFFEN_MAX + 1; i++) await aufgeben('vormerken');
    for (let i = 0; i < OFFEN_MAX; i++) await aufgeben(i === 0 ? 'beauftragt' : 'beantwortet');
    expect([await bestandLesen(w.u), reste(w)]).toEqual([[], []]);
    expect(await artVon(tokenBeginnen(w.u, w.w, w.f))).toBe('reihenfolge');
    w.zeit = JETZT + 7620;
    expect(await artVon(tokenBeginnen(w.u, w.w, w.f))).toBe('reihenfolge');
    w.zeit += 1;
    for (let i = 0; i < OFFEN_MAX; i++) await tokenBeginnen(w.u, w.w, w.f);
    expect(await artVon(tokenBeginnen(w.u, w.w, w.f))).toBe('reihenfolge');
  });

  test('ein Token, der eingereicht bleibt, belegt seinen Platz nicht laenger als bei den Validatoren', async () => {
    const w = zahlWelt(1);
    const k = await ohneAntwort(w);
    w.kette.get(k)!.vorlage = { an: '0x' + 'cd'.repeat(20) };
    for (let i = 1; i < OFFEN_MAX; i++) await tokenBeginnen(w.u, w.w, w.f);
    w.zeit = JETZT + 7620;
    expect(await artVon(tokenBeginnen(w.u, w.w, w.f))).toBe('reihenfolge');
    w.zeit += 1;
    await expect(tokenSchritt(w.u, w.w, k)).rejects.toBeInstanceOf(FremdeVorlage);
    await tokenBeginnen(w.u, w.w, w.f);
    expect(await bestandLesen(w.u)).toHaveLength(OFFEN_MAX + 1);
  });

  test('gescheiterte belegen ihren Platz, bis sie aufgegeben sind: Ihre Antworten liegen noch in der Ablage', async () => {
    const w = zahlWelt(1);
    const ks: string[] = [];
    for (let i = 0; i < OFFEN_MAX; i++) {
      const { k } = await tokenBeginnen(w.u, w.w, w.f);
      for (let j = i === 0 ? 1 : 0; j < 2; j++) await tokenSchritt(w.u, w.w, k);
      ks.push(k);
    }
    w.zeit = JETZT + 30 * 86400;
    expect([await artVon(tokenBeginnen(w.u, w.w, w.f)), reste(w).length]).toEqual(['reihenfolge', OFFEN_MAX - 1]);
    for (const k of ks) await tokenAufgeben(w.u, k);
    expect(reste(w)).toEqual([]);
    await tokenBeginnen(w.u, w.w, w.f);
  });

  test('was nicht mehr abgehen kann, zaehlt beim Guthaben nicht mit: gebucht mit fremder Vorlage oder zu alt fuer einen Block', async () => {
    const w = zahlWelt(1);
    const k = await ohneAntwort(w);
    w.guthaben = DECKUNG;
    expect(await artVon(tokenBeginnen(w.u, w.w, w.f))).toBe('kette'); // Die App weiss noch nicht, dass er gebucht ist.
    w.kette.get(k)!.vorlage = { an: '0x' + 'cd'.repeat(20) };
    await expect(tokenSchritt(w.u, w.w, k)).rejects.toBeInstanceOf(FremdeVorlage);
    await tokenBeginnen(w.u, w.w, w.f);

    const x = zahlWelt(1);
    const alt = await ohneAntwort(x);
    x.kette.delete(alt);
    x.guthaben = DECKUNG;
    x.zeit = JETZT + 7620;
    expect(await artVon(tokenBeginnen(x.u, x.w, x.f))).toBe('kette');
    x.zeit += 1;
    const { k: neu } = await tokenBeginnen(x.u, x.w, x.f);
    for (let i = 0; i < 3; i++) await tokenSchritt(x.u, x.w, neu);
    expect((await bestandLesen(x.u)).map((z) => z.stand)).toEqual(['eingereicht', 'eingereicht']);
  });

  test(`hoechstens ${BESTAND_MAX} Token im Geraet`, async () => {
    const w = zahlWelt(1);
    for (let i = 0; i < BESTAND_MAX; i++) {
      const { k } = await tokenBeginnen(w.u, w.w, w.f);
      for (let s = 0; s < 4; s++) {
        if (s === 3) w.zeit += FEST + 1;
        await tokenSchritt(w.u, w.w, k);
      }
    }
    expect((await bestandLesen(w.u)).every((z) => z.stand === 'bereit')).toBe(true);
    expect(await artVon(tokenBeginnen(w.u, w.w, w.f))).toBe('reihenfolge');
  });
});

describe('Schlechte oder falsche Antworten', () => {
  test('eine schlechte Messung wird nicht ausgegeben, und nichts ist gebunden', async () => {
    expect([bestuende(200, 4, 2), bestuende(200, 6, 2)]).toEqual([true, false]);
    const w = zahlWelt();
    w.fehlerProzent = 3;
    const { k } = await bis(w, 'beauftragt');
    expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('gescheitert');
    expect(w.ausgaben).toEqual([]);
    await tokenAufgeben(w.u, k);
    expect([await bestandLesen(w.u), reste(w)]).toEqual([[], []]);
    w.fehlerProzent = 0;
    await durch(w);
    await genauEiner(w);
  });

  test('veraenderte Antworten der Validatoren', async () => {
    const V2 = 'https://v2.test/api/quanten-w/validator/';
    const faelle: [string, TokenStand, (o: any) => unknown, string][] = [
      [`${V2}vormerken`, 'vormerken', (o) => ({ ...o, x: 3 }), 'antwort'],
      [`${V2}vormerken`, 'vormerken', (o) => ({ ...o, validator: adresseVon(VAL[2]) }), 'antwort'],
      [`${V2}vormerken`, 'vormerken', (o) => ({ ...o, status: 'fertig' }), 'antwort'],
      [`${V2}abschnitt`, 'beauftragt', (o) => ({ ...o, x: 3 }), 'antwort'],
      [`${V2}abschnitt`, 'beauftragt', (o) => ({ ...o, zaehlung: [[220, 0]] }), 'antwort'],
      [`${V2}abschnitt`, 'beauftragt', (o) => ({ ...o, blaetter: [...o.blaetter].reverse() }), 'antwort'],
      [`${V2}bestaetigen`, 'beantwortet', (o) => ({ ...o, bestaetigung: '0x' + '11'.repeat(65) }), 'pruefung'],
      [`${V2}bestaetigen`, 'beantwortet', () => ({}), 'pruefung'],
    ];
    for (const [url, stand, aendern, art] of faelle) {
      const w = zahlWelt();
      const { k } = await bis(w, stand);
      w.stoeren = (_, x) => (x === url ? aendern : null);
      expect([url, await artVon(tokenSchritt(w.u, w.w, k))]).toEqual([url, art]);
      expect((await bestandLesen(w.u))[0].stand).toBe(stand);
      expect(w.ausgaben).toEqual([]);
      w.stoeren = () => null;
      await durch(w);
      await genauEiner(w);
    }
  });

  test('zu grosse Antworten kommen nicht in die Ablage', async () => {
    const gross = (w: ZahlWelt, wo: string, laenge: number) => {
      const echt = w.u.fetchFn;
      w.u.fetchFn = (async (url: string, init?: RequestInit) => {
        const a = await echt(url, init);
        return url.includes(wo) ? { ok: a.ok, status: a.status, text: async () => (await a.text()).padEnd(laenge) } : a;
      }) as unknown as typeof fetch;
    };
    const fall = async (wo: string, laenge: number, stand: TokenStand) => {
      const w = zahlWelt();
      const { k } = await bis(w, stand);
      gross(w, wo, laenge);
      return [await artVon(tokenSchritt(w.u, w.w, k)), reste(w).length];
    };
    expect(await fall('/abschnitt', ANTWORT_MAX + 1, 'beauftragt')).toEqual(['antwort', 0]);
    expect(await fall('/abschnitt', ANTWORTEN_MAX / 4 + 1, 'beauftragt')).toEqual(['gescheitert', 3]);
    expect(await fall('/abschnitt', ANTWORTEN_MAX / 4, 'beauftragt')).toEqual(['kein Fehler', 4]);
    expect(await fall('/note?', 65537, 'beantwortet')).toEqual(['antwort', 0]); // schon eingereicht
    // Alle Token zusammen: gut die Haelfte dessen, was die Ablage unter Android fasst.
    expect(OFFEN_MAX * ANTWORTEN_MAX).toBeLessThan(3.5e6);
  });

  test('auf der Kette steht zu K etwas anderes: nicht bereit, und nie aufgegeben', async () => {
    const felder: Record<string, unknown> = { probe_art: 2, inhaber: adresseVon(VAL[0]), n: 1759, t: 2, v: 3, tol: 3, wurzel: 'ab'.repeat(32), deckung: DECKUNG - 1 };
    for (const [feld, wert] of Object.entries(felder)) {
      const w = zahlWelt();
      const { k } = await bis(w, 'beantwortet');
      w.stoeren = (_, url) => (url.includes('/note?') ? (o) => (o.k ? { ...o, [feld]: wert } : o) : null);
      for (const dauer of [0, FEST + 1, 100 * 86400]) {
        w.zeit += dauer;
        expect([feld, await artVon(tokenSchritt(w.u, w.w, k)), await artVon(tokenAufgeben(w.u, k))]).toEqual([feld, 'pruefung', 'pruefung']);
      }
      expect((await bestandLesen(w.u))[0]).toMatchObject({ stand: 'eingereicht', x: expect.stringMatching(/^[0-9a-f]{440}$/) });
    }
  });

  test('Laufzeit oder Wert unmoeglich, oder ein anderes K: nicht bereit', async () => {
    const w = zahlWelt();
    const k = await ohneAntwort(w);
    const { zeit } = (await bestandLesen(w.u))[0];
    for (const o of [{ laeuft_ab: undefined }, { laeuft_ab: JETZT }, { laeuft_ab: zeit! + 30 * 86400 - 1 }, { laeuft_ab: 253_402_300_800 }, { wert_mikro: undefined }, { wert_mikro: -1 }, { wert_mikro: 0.5 }, { k: 'ab'.repeat(32) }]) {
      w.stoeren = note((a) => ({ ...a, ...o }));
      expect([o, await artVon(tokenSchritt(w.u, w.w, k))]).toEqual([o, 'antwort']);
    }
    for (const laeuft_ab of [zeit! + 30 * 86400, 253_402_300_799]) {
      w.stoeren = note((a) => ({ ...a, laeuft_ab, wert_mikro: 0 }));
      expect(await tokenAufKette(w.u, (await bestandLesen(w.u))[0])).toEqual({ lage: 'lebt', ab: laeuft_ab, wert: 0, vorgelegt: false });
    }
  });

  test('beim ersten Blick steht schon eine Vorlage da: Sie kommt nicht von diesem Geraet, der Token wird nie bereit', async () => {
    const w = zahlWelt();
    const k = await ohneAntwort(w);
    w.stoeren = note((a) => ({ ...a, vorlage: { an: adresseVon(VAL[0]) } }));
    for (let i = 0; i < 2; i++) {
      await expect(tokenSchritt(w.u, w.w, k)).rejects.toThrow(FremdeVorlage);
      await expect(tokenAufgeben(w.u, k)).rejects.toThrow(FremdeVorlage);
      w.zeit += FEST + 1;
    }
    expect((await bestandLesen(w.u))[0].stand).toBe('eingereicht');
  });

  test('kurz vor dem Einreichen: Guthaben oder Platz fehlt, es wird nichts eingereicht', async () => {
    for (const aendern of [(w: ZahlWelt) => { w.guthaben = DECKUNG - 1; }, (w: ZahlWelt) => { w.frei = false; }]) {
      const w = zahlWelt();
      const { k } = await bis(w, 'beantwortet');
      aendern(w);
      expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('kette');
      expect([(await bestandLesen(w.u))[0].stand, w.ausgaben]).toEqual(['beantwortet', []]);
      [w.guthaben, w.frei] = [DECKUNG, true];
      const bestaetigt = w.anfragen.filter((x) => x.endsWith('bestaetigen')).length;
      await durch(w);
      expect(w.anfragen.filter((x) => x.endsWith('bestaetigen'))).toHaveLength(bestaetigt); // die Bestaetigungen liegen schon da
      await genauEiner(w);
    }
  });

  test('zwei fertige Token, das Guthaben reicht nur noch fuer einen: Der zweite wird nicht eingereicht', async () => {
    const w = zahlWelt(1);
    const ks = [(await tokenBeginnen(w.u, w.w, w.f)).k, (await tokenBeginnen(w.u, w.w, w.f)).k];
    for (const k of ks) for (let i = 0; i < 2; i++) await tokenSchritt(w.u, w.w, k);
    w.guthaben = 2 * DECKUNG - 1;
    w.annahme = 503; // eingereicht, aber der Knoten nennt ihn noch nicht: Der Betrag steht noch im Guthaben
    expect(await artVon(tokenSchritt(w.u, w.w, ks[0]))).toBe('netz');
    expect(await artVon(tokenSchritt(w.u, w.w, ks[1]))).toBe('kette');
    expect((await bestandLesen(w.u)).map((z) => z.stand)).toEqual(['eingereicht', 'beantwortet']);
    // Steht der erste auf der Kette, ist sein Betrag vom Guthaben schon weg; der einer anderen Wallet stand nie darin.
    w.annahme = 200;
    await tokenSchritt(w.u, w.w, ks[0]);
    const [z] = await bestandLesen(w.u);
    await tokenSichern(w.u, { ...z, k: 'ef'.repeat(32), ausgeber: adresseVon('98'.repeat(32)), sagt: 'fehlt' });
    w.guthaben = DECKUNG;
    await tokenSchritt(w.u, w.w, ks[1]);
    expect(w.ausgaben).toHaveLength(2);
  });

  test('eine andere Wallet unterschreibt nie weiter', async () => {
    for (const stand of ['vormerken', 'beauftragt', 'beantwortet'] as const) {
      const w = zahlWelt();
      const { k } = await bis(w, stand);
      const vorher = w.anfragen.length;
      w.schluessel = '98'.repeat(32);
      expect([stand, await artVon(tokenSchritt(w.u, w.w, k))]).toEqual([stand, 'reihenfolge']);
      expect(w.anfragen).toHaveLength(vorher);
    }
  });
});

describe('Zeit', () => {
  test('vor dem Einreichen zu spaet: gescheitert, nichts gebunden', async () => {
    for (const stand of ['beauftragt', 'beantwortet'] as const) {
      const w = zahlWelt();
      const { k } = await bis(w, stand);
      w.zeit += 3001;
      expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('gescheitert');
      expect(w.ausgaben).toEqual([]);
      w.zeit -= 1; // genau an der Grenze geht es noch
      await tokenSchritt(w.u, w.w, k);
    }
  });

  test('eingereicht und nicht angenommen: erst wiederholen, dann warten, dann frei', async () => {
    const w = zahlWelt();
    const { k } = await bis(w, 'beantwortet');
    w.annahme = 503;
    expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('netz');
    expect((await bestandLesen(w.u))[0].stand).toBe('eingereicht');
    expect(await artVon(tokenAufgeben(w.u, k))).toBe('reihenfolge');
    const gesendet = () => w.anfragen.filter((x) => x.endsWith('s_ausgeben')).length;
    expect([await artVon(tokenSchritt(w.u, w.w, k)), gesendet()]).toEqual(['netz', 2]);
    w.zeit = JETZT + 3001; // zu alt zum Senden, aber sie kann noch gelten
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten' });
    expect(gesendet()).toBe(2);
    w.zeit = JETZT + 7620;
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten' });
    expect(await artVon(tokenAufgeben(w.u, k))).toBe('reihenfolge');
    // Nur die Uhr des Geraets sagt "vorbei": Das genuegt nicht.
    w.zeit += 1;
    w.knotenUhr = -1;
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten' });
    w.knotenUhr = 0;
    expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('gescheitert');
    await tokenAufgeben(w.u, k);
    expect([await bestandLesen(w.u), reste(w)]).toEqual([[], []]);
  });

  test('sagt der Knoten es zum ersten Mal, gilt es noch nicht: weder „fehlt“ noch „lebt“', async () => {
    const w = zahlWelt();
    const { k } = await bis(w, 'beantwortet');
    w.annahme = 503;
    await tokenSchritt(w.u, w.w, k).catch(() => undefined);
    w.zeit = JETZT + 20_000;
    for (const dauer of [0, FEST]) {
      w.zeit += dauer;
      expect(await artVon(tokenAufgeben(w.u, k))).toBe('reihenfolge');
      expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten', token: { sagt: 'fehlt', seit: JETZT + 20_000 } });
    }
    // Geht die Uhr zurueck, beginnt die Frist neu.
    w.zeit = JETZT + 10_000;
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ token: { seit: JETZT + 10_000 } });
    w.zeit += FEST + 1;
    expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('gescheitert');
  });

  test('Missbrauch: Der Token lebt, der Knoten nennt ihn beendet: Er bleibt im Geraet', async () => {
    const w = zahlWelt();
    const k = await ohneAntwort(w);
    const vorher = (await bestandLesen(w.u))[0];
    for (const dauer of [0, FEST + 1, 8000, 29 * 86400]) {
      w.zeit += dauer;
      for (const urteil of [undefined, 'eingeloest', 'zurueck', 'tot', 'abgelaufen']) {
        w.stoeren = note(() => ({ k, tot: true, urteil }));
        expect([urteil, await artVon(tokenSchritt(w.u, w.w, k)), await artVon(tokenAufgeben(w.u, k))]).toEqual([urteil, 'antwort', 'antwort']);
      }
    }
    // Nach der kuerzesten Laufzeit kann er abgelaufen sein, aber nichts anderes: Bezahlt hat dieses Geraet mit ihm nie.
    w.zeit += 40 * 86400;
    for (const dauer of [0, FEST + 1]) {
      w.zeit += dauer;
      for (const urteil of [undefined, 'eingeloest', 'zurueck', 'tot']) {
        w.stoeren = note(() => ({ k, tot: true, urteil }));
        expect([urteil, await artVon(tokenSchritt(w.u, w.w, k)), await artVon(tokenAufgeben(w.u, k))]).toEqual([urteil, 'antwort', 'antwort']);
      }
    }
    expect(await bestandLesen(w.u)).toEqual([vorher]);
    w.stoeren = () => null;
    await durch(w);
    await genauEiner(w);
  });

  test('Missbrauch: Erst „lebt“, dann nach allen Fristen ein einzelnes „fehlt“: Die Frist beginnt neu', async () => {
    const w = zahlWelt();
    const k = await ohneAntwort(w);
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ token: { sagt: 'lebt', seit: JETZT } });
    const token = w.kette.get(k)!;
    w.kette.delete(k);
    w.zeit = JETZT + 20_000;
    expect(await artVon(tokenAufgeben(w.u, k))).toBe('reihenfolge');
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten', token: { sagt: 'fehlt', seit: JETZT + 20_000 } });
    // Und umgekehrt: Wieder da, gilt auch das erst nach der Frist.
    w.kette.set(k, token);
    w.zeit += FEST + 1;
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten', token: { stand: 'eingereicht', sagt: 'lebt', seit: w.zeit } });
    await durch(w);
    await genauEiner(w);
  });

  test.each([[1, true], [1, false], [2, true], [2, false]])('Missbrauch: Der Knoten holt genau vor der Blockzeit Nr. %i auf (aufgeben: %s): Der Token bleibt im Geraet', async (frage, aufgeben) => {
    const w = zahlWelt();
    const k = await ohneAntwort(w);
    const token = w.kette.get(k)!;
    w.kette.delete(k);
    w.zeit = JETZT + 1000;
    expect(await artVon(tokenAufgeben(w.u, k))).toBe('reihenfolge'); // „fehlt“ zum ersten Mal, ab hier laeuft die Frist
    w.zeit = JETZT + 20_000;
    w.rueckstand = 15_000; // Seine Bloecke reichen fuer FEST, aber nicht so weit, dass die Ausgabe in keinen mehr kommt.
    let nr = 0;
    w.stoeren = (_, url) => {
      if (url.endsWith('/health/combined') && ++nr === frage) {
        w.rueckstand = 0;
        w.kette.set(k, token);
      }
      return null;
    };
    expect(await artVon(aufgeben ? tokenAufgeben(w.u, k) : tokenSchritt(w.u, w.w, k))).toBe(aufgeben ? 'reihenfolge' : 'kein Fehler');
    expect([nr, (await bestandLesen(w.u))[0].stand]).toEqual([2, 'eingereicht']);
    w.stoeren = () => null;
    await durch(w);
    await genauEiner(w);
  });

  test('Missbrauch: Dem Knoten fehlen noch Bloecke, darum kennt er den Token nicht: Er bleibt im Geraet', async () => {
    const w = zahlWelt();
    const k = await ohneAntwort(w);
    const token = w.kette.get(k)!;
    w.kette.delete(k);
    w.zeit = JETZT + 3500;
    for (let i = 0; i < 5; i++) {
      w.zeit += 86400;
      w.rueckstand = w.zeit - JETZT - 7620; // seine Uhr stimmt, sein neuester Block ist alt
      expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten' });
      expect(await artVon(tokenAufgeben(w.u, k))).toBe('reihenfolge');
    }
    for (const chain of [undefined, {}, { neuester_block_zeit: '9' }, { neuester_block_zeit: null }]) {
      w.stoeren = (_, url) => (url.endsWith('/health/combined') ? () => ({ chain }) : null);
      expect(await artVon(tokenAufgeben(w.u, k))).toBe('antwort');
    }
    w.stoeren = () => null;
    w.rueckstand = 0;
    w.kette.set(k, token);
    await durch(w);
    await genauEiner(w);
  });

  test('der Block mit dem Token faellt zurueck: noch einmal einreichen, die Frist beginnt neu', async () => {
    const w = zahlWelt();
    const { k } = await bis(w, 'eingereicht');
    w.zeit += FEST;
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten', token: { sagt: 'lebt', seit: JETZT } });
    w.kette.delete(k);
    w.annahme = 503;
    expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('netz');
    w.annahme = 200;
    w.stoeren = (_, url) => {
      if (url.endsWith('s_ausgeben')) w.stoeren = note(() => ({ k: 'x' })); // eingereicht, die Kette antwortet nicht lesbar
      return null;
    };
    expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('antwort');
    w.stoeren = () => null;
    expect(w.ausgaben).toHaveLength(2);
    w.ausgaben.pop();
    await durch(w);
    await genauEiner(w);
  });

  test('der Block faellt zurueck, und die neue Ausgabe steht gleich da: Auch dann beginnt die Frist neu', async () => {
    const w = zahlWelt(1);
    const { k } = await bis(w, 'eingereicht');
    w.zeit = JETZT + FEST + 1;
    w.kette.delete(k);
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten', token: { stand: 'eingereicht', sagt: 'lebt', seit: w.zeit } });
    expect(w.ausgaben).toHaveLength(2);
    w.ausgaben.pop();
    await durch(w);
    await genauEiner(w, [552, 1]);
  });

  test('Blockzeit nicht lesbar: Sie stoert nur, wo die App sie braucht', async () => {
    const w = zahlWelt();
    const k = await ohneAntwort(w);
    const token = w.kette.get(k)!;
    w.kette.delete(k);
    await artVon(tokenAufgeben(w.u, k));
    expect((await bestandLesen(w.u))[0]).toMatchObject({ sagt: 'fehlt' });
    w.zeit = JETZT + 20_000;
    w.stoeren = (_, url) => (url.endsWith('/health/combined') ? 'davor' : null);
    expect(await artVon(tokenAufgeben(w.u, k))).toBe('netz');
    expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('netz');
    // Er ist da: Das merkt sie sich auch so. Fertig ist er erst, wenn sie wieder lesbar ist.
    w.kette.set(k, token);
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten', token: { sagt: 'lebt', seit: w.zeit } });
    w.zeit += FEST + 1;
    expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('netz');
    w.stoeren = () => null;
    await durch(w);
    await genauEiner(w);
  });

  test('die Antwort auf das Einreichen geht verloren, der Token lebt: nie aufgeben, sondern bereit', async () => {
    const w = zahlWelt();
    const k = await ohneAntwort(w);
    w.zeit += 30 * 86400;
    expect(await artVon(tokenAufgeben(w.u, k))).toBe('reihenfolge');
    // Geht die Uhr des Knotens vor, sagt er es fuer das Geraet nicht frueher.
    w.knotenUhr = 40 * 86400;
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten' });
    w.knotenUhr = 0;
    w.zeit += FEST + 1;
    expect(await artVon(tokenAufgeben(w.u, k))).toBe('reihenfolge');
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'fertig', token: { stand: 'bereit' } });
    await genauEiner(w);
  });

  test('angenommen, aber noch in keinem Block: warten, dann bereit; ein Schritt reicht nicht aus, um ihn zu verlieren', async () => {
    const w = zahlWelt();
    const { k } = await bis(w, 'beantwortet');
    let token: Record<string, any> | undefined;
    w.stoeren = (_, url) => (url.endsWith('s_ausgeben') ? (o) => {
      token = w.kette.get(k);
      w.kette.delete(k);
      return o;
    } : null);
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten', token: { stand: 'eingereicht' } });
    expect(await artVon(tokenAufgeben(w.u, k))).toBe('reihenfolge');
    expect(reste(w)).toEqual([]); // ab dem Einreichen braucht sie niemand mehr
    w.kette.set(k, token!);
    await durch(w);
    await genauEiner(w);
  });

  test('erst nach dem Ende der Laufzeit wieder da: aufgeben geht', async () => {
    const w = zahlWelt();
    const k = await ohneAntwort(w);
    w.kette.set(k, { k, tot: true, urteil: 'abgelaufen' });
    w.zeit += 90 * 86400;
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten' });
    w.zeit += FEST + 1;
    expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('gescheitert');
    await tokenAufgeben(w.u, k);
    expect(await bestandLesen(w.u)).toEqual([]);
  });
});

describe('Im Geraet', () => {
  test('y, x und die Zufallszahl stehen nirgends lesbar, und nach aussen geht nur das Chiffrat', async () => {
    const w = zahlWelt(1);
    const koerper: string[] = [];
    const echt = w.u.fetchFn;
    w.u.fetchFn = ((url: string, init?: RequestInit) => {
      koerper.push(String(init?.body ?? ''));
      return echt(url, init);
    }) as typeof fetch;
    const { y, kZufall } = await tokenBeginnen(w.u, w.w, w.f);
    const z = await durch(w);
    const { y: yBits, x: xBits } = tokenMessung(z);
    for (const geheim of [y, yBits, z.x!, xBits]) {
      expect(alleWerte(w)).not.toContain(geheim);
      expect(koerper.join('\n')).not.toContain(geheim);
    }
    expect(alleWerte(w)).not.toContain(kZufall);
  });

  test('ausgetauschte oder fehlende Ablage faellt auf und gilt nie als leer', async () => {
    const w = zahlWelt(1);
    await durch(w);
    const alt = new Map(w.u.ablage.daten);
    await tokenBeginnen(w.u, w.w, w.f);
    const jetzt = new Map(w.u.ablage.daten);
    for (const daten of [alt, new Map<string, string>()]) {
      w.u.ablage.daten.clear();
      daten.forEach((v, k) => w.u.ablage.daten.set(k, v));
      await expect(bestandLesen(w.u)).rejects.toThrow(AblageVerloren);
      await expect(tokenBeginnen(w.u, w.w, w.f)).rejects.toThrow(AblageVerloren);
    }
    jetzt.forEach((v, k) => w.u.ablage.daten.set(k, v));
    expect(await bestandLesen(w.u)).toHaveLength(2);
  });

  test('aufgeben: nur, was nicht lebt; die Messung gibt es nur fuer einen bereiten Token', async () => {
    const w = zahlWelt();
    const { k } = await bis(w, 'beantwortet');
    expect(reste(w)).toHaveLength(4);
    expect(() => tokenMessung({ ...({} as ZahlToken), stand: 'beantwortet', x: '00', y: '00', n: 8 })).toThrow(QuantenSFehler);
    await tokenAufgeben(w.u, k);
    expect([await bestandLesen(w.u), reste(w)]).toEqual([[], []]);
    expect(await artVon(tokenAufgeben(w.u, k))).toBe('reihenfolge');
    const z = await durch(w);
    // Neben dem lebenden wird einer aufgegeben: Der lebende bleibt.
    const { k: k2 } = await tokenBeginnen(w.u, w.w, w.f);
    await tokenAufgeben(w.u, k2);
    expect(await artVon(tokenAufgeben(w.u, z.k))).toBe('reihenfolge');
    expect(await bestandLesen(w.u)).toEqual([z]);
  });

  test('eine Antwort in der Ablage fehlt oder ist beschaedigt: Der Validator gibt sie noch einmal her', async () => {
    for (const inhalt of [null, '', '{', 'die von Validator 1']) {
      for (const stand of ['beauftragt', 'beantwortet'] as const) {
        const w = zahlWelt();
        const { k } = await bis(w, stand);
        if (stand === 'beauftragt') {
          w.stoeren = (_, url) => (url === 'https://v3.test/api/quanten-w/validator/abschnitt' ? 'davor' : null);
          expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('netz');
          w.stoeren = () => null;
        }
        if (inhalt === null) w.u.ablage.daten.delete(reste(w)[1]);
        else w.u.ablage.daten.set(reste(w)[1], inhalt.startsWith('die') ? w.u.ablage.daten.get(reste(w)[0])! : inhalt);
        if (stand === 'beantwortet') expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'warten', token: { stand: 'beauftragt' } });
        await durch(w);
        expect((await genauEiner(w)).k).toBe(k);
        expect(w.messungen).toBe(4);
      }
    }
  });

  test('ein Token mit unmoeglichen Angaben im Geraet geht nicht hinaus', async () => {
    const w = zahlWelt();
    const z = await bis(w, 'beauftragt');
    for (const [falsch, art] of [[{ t: 9 }, 'pruefung'], [{ n: 99 }, 'pruefung'], [{ kZufall: 'ab'.repeat(32) }, 'pruefung'], [{ schluessel: undefined }, 'geraet']] as const) {
      await geheimAblage('aequitas.quantenS.zahl.bestand', 1024 * 1024).schreiben(w.u, JSON.stringify([{ ...z, ...falsch }]));
      expect([falsch, await artVon(tokenSchritt(w.u, w.w, z.k))]).toEqual([falsch, art]);
    }
    expect(w.anfragen.filter((x) => x.endsWith('/abschnitt'))).toEqual([]);
    const x = zahlWelt();
    const y = await bis(x, 'beantwortet');
    for (const [falsch, art] of [[{ deckung: 1 }, 'eingabe'], [{ tol: 7 }, 'pruefung']] as const) {
      await geheimAblage('aequitas.quantenS.zahl.bestand', 1024 * 1024).schreiben(x.u, JSON.stringify([{ ...y, ...falsch }]));
      expect([falsch, await artVon(tokenSchritt(x.u, x.w, y.k))]).toEqual([falsch, art]);
    }
    expect(x.anfragen.filter((a) => a.endsWith('/bestaetigen'))).toEqual([]);
  });

  const viele = JSON.stringify(Array.from({ length: BESTAND_MAX + OFFEN_MAX + 1 }, (_, i) => ({ stand: 'bereit', k: String(i).padStart(64, '0') })));
  test.each([['zu viele', viele], ['aufgegeben ohne Zeit', JSON.stringify([{ stand: 'aufgegeben', k: '0'.repeat(64) }])], ['kein JSON', '{'], ['keine Liste', '{}'], ['nichts', 'null'], ['fremder Stand', JSON.stringify([{ stand: 'x', k: '0'.repeat(64) }])]])('unlesbarer Inhalt (%s) gilt als verloren', async (_, inhalt) => {
    const w = zahlWelt(1);
    await geheimAblage('aequitas.quantenS.zahl.bestand', 1024 * 1024).schreiben(w.u, inhalt);
    await expect(bestandLesen(w.u)).rejects.toThrow(AblageVerloren);
  });

  test('verwerfen: nur, was nicht mehr lesbar ist; danach geht es von vorn los', async () => {
    const w = zahlWelt(1);
    await durch(w);
    expect(await artVon(bestandVerwerfen(w.u))).toBe('reihenfolge');
    expect(await bestandLesen(w.u)).toHaveLength(1);
    const lesen = w.u.ablage.lesen;
    w.u.ablage.lesen = async () => { throw new Error('Speicher gerade belegt'); };
    await expect(bestandVerwerfen(w.u)).rejects.toThrow('Speicher gerade belegt');
    w.u.ablage.lesen = lesen;
    expect(await bestandLesen(w.u)).toHaveLength(1);
    w.u.ablage.daten.clear();
    await bestandVerwerfen(w.u);
    expect(await bestandLesen(w.u)).toEqual([]);
    await tokenBeginnen(w.u, w.w, w.f);
    expect(await bestandLesen(w.u)).toHaveLength(1);
  });
});
