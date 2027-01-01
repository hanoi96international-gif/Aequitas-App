// QA3b, Teil 2 (lib/quantenSZahlung.ts): eine ganze Zahlung mit einer
// Bestaetigung, Ende zu Ende gegen den nachgebauten Dienst (hilfe/dienstWelt.ts)
// und eine nachgebaute Kette, die binden, waehlen und den Briefkasten kennt.
// Dazu: Abbruch an jeder Anfrage, jedem Schreiben und jedem Loeschen (am Ende
// genau ein Token, genau eine Person bezahlt), und die Angriffe.
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(0) }));
jest.mock('../config', () => ({ API_BASE: 'https://knoten.test/api' }));

import { ethers } from 'ethers';
import { QuantenSFehler, adresseVon, pubVon, unterschreiben, unterschriftVon, vorlageText } from '../quantenS';
import { bedarfFuer } from '../quantenSDeckung';
import { NICHT_MEHR, abbrechen, ausgabeLesen, ausgabeSchritt, beendeteVergessen, beginnen } from '../quantenSDienstAusgabe';
import { oeffnen } from '../quantenSHuelle';
import { PFAENDER, PFAENDER_MAX, pfaenderLesen, pfandMerken } from '../quantenSPfandListe';
import { AUSGABE_ANKER, SCHLUESSEL, SCHLUESSEL_WEG, abholen, einloesen, neu, vergessen, zustandAnzeigen, zustandLesen, type Speicher, type ValidatorAngabe } from '../quantenSInhaberin';
import { OeffnungFehltNoch, nachweiseGesichert } from '../quantenSStelle';
import {
  ENDE_PRUEFEN,
  FREIGABE_GILT,
  LAUFZEIT_MIN,
  OEFFNUNG_STILL,
  SENDEN_ALLE,
  SchluesselGesperrt,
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
  zahlungZurueckholen,
  type ZahlungWege,
} from '../quantenSZahlung';
import { API, AUSGEBER, DECKUNG, JETZT, STELLEN, VAL, stelle, type Welt } from './hilfe/dienstWelt';
import { AN, AUFTRAG, EMPFAENGERIN, PFAND, bisZugestellt, freigeben, token, urteilen, zahlungsWelt, type ZWelt } from './hilfe/zahlungsWelt';

/** Die Kette hat den Token beendet: Das Geraet fragt ENDE_PRUEFEN lang nach und loescht so lange nichts; dann nennt es das Ergebnis. */
async function zuEnde(w: ZWelt, ergebnis: string): Promise<void> {
  const da = [w.u.speicher.daten.get(SCHLUESSEL), w.u.ablage.daten.get(ZAHLUNG_VORLAGE)];
  const { stand } = (await zahlungLesen(w.u))!;
  for (const pause of [0, ENDE_PRUEFEN - 1]) {
    w.zeit += pause;
    expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand, weiter: 'warten', ergebnis });
    expect([w.u.speicher.daten.get(SCHLUESSEL), w.u.ablage.daten.get(ZAHLUNG_VORLAGE)]).toEqual(da);
  }
  w.zeit += 1;
  expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: 'beendet', weiter: 'fertig', ergebnis });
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
    await zuEnde(w, 'eingeloest');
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
    await zuEnde(w, 'tot');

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
    await zuEnde(x, 'unbekannt');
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
      for (let i = 0, n = 0; i < 6; i++) {
        try {
          const e = await zahlungSchritt(w.u, w.z);
          expect(e.ergebnis).toBe('eingeloest');
          if (e.weiter === 'fertig') {
            expect(await zustandAnzeigen(w.u)).toBeNull();
            return;
          }
          w.zeit += ENDE_PRUEFEN;
        } catch (e) {
          if (++n > fehlerMax) throw e;
        }
      }
      throw new Error('kein Ende');
    };
    const zahl = zahlungsWelt();
    await bisZugestellt(zahl);
    const ab = zahl.loeschzahl;
    const geschrieben = zahl.schreibzahl;
    await enden(zahl, 0);
    for (let nr = ab + 1; nr <= zahl.loeschzahl; nr++) {
      const w = zahlungsWelt();
      await bisZugestellt(w);
      w.loeschfehler = nr;
      await enden(w, 1);
    }
    for (let nr = geschrieben + 1; nr <= zahl.schreibzahl; nr++) {
      const s = zahlungsWelt();
      await bisZugestellt(s);
      s.schreibfehler = nr;
      await enden(s, 1);
    }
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
    const an = (a: { adresse: string; schluessel: string }, deckung = DECKUNG) => art(zahlungFreigeben(w.u, w.z, { ...AUFTRAG, an: a, deckung }));
    // Falsche Eingaben fallen auf, bevor die Person nach Face ID oder Code gefragt wird.
    expect(await an({ adresse: AN.adresse, schluessel: pubVon('32'.repeat(32)) })).toBe('eingabe');
    expect(await an(AN, 999_999)).toBe('eingabe');
    expect(await an(AN, 1_000_000.5)).toBe('eingabe');
    expect(abfragen).toBe(0);
    expect(await an(stelle('99'))).toBe('eingabe');
    expect(await an(stelle('32'))).toBe('kette');
    expect([await zahlungLesen(w.u), w.anfragen.length, geschrieben]).toEqual([null, 0, 0]);
  });

  test('Pruefung von #257: Ist inzwischen eine andere Wallet offen, auch eine von einem Menschen, bezahlt sie nicht', async () => {
    const w = zahlungsWelt();
    w.menschen.add(stelle('44').adresse);
    const { wallet } = w.z;
    w.z.wallet = { entsperren: async () => ({ privateKey: '0x' + '44'.repeat(32) }) };
    await expect(freigeben(w)).rejects.toThrow('gewechselt');
    expect([await zahlungLesen(w.u), await ausgabeLesen(w.u)]).toEqual([null, null]);
    w.z.wallet = wallet;
    await zahlungFreigeben(w.u, w.z, { ...AUFTRAG, ausgeber: ethers.getAddress(AUFTRAG.ausgeber) }); // die Schreibweise zaehlt nicht
    expect((await zahlungLesen(w.u))?.ausgeber).toBe(AUFTRAG.ausgeber);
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

  test('Bestaetigt, aber noch nicht eingereicht: K steht fest, gebunden ist nichts, also geht es', async () => {
    const w = zahlungsWelt();
    await freigeben(w);
    for (let i = 0; i < 20 && (await ausgabeLesen(w.u))?.stand !== 'beantwortet'; i++) await zahlungSchritt(w.u, w.z);
    expect((await ausgabeLesen(w.u))?.k).toMatch(/^[0-9a-f]{64}$/);
    await zahlungAbbrechen(w.u);
    expect([(await zahlungLesen(w.u))?.ergebnis, await ausgabeLesen(w.u), await zustandAnzeigen(w.u), w.ausgaben.length]).toEqual(['abgebrochen', null, null, 0]);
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
    await w.u.speicher.schreiben(ZAHLUNG, JSON.stringify({ ...z, stand: 'ausgabe' }), false);
    expect(await art(zahlungAbbrechen(w.u))).toBe('reihenfolge');
    await bisZugestellt(w, 0);
    genauEineZahlung(w);
  });
});

/** Schritte (mit Urteil der Kette nach jeder Anmeldung), bis die Zahlung beendet ist; ein Fehler zaehlt wie ein Neustart der App. Ist der Token beendet, vergeht die Zeit, die das Geraet nachfragt. */
async function bisZurueck(w: ZWelt, fehlerMax = 0): Promise<string | undefined> {
  for (let i = 0, n = 0; i < 60; i++) {
    try {
      const e = await zahlungSchritt(w.u, w.z);
      if (e.weiter === 'fertig') return e.ergebnis;
      if (e.weiter === 'warten' && w.kette.size && token(w).tot) w.zeit += ENDE_PRUEFEN;
    } catch (e) {
      if (++n > fehlerMax) throw e;
    }
    if (w.kette.size && token(w).anmeldung) urteilen(w);
  }
  throw new Error('kein Ende');
}

describe('Zurueckholen', () => {
  /** Der Token ist an die eigene Wallet zurueck: genau einmal gewaehlt und angemeldet, nichts ging an die empfangende Person. */
  async function genauZurueck(w: ZWelt): Promise<void> {
    const k = w.ausgaben[0].quanten_w.k;
    expect([w.ausgaben.length, w.gebunden.length, w.gewaehlt.length, w.angemeldet.map((f) => f.b), w.briefe]).toEqual([1, 1, 1, ['1'], []]);
    expect(w.guthaben).toBe(10_000_000 - PFAND);
    expect((await pfaenderLesen(w.u.ablage)).map((e) => e.k)).toEqual([k]);
    expect([await zustandAnzeigen(w.u), await ausgabeLesen(w.u), w.u.ablage.daten.has(ZAHLUNG_VORLAGE), await nachweiseGesichert(w.u)]).toEqual([null, null, false, []]);
  }
  const bezahlbar = async () => {
    const w = zahlungsWelt();
    await bis(w, 'bezahlen');
    return w;
  };

  test('Ausgegeben, aber nicht bezahlt: Die Deckung kommt auf die eigene Wallet zurueck, danach ist das Geraet frei', async () => {
    const w = await bezahlbar();
    expect((await zahlungZurueckholen(w.u)).stand).toBe('zurueckholen');
    expect(await zahlungRunde(w.u, w.z)()).toBe('weiter');
    expect(w.angemeldet).toHaveLength(1);
    // Waehrend die Kette urteilt, geht nichts noch einmal hinaus; noch einmal zurueckholen aendert nichts.
    await zahlungZurueckholen(w.u);
    expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: 'zurueckholen', weiter: 'warten' });
    urteilen(w);
    await zuEnde(w, 'zurueckgeholt');
    expect(await zahlungSchritt(w.u, w.z)).toEqual({ stand: 'beendet', weiter: 'fertig', k: w.ausgaben[0].quanten_w.k, ergebnis: 'zurueckgeholt' });
    await genauZurueck(w);
    await zahlungAbbrechen(w.u);
    w.guthaben = 10_000_000;
    await freigeben(w);
  });

  test('In jedem Schritt der Zahlung: Es ist nichts ausgegeben oder alles zurueck, bis bezahlt ist', async () => {
    const ergebnisse = new Set<string | undefined>();
    for (let schritte = 0; ; schritte++) {
      const w = zahlungsWelt();
      await freigeben(w);
      for (let i = 0; i < schritte; i++) await zahlungSchritt(w.u, w.z);
      if ((await zahlungLesen(w.u))!.stand === 'zugestellt') {
        // Die Vorlage ist unterschrieben: Dann ist bezahlt.
        expect(await art(zahlungZurueckholen(w.u))).toBe('reihenfolge');
        expect((await zahlungLesen(w.u))!.stand).toBe('zugestellt');
        break;
      }
      await zahlungZurueckholen(w.u);
      const e = await bisZurueck(w);
      ergebnisse.add(e);
      if (e === 'zurueckgeholt') await genauZurueck(w);
      else expect([e, w.ausgaben.length, w.guthaben, w.briefe.length, await zustandAnzeigen(w.u)]).toEqual(['abgebrochen', 0, 10_000_000, 0, null]);
      expect(schritte).toBeLessThan(20);
    }
    expect([...ergebnisse]).toEqual(['abgebrochen', 'zurueckgeholt']);
  });

  test('Scheitert die Ausgabe danach, beginnt sie nicht neu', async () => {
    const w = zahlungsWelt();
    w.kaputt = true;
    await freigeben(w);
    await zahlungSchritt(w.u, w.z);
    await zahlungZurueckholen(w.u);
    expect([await bisZurueck(w), w.ausgaben.length]).toEqual(['abgebrochen', 0]);
    expect(await art(zahlungZurueckholen(w.u))).toBe('reihenfolge');
  });

  test.each(['davor', 'danach'] as const)('Netz bricht %s ab, an jeder Anfrage: am Ende genau einmal zurueck', async (wo) => {
    const zahl = await bezahlbar();
    const ab = zahl.anfragen.length;
    await zahlungZurueckholen(zahl.u);
    await bisZurueck(zahl);
    expect(zahl.anfragen.length - ab).toBeGreaterThan(10);
    for (let nr = ab + 1; nr <= zahl.anfragen.length; nr++) {
      const w = await bezahlbar();
      w.stoeren = (i) => (i === nr ? wo : null);
      await zahlungZurueckholen(w.u);
      expect([nr, await bisZurueck(w, 1)]).toEqual([nr, 'zurueckgeholt']);
      await genauZurueck(w);
    }
  });

  test('Die App endet an jedem Schreiben und Loeschen: am Ende genau einmal zurueck', async () => {
    const zahl = await bezahlbar();
    const [s, l] = [zahl.schreibzahl, zahl.loeschzahl];
    await zahlungZurueckholen(zahl.u);
    await bisZurueck(zahl);
    const faelle: Partial<Welt>[] = [];
    for (let nr = s + 1; nr <= zahl.schreibzahl; nr++) faelle.push({ schreibfehler: nr }, { schreibfehler: nr, schreibenDanach: true });
    for (let nr = l + 1; nr <= zahl.loeschzahl; nr++) faelle.push({ loeschfehler: nr });
    for (const fall of faelle) {
      const w = await bezahlbar();
      Object.assign(w, fall);
      await zahlungZurueckholen(w.u).catch(() => zahlungZurueckholen(w.u));
      expect([fall, await bisZurueck(w, 1)]).toEqual([fall, 'zurueckgeholt']);
      await genauZurueck(w);
    }
  });

  test('Die Wahl fuer die empfangende Person war schon auf der Kette: Zurueck geht es nicht, bezahlt wird nur nach einer neuen Freigabe', async () => {
    const w = await bezahlbar();
    // Die App endet nach der Wahl, bevor die Vorlage gesichert ist.
    w.stoeren = (_, url) => (url.endsWith('/s_waehlen') ? 'danach' : null);
    await expect(zahlungSchritt(w.u, w.z)).rejects.toThrow();
    expect(w.gewaehlt).toHaveLength(1);
    await zahlungZurueckholen(w.u);
    for (let i = 0; i < 3; i++) expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: 'bezahlen', weiter: 'bestaetigen' });
    await zahlungZurueckholen(w.u);
    expect(await zahlungRunde(w.u, w.z)()).toBe('bestaetigen');
    expect([w.briefe.length, w.angemeldet.length, w.u.ablage.daten.has(ZAHLUNG_VORLAGE)]).toEqual([0, 0, false]);
    await zahlungErneuern(w.u, w.z);
    expect(await zahlungRunde(w.u, w.z)()).toBe('fertig');
    genauEineZahlung(w);
  });

  test('Die Validatoren geben die Oeffnung noch nicht heraus, oder die Kette urteilt nicht: Es wartet und meldet wieder an', async () => {
    const w = await bezahlbar();
    await zahlungZurueckholen(w.u);
    const innen = w.u.fetchFn;
    w.u.fetchFn = (async (url: string, init?: RequestInit) => (url.includes('/validator/oeffnung?') ? ({ ok: false, status: 409, text: async () => '{}' } as Response) : innen(url, init))) as typeof fetch;
    for (let i = 0; i < 5; i++) expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: 'zurueckholen', weiter: 'warten' });
    expect(w.angemeldet).toHaveLength(0);
    w.u.fetchFn = innen;
    await zahlungSchritt(w.u, w.z);
    delete token(w).anmeldung; // die Frist der Offenlegung lief ab, kein Fehlversuch
    await zahlungSchritt(w.u, w.z);
    expect(w.angemeldet).toHaveLength(2);
    urteilen(w);
    expect(await bisZurueck(w)).toBe('zurueckgeholt');
  });

  test('Fehlt das Guthaben fuers Pfand, sagt es das und bindet nichts', async () => {
    const w = await bezahlbar();
    w.guthaben = PFAND - 1;
    await zahlungZurueckholen(w.u);
    expect(await zahlungSchritt(w.u, w.z)).toEqual({ stand: 'zurueckholen', weiter: 'aufladen', k: token(w).k, pfand: PFAND });
    expect(w.gebunden).toHaveLength(0);
    w.guthaben = PFAND;
    expect(await bisZurueck(w)).toBe('zurueckgeholt');
  });

  test('Besteht der Token seine Stichprobe nicht, meldet es ihn nicht an; nur nach der Rueckfrage, bis die Kette ihn beendet', async () => {
    const w = zahlungsWelt();
    Object.assign(w, { kaputt: true, verschwiegen: true });
    await bis(w, 'bezahlen');
    const k = token(w).k;
    await zahlungZurueckholen(w.u);
    expect(await art(zahlungZurueckholen(w.u, { trotzdem: k }))).toBe('eingabe'); // noch weist ihn nichts ab
    for (let i = 0; i < 2; i++) expect(await art(zahlungSchritt(w.u, w.z))).toBe('pruefung');
    expect(w.angemeldet).toHaveLength(0);
    for (const falsch of ['ab'.repeat(32), '']) expect(await art(zahlungZurueckholen(w.u, { trotzdem: falsch }))).toBe('eingabe');
    await zahlungZurueckholen(w.u);
    expect(await art(zahlungSchritt(w.u, w.z))).toBe('pruefung');
    await zahlungZurueckholen(w.u, { trotzdem: k });
    expect(await bisZurueck(w)).toBe('tot');
    expect([w.angemeldet.length, await zustandAnzeigen(w.u), (await pfaenderLesen(w.u.ablage)).map((e) => e.k)]).toEqual([3, null, [k]]);
  });

  test('Weist die Kette ab, was nach der eigenen Rechnung besteht, meldet es nicht von allein noch einmal an', async () => {
    const w = await bezahlbar();
    await zahlungZurueckholen(w.u);
    await zahlungSchritt(w.u, w.z);
    delete token(w).anmeldung;
    token(w).fehl = 1;
    for (let i = 0; i < 2; i++) expect(await art(zahlungSchritt(w.u, w.z))).toBe('pruefung');
    expect(w.angemeldet).toHaveLength(1);
  });

  test('Eine einzelne falsche Angabe des Knotens haelt nichts auf: Der naechste Schritt rechnet neu', async () => {
    const w = await bezahlbar();
    await zahlungZurueckholen(w.u);
    await zahlungSchritt(w.u, w.z);
    delete token(w).anmeldung; // die Frist der Offenlegung lief ab
    token(w).fehl = 1;
    expect(await art(zahlungSchritt(w.u, w.z))).toBe('pruefung');
    expect((await zahlungLesen(w.u))?.untauglich).toBe('offen');
    token(w).fehl = 0;
    await zahlungSchritt(w.u, w.z);
    expect([w.angemeldet.length, (await zahlungLesen(w.u))?.untauglich]).toEqual([2, undefined]);
    expect(await art(zahlungZurueckholen(w.u, { trotzdem: token(w).k }))).toBe('eingabe');
    // Nennt er bei der Anmeldung zu viele Fehlversuche, zaehlt danach die kleinere Zahl.
    delete token(w).anmeldung;
    await w.u.speicher.schreiben(ZAHLUNG, JSON.stringify({ ...(await zahlungLesen(w.u))!, angemeldet: 2 }), false);
    await zahlungSchritt(w.u, w.z);
    expect([w.angemeldet.length, (await zahlungLesen(w.u))?.angemeldet]).toEqual([3, 0]);
    urteilen(w);
    expect(await bisZurueck(w)).toBe('zurueckgeholt');
  });

  test('Nennt der Knoten nach der eigenen Anmeldung die Wahl fuer die empfangende Person, bleibt es beim Zurueckholen', async () => {
    const w = await bezahlbar();
    await zahlungZurueckholen(w.u);
    await zahlungSchritt(w.u, w.z);
    const e = token(w);
    delete e.anmeldung;
    e.c = 1 - e.c;
    const vorher = [...w.u.speicher.daten, ...w.u.ablage.daten];
    expect(await art(zahlungSchritt(w.u, w.z))).toBe('antwort');
    expect([...w.u.speicher.daten, ...w.u.ablage.daten]).toEqual(vorher);
    e.c = 1 - e.c;
    expect(await bisZurueck(w)).toBe('zurueckgeholt');
    expect([w.gebunden.length, w.gewaehlt.length, w.angemeldet.map((f) => f.b), w.briefe]).toEqual([1, 1, ['1', '1'], []]);
  });

  test('Gibt ein Validator die Oeffnung auf Dauer nicht heraus, nennt es nach einer Stunde den Grund und versucht es weiter', async () => {
    const w = await bezahlbar();
    await zahlungZurueckholen(w.u);
    const innen = w.u.fetchFn;
    w.u.fetchFn = (async (url: string, init?: RequestInit) => (url.includes('/validator/oeffnung?') ? ({ ok: false, status: 409, text: async () => '{}' } as Response) : innen(url, init))) as typeof fetch;
    w.zeit = (await zahlungLesen(w.u))!.seit! + OEFFNUNG_STILL;
    expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: 'zurueckholen', weiter: 'warten' });
    w.zeit += 1;
    for (let i = 0; i < 2; i++) await expect(zahlungSchritt(w.u, w.z)).rejects.toThrow(OeffnungFehltNoch);
    expect(w.angemeldet).toHaveLength(0);
    w.u.fetchFn = innen;
    expect(await bisZurueck(w)).toBe('zurueckgeholt');
    await genauZurueck(w);
  });

  test('Schluessel weg: vor der Vorlage nur der Ausweg nach der Rueckfrage, danach geht es ohne ihn zu Ende', async () => {
    const w = await bezahlbar();
    const k = token(w).k;
    await zahlungZurueckholen(w.u);
    w.u.speicher.daten.delete(SCHLUESSEL);
    await expect(zahlungSchritt(w.u, w.z)).rejects.toThrow();
    await zahlungAbbrechen(w.u, { tokenAufgeben: k });
    expect((await zahlungLesen(w.u))?.ergebnis).toBe('verloren');

    const x = await bezahlbar();
    x.stoeren = (_, url) => (url.endsWith('/s_anmelden') ? 'davor' : null);
    await zahlungZurueckholen(x.u);
    await expect(zahlungSchritt(x.u, x.z)).rejects.toThrow();
    x.stoeren = () => null;
    x.u.speicher.daten.delete(SCHLUESSEL);
    expect(await art(zahlungAbbrechen(x.u, { tokenAufgeben: token(x).k }))).toBe('reihenfolge');
    expect(await bisZurueck(x)).toBe('zurueckgeholt');
    await genauZurueck(x);
  });

  test('Ein beschaedigter Eintrag gilt nicht', async () => {
    const w = await bezahlbar();
    await zahlungZurueckholen(w.u);
    const z = (await zahlungLesen(w.u))!;
    for (const falsch of [{ seit: undefined }, { zurueck: 1 }, { angekommen: true }, { angekommen: -1 }, { angemeldet: -1 }, { untauglich: 'ja' }, { laeuftAb: -1 }, { laeuftAb: '1800000000' }, { laeuftAb: 253_402_300_800 }, { k: undefined }]) {
      await w.u.speicher.schreiben(ZAHLUNG, JSON.stringify({ ...z, ...falsch }), false);
      await expect(zahlungSchritt(w.u, w.z)).rejects.toThrow(ZahlungVerloren);
    }
  });
});

