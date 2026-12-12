// Der Tresor: die quantensichere Adresse der Wallet (Kette: pq_ueberweisung.go,
// docs/QUANTENSICHERHEIT.md Stufe 3).
//
//   - Adresse = "0x" + letzte 20 Byte von SHA-256("aequitas-pq-adresse-v1" ||
//     oeffentlicher ML-DSA-65-Schluessel). Derselbe Schluessel wie beim
//     Quantenschutz (lib/pq.ts) -- aus der Seed-Phrase, nie aus dem
//     secp256k1-Schluessel.
//   - Hinein: eine gewoehnliche Ueberweisung an die Tresor-Adresse.
//   - Heraus: nur mit einer ML-DSA-65-Unterschrift ueber
//     "aequitas-pq-ueberweisung-v1|chain:1926|<von>|<an>|<wei>|<nonce>".
//     Ein Quantenrechner, der den Wallet-Schluessel bricht, kommt an den
//     Tresor nicht heran.
//
// Der ML-DSA-Seed liegt wie der Wallet-Schluessel im sicheren Speicher des
// Geraets, nur mit Biometrie/Geraetesperre lesbar. Er entsteht, wenn die
// Seed-Phrase ohnehin da ist (Anlegen, Import) oder sie einmal eingegeben wird.
import * as SecureStore from 'expo-secure-store';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ethers } from 'ethers';
import { API_BASE } from './config';
import { fetchMitFrist } from './frist';
import { geraetLesen, geraetSchreiben } from './geraetSpeicher';
import { pqSeed, pqStand } from './pq';

/** Jede Anfrage des Tresors hat eine Frist (lib/frist.ts, 20 s): Ein Knoten,
 *  der nicht antwortet, haelt das Senden nicht ohne Ende auf. */
const mitFrist: typeof fetch = (url, init) => fetchMitFrist(String(url), init ?? {});

const CHAIN = 1926;
const DOMAENE_ADRESSE = 'aequitas-pq-adresse-v1';
const SEED_SCHLUESSEL = 'aequitas_pq_seed_v1';
const ADRESSE_MERK = 'aequitas_pq_tresor_';
const ADRESSE = /^0x[0-9a-f]{40}$/;
const SEED_HEX = /^[0-9a-f]{64}$/;
/** Hoechstens 10^30 Wei, wie die Kette (pqWeiStellen). */
const WEI_MAX = 10n ** 30n;

/** Tresor-Adresse zu einem oeffentlichen ML-DSA-65-Schluessel -- byte-gleich mit pqAdresseAusSchluessel. */
export function tresorAdresseAusSchluessel(pub: Uint8Array): string {
  if (pub.length !== 1952) throw new Error('ML-DSA-65: falsche Schluessellaenge');
  const h = ethers.getBytes(ethers.sha256(ethers.concat([ethers.toUtf8Bytes(DOMAENE_ADRESSE), pub])));
  return ethers.hexlify(h.slice(12));
}

export function tresorSchluessel(seed: Uint8Array) {
  return ml_dsa65.keygen(seed);
}

/** Was der Tresor-Schluessel unterschreibt -- Byte fuer Byte wie pqUeberweisungNachricht. */
export function tresorNachricht(von: string, an: string, wei: string, nonce: string): string {
  return `aequitas-pq-ueberweisung-v1|chain:${CHAIN}|${von.toLowerCase()}|${an.toLowerCase()}|${wei}|${nonce}`;
}

/** tx_hash der Kette: SHA-256 der Nachricht. */
export function tresorTxHash(nachricht: string): string {
  return ethers.sha256(ethers.toUtf8Bytes(nachricht));
}

/**
 * Seed aus der Phrase sicher ablegen -- nur, wenn die Phrase genau diese
 * Wallet ergibt. Gibt die Tresor-Adresse zurueck (oder null).
 */
