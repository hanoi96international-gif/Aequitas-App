// QK3: bezahlen aus dem Vorrat, Ende zu Ende gegen einen nachgebauten Dienst und eine
// nachgebaute Kette, die die Messung nachrechnet (hilfe/zahlWelt.ts). Dazu: Abbruch an
// jeder Anfrage und an jedem Schreibvorgang, gestohlener Schluessel, verfallene Vorlage.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { QuantenSFehler, adresseVon } from '../quantenS';
import { AUSGABE_NICHT_MEHR, BEENDETE_MAX, FEST, FremdeVorlage, bestandAufraeumen, bestandLesen, tokenAufgeben, tokenBeginnen, tokenHolen, tokenSchritt, tokenSichern, zahlungOffen, type ZahlToken } from '../quantenSZahlBestand';
import { REST_MIN, VORLAGE_NICHT_MEHR, passendeToken, zahlSchritt, zahlenBeginnen, type ZahlSchritt } from '../quantenSZahlen';
import { DECKUNG, JETZT, VAL, WALLET, zahlWelt, type ZahlWelt } from './hilfe/zahlWelt';

const LADEN = '0x' + 'ab'.repeat(20);
const ICH = adresseVon(WALLET);
const BETRAG = 1_234_567;
const artVon = async (p: Promise<unknown>): Promise<string | undefined> => p.then(() => 'kein Fehler', (e) => (e instanceof FremdeVorlage ? 'fremd' : e instanceof QuantenSFehler ? e.art : `Fehler: ${e}`));

async function token(w: ZahlWelt, deckung = DECKUNG): Promise<ZahlToken> {
  const { k } = await tokenBeginnen(w.u, w.w, { ...w.f, deckung });
  for (let i = 0; i < 3; i++) await tokenSchritt(w.u, w.w, k);
  w.zeit += FEST + 1; // so lange muss der Knoten ihn nennen; danach geht die Uhr der Tests zurueck
  await tokenSchritt(w.u, w.w, k);
  w.zeit -= FEST + 1;
  const z = (await bestandLesen(w.u)).find((x) => x.k === k)!;
  expect(z.stand).toBe('bereit');
  return z;
}
/** Welt mit einem bereiten Token; die Zaehler beginnen danach bei 0. */
async function bereit(v = 2): Promise<ZahlWelt & { k: string }> {
  const w = zahlWelt(v);
  const { k } = await token(w);
  w.anfragen.length = 0;
  w.schreibzahl = 0;
  return Object.assign(w, { k });
}
async function durch(w: ZahlWelt, erlaubt = 0): Promise<ZahlSchritt> {
  let fehler = 0;
  for (let i = 0; i < 12; i++) {
    try {
      const [z] = await bestandLesen(w.u);
      if (z.stand === 'bereit') await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
      const e = await zahlSchritt(w.u, w.w, z.k);
      if (e.weiter === 'fertig') return e;
      if (e.token.stand === 'beendet') w.zeit += FEST + 1; // das Urteil steht jetzt lange genug
    } catch (e) {
      if (++fehler > erlaubt) throw e;
    }
  }
  throw new Error('kein Ende');
}
const einmalBezahlt = (w: ZahlWelt) => {
  expect(w.vorlagen).toHaveLength(1);
  expect(w.gebucht).toEqual({ [LADEN]: BETRAG, [ICH]: DECKUNG - BETRAG });
};

