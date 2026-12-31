/**
 * lib/quantenSBezahlAblauf.ts gegen die nachgebaute Kette (hilfe/zahlungsWelt.ts):
 * Aus dem Tresor geht nie mehr, als die Person bestaetigt hat, zu jeder
 * Bestaetigung hoechstens einmal, und nichts wird
 * aufgegeben, ohne dass sie K und den Verlust gesehen hat.
 */
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));
import { adresseVon } from '../quantenS';
import { AngebotVeraltet, angebotHolen, freigeben, nachfuellen, pfandAngebot, zahlungAufgeben, type BezahlWege, type Rueckfrage } from '../quantenSBezahlAblauf';
import { ABWARTEN_VERSUCHE, Hindernis, bedarfFuer, pfandFuer, zielFuer, type HindernisWas } from '../quantenSDeckung';
import { AusgabeVerloren, ausgabeLesen, beginnen } from '../quantenSDienstAusgabe';
import { AUSGABE_ANKER, SCHLUESSEL, neu, vergessen, zustandAnzeigen } from '../quantenSInhaberin';
import { PFAENDER, PFAENDER_MAX } from '../quantenSPfandListe';
import { LAUFZEIT_MIN, VerlustBestaetigen, ZAHLUNG, ZahlungVerloren, handwegFrei, zahlungAbbrechen, zahlungErneuern, zahlungLesen, zahlungSchritt, zahlungZurueckholen } from '../quantenSZahlung';
import { AUSGEBER, DECKUNG, STELLEN, stelle } from './hilfe/dienstWelt';
import { AN, PFAND, freigeben as direktFreigeben, token, zahlungsWelt, type ZWelt } from './hilfe/zahlungsWelt';

const ICH = adresseVon(AUSGEBER);
const TRESOR = '0x' + '7e'.repeat(20);

interface Probe {
  w: ZWelt;
  b: BezahlWege;
  /** Mikro-AEQ im Tresor */
  tresor: { stand: number; adresse: string | null; ankunft: boolean };
  /** Was der Reihe nach geschah */
  folge: string[];
  /** je anstossen(): Stand die Zahlung da schon im Geraet? */
  angestossen: boolean[];
}
function probe(): Probe {
  const w = zahlungsWelt();
  const p = { w, folge: [], angestossen: [], tresor: { stand: 20_000_000, adresse: TRESOR, ankunft: true } } as unknown as Probe;
  p.b = {
    u: w.u,
    w: w.z,
    wallet: ICH,
    d: {
      guthaben: async (a) => (a === TRESOR ? p.tresor.stand : w.guthaben) / 1_000_000,
      tresor: async () => p.tresor.adresse,
      konto: async () => ({ art: 'mensch', aktiv: true, guthaben: 20, gebuehrenfrei_rest_monat: 1000 }),
    },
    entsperren: async () => void p.folge.push('entsperren'),
    ausTresor: async (t, an) => {
      p.folge.push(`tresor ${t.mikro} an ${an}`);
      p.tresor.stand -= t.mikro + t.gebuehr;
      if (p.tresor.ankunft) w.guthaben += t.mikro;
    },
    anstossen: () => void p.angestossen.push(w.u.speicher.daten.has(ZAHLUNG)),
  };
  return p;
}
const f = { an: AN, deckung: DECKUNG };
const freigegeben = async (p: Probe) => (await zahlungLesen(p.w.u))?.stand ?? null;

