// QA3b, Teil 2 (lib/quantenSZahlung.ts): eine ganze Zahlung mit einer
// Bestaetigung, Ende zu Ende gegen den nachgebauten Dienst (hilfe/dienstWelt.ts)
// und eine nachgebaute Kette, die binden, waehlen und den Briefkasten kennt.
// Dazu: Abbruch an jeder Anfrage, jedem Schreiben und jedem Loeschen (am Ende
// genau ein Token, genau eine Person bezahlt), und die Angriffe.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { ethers } from 'ethers';
import { QuantenSFehler, adresseVon, bindenNachricht, pubVon, unterschreiben, unterschriftVon, vorlageText } from '../quantenS';
import { bedarfFuer, pfandFuer } from '../quantenSDeckung';
import { NICHT_MEHR, ausgabeLesen, beginnen } from '../quantenSDienstAusgabe';
import { oeffnen } from '../quantenSHuelle';
import { PFAENDER, PFAENDER_MAX, pfaenderLesen, pfandMerken } from '../quantenSPfandListe';
import { SCHLUESSEL, ipfandNachricht, neu, vergessen, zustandAnzeigen, zustandLesen, type Speicher } from '../quantenSInhaberin';
import {
  FREIGABE_GILT,
  SENDEN_ALLE,
  VERSUCHE_MAX,
  ZAHLUNG,
  ZAHLUNG_VORLAGE,
  ZahlungVerloren,
  mitGemerktemSchluessel,
  zahlungAbbrechen,
  zahlungErneuern,
  zahlungFreigeben,
  zahlungLesen,
  zahlungRunde,
  zahlungSchritt,
  type ZahlungWege,
} from '../quantenSZahlung';
import { API, AUSGEBER, DECKUNG, JETZT, STELLEN, VAL, stelle, welt, type Welt } from './hilfe/dienstWelt';

const EMPFAENGERIN = '31'.repeat(32);
const AN = stelle('31');
const PFAND = pfandFuer(DECKUNG);

interface ZWelt extends Welt {
  z: ZahlungWege;
  /** Bindungen und Wahlen, die die Kette angenommen hat */
  gebunden: any[];
  gewaehlt: any[];
  briefe: { von: string; an: string; inhalt: string }[];
  pfand: number;
  menschen: Set<string>;
}

function zahlungsWelt(): ZWelt {
  const w = welt() as ZWelt;
  Object.assign(w, { gebunden: [], gewaehlt: [], briefe: [], pfand: PFAND, menschen: new Set([adresseVon(AUSGEBER), AN.adresse]) });
  const innen = w.u.fetchFn;
  const antwort = (status: number, o: unknown) => ({ ok: status === 200, status, text: async () => JSON.stringify(o) }) as unknown as Response;
  const eigene = (url: string, q: any): [number, unknown] | null => {
    if (url === `${API}/status`) return [200, { quanten_w: { probe_v2_ab: JETZT - 10, pfaender_ab: JETZT - 10 } }];
    if (url === `${API}/briefkasten/ablegen`) {
      w.briefe.push(q);
      return [200, { ok: true, id: w.briefe.length }];
    }
    const s = url.match(/\/quanten-w\/(s_binden|s_waehlen)$/)?.[1];
    if (!s) return null;
    const { wallet, quanten_w: f } = q;
    const e = w.kette.get(f.k);
    if (!e || e.inhaber !== wallet || e.tot) return [409, {}];
    if (s === 's_waehlen') {
      if (!e.gebunden || e.gewaehlt) return [409, {}];
      w.gewaehlt.push(f);
      Object.assign(e, { gewaehlt: true, c: Number(f.c) });
      return [200, {}];
    }
    const gut = !e.gebunden && unterschriftVon(bindenNachricht(wallet, f.k, f.d), f.wallet_sig, wallet) && f.pfand_von === adresseVon(AUSGEBER) &&
      unterschriftVon(ipfandNachricht(f.pfand_von, f.k, wallet, w.pfand), f.pfand_sig, f.pfand_von) && w.guthaben >= w.pfand;
    if (!gut) return [409, {}];
    w.guthaben -= w.pfand;
    w.gebunden.push(f);
    Object.assign(e, { gebunden: true, d: f.d, pfand_inhaberin: w.pfand });
    return [200, {}];
  };
  // Stoerungen (w.stoeren) wirken auch hier; w.anfragen zaehlt beide.
  w.u.fetchFn = (async (url: string, init?: RequestInit) => {
    const probe = /\/(status|ablegen|s_binden|s_waehlen)$/.test(url);
    if (!probe) {
      const vorher = w.ausgaben.length;
      try {
        return await innen(url, init);
      } finally {
        if (w.ausgaben.length > vorher) {
          w.guthaben -= DECKUNG;
          w.kette.get(w.ausgaben[vorher].quanten_w.k)!.pfand_bindung = w.pfand;
        }
      }
    }
    w.anfragen.push(url);
    const st = w.stoeren(w.anfragen.length, url);
    if (st === 'davor') throw new Error('Netz');
    const a = eigene(url, init?.body ? JSON.parse(init.body as string) : null)!;
    if (st === 'danach') throw new Error('Netz');
    return antwort(a[0], a[1]);
  }) as unknown as typeof fetch;
  w.z = { ...w.w, istMensch: async (a) => w.menschen.has(a), validatoren: async () => w.f.validatoren };
  return w;
}

