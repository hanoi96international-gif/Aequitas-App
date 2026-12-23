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
// Geraets, nur mit Biometrie oder Geraetesperre lesbar; nur ein Geraet ganz
// ohne Bildschirmsperre gibt ihn ohne Frage heraus (seedLaden). Er
// entsteht beim Anlegen oder Import einer Wallet mit ihrer Seed-Phrase
// (contexts/WalletContext.tsx), mit dem Wiederherstellen ihres Schluessels
// (app/schluessel-wiederherstellen.tsx) oder wenn die Person die Phrase auf der
// Tresor-Seite eingibt (alles tresorEinrichten). Fuer eine Wallet, deren Phrase
// die App nicht hat (Import mit dem privaten Schluessel, WalletConnect), kann
// er aus einer eigenen Tresor-Phrase kommen (tresorEinrichtenEigen, Seite
// app/tresor.tsx). Der Seed gilt fuer das ganze Geraet. Entfernt die Person die
// lokale Wallet oder auf der Tresor-Seite den Tresor, loescht die App ihn
// (tresorVergessen).
import * as SecureStore from 'expo-secure-store';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ethers } from 'ethers';
import { API_BASE } from './config';
import { eigeneAblage } from './eigeneAblage';
import { fetchMitFrist, FRIST_MS } from './frist';
import { geraetLesen, geraetLoeschen, geraetSchreiben, geraetSolange } from './geraetSpeicher';
import { pqSeed, pqStand } from './pq';
import { knotenText } from './quantenS';
import { ensureDeviceAuthentication } from './geraetesperre';

/** Jede Anfrage des Tresors hat eine Frist (lib/frist.ts, 20 s): Ein Knoten,
 *  der nicht antwortet, haelt das Senden nicht ohne Ende auf. */
const mitFrist: typeof fetch = (url, init) => fetchMitFrist(String(url), init ?? {});

/** Liest den Koerper einer Antwort als JSON, hoechstens FRIST_MS lang: Ein
 *  Knoten, der die Kopfzeilen schickt und den Koerper nie, haelt so nichts
 *  auf. null bei Unsinn oder abgelaufener Frist. */
async function jsonMitFristAus(r: Response): Promise<any> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const frist = new Promise<null>((fertig) => {
    t = setTimeout(() => fertig(null), FRIST_MS);
  });
  try {
    return await Promise.race([r.json().catch(() => null), frist]);
  } finally {
    clearTimeout(t);
  }
}

const CHAIN = 1926;
const DOMAENE_ADRESSE = 'aequitas-pq-adresse-v1';
const SEED_SCHLUESSEL = 'aequitas_pq_seed_v1';
/** Steht hier "1", liegt der Seed mit Biometrie-Pflicht im sicheren Speicher
 *  (einrichten); nur dann fragt seedLaden nicht vorher die Geraetesperre ab. */
const SEED_BIO_MERK = 'aequitas_pq_seed_bio_v1';
const ADRESSE_MERK = 'aequitas_pq_tresor_';
/**
 * Spur eines eingerichteten Tresors ausserhalb des sicheren Speichers, in der
 * eigenen Ablage der App (lib/eigeneAblage.ts, AsyncStorage): Der Name endet
 * auf einen Hash der Wallet, der Wert ist ein Hash der Tresor-Adresse
 * (spurWert) oder SPUR_OFFEN; keine Adresse, kein Geheimnis. Beide Adressen
 * sind oeffentlich: Wer die Ablage lesen kann und bekannte Adressen
 * durchprobiert, kann Wallet und Tresor einander zuordnen, wie bei einer
 * Einzahlung auf der Kette.
 * Unter Android gibt expo-secure-store einen Eintrag, den es nicht mehr
 * entschluesseln kann, als null zurueck. Passt sein Schluessel im
 * Android-Keystore nicht mehr zum Eintrag, loescht es den Eintrag dabei.
 * Fehlt der Schluessel, loescht es ihn beim heutigen Verfahren (AES) und
 * laesst ihn beim aelteren (hybrid) stehen. Ist der Schluessel ungueltig
 * geworden, bleibt der Eintrag stehen. Steht dann die Spur noch, ist der
 * Tresor nicht lesbar und nicht "keiner" (tresorAdresseGelesen).
 */
const SPUR = 'aequitas.tresor.spur.';
/** Wert einer Spur, die nicht sagt, zu welchem Tresor sie gehoert (Tresore von vor dem Hash; ein abgebrochenes Einrichten bei unbekannter Adresse). */
const SPUR_OFFEN = '1';
const SPUR_WERT = /^[0-9a-f]{32}$/;
/** Ein Senden ohne sichere Antwort je Tresor-Adresse (ausTresorSenden). */
const OFFEN_MERK = 'aequitas_pq_offen_';

/** Zaehlt die Aufrufe von tresorVergessen; daran erkennt einrichten, dass die Wallet oder der Tresor inzwischen entfernt wurde. */
let vergessen = 0;

/**
 * Stand des Zaehlers. Wer vor dem Einrichten noch etwas anderes abwartet, holt
 * ihn vorher und gibt ihn tresorEinrichten mit: Entfernt die Person die Wallet
 * oder den Tresor dazwischen, richtet es keinen Tresor mehr ein.
 */
export function tresorMarke(): number {
  return vergessen;
}

/** Ob ein Einrichten noch auf das Geraet wartet: Dann beginnt kein zweites (einrichten). */
let einrichtenLaeuft = false;

/** Wie viele Aufrufe von tresorVergessen noch auf das Geraet warten: Bis dahin beginnt kein Einrichten (einrichten). */
let entfernenLaeuft = 0;

