import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { ethers } from 'ethers';
import { requestProof, postRegister, checkRegistrationByBioHash, getStatus } from './api';
import { pruefeNetz, signierenErlaubt } from '@/src/api/netz';
import {
  registerV8Frist,
  registerV8Nachricht,
  registerV8Signatur,
  registerV8TypedData,
  registerVertrag,
} from '@/src/domain/registerV8';
import { V7_CONTRACT } from './config';
import { ensureDeviceAuthentication } from './geraetesperre';
import { geraetLesen, geraetLoeschen, geraetSchreiben } from './geraetSpeicher';
import { signierChainId } from './ketteLive';
import { fehlerMeldung } from './quantenS';
import { withTimeout, type AequitasSigner } from './signer';

// 120 s: schliesst ggf. einen Netzwechsel in der Wallet ein (signer.ts, walletWechseln).
const SIGN_TIMEOUT_MS = 120_000;

const DEVICE_SECRET_KEY = 'aequitas_device_identity_v1';
// Merker (ueber geraetSpeicher): "1" = das Geraetegeheimnis liegt mit
// Biometrie-Pflicht (ensureDeviceSecret).
const DEVICE_SECRET_BIO_MERK = 'aequitas_device_identity_bio_v1';
const IDENTITAET_FRAGE = 'Bestätige deine Identität für Aequitas';

// Same finite field as the Groth16 circuit (BN254 scalar field) — must match
// the proof server's expectations for bio/salt inputs.
const FIELD_SIZE = BigInt(
  '21888242871839275222246405745257275088548364400416034343698204186575808495617'
);

/**
 * Deterministic device-bound hash, same algorithm as the existing
 * AequitasBio app's deriveBioHash: no raw biometric data is ever produced or
 * transmitted, only a stable hash of a hardware-gated device secret.
 */
function deriveBioHash(input: string): bigint {
  let h = 0n;
  const len = Math.min(input.length, 512);
  for (let i = 0; i < len; i++) {
    h = (h * 256n + BigInt(input.charCodeAt(i))) % FIELD_SIZE;
  }
  return h;
}

/**
 * Das Geraetegeheimnis, aus dem getDeviceIdentity bio und salt ableitet.
 *
 * Ob der sichere Speicher beim Lesen fragt, haengt nur daran, wie der Eintrag
 * abgelegt wurde, nicht an requireAuthentication beim Lesen: iOS sucht zuerst
 * einen Eintrag ohne Biometrie-Pflicht und gibt ihn ohne Frage heraus,
 * Android liest die Pflicht aus dem Eintrag (expo-secure-store 15). Darum
 * fragt die Funktion vorher die Geraetesperre ab (ensureDeviceAuthentication,
 * Biometrie oder Code), ausser das Geraet kann Biometrie und der Merker
 * DEVICE_SECRET_BIO_MERK ist genau "1"; dann liegt das Geheimnis mit Pflicht,
 * und der sichere Speicher fragt selbst. Fehlt der Merker, ist er unlesbar
 * oder hat einen anderen Wert, fragt sie ebenfalls vorher: etwa fuer ein
 * Geheimnis, das ohne Biometrie abgelegt wurde, bevor die Person Biometrie
 * einrichtete, und fuer eines aus einer Version vor dem Merker (mit
 * Biometrie-Pflicht fragt das Geraet dann zweimal). Bricht die Person ab oder
 * scheitert die Abfrage, wirft die Funktion; sie liest nichts und legt kein
 * neues Geheimnis an. Ohne jede Bildschirmsperre gibt es nichts abzufragen
 * (ensureDeviceAuthentication).
 *
 * Ergibt das Lesen kein Geheimnis, obwohl der Merker DEVICE_SECRET_BIO_MERK
 * steht (mit jedem Wert), wirft sie GEHEIMNIS_WEG und legt nichts an, ausser
 * der Aufrufer verlangt es (neuAnlegen genau true, nach einer Rueckfrage bei
 * der Person). Dann lag das Geheimnis mit Biometrie-Pflicht, und das Geraet
 * hat es ungueltig gemacht, etwa nach einer Aenderung der Biometrie (das
 * Lesen gibt dann nichts zurueck; belegt fuer Android, unter iOS ungeprueft),
 * oder es wurde geloescht. Wirft das Lesen statt dessen, geht der Fehler nach
 * oben, und die Funktion legt nichts an, auch nicht mit neuAnlegen. Ein neues
 * Geheimnis gaebe dem Geraet still eine neue Identitaet. Laesst sich der
 * Merker hier nicht lesen, wirft sie ebenfalls und legt nichts an. Mit
 * neuAnlegen fragt sie vor dem Anlegen die Geraetesperre ab, wenn das nicht
 * schon vor dem Lesen geschah: Das Lesen eines ungueltig gewordenen Eintrags
 * fragt nichts. Fuer ein Geheimnis aus einer Version vor dem Merker laesst
 * sich das nicht erkennen; fehlt es, legt sie wie bisher ein neues an.
 *
 * Gibt es kein Geheimnis und keinen Merker (oder verlangt der Aufrufer es),
 * legt sie eines an: Erst loescht sie den Merker, dann einen moeglichen Rest
 * des Eintrags, und liest nach (geheimnisLoeschen).
 * Dann schreibt sie das neue Geheimnis, mit Biometrie-Pflicht, wenn das
 * Geraet Biometrie kann, und nur dann setzt sie danach den Merker. Scheitert
 * ein Loeschen, wirft sie und schreibt nichts. Scheitert das Ablegen (etwa
 * wenn die Person unter Android die Biometrie abbricht), wirft sie; dann ist
 * kein Geheimnis zu lesen und kein Merker gesetzt, und der naechste Aufruf
 * legt ein neues an. Verloren geht dabei kein lesbares Geheimnis: Angelegt
 * wird nur, wenn das Lesen keines ergab. Scheitert nur das Setzen des
 * Merkers, fehlt er, und das naechste Lesen fragt vorher die Geraetesperre ab.
 */
