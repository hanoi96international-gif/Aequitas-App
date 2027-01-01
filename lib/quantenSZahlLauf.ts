// Quantengeld QK3: die zwei Teile des Laufs im Hintergrund (quantenSHintergrund.ts) fuer
// Token fuer Zahlungen. Sie fuehren weiter, was die Person freigegeben oder die App
// begonnen hat:
//
//   zahlungenRunde  laufende Zahlungen, auch solange ihr Urteil noch zurueckfallen kann
//                   (quantenSZahlen.ts)
//   vorratRunde     Token, die noch vorbereitet werden (quantenSZahlBestand.ts),
//                   Aufraeumen und Nachfuellen (quantenSVorrat.ts)
//
// Getrennt, weil eine Zahlung nach der Vorlage 30 Minuten hat: Ein Fehler beim
// Vorbereiten darf sie nicht bremsen. Fragt nie: Ist die Wallet gesperrt, bleibt stehen,
// was sie braucht, und die Runde wirft WalletGesperrt, nachdem alles andere dran war. Ein
// Fehler bei einem Token haelt die anderen nicht auf.
//
// Token einer anderen Wallet bleiben liegen, bis sie wieder die der App ist. Ihre
// laufenden Zahlungen gehen weiter, soweit es ohne ihren Schluessel geht.
import { WalletGesperrt } from './quantenSAutomatik';
import { QuantenSFehler, fehlerMeldung } from './quantenS';
import type { Umgebung } from './quantenSInhaberin';
import { vorratNachfuellen, type VorratWege } from './quantenSVorrat';
import { TokenGescheitert, bestandAufraeumen, bestandLesen, offene, tokenAufgeben, tokenSchritt, zahlungOffen } from './quantenSZahlBestand';
import { zahlSchritt, type ZahlSchritt } from './quantenSZahlen';

/** Hoechstens so viele Schritte in Folge je Token in einer Runde: beauftragen, sammeln, bestaetigen und einreichen. */
const SCHRITTE = 4;

/** Sammelt Fehler, damit erst alles andere drankommt. */
function sammler(): { einzeln: (f: () => Promise<void>) => Promise<void>; ende: () => void } {
  const fehler: unknown[] = [];
  return {
    einzeln: async (f) => {
      try {
        await f();
      } catch (e) {
        fehler.push(e);
      }
    },
    /** Wirft den ersten Fehler, zuerst eine gesperrte Wallet. */
    ende: () => {
      if (fehler.length > 0) throw fehler.find((e) => e instanceof WalletGesperrt) ?? fehler[0];
    },
  };
}

/** Ein Schritt je laufender Zahlung. `melden` bekommt ihre Schritte auch, wenn die Runde danach wirft. */
export async function zahlungenRunde(u: Umgebung, w: Pick<VorratWege, 'wallet'>, wallet: string, melden?: (l: ZahlSchritt[]) => void): Promise<ZahlSchritt[]> {
  const schritte: ZahlSchritt[] = [];
  const s = sammler();
  for (const z of (await bestandLesen(u)).filter(zahlungOffen)) {
    await s.einzeln(async () => {
      try {
        schritte.push(await zahlSchritt(u, w, z.k));
      } catch (e) {
        // Nur das Vorlegen braucht den Schluessel; der einer anderen Wallet fehlt hier.
        if (z.ausgeber === wallet.toLowerCase() || !(e instanceof WalletGesperrt || (e instanceof QuantenSFehler && e.art === 'reihenfolge'))) throw e;
      }
    });
  }
  melden?.(schritte);
  s.ende();
  return schritte;
}

export interface VorratLauf {
  /** Token, aus denen nichts wurde, und warum; sie sind aufgegeben, gebunden ist nichts. */
  gescheitert: { k: string; grund: string }[];
  /** Es laeuft noch etwas: bald wieder. */
  mehr: boolean;
}

/** Token dieser Wallet vorbereiten, aufraeumen, hoechstens einen neuen beginnen. */
export async function vorratRunde(u: Umgebung, w: VorratWege, wallet: string, melden?: (l: VorratLauf) => void): Promise<VorratLauf> {
  const lauf: VorratLauf = { gescheitert: [], mehr: false };
  const s = sammler();
  for (const { k } of offene(await bestandLesen(u)).filter((z) => z.ausgeber === wallet.toLowerCase())) {
    await s.einzeln(async () => {
      try {
        for (let i = 0; i < SCHRITTE; i++) {
          const { weiter } = await tokenSchritt(u, w, k);
          if (weiter === 'fertig') return;
          if (weiter === 'warten') break;
        }
        lauf.mehr = true;
      } catch (e) {
        if (!(e instanceof TokenGescheitert)) throw e;
        await tokenAufgeben(u, k);
        lauf.gescheitert.push({ k, grund: fehlerMeldung(e) });
      }
    });
  }
  await s.einzeln(() => bestandAufraeumen(u));
  await s.einzeln(async () => {
    if (await vorratNachfuellen(u, w, wallet)) lauf.mehr = true;
  });
  melden?.(lauf);
  s.ende();
  return lauf;
}