const freigeben = (w: ZWelt) => zahlungFreigeben(w.u, w.z, { an: AN, deckung: DECKUNG });
const token = (w: ZWelt) => [...w.kette.values()][0];

/** Schritte, bis die empfangende Person dran ist; ein Fehler zaehlt wie ein Neustart der App. */
async function bisZugestellt(w: ZWelt, fehlerMax = 3): Promise<number> {
  let fehler = 0;
  for (let i = 0; i < 60; i++) {
    try {
      if (!(await zahlungLesen(w.u)) || (await zahlungLesen(w.u))!.ergebnis) await freigeben(w);
      if ((await zahlungSchritt(w.u, w.z)).weiter === 'spaeter') return fehler;
    } catch (e) {
      if (++fehler > fehlerMax) throw e;
    }
  }
  throw new Error('kein Ende');
}

async function bis(w: ZWelt, stand: string): Promise<void> {
  if (!(await zahlungLesen(w.u))) await freigeben(w);
  for (let i = 0; i < 20 && (await zahlungLesen(w.u))!.stand !== stand; i++) await zahlungSchritt(w.u, w.z);
  expect((await zahlungLesen(w.u))!.stand).toBe(stand);
}

/** Genau ein Token, genau einmal gebunden und fuer die empfangende Person gewaehlt; ihre Briefe kann nur sie oeffnen, und die Vorlage gilt. */
function genauEineZahlung(w: ZWelt): void {
  expect([w.ausgaben.length, w.gebunden.length, w.gewaehlt.length]).toEqual([1, 1, 1]);
  const e = token(w);
  expect([e.deckung, e.stellen]).toEqual([DECKUNG, [AN.adresse, adresseVon(AUSGEBER)]]);
  expect(w.guthaben).toBe(10_000_000 - DECKUNG - PFAND);
  expect(w.briefe.length).toBeGreaterThan(0);
  for (const b of w.briefe) {
    expect([b.von, b.an]).toEqual([adresseVon(AUSGEBER), AN.adresse]);
    const v = vorlageIn(w, b.inhalt);
    expect([v.k, v.b, unterschriftVon(vorlageText(v.k, 0, v.x), v.vorlage, e.inhaber)]).toEqual([e.k, 0, true]);
    expect(() => oeffnen(AUSGEBER, b.inhalt, w.zeit)).toThrow();
  }
}

function vorlageIn(w: ZWelt, inhalt: string): any {
  const t = oeffnen(EMPFAENGERIN, inhalt, w.zeit);
  expect([t.art, t.von]).toEqual(['vorlage', adresseVon(AUSGEBER)]);
  return JSON.parse(ethers.toUtf8String(t.stueck));
}

const art = async (p: Promise<unknown>): Promise<string | undefined> => p.then(() => 'kein Fehler', (e) => (e instanceof QuantenSFehler ? e.art : `fremd: ${e}`));