describe('Bezahlen', () => {
  test('Reicht die Wallet: Das Angebot nennt Betrag und Pfand, nichts kommt aus dem Tresor; nach der Bestaetigung laeuft es', async () => {
    const p = probe();
    const a = await angebotHolen(p.b, f);
    expect([a.an, a.deckung, a.pfand, a.plan.ausTresor]).toEqual([AN, DECKUNG, pfandFuer(DECKUNG), null]);
    expect([p.folge, await freigegeben(p)]).toEqual([[], null]);
    expect(p.angestossen).toEqual([]);
    await freigeben(p.b, a);
    expect([p.folge, await freigegeben(p)]).toEqual([['entsperren'], 'ausgabe']);
    expect(p.angestossen).toEqual([true]); // sonst begaenne sie erst mit der naechsten Runde
  });

  test('Das Angebot sagt, ob der neue Token ablaeuft; ohne klare Auskunft: nein, dann steht die strengere Warnung da', async () => {
    const p = probe();
    const jetzt = Math.floor(p.b.u.jetzt() / 1000);
    for (const [ab, laeuftAb] of [[undefined, false], [jetzt - 1, true], [jetzt - 86400, true], [jetzt, false], [jetzt + 1, false], [String(jetzt - 1), false], [-1, false], [0, false]]) {
      p.w.status = { je_eintrag_ab: ab };
      expect([ab, (await angebotHolen(p.b, f)).laeuftAb]).toEqual([ab, laeuftAb]);
    }
    // N2 der Pruefung von #268: Geht nur eine der beiden Uhren vor, ist der Stichtag noch nicht vorbei.
    p.w.status = { je_eintrag_ab: jetzt + 3600 };
    p.w.knotenUhr = 7200;
    expect((await angebotHolen(p.b, f)).laeuftAb).toBe(false);
    p.w.zeit += 7200;
    p.w.knotenUhr = -7200;
    expect((await angebotHolen(p.b, f)).laeuftAb).toBe(false);
    p.w.knotenUhr = 0;
    expect((await angebotHolen(p.b, f)).laeuftAb).toBe(true);
    p.w.stoeren = (_, url) => (url.endsWith('/status') ? 'davor' : null) as never;
    expect((await angebotHolen(p.b, f)).laeuftAb).toBe(false);
  });

  test('Fehlt Geld, kommt genau das Bestaetigte aus dem Tresor, vor dem Entsperren', async () => {
    const p = probe();
    p.w.guthaben = 1_000_000;
    const a = await angebotHolen(p.b, f);
    const mikro = zielFuer(DECKUNG) - 1_000_000;
    expect(a.plan.ausTresor).toMatchObject({ von: TRESOR, mikro });
    await freigeben(p.b, a);
    expect(p.folge).toEqual([`tresor ${mikro} an ${ICH}`, 'entsperren']);
    expect([await freigegeben(p), p.w.guthaben]).toEqual(['ausgabe', zielFuer(DECKUNG)]);
  });

  test('Kommt das Geld eines ersten Versuchs an, waehrend die Person das zweite Angebot bestaetigt, sendet es nicht noch einmal', async () => {
    const p = probe();
    p.w.guthaben = 1_000_000;
    const a = await angebotHolen(p.b, f);
    p.tresor.ankunft = false;
    await expect(freigeben(p.b, a)).rejects.toThrow('noch nicht auf der Wallet');
    expect([p.folge.length, await freigegeben(p), p.angestossen]).toEqual([1, null, []]);
    const zweites = await angebotHolen(p.b, f);
    expect(zweites.plan.ausTresor).toEqual(a.plan.ausTresor);
    p.w.guthaben += a.plan.ausTresor!.mikro;
    await freigeben(p.b, zweites);
    expect([p.folge.length, p.folge[1], await freigegeben(p)]).toEqual([2, 'entsperren', 'ausgabe']);
  });

  test.each<[string, (p: Probe) => void]>([
    ['fehlt inzwischen mehr', (p) => (p.w.guthaben -= 1)],
    ['ist der Tresor ein anderer', (p) => (p.b.d.tresor = async () => '0x' + '7f'.repeat(20))],
    ['kostet es inzwischen Gebuehr', (p) => (p.b.d.konto = async () => ({ art: 'frei', aktiv: false, guthaben: 20 }))],
  ])('%s, sendet es nichts und gibt nichts frei', async (_, aendern) => {
    const p = probe();
    p.w.guthaben = 1_000_000;
    const { guthaben } = p.b.d;
    p.b.d.guthaben = async (a) => (a === ICH ? guthaben(a) : 20);
    const a = await angebotHolen(p.b, f);
    aendern(p);
    await expect(freigeben(p.b, a)).rejects.toBeInstanceOf(AngebotVeraltet);
    expect([p.folge, await freigegeben(p)]).toEqual([[], null]);
  });

  test('Brauchte es beim Bestaetigen nichts aus dem Tresor, geht ohne neue Bestaetigung auch nichts heraus', async () => {
    const p = probe();
    const a = await angebotHolen(p.b, f);
    p.w.guthaben = bedarfFuer(DECKUNG) - 1;
    await expect(freigeben(p.b, a)).rejects.toBeInstanceOf(AngebotVeraltet);
    expect([p.folge, await freigegeben(p)]).toEqual([[], null]);
  });

  test('Scheitert der Tresor oder lehnt die Person das Entsperren ab, ist nichts freigegeben', async () => {
    const p = probe();
    p.w.guthaben = 1_000_000;
    const a = await angebotHolen(p.b, f);
    const { ausTresor } = p.b;
    p.b.ausTresor = async () => { throw new Error('abgelehnt'); };
    await expect(freigeben(p.b, a)).rejects.toThrow('abgelehnt');
    p.b.ausTresor = ausTresor;
    p.b.entsperren = async () => { throw new Error('gesperrt'); };
    await expect(freigeben(p.b, await angebotHolen(p.b, f))).rejects.toThrow('gesperrt');
    expect(await freigegeben(p)).toBeNull();
  });

  test('Kommt das Geld nie an, wartet es begrenzt', async () => {
    const p = probe();
    p.w.guthaben = 1_000_000;
    p.tresor.ankunft = false;
    let gewartet = 0;
    p.b.u = { ...p.b.u, warten: async () => void gewartet++ };
    const a = await angebotHolen(p.b, f);
    await expect(freigeben(p.b, a)).rejects.toThrow('noch nicht auf der Wallet');
    expect(gewartet).toBe(ABWARTEN_VERSUCHE - 1);
  });
});

