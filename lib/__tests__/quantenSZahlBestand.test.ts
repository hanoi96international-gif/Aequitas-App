// QK3/QA2: Token fuer Zahlungen holen und im Geraet verwahren, Ende zu Ende gegen einen
// nachgebauten Dienst und eine nachgebaute Kette (hilfe/zahlWelt.ts). Dazu: Abbruch an
// jeder Anfrage und an jedem Schreibvorgang, und die Angriffe.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { AblageVerloren, geheimAblage } from '../geheimAblage';
import { QuantenSFehler, adresseVon, bestuende } from '../quantenS';
import {
  AUSGABE_NICHT_MEHR, BESTAND_MAX, OFFEN_MAX, TokenGescheitert, bestandLesen, bestandVerwerfen, tokenAufgeben, tokenBeginnen, tokenMessung, tokenSchritt, type TokenStand, type ZahlToken,
} from '../quantenSZahlBestand';
import { drbg } from '../quantenSPraepTresor';
import { zahlungK } from '../quantenSVorlage';
import { DECKUNG, JETZT, VAL, WALLET, zahlWelt, type ZahlWelt } from './hilfe/zahlWelt';

const artVon = async (p: Promise<unknown>): Promise<string | undefined> => p.then(() => 'kein Fehler', (e) => (e instanceof TokenGescheitert ? 'gescheitert' : e instanceof QuantenSFehler ? e.art : `fremd: ${e}`));

/** Schritte bis bereit; ein Fehler zaehlt wie ein Neustart der App (hoechstens `erlaubt`). */
async function durch(w: ZahlWelt, erlaubt = 0): Promise<ZahlToken> {
  let fehler = 0;
  for (let i = 0; i < 40; i++) {
    try {
      const k = (await bestandLesen(w.u))[0]?.k ?? (await tokenBeginnen(w.u, w.w, w.f)).k;
      const e = await tokenSchritt(w.u, w.w, k);
      if (e.weiter === 'fertig') return e.token;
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
    }
    expect(staende).toEqual(['beauftragt:sofort', 'beantwortet:sofort', 'bereit:fertig']);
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
    for (let r = 0; r < 4; r++) await Promise.all(alle.map((z) => tokenSchritt(w.u, w.w, z.k)));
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
    expect([glatt.schreibzahl > 8, glatt.loeschzahl]).toEqual([true, 1]);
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
    const w = zahlWelt(1);
    w.loeschfehler = 1;
    await durch(w, 1);
    expect(w.ausgaben).toHaveLength(1);
    expect(reste(w)).toEqual([]);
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
    // Ein bereiter Token macht seinen Platz frei.
    const { k } = (await bestandLesen(w.u))[0];
    for (let i = 0; i < 3; i++) await tokenSchritt(w.u, w.w, k);
    await tokenBeginnen(w.u, w.w, w.f);
    expect(await bestandLesen(w.u)).toHaveLength(OFFEN_MAX + 1);
  });

  test(`hoechstens ${BESTAND_MAX} Token im Geraet`, async () => {
    const w = zahlWelt(1);
    for (let i = 0; i < BESTAND_MAX; i++) {
      const { k } = await tokenBeginnen(w.u, w.w, w.f);
      for (let s = 0; s < 3; s++) await tokenSchritt(w.u, w.w, k);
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

  test('auf der Kette steht zu K etwas anderes: nicht bereit', async () => {
    const felder: Record<string, unknown> = { probe_art: 2, inhaber: adresseVon(VAL[0]), n: 1759, t: 2, v: 3, tol: 3, wurzel: 'ab'.repeat(32), deckung: DECKUNG - 1 };
    for (const [feld, wert] of Object.entries(felder)) {
      const w = zahlWelt();
      const { k } = await bis(w, 'beantwortet');
      w.stoeren = (_, url) => (url.includes('/note?') ? (o) => (o.k ? { ...o, [feld]: wert } : o) : null);
      expect([feld, await artVon(tokenSchritt(w.u, w.w, k))]).toEqual([feld, 'pruefung']);
      expect((await bestandLesen(w.u))[0].stand).toBe('eingereicht');
    }
    for (const o of [{ laeuft_ab: undefined }, { laeuft_ab: JETZT }, { k: 'ab'.repeat(32) }]) {
      const w = zahlWelt();
      const { k } = await bis(w, 'beantwortet');
      w.stoeren = (_, url) => (url.includes('/note?') ? (a) => (a.k ? { ...a, ...o } : a) : null);
      expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('antwort');
    }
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

  test('eine andere Wallet unterschreibt nie weiter', async () => {
    const w = zahlWelt();
    const { k } = await bis(w, 'beauftragt');
    w.schluessel = '98'.repeat(32);
    expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('reihenfolge');
    expect(w.messungen).toBe(0);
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
    w.zeit = JETZT + AUSGABE_NICHT_MEHR;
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

  test('die Antwort auf das Einreichen geht verloren, der Token lebt: nie aufgeben, sondern bereit', async () => {
    const w = zahlWelt();
    const { k } = await bis(w, 'beantwortet');
    w.stoeren = (_, url) => (url.endsWith('s_ausgeben') ? 'danach' : null);
    expect(await artVon(tokenSchritt(w.u, w.w, k))).toBe('netz');
    w.zeit += 30 * 86400;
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
    expect(reste(w)).toHaveLength(4);
    w.kette.set(k, token!);
    expect(await tokenSchritt(w.u, w.w, k)).toMatchObject({ weiter: 'fertig', token: { stand: 'bereit' } });
    await genauEiner(w);
  });

  test('erst nach dem Ende der Laufzeit wieder da: aufgeben geht', async () => {
    const w = zahlWelt();
    const { k } = await bis(w, 'beantwortet');
    w.stoeren = (_, url) => (url.endsWith('s_ausgeben') ? 'danach' : null);
    await tokenSchritt(w.u, w.w, k).catch(() => undefined);
    w.kette.set(k, { k, tot: true, urteil: 'abgelaufen' });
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

  test.each([['kein JSON', '{'], ['keine Liste', '{}'], ['nichts', 'null'], ['fremder Stand', JSON.stringify([{ stand: 'x', k: '0'.repeat(64) }])]])('unlesbarer Inhalt (%s) gilt als verloren', async (_, inhalt) => {
    const w = zahlWelt(1);
    await geheimAblage('aequitas.quantenS.zahl.bestand', 1024).schreiben(w.u, inhalt);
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