export async function tresorEinrichten(phrase: string, wallet: string): Promise<string | null> {
  let w: ethers.HDNodeWallet;
  try {
    w = ethers.Wallet.fromPhrase(phrase.trim().toLowerCase());
  } catch {
    return null;
  }
  if (w.address.toLowerCase() !== wallet.toLowerCase()) return null;
  const seed = pqSeed(phrase);
  const adresse = tresorAdresseAusSchluessel(tresorSchluessel(seed).publicKey);
  const kannBio = SecureStore.canUseBiometricAuthentication();
  await SecureStore.setItemAsync(SEED_SCHLUESSEL, ethers.hexlify(seed).slice(2), {
    requireAuthentication: kannBio,
    authenticationPrompt: 'Quantensicheren Tresor sichern',
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  await geraetSchreiben(ADRESSE_MERK + wallet.toLowerCase(), adresse);
  return adresse;
}

/** Die Tresor-Adresse dieser Wallet (oeffentlich, ohne Biometrie) -- null, wenn noch nicht eingerichtet. */
export async function tresorAdresse(wallet: string): Promise<string | null> {
  try {
    const a = await geraetLesen(ADRESSE_MERK + wallet.toLowerCase());
    return a && ADRESSE.test(a) ? a : null;
  } catch {
    return null;
  }
}

export async function seedLaden(): Promise<Uint8Array | null> {
  const roh = await SecureStore.getItemAsync(SEED_SCHLUESSEL, {
    requireAuthentication: SecureStore.canUseBiometricAuthentication(),
    authenticationPrompt: 'Aus dem Tresor senden',
  });
  return roh && SEED_HEX.test(roh) ? ethers.getBytes('0x' + roh) : null;
}

export interface TresorStand {
  /** Ab wann die Kette PQ-Ueberweisungen annimmt (0 = Knoten kennt sie nicht). */
  ab: number;
  nonce: string;
  guthaben: number;
}

/** Stand einer Tresor-Adresse beim Knoten -- null bei Fehler. */
export async function tresorStand(adresse: string, fetchFn: typeof fetch = mitFrist): Promise<TresorStand | null> {
  if (!ADRESSE.test(adresse)) return null;
  try {
    const r = await fetchFn(`${API_BASE}/pq/stand?adresse=${adresse}`);
    if (!r.ok) return null;
    const j: any = await r.json();
    const ab = typeof j?.ueberweisung_ab === 'number' && Number.isSafeInteger(j.ueberweisung_ab) && j.ueberweisung_ab > 0 ? j.ueberweisung_ab : 0;
    const nonce = typeof j?.nonce === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(j.nonce) ? j.nonce : '0';
    const guthaben = typeof j?.guthaben === 'number' && Number.isFinite(j.guthaben) && j.guthaben >= 0 ? j.guthaben : 0;
    return { ab, nonce, guthaben };
  } catch {
    return null;
  }
}

export interface TresorErgebnis {
  ok: boolean;
  /** Bei ok und bei 'unklar': der tx_hash, unter dem die Kette sie fuehrt. */
  txHash?: string;
  /**
   * Warum nicht. 'unklar': eingereicht, aber ohne sichere Antwort -- die
   * Ueberweisung kann gebucht sein. Jede andere Meldung heisst: nicht gebucht
   * ('zeit': die Frist des Aufrufers war vor dem Einreichen um;
   * 'abgebrochen': kein Zugriff auf den Schluessel; 'kein_tresor': der
   * Schluessel des angezeigten Tresors liegt nicht auf diesem Geraet; sonst
   * ein Fehler vor dem Einreichen oder die Ablehnung des Knotens mit seinem
   * Text).
   */
  meldung?: string;
}

/**
 * Aus dem Tresor senden: Nonce holen, mit dem ML-DSA-Schluessel
 * unterschreiben, einreichen.
 *
 * von: die Tresor-Adresse, die die App fuer diese Wallet zeigt. Der Seed im
 * sicheren Speicher gilt fuer das ganze Geraet, die Tresor-Adresse je Wallet
 * (tresorEinrichten). Ergibt der Seed eine andere Adresse, etwa den Tresor
 * einer frueher auf diesem Geraet eingerichteten Wallet, sendet die Funktion
 * nicht ('kein_tresor'), bevor sie die Nonce holt oder unterschreibt.
 *
 * bis: Zeitpunkt (ms wie Date.now), nach dem nichts mehr eingereicht wird --
 * so bucht ein Senden, das der Aufrufer schon als gescheitert gemeldet hat,
 * nicht spaeter doch noch. seed, fetchFn und jetzt nur fuer Tests von aussen.
 */
export async function ausTresorSenden(
  an: string,
  wei: bigint,
  opts: { von: string; seed?: Uint8Array; fetchFn?: typeof fetch; bis?: number; jetzt?: () => number },
): Promise<TresorErgebnis> {
  const fetchFn = opts.fetchFn ?? mitFrist;
  const erwartet = String(opts.von ?? '').trim().toLowerCase();
  if (!ADRESSE.test(erwartet)) return { ok: false, meldung: 'kein_tresor' };
  const ziel = an.trim().toLowerCase();
  if (!ADRESSE.test(ziel)) return { ok: false, meldung: 'adresse' };
  if (wei <= 0n || wei > WEI_MAX) return { ok: false, meldung: 'betrag' };
  if (ziel === erwartet) return { ok: false, meldung: 'selbst' };
  let seed: Uint8Array | null;
  try {
    seed = opts.seed ?? (await seedLaden());
  } catch {
    // Biometrie abgebrochen oder der sichere Speicher verweigert den Zugriff.
    return { ok: false, meldung: 'abgebrochen' };
  }
  if (!seed) return { ok: false, meldung: 'kein_tresor' };
  const { publicKey, secretKey } = tresorSchluessel(seed);
  const von = tresorAdresseAusSchluessel(publicKey);
  if (von !== erwartet) return { ok: false, meldung: 'kein_tresor' };
  const stand = await tresorStand(von, fetchFn);
  if (!stand) return { ok: false, meldung: 'netz' };
  const w = wei.toString();
  const text = tresorNachricht(von, ziel, w, stand.nonce);
  // Deterministisch (FIPS 204 erlaubt es): keine Zufallsquelle noetig.
  const sig = ml_dsa65.sign(ethers.toUtf8Bytes(text), secretKey, { extraEntropy: false });
  if (!ml_dsa65.verify(sig, ethers.toUtf8Bytes(text), publicKey)) return { ok: false, meldung: 'unterschrift' };
  if (opts.bis !== undefined && (opts.jetzt ?? Date.now)() > opts.bis) return { ok: false, meldung: 'zeit' };
  const txHash = tresorTxHash(text);
  let r: Response;
  try {
    r = await fetchFn(`${API_BASE}/pq/ueberweisung`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        von,
        an: ziel,
        wei: w,
        nonce: Number(stand.nonce),
        pub: ethers.hexlify(publicKey).slice(2),
        sig: ethers.hexlify(sig).slice(2),
      }),
    });
  } catch {
    // Netzfehler oder Frist waehrend des Einreichens: Der Knoten bucht
    // sofort (TransferAtomic) und kann es getan haben, bevor die Antwort
    // verloren ging.
    return { ok: false, meldung: 'unklar', txHash };
  }
  // 502/504 kommen von einem Proxy vor dem Knoten, der nicht auf ihn
  // gewartet hat; gebucht sein kann sie trotzdem.
  if (r.status === 502 || r.status === 504) return { ok: false, meldung: 'unklar', txHash };
  let j: any = null;
  try {
    j = await r.json();
  } catch {
    /* Statuscode reicht */
  }
  // Gebucht meldet der Knoten mit {"ok":true}. Ein 2xx ohne das ist nicht
  // sicher gebucht und nicht sicher abgelehnt.
  if (r.ok) return j?.ok === true ? { ok: true, txHash } : { ok: false, meldung: 'unklar', txHash };
  const t = typeof j?.error === 'string' ? j.error : `HTTP ${r.status}`;
  return { ok: false, meldung: t.slice(0, 200) };
}