describe('Pruefung von #257: Eine Bestaetigung gilt einmal', () => {
  const ausTresor = (p: Probe) => p.folge.filter((x) => x.startsWith('tresor'));
  /** Wallet mit zu wenig Geld: Jede Zahlung braucht den Tresor. */
  const knapp = () => {
    const p = probe();
    p.w.guthaben = 1_000_000;
    return p;
  };

  test('Dasselbe Angebot zweimal zugleich: Der Tresor sendet einmal, und es gibt eine Zahlung', async () => {
    const p = knapp();
    const a = await angebotHolen(p.b, f);
    const r = await Promise.allSettled([freigeben(p.b, a), freigeben(p.b, a)]);
    expect(r.map((x) => x.status)).toEqual(['fulfilled', 'rejected']);
    expect((r[1] as PromiseRejectedResult).reason).toBeInstanceOf(AngebotVeraltet);
    expect([ausTresor(p).length, p.tresor.stand]).toEqual([1, 20_000_000 - a.plan.ausTresor!.mikro]);
  });

  test('Zwei bestaetigte Angebote zugleich: Das zweite sendet nichts, denn es laeuft schon eine Zahlung', async () => {
    const p = knapp();
    const [a, b] = [await angebotHolen(p.b, f), await angebotHolen(p.b, f)];
    const r = await Promise.allSettled([freigeben(p.b, a), freigeben(p.b, b)]);
    expect((r[1] as PromiseRejectedResult).reason.message).toContain('schon eine Zahlung');
    expect(ausTresor(p)).toHaveLength(1);
  });

  test('Dasselbe Angebot noch einmal, waehrend die Zahlung laeuft und nach ihrem Ende: Es sendet nichts und bezahlt nichts', async () => {
    const p = knapp();
    const a = await angebotHolen(p.b, f);
    await freigeben(p.b, a);
    p.w.guthaben = 1_000_000;
    await expect(freigeben(p.b, a)).rejects.toBeInstanceOf(AngebotVeraltet);
    await zahlungAbbrechen(p.w.u);
    await zahlungAbbrechen(p.w.u);
    expect(await zahlungLesen(p.w.u)).toBeNull();
    await expect(freigeben(p.b, a)).rejects.toBeInstanceOf(AngebotVeraltet);
    expect([ausTresor(p).length, await freigegeben(p)]).toEqual([1, null]);
  });

  test('Ein Angebot, das nicht so vorlag, gilt nicht', async () => {
    const p = knapp();
    const a = await angebotHolen(p.b, f);
    for (const x of [{ ...a }, { ...a, deckung: 2 * DECKUNG }, { ...a, an: stelle('32') }]) await expect(freigeben(p.b, x)).rejects.toBeInstanceOf(AngebotVeraltet);
    expect([p.folge, await freigegeben(p)]).toEqual([[], null]);
  });

  test('Was vorlag, laesst sich nicht mehr aendern, weder Betrag und Adresse noch der Plan; der Auftrag des Aufrufers bleibt frei (Pruefung von #258)', async () => {
    const p = knapp();
    const an = { ...AN };
    const a = await angebotHolen(p.b, { an, deckung: DECKUNG });
    const vorher = JSON.stringify(a, (_k, x) => (typeof x === 'bigint' ? String(x) : x));
    for (const aendern of [
      () => { a.deckung = 2 * DECKUNG; },
      () => { a.an = stelle('32'); },
      () => { a.an.adresse = stelle('32').adresse; },
      () => { a.plan.ausgeber = stelle('32').adresse; },
      () => { a.plan.ausTresor = null; },
      () => { a.plan.ausTresor!.mikro *= 2; },
    ]) {
      try {
        aendern();
      } catch (e) {
        expect(e).toBeInstanceOf(TypeError); // nur im strengen Modus; sonst wirkt es nicht
      }
    }
    expect(JSON.stringify(a, (_k, x) => (typeof x === 'bigint' ? String(x) : x))).toBe(vorher);
    expect([a.plan.ausTresor !== null, Object.isFrozen(an)]).toEqual([true, false]);
    await freigeben(p.b, a);
    expect(await zahlungLesen(p.w.u)).toMatchObject({ an: AN, deckung: DECKUNG });
  });

  test.each<[string, (p: Probe) => void | Promise<void>, string]>([
    ['ist die empfangende Person kein Mensch mehr', (p) => void p.w.menschen.delete(AN.adresse), 'empfangende Wallet ist kein'],
    ['liegt inzwischen eine Ausgabe von Hand im Geraet', async (p) => {
      p.w.guthaben = 10_000_000;
      await beginnen(p.w.u, p.w.w, p.w.f);
      p.w.guthaben = 1_000_000;
    }, 'liegt schon'],
  ])('Zwischen Angebot und Bestaetigung %s: Der Tresor sendet nichts', async (_, aendern, grund) => {
    const p = knapp();
    const a = await angebotHolen(p.b, f);
    await aendern(p);
    await expect(freigeben(p.b, a)).rejects.toThrow(grund);
    expect(p.folge).toEqual([]);
  });

  test('Wechselt die Wallet nach der Bestaetigung, bezahlt die neue nicht; wechselt sie vorher, sendet auch der Tresor nichts', async () => {
    const andere = stelle('44');
    const p = probe();
    p.w.menschen.add(andere.adresse);
    const a = await angebotHolen(p.b, f);
    p.w.w.wallet.entsperren = p.w.z.wallet.entsperren = async () => ({ privateKey: '0x' + '44'.repeat(32) });
    await expect(freigeben(p.b, a)).rejects.toThrow('gewechselt');
    expect([await freigegeben(p), await ausgabeLesen(p.w.u)]).toEqual([null, null]);
    const q = knapp();
    q.w.menschen.add(andere.adresse);
    const x = await angebotHolen(q.b, f);
    q.b.wallet = andere.adresse;
    await expect(freigeben(q.b, x)).rejects.toBeInstanceOf(AngebotVeraltet);
    expect([q.folge, await freigegeben(q)]).toEqual([[], null]);
  });
});