describe('Bezahlen', () => {
  test('vorlegen, warten, offenlegen, bezahlt; der Rest kommt als Wechselgeld', async () => {
    const w = await bereit(4);
    w.endgueltigNach = 10;
    const z = await zahlenBeginnen(w.u, { wallet: ICH.toUpperCase().replace('0X', '0x'), an: ` ${LADEN.toUpperCase().replace('0X', '0x')} `, betrag: BETRAG });
    expect(z).toMatchObject({ stand: 'vorgelegt', k: w.k, vorlage: { an: LADEN, betrag: BETRAG, wechsel: ICH, beginn: JETZT } });
    expect(w.vorlagen).toHaveLength(0);
    const lagen: string[] = [];
    const schritt = async () => {
      const e = await zahlSchritt(w.u, w.w, w.k);
      lagen.push(`${e.lage}:${e.weiter}`);
      return e.token;
    };
    await schritt();
    expect(w.vorlagen[0]).toMatchObject({ wallet: '', zeit: JETZT, quanten_w: { k: w.k, an: LADEN, betrag: BETRAG, wechsel: ICH } });
    await schritt();
    expect(w.offengelegt).toEqual([]);
    expect((await bestandLesen(w.u))[0].preisgegeben).toBeUndefined();
    w.zeit += 10;
    expect(await schritt()).toMatchObject({ offengelegt: true, preisgegeben: true });
    const bezahlt = await schritt();
    expect(bezahlt).toMatchObject({ stand: 'beendet', urteil: 'bezahlt', urteilSeit: w.zeit, x: expect.any(String), salz: expect.any(String) });
    w.zeit += FEST;
    expect(await schritt()).toBeTruthy();
    w.zeit += 1;
    const fertig = await schritt();
    expect(lagen).toEqual(['ohne_vorlage:warten', 'wartet:warten', 'offengelegt:warten', 'bezahlt:warten', 'bezahlt:warten', 'bezahlt:fertig']);
    einmalBezahlt(w);
    // y, x und Salz sind weg; was bezahlt wurde, bleibt lesbar.
    expect(fertig).toMatchObject({ stand: 'beendet', urteil: 'bezahlt', y: '', vorlage: { an: LADEN, betrag: BETRAG } });
    expect([fertig.x, fertig.salz, fertig.urteilSeit, zahlungOffen(fertig)]).toEqual([undefined, undefined, undefined, false]);
    const vorher = w.anfragen.length;
    await schritt();
    expect([lagen[6], w.anfragen.length]).toEqual(['bezahlt:fertig', vorher]);
    expect(await artVon(zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG }))).toBe('reihenfolge');
    expect(await artVon(tokenAufgeben(w.u, w.k))).toBe('reihenfolge');
  });

  test('ein Validator ist weg: Es geht trotzdem', async () => {
    const w = await bereit(4);
    w.weg = (x) => x === 2;
    expect((await durch(w)).lage).toBe('bezahlt');
    einmalBezahlt(w);
  });

  test('zwei Validatoren von vieren reichen nicht, um y und x herauszugeben (Schwelle 3)', async () => {
    const w = await bereit(4);
    w.weg = (x) => x > 2;
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
    for (let i = 0; i < 3; i++) expect((await zahlSchritt(w.u, w.w, w.k)).weiter).toBe('warten');
    expect([w.vorlagen.length, w.offengelegt, (await bestandLesen(w.u))[0].preisgegeben]).toEqual([1, [], undefined]);
    w.weg = (x) => x === 1;
    expect((await durch(w)).lage).toBe('bezahlt');
  });

  test('der ganze Betrag: kein Wechselgeld', async () => {
    const w = await bereit();
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: DECKUNG });
    await durch(w);
    expect(w.gebucht).toEqual({ [LADEN]: DECKUNG });
  });

  test('zu spaet offengelegt: Der ganze Wert kommt zurueck', async () => {
    const w = await bereit();
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
    await zahlSchritt(w.u, w.w, w.k);
    w.zeit += 1801;
    expect(await durch(w)).toMatchObject({ lage: 'zurueck', token: { stand: 'beendet', urteil: 'zurueck' } });
    expect(w.gebucht).toEqual({ [ICH]: DECKUNG });
  });

  test('Abbruch an jeder Anfrage, davor und danach: genau einmal bezahlt', async () => {
    const glatt = await bereit();
    await durch(glatt);
    const zahl = glatt.anfragen.length;
    expect(zahl).toBeGreaterThan(6);
    for (const wo of ['davor', 'danach'] as const) {
      for (let nr = 1; nr <= zahl; nr++) {
        const w = await bereit();
        w.stoeren = (i) => (i === nr ? wo : null);
        expect((await durch(w, 1)).lage).toBe('bezahlt');
        einmalBezahlt(w);
      }
    }
  });

  test('Abbruch an jedem Schreiben: genau einmal bezahlt, nie ein verlorenes Salz', async () => {
    const glatt = await bereit(1);
    await durch(glatt);
    const zahl = glatt.schreibzahl;
    expect(zahl).toBe(10); // vorgelegt, preisgegeben, offengelegt, beendet, Geheimes geloescht: je Ablage und Anker
    for (const danach of [false, true]) {
      for (let nr = 1; nr <= zahl; nr++) {
        const w = await bereit(1);
        w.schreibfehler = nr;
        w.schreibenDanach = danach;
        expect((await durch(w, 1)).lage).toBe('bezahlt');
        einmalBezahlt(w);
      }
    }
  });
});