// ------------------------------------------------------------ Pruefer-Stimme
//
// Audit B2 (Kette: pruefer_pq.go): eine Pruefer-Stimme traegt zusaetzlich die
// ML-DSA-65-Unterschrift des MENSCHEN ueber den Satz der Ed25519-Stimme. Der
// Schluessel ist der Tresor-Schluessel (aus der Seed-Phrase) und muss genau
// der sein, dessen Hash die Wallet als PQ-Zusage hinterlegt hat -- sonst
// weist die Kette die Stimme ab. Darum haengt die App den Teil nur an, wenn
// der Hash stimmt; vor dem Stichtag der Kette geht die Stimme auch ohne.

const PRUEFER_PQ_DOMAENE = 'aequitas-pruefer-pq-v1';
const VERIFIER_DOMAENE = 'aequitas-verifier-zulassung-v1';

/** Satz, den die Ed25519-Stimme unterschreibt (verifierNachricht der Kette). */
export function verifierSatz(art: string, betroffener: string, zeit: number): string {
  return `${VERIFIER_DOMAENE}|chain:${CHAIN}|${art}|${betroffener.trim().toLowerCase()}|${zeit}`;
}

/** Was der Mensch mit ML-DSA-65 unterschreibt (prueferPQNachricht der Kette). */
export function prueferPQNachricht(mensch: string, satz: string): string {
  return `${PRUEFER_PQ_DOMAENE}|chain:${CHAIN}|${mensch.trim().toLowerCase()}|${satz}`;
}

export interface PrueferPQTeil {
  pub: string;
  sig: string;
}