async function ensureDeviceSecret(neuAnlegen: boolean): Promise<string> {
  const kannBio = SecureStore.canUseBiometricAuthentication();
  const speicherFragt = kannBio && (await geheimnisMitBiometrie());
  if (!speicherFragt) await ensureDeviceAuthentication(IDENTITAET_FRAGE);
  const opts: SecureStore.SecureStoreOptions = {
    requireAuthentication: kannBio,
    authenticationPrompt: IDENTITAET_FRAGE,
  };
  const vorhanden = await SecureStore.getItemAsync(DEVICE_SECRET_KEY, opts);
  if (vorhanden) return vorhanden;
  if (!neuAnlegen && (await geraetLesen(DEVICE_SECRET_BIO_MERK)) !== null) throw new GeheimnisWegFehler();
  // Das Lesen eines ungueltig gewordenen Eintrags fragt nichts; vor dem
  // Anlegen ist die Geraetesperre also immer abgefragt.
  if (speicherFragt) await ensureDeviceAuthentication(IDENTITAET_FRAGE);
  const bytes = await Crypto.getRandomBytesAsync(32);
  const secret = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  await geraetLoeschen(DEVICE_SECRET_BIO_MERK);
  await geheimnisLoeschen();
  await SecureStore.setItemAsync(DEVICE_SECRET_KEY, secret, {
    ...opts,
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  if (kannBio) await geraetSchreiben(DEVICE_SECRET_BIO_MERK, '1');
  return secret;
}

/**
 * Meldung von getDeviceIdentity, wenn das Geraetegeheimnis mit Biometrie-Pflicht
 * lag und sich nicht mehr lesen laesst (ensureDeviceSecret). Die Seite
 * Identitaet zeigt dann eine Rueckfrage, bevor sie ein neues anlegen laesst.
 */
export const GEHEIMNIS_WEG = 'Geraetegeheimnis nicht mehr lesbar (etwa nach einer Aenderung der Biometrie)';

/** Eigene Klasse, damit die Seite diesen Fehler nicht am Text erkennt: Text eines Knotens darf die Rueckfrage nie ausloesen. */
export class GeheimnisWegFehler extends Error {
  constructor() {
    super(GEHEIMNIS_WEG);
  }
}

/** true nur, wenn der Merker DEVICE_SECRET_BIO_MERK genau "1" ist; false auch,
 *  wenn er sich nicht lesen laesst. */
async function geheimnisMitBiometrie(): Promise<boolean> {
  try {
    return (await geraetLesen(DEVICE_SECRET_BIO_MERK)) === '1';
  } catch {
    return false;
  }
}

/**
 * Loescht das Geraetegeheimnis und liest danach nach, dass es weg ist; ist es
 * noch da, wirft die Funktion. Unter iOS meldet expo-secure-store einen
 * Fehler beim Loeschen sonst nicht (unter Android wirft schon das Loeschen).
 * Nach einem gelungenen Loeschen ist kein Eintrag mehr da, und das Nachlesen
 * fragt nichts ab. Ist ein Eintrag mit Biometrie-Pflicht geblieben, fragt das
 * Geraet beim Nachlesen; die Funktion wirft dann in jedem Fall.
 */
async function geheimnisLoeschen(): Promise<void> {
  await SecureStore.deleteItemAsync(DEVICE_SECRET_KEY);
  if ((await SecureStore.getItemAsync(DEVICE_SECRET_KEY)) !== null) {
    throw new Error('Schluesselbund: Geraetegeheimnis nicht geloescht');
  }
}

export interface DeviceIdentity {
  bio: string;
  salt: string;
}

// Aufrufe von getDeviceIdentity laufen nacheinander, nie verschraenkt (etwa
// bei einem doppelten Tipp auf den Nachweis). Sonst saehen zwei Aufrufe
// zugleich kein Geheimnis, beide legten eines an, und der erste gaebe eine
// Identitaet zurueck, deren Geheimnis der zweite schon ersetzt hat. Jeder
// Aufruf fragt selbst ab, wie ensureDeviceSecret es beschreibt. Wirft ein
// Aufruf, laeuft der naechste trotzdem. Jeder Schritt endet: Die Aufrufe von
// expo-secure-store und expo-local-authentication enden mit einem Ergebnis
// oder einem Fehler, eine Abfrage, sobald die Person antwortet oder das System
// sie abbricht.
let reihe: Promise<unknown> = Promise.resolve();
function nacheinander<T>(schritt: () => Promise<T>): Promise<T> {
  const ergebnis = reihe.then(schritt);
  reihe = ergebnis.catch(() => undefined);
  return ergebnis;
}

/**
 * Die Identitaet dieses Geraets (bio und salt) aus dem Geraetegeheimnis.
 * Ein neues Geheimnis anstelle eines nicht mehr lesbaren legt sie nur mit
 * { neuAnlegen: true } an (GEHEIMNIS_WEG, ensureDeviceSecret); jeder andere
 * Wert, auch ein versehentlich durchgereichtes Ereignis, zaehlt nicht.
 */
export async function getDeviceIdentity(optionen?: { neuAnlegen?: boolean }): Promise<DeviceIdentity> {
  const neuAnlegen = optionen?.neuAnlegen === true;
  const secret = await nacheinander(() => ensureDeviceSecret(neuAnlegen));
  const bio = deriveBioHash(secret);
  // Deterministic per-device blinding factor — same derivation the existing
  // 2-factor prototype (AequitasAndroid2) used, kept for compatibility with
  // the proof server's {bio, salt} input contract.
  const salt = (bio * 7n + 12345n) % FIELD_SIZE;
  return { bio: bio.toString(), salt: salt.toString() };
}

export async function checkAlreadyRegistered(bioHash: string) {
  return checkRegistrationByBioHash(bioHash);
}

/**
 * Builds a DeviceIdentity from a bio_hash that did NOT come from
 * getDeviceIdentity()'s device-secret derivation -- specifically, the
 * biometric proof-of-personhood coordinator's bio_hash (see
 * biometric-capture.tsx / lib/biometricIdentity.ts). Same salt formula as
 * getDeviceIdentity() for consistency; the salt only needs to be a stable
 * blinding factor for the commitment, not itself secret or regenerable.
 */
export function identityFromBioHash(bioHash: string): DeviceIdentity {
  const bio = BigInt(bioHash) % FIELD_SIZE;
  const salt = (bio * 7n + 12345n) % FIELD_SIZE;
  return { bio: bio.toString(), salt: salt.toString() };
}

/**
 * Generates the Groth16 proof, signs the registration message, and submits
 * it — mirrors aequitas-dapp.html's doRegister exactly (see that file's own
 * 2026-07-03 security-audit comment: registerWithSig is the only real,
 * working registration path), except the wallet used to sign is our own
 * in-app signer instead of MetaMask.
 *
 * FIX (Monster Audit follow-up, 2026-07-12, P1): trade.tsx's 4 signing call
 * sites are all wrapped in withTimeout (see lib/signer.ts's own comment on
 * why — a WalletConnect relay that doesn't recover after a background/
 * foreground cycle can hang signMessage() forever with zero feedback) but
 * this one, a brand-new user's very first action, wasn't. timeoutMessage is
 * a parameter rather than a hardcoded string because this module has no
 * useLanguage()/t() access — the caller (identity.tsx) passes the localized
 * text through.
 */
// Wie oft und wie lange /api/status vor einer Registrierung erneut gefragt
// wird. Ein Knoten, der gerade neu gestartet ist, antwortet einige Sekunden
// lang mit einem Notstand ohne vollstaendige Angaben (status_ohne_sperre.go,
// stand_veraltet). Fest begrenzt: hoechstens VORPRUEFUNG_VERSUCHE Abfragen,
// zusammen gut 7 s Wartezeit.
export const VORPRUEFUNG_VERSUCHE = 4;
const VORPRUEFUNG_PAUSE_MS = [1000, 2000, 4000];

const schlafen = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let vorpruefungWarte: (ms: number) => Promise<void> = schlafen;

/** Nur fuer Tests: die Pausen zwischen den Abfragen ersetzen. */
export function _setVorpruefungWarteForTest(f: ((ms: number) => Promise<void>) | null) {
  vorpruefungWarte = f ?? schlafen;
}

/**
 * Klaert VOR jeder Aufnahme und jeder Unterschrift, ob registriert werden
 * kann: welcher Vertrag gilt und ob das Netz bestaetigt ist.
 *
 * DER FALL (01.10.2026, am Geraet): Gesicht aufgenommen und eingeschrieben,
 * dann lieferte der frisch gestartete Knoten einen Status ohne Chain-ID, die
 * App brach mit "Netz nicht bestaetigt" ab -- und beim naechsten Versuch war
 * der Mensch ein Duplikat seiner selbst. Deshalb laeuft diese Pruefung jetzt
 * vor der Einschreibung (biometric-capture.tsx) und wird bei einer unklaren
 * Antwort einige Male wiederholt.
 *
 * Fail-closed: bleibt die Lage nach allen Versuchen unklar, wirft sie den
 * letzten Grund; es wird nichts unterschrieben und nichts eingeschrieben.
 */
export async function registrierungsVorpruefung(
  gespeicherteKennung: string | null = null,
  warte: (ms: number) => Promise<void> = vorpruefungWarte,
): Promise<{ vertrag: 'v7' | 'v8'; kennung: string | null }> {
  let grund: Error = new Error('Netz nicht bestätigt');
  for (let versuch = 0; versuch < VORPRUEFUNG_VERSUCHE; versuch++) {
    if (versuch > 0) await warte(VORPRUEFUNG_PAUSE_MS[Math.min(versuch - 1, VORPRUEFUNG_PAUSE_MS.length - 1)]);
    let status: unknown;
    try {
      status = await getStatus();
    } catch (e: any) {
      grund = new Error(`Knoten nicht erreichbar (${fehlerMeldung(e) || 'unbekannt'}) — Registrierung nicht unterschrieben`);
      continue;
    }
    const vertrag = registerVertrag(status);
    if (!vertrag) {
      grund = new Error('Der Knoten verlangt eine unbekannte Registrierung — bitte die App aktualisieren');
      continue;
    }
    const netz = pruefeNetz(status, gespeicherteKennung);
    if (!signierenErlaubt(netz)) {
      grund = new Error('Netz nicht bestätigt (andere Kette oder Neustart) — Registrierung nicht unterschrieben');
      // Ein bestaetigter Netzwechsel ist kein voruebergehender Zustand.
      if (netz.art === 'gewechselt') break;
      continue;
    }
    const kennung = netz.art === 'ok' || netz.art === 'erstmals' ? netz.kennung : null;
    if (vertrag === 'v8' && !kennung) {
      grund = new Error('Knoten liefert keine Netzkennung — V8-Registrierung nicht möglich');
      continue;
    }
    return { vertrag, kennung };
  }
  throw grund;
}

export async function proveAndRegister(
  signer: AequitasSigner,
  identity: DeviceIdentity,
  timeoutMessage: string = 'Timed out — no response from the wallet. Please try again.',
  // Forwarded verbatim to the proof server when the identity came from the
  // biometric coordinator. Absent for the device-secret flow, which has no
  // coordinator to attest for it.
  attestation?: { signature: string | null; issuedAt: number | null; grantClass?: string | null; grantClassSignature?: string | null },
  // Die zuletzt bestaetigte Netzkennung (NetzProvider). Weicht der Knoten
  // davon ab, wird nicht unterschrieben: eine V8-Unterschrift ist an das Netz
  // gebunden, und ein Neustart der Kette muss erst bestaetigt sein.
  gespeicherteKennung: string | null = null
) {
  const { vertrag, kennung } = await registrierungsVorpruefung(gespeicherteKennung);

  const proof = await requestProof({
    bio: identity.bio,
    salt: identity.salt,
    wallet: signer.address,
    bioAttestation: attestation?.signature ?? undefined,
    bioAttestationIssuedAt: attestation?.issuedAt ?? undefined,
    grantClass: attestation?.grantClass ?? undefined,
    grantClassSignature: attestation?.grantClassSignature ?? undefined,
  });
  const { pA, pB, pC, pubSignals, zkNullifier, circuitVersion, bioHashKey } = proof;
  if (!zkNullifier) {
    throw new Error('Proof-Server hat keinen ZK-Nullifier zurückgegeben (Circuit v3 erforderlich) — bitte erneut versuchen');
  }
  // FIX (fresh Monster Audit 2026-07-13): register.go hard-requires
  // circuitVersion === 3. This used to fall back to `circuitVersion || 2`
  // when the field was missing/falsy and send that on to postRegister — 2
  // is not 3, so the backend would always reject it anyway, just later
  // (after the signMessage prompt below) and less clearly than catching it
  // here, mirroring the identical fix already made in explorer.js's
  // doRegister for the same reason.
  if (circuitVersion !== 3) {
    throw new Error(`Proof-Server hat Circuit v${circuitVersion ?? 'unbekannt'} zurückgegeben, aber v3 ist erforderlich — bitte erneut versuchen`);
  }

  const commitment = pubSignals[0];
  const nullifier = BigInt(zkNullifier).toString(16).padStart(64, '0');

  // Chain-ID erst JETZT, direkt vor der Unterschrift, live vom Knoten
  // (lib/ketteLive.ts): zwischen Vorpruefung und hier liegt der Beweis, und
  // rund um den Stichtag des Chain-ID-Wechsels kann sich die ID darin
  // aendern. Unklar -> wirft, es wird nichts unterschrieben. Zeitlich
  // begrenzt: signierChainId hat eine Gesamtgrenze (SIGNIER_CHAIN_ID_FRIST_MS)
  // ueber beide Abfragen samt Lesen der Antworten.
  const chainId = await signierChainId();

  let signature: string;
  let deadline: number | undefined;
  if (vertrag === 'v8') {
    // EIP-712 (src/domain/registerV8.ts). Der V8-Vertrag nimmt den
    // Nullifier nur aus pubSignals[1]; ein abweichender zkNullifier hiesse,
    // dass wir etwas anderes unterschreiben, als der Knoten registriert.
    if (!pubSignals[1] || BigInt(pubSignals[1]) !== BigInt(zkNullifier)) {
      throw new Error('Nullifier des Beweises passt nicht zu seinen öffentlichen Signalen — bitte erneut versuchen');
    }
    deadline = registerV8Frist();
    const nachricht = registerV8Nachricht(signer.address, pubSignals, deadline);
    const td = registerV8TypedData(kennung!, nachricht, chainId);
    const roh = await withTimeout(
      signer.signTypedData(td.domain, td.types, td.message as unknown as Record<string, unknown>),
      SIGN_TIMEOUT_MS,
      timeoutMessage,
    );
    // Pruefen, bevor es rausgeht: v angleichen, hohes s und fremder
    // Unterzeichner schliessen ab (dieselbe Pruefung wie am Knoten).
    signature = registerV8Signatur(kennung!, nachricht, roh, chainId);
  } else {
    // V7: block.chainid im Vertrag -- der Knoten prueft mit der ID, die
    // jetzt gilt (register.go, chainIDFuer(nowUnix())).
    const messageHash = ethers.solidityPackedKeccak256(
      ['uint256', 'address', 'string', 'uint256', 'bytes32'],
      [chainId, V7_CONTRACT, 'register', commitment, '0x' + nullifier]
    );
    signature = await withTimeout(signer.signMessage(messageHash), SIGN_TIMEOUT_MS, timeoutMessage);
  }

  return postRegister({
    wallet: signer.address,
    pA,
    pB,
    pC,
    pubSignals,
    signature,
    bioHash: identity.bio,
    bioHashKey: bioHashKey || '',
    nullifier,
    circuitVersion: circuitVersion || 2,
    zkNullifier,
    ...(deadline !== undefined ? { deadline } : {}),
  });
}