describe('Welcher Token', () => {
  const t = (k: string, deckung: number, laeuftAb: number, stand: ZahlToken['stand'] = 'bereit') => ({ k, deckung, laeuftAb, stand, ausgeber: ICH }) as ZahlToken;
  test('der kleinste, der reicht; bei gleichen der aeltere; nie einer kurz vor dem Ende', () => {
    const J = 1000;
    const ende = J + REST_MIN + 1;
    const liste = [t('a', 9, ende + 9), t('b', 5, ende + 9), t('c', 5, ende), t('d', 4, ende), t('e', 5, ende - 1), t('f', 5, ende, 'vorgelegt'), t('g', 5, ende, 'eingereicht'), t('h', 5, ende, 'beendet'), { ...t('i', 5, ende), ausgeber: LADEN }];
    expect(passendeToken(liste, ICH, 5, J).map((z) => z.k)).toEqual(['c', 'b', 'a']);
    expect(passendeToken(liste, ICH, 10, J)).toEqual([]);
  });

  test('gerade ohne Platz, beendet oder durch die Umlaufabgabe zu wenig wert: der naechste', async () => {
    const w = await bereit(1);
    const gross = await token(w, 2 * DECKUNG);
    w.abgabe = 1;
    expect(await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: DECKUNG })).toMatchObject({ k: gross.k });
    const w2 = await bereit(1);
    const zwei = await token(w2);
    w2.kette.set(w2.k, { k: w2.k, tot: true, urteil: 'abgelaufen' });
    expect(await zahlenBeginnen(w2.u, { wallet: ICH, an: LADEN, betrag: BETRAG })).toMatchObject({ k: zwei.k });
    w2.kette.delete(zwei.k);
    const w3 = await bereit(1);
    w3.abgabe = 1;
    expect(await artVon(zahlenBeginnen(w3.u, { wallet: ICH, an: LADEN, betrag: DECKUNG }))).toBe('reihenfolge');
    expect((await bestandLesen(w3.u))[0].stand).toBe('bereit');
  });

  test('falscher Empfaenger oder Betrag, oder ein anderer Token auf der Kette: Es beginnt nichts', async () => {
    const w = await bereit(1);
    const faelle: [string, number, string][] = [['0x12', BETRAG, 'eingabe'], ['0x' + '0'.repeat(38) + '05', BETRAG, 'eingabe'], [LADEN, 0, 'eingabe'], [LADEN, -5, 'eingabe'], [LADEN, 1.5, 'eingabe'], [LADEN, NaN, 'reihenfolge'], [LADEN, DECKUNG + 1, 'reihenfolge']];
    for (const [an, betrag, art] of faelle) expect([an, betrag, await artVon(zahlenBeginnen(w.u, { wallet: ICH, an, betrag }))]).toEqual([an, betrag, art]);
    w.stoeren = (_, url) => (url.includes('/note?') ? (o) => ({ ...o, wurzel: 'cd'.repeat(32) }) : null);
    expect(await artVon(zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG }))).toBe('pruefung');
    w.stoeren = (_, url) => (url.includes('/note?') ? (o) => ({ ...o, wert_mikro: undefined }) : null);
    expect(await artVon(zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG }))).toBe('antwort');
    w.stoeren = () => null;
    expect((await bestandLesen(w.u))[0].stand).toBe('bereit');
    expect(await artVon(zahlSchritt(w.u, w.w, w.k))).toBe('reihenfolge');
  });
});