/** Text des Fehlers, wenn die Person waehrend des Einrichtens die Wallet oder den Tresor entfernt hat; die Tresor-Seite zeigt dafuer 'tresor.einrichtenEntfernt'. */
export const TRESOR_ENTFERNT = 'tresor_entfernt';

/** Text des Fehlers, mit dem einrichten ein Einrichten abweist, solange ein anderes oder ein Entfernen auf das Geraet wartet; die Tresor-Seite zeigt dafuer 'tresor.einrichtenWartet'. */
export const TRESOR_WARTET = 'tresor_einrichten_wartet';

/** Name der Spur fuer diese Wallet: SPUR und 32 Hex-Zeichen aus dem Hash der Wallet. */
function spurName(wallet: string): string {
  return SPUR + ethers.id(wallet.trim().toLowerCase()).slice(2, 34);
}

/** Wert der Spur zu einer Tresor-Adresse: 32 Hex-Zeichen aus ihrem Hash. */
function spurWert(adresse: string): string {
  return ethers.id(adresse).slice(2, 34);
}
const ADRESSE = /^0x[0-9a-f]{40}$/;
const NONCE = /^(0|[1-9][0-9]{0,18})$/;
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

/** Was eine Phrase ergibt (tresorZuPhrase). */
export interface TresorPhrase {
  /** Adresse des Tresors zu dieser Phrase. */
  adresse: string;
  /** Die Phrase ist die der Wallet selbst; sonst kann sie eine eigene Tresor-Phrase sein. */
  vonWallet: boolean;
}

/** Wie tresorZuPhrase, dazu der Seed des Tresors; nur fuer das Einrichten. */
function mitSeed(phrase: string, wallet: string): (TresorPhrase & { seed: Uint8Array }) | null {
  let w: ethers.HDNodeWallet;
  try {
    w = ethers.Wallet.fromPhrase(phrase.trim().toLowerCase());
  } catch {
    return null;
  }
  const seed = pqSeed(phrase);
  return {
    seed,
    adresse: tresorAdresseAusSchluessel(tresorSchluessel(seed).publicKey),
    vonWallet: w.address.toLowerCase() === wallet.toLowerCase(),
  };
}

/** Der Tresor zu einer Phrase und ob sie die der Wallet ist; null, wenn sie ungueltig ist. Speichert nichts. */
export function tresorZuPhrase(phrase: string, wallet: string): TresorPhrase | null {
  const p = mitSeed(phrase, wallet);
  return p && { adresse: p.adresse, vonWallet: p.vonWallet };
}

/**
 * Richtet den Tresor mit der Seed-Phrase der Wallet ein (einrichten) -- nur,
 * wenn die Phrase genau diese Wallet ergibt. Gibt die Tresor-Adresse zurueck,
 * oder null und schreibt nichts. Weiss das Geraet von einem Tresor der Wallet
 * mit eigener Phrase, wirft die Funktion TRESOR_ANDERER. Seit marke
 * (tresorMarke, sonst seit dem Aufruf) darf die Person weder eine Wallet noch
 * einen Tresor entfernt haben.
 */
export async function tresorEinrichten(phrase: string, wallet: string, marke = tresorMarke()): Promise<string | null> {
  const p = mitSeed(phrase, wallet);
  return p?.vonWallet ? einrichten(p.seed, wallet, p.adresse, false, marke) : null;
}

/**
 * Richtet den Tresor dieser Wallet mit einer eigenen Tresor-Phrase ein
 * (einrichten), die nicht zur Wallet gehoeren muss. gezeigt ist die
 * Tresor-Adresse, die die Person gesehen und bestaetigt hat: Ergibt die Phrase
 * eine andere oder ist sie ungueltig, gibt die Funktion null zurueck und
 * schreibt nichts. neu = true steht fuer eine eben erzeugte Phrase, neu = false
 * fuer eine, die die Person eingibt. Einen anderen Tresor der Wallet, von dem
 * das Geraet weiss, ersetzt sie nicht (TRESOR_ANDERER). Weiss es nur, dass es
 * einen Tresor gibt, aber nicht welchen, gilt eine eingegebene Phrase und eine
 * neue nicht (keinAnderer). marke wie bei tresorEinrichten.
 */
export async function tresorEinrichtenEigen(phrase: string, wallet: string, gezeigt: string, neu: boolean, marke = tresorMarke()): Promise<string | null> {
  const p = mitSeed(phrase, wallet);
  return p && p.adresse === gezeigt.toLowerCase() ? einrichten(p.seed, wallet, p.adresse, neu, marke) : null;
}

/** Text des Fehlers beim Einrichten: Die Wallet hat auf diesem Geraet einen anderen Tresor oder kann einen haben (keinAnderer). */
export const TRESOR_ANDERER = 'tresor_anderer';

/**
 * Wirft TRESOR_ANDERER, wenn die Wallet auf diesem Geraet einen anderen Tresor
 * hat als adresse: Das Einrichten ersetzte ihn sonst, und sein Guthaben
 * verschwaende aus der App. Welcher es ist, sagt die gemerkte Adresse und,
 * wenn sie fehlt oder unlesbar ist, der Hash in der Spur. Sagt es auch die
 * Spur nicht (SPUR_OFFEN, oder sie fehlt), gilt eine eingegebene Phrase; eine
 * eben erzeugte (neu = true) gilt nur, wenn sicher ist, dass die Wallet hier
 * keinen Tresor hat.
 *
 * Scheitert das Lesen der Adresse, liest die Funktion noch einmal. Scheitert
 * auch das, wirft sie bei einer erzeugten Phrase diesen Fehler. Bei einer
 * eingegebenen gilt der Eintrag als vorhanden, ohne dass sein Inhalt bekannt
 * ist: Das Einrichten loescht ihn und schreibt ihn neu, sonst kaeme die Person
 * bei einem dauerhaft unlesbaren Eintrag nie wieder an ihren Tresor. Laesst
 * sich die Spur nicht lesen, wirft die Funktion.
 *
 * Gibt zurueck, ob ein Eintrag da ist (eintrag) und welchen Wert die Spur hat,
 * solange das Einrichten laeuft (spur).
 */
