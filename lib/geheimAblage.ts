// Ein Text, der geheim ist und zu gross fuer den sicheren Speicher (SecureStore:
// 2048 Byte je Wert), verschluesselt in der Ablage.
//
// In der Ablage liegt er mit AES-256-GCM verschluesselt, abwechselnd auf zwei
// Plaetzen. Im sicheren Speicher liegt nur der Anker: der Schluessel dieses
// Textes, der gueltige Platz und der SHA-256 des Chiffrats. Damit faellt ein
// getauschter Text auf, auch ein frueherer eigener. Jedes Schreiben legt erst den
// neuen Platz an und dann den Anker: Endet die App dazwischen, gilt der bisherige
// Stand weiter.
//
// Fail-closed: Steht ein Anker, passt aber der Text nicht dazu, wirft es
// AblageVerloren und gibt nie "leer" zurueck. Fehlt der Anker (der sichere Speicher
// verliert ihn manchmal selbst), obwohl schon zweimal geschrieben wurde, ebenso; nach
// nur einem Schreiben sieht das aus wie ein abgebrochenes erstes und heisst "leer".
// Werden beide Speicher zusammen zurueckgesetzt, faellt das nicht auf. Ein Fehler des
// Speichers selbst geht unveraendert weiter.
//
// Lesen, Schreiben und Loeschen eines Namens laufen nacheinander. Wer liest und danach
// schreibt, was sich daraus ergibt, muss beides selbst zusammenhalten.
import { gcm } from '@noble/ciphers/aes.js';
import { ethers } from 'ethers';
import { QuantenSFehler } from './quantenS';
import type { Umgebung } from './quantenSInhaberin';

const HEX64 = /^[0-9a-f]{64}$/;
const NONCE = 12;
const TAG = 16;

/** Der Text ist nicht wiederherzustellen: Anker beschaedigt, Chiffrat fehlt oder passt nicht. */
export class AblageVerloren extends QuantenSFehler {}

/** Je Name, was gerade laeuft oder ansteht: nur, wann es zu Ende ist, nie der gelesene Text. */
const reihen = new Map<string, Promise<void>>();
function nacheinander<T>(name: string, f: () => Promise<T>): Promise<T> {
  const lauf = (reihen.get(name) ?? Promise.resolve()).then(f);
  const ende = lauf.then(
    () => undefined,
    () => undefined,
  );
  reihen.set(name, ende);
  void ende.then(() => {
    if (reihen.get(name) === ende) reihen.delete(name);
  });
  return lauf;
}
/** Nur fuer Tests: was in den Reihen steht. */
export const reihenInhalt = (): Promise<void>[] => [...reihen.values()];

type Ort = Pick<Umgebung, 'speicher' | 'ablage' | 'zufall'>;

interface Anker {
  key: string;
  platz: 0 | 1;
  hash: string;
}

export interface GeheimAblage {
  /** null = es liegt nichts da (siehe oben, Fail-closed). */
  lesen(u: Ort): Promise<string | null>;
  schreiben(u: Ort, text: string): Promise<void>;
  loeschen(u: Ort): Promise<void>;
}

/** `name` beginnt mit "aequitas." (lib/eigeneAblage.ts); `max`: so viele Bytes hat der Text hoechstens. */
export function geheimAblage(name: string, max: number): GeheimAblage {
  const dom = (platz: 0 | 1): Uint8Array => ethers.toUtf8Bytes(`aequitas-geheim-ablage-v1|${name}|${platz}`);
  const ANKER = `${name}.anker`;
  const PLATZ = (platz: 0 | 1): string => `${name}.${platz}`;
  const verloren = (): never => {
    throw new AblageVerloren('Daten im Geraet beschaedigt oder ausgetauscht', 'geraet');
  };
  const ablage = (u: Ort) => u.ablage ?? fehlt();

  async function anker(u: Ort): Promise<Anker | null> {
    const roh = await u.speicher.lesen(ANKER);
    if (roh === null) return (await ablage(u).lesen(PLATZ(1))) === null ? null : verloren();
    let a: Partial<Anker> | null = null;
    try {
      a = JSON.parse(roh) as Partial<Anker> | null;
    } catch {
      return verloren();
    }
    if (!a || (a.platz !== 0 && a.platz !== 1) || typeof a.key !== 'string' || !HEX64.test(a.key) || typeof a.hash !== 'string' || !HEX64.test(a.hash)) return verloren();
    return { key: a.key, platz: a.platz, hash: a.hash };
  }

  function bytes(text: string): Uint8Array {
    try {
      return ethers.toUtf8Bytes(text);
    } catch {
      // Die Meldung von ethers nennte den Text.
      throw new QuantenSFehler('Daten nicht als UTF-8 zu speichern', 'geraet');
    }
  }

  const ohneReihe: GeheimAblage = {
    async lesen(u) {
      const a = await anker(u);
      if (!a) return null;
      const ct = await ablage(u).lesen(PLATZ(a.platz));
      if (ct === null || ct.length > 2 * (max + NONCE + TAG) || !/^([0-9a-f]{2})+$/.test(ct) || ethers.sha256('0x' + ct).slice(2) !== a.hash) return verloren();
      const b = ethers.getBytes('0x' + ct);
      try {
        return ethers.toUtf8String(gcm(ethers.getBytes('0x' + a.key), b.slice(0, NONCE), dom(a.platz)).decrypt(b.slice(NONCE)));
      } catch {
        return verloren();
      }
    },

    async schreiben(u, text) {
      const klar = bytes(text);
      if (klar.length > max) throw new QuantenSFehler('Daten zu gross fuer den Speicher des Geraets', 'geraet');
      const alt = await anker(u);
      const key = alt?.key ?? zufallHex(u, 32);
      const platz: 0 | 1 = alt?.platz === 0 ? 1 : 0;
      const nonce = zufallHex(u, NONCE);
      const c = gcm(ethers.getBytes('0x' + key), ethers.getBytes('0x' + nonce), dom(platz)).encrypt(klar);
      const ct = nonce + ethers.hexlify(c).slice(2);
      await ablage(u).schreiben(PLATZ(platz), ct, false);
      await u.speicher.schreiben(ANKER, JSON.stringify({ key, platz, hash: ethers.sha256('0x' + ct).slice(2) }), false);
    },

    /** Der Anker zuletzt: Endet die App dazwischen, gilt der bisherige Stand weiter oder als verloren, nie als leer, und Loeschen geht noch einmal. */
    async loeschen(u) {
      await ablage(u).loeschen(PLATZ(0));
      await ablage(u).loeschen(PLATZ(1));
      await u.speicher.loeschen(ANKER);
    },
  };
  return {
    lesen: (u) => nacheinander(name, () => ohneReihe.lesen(u)),
    schreiben: (u, text) => nacheinander(name, () => ohneReihe.schreiben(u, text)),
    loeschen: (u) => nacheinander(name, () => ohneReihe.loeschen(u)),
  };
}

function fehlt(): never {
  throw new QuantenSFehler('keine Ablage auf diesem Geraet', 'geraet');
}

export function zufallHex(u: Pick<Umgebung, 'zufall'>, n: number): string {
  const b = u.zufall(n);
  if (!(b instanceof Uint8Array) || b.length !== n || b.every((x) => x === 0)) throw new QuantenSFehler('Zufall', 'geraet');
  return ethers.hexlify(b).slice(2);
}