describe('Gestohlener Schluessel', () => {
  const fremd = (w: ZahlWelt & { k: string }) => {
    const t = w.kette.get(w.k)!;
    w.kette.set(w.k, { ...t, vorlage: { an: adresseVon(VAL[3]), betrag: DECKUNG, wechsel: adresseVon(VAL[3]), beginn: w.zeit, bindung: 'ee'.repeat(32), zeit: w.zeit } });
  };
  test('eine fremde Vorlage auf einem bereiten Token: Warnung statt Zahlung', async () => {
    const w = await bereit();
    fremd(w);
    const e = await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG }).catch((x) => x);
    expect(e).toBeInstanceOf(FremdeVorlage);
    expect((e as FremdeVorlage).k).toBe(w.k);
  });
  test('sie kommt der eigenen zuvor: y und x bleiben hier', async () => {
    const w = await bereit();
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
    fremd(w);
    for (let i = 0; i < 3; i++) expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'fremd', weiter: 'warten' });
    expect([w.offengelegt, w.vorlagen]).toEqual([[], []]);
    expect((await bestandLesen(w.u))[0].preisgegeben).toBeUndefined();
  });
});

describe('Wenn es nicht weitergeht', () => {
  test('die Kette lehnt die Vorlage ab: Grund nennen, weiter versuchen; Netz weg: Fehler', async () => {
    const w = await bereit();
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
    w.annahme = 409;
    const e = await zahlSchritt(w.u, w.w, w.k);
    expect(e).toMatchObject({ lage: 'ohne_vorlage', weiter: 'warten' });
    expect(e.hinweis).toContain('abgelehnt');
    w.annahme = 503;
    expect(await artVon(zahlSchritt(w.u, w.w, w.k))).toBe('netz');
    w.annahme = 200;
    expect((await durch(w)).lage).toBe('bezahlt');
    einmalBezahlt(w);
  });

  test('die Vorlage verfaellt, ohne in einen Block zu kommen: Der Token ist wieder bereit, aber erst, wenn es sicher ist', async () => {
    const w = await bereit();
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
    const gesendet = () => w.anfragen.filter((x) => x.endsWith('s_vorlegen')).length;
    w.annahme = 409;
    w.zeit = JETZT + 3000;
    await zahlSchritt(w.u, w.w, w.k);
    expect([gesendet(), VORLAGE_NICHT_MEHR]).toEqual([1, 3600 + 120 + 3600]);
    w.zeit = JETZT + 3001;
    await zahlSchritt(w.u, w.w, w.k);
    w.zeit = JETZT + VORLAGE_NICHT_MEHR;
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'ohne_vorlage', weiter: 'warten' });
    w.zeit += 1;
    w.knotenUhr = -1; // nur die Uhr des Geraets sagt "vorbei"
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'ohne_vorlage', weiter: 'warten' });
    w.knotenUhr = 0;
    const e = await zahlSchritt(w.u, w.w, w.k);
    expect(gesendet()).toBe(1);
    expect(e).toMatchObject({ lage: 'nicht_vorgelegt', weiter: 'fertig', token: { stand: 'bereit' } });
    expect([e.token.vorlage, e.token.salz]).toEqual([undefined, undefined]);
    w.annahme = 200;
    expect((await durch(w)).lage).toBe('bezahlt');
    einmalBezahlt(w);
  });

  test('sind y und x einmal hinausgegangen, wird der Token nie wieder bereit', async () => {
    const w = await bereit();
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
    await zahlSchritt(w.u, w.w, w.k);
    // Die Offenlegung kommt an, aber jede Antwort geht verloren; danach zeigt der Knoten einen Stand ohne Vorlage.
    const vorher = { ...w.kette.get(w.k)! };
    w.stoeren = (nr, url) => (url.endsWith('/zahlung') ? 'danach' : null);
    await zahlSchritt(w.u, w.w, w.k);
    expect(w.offengelegt.length).toBeGreaterThan(0);
    delete vorher.vorlage;
    w.kette.set(w.k, vorher);
    w.zeit = JETZT + VORLAGE_NICHT_MEHR + 1;
    w.stoeren = () => null;
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'ohne_vorlage', weiter: 'warten', token: { stand: 'vorgelegt', preisgegeben: true } });
    expect(await artVon(zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG }))).toBe('reihenfolge');
  });

  test('ohne gesicherten Merker gehen y und x nicht hinaus', async () => {
    const w = await bereit();
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
    await zahlSchritt(w.u, w.w, w.k);
    w.schreibfehler = w.schreibzahl + 1;
    await expect(zahlSchritt(w.u, w.w, w.k)).rejects.toThrow('App beendet');
    expect(w.offengelegt).toEqual([]);
  });

  test('die Validatoren melden, dass die Messung nicht besteht: gemerkt, nichts bezahlt', async () => {
    const w = await bereit();
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
    await zahlSchritt(w.u, w.w, w.k);
    w.stoeren = (_, url) => (url.includes('/zahlung') ? (o) => ({ ...o, durchgefallen: true, offengelegt: true }) : null);
    const e = await zahlSchritt(w.u, w.w, w.k);
    expect(e).toMatchObject({ lage: 'durchgefallen', weiter: 'warten', token: { stand: 'vorgelegt', durchgefallen: true } });
    // Am Ende der Laufzeit kommt der Wert zurueck.
    w.kette.set(w.k, { k: w.k, tot: true, urteil: 'abgelaufen' });
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'abgelaufen', weiter: 'warten', token: { stand: 'beendet', urteil: 'abgelaufen' } });
    expect((await durch(w)).lage).toBe('abgelaufen');
  });

  test('K steht (noch) nicht auf der Kette: warten, nichts aendern', async () => {
    const w = await bereit();
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
    w.kette.delete(w.k);
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'unbekannt', weiter: 'warten', token: { stand: 'vorgelegt' } });
    expect(w.vorlagen).toEqual([]);
  });

  test('eine andere Wallet legt nichts vor', async () => {
    const w = await bereit();
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
    w.schluessel = '98'.repeat(32);
    expect(await artVon(zahlSchritt(w.u, w.w, w.k))).toBe('reihenfolge');
    expect(w.vorlagen).toEqual([]);
  });
});

