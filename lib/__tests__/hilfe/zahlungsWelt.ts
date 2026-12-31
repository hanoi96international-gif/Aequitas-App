// Nachgebaute Kette fuer eine ganze Zahlung (quantenSZahlung.test.ts,
// quantenSEmpfang.test.ts): der Dienst und die Ausgabe aus dienstWelt.ts, dazu
// binden, waehlen, anmelden, Urteil und Briefkasten. Prueft wie der Knoten.
import { adresseVon, bindenNachricht, unterschriftVon, vorlageText, wahlNachricht } from '../../quantenS';
import { pfandFuer } from '../../quantenSDeckung';
import { ipfandNachricht } from '../../quantenSInhaberin';
import { anmeldenNachricht } from '../../quantenSStelle';
import { zahlungFreigeben, zahlungLesen, zahlungSchritt, type ZahlungWege } from '../../quantenSZahlung';
import { API, AUSGEBER, DECKUNG, JETZT, stelle, welt, type Welt } from './dienstWelt';

export const EMPFAENGERIN = '31'.repeat(32);
export const AN = stelle('31');
export const PFAND = pfandFuer(DECKUNG);

export interface ZWelt extends Welt {
  z: ZahlungWege;
  /** Bindungen und Wahlen, die die Kette angenommen hat */
  gebunden: any[];
  gewaehlt: any[];
  /** Anmeldungen, die die Kette angenommen hat */
  angemeldet: any[];
  briefe: { von: string; an: string; inhalt: string }[];
  pfand: number;
  menschen: Set<string>;
  /** Bindung und Wahl gelten erst so viele Anfragen spaeter (der Block fehlt noch) */
  traege: number;
  /** Was der Knoten im Status unter quanten_w zusaetzlich nennt */
  status: Record<string, unknown>;
}

