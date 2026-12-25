/**
 * lib/quantenSBezahlAblauf.ts gegen die nachgebaute Kette (hilfe/zahlungsWelt.ts):
 * Aus dem Tresor geht nie mehr, als die Person bestaetigt hat, und nichts wird
 * aufgegeben, ohne dass sie K und den Verlust gesehen hat.
 */
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));
import { adresseVon } from '../quantenS';
import { AngebotVeraltet, angebotHolen, freigeben, nachfuellen, pfandAngebot, zahlungAufgeben, type BezahlWege, type Rueckfrage } from '../quantenSBezahlAblauf';
import { ABWARTEN_VERSUCHE, bedarfFuer, pfandFuer, zielFuer } from '../quantenSDeckung';
import { ausgabeLesen, beginnen } from '../quantenSDienstAusgabe';
import { AUSGABE_ANKER, SCHLUESSEL, zustandAnzeigen } from '../quantenSInhaberin';
import { ZAHLUNG, zahlungLesen, zahlungSchritt } from '../quantenSZahlung';
import { AUSGEBER, DECKUNG, STELLEN, stelle } from './hilfe/dienstWelt';
import { AN, freigeben as direktFreigeben, token, zahlungsWelt, type ZWelt } from './hilfe/zahlungsWelt';

const ICH = adresseVon(AUSGEBER);
const TRESOR = '0x' + '7e'.repeat(20);