async function keinAnderer(wallet: string, adresse: string, neu: boolean): Promise<{ eintrag: boolean; spur: string }> {
  const lesen = () => geraetLesen(ADRESSE_MERK + wallet.toLowerCase());
  let bekannt: string | null = '';
  let unlesbar: { grund: unknown } | null = null;
  try {
    bekannt = await lesen().catch(lesen);
  } catch (grund) {
    unlesbar = { grund };
  }
  if (bekannt === adresse) return { eintrag: true, spur: spurWert(adresse) };
  if (bekannt !== null && ADRESSE.test(bekannt)) throw new Error(TRESOR_ANDERER);
  const spur = await eigeneAblage().lesen(spurName(wallet));
  if (spur !== spurWert(adresse)) {
    if (spur !== null && SPUR_WERT.test(spur)) throw new Error(TRESOR_ANDERER);
    if (neu && unlesbar) throw unlesbar.grund;
    if (neu && (bekannt !== null || spur !== null)) throw new Error(TRESOR_ANDERER);
  }
  return { eintrag: bekannt !== null, spur: spur ?? SPUR_OFFEN };
}

/**
 * Legt den Seed sicher ab und merkt adresse als Tresor dieser Wallet; gibt
 * adresse zurueck. Die Aufrufer haben die Phrase geprueft. Einen anderen
 * Tresor der Wallet, von dem das Geraet weiss, ersetzt die Funktion nicht
 * (keinAnderer, vor jedem Schreiben).
 *
 * Kann das Geraet Biometrie, liegt der Seed mit Biometrie-Pflicht, sonst ohne.
 * Der Merker SEED_BIO_MERK haelt fest, welcher Fall gilt (seedLaden): Erst
 * loescht die Funktion ihn, dann den alten Seed (seedLoeschen), dann schreibt
 * sie den neuen, und nur mit Biometrie-Pflicht setzt sie den Merker danach.
 * Den alten Seed loescht sie vorher, weil iOS (expo-secure-store 15) beim
 * Schreiben mit Biometrie-Pflicht einen Eintrag ohne Pflicht nur dann
 * entfernt, wenn es den Eintrag mit Pflicht neu anlegt. Gibt es den schon,
 * aendert es nur ihn, und der Eintrag ohne Pflicht kaeme beim Lesen weiter
 * zuerst, ohne Frage. Beide Eintraege liegen da, wenn die App mitten in einem
 * frueheren Schreiben endete. Bricht ein Schritt ab, fehlt der Merker
 * schlimmstenfalls, und seedLaden fragt vorher die Geraetesperre ab.
 * Scheitert das Schreiben, liegt kein Seed mehr da; die Person richtet den
 * Tresor mit ihrer Phrase neu ein. Scheitert schon das Loeschen des Merkers
 * oder des alten Seeds, wirft die Funktion und schreibt keinen Seed. Gleich
 * nach dem Seed schreibt sie den Hash der Adresse in die Spur (SPUR), dann den
 * Merker, dann die Adresse. Scheitert die Spur, wirft sie und schreibt die
 * beiden anderen nicht: Ein Merker ohne Spur hiesse, der Seed kann einer
 * anderen Wallet gehoeren (tresorAndererWallet).
 *
 * Steht schon ein Eintrag mit der Tresor-Adresse dieser Wallet da, loescht die
 * Funktion ihn noch vor dem Seed und laesst die Spur stehen: Endet sie danach
 * vorzeitig, heisst der Tresor "nicht lesbar" (tresorAdresseGelesen). Sonst
 * zeigte der Wallet-Tab weiter eine Adresse zum Empfangen, deren Seed nicht
 * mehr da ist. Die Spur nennt bis dahin nur einen Tresor, der schon bekannt
 * war: Bricht die Person mit einer falschen Phrase ab, sperrt das die richtige
 * nicht aus; bricht sie mit der richtigen ab, gilt danach keine andere.
 *
 * Hat die Person seit marke eine Wallet oder einen Tresor entfernt (tresorVergessen lief, etwa
 * waehrend das Geraet auf die Biometrie wartete), wirft die Funktion. Lief es
 * schon vor dem Aufruf, schreibt sie nichts; lief es danach, loescht die Funktion am Ende
 * wieder, was sie geschrieben hat, auch wenn das Ablegen scheiterte.
 * Dabei loescht sie die Adresse vor dem Seed und versucht es danach noch
 * einmal: Scheitert einer der Schritte, bleibt keine Adresse ohne ihren Seed.
 *
 * Solange ein Einrichten oder ein Entfernen (tresorVergessen) auf das Geraet
 * wartet, wirft jedes weitere Einrichten (TRESOR_WARTET), bevor es etwas
 * aendert: Das erste ueberschriebe sonst spaeter den Seed des zweiten oder
 * loeschte ihn, und eine Adresse ohne Seed bliebe stehen. Der Seed gilt fuer
 * das ganze Geraet. Antwortet das Geraet nie, hilft ein Neustart der App.
 */
