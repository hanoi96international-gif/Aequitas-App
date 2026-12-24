// Phase 0 biometric proof-of-personhood client (face matching only since
// 2026-08-23 -- palm, fingertip, ear and the acoustic test were removed, see
// aequitas-biometric-beta). Talks to the COORDINATOR, never a validator
// directly -- going straight to one validator would bypass the quorum
// protection that architecture exists for (see quorum.py's docstring).
//
// This is entirely separate from identity.ts's existing device-secret bio
// derivation. It only becomes reachable when BIOMETRIC_ENABLED is set (see
// config.ts) -- unset in every build today, so this module has no effect
// on current behavior until deliberately turned on, and not before Phase 0
// accuracy validation + Phase 2 legal review are actually done.
import { formularFelder, type Altersangabe } from './altersregel';
import { fetchMitFrist, jsonMitFrist, FRIST_ALLE_DIENSTE_MS, FRIST_AUFNAHME_MS } from './frist';
import * as Crypto from 'expo-crypto';
// Legacy (function-based) API -- deleteAsync/idempotent isn't exposed by the
// new File/Directory class API this SDK version defaults `expo-file-system`
// to, see the cleanupCaptureFiles() comment below.
import * as FileSystem from 'expo-file-system/legacy';
import { geraetLesen, geraetLoeschen, geraetSchreiben, geraetUmziehen } from './geraetSpeicher';
import { ethers } from 'ethers';
import {
  attestierungAnhaengen, aufnahmeBindung, aufnahmeHashAus, AUFNAHME_BINDUNG_FORM, blockHash, dateiHashAus, DATEI_BLOCK,
  zwillingBindung,
} from './attestation';
import { COORDINATOR_BASE, COORDINATOR_FALLBACKS } from './config';
import type { AequitasSigner } from './signer';
import { fehlerMeldung, knotenText } from './quantenS';
import { istTresorUnterzeichner, type TresorUnterzeichner } from './tresor';
import { submitLivenessRenewal, submitProofOfLife, type LivenessRenewal, type ProofOfLife } from './api';
import { LEBENSNACHWEIS_FAELLIG_NACH_TAGE, type LebensnachweisKette } from './lebensnachweis';
import { bescheinigungAusAntwort, startNachricht as umzugStartNachricht, type UmzugBescheinigung } from './umzug';
import {
  istAnfrage,
  challengeAntwortLesen,
  startAntwortLesen,
  zwillingQrInhalt,
  zwillingRegisterMessage,
  zwillingZustimmungMessage,
  type ChallengeAntwort,
  type Farbe,
  type StartAntwort,
  type ZwillingQr,
  istGesichterZahl,
  type ZwillingSchritt,
} from './zwilling';

/**
 * Stufe 3.6 (Coordinator: pq_konto.py): die Wallet beweist, dass sie dem
 * Aufrufer gehoert -- mit EIP-191 (wallet_signature) oder, wenn das
 * Menschsein im Tresor liegt bzw. dorthin umzieht, mit ML-DSA-65
 * (pq_public_key + pq_signatur) ueber DIESELBE Nachricht. Genau eins.
 */
async function walletUnterschriftAnhaengen(
  form: FormData,
  signer: AequitasSigner | TresorUnterzeichner,
  text: string,
): Promise<void> {
  if (istTresorUnterzeichner(signer)) {
    const s = signer.unterschreibe(text);
    if (!s) throw new Error('Tresor-Unterschrift gescheitert');
    form.append('pq_public_key', s.pub);
    form.append('pq_signatur', s.sig);
    return;
  }
  form.append('wallet_signature', await signer.signMessage(text));
}

// ---------------------------------------------------------------------------
// Which coordinator. COORDINATOR_BASE first, then COORDINATOR_FALLBACKS in
// order; the first one whose /health answers wins and STAYS the choice for
// the next few minutes. Sticky on purpose: a /challenge nonce lives only in
// the memory of the coordinator that issued it (coordinator/app/main.py,
// _pending_challenges), so /challenge and the /register or /nachziehen that
// follows must reach the same instance. /nachziehen even requires the nonce
// (it is part of the ownership signature) -- a silent switch mid-flow would
// fail every attempt with nonce_ungueltig.
// ---------------------------------------------------------------------------
const COORDINATOR_STICKY_MS = 5 * 60 * 1000;
const COORDINATOR_PROBE_MS = 6000;
let activeCoordinator: { base: string; since: number } | null = null;

// Welcher Coordinator den aktuellen Challenge-Nonce ausgestellt hat.
//
// Die Klebrigkeit oben reicht dafuer NICHT, und zwar knapp: der Nonce lebt
// beim Coordinator 5 Minuten (_CHALLENGE_TTL_SECONDS), die Klebrigkeit hier
// ebenfalls 5 Minuten -- aber die App-Uhr startet SCHON BEIM AUSSUCHEN des
// Coordinators, also einen Netzumlauf VOR der Ausstellung. Sie laeuft damit
// immer zuerst ab. Danach sucht coordinatorBase() neu, und wenn beim
// Ausstellen der erste Coordinator gerade nicht gesund war (der Nonce also
// beim zweiten liegt), er inzwischen aber wieder antwortet, geht die
// Aufnahme an den ersten -- der diesen Nonce nie gesehen hat.
//
// Der Mensch hat dann die Gesichtsaufnahme hinter sich und bekommt
// nonce_ungueltig. Also wird nicht an eine Uhr gebunden, sondern an den
// Nonce selbst: die Aufnahme geht dorthin, wo ihr Nonce herkommt. Ist er
// dort abgelaufen, scheitert es aus dem richtigen Grund und mit der
// richtigen Meldung -- nicht daran, dass wir an die falsche Tuer geklopft
// haben.
//
// Nicht nur der letzte: ueberschneiden sich zwei Anforderungen (Doppeltipp,
// eine spaete Antwort waehrend der Aufnahme), haelt die Aufnahme noch den
// ersten Nonce, waehrend der zweite schon eingetragen ist. Darum die letzten
// CHALLENGE_KNOTEN_MAX, fest begrenzt -- aelter als das ist der Nonce beim
// Coordinator ohnehin laengst verfallen.
const CHALLENGE_KNOTEN_MAX = 4;
let challengeKnoten: { base: string; nonce: string }[] = [];

/** Der Coordinator, der diesen Nonce ausgestellt hat. Eine Aufnahme ohne
 * Challenge ist an nichts gebunden und nimmt die normale Auswahl.
 *
 * Kennt die App den Aussteller eines Nonce NICHT, wird abgebrochen, bevor
 * ein Bild das Geraet verlaesst -- nicht umgeleitet. Ein anderer Coordinator
 * kennt diesen Nonce nicht; er bekaeme die Gesichtsbilder trotzdem und
 * koennte nur nonce_ungueltig antworten (Pruefung #29, L-4). Die Meldung
 * ist dieselbe wie ohne Nonce: neu versuchen. */
async function basisFuerNonce(nonce: string | undefined | null): Promise<string> {
  if (!nonce) return coordinatorBase();
  const knoten = challengeKnoten.find((k) => k.nonce === nonce);
  if (knoten) return knoten.base;
  throw new NachziehenNeedsChallenge();
}

/** Tests only. */
export function _challengeKnotenFuerTest(): { base: string; nonce: string } | null {
  return challengeKnoten[challengeKnoten.length - 1] ?? null;
}

// WER HAT ABGEWIESEN? Der Widerspruchsvorgang (Art. 22 Abs. 3 DSGVO) liegt nur
// in der Datenbank des Coordinators, der die Abweisung ausgesprochen hat --
// dieselbe Fehlerklasse wie beim Nonce oben. Gemerkt je Kennung, damit der
// Widerspruch zuerst dorthin geht. Nach einem App-Neustart ist die Erinnerung
// weg; dann probiert widerspruchEinlegen() alle durch (sicher, weil die
// Kennung zufaellig ist und ein falscher Coordinator "unbekannt" sagt).
const abweisungsKnoten = new Map<string, string>();

function merkeAbweisung(kennung: string | null | undefined, base: string): void {
  if (kennung) abweisungsKnoten.set(kennung, base);
}

export interface WiderspruchResult {
  // aufgenommen      -- ein Mensch wird den Fall pruefen
  // unbekannt        -- kein Coordinator kennt die Kennung (abgelaufen,
  //                     schon entschieden, oder vertippt)
  // nicht_erreichbar -- keiner kannte sie, aber mindestens einer war nicht
  //                     erreichbar: vielleicht genau der richtige. Spaeter
  //                     nochmal -- NICHT dasselbe wie "unbekannt".
  status: 'aufgenommen' | 'unbekannt' | 'nicht_erreichbar';
  // Nur bei aufgenommen: bis wann (Unix-Sekunden) ein Mensch antwortet.
  antwortBis?: number;
}

/** Legt Widerspruch gegen eine automatische Abweisung ein.
 *
 * Bewusst OHNE Freitext: was ein Mensch zu seinem Fall schreibt, gehoert in
 * einen Kanal, den der pruefende Mensch privat lesen kann (E-Mail aus dem
 * Impressum, mit der Kennung). Die Werkzeuge, die auf die Box schauen, laufen
 * in einem oeffentlichen Repository -- ein Standpunkt, den dort jemand
 * ausliest, stuende in einem oeffentlichen Log. */