export function zahlungsWelt(): ZWelt {
  const w = welt() as ZWelt;
  Object.assign(w, { gebunden: [], gewaehlt: [], angemeldet: [], briefe: [], pfand: PFAND, menschen: new Set([adresseVon(AUSGEBER), AN.adresse]), traege: 0, status: {} });
  let bloecke: { ab: number; gilt: () => void }[] = [];
  const block = (gilt: () => void) => (w.traege > 0 ? void bloecke.push({ ab: w.anfragen.length + w.traege, gilt }) : gilt());
  const innen = w.u.fetchFn;
  const antwort = (status: number, o: unknown) => ({ ok: status === 200, status, text: async () => JSON.stringify(o) }) as unknown as Response;
  const eigene = (url: string, q: any): [number, unknown] | null => {
    if (url === `${API}/status`) return [200, { quanten_w: { probe_v2_ab: JETZT - 10, pfaender_ab: JETZT - 10, ...w.status } }];
    if (url === `${API}/briefkasten/ablegen`) {
      w.briefe.push(q);
      return [200, { ok: true, id: w.briefe.length }];
    }
    const s = url.match(/\/quanten-w\/(s_binden|s_waehlen|s_anmelden)$/)?.[1];
    if (!s) return null;
    const { wallet, quanten_w: f } = q;
    const e = w.kette.get(f.k);
    if (s === 's_anmelden') {
      const gut = e?.gewaehlt && !e.tot && !e.anmeldung && e.stellen[Number(f.b)] === wallet && unterschriftVon(vorlageText(f.k, Number(f.b), f.x), f.vorlage, e.inhaber) &&
        unterschriftVon(anmeldenNachricht(wallet, f.k, f.b, f.x, f.probe, e.fehl), f.wallet_sig, wallet);
      if (!gut) return [409, {}];
      w.angemeldet.push(f);
      e!.anmeldung = { b: Number(f.b), stelle: wallet, x: f.x };
      return [200, {}];
    }
    if (!e || e.inhaber !== wallet || e.tot) return [409, {}];
    if (s === 's_waehlen') {
      if (!e.gebunden || e.gewaehlt || !unterschriftVon(wahlNachricht(wallet, f.k, f.c), f.wallet_sig, wallet)) return [409, {}];
      block(() => {
        if (e.gewaehlt) return;
        w.gewaehlt.push(f);
        Object.assign(e, { gewaehlt: true, c: Number(f.c) });
      });
      return [200, {}];
    }
    const gut = !e.gebunden && unterschriftVon(bindenNachricht(wallet, f.k, f.d), f.wallet_sig, wallet) && f.pfand_von === adresseVon(AUSGEBER) &&
      unterschriftVon(ipfandNachricht(f.pfand_von, f.k, wallet, w.pfand), f.pfand_sig, f.pfand_von) && w.guthaben >= w.pfand;
    if (!gut) return [409, {}];
    block(() => {
      if (e.gebunden) return;
      w.guthaben -= w.pfand;
      w.gebunden.push(f);
      Object.assign(e, { gebunden: true, d: f.d, pfand_inhaberin: w.pfand });
    });
    return [200, {}];
  };
  // Stoerungen (w.stoeren) wirken auch hier; w.anfragen zaehlt beide.
  w.u.fetchFn = (async (url: string, init?: RequestInit) => {
    const faellig = bloecke.filter((b) => b.ab <= w.anfragen.length);
    bloecke = bloecke.filter((b) => !faellig.includes(b));
    faellig.forEach((b) => b.gilt());
    const probe = /\/(status|ablegen|s_binden|s_waehlen|s_anmelden)$/.test(url);
    if (!probe) {
      const vorher = w.ausgaben.length;
      try {
        return await innen(url, init);
      } finally {
        if (w.ausgaben.length > vorher) {
          w.guthaben -= DECKUNG;
          Object.assign(w.kette.get(w.ausgaben[vorher].quanten_w.k)!, { pfand_bindung: w.pfand, urteil_eindeutig: true });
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
  w.u.warten = async (ms) => void (w.zeit += ms / 1000);
  w.z = { ...w.w, istMensch: async (a) => w.menschen.has(a), validatoren: async () => w.f.validatoren };
  return w;
}

/** Was die Person in den Tests freigibt. */
export const AUFTRAG = { an: AN, deckung: DECKUNG, ausgeber: adresseVon(AUSGEBER) };
export const freigeben = (w: ZWelt) => zahlungFreigeben(w.u, w.z, AUFTRAG);
export const token = (w: ZWelt) => [...w.kette.values()][0];

/** Schritte, bis die empfangende Person dran ist; ein Fehler zaehlt wie ein Neustart der App, und nach `warten` vergeht der Abstand der Automatik. */
export async function bisZugestellt(w: ZWelt, fehlerMax = 3): Promise<number> {
  let fehler = 0;
  for (let i = 0; i < 60; i++) {
    try {
      if (!(await zahlungLesen(w.u)) || (await zahlungLesen(w.u))!.ergebnis) await freigeben(w);
      const { weiter } = await zahlungSchritt(w.u, w.z);
      if (weiter === 'spaeter') return fehler;
      if (weiter === 'warten') w.zeit += 90;
    } catch (e) {
      if (++fehler > fehlerMax) throw e;
    }
  }
  throw new Error('kein Ende');
}

/** Das Urteil der Kette zur offenen Anmeldung; eingeloest geht die Deckung an die Stelle. */
export function urteilen(w: ZWelt): void {
  const e = token(w);
  const { b, stelle: wer, x } = e.anmeldung;
  delete e.anmeldung;
  const gut = w.besteht(e.k, b, x);
  if (!gut && ++e.fehl < 3) return;
  if (gut && wer === adresseVon(AUSGEBER)) w.guthaben += e.deckung;
  // Wie quantenSNachweisAnsicht im Knoten: die Stelle, die nicht eingeloest hat, und bis wann sie es beweisen kann.
  const nachweis = gut ? { nachweis_stelle: 1 - b, nachweis_bis: w.zeit + 7 * 86400, nachweis_fehl: 0 } : {};
  w.kette.set(e.k, { k: e.k, tot: true, urteil: gut ? 'eingeloest' : 'tot', ende: w.zeit, ...nachweis });
}