// Nr. 222: Das Geraet hat den Schluessel oder den Zustand der Inhaberin verloren.
describe('Ausweg, wenn der Token nicht mehr zu verwenden ist', () => {
  const FREMD = 'ab'.repeat(32);
  const schluesselWeg = (w: ZWelt) => void w.u.speicher.daten.delete(SCHLUESSEL);
  const zustandWeg = (w: ZWelt) => {
    for (const k of [...w.u.ablage.daten.keys()]) if (k.startsWith('aequitas.quantenS.inhaberin.zustand.')) w.u.ablage.daten.set(k, '00');
  };
  const eingereicht = async (w: ZWelt) => {
    w.annahme = () => 503;
    await freigeben(w);
    await expect(zahlungRunde(w.u, w.z)()).rejects.toThrow();
    w.annahme = () => 200;
  };
  const ausgegeben = async (w: ZWelt) => {
    await freigeben(w);
    for (let i = 0; i < 20 && !w.ausgaben.length; i++) await zahlungSchritt(w.u, w.z);
    expect((await ausgabeLesen(w.u))?.k).toBe(token(w).k);
  };
  /** Das Geraet ist leer, die Zahlung verloren gemeldet, und eine neue geht durch. */
  async function freiFuerNeue(w: ZWelt, k: string | undefined): Promise<void> {
    const z = await zahlungLesen(w.u);
    expect([z?.stand, z?.ergebnis, z?.k]).toEqual(['beendet', 'verloren', k]);
    expect([await zustandAnzeigen(w.u), await ausgabeLesen(w.u), w.u.speicher.daten.has(SCHLUESSEL), w.u.ablage.daten.has(ZAHLUNG_VORLAGE)]).toEqual([null, null, false, false]);
    await zahlungAbbrechen(w.u);
    expect(await zahlungLesen(w.u)).toBeNull();
    const vorher = w.ausgaben.length;
    w.guthaben = 10_000_000;
    await freigeben(w);
    await zahlungRunde(w.u, w.z)();
    expect((await zahlungLesen(w.u))?.stand).toBe('zugestellt');
    expect(w.ausgaben).toHaveLength(vorher + 1);
  }

  test.each<[string, (w: ZWelt) => Promise<void>, (w: ZWelt) => void]>([
    ['ausgegeben, Schluessel weg', ausgegeben, schluesselWeg],
    ['ausgegeben, Zustand weg', ausgegeben, zustandWeg],
    ['abgeholt, Schluessel weg', (w) => bis(w, 'bezahlen'), schluesselWeg],
    ['abgeholt, Zustand weg', (w) => bis(w, 'bezahlen'), zustandWeg],
    ['gebunden, Schluessel und Vorlage weg', (w) => bis(w, 'zugestellt'), (w) => (schluesselWeg(w), void w.u.ablage.daten.delete(ZAHLUNG_VORLAGE))],
    ['gebunden, Zustand weg und Vorlage kaputt', (w) => bis(w, 'zugestellt'), (w) => (zustandWeg(w), void w.u.ablage.daten.set(ZAHLUNG_VORLAGE, 'kaputt'))],
  ])('%s: erst nach der Rueckfrage mit genau diesem K, dann ist das Geraet frei', async (_, dahin, kaputt) => {
    const w = zahlungsWelt();
    await dahin(w);
    const k = token(w).k;
    // Solange alles da ist, gibt auch die Rueckfrage den Token nicht auf.
    for (const opt of [undefined, { tokenAufgeben: k }, { verlorenAufraeumen: true }, { tokenAufgeben: k, verlorenAufraeumen: true }]) expect(await art(zahlungAbbrechen(w.u, opt))).toBe('reihenfolge');
    kaputt(w);
    await expect(zahlungSchritt(w.u, w.z)).rejects.toThrow();
    // Der Token lebt: Seine Ausgabe geht nicht ohne die Rueckfrage weg.
    expect((await ausgabeLesen(w.u))?.k).toBe(dahin === ausgegeben ? k : undefined);
    const vorher = [...w.u.speicher.daten, ...w.u.ablage.daten];
    for (const opt of [undefined, { verlorenAufraeumen: true }]) expect(await art(zahlungAbbrechen(w.u, opt))).toBe('reihenfolge');
    for (const falsch of [FREMD, '']) expect(await art(zahlungAbbrechen(w.u, { tokenAufgeben: falsch }))).toBe('eingabe');
    expect([...w.u.speicher.daten, ...w.u.ablage.daten]).toEqual(vorher);
    await zahlungAbbrechen(w.u, { tokenAufgeben: k });
    // Loest die empfangende Person ihn doch noch ein, kommt das Pfand zurueck.
    expect((await pfaenderLesen(w.u.ablage)).map((e) => e.k)).toEqual([k]);
    await freiFuerNeue(w, k);
  });

  test('Endet die App beim Aufgeben, geht es danach zu Ende und nie zurueck', async () => {
    const zahl = zahlungsWelt();
    await bis(zahl, 'bezahlen');
    schluesselWeg(zahl);
    const ab = zahl.loeschzahl;
    await zahlungAbbrechen(zahl.u, { tokenAufgeben: token(zahl).k });
    expect(zahl.loeschzahl).toBeGreaterThan(ab);
    for (let nr = ab + 1; nr <= zahl.loeschzahl; nr++) {
      const w = zahlungsWelt();
      await bis(w, 'bezahlen');
      schluesselWeg(w);
      const k = token(w).k;
      w.loeschfehler = nr;
      await expect(zahlungAbbrechen(w.u, { tokenAufgeben: k })).rejects.toThrow('App beendet');
      expect(await zahlungRunde(w.u, w.z)()).toBe('fertig');
      await freiFuerNeue(w, k);
    }
  });

  test('Nur ein Nachweis zaehlt: Laesst sich der Schluessel gerade nicht lesen oder antwortet die Kette nicht, bleibt alles', async () => {
    const w = zahlungsWelt();
    await bis(w, 'bezahlen');
    const k = token(w).k;
    const lesen = w.u.speicher.lesen;
    w.u.speicher.lesen = async (n) => {
      if (n === SCHLUESSEL) throw new Error('Abfrage abgebrochen');
      return lesen(n);
    };
    await expect(zahlungAbbrechen(w.u, { tokenAufgeben: k })).rejects.toThrow('Abfrage abgebrochen');
    w.u.speicher.lesen = lesen;
    schluesselWeg(w);
    w.stoeren = (_nr, url) => (url.includes('/note?k=') ? 'davor' : null);
    expect(await art(zahlungAbbrechen(w.u, { tokenAufgeben: k }))).toBe('netz');
    expect((await zahlungLesen(w.u))?.stand).toBe('bezahlen');
  });

  test('Hat das Geraet die Vorlage noch, geht die Zahlung auch ohne Schluessel zu Ende', async () => {
    for (const kaputt of [schluesselWeg, zustandWeg]) {
      const w = zahlungsWelt();
      await bis(w, 'zugestellt');
      kaputt(w);
      const k = token(w).k;
      expect(await art(zahlungAbbrechen(w.u, { tokenAufgeben: k }))).toBe('reihenfolge');
      await bisZugestellt(w, 0);
      genauEineZahlung(w);
      w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit });
      await zuEnde(w, 'eingeloest');
      expect(await zustandAnzeigen(w.u)).toBeNull();
    }
  });

  test('Eingereicht und nie angenommen: nach dem Fenster der Kette endet sie als abgebrochen, vorher nicht', async () => {
    for (const kaputt of [() => undefined, schluesselWeg, zustandWeg]) {
      const w = zahlungsWelt();
      await eingereicht(w);
      kaputt(w);
      const { k, zeit } = (await ausgabeLesen(w.u))!;
      for (const opt of [undefined, { tokenAufgeben: k }]) expect(await art(zahlungAbbrechen(w.u, opt))).toBe('reihenfolge');
      w.zeit = zeit! + NICHT_MEHR + 1;
      // Hat das Geraet noch alles, um den Token abzuholen, genuegt eine einzelne Antwort des Knotens nicht.
      if (kaputt !== schluesselWeg && kaputt !== zustandWeg) {
        await nochNicht(w, undefined);
        w.zeit += ENDE_PRUEFEN - 1;
        await bleibtAlles(w, [undefined]);
        w.zeit += 1;
      }
      await zahlungAbbrechen(w.u);
      expect([(await zahlungLesen(w.u))?.ergebnis, await zustandAnzeigen(w.u), await ausgabeLesen(w.u), w.ausgaben.length]).toEqual(['abgebrochen', null, null, 0]);
    }
  });

  test('Zustand der Ausgabe weg (Neuinstallation unter iOS): nur mit eigener Rueckfrage, danach ist das Geraet frei', async () => {
    for (const dahin of [ausgegeben, eingereicht]) {
      const w = zahlungsWelt();
      await dahin(w);
      const { k } = (await ausgabeLesen(w.u))!;
      w.u.ablage.daten.clear();
      await expect(zahlungSchritt(w.u, w.z)).rejects.toThrow();
      for (const opt of [undefined, { tokenAufgeben: k }]) expect(await art(zahlungAbbrechen(w.u, opt))).toBe('geraet');
      // Sie kann eingereicht sein: Die Rueckfrage nennt deshalb ihr K.
      expect(await art(zahlungAbbrechen(w.u, { verlorenAufraeumen: true }))).toBe('reihenfolge');
      expect(await art(zahlungAbbrechen(w.u, { verlorenAufraeumen: true, tokenAufgeben: FREMD }))).toBe('eingabe');
      expect((await zahlungLesen(w.u))?.stand).toBe('ausgabe');
      await zahlungAbbrechen(w.u, { verlorenAufraeumen: true, tokenAufgeben: k });
      expect((await pfaenderLesen(w.u.ablage)).map((e) => e.k)).toEqual([k]);
      await freiFuerNeue(w, k);
    }
  });

  test('Gleich nach der Freigabe alles in der Ablage weg: nach der Rueckfrage ist das Geraet frei', async () => {
    const w = zahlungsWelt();
    await freigeben(w);
    w.u.ablage.daten.clear();
    expect(await art(zahlungAbbrechen(w.u))).toBe('geraet');
    await zahlungAbbrechen(w.u, { verlorenAufraeumen: true });
    await freiFuerNeue(w, undefined);
  });

  test('Liegt statt des Tokens eine fremde Bestellung im Geraet, ist er nicht zu verwenden, und sie bleibt', async () => {
    const w = zahlungsWelt();
    await bis(w, 'bezahlen');
    const k = token(w).k;
    schluesselWeg(w);
    await vergessen(w.u, { tokenAufgeben: k });
    await neu(w.u, 1104, 1, STELLEN, w.f.validatoren);
    const da = [await zustandAnzeigen(w.u), w.u.speicher.daten.get(SCHLUESSEL)];
    expect(await art(zahlungSchritt(w.u, w.z))).toBe('geraet'); // Abholen mit der fremden Bestellung versucht es gar nicht
    await zahlungAbbrechen(w.u, { tokenAufgeben: k });
    expect([(await zahlungLesen(w.u))?.ergebnis, await zustandAnzeigen(w.u), w.u.speicher.daten.get(SCHLUESSEL)]).toEqual(['verloren', ...da]);
  });

  test('Ist der Zustand einer fremden Ausgabe verloren, raeumt ihn die Zahlung nicht weg', async () => {
    const w = zahlungsWelt();
    await bis(w, 'bezahlen');
    const k = token(w).k;
    schluesselWeg(w);
    await w.u.speicher.schreiben(AUSGABE_ANKER, 'kaputt', false);
    expect(await art(zahlungAbbrechen(w.u, { verlorenAufraeumen: true, tokenAufgeben: k }))).toBe('geraet');
    expect([w.u.speicher.daten.get(AUSGABE_ANKER), (await zahlungLesen(w.u))?.stand]).toEqual(['kaputt', 'bezahlen']);
  });

  /** Nur der Zustand der Ausgabe ist weg; Bestellung, Chiffrate und Schluessel der Inhaberin bleiben. */
  const ausgabeWeg = (w: ZWelt) => {
    const da = [...w.u.ablage.daten.keys()].filter((x) => x.startsWith('aequitas.quantenS.ausgabe.zustand.'));
    expect(da.length).toBeGreaterThan(0);
    for (const x of da) w.u.ablage.daten.set(x, 'kaputt');
  };
  const bleibtAlles = async (w: ZWelt, opts: Parameters<typeof zahlungAbbrechen>[1][]) => {
    const vorher = [...w.u.speicher.daten, ...w.u.ablage.daten];
    for (const opt of opts) expect(await art(zahlungAbbrechen(w.u, opt))).toBe('reihenfolge');
    expect([...w.u.speicher.daten, ...w.u.ablage.daten]).toEqual(vorher);
  };

  /** Der Knoten kennt den Token nicht: Die Frist (ENDE_PRUEFEN) beginnt, und ausser ihr aendert sich im Geraet nichts. */
  const nochNicht = async (w: ZWelt, opt: Parameters<typeof zahlungAbbrechen>[1]) => {
    const rest = () => [...w.u.speicher.daten, ...w.u.ablage.daten].filter(([k]) => k !== ZAHLUNG);
    const [vorher, z] = [rest(), await zahlungLesen(w.u)];
    await expect(zahlungAbbrechen(w.u, opt)).rejects.toThrow('der Knoten kennt den Token dieser Zahlung nicht');
    expect(rest()).toEqual(vorher);
    expect(await zahlungLesen(w.u)).toEqual({ ...z, ende: w.zeit });
  };

  test('Laesst sich der Zustand der Ausgabe nur gerade nicht lesen, ist er nicht verloren', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    const lesen = w.u.ablage.lesen;
    let mal = 0;
    w.u.ablage.lesen = async (n) => {
      if (n.startsWith('aequitas.quantenS.ausgabe.zustand.') && !mal++) throw new Error('Ablage gesperrt');
      return lesen(n);
    };
    await expect(zahlungSchritt(w.u, w.z)).rejects.toThrow('Ablage gesperrt');
    expect(mal).toBe(1);
    expect((await ausgabeLesen(w.u))?.k).toBe(token(w).k);
    await bisZugestellt(w, 0);
    genauEineZahlung(w);
  });

  test.each([false, true])('Nur der Zustand der Ausgabe weg, der Token steht auf der Kette: Er wird nie aufgegeben, sondern abgeholt (zurueck: %s)', async (zurueck) => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    ausgabeWeg(w);
    const k = token(w).k;
    await bleibtAlles(w, [{ verlorenAufraeumen: true }, { verlorenAufraeumen: true, tokenAufgeben: k }]);
    if (zurueck) {
      await zahlungZurueckholen(w.u);
      for (let i = 0; i < 9 && !w.angemeldet.length; i++) await zahlungSchritt(w.u, w.z);
      expect([w.ausgaben.length, w.gebunden.length, w.angemeldet.map((f) => f.b)]).toEqual([1, 1, ['1']]);
    } else {
      await bisZugestellt(w, 0);
      genauEineZahlung(w);
    }
  });

  test('Nennt der Knoten den Token beendet, bevor das Geraet ihn abgeholt hat, glaubt es das nicht und loescht nichts', async () => {
    for (const zurueck of [false, true]) {
      const w = zahlungsWelt();
      await ausgegeben(w);
      ausgabeWeg(w);
      if (zurueck) await zahlungZurueckholen(w.u);
      expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: zurueck ? 'zurueckholen' : 'bezahlen', weiter: 'sofort' });
      const st = token(w);
      const da = [...w.u.speicher.daten, ...w.u.ablage.daten];
      w.kette.set(st.k, { k: st.k, tot: true, urteil: 'eingeloest', ende: w.zeit });
      for (let i = 0; i < 3; i++) {
        expect(await art(zahlungSchritt(w.u, w.z))).toBe('antwort');
        w.zeit += ENDE_PRUEFEN;
      }
      expect([...w.u.speicher.daten, ...w.u.ablage.daten]).toEqual(da);
      w.kette.set(st.k, st);
      if (zurueck) expect(await bisZurueck(w)).toBe('zurueckgeholt');
      else await bisZugestellt(w, 0);
    }
  });

  test('Nennt der Knoten den Token beendet, waehrend die Ausgabe und seine Bestellung noch da sind, glaubt es das auch nicht', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    expect([(await zustandAnzeigen(w.u))?.k, (await zahlungLesen(w.u))!.stand]).toEqual([undefined, 'ausgabe']);
    const st = token(w);
    const da = [...w.u.speicher.daten, ...w.u.ablage.daten];
    w.kette.set(st.k, { k: st.k, tot: true, urteil: 'eingeloest', ende: w.zeit });
    for (let i = 0; i < 3; i++) {
      await expect(zahlungSchritt(w.u, w.z)).rejects.toThrow();
      w.zeit += ENDE_PRUEFEN;
    }
    expect([...w.u.speicher.daten, ...w.u.ablage.daten]).toEqual(da);
    w.kette.set(st.k, st);
    await bisZugestellt(w, 0);
    genauEineZahlung(w);
  });

  test('Nur der Zustand der Ausgabe weg, und die App endet danach an jedem Schreiben oder Loeschen: am Ende genau eine Zahlung', async () => {
    const bereit = async () => {
      const w = zahlungsWelt();
      await ausgegeben(w);
      ausgabeWeg(w);
      return w;
    };
    const zahl = await bereit();
    const [ab, abLoeschen] = [zahl.schreibzahl, zahl.loeschzahl];
    await bisZugestellt(zahl, 0);
    for (const [feld, von, nach] of [['schreibfehler', ab, zahl.schreibzahl], ['loeschfehler', abLoeschen, zahl.loeschzahl]] as const) {
      expect(nach).toBeGreaterThan(von);
      for (let nr = von + 1; nr <= nach; nr++) {
        const w = await bereit();
        Object.assign(w, { [feld]: nr });
        expect(await bisZugestellt(w)).toBeLessThanOrEqual(1); // manches Loeschen darf scheitern
        genauEineZahlung(w);
      }
    }
  });

  test('Zustand der Ausgabe weg, der Token steht (noch) nicht auf der Kette: Es wartet das Fenster der Kette ab, danach abgebrochen; kommt er doch, geht es weiter', async () => {
    const w = zahlungsWelt();
    await eingereicht(w);
    ausgabeWeg(w);
    const { k } = (await zahlungLesen(w.u))!;
    const { zeit } = (await zahlungLesen(w.u))!;
    for (const jetzt of [w.zeit, zeit + FREIGABE_GILT + NICHT_MEHR]) {
      w.zeit = jetzt;
      expect(await art(zahlungSchritt(w.u, w.z))).toBe('geraet');
      await bleibtAlles(w, [{ verlorenAufraeumen: true }, { verlorenAufraeumen: true, tokenAufgeben: k }]);
      // Der Grund ist die Kette, nicht das Geraet: Hier hilft nur warten.
      await expect(zahlungAbbrechen(w.u, { verlorenAufraeumen: true, tokenAufgeben: k })).rejects.toThrow('steht (noch) nicht auf der Kette');
    }
    w.zeit += 1;
    await nochNicht(w, { verlorenAufraeumen: true });
    w.zeit += ENDE_PRUEFEN;
    // Endet die App dabei, braucht es die Rueckfrage noch einmal.
    w.loeschfehler = w.loeschzahl + 1;
    await expect(zahlungAbbrechen(w.u, { verlorenAufraeumen: true })).rejects.toThrow('App beendet');
    for (const rest of [zahlungAbbrechen(w.u), zahlungSchritt(w.u, w.z)]) expect(await art(rest)).toBe('geraet');
    expect((await zahlungLesen(w.u))?.stand).toBe('aufgeben');
    await zahlungAbbrechen(w.u, { verlorenAufraeumen: true });
    expect([(await zahlungLesen(w.u))?.ergebnis, await zustandAnzeigen(w.u), await ausgabeLesen(w.u), w.ausgaben.length]).toEqual(['abgebrochen', null, null, 0]);

    // Der Knoten kannte den Token nur eine Weile nicht.
    const x = zahlungsWelt();
    await ausgegeben(x);
    ausgabeWeg(x);
    const st = token(x);
    x.kette.clear();
    expect(await art(zahlungSchritt(x.u, x.z))).toBe('geraet');
    await bleibtAlles(x, [{ verlorenAufraeumen: true, tokenAufgeben: st.k }]);
    x.kette.set(st.k, st);
    await bisZugestellt(x, 0);
    genauEineZahlung(x);
  });

  test.each([
    ['ohne Schritt dazwischen', false],
    ['mit einem Schritt dazwischen', true],
  ])('Pruefung von #257: Der Knoten kennt die Ausgabe noch nicht, und erst geht der Eintrag der Zahlung verloren, dann ihre Ausgabe (%s): Es bleibt alles, und kommt sie an, kommt der Token zurueck', async (_, schritt) => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    const { k, zeit } = (await ausgabeLesen(w.u))!;
    const { bestellung } = (await zahlungLesen(w.u))!;
    const t = token(w);
    w.kette.delete(k!);
    w.zeit += 3600;
    await w.u.speicher.schreiben(ZAHLUNG, 'kaputt', false);
    const auf = { verlorenAufraeumen: true };
    await zahlungAbbrechen(w.u, auf);
    expect(await zahlungLesen(w.u)).toMatchObject({ stand: 'ausgabe', zurueck: true, k, zeit, knoten: zeit, bestellung });
    if (schritt) expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: 'ausgabe', weiter: 'warten' });
    ausgabeWeg(w);
    const vorher = [...w.u.speicher.daten, ...w.u.ablage.daten];
    for (let i = 0; i < 3; i++) {
      await expect(zahlungAbbrechen(w.u, auf)).rejects.toThrow('steht (noch) nicht auf der Kette');
      w.zeit += ENDE_PRUEFEN;
    }
    expect([...w.u.speicher.daten, ...w.u.ablage.daten]).toEqual(vorher);
    w.kette.set(k!, t);
    expect(await bisZurueck(w)).toBe('zurueckgeholt');
    expect([w.ausgaben.length, w.briefe.length]).toEqual([1, 0]);
  });

  test('N2: Eine einzelne Antwort „kenne ich nicht“ loescht Bestellung und Schluessel nie; kennt der Knoten den Token wieder, beginnt die Frist neu', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    ausgabeWeg(w);
    const st = token(w);
    const auf = { verlorenAufraeumen: true };
    w.zeit = (await zahlungLesen(w.u))!.zeit + FREIGABE_GILT + NICHT_MEHR + 100;
    w.kette.clear();
    await nochNicht(w, auf);
    w.zeit += ENDE_PRUEFEN - 1;
    await bleibtAlles(w, [auf, { ...auf, tokenAufgeben: st.k }]);
    // Stellt jemand die Uhr des Geraets zurueck, zaehlt die Frist von dort neu.
    w.zeit = (await zahlungLesen(w.u))!.ende! - 1;
    await nochNicht(w, auf);
    // Er steht doch dort.
    w.kette.set(st.k, st);
    expect(await art(zahlungAbbrechen(w.u, auf))).toBe('reihenfolge');
    expect((await zahlungLesen(w.u))!.ende).toBeUndefined();
    w.kette.clear();
    w.zeit += ENDE_PRUEFEN;
    await nochNicht(w, auf);
    w.kette.set(st.k, st);
    expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: 'bezahlen', weiter: 'sofort' });
    expect(await zahlungLesen(w.u)).toMatchObject({ stand: 'bezahlen', k: st.k });
    expect((await zahlungLesen(w.u))!.ende).toBeUndefined();
    expect((await zahlungSchritt(w.u, w.z)).weiter).toBe('bestaetigen'); // Die Freigabe ist laengst abgelaufen.
    await zahlungZurueckholen(w.u);
    expect(await bisZurueck(w)).toBe('zurueckgeholt');
  });

  test('Pruefung von #267 (N1): Nennt der Knoten den Token beim Abbrechen von Hand wieder lebend, beginnt die Frist neu, auch wenn die Ausgabe noch da ist', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    const echt = token(w);
    w.zeit += 9 * 86400;
    w.kette.clear();
    await nochNicht(w, undefined);
    w.kette.set(echt.k, echt);
    await expect(zahlungAbbrechen(w.u)).rejects.toThrow('laesst sich noch verwenden');
    expect((await zahlungLesen(w.u))!.ende).toBeUndefined();
    w.zeit += 86400;
    w.kette.clear();
    await nochNicht(w, undefined); // Eine einzelne Antwort: Die alte Frist gilt nicht mehr.
    w.kette.set(echt.k, echt);
    await zahlungZurueckholen(w.u);
    expect(await bisZurueck(w)).toBe('zurueckgeholt');
    expect([w.ausgaben.length, w.briefe.length]).toEqual([1, 0]);
  });

  test('Nennt der Knoten den Token beendet, verlaengert Abbrechen von Hand die Frist nicht', async () => {
    const w = zahlungsWelt();
    await bis(w, 'bezahlen');
    w.zeit += 90 * 86400;
    w.kette.set(token(w).k, { k: token(w).k, tot: true, urteil: 'abgelaufen' });
    await zahlungSchritt(w.u, w.z);
    expect((await zahlungLesen(w.u))!.ende).toBe(w.zeit);
    w.zeit += ENDE_PRUEFEN;
    await bleibtAlles(w, [undefined, { verlorenAufraeumen: true }]);
    expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ weiter: 'fertig', ergebnis: 'zurueckgeholt' });
  });

  test('Kommt der Zustand der Ausgabe wieder, beginnt die Frist neu', async () => {
    const w = zahlungsWelt();
    await eingereicht(w);
    const vorher = new Map(w.u.ablage.daten);
    ausgabeWeg(w);
    const auf = { verlorenAufraeumen: true };
    w.zeit = (await zahlungLesen(w.u))!.zeit + FREIGABE_GILT + NICHT_MEHR + 1;
    await nochNicht(w, auf);
    expect((await zahlungLesen(w.u))!.ende).toBe(w.zeit);
    const zerstoert = new Map(w.u.ablage.daten);
    for (const [k, v] of vorher) w.u.ablage.daten.set(k, v);
    w.stoeren = () => 'davor';
    await expect(zahlungSchritt(w.u, w.z)).rejects.toThrow();
    w.stoeren = () => null;
    expect((await zahlungLesen(w.u))!.ende).toBeUndefined();
    w.u.ablage.daten.clear();
    for (const [k, v] of zerstoert) w.u.ablage.daten.set(k, v);
    w.zeit += ENDE_PRUEFEN;
    await nochNicht(w, auf);
  });

  test('N3: Heute andere Validatoren oder keine Antwort: Abgeholt wird bei denen der Ausgabe, mit der Schnittstelle von heute', async () => {
    const neueWelt = async () => {
      const w = zahlungsWelt();
      await ausgegeben(w);
      ausgabeWeg(w);
      w.anfragen.length = 0;
      return w;
    };
    const fremd = { ...stelle('77'), api: 'https://fremd.test/api' };
    const heute: ((alt: ValidatorAngabe[]) => Promise<ValidatorAngabe[]>)[] = [
      async () => [fremd],
      async () => [],
      async (alt) => [fremd, ...[...alt].reverse()],
      async () => {
        throw new Error('Netz');
      },
    ];
    for (const f of heute) {
      const w = await neueWelt();
      const alt = w.f.validatoren;
      w.z = { ...w.z, validatoren: () => f(alt) };
      await bisZugestellt(w, 0);
      genauEineZahlung(w);
      expect(w.anfragen.filter((x) => x.includes('fremd.test'))).toEqual([]);
    }
    // Ist ein Validator umgezogen, gilt seine Schnittstelle von heute.
    const w = await neueWelt();
    const neuApi = 'https://umgezogen.test/api';
    const innen = w.u.fetchFn;
    const dort: string[] = [];
    w.u.fetchFn = ((url: string, init?: RequestInit) => {
      if (url.startsWith(neuApi)) dort.push(url);
      if (url.startsWith(w.f.validatoren[0].api)) return Promise.reject(new Error('Netz'));
      return innen(url.replace(neuApi, w.f.validatoren[0].api), init);
    }) as unknown as typeof fetch;
    w.z = { ...w.z, validatoren: async () => w.f.validatoren.map((v, i) => (i ? v : { adresse: ethers.getAddress(v.adresse), api: neuApi })) };
    await bisZugestellt(w, 0);
    expect(dort.length).toBeGreaterThan(0);
    genauEineZahlung(w);
  });

  test('Zustand der Ausgabe und Chiffrate der Bestellung weg: Abholen geht nicht mehr, also nach der Rueckfrage mit K', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    ausgabeWeg(w);
    const chiffrate = 'aequitas.quantenS.inhaberin.chiffrate';
    const c = w.u.ablage.daten.get(chiffrate)!;
    const k = token(w).k;
    for (const kaputt of [undefined, 'kaputt', '[]', c.replace(/[0-9a-f]"\]$/, (x) => (x[0] === '0' ? '1' : '0') + x.slice(1)), 'null']) {
      if (kaputt === undefined) w.u.ablage.daten.delete(chiffrate);
      else w.u.ablage.daten.set(chiffrate, kaputt);
      expect([kaputt, await art(zahlungSchritt(w.u, w.z))]).toEqual([kaputt, 'geraet']);
      expect(await art(zahlungAbbrechen(w.u, { verlorenAufraeumen: true }))).toBe('reihenfolge');
    }
    await zahlungAbbrechen(w.u, { verlorenAufraeumen: true, tokenAufgeben: k });
    await freiFuerNeue(w, k);
  });

  test('Ist der Token schon beendet, gibt ihn niemand auf: Die Zahlung nennt, was daraus wurde', async () => {
    for (const [dahin, vorlage, ergebnis] of [['zugestellt', true, 'eingeloest'], ['zugestellt', false, 'eingeloest'], ['bezahlen', false, 'unbekannt']] as const) {
      const w = zahlungsWelt();
      await bis(w, dahin);
      schluesselWeg(w);
      if (!vorlage) w.u.ablage.daten.delete(ZAHLUNG_VORLAGE);
      const k = token(w).k;
      w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit });
      if (dahin === 'bezahlen') zustandWeg(w); // sonst nennt es den Knoten unglaubwuerdig: nie gebunden
      expect(await art(zahlungAbbrechen(w.u, { tokenAufgeben: k }))).toBe('reihenfolge');
      await zuEnde(w, ergebnis);
    }
  });

  test('Von Hand abgeholt und verwendet, bevor die Zahlung ihn abholte, danach ging der Zustand verloren: Die Zahlung endet trotzdem', async () => {
    for (const auch of [() => undefined, ausgabeWeg]) {
      const w = zahlungsWelt();
      await ausgegeben(w);
      const k = token(w).k;
      await abholen(w.u, k, w.f.validatoren);
      zustandWeg(w);
      auch(w);
      w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit });
      expect(await art(zahlungAbbrechen(w.u, { tokenAufgeben: k, verlorenAufraeumen: true }))).toBe('reihenfolge');
      expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: 'bezahlen', weiter: 'sofort' });
      await zuEnde(w, 'unbekannt');
      expect([await zustandAnzeigen(w.u), await ausgabeLesen(w.u)]).toEqual([null, null]);
    }
  });

  test.each<[string, (w: ZWelt) => void]>([
    ['Zustand kaputt', zustandWeg],
    ['nur ein Rest ohne Anker', (w) => void w.u.speicher.daten.delete('aequitas.quantenS.inhaberin.anker')],
  ])('N1: Von Hand abgeholt und verwendet, %s, und die App endet an jedem Loeschen: Die Zahlung endet mit dem Ergebnis der Kette, und das Geraet wird frei', async (_, kaputt) => {
    const bereit = async () => {
      const w = zahlungsWelt();
      await ausgegeben(w);
      const k = token(w).k;
      await abholen(w.u, k, w.f.validatoren);
      kaputt(w);
      w.kette.set(k, { k, tot: true, urteil: 'eingeloest', ende: w.zeit });
      expect(await beendeteVergessen(w.u, 'cd'.repeat(16))).toBe(false); // die Ausgabe einer anderen Zahlung
      expect((await ausgabeLesen(w.u))?.k).toBe(k);
      return w;
    };
    const bisEnde = async (w: ZWelt): Promise<number> => {
      let fehler = 0;
      for (let i = 0; i < 8; i++) {
        const e = await zahlungSchritt(w.u, w.z).catch((f) => void (fehler++, expect(String(f)).toContain('App beendet')));
        if (e?.stand === 'beendet') return fehler;
        w.zeit += ENDE_PRUEFEN;
      }
      throw new Error('kein Ende');
    };
    const zahl = await bereit();
    const ab = zahl.loeschzahl;
    expect(await bisEnde(zahl)).toBe(0);
    expect(zahl.loeschzahl).toBeGreaterThan(ab);
    for (let nr = ab; nr <= zahl.loeschzahl; nr++) {
      const w = nr === ab ? zahl : await bereit();
      if (nr > ab) {
        w.loeschfehler = nr;
        expect(await bisEnde(w)).toBeLessThanOrEqual(1);
        w.loeschfehler = 0;
      }
      expect([nr, (await zahlungLesen(w.u))!.ergebnis]).toEqual([nr, 'unbekannt']);
      expect([await zustandAnzeigen(w.u), await ausgabeLesen(w.u), w.u.speicher.daten.has(SCHLUESSEL), w.ausgaben.length]).toEqual([null, null, false, 1]);
      await zahlungAbbrechen(w.u);
      w.guthaben = 10_000_000;
      await freigeben(w);
      expect((await zahlungSchritt(w.u, w.z)).stand).toBe('ausgabe');
    }
  });

  test('Fehlen nur die Chiffrate der Bestellung, hat die Ausgabe eine Kopie: Der Token wird nie aufgegeben, sondern abgeholt', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    const { k } = token(w);
    expect(w.u.ablage.daten.delete('aequitas.quantenS.inhaberin.chiffrate')).toBe(true);
    await expect(zahlungAbbrechen(w.u, { tokenAufgeben: k })).rejects.toThrow('laesst sich noch verwenden');
    await bisZugestellt(w, 0);
    genauEineZahlung(w);
  });

  test('Missbrauch: Der Knoten holt genau bei der Frage nach der Blockzeit auf: Die Zahlung endet nicht, weder von Hand noch von allein', async () => {
    const holtAuf = (w: ZWelt, k: string, st: Record<string, any>): (() => number) => {
      let nr = 0;
      w.kette.clear();
      w.stoeren = (_, url) => {
        if (url.endsWith('/health/combined') && ++nr === 1) w.kette.set(k, st);
        return null;
      };
      return () => nr;
    };
    const w = zahlungsWelt();
    await ausgegeben(w);
    ausgabeWeg(w);
    const st = token(w);
    const auf = { verlorenAufraeumen: true };
    w.zeit = (await zahlungLesen(w.u))!.zeit + FREIGABE_GILT + NICHT_MEHR + 100;
    w.kette.clear();
    await nochNicht(w, auf);
    w.zeit += ENDE_PRUEFEN;
    let fragen = holtAuf(w, st.k, st);
    expect([await art(zahlungAbbrechen(w.u, auf)), fragen(), (await zahlungLesen(w.u))!.stand]).toEqual(['reihenfolge', 1, 'ausgabe']);
    w.stoeren = () => null;
    expect(await art(zahlungAbbrechen(w.u, auf))).toBe('reihenfolge'); // Er steht dort und lebt.

    const x = zahlungsWelt();
    await bisZugestellt(x, 0);
    const da = token(x);
    x.kette.clear();
    x.zeit = (await zahlungLesen(x.u))!.zeit + 200 * 86400;
    expect(await zahlungSchritt(x.u, x.z)).toMatchObject({ stand: 'zugestellt', weiter: 'warten' }); // die Frist laeuft
    x.zeit += ENDE_PRUEFEN;
    fragen = holtAuf(x, da.k, da);
    expect(await zahlungSchritt(x.u, x.z)).toMatchObject({ stand: 'zugestellt' });
    const nachher = (await zahlungLesen(x.u))!;
    expect([fragen(), nachher.stand, nachher.ende]).toEqual([1, 'zugestellt', undefined]);
  });

  test('Blockzeit nicht lesbar: Eine zugestellte Zahlung, deren Token lebt, geht weiter; fehlt er, wartet sie', async () => {
    for (const kaputt of ['davor' as const, () => ({ chain: {} })]) {
      const w = zahlungsWelt();
      await bisZugestellt(w, 0);
      w.zeit += 20 * 86400;
      w.stoeren = (_, url) => (url.endsWith('/health/combined') ? kaputt : null);
      expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: 'zugestellt' });
      w.kette.clear();
      expect(await art(zahlungSchritt(w.u, w.z))).toBe(kaputt === 'davor' ? 'netz' : 'antwort');
      expect((await zahlungLesen(w.u))!.stand).toBe('zugestellt');
    }
  });

  test('Blockzeit nicht lesbar: Abbrechen nennt bei lebendem Token trotzdem den richtigen Grund; fehlt er, endet die Zahlung nicht', async () => {
    for (const kaputt of ['davor' as const, () => ({ chain: {} })]) {
      const w = zahlungsWelt();
      await ausgegeben(w);
      w.zeit += NICHT_MEHR + 100;
      w.stoeren = (_, url) => (url.endsWith('/health/combined') ? kaputt : null);
      await expect(zahlungAbbrechen(w.u)).rejects.toThrow('laesst sich noch verwenden');
      w.kette.clear();
      expect(await art(zahlungAbbrechen(w.u))).toBe(kaputt === 'davor' ? 'netz' : 'antwort');
      expect(await zahlungLesen(w.u)).toMatchObject({ stand: 'ausgabe' });
      expect((await zahlungLesen(w.u))!.ergebnis).toBeUndefined();
    }
  });

  test('Fehlen nur die Chiffrate der Bestellung, genuegt beim Abbrechen auch dann eine einzelne Antwort „kenne ich nicht“ nicht', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    const echt = token(w);
    w.u.ablage.daten.delete('aequitas.quantenS.inhaberin.chiffrate');
    w.zeit += NICHT_MEHR + 100;
    w.kette.clear();
    await nochNicht(w, undefined);
    w.kette.set(echt.k, echt);
    await zahlungZurueckholen(w.u);
    expect(await bisZurueck(w)).toBe('zurueckgeholt');
    expect([w.ausgaben.length, w.briefe.length]).toEqual([1, 0]);
  });

  test('N4: Passt die Zahlung mit K und den Validatoren nicht mit Reserve in den sicheren Speicher, wird nichts eingereicht, und sie laesst sich abbrechen; passt sie gerade, geht sie bis zum Ende', async () => {
    const mitApi = (laenge: number): ZWelt => {
      const w = zahlungsWelt();
      const { api } = w.f.validatoren[0];
      const lang = api.padEnd(laenge, 'a');
      const innen = w.u.fetchFn;
      w.u.fetchFn = ((url: string, init?: RequestInit) => innen(url.replace(lang, api), init)) as unknown as typeof fetch;
      w.f.validatoren[0].api = lang;
      return w;
    };
    const eins = mitApi(0);
    await ausgegeben(eins);
    const grenze = eins.f.validatoren[0].api.length + 2048 - 256 - eins.u.speicher.daten.get(ZAHLUNG)!.length;
    for (const zurueck of [false, true]) {
      const w = mitApi(grenze);
      await ausgegeben(w);
      expect(w.u.speicher.daten.get(ZAHLUNG)).toHaveLength(2048 - 256);
      if (zurueck) {
        await zahlungZurueckholen(w.u);
        expect(await bisZurueck(w)).toBe('zurueckgeholt');
      } else {
        await bisZugestellt(w, 0);
        genauEineZahlung(w);
      }
    }
    for (const laenge of [grenze + 1, 4096]) {
      const w = mitApi(laenge);
      await freigeben(w);
      expect(await art(zahlungRunde(w.u, w.z)())).toBe('geraet');
      expect([(await zahlungLesen(w.u))!.k, w.ausgaben.length, w.guthaben]).toEqual([undefined, 0, 10_000_000]);
      await zahlungAbbrechen(w.u);
      expect([(await zahlungLesen(w.u))?.ergebnis, await ausgabeLesen(w.u)]).toEqual(['abgebrochen', null]);
    }
  });

  test('Abgeholt, die App endet vor dem Aufraeumen der Ausgabe, und deren Zustand geht verloren: Nichts bleibt haengen', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    const k = token(w).k;
    await abholen(w.u, k, w.f.validatoren);
    expect([(await zustandAnzeigen(w.u))?.k, (await ausgabeLesen(w.u))?.k]).toEqual([k, k]);
    ausgabeWeg(w);
    await bleibtAlles(w, [{ verlorenAufraeumen: true }, { verlorenAufraeumen: true, tokenAufgeben: k }]);
    await bisZugestellt(w, 0);
    genauEineZahlung(w);
  });

  test('Der Knoten kennt den Token beim Abbrechen erst nicht und dann doch: Er kommt auf die eigene Wallet zurueck', async () => {
    const w = zahlungsWelt();
    await ausgegeben(w);
    const st = token(w);
    w.zeit = (await ausgabeLesen(w.u))!.zeit! + NICHT_MEHR + 1;
    w.kette.clear();
    await nochNicht(w, undefined);
    w.zeit += ENDE_PRUEFEN;
    let gefragt = 0;
    w.stoeren = (_nr, url) => {
      if (!url.includes('/note?k=')) return null;
      if (gefragt++) w.kette.set(st.k, st);
      else w.kette.clear();
      return null;
    };
    expect(await art(zahlungAbbrechen(w.u))).toBe('reihenfolge');
    w.stoeren = () => null;
    expect(await zahlungLesen(w.u)).toMatchObject({ stand: 'ausgabe', k: st.k, zurueck: true });
    expect([(await zahlungLesen(w.u))!.ergebnis, (await zahlungLesen(w.u))!.ende]).toEqual([undefined, undefined]);
    expect(await bisZurueck(w)).toBe('zurueckgeholt');
    expect([w.ausgaben.length, w.gebunden.length, w.angemeldet.map((f) => f.b), w.briefe]).toEqual([1, 1, ['1'], []]);
  });

  test('Token abgeholt, aber noch nicht als abgeholt gesichert, und der Zustand weg: ebenso', async () => {
    const w = zahlungsWelt();
    await bis(w, 'bezahlen');
    await w.u.speicher.schreiben(ZAHLUNG, JSON.stringify({ ...(await zahlungLesen(w.u))!, stand: 'ausgabe' }), false);
    zustandWeg(w);
    const k = token(w).k;
    for (const opt of [undefined, { verlorenAufraeumen: true }]) expect(await art(zahlungAbbrechen(w.u, opt))).toBe('reihenfolge');
    await zahlungAbbrechen(w.u, { tokenAufgeben: k });
    await freiFuerNeue(w, k);
  });

  test('Ist der Token schon beendet, endet die Zahlung auch ohne lesbaren Zustand', async () => {
    const w = zahlungsWelt();
    await bis(w, 'bezahlen');
    zustandWeg(w);
    const k = token(w).k;
    w.kette.set(k, { k, tot: true, urteil: 'tot', ende: w.zeit });
    await zuEnde(w, 'tot');
    expect(await zustandAnzeigen(w.u)).toBeNull();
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
    const mitToken = { ...gut, stand: 'bezahlen', k: 'ab'.repeat(32), validatoren: w.f.validatoren };
    const ohne = (v: unknown) => JSON.stringify({ ...mitToken, validatoren: v });
    w.u.speicher.daten.set(ZAHLUNG, JSON.stringify(mitToken));
    expect(await zahlungLesen(w.u)).toEqual(mitToken);
    const falsch = [ohne(undefined), ohne([]), ohne('x'), ohne([null]), ohne([{ adresse: '0x1', api: API }]), ohne([{ adresse: w.f.validatoren[0].adresse }]), ohne(Array(6).fill(w.f.validatoren[0])), JSON.stringify({ ...gut, validatoren: [] }), '', 'x', 'null', '[]', '{}', JSON.stringify({ ...gut, stand: 'neu' }), JSON.stringify({ ...mitToken, k: undefined }), JSON.stringify({ ...gut, an: { adresse: '0x1', schluessel: '' } }),
      JSON.stringify({ ...gut, deckung: '3000000' }), JSON.stringify({ ...gut, zeit: -1 }), JSON.stringify({ ...mitToken, stand: 'zugestellt' }), JSON.stringify({ ...gut, stand: 'beendet' }),
      JSON.stringify({ ...gut, x: 'y'.repeat(2048) }), JSON.stringify({ ...gut, id: undefined }), JSON.stringify({ ...gut, id: 'x' }), JSON.stringify({ ...gut, knoten: undefined }), JSON.stringify({ ...gut, bestellung: 'x' }),
      JSON.stringify({ ...gut, ende: -1 }), JSON.stringify({ ...gut, erste: '1' }), JSON.stringify({ ...gut, ende: 1, urteil: 'x' }), JSON.stringify({ ...mitToken, stand: 'zugestellt', seit: 1, gesendet: 1 })];
    for (const f of falsch) {
      w.u.speicher.daten.set(ZAHLUNG, f);
      await expect(zahlungSchritt(w.u, w.z)).rejects.toBeInstanceOf(ZahlungVerloren);
      await expect(zahlungAbbrechen(w.u)).rejects.toBeInstanceOf(ZahlungVerloren);
      await expect(freigeben(w)).rejects.toBeInstanceOf(ZahlungVerloren);
    }
    // Ihre Ausgabe geht mit: Sonst sperrte sie jede neue Zahlung.
    expect((await ausgabeLesen(w.u))?.stand).toBe('angelegt');
    await zahlungAbbrechen(w.u, { verlorenAufraeumen: true });
    expect(await zahlungLesen(w.u)).toMatchObject({ stand: 'beendet', ergebnis: 'abgebrochen' });
    expect([await ausgabeLesen(w.u), w.ausgaben.length]).toEqual([null, 0]);
  });

  test('Eine fremde Ausgabe oder ein fremder Token im Geraet wird nie fuer diese Zahlung genommen', async () => {
    const w = zahlungsWelt();
    await freigeben(w);
    const z = JSON.parse(w.u.speicher.daten.get(ZAHLUNG)!);
    for (const anders of [{ deckung: DECKUNG + 1 }, { ausgeber: adresseVon(VAL[0]) }, { an: stelle('32') }, { id: 'ab'.repeat(16) }]) {
      w.u.speicher.daten.set(ZAHLUNG, JSON.stringify({ ...z, ...anders }));
      expect(await art(zahlungSchritt(w.u, w.z))).toBe('reihenfolge');
    }
    expect(w.anfragen.filter((a) => a.includes('vormerken'))).toHaveLength(0);
    w.u.speicher.daten.set(ZAHLUNG, JSON.stringify(z));
    await bis(w, 'bezahlen');
    const b = JSON.parse(w.u.speicher.daten.get(ZAHLUNG)!);
    w.kette.set('ab'.repeat(32), { ...token(w), k: 'ab'.repeat(32) });
    for (const anders of [{ k: 'ab'.repeat(32) }, { an: stelle('32') }, { ausgeber: adresseVon(VAL[0]) }, { bestellung: 'ab'.repeat(32) }, { bestellung: undefined }]) {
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
    await zuEnde(w, 'eingeloest');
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
    // auch eine mit genau denselben Annahmestellen
    await neu(w.u, 1104, 1, [AN, { adresse: adresseVon(AUSGEBER), schluessel: pubVon(AUSGEBER) }], w.f.validatoren);
    await zuEnde(w, 'eingeloest');
    expect(await zustandAnzeigen(w.u)).not.toBeNull();
  });
});