/**
 * PQ-Teil einer Pruefer-Stimme -- oder null, wenn kein Tresor eingerichtet
 * ist, die Wallet keine Zusage hat, die Zusage nicht zu diesem Schluessel
 * passt oder etwas scheitert. seed/zusageHash nur fuer Tests von aussen.
 */
export async function prueferPQTeil(
  wallet: string,
  satz: string,
  fetchFn: typeof fetch = fetch,
  opts: { seed?: Uint8Array; zusageHash?: string } = {},
): Promise<PrueferPQTeil | null> {
  try {
    const hash = opts.zusageHash ?? (await pqStand(wallet, fetchFn))?.hash ?? '';
    if (!/^[0-9a-f]{64}$/.test(hash)) return null;
    const seed = opts.seed ?? (await seedLaden());
    if (!seed) return null;
    const { publicKey, secretKey } = tresorSchluessel(seed);
    if (ethers.sha256(publicKey).slice(2) !== hash) return null;
    const text = ethers.toUtf8Bytes(prueferPQNachricht(wallet, satz));
    const sig = ml_dsa65.sign(text, secretKey, { extraEntropy: false });
    if (!ml_dsa65.verify(sig, text, publicKey)) return null;
    return { pub: ethers.hexlify(publicKey).slice(2), sig: ethers.hexlify(sig).slice(2) };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ Konto-Unterschrift
//
// Stufe 3.6 (Kette: umzug_pq.go, Coordinator: pq_konto.py): das Menschsein --
// und mit ihm das Grundeinkommen -- kann in den Tresor umziehen. Der Tresor
// hat keinen secp256k1-Schluessel; wo eine Wallet mit EIP-191 unterschreibt
// (Umzugsantrag, Widerruf, Wiederherstellungscode, Lebensnachweis,
// Erneuerung), unterschreibt er mit ML-DSA-65 ueber GENAU DIESELBE Nachricht.
// Die Kette nimmt das nur, wenn der Schluessel genau die Tresor-Adresse ergibt.

export interface TresorUnterschrift {
  /** Oeffentlicher ML-DSA-65-Schluessel, Hex klein ohne 0x (1.952 Byte). */
  pub: string;
  /** Unterschrift, Hex klein ohne 0x (3.309 Byte). */
  sig: string;
}

export interface TresorUnterzeichner {
  readonly art: 'tresor';
  /** Die Tresor-Adresse (0x + 40 Hex, klein). */
  readonly address: string;
  unterschreibe(text: string): TresorUnterschrift | null;
}

export function istTresorUnterzeichner(x: unknown): x is TresorUnterzeichner {
  return !!x && typeof x === 'object' && (x as { art?: unknown }).art === 'tresor';
}

/** Ein Unterzeichner aus dem Seed -- deterministisch (FIPS 204), jede
 *  Unterschrift vor der Rueckgabe selbst geprueft. */
export function tresorUnterzeichnerAusSeed(seed: Uint8Array): TresorUnterzeichner {
  const { publicKey, secretKey } = tresorSchluessel(seed);
  const address = tresorAdresseAusSchluessel(publicKey);
  const pub = ethers.hexlify(publicKey).slice(2);
  return {
    art: 'tresor',
    address,
    unterschreibe(text: string): TresorUnterschrift | null {
      try {
        const roh = ethers.toUtf8Bytes(text);
        const sig = ml_dsa65.sign(roh, secretKey, { extraEntropy: false });
        if (!ml_dsa65.verify(sig, roh, publicKey)) return null;
        return { pub, sig: ethers.hexlify(sig).slice(2) };
      } catch {
        return null;
      }
    },
  };
}

/** Der Unterzeichner des Tresors erwartet (Biometrie/Geraetesperre): die
 *  Tresor-Adresse, die die App fuer diese Wallet zeigt (tresorAdresse). null,
 *  wenn auf dem Geraet kein Seed liegt oder der Seed zu einer anderen
 *  Tresor-Adresse gehoert (der Seed gilt fuer das ganze Geraet, die Adresse
 *  je Wallet; ausTresorSenden). Ohne gueltige erwartete Adresse fragt die
 *  Funktion den Seed gar nicht erst ab. */
export async function tresorUnterzeichner(erwartet: string | null | undefined): Promise<TresorUnterzeichner | null> {
  const soll = String(erwartet ?? '').trim().toLowerCase();
  if (!ADRESSE.test(soll)) return null;
  const seed = await seedLaden();
  if (!seed) return null;
  const u = tresorUnterzeichnerAusSeed(seed);
  return u.address === soll ? u : null;
}