interface Probe {
  w: ZWelt;
  b: BezahlWege;
  /** Mikro-AEQ im Tresor */
  tresor: { stand: number; adresse: string | null; ankunft: boolean };
  /** Was der Reihe nach geschah */
  folge: string[];
}
function probe(): Probe {
  const w = zahlungsWelt();
  const p = { w, folge: [], tresor: { stand: 20_000_000, adresse: TRESOR, ankunft: true } } as unknown as Probe;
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
    await freigeben(p.b, a);
    expect([p.folge, await freigegeben(p)]).toEqual([['entsperren'], 'ausgabe']);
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

  test('Ein zweiter Versuch sendet nicht noch einmal, wenn das Geld inzwischen da ist', async () => {
    const p = probe();
    p.w.guthaben = 1_000_000;
    const a = await angebotHolen(p.b, f);
    p.tresor.ankunft = false;
    await expect(freigeben(p.b, a)).rejects.toThrow('noch nicht auf der Wallet');
    expect([p.folge.length, await freigegeben(p)]).toEqual([1, null]);
    p.w.guthaben += a.plan.ausTresor!.mikro;
    await freigeben(p.b, a);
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
    await expect(freigeben(p.b, a)).rejects.toThrow('gesperrt');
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

describe('Vor dem Angebot', () => {
  test.each<[string, (p: Probe) => Partial<typeof f> | void | Promise<void>, string]>([
    ['an sich selbst', () => ({ an: stelle('99') }), 'eigene Wallet'],
    ['an keinen Menschen', () => ({ an: stelle('32') }), 'empfangende Wallet ist kein'],
    ['mit fremdem Schluessel', () => ({ an: { adresse: AN.adresse, schluessel: stelle('32').schluessel } }), 'gehoert nicht'],
    ['zu wenig', () => ({ deckung: 999_999 }), 'mindestens'],
    ['die eigene Wallet ist kein Mensch', (p) => void p.w.menschen.delete(ICH), 'die Wallet ist kein'],
    ['es laeuft schon eine Zahlung', async (p) => void (await direktFreigeben(p.w)), 'schon eine Zahlung'],
    ['es liegt schon eine Ausgabe im Geraet', async (p) => void (await beginnen(p.w.u, p.w.w, p.w.f)), 'liegt schon'],
    ['Wallet und Tresor reichen nicht', (p) => void ((p.w.guthaben = 1), (p.tresor.stand = 1)), 'reicht'],
  ])('%s: kein Angebot, nichts gesendet, niemand gefragt', async (_, stellen, grund) => {
    const p = probe();
    const anders = (await stellen(p)) ?? {};
    const vorher = [...p.w.u.speicher.daten, ...p.w.u.ablage.daten];
    p.w.w.wallet.entsperren = async () => { throw new Error('gefragt'); };
    await expect(angebotHolen(p.b, { ...f, ...anders })).rejects.toThrow(grund);
    expect([p.folge, [...p.w.u.speicher.daten, ...p.w.u.ablage.daten]]).toEqual([[], vorher]);
  });

  test('Der Rest einer Freigabe, die nicht zu Ende kam, haelt das naechste Angebot nicht auf', async () => {
    const p = probe();
    await direktFreigeben(p.w);
    const z = await zahlungLesen(p.w.u);
    await p.w.u.speicher.schreiben(ZAHLUNG, JSON.stringify({ ...z, stand: 'aufgeben', ergebnis: 'abgebrochen' }), false);
    const a = await angebotHolen(p.b, f);
    await freigeben(p.b, a);
    expect(await freigegeben(p)).toBe('ausgabe');
  });
});

describe('Nachfuellen fuers Pfand', () => {
  test('Nur das Pfand, nur das Bestaetigte', async () => {
    const p = probe();
    p.w.guthaben = 0;
    const plan = await pfandAngebot(p.b, DECKUNG);
    expect([plan.bedarf, plan.ausTresor?.mikro]).toEqual([pfandFuer(DECKUNG), plan.ziel]);
    expect(plan.ziel).toBeLessThan(bedarfFuer(DECKUNG));
    await nachfuellen(p.b, plan);
    expect([p.folge, p.w.guthaben]).toEqual([[`tresor ${plan.ziel} an ${ICH}`], plan.ziel]);
    await nachfuellen(p.b, plan); // schon da
    expect(p.folge).toHaveLength(1);
    p.w.guthaben = 0;
    p.b.d.konto = async () => ({ art: 'frei', aktiv: false, guthaben: 20 });
    await expect(nachfuellen(p.b, plan)).rejects.toBeInstanceOf(AngebotVeraltet);
    expect(p.folge).toHaveLength(1);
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
    expect(await zahlungAufgeben(w.u, sagt())).toBe(true);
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
    const frage = { art: 'verlust', k: token(w).k, deckung: DECKUNG, gesendet: false };
    expect(await zahlungAufgeben(w.u, sagt(false))).toBe(false);
    expect([fragen, inhalt(w)]).toEqual([[frage], vorher]);
    expect(await zahlungAufgeben(w.u, sagt(true))).toBe(true);
    expect([fragen[1], (await zahlungLesen(w.u))?.ergebnis]).toEqual([frage, 'verloren']);
  });

  test('Ging die Vorlage schon hinaus, sagt die Rueckfrage es', async () => {
    const w = zahlungsWelt();
    await direktFreigeben(w);
    for (let i = 0; i < 20 && !w.briefe.length; i++) await zahlungSchritt(w.u, w.z);
    w.u.speicher.daten.delete(SCHLUESSEL);
    w.u.ablage.daten.delete('aequitas.quantenS.zahlung.vorlage');
    expect(await zahlungAufgeben(w.u, sagt(false))).toBe(false);
    expect(fragen).toEqual([{ art: 'verlust', k: token(w).k, deckung: DECKUNG, gesendet: true }]);
  });

  test('Zustand der Ausgabe verloren: erst das eine, dann das andere, jedes einmal', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    const { k } = token(w);
    w.u.ablage.daten.clear();
    const vorher = inhalt(w);
    expect(await zahlungAufgeben(w.u, sagt(false))).toBe(false);
    expect(await zahlungAufgeben(w.u, sagt(true, false))).toBe(false);
    expect(inhalt(w)).toEqual(vorher);
    expect(await zahlungAufgeben(w.u, sagt(true, true))).toBe(true);
    expect(fragen.map((r) => (r.art === 'verlust' ? r.k : r.art))).toEqual(['beschaedigt', 'beschaedigt', k, 'beschaedigt', k]);
  });

  test('H4: Der Rest einer Ausgabe ohne Zahlung sperrt jede neue, bis die Person ihn wegraeumt', async () => {
    const p = probe();
    await p.w.u.speicher.schreiben(AUSGABE_ANKER, 'kaputt', false);
    await expect(angebotHolen(p.b, f)).rejects.toThrow();
    expect(await zahlungAufgeben(p.w.u, sagt(false))).toBe(false);
    await expect(angebotHolen(p.b, f)).rejects.toThrow();
    expect(await zahlungAufgeben(p.w.u, sagt(true))).toBe(true);
    expect(fragen).toEqual([{ art: 'beschaedigt' }, { art: 'beschaedigt' }]);
    expect((await angebotHolen(p.b, f)).deckung).toBe(DECKUNG);
  });

  test('Ohne Zahlung fragt es nicht und laesst eine Ausgabe von Hand liegen', async () => {
    const w = zahlungsWelt();
    expect(await zahlungAufgeben(w.u, sagt())).toBe(true);
    await beginnen(w.u, w.w, { ...w.f, stellen: STELLEN });
    const vorher = inhalt(w);
    expect(await zahlungAufgeben(w.u, sagt())).toBe(true);
    expect([fragen, inhalt(w)]).toEqual([[], vorher]);
  });

  test('Nur der Eintrag der Zahlung ist kaputt: vor dem Einreichen ist danach alles frei', async () => {
    const w = zahlungsWelt();
    await direktFreigeben(w);
    await zahlungSchritt(w.u, w.z);
    await w.u.speicher.schreiben(ZAHLUNG, 'kaputt', false);
    expect(await zahlungAufgeben(w.u, sagt(true))).toBe(true);
    expect([fragen, (await zahlungLesen(w.u))?.ergebnis, await ausgabeLesen(w.u), await zustandAnzeigen(w.u), w.ausgaben.length]).toEqual([[{ art: 'beschaedigt' }], 'abgebrochen', null, null, 0]);
  });

  test('Nur der Eintrag der Zahlung ist kaputt, der Token schon ausgegeben: Er kommt auf die eigene Wallet zurueck, bezahlt wird nichts', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    await w.u.speicher.schreiben(ZAHLUNG, 'kaputt', false);
    expect(await zahlungAufgeben(w.u, sagt(true))).toBe(true);
    expect(await zahlungLesen(w.u)).toMatchObject({ stand: 'ausgabe', zurueck: true, k: token(w).k, an: AN, deckung: DECKUNG, ausgeber: ICH });
    for (let i = 0; i < 20 && !token(w).anmeldung; i++) await zahlungSchritt(w.u, w.z);
    expect([token(w).anmeldung?.stelle, w.briefe.length, w.ausgaben.length]).toEqual([ICH, 0, 1]);
  });

  test('Ein unerwarteter Fehler ist keine Rueckfrage', async () => {
    const w = zahlungsWelt();
    await direktFreigeben(w);
    w.u.speicher.lesen = async () => { throw new Error('gesperrt'); };
    await expect(zahlungAufgeben(w.u, sagt(true, true))).rejects.toThrow('gesperrt');
    expect(fragen).toEqual([]);
  });
});