test('Laeuft eine Zahlung oder ist sie nicht lesbar, geht von Hand nichts; vorher und danach schon', async () => {
  const p = probe();
  const { u } = p.w;
  await handwegFrei(u);
  await direktFreigeben(p.w);
  await expect(handwegFrei(u)).rejects.toThrow('laeuft eine Zahlung');
  await zahlungZurueckholen(u);
  await expect(handwegFrei(u)).rejects.toThrow('laeuft eine Zahlung');
  await zahlungAbbrechen(u);
  expect(await freigegeben(p)).toBe('beendet');
  await handwegFrei(u);
  await u.speicher.schreiben(ZAHLUNG, '{kaputt', false);
  await expect(handwegFrei(u)).rejects.toThrow('beschaedigt');
});

describe('Vor dem Angebot', () => {
  test.each<[string, (p: Probe) => Partial<typeof f> | void | Promise<void>, string, HindernisWas | undefined]>([
    ['an sich selbst', () => ({ an: stelle('99') }), 'eigene Wallet', 'selbst'],
    ['an keinen Menschen', () => ({ an: stelle('32') }), 'empfangende Wallet ist kein', 'empfaenger'],
    ['mit fremdem Schluessel', () => ({ an: { adresse: AN.adresse, schluessel: stelle('32').schluessel } }), 'gehoert nicht', undefined],
    ['zu wenig', () => ({ deckung: 999_999 }), 'mindestens', undefined],
    ['die eigene Wallet ist kein Mensch', (p) => void p.w.menschen.delete(ICH), 'die Wallet ist kein', 'absender'],
    ['es laeuft schon eine Zahlung', async (p) => void (await direktFreigeben(p.w)), 'schon eine Zahlung', undefined],
    ['es liegt schon eine Ausgabe im Geraet', async (p) => void (await beginnen(p.w.u, p.w.w, p.w.f)), 'liegt schon', 'belegt'],
    ['zu viele Pfaender sind offen', (p) => p.w.u.ablage.schreiben(PFAENDER, JSON.stringify(Array.from({ length: PFAENDER_MAX }, (_, i) => ({ k: String(i).padStart(64, '0'), zeit: 1 }))), false), 'offene Pfaender', 'pfaender'],
    ['die Wallet reicht nicht, und es gibt keinen Tresor', (p) => void ((p.w.guthaben = 1), (p.tresor.adresse = null)), 'reicht', 'guthaben'],
    ['Wallet und Tresor reichen nicht', (p) => void ((p.w.guthaben = 1), (p.tresor.stand = 1)), 'reicht', 'guthaben'],
  ])('%s: kein Angebot, nichts gesendet, niemand gefragt', async (_, stellen, grund, was) => {
    const p = probe();
    const anders = (await stellen(p)) ?? {};
    const vorher = [...p.w.u.speicher.daten, ...p.w.u.ablage.daten];
    p.w.w.wallet.entsperren = async () => { throw new Error('gefragt'); };
    const e = await angebotHolen(p.b, { ...f, ...anders }).catch((x) => x);
    expect([e.message, e instanceof Hindernis ? e.was : undefined]).toEqual([expect.stringContaining(grund), was]); // das Wort, zu dem die Seite einen Satz hat
    expect([p.folge, [...p.w.u.speicher.daten, ...p.w.u.ablage.daten]]).toEqual([[], vorher]);
  });

  test('Der Rest einer Freigabe, die nicht zu Ende kam, haelt das naechste Angebot nicht auf', async () => {
    const p = probe();
    await direktFreigeben(p.w);
    const z = await zahlungLesen(p.w.u);
    await p.w.u.speicher.schreiben(ZAHLUNG, JSON.stringify({ ...z, stand: 'aufgeben', ergebnis: 'abgebrochen' }), false);
    // Was mit dem Rest nichts zu tun hat, prueft es trotzdem (Pruefung von #257).
    await expect(angebotHolen(p.b, { ...f, an: stelle('99') })).rejects.toThrow('eigene Wallet');
    await expect(angebotHolen(p.b, { ...f, an: stelle('32') })).rejects.toThrow('empfangende Wallet ist kein');
    const a = await angebotHolen(p.b, f);
    await freigeben(p.b, a);
    expect(await freigegeben(p)).toBe('ausgabe');
  });
});