describe('Ablauf', () => {
  test('Eine Freigabe: ausgeben, binden, waehlen, zustellen, Ergebnis; danach ist das Geraet frei', async () => {
    const w = zahlungsWelt();
    await freigeben(w);
    const runde = zahlungRunde(w.u, w.z);
    expect(await runde()).toBe('fertig');
    genauEineZahlung(w);
    expect(w.briefe).toHaveLength(1);

    // Noch einmal gleich danach: Es geht nichts doppelt hinaus. Nach SENDEN_ALLE einmal.
    expect(await runde()).toBe('fertig');
    expect(w.briefe).toHaveLength(1);
    w.zeit += SENDEN_ALLE;
    await runde();
    await runde();
    expect(w.briefe).toHaveLength(2);

    // Ging die Uhr des Geraets vor und stimmt wieder, wartet es nicht bis dahin.
    w.zeit -= 10 * SENDEN_ALLE;
    await runde();
    await runde();
    expect(w.briefe).toHaveLength(3);
    w.zeit += 10 * SENDEN_ALLE;
    await runde();
    expect(w.briefe).toHaveLength(4);

    // Loest die Person gerade ein, geht nichts mehr hinaus.
    token(w).anmeldung = {};
    w.zeit += SENDEN_ALLE;
    await runde();
    expect(w.briefe).toHaveLength(4);
    genauEineZahlung(w);

    const k = token(w).k;
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit });
    expect(await zahlungSchritt(w.u, w.z)).toEqual({ stand: 'beendet', weiter: 'fertig', k, ergebnis: 'eingeloest' });
    expect(await zustandAnzeigen(w.u)).toBeNull();
    expect(w.u.ablage.daten.has(ZAHLUNG_VORLAGE)).toBe(false);
    // Das Pfand liegt noch sieben Tage; sein K bleibt gemerkt.
    expect((await pfaenderLesen(w.u.ablage)).map((e) => e.k)).toEqual([k]);
    // Das Ergebnis bleibt bis zum Quittieren.
    expect((await zahlungSchritt(w.u, w.z)).ergebnis).toBe('eingeloest');
    await zahlungAbbrechen(w.u);
    expect(await zahlungLesen(w.u)).toBeNull();
    // Und die naechste Zahlung geht sofort, obwohl der beendete Token noch auf der Kette steht.
    w.guthaben = 10_000_000;
    await freigeben(w);
  });

  test('Der Token ist tot oder schon vergessen: das Ergebnis sagt es', async () => {
    const w = zahlungsWelt();
    await bisZugestellt(w);
    const k = token(w).k;
    w.kette.set(k, { k, tot: true, urteil: 'tot' });
    expect((await zahlungSchritt(w.u, w.z)).ergebnis).toBe('tot');

    const x = zahlungsWelt();
    await bisZugestellt(x);
    x.kette.clear();
    // Zu frueh: Der Knoten ist nur nicht auf dem Stand. Auch eine verstellte Uhr des Geraets gibt nichts frei.
    expect(await art(zahlungSchritt(x.u, x.z))).toBe('kette');
    x.zeit += NICHT_MEHR + 1;
    x.knotenUhr = -86400;
    expect(await art(zahlungSchritt(x.u, x.z))).toBe('kette');
    expect((await zustandLesen(x.u))?.k).toBeDefined();
    x.knotenUhr = 0;
    expect((await zahlungSchritt(x.u, x.z)).ergebnis).toBe('unbekannt');
    expect(await zustandAnzeigen(x.u)).toBeNull();
  });

  test('Fehlt vor dem Binden das Guthaben fuers Pfand, sagt es das und bindet nichts; danach geht es weiter', async () => {
    const w = zahlungsWelt();
    w.guthaben = bedarfFuer(DECKUNG);
    await bis(w, 'bezahlen');
    w.guthaben = PFAND - 1;
    expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ weiter: 'aufladen', pfand: PFAND });
    expect(await zahlungRunde(w.u, w.z)()).toBe('bestaetigen');
    expect(w.gebunden).toHaveLength(0);
    w.guthaben = PFAND;
    expect(await zahlungRunde(w.u, w.z)()).toBe('fertig');
    expect(w.gebunden).toHaveLength(1);
  });

  test('Ohne Pfaender auf der Kette braucht es keines', async () => {
    const w = zahlungsWelt();
    const innen = w.u.fetchFn;
    w.u.fetchFn = (async (url: string, init?: RequestInit) => {
      if (url === `${API}/status`) return { ok: true, status: 200, text: async () => JSON.stringify({ quanten_w: { probe_v2_ab: JETZT - 10 } }) } as Response;
      if (url.endsWith('/s_binden')) {
        const f = JSON.parse(init!.body as string).quanten_w;
        expect(f.pfand_von).toBeUndefined();
        w.gebunden.push(f);
        Object.assign(w.kette.get(f.k)!, { gebunden: true, d: f.d });
        return { ok: true, status: 200, text: async () => '{}' } as Response;
      }
      return innen(url, init);
    }) as typeof fetch;
    await bisZugestellt(w);
    expect(w.gebunden).toHaveLength(1);
  });
});