const takte = async (): Promise<void> => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

describe('Nachpruefung von #250', () => {
  const eigeneStellen: typeof STELLEN = [AN, { adresse: adresseVon(AUSGEBER), schluessel: pubVon(AUSGEBER) }];
  /** Bestellung im Geraet: ihre Basen und der Schluessel der Inhaberin. */
  const bestellung = async (w: ZWelt) => [(await zustandLesen(w.u))?.basenHash, w.u.speicher.daten.get(SCHLUESSEL)];

  test('N4: Eine Bestellung, die gerade entsteht, raeumt die endende Zahlung nicht weg', async () => {
    const w = zahlungsWelt();
    await bis(w, 'zugestellt');
    const k = token(w).k;
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest' });
    expect((await zahlungSchritt(w.u, w.z)).weiter).toBe('warten');
    w.zeit += ENDE_PRUEFEN;
    await vergessen(w.u);
    // neu wartet noch auf den Schluessel des Validators, waehrend die Zahlung aufraeumt.
    const innen = w.u.fetchFn;
    let weiter = () => {};
    const tor = new Promise<void>((r) => (weiter = r));
    w.u.fetchFn = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/validator/schluessel')) await tor;
      return innen(url, init);
    }) as typeof fetch;
    const neue = neu(w.u, 1104, 1, STELLEN, w.f.validatoren);
    await takte();
    const ende = zahlungSchritt(w.u, w.z);
    await takte();
    weiter();
    const { inhaberin } = await neue;
    expect((await ende).stand).toBe('beendet');
    const [basen, schl] = await bestellung(w);
    expect([basen?.length, adresseVon(schl as string)]).toEqual([1, inhaberin]);
  });

  test('N4: abbrechen raeumt nur seine Bestellung weg, nicht die, die von Hand an ihre Stelle trat', async () => {
    const w = zahlungsWelt();
    await beginnen(w.u, w.w, { ...w.f, stellen: eigeneStellen });
    await ausgabeSchritt(w.u, w.w);
    const alte = await bestellung(w);
    // Sobald die Ausgabe geloescht ist, darf die Person die Bestellung vergessen und eine neue anlegen.
    const { loeschen } = w.u.speicher;
    let neue: Promise<unknown> | null = null;
    w.u.speicher.loeschen = async (key) => {
      await loeschen(key);
      if (key === AUSGABE_ANKER) neue ??= Promise.all([vergessen(w.u), neu(w.u, 1104, 1, eigeneStellen, w.f.validatoren)]);
    };
    await abbrechen(w.u);
    await neue;
    const da = await bestellung(w);
    expect(neue).not.toBeNull();
    expect([typeof alte[1], typeof da[1], da[1] === alte[1], await ausgabeLesen(w.u)]).toEqual(['string', 'string', false, null]);
  });

  test('Die Reihe: zwei Bestellungen zugleich, und vergessen waehrend einer Bestellung: Zustand und Schluessel gehoeren immer zusammen', async () => {
    const w = zahlungsWelt();
    const [a, b] = await Promise.allSettled([1, 2].map(() => neu(w.u, 1104, 1, STELLEN, w.f.validatoren)));
    expect([a.status, b.status]).toEqual(['fulfilled', 'rejected']);
    expect(adresseVon(w.u.speicher.daten.get(SCHLUESSEL)!)).toBe((a as PromiseFulfilledResult<{ inhaberin: string }>).value.inhaberin);

    const x = zahlungsWelt();
    const { schreiben } = x.u.speicher;
    let weg: Promise<void> | null = null;
    x.u.speicher.schreiben = async (key, v, g) => {
      await schreiben(key, v, g);
      if (key !== SCHLUESSEL) return;
      weg = vergessen(x.u);
      await takte();
    };
    await neu(x.u, 1104, 1, STELLEN, x.f.validatoren);
    await weg;
    expect([await zustandAnzeigen(x.u), x.u.speicher.daten.has(SCHLUESSEL)]).toEqual([null, false]);
  });

  test('Ein Rest ohne Anker bleibt, wenn diese Zahlung keine Bestellung hatte', async () => {
    const w = zahlungsWelt();
    await freigeben(w);
    const z = JSON.parse(w.u.speicher.daten.get(ZAHLUNG)!);
    await zahlungAbbrechen(w.u);
    await neu(w.u, 1104, 1, STELLEN, w.f.validatoren);
    w.u.speicher.daten.delete('aequitas.quantenS.inhaberin.anker');
    const da = [w.u.speicher.daten.get(SCHLUESSEL), ...w.u.ablage.daten.keys()];
    w.u.speicher.daten.set(ZAHLUNG, JSON.stringify({ ...z, stand: 'aufgeben', ergebnis: 'abgebrochen' }));
    expect((await zahlungSchritt(w.u, w.z)).ergebnis).toBe('abgebrochen');
    expect([w.u.speicher.daten.get(SCHLUESSEL), ...w.u.ablage.daten.keys()]).toEqual(da);
    await expect(zustandAnzeigen(w.u)).rejects.toThrow('Anker fehlt');
  });

  test('Abgebrochen gleich nach der Bestellung, und die App endet an jedem Loeschen: Danach ist das Geraet frei', async () => {
    // Die Bestellung liegt im Geraet, die Zahlung kennt ihr Merkmal noch nicht.
    const bestellt = async () => {
      const w = zahlungsWelt();
      await freigeben(w);
      await zahlungSchritt(w.u, w.z);
      expect([(await zahlungLesen(w.u))?.bestellung, w.u.speicher.daten.has(SCHLUESSEL)]).toEqual([undefined, true]);
      return w;
    };
    const zahl = await bestellt();
    const ab = zahl.loeschzahl;
    await zahlungAbbrechen(zahl.u);
    expect(zahl.loeschzahl - ab).toBeGreaterThan(3);
    for (let nr = ab + 1; nr <= zahl.loeschzahl; nr++) {
      const w = await bestellt();
      w.loeschfehler = nr;
      await expect(zahlungAbbrechen(w.u)).rejects.toThrow('App beendet');
      expect([nr, await zahlungRunde(w.u, w.z)()]).toEqual([nr, 'fertig']);
      expect([nr, (await zahlungLesen(w.u))?.ergebnis, await zustandAnzeigen(w.u), await ausgabeLesen(w.u), w.u.speicher.daten.has(SCHLUESSEL)]).toEqual([nr, 'abgebrochen', null, null, false]);
      await freigeben(w);
    }
  });

  test('Beginnt waehrend der Freigabe von Hand eine Ausgabe, scheitert die Freigabe und laesst sie stehen', async () => {
    const w = zahlungsWelt();
    // Zwischen dem Blick auf das Geraet und dem Sichern der Zahlung.
    const { schreiben } = w.u.speicher;
    let fremd = '';
    w.u.speicher.schreiben = async (key, v, g) => {
      if (key === ZAHLUNG && !fremd) {
        fremd = 'beginnt';
        await beginnen(w.u, w.w, { ...w.f, stellen: eigeneStellen });
        await ausgabeSchritt(w.u, w.w);
        fremd = w.u.speicher.daten.get(SCHLUESSEL)!;
      }
      return schreiben(key, v, g);
    };
    expect(await art(freigeben(w))).toBe('reihenfolge');
    expect([await zahlungLesen(w.u), (await ausgabeLesen(w.u))?.stand, w.u.speicher.daten.get(SCHLUESSEL)]).toEqual([null, 'vormerken', fremd]);
  });

  test('Eine Ausgabe mit derselben Kennung, aber dem Geld einer anderen Wallet gilt nicht als eigene', async () => {
    const w = zahlungsWelt();
    await freigeben(w);
    const z = w.u.speicher.daten.get(ZAHLUNG)!;
    await zahlungAbbrechen(w.u);
    const wallet = { entsperren: async () => ({ privateKey: '0x' + '33'.repeat(32) }) } as unknown as ZahlungWege['wallet'];
    await beginnen(w.u, { ...w.w, wallet }, { ...w.f, stellen: eigeneStellen, zu: JSON.parse(z).id });
    w.u.speicher.daten.set(ZAHLUNG, z);
    expect(await art(zahlungSchritt(w.u, w.z))).toBe('reihenfolge');
  });

  test('Aendert sich der Schluessel, waehrend er gelesen wird, gilt der gelesene nicht weiter', async () => {
    const w = zahlungsWelt();
    const m = mitGemerktemSchluessel(w.u);
    await neu(w.u, 1104, 1, STELLEN, w.f.validatoren);
    const erster = w.u.speicher.daten.get(SCHLUESSEL)!;
    const { lesen } = w.u.speicher;
    let einmal = true;
    w.u.speicher.lesen = async (key) => {
      const r = await lesen(key);
      if (key === SCHLUESSEL && einmal) {
        einmal = false;
        await vergessen(w.u);
        await neu(w.u, 1104, 1, STELLEN, w.f.validatoren);
      }
      return r;
    };
    expect(await m.u.speicher.lesen(SCHLUESSEL)).toBe(erster);
    const zweiter = w.u.speicher.daten.get(SCHLUESSEL)!;
    expect([await m.u.speicher.lesen(SCHLUESSEL), zweiter === erster]).toEqual([zweiter, false]);

    // Ebenso, wenn neu einen Schluessel ersetzt, der ohne Bestellung liegen blieb.
    const x = zahlungsWelt();
    const n = mitGemerktemSchluessel(x.u);
    x.u.speicher.daten.set(SCHLUESSEL, '77'.repeat(32));
    expect(await n.u.speicher.lesen(SCHLUESSEL)).toBe('77'.repeat(32));
    await neu(x.u, 1104, 1, STELLEN, x.f.validatoren);
    expect(await n.u.speicher.lesen(SCHLUESSEL)).toBe(x.u.speicher.daten.get(SCHLUESSEL));
  });
});