describe('Nachfuellen fuers Pfand', () => {
  /** Der Token ist ausgegeben und abgeholt; zum Binden fehlt das Geld. */
  async function ohnePfand(): Promise<Probe> {
    const p = probe();
    await direktFreigeben(p.w);
    for (let i = 0; i < 20 && (await freigegeben(p)) !== 'bezahlen'; i++) await zahlungSchritt(p.w.u, p.w.z);
    p.w.guthaben = 0;
    expect(await zahlungSchritt(p.w.u, p.w.z)).toMatchObject({ stand: 'bezahlen', weiter: 'aufladen', pfand: PFAND });
    return p;
  }
  const binden = (p: Probe) => zahlungSchritt(p.w.u, p.w.z);
  const holen = async (p: Probe) => (await pfandAngebot(p.b, DECKUNG))!;

  test('Nur das Pfand, nur das Bestaetigte, und danach bindet der Lauf', async () => {
    const p = await ohnePfand();
    const plan = await holen(p);
    expect([plan.bedarf, plan.ausTresor?.mikro]).toEqual([PFAND, plan.ziel]);
    expect(plan.ziel).toBeLessThan(bedarfFuer(DECKUNG));
    const [zweiter, teurer] = [await holen(p), await holen(p)];
    await nachfuellen(p.b, plan);
    expect([p.folge, p.w.guthaben, p.angestossen]).toEqual([[`tresor ${plan.ziel} an ${ICH}`], plan.ziel, [true]]);
    await nachfuellen(p.b, zweiter); // schon da
    p.w.guthaben = 0;
    p.b.d.konto = async () => ({ art: 'frei', aktiv: false, guthaben: 20 });
    await expect(nachfuellen(p.b, teurer)).rejects.toBeInstanceOf(AngebotVeraltet);
    expect(p.folge).toHaveLength(1);
    p.w.guthaben = plan.ziel;
    expect(await binden(p)).toMatchObject({ stand: 'zugestellt' });
  });

  test('Pruefung von #257: Derselbe Plan noch einmal, zugleich oder spaeter, sendet nichts', async () => {
    const p = await ohnePfand();
    const plan = await holen(p);
    const r = await Promise.allSettled([nachfuellen(p.b, plan), nachfuellen(p.b, plan)]);
    expect((r[1] as PromiseRejectedResult).reason).toBeInstanceOf(AngebotVeraltet);
    p.w.guthaben = 0;
    await expect(nachfuellen(p.b, plan)).rejects.toBeInstanceOf(AngebotVeraltet);
    expect(p.folge).toHaveLength(1);
  });

  test('Pruefung von #257: Ist das Pfand gebunden oder gibt es keine Zahlung dazu, sendet auch ein bestaetigter Plan nichts mehr', async () => {
    const p = await ohnePfand();
    const [plan, zweiter] = [await holen(p), await holen(p)];
    expect(await pfandAngebot(p.b, DECKUNG + 1)).toBeNull();
    expect(await pfandAngebot({ ...p.b, wallet: stelle('44').adresse }, DECKUNG)).toBeNull();
    await nachfuellen(p.b, plan);
    await binden(p);
    expect(p.w.gebunden).toHaveLength(1);
    p.w.guthaben = 0;
    await expect(nachfuellen(p.b, zweiter)).rejects.toBeInstanceOf(AngebotVeraltet);
    expect(await pfandAngebot(p.b, DECKUNG)).toBeNull();
    expect(await pfandAngebot(probe().b, DECKUNG)).toBeNull();
    expect(p.folge).toHaveLength(1);
  });

  test('Auch zum Zurueckholen braucht es das Pfand; vor dem Abholen und fuer einen anderen Token im Geraet nicht', async () => {
    const p = await ohnePfand();
    await zahlungZurueckholen(p.w.u);
    const plan = await holen(p);
    await nachfuellen(p.b, plan);
    expect([p.folge.length, await freigegeben(p)]).toEqual([1, 'zurueckholen']);
    p.w.guthaben = 0;
    p.w.u.speicher.daten.delete(SCHLUESSEL);
    await vergessen(p.w.u, { tokenAufgeben: token(p.w).k });
    await neu(p.w.u, 1104, 1, STELLEN, p.w.f.validatoren);
    expect(await pfandAngebot(p.b, DECKUNG)).toBeNull();
    const frisch = probe();
    await direktFreigeben(frisch.w);
    expect(await pfandAngebot(frisch.b, DECKUNG)).toBeNull();
  });

  test('N1 der Pruefung von #268: Bindet das Zurueckholen kurz vor dem Ende der Laufzeit nichts mehr, geht dafuer auch kein Geld aus dem Tresor', async () => {
    const p = await ohnePfand();
    p.w.zeit += 40 * 86400;
    const ab = p.w.zeit + 3600;
    Object.assign(token(p.w), { laeuft_ab: ab });
    await zahlungZurueckholen(p.w.u);
    const [plan, zweiter] = [await holen(p), await holen(p)];
    p.w.zeit += 1;
    expect(await pfandAngebot(p.b, DECKUNG)).toBeNull();
    await expect(nachfuellen(p.b, plan)).rejects.toBeInstanceOf(AngebotVeraltet);
    expect([p.folge, (await binden(p)).weiter]).toEqual([[], 'warten']);
    // Reicht die Zeit noch, geht es wie bisher.
    p.w.zeit -= 1;
    await nachfuellen(p.b, zweiter);
    expect(p.folge).toHaveLength(1);
    await binden(p);
    expect(p.w.gebunden).toHaveLength(1);
  });

  test('Beim Bezahlen bindet der Schritt auch kurz vor dem Ende; dann gibt es auch das Nachfuellen', async () => {
    const p = await ohnePfand();
    p.w.zeit += 40 * 86400;
    Object.assign(token(p.w), { laeuft_ab: p.w.zeit + 90 * 86400 });
    await zahlungErneuern(p.w.u, p.w.z);
    Object.assign(token(p.w), { laeuft_ab: p.w.zeit + 60 });
    expect(await binden(p)).toMatchObject({ stand: 'bezahlen', weiter: 'aufladen' });
    expect(await pfandAngebot(p.b, DECKUNG)).not.toBeNull();
  });

  test('Liegt das Pfand schon, holt auch das Zurueckholen keines mehr aus dem Tresor', async () => {
    const p = await ohnePfand();
    await zahlungZurueckholen(p.w.u);
    const [plan, zweiter] = [await holen(p), await holen(p)];
    await nachfuellen(p.b, plan);
    p.w.stoeren = (_, url) => (url.endsWith('/s_waehlen') ? 'davor' : null) as never;
    await binden(p).catch(() => undefined);
    p.w.stoeren = () => null;
    p.w.guthaben = 0;
    expect([p.w.gebunden.length, p.w.gewaehlt.length, await freigegeben(p)]).toEqual([1, 0, 'zurueckholen']);
    expect(await pfandAngebot(p.b, DECKUNG)).toBeNull();
    await expect(nachfuellen(p.b, zweiter)).rejects.toBeInstanceOf(AngebotVeraltet);
    expect(p.folge).toHaveLength(1);
  });

  test('Ist die Wallet nach der Bestaetigung eine andere, sendet es nichts', async () => {
    const p = await ohnePfand();
    const plan = await holen(p);
    p.b.wallet = stelle('44').adresse;
    await expect(nachfuellen(p.b, plan)).rejects.toBeInstanceOf(AngebotVeraltet);
    expect(p.folge).toEqual([]);
  });

  test('Bindet der Lauf, sobald das Geld da ist, und das Guthaben sinkt wieder, ist es trotzdem angekommen', async () => {
    const p = await ohnePfand();
    const plan = await holen(p);
    const { ausTresor } = p.b;
    p.b.ausTresor = async (t, an) => {
      await ausTresor(t, an);
      await binden(p);
    };
    await nachfuellen(p.b, plan);
    expect([p.w.gebunden.length, p.w.guthaben < PFAND]).toEqual([1, true]);
  });

  test('Kommt das Geld nicht an, sagt es das', async () => {
    const p = await ohnePfand();
    p.tresor.ankunft = false;
    await expect(nachfuellen(p.b, await holen(p))).rejects.toThrow('noch nicht auf der Wallet');
    expect(p.angestossen).toEqual([]);
  });
});