describe('Abbruch und Wiederholung', () => {
  test.each(['davor', 'danach'] as const)('Netz bricht %s ab, an jeder Anfrage: am Ende genau eine Zahlung', async (wo) => {
    const zahl = zahlungsWelt();
    await bisZugestellt(zahl);
    expect(zahl.anfragen.length).toBeGreaterThan(20);
    for (let nr = 1; nr <= zahl.anfragen.length; nr++) {
      const w = zahlungsWelt();
      w.stoeren = (i) => (i === nr ? wo : null);
      expect([nr, await bisZugestellt(w)]).toEqual([nr, 1]);
      genauEineZahlung(w);
    }
  });

  test.each([false, true])('Die App endet an jedem Schreibvorgang (der Wert steht schon: %s): am Ende genau eine Zahlung', async (danach) => {
    const zahl = zahlungsWelt();
    await freigeben(zahl);
    const freigabe = zahl.schreibzahl; // der letzte Schreibvorgang der Freigabe
    await bisZugestellt(zahl);
    for (let nr = 1; nr <= zahl.schreibzahl; nr++) {
      const w = zahlungsWelt();
      Object.assign(w, { schreibfehler: nr, schreibenDanach: danach });
      // Steht die Freigabe trotz des Fehlers im Geraet, gilt sie, und die Seite zeigt keinen Fehler.
      expect([nr, await bisZugestellt(w)]).toEqual([nr, danach && nr === freigabe ? 0 : 1]);
      genauEineZahlung(w);
    }
  });

  test('Die App endet beim Aufraeumen am Ende, an jedem Schreiben und Loeschen: danach ist das Geraet frei', async () => {
    const enden = async (w: ZWelt, fehlerMax: number) => {
      const k = token(w).k;
      w.kette.set(k, { k, tot: true, urteil: 'eingeloest' });
      for (let i = 0, n = 0; i < 5; i++) {
        try {
          const e = await zahlungSchritt(w.u, w.z);
          expect([e.weiter, e.ergebnis]).toEqual(['fertig', 'eingeloest']);
          expect(await zustandAnzeigen(w.u)).toBeNull();
          return;
        } catch (e) {
          if (++n > fehlerMax) throw e;
        }
      }
    };
    const zahl = zahlungsWelt();
    await bisZugestellt(zahl);
    const ab = zahl.loeschzahl;
    await enden(zahl, 0);
    for (let nr = ab + 1; nr <= zahl.loeschzahl; nr++) {
      const w = zahlungsWelt();
      await bisZugestellt(w);
      w.loeschfehler = nr;
      await enden(w, 1);
    }
    const s = zahlungsWelt();
    await bisZugestellt(s);
    s.schreibfehler = s.schreibzahl + 1;
    await enden(s, 1);
  });

  test('Eine Freigabe, die nicht zu Ende kam, zahlt spaeter nie', async () => {
    // Jeder Schreibvorgang bis zum Ende der Freigabe: Danach raeumt der naechste Schritt nur auf.
    const zahl = zahlungsWelt();
    await freigeben(zahl);
    const loeschungen = zahl.loeschzahl;
    let liegen = 0;
    for (let nr = 1; nr <= zahl.schreibzahl; nr++) {
      for (const schreibenDanach of [false, true]) {
        // loeschfehler: auch das Aufraeumen nach dem Fehler scheitert
        for (const loeschfehler of [0, loeschungen + 1]) {
          const w = zahlungsWelt();
          Object.assign(w, { schreibfehler: nr, schreibenDanach, loeschfehler });
          if (nr === zahl.schreibzahl && schreibenDanach) {
            // Die Freigabe steht schon, nur die Meldung fehlt: Sie gilt.
            expect((await freigeben(w)).stand).toBe('ausgabe');
            continue;
          }
          await expect(freigeben(w)).rejects.toThrow('App beendet');
          w.loeschfehler = 0;
          if (await zahlungLesen(w.u)) {
            liegen++;
            await zahlungRunde(w.u, w.z)();
          }
          expect([nr, w.messungen]).toEqual([nr, 0]);
          expect([w.ausgaben.length, w.briefe.length, await ausgabeLesen(w.u), await zustandAnzeigen(w.u)]).toEqual([0, 0, null, null]);
        }
      }
    }
    expect(liegen).toBeGreaterThan(3);
  });
});