export async function widerspruchEinlegen(kennung: string): Promise<WiderspruchResult> {
  const k = (kennung ?? '').trim();
  if (!k) return { status: 'unbekannt' };
  const gemerkt = abweisungsKnoten.get(k);
  const reihe = [...(gemerkt ? [gemerkt] : []), ...coordinatorCandidates()]
    .filter((b, i, alle) => alle.indexOf(b) === i);
  let einerFehlte = false;
  for (const base of reihe) {
    try {
      const resp = await fetchMitFrist(`${base}/widerspruch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kennung: k, standpunkt: '' }),
      });
      if (!resp.ok) { einerFehlte = true; continue; }
      const body = await resp.json();
      if (body?.status === 'aufgenommen') {
        // Bis wann ein Mensch antwortet (coordinator widerspruch.py,
        // antwort_bis) -- fehlt bei aelteren Coordinatoren.
        const bis = typeof body?.antwort_bis === 'number' && body.antwort_bis > 0 ? body.antwort_bis : undefined;
        return bis ? { status: 'aufgenommen', antwortBis: bis } : { status: 'aufgenommen' };
      }
    } catch {
      einerFehlte = true;
    }
  }
  return { status: einerFehlte ? 'nicht_erreichbar' : 'unbekannt' };
}

/** Pure, so it can be tested without touching process.env: babel-preset-expo
 * inlines EXPO_PUBLIC_* at transform time, so a test that sets or deletes
 * those variables at runtime tests nothing (that is how the CI build of
 * 2026-09-13 failed while the same test passed locally with no env). */
export function coordinatorCandidatesFrom(base: string | undefined, fallbacks: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [base, ...fallbacks]) {
    const b = (raw ?? '').trim().replace(/\/+$/, '');
    if (b && !seen.has(b)) {
      seen.add(b);
      out.push(b);
    }
  }
  return out;
}

// Tests only: EXPO_PUBLIC_* wird zur Bauzeit eingebacken, ein Test kann die
// Kandidaten also nicht ueber process.env steuern -- dieselbe Naht wie in
// lib/api.ts (_setApiCandidatesForTest).
let coordinatorCandidateOverride: string[] | null = null;

/** Tests only. */
export function _setCoordinatorCandidatesForTest(list: string[] | null): void {
  coordinatorCandidateOverride = list;
  activeCoordinator = null;
  challengeKnoten = [];
}

/** Tests only: laesst die Klebrigkeit ablaufen, ohne die Uhr zu stellen. */
export function _verwirfCoordinatorKlebrigkeitFuerTest(): void {
  activeCoordinator = null;
}

export function coordinatorCandidates(): string[] {
  if (coordinatorCandidateOverride) return coordinatorCandidateOverride;
  return coordinatorCandidatesFrom(COORDINATOR_BASE, COORDINATOR_FALLBACKS);
}

async function healthy(base: string): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), COORDINATOR_PROBE_MS);
  try {
    const resp = await fetch(`${base}/health`, { signal: ctrl.signal });
    return resp.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The coordinator to talk to for this flow. Throws only when none is
 * configured; when none ANSWERS it returns the first configured one, so the
 * actual request produces the real network error instead of a made-up one. */
export async function coordinatorBase(opts: { fresh?: boolean } = {}): Promise<string> {
  const candidates = coordinatorCandidates();
  if (candidates.length === 0) {
    throw new Error('Biometric coordinator not configured (EXPO_PUBLIC_COORDINATOR_BASE unset)');
  }
  if (candidates.length === 1) return candidates[0];
  if (!opts.fresh && activeCoordinator && Date.now() - activeCoordinator.since < COORDINATOR_STICKY_MS) {
    return activeCoordinator.base;
  }
  for (const base of candidates) {
    if (await healthy(base)) {
      activeCoordinator = { base, since: Date.now() };
      return base;
    }
  }
  activeCoordinator = null;
  return candidates[0];
}

// Matches aequitas-biometric-beta/docs/einwilligung-entwurf.md -- bump if
// that text changes, so consent records stay tied to the exact version
// someone agreed to.
// Erhoeht am 25.08.2026: v1 zeigte auf einen Entwurf, der ein Foto der
// Handflaeche ankuendigte (seit 23.08. nicht mehr erfasst) und behauptete,
// es werde noch kein Bonus ausgezahlt (wird er). Siehe
// aequitas-biometric-beta/docs/dsgvo/09_EINWILLIGUNG.md.
// Erhoeht am 03.10.2026 auf v3: der Text nennt die Altersabfrage und die
// Altersschaetzung aus dem Gesicht. Coordinator und Vergleichsdienste nehmen
// v2 nur noch an, solange die Altersschaetzung beobachtet wird -- und
// schaetzen dann nicht (einwilligung.py dort).
// Erhoeht am 21.10.2026 auf v4: der Text nennt zusaetzlich den jaehrlichen
// Lebensnachweis und das Auffrischen der Vorlage (die erste Vorlage bleibt
// als Anker; eine aufgefrischte ersetzt nur die vorige aufgefrischte; eine
// grobe Altersspanne wird verschluesselt dazu gespeichert). Der Coordinator
// nimmt v3 weiter an (VORGAENGER_CONSENT_VERSIONEN). Die Einwilligung wird
// vor JEDER Aufnahme neu eingeholt (biometric-capture.tsx, Schritt
// 'consent') -- wer v3 zugestimmt hat, sieht vor dem ersten Lebensnachweis
// also den v4-Text und sendet danach v4.
// Coordinator UND Vergleichsdienste nehmen v4 als geltende Fassung an
// (aequitas-biometric-beta dd8ac58, matching-service/app/config.py), v3
// weiter als Vorgaenger.
export const CONSENT_VERSION = 'einwilligung-v4-2026-10-21';

const DEVICE_ID_KEY = 'aequitas_biometric_device_id_v1';

export async function getOrCreateDeviceId(): Promise<string> {
  let id = await geraetLesen(DEVICE_ID_KEY);
  if (!id) {
    id = Crypto.randomUUID();
    await geraetSchreiben(DEVICE_ID_KEY, id);
  }
  return id;
}

/** Matches matching-service/app/imu_motion.py's own expected shape --
 * `t` is milliseconds elapsed since the face_burst recording started;
 * rotationRate is whatever unit the native sensor reports (expo-sensors'
 * Gyroscope gives rad/s, capture-web's DeviceMotionEvent gives deg/s) --
 * the server only ever correlates this against itself within one request,
 * never against an absolute threshold, so the unit doesn't need to match
 * across platforms. */
export interface ImuSample {
  t: number;
  rotationRate?: { alpha: number; beta: number; gamma: number } | null;
  acceleration?: { x: number; y: number; z: number } | null;
}

/** The face, and nothing else.
 *
 *  palm, fingertip and ear are gone from this type, not merely unused. Each was
 *  a WEAK modality, and match_policy requires TWO weak modalities to agree
 *  before they count for anything — while every weak modality ships disabled
 *  (PALM/FINGERTIP_VEIN/EAR/SCLERA/PERIOCULAR_PARTICIPATES_IN_MATCH all default
 *  to false). None of them could reach that bar alone or together, so none could
 *  affect a duplicate decision at all. They were nevertheless demanded from
 *  every person and stored as GDPR Art. 9 biometric data for a purpose they
 *  cannot serve.
 *
 *  The acoustic chirp went with them: the matching service's acoustic
 *  liveness check decides nothing, it only reports its result, so it too
 *  asked a person for a recording that changed nothing. No setting makes it
 *  decide: the service refuses to start while REQUIRE_ACOUSTIC_LIVENESS is
 *  set to anything but empty or false.
 *
 *  Removing the FIELDS rather than just the capture steps is deliberate. An
 *  optional field that nothing fills is an invitation to fill it again later,
 *  and the reason it must not be filled lives here, not in the screen. */
/** Die Bildserie, die mit einer Gesichtsaufnahme hochgeht: das Video, sonst
 *  die Einzelbilder. Ohne beides `null` -- dann wird nicht hochgeladen.
 *
 *  Vorfall 21.10.2026: Der Aufnahme-Bildschirm las das Video aus einem
 *  React-State, der im selben Durchlauf gesetzt wurde und daher noch leer
 *  war. Seit August ging so KEINE Aufnahme mit Bildserie an den Coordinator;
 *  seit der Vergleichsdienst mindestens 10 Bilder verlangt (29.09.), endete
 *  jeder Versuch mit liveness_failed -- und jeder verbrauchte einen Platz der
 *  Tagesgrenze. Ohne Bildserie zu senden, kann nur scheitern; also gar nicht. */
export function bildserieFuerUpload(
  videoUri: string | null | undefined,
  einzelbilder: readonly string[]
): Pick<BiometricCapture, 'faceBurstUris' | 'faceBurstVideoUri'> | null {
  if (videoUri) return { faceBurstUris: [...einzelbilder], faceBurstVideoUri: videoUri };
  if (einzelbilder.length > 0) return { faceBurstUris: [...einzelbilder] };
  return null;
}

export interface BiometricCapture {
  faceUri: string;
  faceBurstUris: string[];
  /** Die Burst-Aufnahme selbst, statt der auf dem Geraet extrahierten
   *  Einzelbilder. Ist sie gesetzt, zerlegt der Coordinator sie mit ffmpeg
   *  und ignoriert faceBurstUris.
   *
   *  Grund: Androids MediaMetadataRetriever -- was expo-video-thumbnails
   *  benutzt -- liefert auf manchen Geraeten aus dem eigenen HEVC-Video
   *  keinen einzigen Frame (gemessen: 100 % Ausfall auf einem
   *  MediaTek-Xiaomi, ueber alle Zeitpunkte). Der Codec laesst sich auf dem
   *  Geraet nicht waehlen, und eine Fotoserie statt Video zerstoert die
   *  rPPG-Pulsmessung. Serverseitig zu zerlegen loest es geraeteunabhaengig
   *  und gibt der Pulsmessung ausserdem den ECHTEN Bildabstand aus dem
   *  Videostrom statt burstIntervalMs, das nur unsere Zielvorgabe ist. */
  faceBurstVideoUri?: string;
  /** Milliseconds between face_burst frames -- the coordinator/validator
   * needs this to convert its pulse (rPPG) FFT bins back to real BPM, see
   * matching-service/app/pulse.py's estimate_pulse(). Also used for the
   * fingertip channel below and IMU windowing (see imu_motion.py) -- all
   * three assume the SAME interval, see biometric-capture.tsx's own
   * comment on why a mismatched interval would silently corrupt the BPM
   * math. */
  burstIntervalMs: number;
  /** Optional: absent on a device/OS build without a gyroscope, or if
   * expo-sensors itself failed to start -- see imu_motion.py's own
   * graceful "not checked" degradation for why this is fine to omit
   * rather than block registration on. */
  imuSamples?: ImuSample[];
  /** One-time nonce from requestChallenge() below, echoed back so every
   * validator can independently verify the face_burst actually performed
   * the randomly-issued challenge (see matching-service/app/challenge.py's
   * docstring for the injection-attack threat model this defends against).
   * Absent if requestChallenge() itself failed (network hiccup) -- same
   * "informational only, degrade gracefully" posture as every other beta
   * liveness check here, not a hard requirement to register. */
  challengeNonce?: string;
}

export type ChallengeType = 'look_left' | 'look_right' | 'look_up' | 'look_down' | 'smile';

/** Colour names the coordinator's flash sequence draws from -- see
 * matching-service/app/flash_liveness.py's PALETTE (duplicated here for the
 * same "separate services, no cross-repo coupling" reason the Python side
 * itself duplicates constants between validators and the coordinator). */
export type FlashColor = 'red' | 'green' | 'blue';

export interface IssuedChallenge {
  nonce: string;
  challengeType: ChallengeType;
  /** Active-flash-liveness colour sequence (see
   * matching-service/app/flash_liveness.py) -- the screen shows each colour
   * in order for an equal slice of the face_burst recording, and the server
   * verifies the face's reflected colour actually tracked it. Empty if the
   * coordinator response predates this feature -- same graceful-degrade
   * posture as challengeType's own null-on-failure path. */
  flashSequence: FlashColor[];
}

/** Call this BEFORE starting face capture, per coordinator/app/main.py's
 * own /challenge docstring -- the whole point is that the challenge is
 * picked AFTER the user has committed to a real registration attempt, not
 * knowable in advance to whoever prepared a capture (or a pre-recorded/
 * injected video) ahead of time. Returns null on any failure (network
 * hiccup, coordinator unreachable) rather than throwing -- the challenge
 * step is informational-only, so a failed request here should just skip
 * straight to capture without it, not block the whole flow. */
export async function requestChallenge(fest?: string): Promise<IssuedChallenge | null> {
  if (coordinatorCandidates().length === 0) return null;
  // `fest`: die Challenge MUSS von diesem Coordinator kommen (Zwillinge: dort
  // liegt die Anfrage). Nur einer der eigenen Kandidaten -- sonst keine.
  if (fest !== undefined && !coordinatorCandidates().includes(fest)) return null;
  try {
    // fresh: a new flow starts here, so re-pick the coordinator now and let
    // every later call of this flow stick to it.
    const base = fest ?? (await coordinatorBase({ fresh: true }));
    const resp = await fetchMitFrist(`${base}/challenge`, { method: 'POST' });
    if (!resp.ok) return null;
    const body = await resp.json();
    if (!body?.nonce || !body?.challenge_type) return null;
    // Ab hier ist die Aufnahme an DIESEN Coordinator gebunden -- nur er
    // kennt den Nonce (_pending_challenges liegt im Arbeitsspeicher).
    challengeKnoten = [...challengeKnoten, { base, nonce: body.nonce }].slice(-CHALLENGE_KNOTEN_MAX);
    const flashSequence: FlashColor[] = typeof body.flash_sequence === 'string' && body.flash_sequence
      ? body.flash_sequence.split(',').filter(Boolean)
      : [];
    return { nonce: body.nonce, challengeType: body.challenge_type, flashSequence };
  } catch {
    return null;
  }
}

export interface ConsentDecision {
  biometricConsent: boolean;
  bonusConsent: boolean;
  consentedAt: number; // seconds since epoch, set at the moment of explicit confirmation
  // Altersangabe aus demselben Schritt (lib/altersregel.ts). Der Coordinator
  // prueft sie vor jeder Aufnahme und speichert sie nicht.
  alter?: Altersangabe;
  // Anfrage fuer Altersbuergschaften (lib/altersbuergschaft.ts); /register
  // und /nachziehen, der Coordinator findet damit gesammelte Buergen.
  alterAnfrage?: string;
}

export interface RegisterVote {
  validator_url: string;
  decision: string;
  matched_bio_hash?: string | null;
  best_palm_score?: number;
  best_face_score?: number;
  best_periocular_score?: number;
  best_sclera_score?: number;
  best_fingertip_vein_score?: number;
  best_ear_score?: number;
  pulse_detected?: boolean | null;
  pulse_bpm?: number | null;
  pulse_confidence?: number;
  // See antispoof.py/moire.py/parallax.py/imu_motion.py/fingertip_pulse.py --
  // all informational only (never affect `decision` itself yet), same
  // reasoning as pulse_detected above already had before these existed.
  antispoof_checked?: boolean;
  antispoof_passed?: boolean | null;
  antispoof_confidence?: number;
  moire_checked?: boolean;
  moire_likely_screen_replay?: boolean;
  moire_score?: number;
  parallax_checked?: boolean;
  parallax_passed?: boolean | null;
  parallax_correlation?: number;
  imu_checked?: boolean;
  imu_passed?: boolean | null;
  imu_correlation?: number;
  challenge_type?: string | null;
  challenge_checked?: boolean;
  challenge_passed?: boolean | null;
  challenge_measured_delta?: number;
  fingertip_checked?: boolean;
  fingertip_detected?: boolean;
  fingertip_bpm?: number | null;
  fingertip_confidence?: number;
  pulse_consistent?: boolean | null;
  pulse_bpm_difference?: number | null;
  error?: string | null;
}

export interface BiometricRegisterResult {
  decision: string; // duplicate_detected | new_enrollment | capture_failed | liveness_failed | quorum_failed | invalid_mode | missing_consent
  // Kennung des Widerspruchsvorgangs (coordinator/app/widerspruch.py), nur bei
  // einer Abweisung. Bis 1.7.3 fehlte das Feld hier ganz -- der Coordinator
  // schickte sie, die App warf sie weg, und wer faelschlich als Duplikat galt,
  // konnte nicht widersprechen. Siehe widerspruchEinlegen().
  widerspruch_kennung?: string | null;
  bio_hash: string | null;
  quorum_size: number;
  validator_count: number;
  votes: RegisterVote[];
  commit_results?: unknown[] | null;
  proof_server_check?: unknown;
  // not_configured | invalid | valid | unavailable -- see attestation.py.
  // Android is real Play Integrity verification once the coordinator has a
  // service account key deployed; iOS App Attest isn't implemented yet.
  // Informational only, never affects `decision`.
  attestation_status?: string;
  attestation_reason?: string | null;
  // Echoes back what requestChallenge() actually issued, once the
  // coordinator confirms it consumed a valid, unexpired challenge_nonce --
  // null if no challenge was requested/consumed (see coordinator/app/
  // main.py's /register).
  challenge_type?: string | null;
  // Ed25519 signature over (bio_hash, wallet, issued_at), issued by the
  // coordinator alongside the bio_hash. Must be forwarded verbatim to
  // /api/prove: without it the proof server cannot distinguish a bio_hash
  // that came out of the palm/face quorum from one the caller made up, and
  // every check in aequitas-biometric-beta is bypassed rather than defeated.
  //
  // Optional on this type because a coordinator without
  // COORDINATOR_SIGNING_KEY returns neither -- it reports why in
  // bio_attestation_error instead of failing the registration, so an
  // unconfigured coordinator stays usable while the proof server is still in
  // BIO_ATTESTATION_MODE=off or optional.
  bio_attestation?: string | null;
  bio_attestation_issued_at?: number | null;
  attestation_key?: string | null;
  bio_attestation_error?: string | null;
  // WP 2: signed grant class ("sofort" | "gestaffelt"), only present when the
  // coordinator runs with LEBENDIGKEIT_VERBINDLICH=true. Forwarded to
  // /api/prove as-is; the app never interprets it.
  grant_class?: string | null;
  grant_class_signature?: string | null;
}

function toUploadFile(uri: string, name: string, type = 'image/jpeg') {
  // React Native's fetch/FormData accepts this shape directly for file
  // uploads -- not a real Blob, but the RN runtime knows how to read it.
  return { uri, name, type } as unknown as Blob;
}

/** Deletes every raw capture temp file registerBiometric() below just read
 * into the upload FormData -- palm/face/face_burst/fingertip_burst/ear/
 * acoustic. These are exactly (and only) the temp/cache URIs used for
 * upload; nothing else in the app is touched. `idempotent: true` means a
 * URI that's already gone (e.g. cleaned up once already) doesn't throw.
 * Best-effort: a delete failure is logged, not surfaced, so cache-cleanup
 * problems never mask the real registration result/error to the caller. */
// Tests only: beobachtet das Loeschen ohne Modul-Mock. Ein jest.mock von
// expo-file-system/legacy griff bei kaltem Jest-Cache nicht zuverlaessig.
let loeschenFuerTest: ((uri: string) => Promise<void>) | null = null;

/** Tests only. */
export function _setLoeschenFuerTest(fn: ((uri: string) => Promise<void>) | null): void {
  loeschenFuerTest = fn;
}

/** Loescht eine Aufnahmedatei, idempotent (eine fehlende Datei ist kein
 *  Fehler) -- dieselbe Loeschung wie nach einem Upload. Fuer
 *  lib/aufnahmeDateien.ts. */
export async function aufnahmeDateiLoeschen(uri: string): Promise<void> {
  if (loeschenFuerTest) await loeschenFuerTest(uri);
  else await FileSystem.deleteAsync(uri, { idempotent: true });
}

async function cleanupCaptureFiles(capture: BiometricCapture): Promise<void> {
  const uris = [
    capture.faceUri,
    ...capture.faceBurstUris,
    capture.faceBurstVideoUri,
  ].filter((uri): uri is string => !!uri);

  await Promise.all(
    uris.map(async (uri) => {
      try {
        if (loeschenFuerTest) await loeschenFuerTest(uri);
        else await FileSystem.deleteAsync(uri, { idempotent: true });
      } catch (e) {
        console.warn('[biometricIdentity] failed to delete capture temp file', uri, e);
      }
    })
  );
}

export async function registerBiometric(
  capture: BiometricCapture,
  opts: {
    deviceId: string;
    walletAddress?: string;
    consent?: ConsentDecision;
  }
): Promise<BiometricRegisterResult> {
  try {
    // Im try: auch ein Abbruch hier loescht die Aufnahme (finally).
    const base = await basisFuerNonce(capture.challengeNonce);
    const form = new FormData();
    // No `mode` field. It used to be sent here and it selected which
    // enrollment table the coordinator deduplicated against -- so a caller
    // could pick the empty test table, fail no check, and still walk away
    // with a usable bio_hash. The coordinator now takes its mode from its own
    // SERVICE_MODE and ignores the field entirely; keeping it on the wire
    // would imply this app still has a say in that, which it must not.
    form.append('device_id', opts.deviceId);
    if (opts.walletAddress) form.append('wallet_address', opts.walletAddress);
    if (opts.consent?.biometricConsent) {
      form.append('consent_version', CONSENT_VERSION);
      form.append('consented_at', String(opts.consent.consentedAt));
    }
    if (opts.consent?.alter) {
      for (const [k, v] of formularFelder(opts.consent.alter)) form.append(k, v);
    }
    if (opts.consent?.alterAnfrage) form.append('alter_anfrage', opts.consent.alterAnfrage);
    form.append('face_image', toUploadFile(capture.faceUri, 'face.jpg'));
    capture.faceBurstUris.forEach((uri, i) => {
      form.append('face_burst', toUploadFile(uri, `burst_${i}.jpg`));
    });
    if (capture.faceBurstVideoUri) {
      form.append(
        'face_burst_video',
        toUploadFile(capture.faceBurstVideoUri, 'face_burst.mp4', 'video/mp4')
      );
    }
    form.append('burst_interval_ms', String(capture.burstIntervalMs));
    if (capture.imuSamples?.length) {
      form.append('imu_samples', JSON.stringify(capture.imuSamples));
    }
    if (capture.challengeNonce) {
      form.append('challenge_nonce', capture.challengeNonce);
    }
    // See lib/attestation.ts's own top comment for why this is
    // @pagopa/io-react-native-integrity now, not @expo/app-integrity (which
    // crashed the whole app on this project's Expo SDK). Still gracefully
    // sends nothing when unconfigured/unavailable -- e.g. no
    // EXPO_PUBLIC_GOOGLE_CLOUD_PROJECT_NUMBER set, which also makes the
    // coordinator's own attestation_status read "not_configured" (see
    // attestation.py). Gebunden an challengeNonce, hoechstens
    // ATTESTIERUNG_FRIST_MS lang (lib/attestation.ts).
    await geraetepruefungAnhaengen(form, capture);

    const resp = await fetchMitFrist(`${base}/register`, { method: 'POST', body: form }, FRIST_AUFNAHME_MS);
    if (!resp.ok) {
      throw new Error(`Coordinator request failed (HTTP ${resp.status})`);
    }
    const ergebnis: BiometricRegisterResult = await resp.json();
    merkeAbweisung(ergebnis?.widerspruch_kennung, base);
    return ergebnis;
  } finally {
    // SECURITY FIX (P1): raw palm/face/fingertip/ear photos and the
    // acoustic recording sat in app cache indefinitely after upload --
    // nothing ever deleted them, contradicting the app's own "images are
    // discarded" privacy copy. Clean up on both success and failure:
    // biometric-capture.tsx's submit() has no "retry with the same files"
    // path (a failed attempt sends the user back to re-capture from
    // scratch with brand-new URIs), so it's safe to always delete here
    // rather than conditioning on the outcome.
    await cleanupCaptureFiles(capture);
  }
}

export interface VouchResult {
  status: string; // recorded | invalid_mode | invalid_self_vouch | unknown_voucher | unknown_vouchee | quorum_failed
  trust_score: number;
  trust_reasons: string[];
}

/** Die Zeile zur Kopfbewegung fuer die Anzeige; die Felder kommen vom
 * Vergleichsdienst. Bei links und rechts ist der Messwert ein Verhaeltnis (wie
 * weit die Nase wandert, 0.04 genuegt), bei oben und unten ein Winkel. */
export function aufgabeZeile(v: RegisterVote): string {
  const delta = typeof v.challenge_measured_delta === 'number' ? v.challenge_measured_delta.toFixed(2) : '';
  return `challenge=${knotenText(String(v.challenge_type), 60)} passed=${knotenText(String(v.challenge_passed), 60)} delta=${delta}`;
}

/** Die Zeile zu einer Buergschaft fuer die Anzeige; die Felder kommen vom Coordinator. */
export function vertrauensZeile(r: VouchResult): string {
  const gruende = Array.isArray(r.trust_reasons) ? knotenText(r.trust_reasons.join('; ')) : '';
  return `trust_score=${typeof r.trust_score === 'number' ? r.trust_score.toFixed(2) : ''}${gruende ? ` | ${gruende}` : ''}`;
}

/** Records a social vouch (see aequitas-biometric-beta/matching-service/
 * app/trust.py's own docstring) -- purely informational, same posture as
 * every other beta signal here: the returned trust_score/status is shown
 * to the user, but nothing in this app or the coordinator gates a
 * registration decision on it yet (see trust.py: no equivalent of
 * risk_block_threshold exists for trust scores). Goes through the
 * COORDINATOR's /vouch (fanned out to every validator), never a single
 * validator directly -- same "never bypass the quorum" rule
 * registerBiometric() above already follows. */
export async function voucherFor(
  voucherBioHash: string,
  voucheeBioHash: string
): Promise<VouchResult> {
  const base = await coordinatorBase();
  const resp = await fetchMitFrist(`${base}/vouch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // No `mode` -- same reason as registerBiometric above: which table a
    // vouch is recorded against is the coordinator's business, not ours.
    body: JSON.stringify({ voucher_bio_hash: voucherBioHash, vouchee_bio_hash: voucheeBioHash }),
  }, FRIST_ALLE_DIENSTE_MS);
  if (!resp.ok) {
    throw new Error(`Coordinator vouch request failed (HTTP ${resp.status})`);
  }
  return resp.json();
}

// ---------------------------------------------------------------------------
// Withdrawal of consent (GDPR Art. 17).
//
// The coordinator has exposed DELETE /enrollment for a while, but nothing in
// this app ever called it, and worse: the bio_hash it needs was thrown away
// the moment registration finished. The self-service erasure path existed on
// the server and was unreachable from the only client that exists.
//
// WHY THE bio_hash AND NOT THE WALLET. Both identify the enrolment, but they
// are not equally secret. The wallet address is PUBLIC -- the chain lists
// every registered human at /api/humans to anyone who asks -- so the
// coordinator (rightly) demands an operator credential for that key, and an
// app must never carry one. The bio_hash is handed to the registrant and to
// nobody else, so knowing one is itself the evidence of being that person.
// That is the key a client can legitimately hold, and the only one this code
// touches.

const BIO_HASH_KEY = 'aequitas_bio_hash_v1';

/** Persists the bio_hash so the person can later erase their own enrolment.
 *
 * SecureStore, not AsyncStorage: this value IS the erasure credential for one
 * human's biometric enrolment. It is not a biometric template and cannot be
 * turned back into a face, but anyone holding it can delete that enrolment --
 * which does not merely remove data, it lets the next person through as a
 * stranger. Hardware-backed storage is the proportionate place for it, and
 * the entry stays on this device (WHEN_UNLOCKED_THIS_DEVICE_ONLY, see
 * lib/geraetSpeicher.ts): it does not travel with a backup. On a new phone
 * it is missing, so the person cannot erase their enrolment from there
 * themselves; the operator can, by wallet (block comment above). The same
 * holds on Android, where the app's backup is off.
 *
 * Never throws: a device that cannot persist it still completed a valid
 * registration, and failing the whole flow at the last step over a
 * convenience feature would be the wrong trade. The consequence is a person
 * who must ask the operator to erase them instead of doing it themselves. */
export async function rememberBioHash(bioHash: string): Promise<void> {
  try {
    await geraetSchreiben(BIO_HASH_KEY, bioHash);
  } catch (e) {
    console.warn('[biometric] bio_hash konnte nicht gesichert werden', e);
  }
}

/** The stored bio_hash, or null if this device never registered (or the
 * enrolment was already erased). */
export async function storedBioHash(): Promise<string | null> {
  try {
    return await geraetLesen(BIO_HASH_KEY);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Offener Kettenschritt: Einschreibung erfolgt, Registrierung auf der Kette
// noch nicht.
//
// Scheitert der Schritt auf der Kette (Knoten neu gestartet, Netz kurz
// unklar, Wallet-Zeitueberschreitung), ist das Gesicht trotzdem
// eingeschrieben. Eine neue Aufnahme waere dann ein Duplikat -- die
// Bescheinigung des Coordinators ist aber noch gueltig
// (BIO_ATTESTATION_MAX_AGE_SECONDS am Proof-Server, 900 s). Sie wird hier
// gehalten, damit der Kettenschritt OHNE neue Aufnahme wiederholt werden kann.
//
// Die Bescheinigung bindet die Kennung an EINE Wallet-Adresse; ohne deren
// Schluessel ist sie wertlos. Trotzdem SecureStore und am Geraet, wie die
// bio_hash.

const KETTENSCHRITT_KEY = 'aequitas_offener_kettenschritt_v1';
// Etwas unter der Frist des Proof-Servers, damit ein Versuch nicht an der
// letzten Sekunde scheitert.
export const KETTENSCHRITT_GUELTIG_S = 840;

export interface OffenerKettenschritt {
  bioHash: string;
  wallet: string;
  signature: string | null;
  issuedAt: number;
  grantClass: string | null;
  grantClassSignature: string | null;
}

function gueltigerKettenschritt(x: unknown, jetztS: number): OffenerKettenschritt | null {
  if (!x || typeof x !== 'object') return null;
  const k = x as Record<string, unknown>;
  if (typeof k.bioHash !== 'string' || !/^[0-9]{1,80}$/.test(k.bioHash)) return null;
  if (typeof k.wallet !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(k.wallet)) return null;
  if (typeof k.issuedAt !== 'number' || !Number.isInteger(k.issuedAt)) return null;
  const alter = jetztS - k.issuedAt;
  if (alter < 0 || alter > KETTENSCHRITT_GUELTIG_S) return null;
  const textOderNull = (v: unknown) => (typeof v === 'string' && v.length <= 4096 ? v : null);
  return {
    bioHash: k.bioHash,
    wallet: k.wallet,
    issuedAt: k.issuedAt,
    signature: textOderNull(k.signature),
    grantClass: textOderNull(k.grantClass),
    grantClassSignature: textOderNull(k.grantClassSignature),
  };
}

export async function merkeKettenschritt(k: OffenerKettenschritt): Promise<void> {
  try {
    await geraetSchreiben(KETTENSCHRITT_KEY, JSON.stringify(k));
  } catch (e) {
    console.warn('[biometric] offener Kettenschritt konnte nicht gesichert werden', e);
  }
}

/** Der gespeicherte offene Kettenschritt fuer DIESE Wallet, solange die
 *  Bescheinigung noch gilt -- sonst null (und der Eintrag wird verworfen). */
export async function offenerKettenschritt(wallet: string, jetztS = Math.floor(Date.now() / 1000)): Promise<OffenerKettenschritt | null> {
  let roh: string | null = null;
  try {
    roh = await geraetLesen(KETTENSCHRITT_KEY);
  } catch {
    return null;
  }
  if (!roh || roh.length > 16384) return null;
  let wert: unknown;
  try {
    wert = JSON.parse(roh);
  } catch {
    wert = null;
  }
  const k = gueltigerKettenschritt(wert, jetztS);
  if (!k) {
    await vergissKettenschritt();
    return null;
  }
  // Eine andere Wallet: nicht verwerfen (sie kann zurueckkommen), nur nicht
  // hergeben -- die Bescheinigung gilt ohnehin nur fuer ihre eigene Adresse.
  return k.wallet.toLowerCase() === wallet.toLowerCase() ? k : null;
}

export async function vergissKettenschritt(): Promise<void> {
  try {
    await geraetLoeschen(KETTENSCHRITT_KEY);
  } catch {
    /* harmlos: ein abgelaufener Eintrag wird beim Lesen ohnehin verworfen */
  }
}

export interface DeleteEnrollmentResult {
  // deleted | not_found | partial | invalid_request | unauthorized
  status: string;
  validator_results: { url?: string; status?: string; [k: string]: unknown }[];
}

/** Erases this person's enrolment at every matching validator.
 *
 * PARTIAL IS NOT SUCCESS. The coordinator reports per-validator results
 * rather than one boolean precisely because a validator that was unreachable
 * still holds the template and can still "recognize" someone who withdrew
 * consent. Callers must show `partial` as the incomplete erasure it is
 * instead of collapsing it into a checkmark.
 *
 * The local copy is only forgotten on a clean `deleted`. Dropping it on
 * `partial` would strand the person: the one key that lets them retry the
 * erasure would be gone while their data was still out there. */
export async function deleteEnrollment(bioHash: string): Promise<DeleteEnrollmentResult> {
  const base = await coordinatorBase();
  const resp = await fetchMitFrist(`${base}/enrollment`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    // No wallet_address: that key is public and needs an operator token this
    // app must not carry. See the block comment above.
    body: JSON.stringify({ bio_hash: bioHash }),
  }, FRIST_ALLE_DIENSTE_MS);
  if (!resp.ok) {
    throw new Error(`Coordinator delete request failed (HTTP ${resp.status})`);
  }
  const result: DeleteEnrollmentResult = await resp.json();
  if (result.status === 'deleted' || result.status === 'not_found') {
    // not_found counts: nothing of this person is held any more, which is
    // exactly the state the request asked for.
    try {
      await geraetLoeschen(BIO_HASH_KEY);
    } catch {
      /* the server state is what matters; a stale local copy is harmless */
    }
    // Wiederanmeldung moeglich machen: die Karte "Gesicht wieder hinterlegen"
    // erscheint (app/(tabs)/identity.tsx), der alte Nachzieh-Merker darf sie
    // nicht verdecken.
    try {
      await geraetSchreiben(GELOESCHT_KEY, String(Math.floor(Date.now() / 1000)));
      await geraetLoeschen(NACHGEZOGEN_KEY);
    } catch {
      /* hoechstens fehlt die Karte; der Weg ueber "nachziehen" bleibt */
    }
  }
  return result;
}

// Seit wann sind die biometrischen Daten geloescht (Widerruf)? null: nicht
// geloescht oder schon wieder hinterlegt.
const GELOESCHT_KEY = 'aequitas_biometric_geloescht_v1';

export async function geloeschtAt(): Promise<number | null> {
  try {
    const v = await geraetLesen(GELOESCHT_KEY);
    return v ? Number(v) : null;
  } catch {
    return null;
  }
}

/** Nach "wieder_hinterlegt": der Merker faellt weg. */
export async function wiederHinterlegtMerken(): Promise<void> {
  try {
    await geraetLoeschen(GELOESCHT_KEY);
  } catch {
    /* harmlos: die Karte bleibt sichtbar, ein zweiter Versuch sagt "bereits" */
  }
}

// ---------------------------------------------------------------------------
// Nachziehen: an account registered BEFORE the face check (device secret,
// before 2026-08-25) adds its face to the gallery -- so that nobody,
// including its owner on a second phone, can register that face again. No
// grant, no proof, nothing minted: the coordinator answers without bio_hash
// and without attestation by design (coordinator/app/nachziehen.py).
//
// Ownership is proven with the wallet key: an EIP-191 signature over
//   aequitas-nachziehen-v1|<wallet, lower-case>|<challenge nonce>
// The nonce is the one /challenge issued for this very capture, so the
// signature is single-use and bound to the liveness challenge. Without a
// nonce there is nothing to sign -- the flow must stop, not degrade.
// ---------------------------------------------------------------------------
export const NACHZIEHEN_DOMAIN = 'aequitas-nachziehen-v1';
const NACHGEZOGEN_KEY = 'aequitas_biometric_nachgezogen_v1';

/**
 * Zieht Geraete-ID, bio_hash, offenen Kettenschritt und die beiden Merker auf
 * iOS an das Geraet um (lib/geraetSpeicher.ts). Die App liest sie selten,
 * die Geraete-ID etwa nur bei einer Aufnahme; der Umzug beim Lesen kaeme
 * sonst spaet. Laeuft, sobald die Tabs erscheinen (app/(tabs)/_layout.tsx),
 * und wirft nie.
 */
export function biometrieEintraegeAnsGeraet(): Promise<void> {
  return geraetUmziehen([DEVICE_ID_KEY, BIO_HASH_KEY, KETTENSCHRITT_KEY, GELOESCHT_KEY, NACHGEZOGEN_KEY]);
}

export function nachziehenMessage(walletAddress: string, nonce: string): string {
  return `${NACHZIEHEN_DOMAIN}|${walletAddress.trim().toLowerCase()}|${nonce}`;
}

export interface NachziehenResult {
  // nachgezogen | wieder_hinterlegt | bereits_in_galerie | nicht_registriert | kette_nicht_erreichbar |
  // signatur_ungueltig | nonce_ungueltig | capture_failed | liveness_failed |
  // risk_blocked | quorum_failed | commit_quorum_failed | missing_consent
  decision: string;
  quorum_size: number;
  validator_count: number;
  votes: RegisterVote[];
  commit_results?: unknown[] | null;
  attestation_status?: string;
  attestation_reason?: string | null;
  challenge_type?: string | null;
  widerspruch_kennung?: string | null;
}

export class NachziehenNeedsChallenge extends Error {
  constructor() {
    super('nachziehen: no challenge nonce -- the coordinator did not issue one');
    this.name = 'NachziehenNeedsChallenge';
  }
}

export async function nachziehenBiometric(
  capture: BiometricCapture,
  opts: {
    deviceId: string;
    walletAddress: string;
    signer: AequitasSigner;
    consent?: ConsentDecision;
  }
): Promise<NachziehenResult> {
  try {
    if (!capture.challengeNonce) {
      throw new NachziehenNeedsChallenge();
    }
    const base = await basisFuerNonce(capture.challengeNonce);
    const signature = await opts.signer.signMessage(
      nachziehenMessage(opts.walletAddress, capture.challengeNonce)
    );
    const form = new FormData();
    form.append('wallet_address', opts.walletAddress.toLowerCase());
    form.append('wallet_signature', signature);
    form.append('challenge_nonce', capture.challengeNonce);
    form.append('device_id', opts.deviceId);
    if (opts.consent?.biometricConsent) {
      form.append('consent_version', CONSENT_VERSION);
      form.append('consented_at', String(opts.consent.consentedAt));
    }
    if (opts.consent?.alter) {
      for (const [k, v] of formularFelder(opts.consent.alter)) form.append(k, v);
    }
    // Altersbuergschaft auch beim Nachziehen (coordinator /nachziehen).
    if (opts.consent?.alterAnfrage) form.append('alter_anfrage', opts.consent.alterAnfrage);
    form.append('face_image', toUploadFile(capture.faceUri, 'face.jpg'));
    capture.faceBurstUris.forEach((uri, i) => {
      form.append('face_burst', toUploadFile(uri, `burst_${i}.jpg`));
    });
    if (capture.faceBurstVideoUri) {
      form.append(
        'face_burst_video',
        toUploadFile(capture.faceBurstVideoUri, 'face_burst.mp4', 'video/mp4')
      );
    }
    form.append('burst_interval_ms', String(capture.burstIntervalMs));
    if (capture.imuSamples?.length) {
      form.append('imu_samples', JSON.stringify(capture.imuSamples));
    }
    await geraetepruefungAnhaengen(form, capture);
    const resp = await fetchMitFrist(`${base}/nachziehen`, { method: 'POST', body: form }, FRIST_AUFNAHME_MS);
    if (!resp.ok) {
      throw new Error(`Coordinator request failed (HTTP ${resp.status})`);
    }
    const ergebnis: NachziehenResult = await resp.json();
    merkeAbweisung(ergebnis?.widerspruch_kennung, base);
    return ergebnis;
  } finally {
    await cleanupCaptureFiles(capture);
  }
}

/** Remembered locally so the Identity tab stops offering the step. Not a
 * security property -- the gallery is the truth, and asking again would
 * simply answer bereits_in_galerie. */
export async function rememberNachgezogen(): Promise<void> {
  try {
    await geraetSchreiben(NACHGEZOGEN_KEY, String(Math.floor(Date.now() / 1000)));
  } catch (e) {
    console.warn('[biometric] nachgezogen-Merker konnte nicht gesichert werden', e);
  }
}

export async function nachgezogenAt(): Promise<number | null> {
  try {
    const v = await geraetLesen(NACHGEZOGEN_KEY);
    return v ? Number(v) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Zweite Lebendigkeitspruefung (WP 3): wer bei der Registrierung "gelb"
// eingestuft wurde, bekommt 200 AEQ sofort und 800 als Staffel, die erst
// laeuft, wenn ab Tag 7 eine zweite Pruefung bestanden ist.
//
// Der Coordinator bescheinigt nur, wenn DASSELBE Gesicht vor der Kamera steht,
// das diese Wallet registriert hat (coordinator/app/erneuerung.py) -- sonst
// koennte eine Farm fuer tausend Kunstfiguren einen echten Menschen einmal
// am Tag 7 vor die Kamera setzen. Die Bescheinigung geht danach unveraendert
// an /api/liveness-renewal.
//
// Besitznachweis wie beim Nachziehen, eigene Domaene:
//   aequitas-lebendigkeit-erneuern-v1|<wallet, lower-case>|<challenge nonce>
// ---------------------------------------------------------------------------
export const ERNEUERN_DOMAIN = 'aequitas-lebendigkeit-erneuern-v1';

export function erneuernMessage(walletAddress: string, nonce: string): string {
  return `${ERNEUERN_DOMAIN}|${walletAddress.trim().toLowerCase()}|${nonce}`;
}

export interface ErneuernResult {
  // bescheinigt | zu_frueh | anderes_gesicht | unbekanntes_gesicht |
  // lebendigkeit_unsicher | nicht_registriert | kette_nicht_erreichbar |
  // signatur_ungueltig | nonce_ungueltig | kein_schluessel | capture_failed |
  // liveness_failed | risk_blocked | quorum_failed
  decision: string;
  quorum_size: number;
  validator_count: number;
  votes: RegisterVote[];
  challenge_type?: string | null;
  frueh_ab?: number | null;
  erneuerung?: LivenessRenewal | null;
  // Set by the app after handing the attestation to the chain:
  // 'angenommen' | 'schon_erneuert' | 'zu_frueh' | 'abgelehnt' | 'nicht_erreichbar'.
  kette?: string;
  kette_fehler?: string | null;
}

/** What the chain said to the coordinator's attestation. Pure -- tested. */
export function ketteAntwortDeuten(
  r: { ok?: boolean; schon_erneuert?: boolean; error?: string; frueh_ab?: number } | null | undefined
): {
  kette: string;
  frueh_ab?: number;
  kette_fehler?: string | null;
} {
  if (r?.ok) return { kette: r.schon_erneuert ? 'schon_erneuert' : 'angenommen' };
  if (typeof r?.frueh_ab === 'number' && r.frueh_ab > 0) return { kette: 'zu_frueh', frueh_ab: r.frueh_ab };
  return { kette: 'abgelehnt', kette_fehler: typeof r?.error === 'string' ? knotenText(r.error, 300) : null };
}

export async function erneuernBiometric(
  capture: BiometricCapture,
  opts: {
    deviceId: string;
    walletAddress: string;
    signer: AequitasSigner | TresorUnterzeichner;
    // Sent like /nachziehen: the face is compared (not stored), and the
    // coordinator accepts no capture without the consent in real mode.
    consent?: ConsentDecision;
  }
): Promise<ErneuernResult> {
  let ergebnis: ErneuernResult;
  try {
    if (!capture.challengeNonce) {
      throw new NachziehenNeedsChallenge();
    }
    const base = await basisFuerNonce(capture.challengeNonce);
    const form = new FormData();
    form.append('wallet_address', opts.walletAddress.toLowerCase());
    await walletUnterschriftAnhaengen(form, opts.signer, erneuernMessage(opts.walletAddress, capture.challengeNonce));
    form.append('challenge_nonce', capture.challengeNonce);
    form.append('device_id', opts.deviceId);
    if (opts.consent?.biometricConsent) {
      form.append('consent_version', CONSENT_VERSION);
      form.append('consented_at', String(opts.consent.consentedAt));
    }
    form.append('face_image', toUploadFile(capture.faceUri, 'face.jpg'));
    capture.faceBurstUris.forEach((uri, i) => {
      form.append('face_burst', toUploadFile(uri, `burst_${i}.jpg`));
    });
    if (capture.faceBurstVideoUri) {
      form.append(
        'face_burst_video',
        toUploadFile(capture.faceBurstVideoUri, 'face_burst.mp4', 'video/mp4')
      );
    }
    form.append('burst_interval_ms', String(capture.burstIntervalMs));
    if (capture.imuSamples?.length) {
      form.append('imu_samples', JSON.stringify(capture.imuSamples));
    }
    await geraetepruefungAnhaengen(form, capture);
    const resp = await fetchMitFrist(`${base}/erneuern`, { method: 'POST', body: form }, FRIST_AUFNAHME_MS);
    if (!resp.ok) {
      throw new Error(`Coordinator request failed (HTTP ${resp.status})`);
    }
    ergebnis = await resp.json();
  } finally {
    await cleanupCaptureFiles(capture);
  }

  if (ergebnis.decision === 'bescheinigt' && ergebnis.erneuerung) {
    try {
      Object.assign(ergebnis, ketteAntwortDeuten(await submitLivenessRenewal(ergebnis.erneuerung)));
    } catch (e) {
      // The attestation stays valid for 15 minutes on the chain side; the
      // person is told to try again, not that they failed.
      ergebnis.kette = 'nicht_erreichbar';
      ergebnis.kette_fehler = fehlerMeldung(e);
    }
  }
  return ergebnis;
}

// ---------------------------------------------------------------------------
// Jaehrlicher Lebensnachweis. Wie die Zweitpruefung: der Coordinator
// bescheinigt nur, wenn DASSELBE Gesicht vor der Kamera steht, das diese
// Wallet registriert hat (coordinator/app/lebensnachweis.py), und frischt
// danach die Vorlage bei genau den Diensten auf, die es erkannt haben. Die
// Bescheinigung geht unveraendert an /api/proof-of-life der Kette.
//
// Besitznachweis mit eigener Domaene -- eine Erneuerungs- oder Nachzieh-
// Signatur gilt dort nicht (und umgekehrt):
//   aequitas-lebensnachweis-v1|<wallet, lower-case>|<challenge nonce>
//
// Die Antwort heisst hier `status`, nicht `decision` (LebensnachweisResponse
// im Coordinator). Eine bio_hash steht nie darin.
// ---------------------------------------------------------------------------
export const LEBENSNACHWEIS_DOMAIN = 'aequitas-lebensnachweis-v1';

export function lebensnachweisMessage(walletAddress: string, nonce: string): string {
  return `${LEBENSNACHWEIS_DOMAIN}|${walletAddress.trim().toLowerCase()}|${nonce}`;
}

export interface LebensnachweisResult {
  // bescheinigt | zu_frueh | nicht_aktiv | kein_mensch | anderes_gesicht |
  // unbekanntes_gesicht | kein_quorum | kette_nicht_erreichbar |
  // lebendigkeit_unsicher | selbst_bescheinigung | vergleichsdienst_veraltet |
  // signatur_ungueltig | nonce_ungueltig | kein_schluessel | missing_consent |
  // consent_outdated | capture_failed | liveness_failed | risk_blocked | invalid_mode
  status: string;
  quorum_size?: number;
  validator_count?: number;
  votes?: RegisterVote[];
  challenge_type?: string | null;
  faellig_ab?: number | null;
  lebensnachweis?: ProofOfLife | null;
  // Wie viele Vergleichsdienste die Vorlage aufgefrischt haben. Ein
  // Fehlschlag dort haelt den Nachweis nicht an.
  vorlage?: { aufgefrischt: number; gesamt: number } | null;
  // Weich und nur zur Transparenz: passt das Gesicht von heute zum Alter der
  // Vorlage? Haelt nichts an.
  alters_signal?: 'unauffaellig' | 'auffaellig' | null;
  lebendigkeit?: unknown;
  // Von der App gesetzt, nachdem sie die Bescheinigung an die Kette gegeben hat.
  kette?: LebensnachweisKette;
  kette_fehler?: string | null;
  // Ab wann der naechste Nachweis moeglich ist -- nur nach einem Erfolg.
  naechster_ab?: number | null;
}

const ADRESSE = /^0x[0-9a-f]{40}$/;
const HEX = /^(0x)?[0-9a-fA-F]+$/;

/** Ist das, was der Coordinator als Bescheinigung schickt, formal eine --
 *  und fuer DIESE Wallet? Die Kette prueft die Signatur selbst; hier wird
 *  nur verhindert, dass etwas Halbes oder Fremdes weitergereicht wird. */
export function bescheinigungFuer(roh: unknown, walletAddress: string): ProofOfLife | null {
  if (!roh || typeof roh !== 'object') return null;
  const o = roh as Record<string, unknown>;
  const wallet = walletAddress.trim().toLowerCase();
  if (typeof o.wallet !== 'string' || !ADRESSE.test(o.wallet) || o.wallet !== wallet) return null;
  if (typeof o.issued_at !== 'number' || !Number.isInteger(o.issued_at) || o.issued_at <= 0) return null;
  if (typeof o.signature !== 'string' || !HEX.test(o.signature) || o.signature.length > 300) return null;
  if (typeof o.public_key !== 'string' || !HEX.test(o.public_key) || o.public_key.length > 300) return null;
  return { wallet: o.wallet, issued_at: o.issued_at, signature: o.signature, public_key: o.public_key };
}

/** Was die Kette zur Bescheinigung sagt. Rein -- getestet. Nur ok === true
 *  ist ein Erfolg; "schon nachgewiesen" ist einer. */
export function ketteLebensnachweisDeuten(
  r: { ok?: unknown; schon_nachgewiesen?: unknown; faellig_ab?: unknown; error?: unknown } | null | undefined,
): { kette: LebensnachweisKette; kette_fehler?: string | null; faellig_ab?: number } {
  if (r?.ok === true) {
    const ab = typeof r.faellig_ab === 'number' && Number.isInteger(r.faellig_ab) && r.faellig_ab > 0
      ? { faellig_ab: r.faellig_ab }
      : {};
    return { kette: r.schon_nachgewiesen === true ? 'schon_nachgewiesen' : 'angenommen', ...ab };
  }
  return { kette: 'abgelehnt', kette_fehler: typeof r?.error === 'string' ? knotenText(r.error, 300) : null };
}

export async function lebensnachweisBiometric(
  capture: BiometricCapture,
  opts: {
    deviceId: string;
    walletAddress: string;
    signer: AequitasSigner | TresorUnterzeichner;
    consent?: ConsentDecision;
  }
): Promise<LebensnachweisResult> {
  let ergebnis: LebensnachweisResult;
  try {
    if (!capture.challengeNonce) {
      throw new NachziehenNeedsChallenge();
    }
    const base = await basisFuerNonce(capture.challengeNonce);
    const form = new FormData();
    form.append('wallet_address', opts.walletAddress.toLowerCase());
    await walletUnterschriftAnhaengen(form, opts.signer, lebensnachweisMessage(opts.walletAddress, capture.challengeNonce));
    form.append('challenge_nonce', capture.challengeNonce);
    form.append('device_id', opts.deviceId);
    if (opts.consent?.biometricConsent) {
      form.append('consent_version', CONSENT_VERSION);
      form.append('consented_at', String(opts.consent.consentedAt));
    }
    form.append('face_image', toUploadFile(capture.faceUri, 'face.jpg'));
    capture.faceBurstUris.forEach((uri, i) => {
      form.append('face_burst', toUploadFile(uri, `burst_${i}.jpg`));
    });
    if (capture.faceBurstVideoUri) {
      form.append(
        'face_burst_video',
        toUploadFile(capture.faceBurstVideoUri, 'face_burst.mp4', 'video/mp4')
      );
    }
    form.append('burst_interval_ms', String(capture.burstIntervalMs));
    if (capture.imuSamples?.length) {
      form.append('imu_samples', JSON.stringify(capture.imuSamples));
    }
    await geraetepruefungAnhaengen(form, capture);
    const resp = await fetchMitFrist(`${base}/lebensnachweis`, { method: 'POST', body: form }, FRIST_AUFNAHME_MS);
    if (!resp.ok) {
      throw new Error(`Coordinator request failed (HTTP ${resp.status})`);
    }
    const roh = await resp.json();
    if (!roh || typeof roh !== 'object' || typeof roh.status !== 'string') {
      throw new Error('Coordinator answer without status');
    }
    ergebnis = roh;
  } finally {
    await cleanupCaptureFiles(capture);
  }

  // Nur eine Bescheinigung geht an die Kette -- und nur, wenn sie formal
  // stimmt und auf DIESE Wallet lautet.
  if (ergebnis.status === 'bescheinigt') {
    const nachweis = bescheinigungFuer(ergebnis.lebensnachweis, opts.walletAddress);
    if (!nachweis) {
      ergebnis.kette = 'abgelehnt';
      ergebnis.kette_fehler = 'bescheinigung_unvollstaendig';
      return ergebnis;
    }
    ergebnis.lebensnachweis = nachweis;
    Object.assign(ergebnis, await lebensnachweisAnKette(nachweis));
  }
  return ergebnis;
}

/**
 * Umzug (lib/umzug.ts): die NEUE Wallet zeigt das Gesicht, der Coordinator
 * erkennt es und bescheinigt -- gebunden an diese Wallet. Eingereicht wird
 * bei der Kette danach mit eigener Unterschrift (antragEinreichen).
 */
export interface UmzugAntwort {
  status: string;
  bescheinigung: UmzugBescheinigung | null;
}

export async function umzugBiometric(
  capture: BiometricCapture,
  opts: { deviceId: string; walletAddress: string; signer: AequitasSigner | TresorUnterzeichner; consent?: ConsentDecision }
): Promise<UmzugAntwort> {
  try {
    if (!capture.challengeNonce) {
      throw new NachziehenNeedsChallenge();
    }
    const base = await basisFuerNonce(capture.challengeNonce);
    const form = new FormData();
    form.append('wallet_address', opts.walletAddress.toLowerCase());
    await walletUnterschriftAnhaengen(form, opts.signer, umzugStartNachricht(opts.walletAddress, capture.challengeNonce));
    form.append('challenge_nonce', capture.challengeNonce);
    form.append('device_id', opts.deviceId);
    // Audit B1: diese App nimmt "pq:"-Eintraege an (lib/umzug.ts) -- der
    // Coordinator haengt sie nur dann an (aeltere Apps verwarfen die Antwort).
    form.append('pq', '1');
    if (opts.consent?.biometricConsent) {
      form.append('consent_version', CONSENT_VERSION);
      form.append('consented_at', String(opts.consent.consentedAt));
    }
    form.append('face_image', toUploadFile(capture.faceUri, 'face.jpg'));
    capture.faceBurstUris.forEach((uri, i) => {
      form.append('face_burst', toUploadFile(uri, `burst_${i}.jpg`));
    });
    if (capture.faceBurstVideoUri) {
      form.append('face_burst_video', toUploadFile(capture.faceBurstVideoUri, 'face_burst.mp4', 'video/mp4'));
    }
    form.append('burst_interval_ms', String(capture.burstIntervalMs));
    if (capture.imuSamples?.length) {
      form.append('imu_samples', JSON.stringify(capture.imuSamples));
    }
    await geraetepruefungAnhaengen(form, capture);
    const resp = await fetchMitFrist(`${base}/umzug`, { method: 'POST', body: form }, FRIST_AUFNAHME_MS);
    if (!resp.ok) {
      throw new Error(`Coordinator request failed (HTTP ${resp.status})`);
    }
    const roh = await resp.json();
    if (!roh || typeof roh !== 'object' || typeof roh.status !== 'string') {
      throw new Error('Coordinator answer without status');
    }
    return { status: roh.status.slice(0, 40), bescheinigung: bescheinigungAusAntwort(roh) };
  } finally {
    await cleanupCaptureFiles(capture);
  }
}

/** Die Bescheinigung an die Kette (/api/proof-of-life) -- auch fuer ein
 *  erneutes Senden ohne neue Aufnahme, wenn die Kette nicht erreichbar war. */
export async function lebensnachweisAnKette(
  nachweis: ProofOfLife,
): Promise<Pick<LebensnachweisResult, 'kette' | 'kette_fehler' | 'naechster_ab'>> {
  try {
    const k = ketteLebensnachweisDeuten(await submitProofOfLife(nachweis));
    const erfolg = k.kette === 'angenommen' || k.kette === 'schon_nachgewiesen';
    return {
      kette: k.kette,
      kette_fehler: k.kette_fehler ?? null,
      naechster_ab: erfolg ? k.faellig_ab ?? nachweis.issued_at + LEBENSNACHWEIS_FAELLIG_NACH_TAGE * 86400 : null,
    };
  } catch (e) {
    // Die Bescheinigung bleibt eine Weile gueltig; der Mensch soll es gleich
    // noch einmal senden, nicht hoeren, er sei gescheitert.
    return { kette: 'nicht_erreichbar', kette_fehler: fehlerMeldung(e), naechster_ab: null };
  }
}

// ---------------------------------------------------------------------------
// Eineiige Zwillinge (coordinator/app/zwilling.py; Format, Aufgabe und
// Meldungen in lib/zwilling.ts).
//
// Die Anfrage lebt nur im Arbeitsspeicher DES Coordinators, der sie
// ausgestellt hat -- wie ein Challenge-Nonce. Darum wird hier gemerkt,
// welcher das war, und /zwilling/start, /zwilling/challenge, /challenge und
// /zwilling/register
// gehen genau dorthin. Kennt die App den Aussteller nicht (App neu
// gestartet), wird abgebrochen, nicht umgeleitet: ein anderer Coordinator
// kennt die Anfrage nicht und bekaeme nur die Bilder.
// ---------------------------------------------------------------------------
const ZWILLING_KNOTEN_MAX = 4;
let zwillingKnoten: {
  anfrage: string;
  base: string;
  // Fuer diese Wallet wurde die Anfrage angelegt -- registriert wird nur mit
  // ihr (Pruefung 21.10.2026, LOW-2).
  walletB: string;
  // Wie viele Menschen im gemeinsamen Bild stehen (alle Registrierten + B).
  gesichter: number;
  // Aus /zwilling/challenge, unmittelbar vor der gemeinsamen Aufnahme.
  folge?: ZwillingSchritt[];
  farbfolge?: Farbe[];
}[] = [];

/** Der Coordinator, der diese Anfrage ausgestellt hat -- oder null. */
export function zwillingBasis(anfrage: string): string | null {
  return zwillingKnoten.find((k) => k.anfrage === anfrage)?.base ?? null;
}

/** Die Folge, die /zwilling/challenge fuer diese Anfrage genannt hat --
 *  aus dem Speicher dieser App, nie aus /zwilling/start oder einem Link. */
export function zwillingFolge(anfrage: string): ZwillingSchritt[] | null {
  return zwillingKnoten.find((k) => k.anfrage === anfrage)?.folge ?? null;
}

/** Wie viele Gesichter im gemeinsamen Bild stehen sollen -- wie bei der
 *  Anfrage angegeben, aus dem Speicher dieser App. */
export function zwillingGesichter(anfrage: string): number | null {
  return zwillingKnoten.find((k) => k.anfrage === anfrage)?.gesichter ?? null;
}

/** Tests only. */
export function _vergissZwillingKnotenFuerTest(): void {
  zwillingKnoten = [];
}

// Der Zwillingsweg ist beim Coordinator abgeschaltet (ZWILLINGE_AKTIV, bis
// zum Feldtest). Gemerkt, sobald irgendeine Antwort das sagt -- ohne eigene
// Statusabfrage. Dann bietet die App den Weg nicht mehr an; der Widerspruch
// bleibt. Nur im Speicher: nach einem Neustart wird beim naechsten Versuch
// wieder gefragt (und wieder abgewiesen).
let zwillingNichtAktiv = false;

/** Hat ein Coordinator in dieser Sitzung "zwilling_nicht_aktiv" gemeldet? */
export function zwillingWegAbgeschaltet(): boolean {
  return zwillingNichtAktiv;
}

function merkeZwillingStatus(status: unknown): void {
  if (status === 'zwilling_nicht_aktiv') zwillingNichtAktiv = true;
}

/** Tests only. */
export function _setZwillingNichtAktivFuerTest(wert: boolean): void {
  zwillingNichtAktiv = wert;
}

export class ZwillingNichtAktiv extends Error {
  constructor() {
    super('zwilling_anfrage: zwilling_nicht_aktiv');
    this.name = 'ZwillingNichtAktiv';
  }
}

export class ZwillingAnfrageUnbekannt extends Error {
  constructor() {
    super('zwilling: Anfrage ist dieser App unbekannt');
    this.name = 'ZwillingAnfrageUnbekannt';
  }
}

export class ZwillingAndereWallet extends Error {
  constructor() {
    super('zwilling: die Anfrage gehoert zu einer anderen Wallet');
    this.name = 'ZwillingAndereWallet';
  }
}

export interface ZwillingAnfrage {
  anfrage: string;
  gueltigSekunden: number;
  base: string;
  qr: string;
}

/** B legt eine Anfrage an. Wirft mit dem Grund des Coordinators
 *  (zu_viele_anfragen, ausgelastet, ...) oder bei einer unlesbaren Antwort. */
export async function zwillingAnfrageAnlegen(walletB: string, gesichter: number): Promise<ZwillingAnfrage> {
  // Alle schon registrierten Mitglieder + B (zwilling.py, "ALLE MITGLIEDER IM
  // BILD"), 2..4 -- sonst gar nicht erst fragen.
  if (!istGesichterZahl(gesichter)) throw new Error('zwilling_anfrage: gesichter_ungueltig');
  const base = await coordinatorBase({ fresh: true });
  const w = walletB.trim().toLowerCase();
  const { ok, status, body } = await jsonMitFrist(`${base}/zwilling/anfrage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wallet: w, gesichter }),
  });
  if (!ok) {
    if (body?.detail === 'zwilling_nicht_aktiv') {
      merkeZwillingStatus('zwilling_nicht_aktiv');
      throw new ZwillingNichtAktiv();
    }
    const grund = typeof body?.detail === 'string' ? knotenText(body.detail, 60) : `HTTP ${status}`;
    throw new Error(`zwilling_anfrage: ${grund}`);
  }
  const s = body?.gueltig_sekunden;
  if (!istAnfrage(body?.anfrage) || typeof s !== 'number' || !Number.isInteger(s) || s <= 0 || s > 3600) {
    throw new Error('zwilling_anfrage: Antwort unlesbar');
  }
  const qr = zwillingQrInhalt(body.anfrage, w, base);
  zwillingKnoten = [...zwillingKnoten, { anfrage: body.anfrage, base, walletB: w, gesichter }].slice(-ZWILLING_KNOTEN_MAX);
  return { anfrage: body.anfrage, gueltigSekunden: s, base, qr };
}

/** B fragt, ob A zugestimmt hat (/zwilling/start) -- beim ausstellenden
 *  Coordinator, mit Frist bis zur gelesenen Antwort. null bei einer
 *  unlesbaren Antwort. Verraet nichts ueber die gemeinsame Aufnahme. */
export async function zwillingStart(anfrage: string): Promise<StartAntwort | null> {
  const base = zwillingBasis(anfrage);
  if (!base) throw new ZwillingAnfrageUnbekannt();
  const { ok, body } = await jsonMitFrist(`${base}/zwilling/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ anfrage }),
  });
  const a = ok ? startAntwortLesen(body) : null;
  merkeZwillingStatus(a?.status);
  return a;
}

/** Die Challenge der gemeinsamen Aufnahme (/zwilling/challenge): wer sich wohin dreht (alle anderen halten still) und die
 *  Farbfolge. Unmittelbar vor der gemeinsamen Aufnahme holen -- danach
 *  bleiben 5 Minuten bis zum Absenden. Einmal gezogen und fest. null bei
 *  einer unlesbaren Antwort. */
export async function zwillingChallenge(anfrage: string): Promise<ChallengeAntwort | null> {
  const base = zwillingBasis(anfrage);
  if (!base) throw new ZwillingAnfrageUnbekannt();
  const { ok, body } = await jsonMitFrist(`${base}/zwilling/challenge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ anfrage }),
  });
  const a = ok ? challengeAntwortLesen(body) : null;
  merkeZwillingStatus(a?.status);
  if (a?.status === 'bereit') {
    const k = zwillingKnoten.find((e) => e.anfrage === anfrage);
    // Eine Aufgabe fuer eine andere Zahl von Menschen als angefragt passt
    // nicht zu diesem Bild -- nicht verwenden.
    if (!k || k.gesichter !== a.gesichter) return null;
    k.folge = a.folge;
    k.farbfolge = a.farbfolge;
  }
  return a;
}

/** A stimmt zu. `qr` kommt aus zwillingQrLesen -- base ist damit einer der
 *  eigenen Kandidaten. Signiert wird erst hier, und nur, wenn A der
 *  Einwilligung fuer die gemeinsame Aufnahme ausdruecklich zugestimmt hat
 *  (Pruefung 21.10.2026, MEDIUM-2). Die Fassung steht in der Signatur. */
export async function zwillingZustimmen(
  qr: ZwillingQr,
  walletA: string,
  signer: AequitasSigner,
  einwilligung: { zugestimmt: boolean },
): Promise<{ status: string }> {
  if (einwilligung?.zugestimmt !== true) return { status: 'einwilligung_fehlt' };
  const a = walletA.trim().toLowerCase();
  // Sich selbst als Zwilling bestaetigen geht nicht; gar nicht erst signieren.
  if (a === qr.walletB) return { status: 'eigene_wallet' };
  if (!coordinatorCandidates().includes(qr.base)) return { status: 'anfrage_ungueltig' };
  const signatur = await signer.signMessage(zwillingZustimmungMessage(a, qr.walletB, qr.anfrage, CONSENT_VERSION));
  const { ok, status, body } = await jsonMitFrist(`${qr.base}/zwilling/zustimmung`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ anfrage: qr.anfrage, wallet: a, signatur, einwilligung: CONSENT_VERSION }),
  });
  if (!ok) throw new Error(`Coordinator request failed (HTTP ${status})`);
  merkeZwillingStatus(body?.status);
  return { status: typeof body?.status === 'string' ? body.status : 'unbekannt' };
}

/** Die gemeinsame Aufnahme: ein Standbild mit beiden Gesichtern und eine
 *  Bildserie (Video oder mindestens zwei Einzelbilder). */
export interface ZwillingAufnahme {
  bildUri: string;
  videoUri?: string;
  burstUris: string[];
  intervalMs: number;
}

/** So gross darf eine Datei der Zwillingsaufnahme hoechstens sein. Zwei
 *  20-s-Videos liegen weit darunter; der Coordinator nimmt je Anfrage
 *  hoechstens 160 MiB (Koerpergrenze). */
export const ZWILLING_DATEI_HOECHSTENS = 64 << 20;

/** datei_hash (lib/attestation.ts) einer Datei, so wie sie hochgeladen wird --
 *  blockweise gelesen, nie die ganze Datei im Speicher. Wirft, wenn sie
 *  fehlt, zu gross ist oder beim Lesen kuerzer wird. */
// Tests only: liest Dateien ohne Modul-Mock -- derselbe Grund wie bei
// _setLoeschenFuerTest: ein jest.mock von expo-file-system/legacy griff bei
// kaltem Jest-Cache nicht zuverlaessig (attestation_alle_wege, CI 07.11.2026).
type DateiLeser = {
  info: (uri: string) => Promise<{ exists: boolean; size?: number }>;
  lesen: (uri: string, position: number, laenge: number) => Promise<string>;
};
let dateiLeserFuerTest: DateiLeser | null = null;

/** Tests only. */
export function _setDateiLeserFuerTest(l: DateiLeser | null): void {
  dateiLeserFuerTest = l;
}

export async function dateiHash(uri: string): Promise<string> {
  const leser = dateiLeserFuerTest;
  const info = leser ? await leser.info(uri) : await FileSystem.getInfoAsync(uri);
  const groesse = info.exists ? (info as { size?: number }).size : undefined;
  if (typeof groesse !== 'number' || groesse < 0) throw new Error('Datei der Aufnahme nicht lesbar');
  if (groesse > ZWILLING_DATEI_HOECHSTENS) throw new Error('Datei der Aufnahme zu gross');
  const glieder: Uint8Array[] = [];
  for (let pos = 0; pos < groesse; pos += DATEI_BLOCK) {
    const laenge = Math.min(DATEI_BLOCK, groesse - pos);
    const block = ethers.decodeBase64(leser ? await leser.lesen(uri, pos, laenge) : await FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64, position: pos, length: laenge,
    }));
    if (block.length !== laenge) throw new Error('Datei der Aufnahme hat sich beim Lesen geaendert');
    glieder.push(blockHash(block));
  }
  return dateiHashAus(glieder);
}

/** [feld, datei_hash] der eigenen Aufnahme, in der festen Reihenfolge von
 *  coordinator/app/attestation.py (aufnahme_hash): face_image, face_burst
 *  (je Datei), face_burst_video. */
export async function aufnahmeTeile(
  capture: { faceUri: string; faceBurstUris: string[]; faceBurstVideoUri?: string | null },
): Promise<[string, string][]> {
  const teile: [string, string][] = [['face_image', await dateiHash(capture.faceUri)]];
  for (const uri of capture.faceBurstUris) teile.push(['face_burst', await dateiHash(uri)]);
  if (capture.faceBurstVideoUri) teile.push(['face_burst_video', await dateiHash(capture.faceBurstVideoUri)]);
  return teile;
}

/** Haengt die Geraetepruefung an, gebunden an GENAU die Bilder dieses
 *  Formulars (lib/attestation.ts, aufnahmeBindung) -- auf Registrierung,
 *  Nachziehen, Erneuern und Lebensnachweis. Laesst sich die Aufnahme nicht
 *  hashen (Datei unlesbar oder zu gross), wie bisher nur am Nonce: der
 *  Coordinator stuft das als gelb ein (gestaffelt), nie als Ausschluss. */
export async function geraetepruefungAnhaengen(
  form: FormData,
  capture: { faceUri: string; faceBurstUris: string[]; faceBurstVideoUri?: string | null; challengeNonce?: string | null },
): Promise<void> {
  const nonce = capture.challengeNonce;
  if (!nonce) return;
  let bindung: string | undefined;
  try {
    bindung = aufnahmeBindung(nonce, aufnahmeHashAus(await aufnahmeTeile(capture)));
  } catch (e) {
    console.warn('[attestation] Aufnahme nicht gehasht -- Pruefung nur am Nonce', e);
  }
  const angehaengt = await attestierungAnhaengen(form, nonce, bindung);
  if (angehaengt && bindung) form.append('attestierung_bindung', AUFNAHME_BINDUNG_FORM);
}

/** [feld, datei_hash] der Zwillingsaufnahme fuer aufnahmeHashAus
 *  (lib/attestation.ts): die eigene Aufnahme wie in aufnahmeTeile, dann
 *  zwilling_bild, zwilling_burst (je Datei), zwilling_video. Das ist die feste
 *  Reihenfolge von coordinator/app/attestation.py (aufnahme_hash), nicht die
 *  des Formulars. */
export async function zwillingAufnahmeTeile(
  capture: { faceUri: string; faceBurstUris: string[]; faceBurstVideoUri?: string | null },
  gemeinsam: { bildUri: string; burstUris: string[]; videoUri?: string | null },
): Promise<[string, string][]> {
  const teile = await aufnahmeTeile(capture);
  teile.push(['zwilling_bild', await dateiHash(gemeinsam.bildUri)]);
  for (const uri of gemeinsam.burstUris) teile.push(['zwilling_burst', await dateiHash(uri)]);
  if (gemeinsam.videoUri) teile.push(['zwilling_video', await dateiHash(gemeinsam.videoUri)]);
  return teile;
}

/** B registriert: eigene Aufnahme wie bei /register plus die gemeinsame.
 *  Geht an den Coordinator der Anfrage, der auch den Nonce ausgestellt
 *  haben muss -- sonst wird abgebrochen, bevor ein Bild das Geraet verlaesst. */
export async function zwillingRegister(
  capture: BiometricCapture,
  gemeinsam: ZwillingAufnahme,
  opts: {
    anfrage: string;
    deviceId: string;
    walletAddress: string;
    signer: AequitasSigner;
    consent?: ConsentDecision;
  },
): Promise<BiometricRegisterResult> {
  try {
    if (!capture.challengeNonce) throw new NachziehenNeedsChallenge();
    const knoten = zwillingKnoten.find((k) => k.anfrage === opts.anfrage);
    if (!knoten) throw new ZwillingAnfrageUnbekannt();
    const anfrageBase = knoten.base;
    // Die Anfrage gilt nur fuer die Wallet, fuer die sie angelegt wurde --
    // eine inzwischen gewechselte Wallet laedt nichts hoch.
    if (opts.walletAddress.trim().toLowerCase() !== knoten.walletB) throw new ZwillingAndereWallet();
    const base = await basisFuerNonce(capture.challengeNonce);
    if (base !== anfrageBase) throw new NachziehenNeedsChallenge();
    if (!gemeinsam.videoUri && gemeinsam.burstUris.length < 2) {
      throw new Error('zwilling: gemeinsame Bildserie fehlt');
    }
    const wallet = opts.walletAddress.trim().toLowerCase();
    const signature = await opts.signer.signMessage(
      zwillingRegisterMessage(wallet, opts.anfrage, capture.challengeNonce)
    );
    const form = new FormData();
    form.append('anfrage', opts.anfrage);
    form.append('wallet_address', wallet);
    form.append('wallet_signature', signature);
    form.append('challenge_nonce', capture.challengeNonce);
    form.append('device_id', opts.deviceId);
    if (opts.consent?.biometricConsent) {
      form.append('consent_version', CONSENT_VERSION);
      form.append('consented_at', String(opts.consent.consentedAt));
    }
    if (opts.consent?.alter) {
      for (const [k, v] of formularFelder(opts.consent.alter)) form.append(k, v);
    }
    if (opts.consent?.alterAnfrage) form.append('alter_anfrage', opts.consent.alterAnfrage);
    form.append('face_image', toUploadFile(capture.faceUri, 'face.jpg'));
    capture.faceBurstUris.forEach((uri, i) => {
      form.append('face_burst', toUploadFile(uri, `burst_${i}.jpg`));
    });
    if (capture.faceBurstVideoUri) {
      form.append('face_burst_video', toUploadFile(capture.faceBurstVideoUri, 'face_burst.mp4', 'video/mp4'));
    }
    form.append('burst_interval_ms', String(capture.burstIntervalMs));
    if (capture.imuSamples?.length) {
      form.append('imu_samples', JSON.stringify(capture.imuSamples));
    }
    form.append('zwilling_bild', toUploadFile(gemeinsam.bildUri, 'zwilling.jpg'));
    if (gemeinsam.videoUri) {
      form.append('zwilling_video', toUploadFile(gemeinsam.videoUri, 'zwilling.mp4', 'video/mp4'));
    }
    gemeinsam.burstUris.forEach((uri, i) => {
      form.append('zwilling_burst', toUploadFile(uri, `zwilling_${i}.jpg`));
    });
    form.append('zwilling_interval_ms', String(gemeinsam.intervalMs));
    // Das Token gilt nur fuer GENAU diese Dateien (#73 HOCH-2): erst jetzt,
    // nach der Aufnahme, geholt. Ohne gebundene Geraetepruefung weist der
    // Coordinator ohnehin ab -- dann gar nicht senden: sonst verliessen die
    // Bilder das Geraet umsonst, und die Anfrage (A's Zustimmung) waere
    // verbraucht (Pruefung von 56fd733).
    const bindung = zwillingBindung(capture.challengeNonce, aufnahmeHashAus(await zwillingAufnahmeTeile(capture, gemeinsam)));
    if (!(await attestierungAnhaengen(form, capture.challengeNonce, bindung))) {
      throw new Error('zwilling: Geraetepruefung nicht verfuegbar -- ohne sie nimmt der Coordinator die Aufnahme nicht an');
    }
    const resp = await fetchMitFrist(`${base}/zwilling/register`, { method: 'POST', body: form }, FRIST_AUFNAHME_MS);
    if (!resp.ok) {
      throw new Error(`Coordinator request failed (HTTP ${resp.status})`);
    }
    const ergebnis: BiometricRegisterResult = await resp.json();
    if (!ergebnis || typeof ergebnis.decision !== 'string') throw new Error('Coordinator answer without decision');
    merkeZwillingStatus(ergebnis.decision);
    merkeAbweisung(ergebnis.widerspruch_kennung, base);
    return ergebnis;
  } finally {
    await cleanupCaptureFiles(capture);
    await cleanupCaptureFiles({
      faceUri: gemeinsam.bildUri,
      faceBurstUris: gemeinsam.burstUris,
      faceBurstVideoUri: gemeinsam.videoUri,
      burstIntervalMs: gemeinsam.intervalMs,
    });
  }
}