// Das Urteil steht im neuesten Block, und der kann zurueckfallen.
describe('Ein Urteil, das nicht stehen bleibt', () => {
  /** Zahlung bis zum ersten Urteil; `davor` ist der Stand der Kette kurz vorher. */
  async function geurteilt(spaet = false) {
    const w = await bereit();
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
    await zahlSchritt(w.u, w.w, w.k);
    if (spaet) w.zeit += 1801;
    const davor = { ...w.kette.get(w.k)! };
    let e = await zahlSchritt(w.u, w.w, w.k);
    if (e.token.stand !== 'beendet') e = await zahlSchritt(w.u, w.w, w.k);
    expect(e.token.stand).toBe('beendet');
    return { w, davor };
  }
  const jetzt = async (w: ZahlWelt) => (await bestandLesen(w.u))[0];

  test('bezahlt faellt zurueck: Die App legt von selbst noch einmal offen', async () => {
    const { w, davor } = await geurteilt();
    w.kette.set(w.k, davor);
    w.gebucht = {};
    w.zeit += 60;
    const e = await zahlSchritt(w.u, w.w, w.k);
    expect(e).toMatchObject({ weiter: 'warten', token: { stand: 'vorgelegt', preisgegeben: true } });
    expect([e.token.urteil, e.token.urteilSeit]).toEqual([undefined, undefined]);
    // Der Betrag steht nach wie vor fest: dieselbe Vorlage, derselbe Empfaenger.
    expect((await durch(w)).lage).toBe('bezahlt');
    einmalBezahlt(w);
  });

  test('auch die Vorlage faellt mit zurueck: Sie geht noch einmal hinaus, mit demselben Salz', async () => {
    const { w, davor } = await geurteilt();
    delete davor.vorlage;
    w.kette.set(w.k, davor);
    w.gebucht = {};
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'ohne_vorlage', token: { stand: 'vorgelegt' } });
    expect(w.vorlagen).toHaveLength(2);
    expect(w.vorlagen[1].quanten_w).toEqual(w.vorlagen[0].quanten_w);
    expect((await durch(w)).lage).toBe('bezahlt');
    expect(w.gebucht).toEqual({ [LADEN]: BETRAG, [ICH]: DECKUNG - BETRAG });
  });

  test('aus zurueck wird bezahlt: Die Frist beginnt neu', async () => {
    const { w } = await geurteilt(true);
    const seit = w.zeit;
    expect(await jetzt(w)).toMatchObject({ urteil: 'zurueck', urteilSeit: seit });
    w.zeit += FEST + 1;
    w.kette.set(w.k, { k: w.k, tot: true, urteil: 'eingeloest' });
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'bezahlt', weiter: 'warten', token: { urteil: 'bezahlt', urteilSeit: w.zeit } });
    expect((await jetzt(w)).salz).toBeDefined();
  });

  test('eine verstellte Uhr loescht nichts: weder die des Geraets noch die des Knotens allein', async () => {
    const { w } = await geurteilt();
    const seit = (await jetzt(w)).urteilSeit!;
    w.zeit = seit + FEST + 1;
    w.knotenUhr = -1;
    expect((await zahlSchritt(w.u, w.w, w.k)).weiter).toBe('warten');
    w.zeit = seit + 10;
    w.knotenUhr = 10_000;
    expect((await zahlSchritt(w.u, w.w, w.k)).weiter).toBe('warten');
    // Zurueckgestellt: Die Frist beginnt neu.
    w.knotenUhr = 0;
    w.zeit = seit - 100;
    await zahlSchritt(w.u, w.w, w.k);
    expect((await jetzt(w)).urteilSeit).toBe(seit - 100);
    w.zeit = seit - 100 + FEST;
    expect((await zahlSchritt(w.u, w.w, w.k)).weiter).toBe('warten');
    expect((await jetzt(w)).salz).toBeDefined();
  });

  test('die Kette hat den Token vergessen, bevor die App nachsah: unklar, nie „bezahlt“', async () => {
    const w = await bereit();
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
    await zahlSchritt(w.u, w.w, w.k);
    w.kette.delete(w.k);
    w.zeit = JETZT + AUSGABE_NICHT_MEHR;
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'unbekannt', weiter: 'warten', token: { stand: 'vorgelegt' } });
    w.zeit += 1;
    w.knotenUhr = -1;
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'unbekannt', token: { stand: 'vorgelegt' } });
    w.knotenUhr = 0;
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'unklar', weiter: 'warten', token: { stand: 'beendet', urteil: 'unklar' } });
    // Nennt sie doch noch ein Urteil, gilt das.
    w.kette.set(w.k, { k: w.k, tot: true, urteil: 'eingeloest' });
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'bezahlt', weiter: 'warten' });
    // Und das bleibt es, auch wenn sie es danach vergisst.
    w.kette.delete(w.k);
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'bezahlt', weiter: 'warten' });
    expect(await durch(w)).toMatchObject({ lage: 'bezahlt', weiter: 'fertig' });
  });

  // Ein Schritt fragt zweimal nach der Blockzeit, einmal je Frist: Der Knoten holt bei der ersten oder erst bei der zweiten auf.
  test.each([['vorlage', 1], ['vorlage', 2], ['token', 1], ['token', 2]] as const)('Missbrauch: Der Knoten holt genau bei der Frage nach der Blockzeit auf (%s fehlt, Frage %i): weder „nicht vorgelegt“ noch „unklar“, das Salz bleibt', async (fehlt, bei) => {
    const w = await bereit();
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
    await zahlSchritt(w.u, w.w, w.k);
    const da = w.kette.get(w.k)!;
    expect(da.vorlage).toBeDefined();
    // So kennt ihn der Knoten, solange ihm die Bloecke seither fehlen.
    const { vorlage: _v, ...ohne } = da;
    if (fehlt === 'token') w.kette.delete(w.k);
    else w.kette.set(w.k, ohne);
    w.zeit = JETZT + Math.max(AUSGABE_NICHT_MEHR, VORLAGE_NICHT_MEHR) + 1;
    w.rueckstand = w.zeit - JETZT;
    const vorher = await tokenHolen(w.u, w.k);
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: fehlt === 'token' ? 'unbekannt' : 'ohne_vorlage', token: { stand: 'vorgelegt' } });
    let gefragt = 0;
    w.stoeren = (_, url) => {
      if (url.endsWith('/health/combined') && ++gefragt === bei) {
        w.rueckstand = 0;
        w.kette.set(w.k, da);
      }
      return null;
    };
    const e = await zahlSchritt(w.u, w.w, w.k);
    expect(['nicht_vorgelegt', 'unklar', 'ohne_vorlage', 'unbekannt']).not.toContain(e.lage);
    expect(w.rueckstand).toBe(0);
    expect(await tokenHolen(w.u, w.k)).toMatchObject({ stand: 'vorgelegt', salz: vorher.salz, x: vorher.x, y: vorher.y });
  });

  test('Blockzeit nicht lesbar: Bezahlen geht weiter; ohne sie verfaellt nichts und wird nichts unklar oder geloescht', async () => {
    const w = await bereit();
    await zahlenBeginnen(w.u, { wallet: ICH, an: LADEN, betrag: BETRAG });
    await zahlSchritt(w.u, w.w, w.k);
    const da = w.kette.get(w.k)!;
    const { vorlage: _v, ...ohne } = da;
    w.zeit = JETZT + Math.max(AUSGABE_NICHT_MEHR, VORLAGE_NICHT_MEHR) + 1;
    w.stoeren = (_, url) => (url.endsWith('/health/combined') ? 'davor' : null);
    w.kette.set(w.k, ohne);
    expect(await artVon(zahlSchritt(w.u, w.w, w.k))).toBe('netz');
    w.kette.delete(w.k);
    expect(await artVon(zahlSchritt(w.u, w.w, w.k))).toBe('netz');
    expect(await tokenHolen(w.u, w.k)).toMatchObject({ stand: 'vorgelegt', salz: expect.any(String) });
    w.kette.set(w.k, { k: w.k, tot: true, urteil: 'eingeloest' });
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'bezahlt', weiter: 'warten' });
    w.zeit += FEST + 1;
    expect(await artVon(zahlSchritt(w.u, w.w, w.k))).toBe('netz');
    expect(await tokenHolen(w.u, w.k)).toMatchObject({ stand: 'beendet', urteil: 'bezahlt', salz: expect.any(String) });
    // Fiel der Block mit dem Urteil zurueck, laeuft die Zahlung auch ohne lesbare Blockzeit weiter.
    w.kette.set(w.k, da);
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ token: { stand: 'vorgelegt', salz: expect.any(String) }, weiter: 'warten' });
    w.kette.set(w.k, { k: w.k, tot: true, urteil: 'eingeloest' });
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'bezahlt', weiter: 'warten' });
    w.zeit += FEST + 1;
    w.stoeren = () => null;
    expect(await zahlSchritt(w.u, w.w, w.k)).toMatchObject({ lage: 'bezahlt', weiter: 'fertig' });
  });

  test('Aufraeumen nimmt keinen weg, der noch Geheimes haelt', async () => {
    const { w } = await geurteilt();
    const z = await jetzt(w);
    const { x: _x, salz: _s, urteilSeit: _t, ...alt } = z;
    for (let i = 0; i < BEENDETE_MAX + 2; i++) await tokenSichern(w.u, { ...alt, y: '', k: i.toString(16).padStart(64, '0') });
    await bestandAufraeumen(w.u);
    const liste = await bestandLesen(w.u);
    expect([liste.length, liste.filter(zahlungOffen).map((x) => x.k)]).toEqual([BEENDETE_MAX + 1, [w.k]]);
  });
});