describe('Freigabe', () => {
  test('Reicht das Guthaben nicht, ist nichts freigegeben, auch nicht spaeter', async () => {
    const w = zahlungsWelt();
    w.guthaben = bedarfFuer(DECKUNG) - 1;
    expect(await art(freigeben(w))).toBe('kette');
    expect(await zahlungLesen(w.u)).toBeNull();
    w.guthaben = 10_000_000;
    expect(await art(zahlungSchritt(w.u, w.z))).toBe('reihenfolge');
    expect(w.ausgaben).toHaveLength(0);
  });

  test('Missbrauch: an sich selbst, an keinen Menschen, mit fremdem Schluessel, zu kleiner Betrag', async () => {
    const w = zahlungsWelt();
    const { wallet } = w.z;
    let abfragen = 0;
    let geschrieben = 0;
    w.z = { ...w.z, wallet: { entsperren: async () => { abfragen++; return wallet.entsperren(); } } };
    const { schreiben } = w.u.speicher;
    w.u.speicher.schreiben = async (k, v, g) => { geschrieben++; return schreiben(k, v, g); };
    const an = (a: { adresse: string; schluessel: string }, deckung = DECKUNG) => art(zahlungFreigeben(w.u, w.z, { an: a, deckung }));
    // Falsche Eingaben fallen auf, bevor die Person nach Face ID oder Code gefragt wird.
    expect(await an({ adresse: AN.adresse, schluessel: pubVon('32'.repeat(32)) })).toBe('eingabe');
    expect(await an(AN, 999_999)).toBe('eingabe');
    expect(await an(AN, 1_000_000.5)).toBe('eingabe');
    expect(abfragen).toBe(0);
    expect(await an(stelle('99'))).toBe('eingabe');
    expect(await an(stelle('32'))).toBe('kette');
    expect([await zahlungLesen(w.u), w.anfragen.length, geschrieben]).toEqual([null, 0, 0]);
  });

  test('Eine zweite Zahlung, solange die erste laeuft, geht nicht', async () => {
    const w = zahlungsWelt();
    await freigeben(w);
    expect(await art(freigeben(w))).toBe('reihenfolge');
    await bisZugestellt(w);
    expect(await art(freigeben(w))).toBe('reihenfolge');
    genauEineZahlung(w);
    // Auch, wenn vom Token im Geraet nichts mehr zu lesen ist: Das Ergebnis dieser Zahlung steht noch aus.
    w.u.ablage.daten.clear();
    for (const k of [...w.u.speicher.daten.keys()]) if (k !== ZAHLUNG) w.u.speicher.daten.delete(k);
    expect(await zustandAnzeigen(w.u)).toBeNull();
    const vorher = w.u.speicher.daten.get(ZAHLUNG);
    w.guthaben = 10_000_000;
    expect(await art(freigeben(w))).toBe('reihenfolge');
    expect(w.u.speicher.daten.get(ZAHLUNG)).toBe(vorher);
  });

  test('Zwischen zwei Versuchen der Ausgabe liegt nichts im Geraet; auch dann geht keine zweite Zahlung', async () => {
    const w = zahlungsWelt();
    w.kaputt = true;
    await freigeben(w);
    expect(await zahlungRunde(w.u, w.z)()).toBe('weiter');
    await vergessen(w.u);
    expect([await ausgabeLesen(w.u), await zustandAnzeigen(w.u)]).toEqual([null, null]);
    const vorher = w.u.speicher.daten.get(ZAHLUNG);
    expect(await art(freigeben(w))).toBe('reihenfolge');
    expect(w.u.speicher.daten.get(ZAHLUNG)).toBe(vorher);
  });

  test('Liegt schon eine Bestellung oder eine Ausgabe im Geraet, bleibt sie unberuehrt', async () => {
    const w = zahlungsWelt();
    await neu(w.u, 1104, 1, STELLEN, w.f.validatoren);
    expect(await art(freigeben(w))).toBe('reihenfolge');
    expect(await zustandAnzeigen(w.u)).not.toBeNull();
    await vergessen(w.u);
    await beginnen(w.u, w.w, w.f);
    expect(await art(freigeben(w))).toBe('reihenfolge');
    expect((await ausgabeLesen(w.u))?.stand).toBe('angelegt');
    expect(await zahlungLesen(w.u)).toBeNull();
  });

  test('Abgelaufen vor dem Einreichen: es wird nichts ausgegeben', async () => {
    const w = zahlungsWelt();
    w.gemessen = false;
    await freigeben(w);
    expect(await zahlungRunde(w.u, w.z)()).toBe('weiter');
    w.zeit += FREIGABE_GILT + 1;
    w.gemessen = true;
    expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ weiter: 'fertig', ergebnis: 'abgelaufen' });
    expect([w.ausgaben.length, await zustandAnzeigen(w.u), await ausgabeLesen(w.u)]).toEqual([0, null, null]);
  });

  test('Abgelaufen vor dem Bezahlen: erst nach einer neuen Bestaetigung geht der Token weiter', async () => {
    const w = zahlungsWelt();
    await bis(w, 'bezahlen');
    expect(await art(zahlungErneuern(w.u, { ...w.z, wallet: { entsperren: async () => ({ privateKey: '0x' + VAL[0] }) } }))).toBe('reihenfolge');
    w.zeit += FREIGABE_GILT + 1;
    expect(await zahlungRunde(w.u, w.z)()).toBe('bestaetigen');
    expect([w.gebunden.length, w.briefe.length]).toEqual([0, 0]);
    await zahlungErneuern(w.u, w.z);
    expect(await zahlungRunde(w.u, w.z)()).toBe('fertig');
    genauEineZahlung(w);
    expect(await art(zahlungErneuern(w.u, w.z))).toBe('reihenfolge');
  });
});

describe('Gescheiterte Ausgabe', () => {
  test(`beginnt von allein neu, hoechstens ${VERSUCHE_MAX}-mal, und bindet nichts`, async () => {
    const w = zahlungsWelt();
    w.kaputt = true;
    await freigeben(w);
    const runde = zahlungRunde(w.u, w.z);
    let r = 'weiter';
    for (let i = 0; i < 10 && r === 'weiter'; i++) r = await runde();
    expect([r, w.messungen, w.ausgaben.length, (await zahlungLesen(w.u))!.ergebnis]).toEqual(['fertig', VERSUCHE_MAX, 0, 'gescheitert']);
    expect(await zustandAnzeigen(w.u)).toBeNull();

    const x = zahlungsWelt();
    x.kaputt = true;
    await freigeben(x);
    expect(await zahlungRunde(x.u, x.z)()).toBe('weiter');
    x.kaputt = false;
    await bisZugestellt(x, 0);
    genauEineZahlung(x);
  });

  test('Die App endet beim Aufraeumen danach, an jedem Loeschen: es geht weiter, und nichts bleibt liegen', async () => {
    const lauf = async (w: ZWelt, fehlerMax: number) => {
      w.kaputt = true;
      await freigeben(w);
      const ab = w.loeschzahl;
      await zahlungRunde(w.u, w.z)().catch((e) => {
        if (fehlerMax === 0) throw e;
      });
      w.kaputt = false;
      const nach = w.loeschzahl;
      await bisZugestellt(w, fehlerMax);
      genauEineZahlung(w);
      return [ab, nach];
    };
    const [ab, nach] = await lauf(zahlungsWelt(), 0);
    for (let nr = ab + 1; nr <= nach; nr++) {
      const w = zahlungsWelt();
      w.loeschfehler = nr;
      await lauf(w, 2);
    }
  });

  test('Wechselt die Wallet, beginnt keine neue Ausgabe', async () => {
    const w = zahlungsWelt();
    w.kaputt = true;
    await freigeben(w);
    await zahlungRunde(w.u, w.z)();
    w.schluessel = '98'.repeat(32);
    w.menschen.add(adresseVon(w.schluessel));
    expect(await art(zahlungSchritt(w.u, w.z))).toBe('reihenfolge');
    expect(await ausgabeLesen(w.u)).toBeNull();
  });
});