async function einrichten(seed: Uint8Array, wallet: string, adresse: string, neu: boolean, marke: number): Promise<string> {
  if (vergessen !== marke) throw new Error(TRESOR_ENTFERNT);
  if (einrichtenLaeuft || entfernenLaeuft > 0) throw new Error(TRESOR_WARTET);
  einrichtenLaeuft = true;
  try {
    const bisher = await keinAnderer(wallet, adresse, neu);
    let gescheitert: { grund: unknown } | null = null;
    await tresorAblegen(seed, adresse, wallet, bisher).catch((grund: unknown) => {
      gescheitert = { grund };
    });
    if (vergessen !== marke) {
      await geraetLoeschen(ADRESSE_MERK + wallet.toLowerCase()).catch(() => {});
      await tresorVergessen(wallet);
      throw new Error(TRESOR_ENTFERNT);
    }
    if (gescheitert) throw (gescheitert as { grund: unknown }).grund;
    return adresse;
  } finally {
    einrichtenLaeuft = false;
  }
}

/** Legt Seed, Spur, Merker und Adresse ab, in der Reihenfolge, die einrichten beschreibt. bisher: was keinAnderer fand. */
async function tresorAblegen(seed: Uint8Array, adresse: string, wallet: string, bisher: { eintrag: boolean; spur: string }): Promise<void> {
  const kannBio = SecureStore.canUseBiometricAuthentication();
  const merk = ADRESSE_MERK + wallet.toLowerCase();
  if (bisher.eintrag) {
    await eigeneAblage().schreiben(spurName(wallet), bisher.spur);
    await geraetLoeschen(merk);
  }
  await geraetLoeschen(SEED_BIO_MERK);
  await seedLoeschen();
  await SecureStore.setItemAsync(SEED_SCHLUESSEL, ethers.hexlify(seed).slice(2), {
    requireAuthentication: kannBio,
    authenticationPrompt: 'Quantensicheren Tresor sichern',
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  await eigeneAblage().schreiben(spurName(wallet), spurWert(adresse));
  if (kannBio) await geraetSchreiben(SEED_BIO_MERK, '1');
  await geraetSchreiben(merk, adresse);
}

/**
 * Ob das Einrichten fuer wallet den Seed einer anderen Wallet ersetzen kann:
 * Die Spur einer anderen Wallet steht in der eigenen Ablage, oder auf dem
 * Geraet liegt ein Seed mit Biometrie-Pflicht (SEED_BIO_MERK), und fuer wallet
 * gibt es weder Spur noch Adresse. Das zweite gilt unter iOS nach einer
 * Neuinstallation, denn dort bleibt der sichere Speicher, die Ablage aber
 * nicht, und fuer Tresore von vor der Spur. Ist die Adresse oder der Merker
 * nicht lesbar, gilt der Eintrag als vorhanden. Wirft, wenn sich die Ablage
 * nicht lesen laesst. Ohne Abfrage der Biometrie.
 *
 * Nicht erkannt wird die andere Wallet ohne Spur, wenn ihr Seed ohne
 * Biometrie-Pflicht liegt oder wallet selbst schon einen Tresor hatte. Ihr
 * Guthaben bleibt; ihre Phrase richtet ihren Tresor wieder ein.
 */
export async function tresorAndererWallet(wallet: string): Promise<boolean> {
  const eigene = spurName(wallet);
  const spuren = await eigeneAblage().namen(SPUR);
  if (spuren.length > 0) return spuren.some((name) => name !== eigene);
  const da = async (name: string) => (await geraetLesen(name).catch(() => '')) !== null;
  return !(await da(ADRESSE_MERK + wallet.toLowerCase())) && (await da(SEED_BIO_MERK));
}

/**
 * Die Tresor-Adresse dieser Wallet (oeffentlich, ohne Biometrie): null, wenn
 * keine gemerkt ist und auch keine Spur des Tresors in der eigenen Ablage
 * steht. Wirft, wenn der Speicher nicht lesbar ist oder der Eintrag keine
 * Adresse ist; ebenso ('tresor_adresse_unlesbar'), wenn die Adresse fehlt,
 * die Spur aber steht oder sich die Ablage nicht lesen laesst. Dann ist offen,
 * ob die Wallet einen Tresor hat, und der Wallet-Tab sendet und empfaengt
 * nicht (lib/walletFaecher.ts). Bei einer gueltigen Adresse traegt die
 * Funktion ihren Hash in die Spur ein, wenn er dort fehlt (Tresore von vor der
 * Spur oder vor dem Hash, unter iOS nach einer Neuinstallation); scheitert
 * das, gibt sie die Adresse trotzdem zurueck, und das naechste Lesen versucht
 * es wieder.
 */
export async function tresorAdresseGelesen(wallet: string): Promise<string | null> {
  const a = await geraetLesen(ADRESSE_MERK + wallet.toLowerCase());
  if (a === null) {
    let spur: string | null;
    try {
      spur = await eigeneAblage().lesen(spurName(wallet));
    } catch {
      throw new Error('tresor_adresse_unlesbar');
    }
    if (spur !== null) throw new Error('tresor_adresse_unlesbar');
    return null;
  }
  if (!ADRESSE.test(a)) throw new Error('tresor_adresse_unlesbar');
  await spurNachtragen(wallet, a);
  return a;
}

/**
 * Schreibt den Hash von a in die Spur, wenn er dort nicht steht; wirft nie. a
 * ist die eben gelesene Adresse. Die Funktion schreibt nur, solange a gemerkt
 * ist (geraetSolange): tresorVergessen und einrichten loeschen die Adresse erst
 * danach, und was sie dann mit der Spur tun, gilt. Sonst bliebe fuer eine
 * entfernte Wallet eine Spur ohne Adresse stehen, und nach einem neuen Import
 * derselben Wallet hiesse ihr Tresor "nicht lesbar" statt "keiner". Antwortet
 * die Ablage nicht, warten sie hoechstens SCHRITT_FRIST_MS je Lesen, das vor
 * ihnen nachtraegt; wirkt das Schreiben erst danach, kann eine solche Spur doch
 * bleiben, und die Phrase des Tresors richtet ihn wieder ein.
 */
async function spurNachtragen(wallet: string, a: string): Promise<void> {
  try {
    const ablage = eigeneAblage();
    const name = spurName(wallet);
    if ((await ablage.lesen(name)) === spurWert(a)) return;
    await geraetSolange(ADRESSE_MERK + wallet.toLowerCase(), a, () => ablage.schreiben(name, spurWert(a)));
  } catch {
    // Die Spur bleibt, wie sie war; das naechste Lesen versucht es wieder.
  }
}

/**
 * Die Tresor-Adresse dieser Wallet -- null, wenn noch nicht eingerichtet und
 * auch, wenn sie nicht lesbar ist (tresorAdresseGelesen wirft). Wer beides
 * unterscheiden muss, wie die Tresor-Seite, ruft tresorAdresseGelesen.
 */
export async function tresorAdresse(wallet: string): Promise<string | null> {
  try {
    return await tresorAdresseGelesen(wallet);
  } catch {
    return null;
  }
}

/**
 * Der Seed aus dem sicheren Speicher, null ohne Seed. Ob der sichere Speicher
 * beim Lesen fragt, haengt nur daran, wie der Eintrag abgelegt wurde, nicht an
 * requireAuthentication beim Lesen: iOS sucht zuerst einen Eintrag ohne
 * Biometrie-Pflicht und gibt ihn ohne Frage heraus, Android liest die Pflicht
 * aus dem Eintrag (expo-secure-store 15). Darum fragt die Funktion vorher die
 * Geraetesperre ab (ensureDeviceAuthentication, Biometrie oder Code), ausser
 * der Merker SEED_BIO_MERK sagt, dass der Seed mit Biometrie-Pflicht liegt,
 * und das Geraet Biometrie kann; dann fragt der sichere Speicher selbst. Einen
 * Eintrag ohne Pflicht daneben gibt es dann nicht: einrichten loescht
 * jeden alten Seed, bevor es schreibt und den Merker setzt. Fehlt
 * der Merker, ist er unlesbar oder hat einen anderen Wert, fragt sie ebenfalls
 * vorher: etwa fuer einen Seed, den einrichten ohne Biometrie abgelegt
 * hat, bevor die Person Biometrie einrichtete, und fuer einen Seed aus einer
 * Version vor dem Merker (mit Biometrie-Pflicht fragt das Geraet dann
 * zweimal). Bricht die Person ab oder scheitert die Abfrage, wirft die
 * Funktion und liest den Seed nicht. Ohne jede Bildschirmsperre gibt es nichts
 * abzufragen (ensureDeviceAuthentication).
 */
export async function seedLaden(): Promise<Uint8Array | null> {
  const kannBio = SecureStore.canUseBiometricAuthentication();
  if (!kannBio || !(await seedMitBiometrie())) await ensureDeviceAuthentication('Aus dem Tresor senden');
  const roh = await SecureStore.getItemAsync(SEED_SCHLUESSEL, {
    requireAuthentication: kannBio,
    authenticationPrompt: 'Aus dem Tresor senden',
  });
  return roh && SEED_HEX.test(roh) ? ethers.getBytes('0x' + roh) : null;
}

/** true nur, wenn der Merker SEED_BIO_MERK genau "1" ist; false auch, wenn er
 *  sich nicht lesen laesst. */
async function seedMitBiometrie(): Promise<boolean> {
  try {
    return (await geraetLesen(SEED_BIO_MERK)) === '1';
  } catch {
    return false;
  }
}

/**
 * Loescht den Seed und liest danach nach, dass er weg ist; null, wenn ja. Unter
 * iOS meldet expo-secure-store einen Fehler beim Loeschen sonst nicht (unter
 * Android wirft schon das Loeschen). Nach einem gelungenen Loeschen ist kein
 * Eintrag mehr da, und das Nachlesen fragt nichts ab. Ist ein Eintrag mit
 * Biometrie-Pflicht geblieben, fragt das Geraet beim Nachlesen.
 *
 * Scheitert es, nennt die Antwort den Grund und ob der Seed noch liegt (da):
 * true, wenn das Loeschen einen Fehler meldet oder das Nachlesen den Seed noch
 * findet; false, wenn das Nachlesen scheitert, denn dann ist es offen.
 */
async function seedEntfernen(): Promise<{ grund: unknown; da: boolean } | null> {
  try {
    await SecureStore.deleteItemAsync(SEED_SCHLUESSEL);
  } catch (grund) {
    return { grund, da: true };
  }
  try {
    if ((await SecureStore.getItemAsync(SEED_SCHLUESSEL)) === null) return null;
  } catch (grund) {
    return { grund, da: false };
  }
  return { grund: new Error('Schluesselbund: Seed nicht geloescht'), da: true };
}

/** seedEntfernen, wirft beim Scheitern. */
async function seedLoeschen(): Promise<void> {
  const fehler = await seedEntfernen();
  if (fehler) throw fehler.grund;
}

/**
 * Beim Entfernen der lokalen Wallet (WalletContext, disconnectWallet) und beim
 * Entfernen des Tresors auf seiner Seite (app/tresor.tsx): loescht erst die
 * gemerkte Tresor-Adresse dieser Wallet, dann den Seed des Tresors
 * (seedEntfernen), dann dessen Merker (SEED_BIO_MERK) und zuletzt die Spur der
 * Wallet in der eigenen Ablage (SPUR). Wirft, wenn ein Schritt scheitert; was
 * danach kaeme, bleibt stehen. Bis alles fertig ist, beginnt kein Einrichten
 * (entfernenLaeuft).
 *
 * Ohne Adresse, aber mit Spur heisst der Tresor "nicht lesbar"
 * (tresorAdresseGelesen): Haengt oder scheitert ein spaeterer Schritt oder
 * endet die App dazwischen, zeigt sie so keine Adresse zum Empfangen, deren
 * Seed fehlt. Fehlt die Spur, schreibt die Funktion sie vorher (spurSichern).
 *
 * Laesst sich der Seed nicht loeschen und liegt er noch da, schreibt die
 * Funktion die Adresse zurueck, und der Tresor geht weiter. Sonst bleibt er
 * "nicht lesbar", auch wenn der Seed noch liegen kann: wenn das Nachsehen nach
 * dem Loeschen von Adresse oder Seed scheitert, wenn seitdem ein weiteres
 * Entfernen begann oder wenn noch ein Einrichten laeuft (es raeumt am Ende
 * selbst auf). Ein neuer Versuch loescht den Rest, ein neues Einrichten mit
 * der Phrase bringt den Tresor zurueck.
 *
 * Den Seed loescht die Funktion auch dann, wenn ihn zuletzt eine andere Wallet
 * eingerichtet hat (etwa eine per WalletConnect verbundene); diese richtet
 * ihren Tresor mit dessen Phrase neu ein. Den Merker eines offenen Sendens
 * (ausTresorSenden) loescht sie nicht: Er haelt nur eine Nonce, kein
 * Geheimnis, und richtet die Person die Wallet und ihren Tresor wieder ein,
 * zahlt das naechste Senden so nicht doppelt. Auch unter iOS, wo
 * expo-secure-store ein gescheitertes Loeschen nicht meldet, sieht sie bei den
 * drei Eintraegen im sicheren Speicher danach nach (seedEntfernen,
 * geraetLoeschen). Der Kontext ruft sie nach dem Loeschen der Wallet noch
 * einmal: Ein Einrichten, das zwischen den beiden Aufrufen begann,
 * hinterlaesst so nichts. Beim Trennen von WalletConnect ruft der Kontext die
 * Funktion nicht auf; Seed, Adresse und Spur bleiben dann, bis die Person den
 * Tresor auf seiner Seite entfernt.
 */
export async function tresorVergessen(wallet: string | null): Promise<void> {
  const marke = ++vergessen;
  entfernenLaeuft++;
  try {
    const w = String(wallet ?? '').trim().toLowerCase();
    const merk = ADRESSE_MERK + w;
    // Ist der Eintrag unlesbar, gibt es nichts zurueckzuschreiben.
    const adresse = w ? await geraetLesen(merk).catch(() => null) : null;
    if (adresse !== null) await spurSichern(w, adresse);
    if (w) await geraetLoeschen(merk);
    const fehler = await seedEntfernen();
    if (fehler) {
      if (adresse !== null && fehler.da && vergessen === marke && !einrichtenLaeuft) {
        await geraetSchreiben(merk, adresse).catch(() => {});
      }
      throw fehler.grund;
    }
    await geraetLoeschen(SEED_BIO_MERK);
    if (w) await eigeneAblage().loeschen(spurName(w));
  } finally {
    entfernenLaeuft--;
  }
}

/**
 * Traegt vor dem Loeschen der Adresse a ihren Hash in die Spur ein, wenn er
 * dort nicht steht. Wirft nie und wartet hoechstens SCHRITT_FRIST_MS
 * (geraetSolange): Eine Ablage, die nicht antwortet, haelt das Loeschen des
 * Seeds nicht auf. Kommt ihre Antwort danach, schreibt die Funktion nichts mehr:
 * Sonst bliebe eine Spur ohne Tresor stehen. Wirkt ein schon begonnenes
 * Schreiben erst dann, kann das doch geschehen (wie bei spurNachtragen).
 */
async function spurSichern(wallet: string, a: string): Promise<void> {
  if (!ADRESSE.test(a)) return;
  const name = spurName(wallet);
  let vorbei = false;
  await geraetSolange(ADRESSE_MERK + wallet, a, async () => {
    const ablage = eigeneAblage();
    if ((await ablage.lesen(name)) !== spurWert(a) && !vorbei) await ablage.schreiben(name, spurWert(a));
  }).catch(() => {});
  vorbei = true;
}

export interface TresorStand {
  /** Ab wann die Kette PQ-Ueberweisungen annimmt (0 = Knoten kennt sie nicht). */
  ab: number;
  nonce: string;
  guthaben: number;
}

/**
 * Stand einer Tresor-Adresse beim Knoten -- null bei Fehler. Nonce und
 * Guthaben muessen gueltig sein, sonst null: Mit einer geratenen Nonce
 * wuerde ausTresorSenden unterschreiben und das Merken eines offenen Sendens
 * ueberschreiben. Ein fehlendes ueberweisung_ab heisst 0 (Knoten ohne
 * Tresor-Ueberweisungen).
 */
export async function tresorStand(adresse: string, fetchFn: typeof fetch = mitFrist): Promise<TresorStand | null> {
  if (!ADRESSE.test(adresse)) return null;
  try {
    const r = await fetchFn(`${API_BASE}/pq/stand?adresse=${adresse}`);
    if (!r.ok) return null;
    const j: any = await jsonMitFristAus(r);
    const ab = typeof j?.ueberweisung_ab === 'number' && Number.isSafeInteger(j.ueberweisung_ab) && j.ueberweisung_ab > 0 ? j.ueberweisung_ab : 0;
    if (typeof j?.nonce !== 'string' || !NONCE.test(j.nonce)) return null;
    if (typeof j?.guthaben !== 'number' || !Number.isFinite(j.guthaben) || j.guthaben < 0) return null;
    return { ab, nonce: j.nonce, guthaben: j.guthaben };
  } catch {
    return null;
  }
}

/** Ein Senden ohne sichere Antwort: mit dieser Nonce eingereicht, gebucht oder nicht. */
interface Offen {
  nonce: string;
}

/** Gemerktes offenes Senden aus dem Speicher: null = keins, 'kaputt' = kein gueltiger Eintrag. */
function offenAus(roh: string | null): Offen | null | 'kaputt' {
  if (roh === null) return null;
  try {
    const o = JSON.parse(roh);
    return typeof o?.nonce === 'string' && NONCE.test(o.nonce) ? { nonce: o.nonce } : 'kaputt';
  } catch {
    return 'kaputt';
  }
}

/**
 * erledigt() eines Ergebnisses: loescht das gemerkte offene Senden von `von`,
 * wenn `gehoert` den Eintrag als den erkennt, zu dem das Ergebnis gehoert.
 * Jeder andere Eintrag gehoert zu einem spaeteren Senden und bleibt. Wirft
 * nie: Scheitert der Speicher, bleibt der Eintrag, und das naechste Senden
 * meldet wieder 'offen_gebucht' oder 'offen_unklar' oder unterschreibt mit
 * derselben Nonce; doppelt gezahlt wird so nicht.
 */
function erledigtFuer(von: string, gehoert: (roh: string) => boolean): () => Promise<void> {
  return async () => {
    try {
      const roh = await geraetLesen(OFFEN_MERK + von);
      if (roh !== null && gehoert(roh)) await geraetLoeschen(OFFEN_MERK + von);
    } catch {
      // Der Eintrag bleibt (oben).
    }
  };
}

/** Fuer erledigtFuer: der Eintrag mit der Nonce `nonce`. */
function mitNonce(nonce: string): (roh: string) => boolean {
  return (roh) => {
    const offen = offenAus(roh);
    return offen !== null && offen !== 'kaputt' && offen.nonce === nonce;
  };
}

export interface TresorErgebnis {
  ok: boolean;
  /** Bei ok und bei 'unklar': der tx_hash, unter dem die Kette sie fuehrt. */
  txHash?: string;
  /**
   * Warum nicht. 'unklar': eingereicht, aber ohne sichere Antwort -- die
   * Ueberweisung kann gebucht sein. 'abgelehnt': eingereicht, und der Knoten
   * hat sie abgelehnt (sein Text in grund). Jede andere Meldung heisst: diese
   * Ueberweisung ist nicht eingereicht ('zeit': die Frist des Aufrufers war
   * vor dem Einreichen um; 'abgebrochen': kein Zugriff auf den Schluessel;
   * 'kein_tresor': der Schluessel des angezeigten Tresors liegt nicht auf
   * diesem Geraet; 'offen_gebucht': seit einem Senden ohne bestaetigte
   * Buchung ist eine Ueberweisung mit dessen Nonce gebucht; welche der
   * Ueberweisungen mit dieser Nonce, weiss die App nicht sicher, darum ohne
   * txHash; 'offen_unklar': ein solches Senden ist gemerkt, aber seine Nonce
   * ist nicht lesbar, es kann also gebucht sein; 'speicher': der sichere
   * Speicher fuer das offene Senden ist nicht les- oder schreibbar; sonst
   * ein Fehler vor dem Einreichen).
   */
  meldung?: string;
  /**
   * Nur bei 'abgelehnt': der Fehlertext des Knotens, hoechstens 200 Zeichen.
   * Er steht nie in meldung, damit ihn niemand fuer eine Meldung der App
   * haelt.
   */
  grund?: string;
  /**
   * Nur bei ok, 'offen_gebucht' und 'offen_unklar': loescht das gemerkte
   * offene Senden. Der Aufrufer ruft es erst, wenn die Person das Ergebnis
   * sieht. Ruft er es nicht (das Ergebnis kam zu spaet, oder die Seite ist
   * zu), bleibt der Eintrag, und das naechste Senden meldet 'offen_gebucht'
   * oder 'offen_unklar', statt ein zweites Mal zu zahlen. Wirft nie.
   */
  erledigt?: () => Promise<void>;
}

/**
 * Aus dem Tresor senden: Nonce holen, mit dem ML-DSA-Schluessel
 * unterschreiben, einreichen.
 *
 * von: die Tresor-Adresse, die die App fuer diese Wallet zeigt. Der Seed im
 * sicheren Speicher gilt fuer das ganze Geraet, die Tresor-Adresse je Wallet
 * (tresorEinrichten): Richtet eine andere Wallet auf diesem Geraet ihren
 * Tresor ein, ersetzt ihr Seed den bisherigen. Ergibt der Seed eine andere
 * Adresse als von, sendet die Funktion nicht ('kein_tresor'), bevor sie den
 * Merker des offenen Sendens liest, die Nonce holt oder unterschreibt.
 *
 * bis: Zeitpunkt (ms wie Date.now), nach dem nichts mehr eingereicht wird --
 * so bucht ein Senden, das der Aufrufer schon als gescheitert gemeldet hat,
 * nicht spaeter doch noch. seed, fetchFn und jetzt nur fuer Tests von aussen.
 *
 * Kein doppeltes Zahlen nach "unklar": Vor dem Einreichen merkt sich die
 * Funktion die Nonce im sicheren Speicher (je Tresor-Adresse). Steht beim
 * naechsten Senden noch ein Eintrag und ist die Nonce der Kette seitdem
 * gestiegen, ist eine Ueberweisung mit dieser Nonce gebucht: Dann sendet die
 * Funktion nicht ('offen_gebucht'). Ist die Nonce gleich, unterschreibt sie
 * mit derselben Nonce; von beiden Ueberweisungen kann die Kette hoechstens
 * eine buchen. Ist die Nonce des Eintrags nicht lesbar, sendet sie nicht
 * ('offen_unklar'): Das fruehere Senden kann gebucht sein, und mit welcher
 * Nonce, weiss die App nicht. Ist der Speicher nicht lesbar oder nicht
 * schreibbar, sendet sie nicht ('speicher').
 *
 * Nach einer bestaetigten Buchung, bei 'offen_gebucht' und bei
 * 'offen_unklar' loescht die Funktion den Eintrag nicht selbst. Sie gibt
 * erledigt() mit, und der Aufrufer loescht ihn damit, sobald die Person das
 * Ergebnis sieht. Kommt das Ergebnis erst, nachdem die Seite "unklar"
 * gezeigt hat, oder ist die Seite dann zu, bleibt der Eintrag: Das naechste
 * Senden meldet wieder 'offen_gebucht' oder 'offen_unklar' und zahlt nicht
 * ein zweites Mal. Nach erledigt() von 'offen_gebucht' oder 'offen_unklar'
 * geht ein gewolltes erneutes Senden.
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
  let roh: string | null;
  try {
    roh = await geraetLesen(OFFEN_MERK + von);
  } catch {
    return { ok: false, meldung: 'speicher' };
  }
  const offen = offenAus(roh);
  if (offen === 'kaputt') {
    // Einen Eintrag gibt es nur nach einem Senden ohne bestaetigte Buchung,
    // auch wenn seine Nonce nicht lesbar ist: Dieses Senden kann gebucht
    // sein. Gesendet wird nicht; erledigt() loescht genau diesen Eintrag,
    // sobald die Person die Meldung sieht.
    return { ok: false, meldung: 'offen_unklar', erledigt: erledigtFuer(von, (r) => r === roh) };
  }
  const stand = await tresorStand(von, fetchFn);
  if (!stand) return { ok: false, meldung: 'netz' };
  if (offen && BigInt(stand.nonce) > BigInt(offen.nonce)) {
    return { ok: false, meldung: 'offen_gebucht', erledigt: erledigtFuer(von, mitNonce(offen.nonce)) };
  }
  const w = wei.toString();
  const text = tresorNachricht(von, ziel, w, stand.nonce);
  // Deterministisch (FIPS 204 erlaubt es): keine Zufallsquelle noetig.
  const sig = ml_dsa65.sign(ethers.toUtf8Bytes(text), secretKey, { extraEntropy: false });
  if (!ml_dsa65.verify(sig, ethers.toUtf8Bytes(text), publicKey)) return { ok: false, meldung: 'unterschrift' };
  const txHash = tresorTxHash(text);
  try {
    await geraetSchreiben(OFFEN_MERK + von, JSON.stringify({ nonce: stand.nonce }));
  } catch {
    return { ok: false, meldung: 'speicher' };
  }
  // Direkt vor dem Einreichen: Nach bis geht nichts mehr hinaus. Der Eintrag
  // bleibt dann stehen; beim naechsten Senden ist die Nonce gleich.
  if (opts.bis !== undefined && (opts.jetzt ?? Date.now)() > opts.bis) return { ok: false, meldung: 'zeit' };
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
  // Ohne lesbaren Koerper (Unsinn oder Frist) reicht der Statuscode.
  const j: any = await jsonMitFristAus(r);
  // Gebucht meldet der Knoten mit {"ok":true}. Den Eintrag loescht erst
  // erledigt(), wenn die Person das sieht. Ein 2xx ohne das ist nicht sicher
  // gebucht und nicht sicher abgelehnt; der Eintrag bleibt dann.
  if (r.ok && j?.ok === true) return { ok: true, txHash, erledigt: erledigtFuer(von, mitNonce(stand.nonce)) };
  if (r.ok) return { ok: false, meldung: 'unklar', txHash };
  // Abgelehnt. Der Eintrag bleibt trotzdem: Ein frueheres Senden mit
  // derselben Nonce kann noch offen sein, und ein Knoten, der an den Leiter
  // weiterleitet, kann einen Fehler melden, obwohl der Leiter gebucht hat.
  // Ist die Nonce beim naechsten Senden gleich, schadet der Eintrag nicht.
  // Der Text des Knotens geht in grund, nie in meldung: Schreibt der Knoten
  // etwa "offen_gebucht", ist das trotzdem nur seine Ablehnung.
  const t = typeof j?.error === 'string' ? knotenText(j.error) : `HTTP ${r.status}`;
  return { ok: false, meldung: 'abgelehnt', grund: t };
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

/** Der Unterzeichner des Tresors dieser Wallet: tresorUnterzeichner mit der
 *  Tresor-Adresse, die das Geraet fuer die Wallet gemerkt hat (tresorAdresse).
 *  null, wenn fuer die Wallet kein Tresor gemerkt ist oder das Lesen scheitert
 *  (dann fragt die Funktion den Seed gar nicht erst ab), und wenn der Seed auf
 *  dem Geraet zum Tresor einer anderen Wallet gehoert. */
export async function tresorUnterzeichnerFuer(wallet: string): Promise<TresorUnterzeichner | null> {
  return tresorUnterzeichner(await tresorAdresse(wallet));
}