describe('Pruefung von #250', () => {
  const BRIEF_LIEGT = 8 * 86400; // briefkasten.go im Knoten

  const eigeneStellen: typeof STELLEN = [AN, { adresse: adresseVon(AUSGEBER), schluessel: pubVon(AUSGEBER) }];
  const schluesselDa = (w: ZWelt) => w.u.speicher.daten.has(SCHLUESSEL);
  /** Von Hand auf der Token-Seite vorgelegt, mit dem Pfand der eigenen Wallet. */
  const vonHand = (w: ZWelt, b: 0 | 1) => einloesen(w.u, b, undefined, { betrag: PFAND, geber: { adresse: adresseVon(AUSGEBER), unterschreiben: async (m) => unterschreiben(AUSGEBER, m) } });

  test('M1: Der Knoten nennt einen nie gebundenen Token beendet: Fehler, und nichts wird geloescht, auch nicht spaeter', async () => {
    for (const urteil of ['tot', 'eingeloest', undefined]) {
      const w = zahlungsWelt();
      await bis(w, 'bezahlen');
      const echt = token(w);
      w.kette.set(echt.k, { k: echt.k, tot: true, urteil });
      for (const pause of [0, ENDE_PRUEFEN, ENDE_PRUEFEN]) {
        w.zeit += pause;
        expect(await art(zahlungSchritt(w.u, w.z))).toBe('antwort');
      }
      expect([schluesselDa(w), (await zustandLesen(w.u))?.k]).toEqual([true, echt.k]);
      w.kette.set(echt.k, echt);
      await bisZugestellt(w, 0);
      genauEineZahlung(w);
    }
  });

  describe('Laufzeit: Der Token ist abgelaufen, der Wert ist wieder auf der eigenen Wallet', () => {
    const ablaufen = (w: ZWelt) => {
      const { k } = token(w);
      w.kette.set(k, { k, tot: true, urteil: 'abgelaufen', ende: w.zeit });
      return k;
    };

    test.each(['bezahlen', 'zugestellt', 'zurueckholen'])('%s: Es endet mit `zurueckgeholt`, und das Geraet ist frei', async (stand) => {
      const w = zahlungsWelt();
      if (stand === 'zurueckholen') {
        await bis(w, 'bezahlen');
        await zahlungZurueckholen(w.u);
      }
      await bis(w, stand);
      const k = token(w).k;
      w.zeit += 90 * 86400;
      ablaufen(w);
      expect(await zahlungSchritt(w.u, w.z)).toEqual({ stand, weiter: 'warten', k, ergebnis: 'zurueckgeholt' });
      expect(schluesselDa(w)).toBe(true);
      await zuEnde(w, 'zurueckgeholt');
      expect([schluesselDa(w), await zustandLesen(w.u)]).toEqual([false, null]);
      await zahlungAbbrechen(w.u);
      w.guthaben = 10_000_000; // Deckung und Pfand sind wieder da
      await freigeben(w);
    });

    test.each(['bezahlen', 'zugestellt'])('%s: So kurz nach der Freigabe kann es nicht stimmen, und nichts wird geloescht', async (stand) => {
      const w = zahlungsWelt();
      await bis(w, stand);
      const { zeit } = (await zahlungLesen(w.u))!;
      const echt = token(w);
      ablaufen(w);
      for (const t of [w.zeit, w.zeit + ENDE_PRUEFEN, zeit + LAUFZEIT_MIN]) {
        w.zeit = t;
        expect(await art(zahlungSchritt(w.u, w.z))).toBe('antwort');
      }
      expect([schluesselDa(w), (await zustandLesen(w.u))?.k]).toEqual([true, echt.k]);
      // Eine falsche Uhr allein gibt nichts frei: weder die vorgestellte des Geraets ...
      w.zeit += 40 * 86400;
      w.knotenUhr = -40 * 86400;
      expect(await art(zahlungSchritt(w.u, w.z))).toBe('antwort');
      // ... noch die des Knotens.
      w.zeit -= 40 * 86400;
      w.knotenUhr = 40 * 86400;
      expect(await art(zahlungSchritt(w.u, w.z))).toBe('antwort');
      expect((await zahlungLesen(w.u))!.ende).toBeUndefined();
      w.knotenUhr = 0;
      w.zeit++;
      expect((await zahlungSchritt(w.u, w.z)).ergebnis).toBe('zurueckgeholt');
    });

    /** Der Token steht auf der Kette, das Geraet hat ihn noch nicht abgeholt, und der Zustand der Ausgabe ist noch da. */
    const nichtAbgeholt = async () => {
      const w = zahlungsWelt();
      await freigeben(w);
      for (let i = 0; i < 20 && !w.ausgaben.length; i++) await zahlungSchritt(w.u, w.z);
      expect([(await zahlungLesen(w.u))!.stand, (await zustandLesen(w.u))?.k]).toEqual(['ausgabe', undefined]);
      return w;
    };

    test('ausgabe: Das Ende kommt, bevor das Geraet den Token abgeholt hat: `zurueckgeholt`, das Geraet ist frei, und kein Pfand steht auf der Liste', async () => {
      const w = await nichtAbgeholt();
      w.zeit += 97 * 86400;
      ablaufen(w);
      expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: 'ausgabe', weiter: 'warten' });
      w.zeit += ENDE_PRUEFEN;
      expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: 'bezahlen', weiter: 'sofort' });
      await zuEnde(w, 'zurueckgeholt');
      expect([schluesselDa(w), await zustandLesen(w.u), await ausgabeLesen(w.u), await pfaenderLesen(w.u.ablage)]).toEqual([false, null, null, []]);
      await zahlungAbbrechen(w.u);
      w.guthaben = 10_000_000;
      await freigeben(w);
    });

    test.each(['abgelaufen', 'tot', 'eingeloest', 'unbekannt', 'fremd'])('ausgabe: Eine einzelne falsche Antwort (%s) nach dem Fenster der Kette loescht nichts, und es geht weiter', async (luege) => {
      const w = await nichtAbgeholt();
      const echt = token(w);
      // Kennt der Knoten den Token nicht, geht die Ausgabe auf `eingereicht` zurueck; alles andere bleibt, wie es ist.
      const geraet = () => [...w.u.speicher.daten, ...w.u.ablage.daten].filter(([k]) => k !== ZAHLUNG && (luege !== 'unbekannt' || !k.startsWith('aequitas.quantenS.ausgabe.')));
      const vorher = geraet();
      w.zeit += 9 * 86400;
      if (luege === 'unbekannt') w.kette.clear();
      else w.kette.set(echt.k, luege === 'fremd' ? { ...echt, inhaber: adresseVon('97'.repeat(32)) } : { k: echt.k, tot: true, urteil: luege });
      for (const pause of [0, ENDE_PRUEFEN - 1]) {
        w.zeit += pause;
        expect(await zahlungSchritt(w.u, w.z)).toEqual({ stand: 'ausgabe', weiter: 'warten', k: echt.k });
        expect(geraet()).toEqual(vorher);
        expect((await ausgabeLesen(w.u))?.k).toBe(echt.k);
      }
      w.kette.set(echt.k, echt);
      w.zeit += 1;
      expect((await zahlungSchritt(w.u, w.z)).k).toBe(echt.k);
      expect((await zahlungLesen(w.u))!.ende).toBeUndefined();
      await bis(w, 'bezahlen');
      expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ weiter: 'bestaetigen' });
      await zahlungErneuern(w.u, w.z);
      await bisZugestellt(w, 0);
      genauEineZahlung(w);
    });

    test.each([
      ['abgelaufen', true],
      ['tot', true],
      ['eingeloest', true],
      ['abgelaufen', false],
    ])('ausgabe: Bleibt der Knoten dabei (%s), geht nur der Zustand der Ausgabe weg; der Token laesst sich danach noch verwenden (Chiffrate in der Ablage: %s)', async (urteil, chiffrate) => {
      const w = await nichtAbgeholt();
      const echt = token(w);
      if (!chiffrate) expect(w.u.ablage.daten.delete('aequitas.quantenS.inhaberin.chiffrate')).toBe(true); // Nur die Ausgabe hat sie noch (Pruefung von #267, N2).
      w.zeit += 9 * 86400;
      w.kette.set(echt.k, { k: echt.k, tot: true, urteil });
      await zahlungSchritt(w.u, w.z);
      w.zeit += ENDE_PRUEFEN;
      expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: 'bezahlen', weiter: 'sofort' });
      for (const pause of [0, ENDE_PRUEFEN, ENDE_PRUEFEN]) {
        w.zeit += pause;
        expect(await art(zahlungSchritt(w.u, w.z))).toBe('antwort');
      }
      expect(schluesselDa(w)).toBe(true);
      w.kette.set(echt.k, echt);
      await zahlungErneuern(w.u, w.z);
      await bisZugestellt(w, 0);
      genauEineZahlung(w);
    });

    test('Vergisst die Kette den Token, bevor die Frist um ist, gilt das Urteil, das die Zahlung gesehen hat; ohne eines bleibt er liegen', async () => {
      for (const gesehen of [true, false]) {
        const w = zahlungsWelt();
        await bis(w, 'bezahlen');
        const { k } = token(w);
        w.zeit += 90 * 86400;
        ablaufen(w);
        if (gesehen) expect((await zahlungSchritt(w.u, w.z)).ergebnis).toBe('zurueckgeholt');
        w.kette.clear();
        w.zeit += 20 * 86400;
        if (gesehen) expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: 'beendet', ergebnis: 'zurueckgeholt' });
        else await zuEnde(w, 'unbekannt');
        expect([schluesselDa(w), (await zustandLesen(w.u))?.k]).toEqual(gesehen ? [false, undefined] : [true, k]);
      }
    });

    test('Wechselt das Urteil, beginnt die Frist neu; lebt der Token wieder, ist das alte vergessen', async () => {
      const w = zahlungsWelt();
      await bisZugestellt(w);
      const echt = token(w);
      w.zeit += 90 * 86400;
      w.kette.set(echt.k, { k: echt.k, tot: true, urteil: 'eingeloest' });
      expect((await zahlungSchritt(w.u, w.z)).ergebnis).toBe('eingeloest');
      w.zeit += ENDE_PRUEFEN;
      ablaufen(w);
      expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ weiter: 'warten', ergebnis: 'zurueckgeholt' });
      w.kette.set(echt.k, echt);
      await zahlungSchritt(w.u, w.z);
      expect([(await zahlungLesen(w.u))!.ende, (await zahlungLesen(w.u))!.urteil]).toEqual([undefined, undefined]);
      w.kette.clear();
      await zuEnde(w, 'unbekannt');
    });

    test('Eine neue Freigabe macht den Token nicht juenger, auch nicht die zweite', async () => {
      const w = zahlungsWelt();
      await bis(w, 'bezahlen');
      const { zeit } = (await zahlungLesen(w.u))!;
      for (const tage of [40, 40]) {
        w.zeit += tage * 86400;
        await zahlungErneuern(w.u, w.z);
      }
      expect(await zahlungLesen(w.u)).toMatchObject({ erste: zeit, zeit: w.zeit });
      w.zeit += 10 * 86400;
      ablaufen(w);
      await zuEnde(w, 'zurueckgeholt');
    });

    /** Der Token laeuft `rest` Sekunden nach jetzt ab; jetzt ist mehr als LAUFZEIT_MIN nach der Freigabe. */
    const mitRest = async (rest: number) => {
      const w = zahlungsWelt();
      await bis(w, 'bezahlen');
      w.zeit += 80 * 86400;
      Object.assign(token(w), { laeuft_ab: w.zeit + rest });
      return w;
    };

    test('Neue Bestaetigung kurz vor dem Ende: Hindernis, nichts wird gebunden oder geaendert, und danach kommt der Wert zurueck', async () => {
      const w = await mitRest(FREIGABE_GILT + BRIEF_LIEGT - 1);
      const vorher = w.u.speicher.daten.get(ZAHLUNG);
      await expect(zahlungErneuern(w.u, w.z)).rejects.toMatchObject({ was: 'laeuftAb' });
      expect([w.u.speicher.daten.get(ZAHLUNG), w.gebunden.length]).toEqual([vorher, 0]);
      w.zeit += FREIGABE_GILT + BRIEF_LIEGT;
      ablaufen(w);
      await zuEnde(w, 'zurueckgeholt');
    });

    test('Auch die zweite neue Bestaetigung misst das Ende an der ersten Freigabe', async () => {
      const w = zahlungsWelt();
      await bis(w, 'bezahlen');
      Object.assign(token(w), { laeuft_ab: w.zeit + 90 * 86400 });
      w.zeit += 70 * 86400;
      await zahlungErneuern(w.u, w.z);
      w.zeit += 11 * 86400;
      await expect(zahlungErneuern(w.u, w.z)).rejects.toMatchObject({ was: 'laeuftAb' });
    });

    test('Neue Bestaetigung: Reicht die Zeit gerade, nennt die Kette keine oder eine unglaubhafte, geht es weiter', async () => {
      for (const laeuft_ab of ['genau', undefined, 'zu jung', 'Text']) {
        const w = await mitRest(FREIGABE_GILT + BRIEF_LIEGT);
        const z = (await zahlungLesen(w.u))!;
        if (laeuft_ab !== 'genau') Object.assign(token(w), { laeuft_ab: laeuft_ab === 'zu jung' ? z.zeit + LAUFZEIT_MIN - 1 : laeuft_ab });
        await zahlungErneuern(w.u, w.z);
        expect(await zahlungLesen(w.u)).toMatchObject({ erste: z.zeit, zeit: w.zeit });
        await bisZugestellt(w, 0);
        genauEineZahlung(w);
      }
    });

    test('Neue Bestaetigung: Ist die andere Person schon gewaehlt, geht es auch kurz vor dem Ende weiter', async () => {
      const w = await mitRest(60);
      Object.assign(token(w), { gebunden: true, gewaehlt: true, c: 0 });
      await zahlungErneuern(w.u, w.z);
      expect((await zahlungLesen(w.u))!.zeit).toBe(w.zeit);
    });

    test('Neue Bestaetigung: Liegt das Pfand schon, ist die andere Person aber noch nicht gewaehlt, gilt dieselbe Grenze; Zurueckholen geht', async () => {
      const w = await mitRest(90 * 86400);
      w.stoeren = (_, url) => (url.endsWith('/s_waehlen') ? 'davor' : null);
      await zahlungErneuern(w.u, w.z);
      await zahlungSchritt(w.u, w.z).catch(() => undefined);
      expect([w.gebunden.length, w.gewaehlt.length]).toEqual([1, 0]);
      w.stoeren = () => null;
      Object.assign(token(w), { laeuft_ab: w.zeit + FREIGABE_GILT + BRIEF_LIEGT - 1 });
      await expect(zahlungErneuern(w.u, w.z)).rejects.toMatchObject({ was: 'laeuftAb' });
      await zahlungZurueckholen(w.u);
      for (let i = 0; i < 5 && !w.angemeldet.length; i++) await zahlungSchritt(w.u, w.z);
      expect([w.gebunden.length, w.angemeldet.length]).toEqual([1, 1]);
    });

    test('Wie viel Zeit bleibt, misst die Uhr des Knotens, nicht die des Geraets', async () => {
      for (const [rest, knotenUhr, geht] of [[-1, -1, true], [0, 1, false]] as const) {
        const w = await mitRest(FREIGABE_GILT + BRIEF_LIEGT + rest);
        w.knotenUhr = knotenUhr;
        const r = zahlungErneuern(w.u, w.z);
        await (geht ? expect(r).resolves.toMatchObject({ stand: 'bezahlen' }) : expect(r).rejects.toMatchObject({ was: 'laeuftAb' }));
        const x = await mitRest(3600 + rest);
        x.knotenUhr = knotenUhr;
        await zahlungZurueckholen(x.u);
        await zahlungSchritt(x.u, x.z);
        expect(x.gebunden.length).toBe(geht ? 1 : 0);
      }
    });

    test('M1 der Pruefung von #268: Besteht der Token die Stichprobe nicht, merkt sich die Zahlung, wann der Wert von allein kommt; Warten bringt ihn und das Pfand zurueck', async () => {
      const w = zahlungsWelt();
      Object.assign(w, { kaputt: true, verschwiegen: true });
      await bis(w, 'bezahlen');
      const ab = w.zeit + 90 * 86400;
      await zahlungZurueckholen(w.u);
      for (const [sagtKnoten, gemerkt] of [[ab, ab], [undefined, undefined], [w.zeit + LAUFZEIT_MIN - 1, undefined], [ab, ab]]) {
        Object.assign(token(w), { laeuft_ab: sagtKnoten });
        for (let i = 0; i < 2; i++) expect(await art(zahlungSchritt(w.u, w.z))).toBe('pruefung');
        const z = (await zahlungLesen(w.u))!;
        expect([z.untauglich, z.laeuftAb]).toEqual(['offen', gemerkt]);
      }
      w.zeit = ab + 1;
      const k = ablaufen(w);
      await zuEnde(w, 'zurueckgeholt');
      expect([w.angemeldet.length, (await pfaenderLesen(w.u.ablage)).map((e) => e.k)]).toEqual([0, [k]]);
    });

    test('Besteht der Token beim naechsten Rechnen doch, ist auch die gemerkte Zeit weg', async () => {
      const w = zahlungsWelt();
      await bis(w, 'bezahlen');
      Object.assign(token(w), { laeuft_ab: w.zeit + 90 * 86400 });
      await zahlungZurueckholen(w.u);
      await zahlungSchritt(w.u, w.z);
      delete token(w).anmeldung;
      token(w).fehl = 1;
      expect(await art(zahlungSchritt(w.u, w.z))).toBe('pruefung');
      expect((await zahlungLesen(w.u))!.laeuftAb).toBe(token(w).laeuft_ab);
      token(w).fehl = 0;
      await zahlungSchritt(w.u, w.z);
      expect([(await zahlungLesen(w.u))!.untauglich, (await zahlungLesen(w.u))!.laeuftAb]).toEqual([undefined, undefined]);
    });

    test('Braucht es eine neue Bestaetigung, nennt der Schritt, wann der Wert ohne sie zurueckkommt', async () => {
      const w = await mitRest(90 * 86400);
      const { k, laeuft_ab } = token(w);
      expect(await zahlungSchritt(w.u, w.z)).toEqual({ stand: 'bezahlen', weiter: 'bestaetigen', k, laeuftAb: laeuft_ab });
      // Die Wahl der anderen Person kam an, bevor das Zurueckholen beginnt.
      await vonHand(w, 0);
      await zahlungZurueckholen(w.u);
      for (let i = 0; i < 2; i++) expect(await zahlungSchritt(w.u, w.z)).toEqual({ stand: 'bezahlen', weiter: 'bestaetigen', k, laeuftAb: laeuft_ab });
      Object.assign(token(w), { laeuft_ab: undefined });
      expect((await zahlungSchritt(w.u, w.z)).laeuftAb).toBeUndefined();
    });

    test('Zurueckholen kurz vor dem Ende bindet kein Pfand mehr und wartet, bis der Wert von allein kommt', async () => {
      const w = await mitRest(3600 - 1);
      await zahlungZurueckholen(w.u);
      const { guthaben } = w;
      expect(await zahlungSchritt(w.u, w.z)).toEqual({ stand: 'zurueckholen', weiter: 'warten', k: token(w).k });
      expect([w.gebunden.length, w.guthaben]).toEqual([0, guthaben]);
      w.zeit += 3600;
      ablaufen(w);
      await zuEnde(w, 'zurueckgeholt');
      expect(w.guthaben).toBe(guthaben);
    });

    test('Zurueckholen: Reicht die Zeit, oder ist das Pfand schon gebunden, geht es weiter', async () => {
      const w = await mitRest(3600);
      await zahlungZurueckholen(w.u);
      await zahlungSchritt(w.u, w.z);
      expect(w.gebunden.length).toBe(1);
      for (let i = 0; i < 5 && !w.angemeldet.length; i++) await zahlungSchritt(w.u, w.z);
      expect(w.angemeldet.length).toBe(1);

      // Gebunden, aber noch nicht gewaehlt: Das Pfand liegt schon fest, also geht es auch kurz vor dem Ende weiter.
      const x = await mitRest(3600);
      await zahlungZurueckholen(x.u);
      x.stoeren = (_, url) => (url.endsWith('/s_waehlen') ? 'davor' : null);
      await zahlungSchritt(x.u, x.z).catch(() => undefined);
      expect([x.gebunden.length, x.gewaehlt.length]).toEqual([1, 0]);
      x.stoeren = () => null;
      Object.assign(token(x), { laeuft_ab: x.zeit + 60 });
      for (let i = 0; i < 5 && !x.angemeldet.length; i++) await zahlungSchritt(x.u, x.z);
      expect([x.gebunden.length, x.angemeldet.length]).toEqual([1, 1]);
    });
  });

  test('M1: Eine einzelne falsche Antwort loescht auch bei einem gebundenen Token nichts; die Frist beginnt danach neu', async () => {
    for (const stand of ['bezahlen', 'zugestellt']) {
      const w = zahlungsWelt();
      await bis(w, stand);
      if (stand === 'bezahlen') await vonHand(w, 0);
      const echt = token(w);
      const luege = { k: echt.k, tot: true, urteil: 'tot' };
      const da = w.u.speicher.daten.get(SCHLUESSEL);
      w.kette.set(echt.k, luege);
      expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand, weiter: 'warten', ergebnis: 'tot' });
      w.kette.set(echt.k, echt);
      w.zeit += ENDE_PRUEFEN;
      await zahlungSchritt(w.u, w.z);
      expect((await zahlungLesen(w.u))!.ende).toBeUndefined();
      w.kette.set(echt.k, luege);
      await zuEnde(w, 'tot');
      expect(da).toBeDefined();
    }
  });

  test('M1: Stellt jemand die Uhr des Geraets zurueck, zaehlt die Frist von dort neu', async () => {
    const w = zahlungsWelt();
    await bisZugestellt(w);
    const { k } = token(w);
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest' });
    expect((await zahlungSchritt(w.u, w.z)).weiter).toBe('warten');
    w.zeit -= 5000;
    await zuEnde(w, 'eingeloest');
  });

  test('M1: Kennt der Knoten einen nie gebundenen Token auch nach der Frist nicht, endet die Zahlung, aber Token und Schluessel bleiben', async () => {
    const w = zahlungsWelt();
    await bis(w, 'bezahlen');
    const { k } = token(w);
    w.kette.clear();
    w.zeit += FREIGABE_GILT + NICHT_MEHR + 1;
    await zuEnde(w, 'unbekannt');
    expect([schluesselDa(w), (await zustandLesen(w.u))?.k]).toEqual([true, k]);
  });

  test('M2: K ist gesichert, bevor die Ausgabe hinausgeht', async () => {
    const w = zahlungsWelt();
    const gesichert: (string | undefined)[] = [];
    const innen = w.u.fetchFn;
    w.u.fetchFn = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/s_ausgeben')) gesichert.push(JSON.parse(w.u.speicher.daten.get(ZAHLUNG)!).k, JSON.parse(init!.body as string).quanten_w.k);
      return innen(url, init);
    }) as typeof fetch;
    await bisZugestellt(w);
    expect(gesichert).toEqual([token(w).k, token(w).k]);
  });

  test('M2: Von Hand bezahlt und vergessen, bevor die Zahlung den Token gesichert hatte: keine zweite Ausgabe', async () => {
    for (const weg of ['tot', 'fort'] as const) {
      const w = zahlungsWelt();
      await freigeben(w);
      // Die App endet genau dann, wenn `bezahlen` gesichert werden soll.
      const { schreiben } = w.u.speicher;
      w.u.speicher.schreiben = async (key, v, g) => {
        if (key === ZAHLUNG && JSON.parse(v).stand === 'bezahlen') throw new Error('App beendet');
        return schreiben(key, v, g);
      };
      await expect(zahlungRunde(w.u, w.z)()).rejects.toThrow('App beendet');
      w.u.speicher.schreiben = schreiben;
      expect((await zahlungLesen(w.u))!.stand).toBe('ausgabe');
      const { k } = token(w);
      await vonHand(w, 0);
      w.kette.set(k, { k, tot: true, urteil: 'eingeloest' });
      await vergessen(w.u);
      if (weg === 'fort') w.kette.clear();
      expect(await art(zahlungAbbrechen(w.u))).toBe('reihenfolge');
      expect((await zahlungSchritt(w.u, w.z)).stand).toBe('bezahlen');
      if (weg === 'fort') {
        expect(await art(zahlungSchritt(w.u, w.z))).toBe('kette');
        w.zeit += FREIGABE_GILT + NICHT_MEHR + 1;
      }
      await zuEnde(w, 'unbekannt');
      expect([w.ausgaben.length, w.gebunden.length]).toEqual([1, 1]);
    }
  });

  test('M3: Eine liegengebliebene Zahlung raeumt nur Eigenes weg: Ausgabe, Bestellung und Token anderer bleiben', async () => {
    // Die Freigabe scheiterte mittendrin; die Zahlung steht noch als `aufgeben` da.
    const liegt = async () => {
      const w = zahlungsWelt();
      await freigeben(w);
      const z = JSON.parse(w.u.speicher.daten.get(ZAHLUNG)!);
      await zahlungAbbrechen(w.u);
      w.u.speicher.daten.set(ZAHLUNG, JSON.stringify({ ...z, stand: 'aufgeben', ergebnis: 'abgebrochen' }));
      return w;
    };
    // Eine spaeter begonnene Ausgabe, auch mit demselben Betrag und denselben Stellen.
    for (const f of [{}, { deckung: DECKUNG + 1, stellen: STELLEN }]) {
      const w = await liegt();
      w.gemessen = false;
      await beginnen(w.u, w.w, { ...w.f, stellen: eigeneStellen, ...f });
      await ausgabeSchritt(w.u, w.w);
      expect((await zahlungSchritt(w.u, w.z)).ergebnis).toBe('abgebrochen');
      expect([(await ausgabeLesen(w.u))?.stand, schluesselDa(w), (await zustandLesen(w.u)) !== null]).toEqual(['vormerken', true, true]);
    }
    // Eine von Hand angelegte Bestellung mit denselben Stellen.
    const w = await liegt();
    await neu(w.u, 1104, 1, eigeneStellen, w.f.validatoren);
    expect((await zahlungSchritt(w.u, w.z)).ergebnis).toBe('abgebrochen');
    expect([schluesselDa(w), (await zustandLesen(w.u)) !== null]).toEqual([true, true]);
  });

  test('M3: Zwischen zwei Versuchen von Hand bestellt, mit denselben Stellen: Die Bestellung bleibt, auch wenn die Zahlung endet', async () => {
    const w = zahlungsWelt();
    w.kaputt = true;
    await freigeben(w);
    expect(await zahlungRunde(w.u, w.z)()).toBe('weiter');
    await neu(w.u, 1104, 1, eigeneStellen, w.f.validatoren);
    const da = w.u.speicher.daten.get(SCHLUESSEL);
    expect(await art(zahlungSchritt(w.u, w.z))).toBe('reihenfolge');
    await zahlungAbbrechen(w.u);
    expect([(await zahlungLesen(w.u))?.ergebnis, w.u.speicher.daten.get(SCHLUESSEL), (await zustandLesen(w.u)) !== null]).toEqual(['abgebrochen', da, true]);
  });

  test('M3: Eine fremde eingereichte Ausgabe haelt das Abbrechen nicht auf und bleibt', async () => {
    const w = zahlungsWelt();
    await freigeben(w);
    const z = w.u.speicher.daten.get(ZAHLUNG)!;
    await zahlungAbbrechen(w.u);
    await beginnen(w.u, w.w, { ...w.f, stellen: eigeneStellen });
    w.annahme = () => 503;
    for (let i = 0; i < 4; i++) await ausgabeSchritt(w.u, w.w).catch(() => undefined);
    expect((await ausgabeLesen(w.u))?.stand).toBe('eingereicht');
    w.u.speicher.daten.set(ZAHLUNG, z);
    await zahlungAbbrechen(w.u);
    expect([(await zahlungLesen(w.u))?.ergebnis, (await ausgabeLesen(w.u))?.stand, schluesselDa(w)]).toEqual(['abgebrochen', 'eingereicht', true]);
  });

  /** Jede neu gewuerfelte Maske ist die andere: Eine ueberschriebene faellt immer auf. */
  function wechselnd(w: ZWelt): void {
    const { zufall } = w.u;
    let bit = 0;
    w.u.zufall = (n) => (n === 1 ? Uint8Array.of((bit ^= 1)) : zufall(n));
  }

  test('M4: Band ihn waehrend der eigenen Abfrage ein anderer Aufruf, gilt dessen Maske', async () => {
    const w = zahlungsWelt();
    await bis(w, 'bezahlen');
    wechselnd(w);
    const innen = w.u.fetchFn;
    let erste = true;
    let andere: unknown;
    w.u.fetchFn = (async (url: string, init?: RequestInit) => {
      if (erste && url.includes('/note?k=')) {
        erste = false;
        andere = await vonHand(w, 0);
      }
      return innen(url, init);
    }) as typeof fetch;
    expect(await vonHand(w, 0)).toEqual(andere);
    expect([w.gebunden.length, w.gewaehlt.length, token(w).c]).toEqual([1, 1, (await zustandLesen(w.u))!.z]);
  });

  test('M4: Zahlung und Token-Seite binden zugleich, um beliebig viele Takte versetzt: eine Maske, und der Token bleibt einloesbar', async () => {
    let zusammen = 0;
    for (let takte = 0; takte <= 60; takte += 4) {
      const w = zahlungsWelt();
      await bis(w, 'bezahlen');
      wechselnd(w);
      const a = zahlungSchritt(w.u, w.z).catch((e) => e);
      for (let i = 0; i < takte; i++) await Promise.resolve();
      const b = vonHand(w, 0).catch((e) => e);
      const [, y] = await Promise.all([a, b]);
      if (y instanceof Error) zusammen++;
      await bisZugestellt(w, 0);
      genauEineZahlung(w);
      const i = (await zustandLesen(w.u))!;
      expect([takte, token(w).c]).toEqual([takte, i.z]);
    }
    expect(zusammen).toBeGreaterThan(0);
  });

  test('N1: Nach Ablauf der Freigabe geht die eingereichte Ausgabe nicht noch einmal hinaus; am Ende abgelaufen', async () => {
    const w = zahlungsWelt();
    w.annahme = () => 503;
    await freigeben(w);
    await expect(zahlungRunde(w.u, w.z)()).rejects.toThrow();
    w.annahme = () => 200;
    // Die Freigabe ist alt, die Ausgabezeit noch nicht.
    const z = (await zahlungLesen(w.u))!;
    await w.u.speicher.schreiben(ZAHLUNG, JSON.stringify({ ...z, zeit: z.zeit - FREIGABE_GILT - 1 }), false);
    expect(await zahlungRunde(w.u, w.z)()).toBe('weiter');
    expect([w.ausgaben.length, (await ausgabeLesen(w.u))?.stand]).toEqual([0, 'eingereicht']);
    for (const pause of [NICHT_MEHR + 1, ENDE_PRUEFEN - 1]) {
      w.zeit += pause;
      expect(await zahlungRunde(w.u, w.z)()).toBe('weiter');
      expect([(await ausgabeLesen(w.u))?.stand, w.u.speicher.daten.has(SCHLUESSEL)]).toEqual(['eingereicht', true]);
    }
    w.zeit += 1;
    expect(await zahlungRunde(w.u, w.z)()).toBe('weiter');
    expect(await zahlungRunde(w.u, w.z)()).toBe('fertig');
    expect([w.ausgaben.length, (await zahlungLesen(w.u))?.ergebnis, (await zahlungLesen(w.u))?.k, await zustandAnzeigen(w.u)]).toEqual([0, 'abgelaufen', undefined, null]);
  });

  test('N1: Kam sie doch an, geht es erst nach einer neuen Bestaetigung weiter', async () => {
    const w = zahlungsWelt();
    w.stoeren = (_i, url) => (url.endsWith('/s_ausgeben') ? 'danach' : null);
    await freigeben(w);
    await expect(zahlungRunde(w.u, w.z)()).rejects.toThrow();
    w.zeit += FREIGABE_GILT + 1;
    expect(await zahlungRunde(w.u, w.z)()).toBe('bestaetigen');
    expect([w.ausgaben.length, w.gebunden.length]).toEqual([1, 0]);
  });

  test('N2: Von Hand an der eigenen Stelle eingeloest: nicht bezahlt genannt', async () => {
    const w = zahlungsWelt();
    await bis(w, 'bezahlen');
    await vonHand(w, 1);
    const { k } = token(w);
    expect(await art(zahlungSchritt(w.u, w.z))).toBe('kette');
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest' });
    await zuEnde(w, 'unbekannt');
  });

  test.each([0, 1] as const)('Zurueckholen: Von Hand an Stelle %s eingeloest, bevor die Zahlung ihn selbst anmeldete: nicht zurueckgeholt genannt', async (stelle) => {
    const w = zahlungsWelt();
    await bis(w, 'bezahlen');
    const { k } = token(w);
    await zahlungZurueckholen(w.u);
    await vonHand(w, stelle);
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest' });
    await zuEnde(w, 'unbekannt');
  });

  test('Holt die Person die Zahlung zurueck, waehrend das Geraet das Ende nachfragt, beginnt die Frist neu', async () => {
    const w = zahlungsWelt();
    await bis(w, 'bezahlen');
    const { k } = token(w);
    await vonHand(w, 1);
    w.kette.set(k, { k, tot: true, urteil: 'eingeloest' });
    expect(await zahlungSchritt(w.u, w.z)).toMatchObject({ stand: 'bezahlen', weiter: 'warten' });
    w.zeit += ENDE_PRUEFEN;
    expect(await zahlungZurueckholen(w.u)).toMatchObject({ stand: 'zurueckholen' });
    expect((await zahlungLesen(w.u))!.ende).toBeUndefined();
    await zuEnde(w, 'unbekannt');
  });

  test('N3: Kommt nie eine Antwort vom Briefkasten, bleiben es in acht Tagen wenige Briefe; danach wieder einer je zwoelf Stunden', async () => {
    const w = zahlungsWelt();
    await bis(w, 'zugestellt');
    w.stoeren = (_i, url) => (url.endsWith('/briefkasten/ablegen') ? 'danach' : null);
    const beginn = w.zeit;
    const zeiten: number[] = [];
    while (w.zeit < beginn + 8 * 86400) {
      const vorher = w.briefe.length;
      const r = await zahlungRunde(w.u, w.z)().catch(() => 'fehler');
      // Solange die Antwort aussteht, laeuft die Automatik weiter.
      expect(r).toBe(w.briefe.length > vorher ? 'fehler' : 'weiter');
      if (w.briefe.length > vorher) zeiten.push(w.zeit - beginn);
      w.zeit += 600;
    }
    expect(zeiten.length).toBeGreaterThan(10);
    expect(zeiten.length).toBeLessThanOrEqual(25);
    expect(zeiten[1]).toBe(600);
    expect(Math.max(...zeiten.map((t, i) => t - (zeiten[i - 1] ?? 0)))).toBe(SENDEN_ALLE);
    w.stoeren = () => null;
    w.zeit += SENDEN_ALLE;
    const n = w.briefe.length;
    expect(await zahlungRunde(w.u, w.z)()).toBe('fertig');
    w.zeit += SENDEN_ALLE - 1;
    expect(await zahlungRunde(w.u, w.z)()).toBe('fertig');
    expect(w.briefe.length).toBe(n + 1);
    w.zeit += 1;
    await zahlungRunde(w.u, w.z)();
    expect(w.briefe.length).toBe(n + 2);
  });

  test('N3: Ist nur die Wallet gesperrt, zaehlt das nicht als Versuch', async () => {
    const w = zahlungsWelt();
    await bis(w, 'zugestellt');
    w.gesperrt = true;
    await expect(zahlungSchritt(w.u, w.z)).rejects.toThrow('gesperrt');
    expect(await zahlungLesen(w.u)).toMatchObject({ gesendet: 0, ohneAntwort: 0 });
    w.gesperrt = false;
    await zahlungSchritt(w.u, w.z);
    expect(w.briefe).toHaveLength(1);
  });

  test('angekommen steht erst nach einer Antwort des Briefkastens und bleibt, wenn eine Wiederholung scheitert, bis der Brief verfallen ist', async () => {
    const w = zahlungsWelt();
    await bis(w, 'zugestellt');
    const da = async () => (await zahlungLesen(w.u))?.angekommen;
    const ablegen = (wo: 'davor' | 'danach' | null) => (w.stoeren = (_i, url) => (url.endsWith('/briefkasten/ablegen') ? wo : null));
    ablegen('danach');
    await expect(zahlungSchritt(w.u, w.z)).rejects.toThrow();
    expect(await da()).toBeUndefined();
    ablegen(null);
    w.zeit += SENDEN_ALLE;
    const an = Math.floor(w.u.jetzt() / 1000);
    await zahlungSchritt(w.u, w.z);
    expect(await zahlungLesen(w.u)).toMatchObject({ ohneAntwort: 0, angekommen: an });
    ablegen('davor');
    w.zeit += SENDEN_ALLE;
    await expect(zahlungSchritt(w.u, w.z)).rejects.toThrow();
    expect(await zahlungLesen(w.u)).toMatchObject({ ohneAntwort: 1, angekommen: an });
    // Acht Tage nach der letzten Annahme ist er weg, auch wenn das Geraet gesperrt ist oder kein Netz hat.
    w.stoeren = () => 'davor';
    w.gesperrt = true;
    w.zeit += BRIEF_LIEGT - SENDEN_ALLE - 1;
    await zahlungSchritt(w.u, w.z).catch(() => undefined);
    expect(await da()).toBe(an);
    w.zeit += 1;
    await zahlungSchritt(w.u, w.z).catch(() => undefined);
    expect(await da()).toBeUndefined();
    w.stoeren = () => null;
    w.gesperrt = false;
    await zahlungSchritt(w.u, w.z);
    expect(await da()).toBe(Math.floor(w.u.jetzt() / 1000));
  });

  test('Ging die Uhr beim Senden vor, gilt der Brief nach der Berichtigung nicht mehr als angekommen, bis er wieder hinausgeht', async () => {
    const w = zahlungsWelt();
    await bis(w, 'zugestellt');
    w.zeit += 30 * 86400;
    await zahlungSchritt(w.u, w.z);
    expect((await zahlungLesen(w.u))?.angekommen).toBe(Math.floor(w.u.jetzt() / 1000));
    w.stoeren = () => 'davor';
    await zahlungSchritt(w.u, w.z).catch(() => undefined);
    expect((await zahlungLesen(w.u))?.angekommen).toBe(Math.floor(w.u.jetzt() / 1000));
    w.zeit -= 30 * 86400;
    await zahlungSchritt(w.u, w.z).catch(() => undefined);
    expect((await zahlungLesen(w.u))?.angekommen).toBeUndefined();
    w.stoeren = () => null;
    await zahlungSchritt(w.u, w.z);
    expect((await zahlungLesen(w.u))?.angekommen).toBe(Math.floor(w.u.jetzt() / 1000));
  });

  test('Loest die Person schon ein, kam der Brief an, auch wenn die Antwort des Briefkastens ausblieb', async () => {
    const w = zahlungsWelt();
    await bis(w, 'zugestellt');
    w.stoeren = (_i, url) => (url.endsWith('/briefkasten/ablegen') ? 'danach' : null);
    await expect(zahlungSchritt(w.u, w.z)).rejects.toThrow();
    expect((await zahlungLesen(w.u))?.angekommen).toBeUndefined();
    token(w).anmeldung = {};
    await zahlungSchritt(w.u, w.z);
    expect((await zahlungLesen(w.u))?.angekommen).toBe(Math.floor(w.u.jetzt() / 1000));
  });

  test('Uhr: Eine zurueckgestellte Uhr des Geraets verlaengert die Freigabe nicht', async () => {
    const w = zahlungsWelt();
    w.gemessen = false;
    await freigeben(w);
    await zahlungRunde(w.u, w.z)();
    w.knotenUhr = FREIGABE_GILT + 1;
    expect((await zahlungSchritt(w.u, w.z)).ergebnis).toBe('abgelaufen');

    const x = zahlungsWelt();
    await bis(x, 'bezahlen');
    x.knotenUhr = FREIGABE_GILT + 1;
    expect((await zahlungSchritt(x.u, x.z)).weiter).toBe('bestaetigen');
    expect(x.gebunden).toHaveLength(0);
    // Die neue Freigabe gilt ab der jetzigen Uhr beider.
    await zahlungErneuern(x.u, x.z);
    await bisZugestellt(x, 0);
    genauEineZahlung(x);
  });

  test('Uhr: Geht die Uhr des Geraets schon bei der Freigabe falsch, gilt sie trotzdem', async () => {
    const w = zahlungsWelt();
    w.knotenUhr = 30 * 86400;
    await bisZugestellt(w, 0);
    genauEineZahlung(w);
  });

  test('Sperre: Fehlt der Block noch, wartet ein Schritt hoechstens eine Minute und kommt wieder; am Ende genau eine Zahlung', async () => {
    let gewartet = 0;
    for (const traege of [1, 5, 20, 45]) {
      const w = zahlungsWelt();
      await bis(w, 'bezahlen');
      w.traege = traege;
      for (let i = 0; i < 40; i++) {
        const vorher = w.zeit;
        const { stand, weiter } = await zahlungSchritt(w.u, w.z);
        expect(w.zeit - vorher).toBeLessThanOrEqual(130);
        if (weiter === 'spaeter') break;
        if (weiter === 'warten') gewartet++;
        expect(['bezahlen', 'zugestellt']).toContain(stand);
      }
      genauEineZahlung(w);
    }
    expect(gewartet).toBeGreaterThan(1);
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
    await zahlungFreigeben(m.u, w.z, AUFTRAG);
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

  test('Pruefung von #250: Aendert die Token-Seite den Schluessel in ihrer eigenen Umgebung, gilt der gemerkte nicht mehr', async () => {
    const w = zahlungsWelt();
    const m = mitGemerktemSchluessel(w.u);
    await neu(m.u, 1104, 1, STELLEN, w.f.validatoren);
    const erster = await m.u.speicher.lesen(SCHLUESSEL);
    await vergessen(w.u);
    expect(await m.u.speicher.lesen(SCHLUESSEL)).toBeNull();
    await neu(w.u, 1104, 1, STELLEN, w.f.validatoren);
    const zweiter = await m.u.speicher.lesen(SCHLUESSEL);
    expect([zweiter, zweiter === erster]).toEqual([w.u.speicher.daten.get(SCHLUESSEL), false]);

    // Auch, wenn die Automatik ihn gerade liest, waehrend die Seite ihn loescht.
    m.leeren();
    const { loeschen } = w.u.speicher;
    let gelesen: string | null = null;
    w.u.speicher.loeschen = async (k) => {
      if (k === SCHLUESSEL) gelesen = await m.u.speicher.lesen(SCHLUESSEL);
      return loeschen(k);
    };
    await vergessen(w.u);
    expect(gelesen).toBe(zweiter);
    expect(await m.u.speicher.lesen(SCHLUESSEL)).toBeNull();
  });

  test('Pruefung von #250: Braucht die Zahlung den Schluessel nicht mehr, vergisst ihn die Runde; wartet sie auf die Person, noch nicht (Pruefung von #256)', async () => {
    const w = zahlungsWelt();
    let geleert = 0;
    const runde = zahlungRunde(w.u, w.z, undefined, () => geleert++);
    w.gemessen = false;
    await freigeben(w);
    expect([await runde(), geleert]).toEqual(['weiter', 0]);
    w.gemessen = true;
    await bis(w, 'bezahlen');
    const { guthaben } = w;
    w.guthaben = 0;
    expect([await runde(), geleert]).toEqual(['bestaetigen', 0]);
    w.guthaben = guthaben;
    expect([await runde(), geleert]).toEqual(['fertig', 1]);
  });

  describe('Pruefung von #256: die Umgebung eines Laufs', () => {
    const mit = () => {
      const g = gezaehlt();
      return { ...g, m: mitGemerktemSchluessel(g.u as any) };
    };
    const lies = (x: { u: { speicher: Speicher } }) => x.u.speicher.lesen(SCHLUESSEL);

    test('Nach seinem Ende bekommt ein Lauf den Schluessel nicht mehr, der naechste schon', async () => {
      const { m, zahl } = mit();
      const [alt, neuer] = [m.still(), m.still()];
      await lies(m);
      expect(await lies(alt)).toBe('eins');
      alt.ende();
      await expect(lies(alt)).rejects.toThrow(SchluesselGesperrt);
      expect([await lies(neuer), zahl()]).toEqual(['eins', 1]);
    });

    test.each([['beginnt es erst danach', false], ['laeuft es dabei schon', true]])('M1: Legt ein beendeter Lauf noch einen Schluessel an, merkt sich ihn niemand (%s)', async (_, laeuftSchon) => {
      const { m, u } = mit();
      const alt = m.still();
      const beenden = () => {
        alt.ende();
        m.leeren();
      };
      const { schreiben } = u.speicher;
      u.speicher.schreiben = async (k, v, geheim) => {
        if (laeuftSchon) beenden();
        return schreiben(k, v, geheim);
      };
      if (!laeuftSchon) beenden();
      await alt.u.speicher.schreiben(SCHLUESSEL, 'zwei', true);
      await expect(lies(m.still())).rejects.toThrow(SchluesselGesperrt);
      expect(await u.speicher.lesen(SCHLUESSEL)).toBe('zwei');
    });

    test('M1: Der alte Wert gilt auch dann nicht weiter, wenn ein beendeter Lauf ihn ersetzt', async () => {
      const { m } = mit();
      const alt = m.still();
      alt.ende();
      await lies(m);
      await alt.u.speicher.schreiben(SCHLUESSEL, 'zwei', true);
      await expect(lies(m.still())).rejects.toThrow(SchluesselGesperrt);
      expect(await lies(m)).toBe('zwei');
    });

    test('M2: Liegt nachweislich keiner im Geraet, sagt es der Lauf, statt auf das Entsperren zu warten', async () => {
      const { m, u, zahl } = mit();
      const s = m.still();
      await u.speicher.loeschen(SCHLUESSEL);
      await expect(lies(s)).rejects.toThrow(SchluesselGesperrt);
      expect(await lies(m)).toBeNull();
      expect(await lies(s)).toBeNull();
      // Wer fragen darf, sieht noch einmal nach: Darauf stuetzt sich das Aufgeben.
      await lies(m);
      expect(zahl()).toBe(2);
      m.leeren();
      await expect(lies(s)).rejects.toThrow(SchluesselGesperrt);
      // Ebenso, wenn das Geraet ihn ungueltig gemacht hat.
      u.speicher.lesen = async () => {
        throw new Error(SCHLUESSEL_WEG);
      };
      await expect(lies(m)).rejects.toThrow(SCHLUESSEL_WEG);
      await expect(lies(s)).rejects.toThrow(SCHLUESSEL_WEG);
    });

    test('M2: Eine abgelehnte oder gescheiterte Abfrage beweist nichts: Er bleibt gesperrt', async () => {
      const { m, u } = mit();
      u.speicher.lesen = async () => {
        throw new Error('abgebrochen');
      };
      await expect(lies(m)).rejects.toThrow('abgebrochen');
      await expect(lies(m.still())).rejects.toThrow(SchluesselGesperrt);
    });

    test('M2: Entsteht danach ein Schluessel, gilt „keiner da“ nicht mehr', async () => {
      const w = zahlungsWelt();
      const m = mitGemerktemSchluessel(w.u);
      const s = m.still();
      expect([await lies(m), await lies(s)]).toEqual([null, null]);
      await neu(w.u, 1104, 1, STELLEN, w.f.validatoren);
      await expect(lies(s)).rejects.toThrow(SchluesselGesperrt);
    });
  });
});