describe('Abbrechen', () => {
  test('Vor dem Einreichen: nichts gebunden; endet die App dabei, laeuft die Zahlung nicht weiter', async () => {
    const zahl = zahlungsWelt();
    zahl.gemessen = false;
    await freigeben(zahl);
    await zahlungRunde(zahl.u, zahl.z)();
    const ab = zahl.loeschzahl;
    await zahlungAbbrechen(zahl.u);
    expect((await zahlungLesen(zahl.u))?.ergebnis).toBe('abgebrochen');
    for (let nr = ab + 1; nr <= zahl.loeschzahl; nr++) {
      const w = zahlungsWelt();
      w.gemessen = false;
      await freigeben(w);
      await zahlungRunde(w.u, w.z)();
      w.loeschfehler = nr;
      await expect(zahlungAbbrechen(w.u)).rejects.toThrow('App beendet');
      w.gemessen = true;
      expect(await zahlungRunde(w.u, w.z)()).toBe('fertig');
      expect([w.ausgaben.length, (await zahlungLesen(w.u))?.ergebnis, await zustandAnzeigen(w.u), await ausgabeLesen(w.u)]).toEqual([0, 'abgebrochen', null, null]);
    }
  });

  test('Ab dem Einreichen geht es nicht mehr', async () => {
    const w = zahlungsWelt();
    w.annahme = () => 503;
    await freigeben(w);
    await expect(zahlungRunde(w.u, w.z)()).rejects.toThrow();
    expect((await ausgabeLesen(w.u))?.stand).toBe('eingereicht');
    expect(await art(zahlungAbbrechen(w.u))).toBe('reihenfolge');
    w.annahme = () => 200;
    await bis(w, 'bezahlen');
    expect(await art(zahlungAbbrechen(w.u))).toBe('reihenfolge');
    await bisZugestellt(w, 0);
    expect(await art(zahlungAbbrechen(w.u))).toBe('reihenfolge');
    genauEineZahlung(w);
  });

  test('Ausgegeben, aber noch nicht als ausgegeben gesichert: Abbrechen laesst den Token nicht liegen', async () => {
    const w = zahlungsWelt();
    await bis(w, 'bezahlen');
    const z = (await zahlungLesen(w.u))!;
    await w.u.speicher.schreiben(ZAHLUNG, JSON.stringify({ ...z, stand: 'ausgabe', k: undefined }), false);
    expect(await art(zahlungAbbrechen(w.u))).toBe('reihenfolge');
    await bisZugestellt(w, 0);
    genauEineZahlung(w);
  });
});