describe('Aufgeben', () => {
  const fragen: Rueckfrage[] = [];
  const sagt = (...a: boolean[]) => async (r: Rueckfrage) => {
    fragen.push(r);
    return a.shift() ?? false;
  };
  beforeEach(() => void (fragen.length = 0));
  const ausgegeben = async (w: ZWelt) => {
    await direktFreigeben(w);
    for (let i = 0; i < 20 && !w.ausgaben.length; i++) await zahlungSchritt(w.u, w.z);
  };
  const inhalt = (w: ZWelt) => [...w.u.speicher.daten, ...w.u.ablage.daten];

  test('Ist nichts gebunden, fragt es nicht', async () => {
    const w = zahlungsWelt();
    await direktFreigeben(w);
    expect(await zahlungAufgeben(w.u, sagt())).toBe('erledigt');
    expect([fragen, (await zahlungLesen(w.u))?.ergebnis, await ausgabeLesen(w.u)]).toEqual([[], 'abgebrochen', null]);
  });

  test('Laesst sich der Token noch verwenden, fragt es nicht und aendert nichts', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    const vorher = inhalt(w);
    await expect(zahlungAufgeben(w.u, sagt(true, true))).rejects.toThrow('noch verwenden');
    expect([fragen, inhalt(w)]).toEqual([[], vorher]);
  });

  test('Schluessel verloren: Die Rueckfrage nennt K und den Betrag; ohne ein Ja bleibt alles', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    w.u.speicher.daten.delete(SCHLUESSEL);
    const vorher = inhalt(w);
    const frage = { art: 'verlust', k: token(w).k, deckung: DECKUNG, pfand: 0, gesendet: false, laeuftAb: null };
    expect(await zahlungAufgeben(w.u, sagt(false))).toBe('nein');
    expect([fragen, inhalt(w)]).toEqual([[frage], vorher]);
    expect(await zahlungAufgeben(w.u, sagt(true))).toBe('erledigt');
    expect([fragen[1], (await zahlungLesen(w.u))?.ergebnis]).toEqual([frage, 'verloren']);
  });

  test('Laeuft der Token ab, sagt die Rueckfrage, wann der Wert zurueckkommt; eine unglaubhafte Zeit gilt nicht', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    w.u.speicher.daten.delete(SCHLUESSEL);
    const { zeit } = (await zahlungLesen(w.u))!;
    const frueh = zeit + LAUFZEIT_MIN;
    const nennen: [unknown, number | null][] = [
      [zeit + 90 * 86400, zeit + 90 * 86400], [frueh, frueh], [frueh - 1, null], [253_402_300_799, 253_402_300_799], [253_402_300_800, null],
      [undefined, null], [null, null], [String(frueh), null], [frueh + 0.5, null], [-1, null],
    ];
    for (const [sagtKnoten] of nennen) {
      Object.assign(token(w), { laeuft_ab: sagtKnoten });
      expect(await zahlungAufgeben(w.u, sagt(false))).toBe('nein');
    }
    expect(fragen.map((r) => r.art === 'verlust' && r.laeuftAb)).toEqual(nennen.map(([, laeuftAb]) => laeuftAb));
  });

  test('Ging die Vorlage schon hinaus, sagt die Rueckfrage es, und auch das Pfand', async () => {
    const w = zahlungsWelt();
    await direktFreigeben(w);
    for (let i = 0; i < 20 && !w.briefe.length; i++) await zahlungSchritt(w.u, w.z);
    w.u.speicher.daten.delete(SCHLUESSEL);
    w.u.ablage.daten.delete('aequitas.quantenS.zahlung.vorlage');
    expect(await zahlungAufgeben(w.u, sagt(false))).toBe('nein');
    const frage = { art: 'verlust', k: token(w).k, deckung: DECKUNG, pfand: PFAND, gesendet: true, laeuftAb: null };
    // Verschweigt der Knoten das Pfand oder nennt er zu wenig, steht das volle da; nennt er mehr, gilt das.
    const nennen: [unknown, number][] = [[undefined, PFAND], [0, PFAND], [PFAND - 1, PFAND], [-PFAND, PFAND], ['viel', PFAND], [PFAND + 1, PFAND + 1]];
    for (const [sagtKnoten] of nennen) {
      Object.assign(token(w), { pfand_inhaberin: sagtKnoten });
      expect(await zahlungAufgeben(w.u, sagt(false))).toBe('nein');
    }
    expect(fragen).toEqual([frage, ...nennen.map(([, pfand]) => ({ ...frage, pfand }))]);
  });

  test('Zustand der Ausgabe verloren: erst das eine, dann das andere, jedes einmal', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    const { k } = token(w);
    w.u.ablage.daten.clear();
    const vorher = inhalt(w);
    expect(await zahlungAufgeben(w.u, sagt(false))).toBe('nein');
    expect(await zahlungAufgeben(w.u, sagt(true, false))).toBe('nein');
    expect(inhalt(w)).toEqual(vorher);
    expect(await zahlungAufgeben(w.u, sagt(true, true))).toBe('erledigt');
    expect(fragen.map((r) => (r.art === 'verlust' ? r.k : r.art))).toEqual(['beschaedigt', 'beschaedigt', k, 'beschaedigt', k]);
  });

  test('H4: Der Rest einer Ausgabe ohne Zahlung sperrt jede neue, bis die Person ihn wegraeumt', async () => {
    const p = probe();
    await p.w.u.speicher.schreiben(AUSGABE_ANKER, 'kaputt', false);
    await expect(angebotHolen(p.b, f)).rejects.toThrow();
    expect(await zahlungAufgeben(p.w.u, sagt(false))).toBe('nein');
    await expect(angebotHolen(p.b, f)).rejects.toThrow();
    expect(await zahlungAufgeben(p.w.u, sagt(true))).toBe('erledigt');
    expect(fragen).toEqual([{ art: 'beschaedigt', verlust: true }, { art: 'beschaedigt', verlust: true }]);
    expect((await angebotHolen(p.b, f)).deckung).toBe(DECKUNG);
  });

  test('Ohne Zahlung fragt es nicht und laesst eine Ausgabe von Hand liegen', async () => {
    const w = zahlungsWelt();
    expect(await zahlungAufgeben(w.u, sagt())).toBe('erledigt');
    await beginnen(w.u, w.w, { ...w.f, stellen: STELLEN });
    const vorher = inhalt(w);
    expect(await zahlungAufgeben(w.u, sagt())).toBe('belegt');
    expect([fragen, inhalt(w)]).toEqual([[], vorher]);
  });

  test('Nur der Eintrag der Zahlung ist kaputt: vor dem Einreichen ist danach alles frei', async () => {
    const w = zahlungsWelt();
    await direktFreigeben(w);
    await zahlungSchritt(w.u, w.z);
    await w.u.speicher.schreiben(ZAHLUNG, 'kaputt', false);
    expect(await zahlungAufgeben(w.u, sagt(true))).toBe('erledigt');
    expect([fragen, (await zahlungLesen(w.u))?.ergebnis, await ausgabeLesen(w.u), await zustandAnzeigen(w.u), w.ausgaben.length]).toEqual([[{ art: 'beschaedigt', verlust: false }], 'abgebrochen', null, null, 0]);
  });

  test.each<[string, (w: ZWelt) => Promise<void>]>([
    ['ist kaputt', (w) => w.u.speicher.schreiben(ZAHLUNG, 'kaputt', false)],
    ['fehlt', (w) => w.u.speicher.loeschen(ZAHLUNG)],
  ])('Der Eintrag der Zahlung %s, der Token ist schon ausgegeben: Er kommt auf die eigene Wallet zurueck, bezahlt wird nichts', async (_, schaden) => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    await schaden(w);
    expect(await zahlungAufgeben(w.u, sagt(true))).toBe('erledigt');
    expect(await zahlungLesen(w.u)).toMatchObject({ stand: 'ausgabe', zurueck: true, k: token(w).k, an: AN, deckung: DECKUNG, ausgeber: ICH });
    for (let i = 0; i < 20 && !token(w).anmeldung; i++) await zahlungSchritt(w.u, w.z);
    expect([token(w).anmeldung?.stelle, w.briefe.length, w.ausgaben.length]).toEqual([ICH, 0, 1]);
  });

  test('Pruefung von #257: Fehlt der Eintrag der Zahlung ganz, ist ihre Ausgabe keine Sackgasse: Es fragt, und danach ist alles frei', async () => {
    const p = probe();
    await direktFreigeben(p.w);
    await zahlungSchritt(p.w.u, p.w.z);
    await p.w.u.speicher.loeschen(ZAHLUNG);
    await expect(angebotHolen(p.b, f)).rejects.toBeInstanceOf(ZahlungVerloren); // daran erkennt die Seite, dass Aufgeben hilft
    const vorher = inhalt(p.w);
    expect(await zahlungAufgeben(p.w.u, sagt(false))).toBe('nein');
    expect(inhalt(p.w)).toEqual(vorher);
    expect(await zahlungAufgeben(p.w.u, sagt(true))).toBe('erledigt');
    expect(fragen).toEqual([{ art: 'beschaedigt', verlust: false }, { art: 'beschaedigt', verlust: false }]);
    expect([await freigegeben(p), await zustandAnzeigen(p.w.u), p.w.ausgaben.length]).toEqual(['beendet', null, 0]);
    expect((await angebotHolen(p.b, f)).deckung).toBe(DECKUNG);
  });

  test.each<[string, number, string]>([
    ['ohne Bestellung im Geraet: danach ist es frei', 0, 'erledigt'],
    ['mit ihrer Bestellung im Geraet: Die sperrt weiter, und es sagt das', 1, 'belegt'],
  ])('Pruefung von #257: Zahlung und Ausgabe beide kaputt, %s', async (_, schritte, ergebnis) => {
    const p = probe();
    await direktFreigeben(p.w);
    for (let i = 0; i < schritte; i++) await zahlungSchritt(p.w.u, p.w.z);
    await p.w.u.speicher.schreiben(ZAHLUNG, 'kaputt', false);
    await p.w.u.speicher.schreiben(AUSGABE_ANKER, 'kaputt', false);
    const bestellt = await zustandAnzeigen(p.w.u);
    expect(bestellt === null).toBe(schritte === 0);
    expect(await zahlungAufgeben(p.w.u, sagt(true))).toBe(ergebnis);
    expect([fragen, await zahlungLesen(p.w.u), await ausgabeLesen(p.w.u), await zustandAnzeigen(p.w.u)]).toEqual([[{ art: 'beschaedigt', verlust: true }], null, null, bestellt]);
    if (ergebnis === 'erledigt') expect((await angebotHolen(p.b, f)).deckung).toBe(DECKUNG);
    else await expect(angebotHolen(p.b, f)).rejects.toThrow('liegt schon');
  });

  test('Pruefung von #257: Ist nur die Ausgabe verloren und K noch unbekannt, nennt die Rueckfrage den Betrag, der verloren sein kann', async () => {
    const w = zahlungsWelt();
    await direktFreigeben(w);
    w.u.ablage.daten.clear();
    expect(await zahlungAufgeben(w.u, sagt(true))).toBe('erledigt');
    expect([fragen, (await zahlungLesen(w.u))?.ergebnis]).toEqual([[{ art: 'beschaedigt', verlust: true, deckung: DECKUNG }], 'verloren']);
  });

  test('Laesst sich danach nur gerade nicht lesen, ob das Geraet frei ist, sagt es nicht, dass es das ist', async () => {
    const w = zahlungsWelt();
    const { lesen } = w.u.speicher;
    let mal = 0;
    w.u.speicher.lesen = async (n) => {
      if (n === AUSGABE_ANKER && mal++) throw new Error('gesperrt');
      return lesen(n);
    };
    await expect(zahlungAufgeben(w.u, sagt())).rejects.toThrow('gesperrt');
  });

  test.each<[string, () => Error]>([
    ['Zahlung beschaedigt', () => new ZahlungVerloren('kaputt', 'zustand_unlesbar')],
    ['Ausgabe beschaedigt', () => new AusgabeVerloren('kaputt', 'zustand_unlesbar')],
    ['Token nur noch aufzugeben', () => new VerlustBestaetigen('ab'.repeat(32), DECKUNG, 0, false, null)],
  ])('Half das Ja nicht, fragt es nicht endlos weiter, sondern nennt den Fehler (%s)', async (_, machen) => {
    const spion = jest.spyOn(jest.requireActual('../quantenSZahlung'), 'zahlungAbbrechen');
    try {
      // Nach zehn Versuchen waere es eine Schleife.
      for (let i = 0; i < 10; i++) spion.mockRejectedValueOnce(machen());
      const fehler = await zahlungAufgeben(zahlungsWelt().u, sagt(...Array(10).fill(true))).then(() => null, (e: Error) => e);
      expect([fehler?.message, fragen.length, spion.mock.calls.length]).toEqual([machen().message, 1, 2]);
    } finally {
      spion.mockRestore();
    }
  });

  test('Ein unerwarteter Fehler ist keine Rueckfrage', async () => {
    const w = zahlungsWelt();
    await direktFreigeben(w);
    w.u.speicher.lesen = async () => { throw new Error('gesperrt'); };
    await expect(zahlungAufgeben(w.u, sagt(true, true))).rejects.toThrow('gesperrt');
    expect(fragen).toEqual([]);
  });
});