describe('Angriffe', () => {
  test('Die Kette nennt ein anderes Pfand oder einen anderen Wert als freigegeben: nichts wird gebunden', async () => {
    for (const falsch of [{ pfand_bindung: PFAND + 1 }, { pfand_bindung: 2 * PFAND }, { deckung: DECKUNG - 1 }]) {
      const w = zahlungsWelt();
      await bis(w, 'bezahlen');
      Object.assign(token(w), falsch);
      expect(await art(zahlungSchritt(w.u, w.z))).toBe('pruefung');
      expect([w.gebunden.length, w.briefe.length]).toEqual([0, 0]);
    }
  });

  test('Eine getauschte oder geloeschte Vorlage geht nie hinaus: Das Geraet unterschreibt dieselbe noch einmal', async () => {
    const w = zahlungsWelt();
    await bis(w, 'zugestellt');
    // Gesichert, bevor die Zahlung als zugestellt gilt und der erste Brief geht.
    const echt = w.u.ablage.daten.get(ZAHLUNG_VORLAGE)!;
    const v = JSON.parse(echt);
    expect([v.k, w.briefe.length]).toEqual([token(w).k, 0]);
    await bisZugestellt(w);
    // Mit dem echten Schluessel der Inhaberin, aber fuer einen anderen Token oder die andere Stelle.
    const inhaberin = w.u.speicher.daten.get(SCHLUESSEL)!;
    const echtFuer = (k: string, b: 0 | 1) => JSON.stringify({ ...v, k, b, vorlage: unterschreiben(inhaberin, vorlageText(k, b, v.x)) });
    expect(JSON.parse(echtFuer(v.k, 0)).vorlage).toBe(v.vorlage);
    const falsche = [null, echtFuer('ab'.repeat(32), 0), echtFuer(v.k, 1), 'kein JSON', JSON.stringify({ ...v, k: 'ab'.repeat(32) }), JSON.stringify({ ...v, x: v.x.replace(/^./, (b: string) => (b === '0' ? '1' : '0')) }), JSON.stringify({ ...v, b: 1 })];
    for (const f of falsche) {
      if (f === null) w.u.ablage.daten.delete(ZAHLUNG_VORLAGE);
      else w.u.ablage.daten.set(ZAHLUNG_VORLAGE, f);
      w.zeit += SENDEN_ALLE;
      await zahlungSchritt(w.u, w.z);
      expect(vorlageIn(w, w.briefe[w.briefe.length - 1].inhalt)).toEqual(v);
      expect(w.u.ablage.daten.get(ZAHLUNG_VORLAGE)).toBe(echt);
    }
    genauEineZahlung(w);
  });

  test('Ein beschaedigter Zustand bezahlt nichts; nur die eigene Rueckfrage raeumt ihn weg', async () => {
    const w = zahlungsWelt();
    await freigeben(w);
    const gut = JSON.parse(w.u.speicher.daten.get(ZAHLUNG)!);
    const falsch = ['', 'x', 'null', '[]', '{}', JSON.stringify({ ...gut, stand: 'neu' }), JSON.stringify({ ...gut, stand: 'bezahlen' }), JSON.stringify({ ...gut, an: { adresse: '0x1', schluessel: '' } }),
      JSON.stringify({ ...gut, deckung: '3000000' }), JSON.stringify({ ...gut, zeit: -1 }), JSON.stringify({ ...gut, stand: 'zugestellt', k: 'ab'.repeat(32) }), JSON.stringify({ ...gut, stand: 'beendet' }),
      JSON.stringify({ ...gut, x: 'y'.repeat(2048) })];
    for (const f of falsch) {
      w.u.speicher.daten.set(ZAHLUNG, f);
      await expect(zahlungSchritt(w.u, w.z)).rejects.toBeInstanceOf(ZahlungVerloren);
      await expect(zahlungAbbrechen(w.u)).rejects.toBeInstanceOf(ZahlungVerloren);
      await expect(freigeben(w)).rejects.toBeInstanceOf(ZahlungVerloren);
    }
    await zahlungAbbrechen(w.u, { verlorenAufraeumen: true });
    expect(await zahlungLesen(w.u)).toBeNull();
    expect((await ausgabeLesen(w.u))?.stand).toBe('angelegt');
    expect(w.ausgaben).toHaveLength(0);
  });

  test('Eine fremde Ausgabe oder ein fremder Token im Geraet wird nie fuer diese Zahlung genommen', async () => {
    const w = zahlungsWelt();
    await freigeben(w);
    const z = JSON.parse(w.u.speicher.daten.get(ZAHLUNG)!);
    for (const anders of [{ deckung: DECKUNG + 1 }, { ausgeber: adresseVon(VAL[0]) }, { an: stelle('32') }]) {
      w.u.speicher.daten.set(ZAHLUNG, JSON.stringify({ ...z, ...anders }));
      expect(await art(zahlungSchritt(w.u, w.z))).toBe('reihenfolge');
    }
    expect(w.anfragen.filter((a) => a.includes('vormerken'))).toHaveLength(0);
    w.u.speicher.daten.set(ZAHLUNG, JSON.stringify(z));
    await bis(w, 'bezahlen');
    const b = JSON.parse(w.u.speicher.daten.get(ZAHLUNG)!);
    for (const anders of [{ k: 'ab'.repeat(32) }, { an: stelle('32') }]) {
      w.u.speicher.daten.set(ZAHLUNG, JSON.stringify({ ...b, ...anders }));
      expect(await art(zahlungSchritt(w.u, w.z))).toBe('geraet');
    }
    // Eine Zahlung an eine andere Person, deren Ausgabe noch aussteht, nimmt den Token im Geraet nicht und raeumt ihn nicht weg.
    for (const versuche of [0, 1]) {
      w.u.speicher.daten.set(ZAHLUNG, JSON.stringify({ ...z, an: stelle('32'), versuche }));
      expect(await art(zahlungSchritt(w.u, w.z))).toBe('reihenfolge');
      expect([(await zahlungLesen(w.u))!.stand, (await zustandLesen(w.u))?.k]).toEqual(['ausgabe', b.k]);
    }
    expect(w.gebunden).toHaveLength(0);
  });

  test('Der Zustand der Inhaberin ist verloren (Neuinstallation), der Token eingeloest: das Geraet wird frei', async () => {
    const w = zahlungsWelt();
    await bisZugestellt(w);
    w.u.ablage.daten.clear();
    const k = token(w).k;
    expect((await zahlungSchritt(w.u, w.z)).weiter).toBe('spaeter');
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest' });
    expect((await zahlungSchritt(w.u, w.z)).ergebnis).toBe('eingeloest');
    expect(await zustandAnzeigen(w.u)).toBeNull();
    // Auch die Liste der Pfaender war weg: Das K kennt die Zahlung selbst.
    expect((await pfaenderLesen(w.u.ablage)).map((e) => e.k)).toEqual([k]);
  });

  test('Laesst sich das Pfand nicht merken, wird nicht gebunden; ist die Liste voll, beginnt keine Zahlung', async () => {
    const w = zahlungsWelt();
    for (let i = 0; i < PFAENDER_MAX - 1; i++) await pfandMerken(w.u.ablage, i.toString(16).padStart(64, '0'));
    await bis(w, 'bezahlen');
    const { schreiben } = w.u.ablage;
    w.u.ablage.schreiben = async (k, v, g) => { if (k === PFAENDER) throw new Error('voll'); return schreiben(k, v, g); };
    await expect(zahlungSchritt(w.u, w.z)).rejects.toThrow('voll');
    expect([w.gebunden.length, w.briefe.length]).toEqual([0, 0]);
    w.u.ablage.schreiben = schreiben;
    await bisZugestellt(w);
    genauEineZahlung(w);

    const x = zahlungsWelt();
    for (let i = 0; i < PFAENDER_MAX; i++) await pfandMerken(x.u.ablage, i.toString(16).padStart(64, '0'));
    expect(await art(freigeben(x))).toBe('reihenfolge');
    expect([await zahlungLesen(x.u), x.anfragen.length]).toEqual([null, 0]);
  });

  test('Liegt nach dem Ende schon eine andere Bestellung im Geraet, bleibt sie', async () => {
    const w = zahlungsWelt();
    await bisZugestellt(w);
    const k = token(w).k;
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest' });
    await vergessen(w.u);
    await neu(w.u, 1104, 1, STELLEN, w.f.validatoren);
    expect((await zahlungSchritt(w.u, w.z)).ergebnis).toBe('eingeloest');
    expect(await zustandAnzeigen(w.u)).not.toBeNull();
  });
});

describe('Eine Abfrage je Zahlung', () => {
  function gezaehlt(): { u: { speicher: Speicher }; zahl: () => number; warten: (() => void)[]; blockiert: { an: boolean } } {
    const daten = new Map<string, string>([[SCHLUESSEL, 'eins']]);
    let n = 0;
    const warten: (() => void)[] = [];
    const blockiert = { an: false };
    return {
      zahl: () => n,
      warten,
      blockiert,
      u: {
        speicher: {
          lesen: async (k) => {
            if (k === SCHLUESSEL) n++;
            if (blockiert.an) await new Promise<void>((r) => warten.push(r));
            return daten.get(k) ?? null;
          },
          schreiben: async (k, v) => void daten.set(k, v),
          loeschen: async (k) => void daten.delete(k),
        },
      },
    };
  }

  test('Die ganze Zahlung liest den Schluessel nie aus dem sicheren Speicher, nach leeren() wieder', async () => {
    const w = zahlungsWelt();
    let gelesen = 0;
    const roh = w.u.speicher.lesen;
    w.u.speicher.lesen = async (k) => {
      if (k === SCHLUESSEL) gelesen++;
      return roh(k);
    };
    const m = mitGemerktemSchluessel(w.u);
    await zahlungFreigeben(m.u, w.z, { an: AN, deckung: DECKUNG });
    expect(await zahlungRunde(m.u, w.z)()).toBe('fertig');
    expect(gelesen).toBe(0);
    genauEineZahlung(w);
    m.leeren();
    w.u.ablage.daten.delete(ZAHLUNG_VORLAGE);
    w.zeit += SENDEN_ALLE;
    await zahlungRunde(m.u, w.z)();
    expect(gelesen).toBe(1);
  });

  test('leeren() vergisst ihn, auch waehrend eines Lesens; loeschen und schreiben ebenso', async () => {
    const g = gezaehlt();
    const m = mitGemerktemSchluessel(g.u as any);
    expect([await m.u.speicher.lesen(SCHLUESSEL), await m.u.speicher.lesen(SCHLUESSEL), g.zahl()]).toEqual(['eins', 'eins', 1]);
    m.leeren();
    g.blockiert.an = true;
    const p = m.u.speicher.lesen(SCHLUESSEL);
    m.leeren();
    g.blockiert.an = false;
    g.warten.forEach((r) => r());
    expect(await p).toBe('eins');
    await m.u.speicher.lesen(SCHLUESSEL);
    expect(g.zahl()).toBe(3);
    await m.u.speicher.schreiben(SCHLUESSEL, 'zwei', true);
    expect([await m.u.speicher.lesen(SCHLUESSEL), g.zahl()]).toEqual(['zwei', 3]);
    await m.u.speicher.loeschen(SCHLUESSEL);
    expect([await m.u.speicher.lesen(SCHLUESSEL), g.zahl()]).toEqual([null, 4]);
  });

  test('Scheitert das Schreiben, gilt der gemerkte Wert nicht weiter', async () => {
    const g = gezaehlt();
    const m = mitGemerktemSchluessel(g.u as any);
    await m.u.speicher.lesen(SCHLUESSEL);
    g.u.speicher.schreiben = async () => {
      throw new Error('voll');
    };
    await expect(m.u.speicher.schreiben(SCHLUESSEL, 'zwei', true)).rejects.toThrow('voll');
    expect([await m.u.speicher.lesen(SCHLUESSEL), g.zahl()]).toEqual(['eins', 2]);
  });
});
