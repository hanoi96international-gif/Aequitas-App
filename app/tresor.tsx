// Quantensicherer Tresor (lib/tresor.ts, Kette: pq_ueberweisung.go).
//
// Hinein geht es mit einer gewoehnlichen Ueberweisung von der Wallet; heraus
// nur mit der ML-DSA-65-Unterschrift des Tresors. Eine Wallet, die in der App
// mit ihrer Seed-Phrase angelegt oder importiert wird, hat ihn schon
// (contexts/WalletContext.tsx). Fehlt er, richtet ihn die Person hier mit der
// Seed-Phrase ein: sie wird nur geprueft (gehoert sie zu dieser Wallet?),
// daraus der Tresor-Schluessel abgeleitet und sicher abgelegt, die Eingabe
// sofort geleert. Hat die App keine Phrase der Wallet (WalletConnect, Import mit
// dem privaten Schluessel), legt die Person hier eine eigene Phrase an, die nur
// fuer den Tresor gilt: Die Seite zeigt sie mit der Tresor-Adresse und richtet
// ihn erst ein, wenn die Person sie gesichert hat. Eine eingegebene Phrase, die
// nicht zur Wallet gehoert, gilt als eigene Tresor-Phrase, aber erst nach einer
// Frage, die ihre Tresor-Adresse nennt.
// Ist die Adresse da und fehlt nur der Schluessel (etwa nach
// einer Aenderung der Biometrie), oeffnet die Person das Einrichten mit
// "Tresor neu einrichten"; meldet ein Senden 'kein_tresor', erscheint es von
// selbst. Das Geraet haelt nur einen Seed: Kann noch eine andere Wallet hier
// einen Tresor haben, fragt die Seite vorher.
//
// "Tresor von diesem Telefon entfernen" (tresorVergessen) loescht nach einer
// Frage den Schluessel und die gemerkte Adresse. Danach laesst sich der Tresor
// zur Seed-Phrase der Wallet einrichten, auch wenn vorher einer mit eigener
// Phrase da war. Der Weg steht auch offen, wenn die gemerkte Adresse nicht
// lesbar ist, und bei WalletConnect, wo das Trennen den Tresor nicht loescht.
//
// Stufe 3.6 (Kette: umzug_pq.go): das Menschsein -- und mit ihm das
// Grundeinkommen -- kann in den Tresor umziehen (Gesicht, mit Code sofort).
// Liegt es dort, macht der Tresor auch Lebensnachweis und Code.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { router, useFocusEffect } from 'expo-router';
import { useLanguage } from '@/contexts/LanguageContext';
import { useWallet } from '@/contexts/WalletContext';
import { theme } from '@/constants/aequitas-theme';
import PhraseSichern from '@/components/PhraseSichern';
import PhraseVerborgen from '@/components/PhraseVerborgen';
import { useTresorSenden } from '@/hooks/use-tresor-senden';
import { formatWeiToAEQ, parseAEQToWei } from '@/lib/format';
import { withTimeout } from '@/lib/signer';
import { TRESOR_ANDERER, TRESOR_ENTFERNT, TRESOR_WARTET, tresorAdresseGelesen, tresorAndererWallet, tresorEinrichten, tresorEinrichtenEigen, tresorMarke, tresorStand, tresorVergessen, tresorZuPhrase, type TresorStand } from '@/lib/tresor';
import { pruefeSenden, SENDE_FEHLER_TEXT, tresorFehler } from '@/lib/tresorSenden';
import { betragText, fehlerArt, sendeFehlerText, type WirtschaftKonto } from '@/lib/ueberweisung';
import { getBalance, getWirtschaftKonto } from '@/lib/api';
import { umzugStand } from '@/lib/umzug';
import { kurzeAdresse } from '@/lib/validatorNamen';
import { generateMnemonic } from '@/lib/wallet';
import { WALLET_MELDUNG_MAX, fehlerMeldung } from '@/lib/quantenS';

/**
 * Was die Seite unten meldet. entfernt: kommt von einem Entfernen und bleibt
 * beim Oeffnen und Schliessen des Einrichtens stehen. tresor: der Tresor, aus
 * oder in den gesendet wurde. halb: die Warnung eines unfertigen Entfernens, die
 * darunter stehen bleibt.
 */
interface Meldung {
  ok: boolean;
  text: string;
  entfernt?: boolean;
  tresor?: string;
  halb?: Meldung;
}

/** Die Warnung eines unfertigen Entfernens in m, sonst null. */
const unfertig = (m: Meldung | null): Meldung | null => m?.halb ?? (m?.entfernt && !m.ok ? m : null);
/** m ohne die Warnung darunter. */
const ohneWarnung = (m: Meldung | null): Meldung | null => m && { ...m, halb: undefined };

/** Wo das Menschsein steht und ob der Umzug in den Tresor moeglich ist. */
interface MenschStand {
  walletMensch: boolean;
  /** null, wenn der Knoten es nicht sagt oder ein Umzug dorthin angekuendigt ist. */
  tresorMensch: boolean | null;
  /** Ab wann die Kette Tresor-Unterschriften am Umzug annimmt (0 = noch nicht). */
  pqAb: number;
  /** Hat der Tresor schon einen Wiederherstellungscode? */
  tresorCode: boolean;
}

// So lange wartet die Seite beim Einzahlen auf die Unterschrift der Wallet und
// beim Entfernen auf den Speicher des Geraets.
const TIMEOUT_MS = 120_000;
// Antwortet das Geraet so lange nicht, welchen Tresor die Wallet hat, gilt er
// als nicht lesbar; eine spaetere Antwort gilt trotzdem.
const LESE_FRIST_MS = 10_000;

/** Guthaben mit vier Stellen; ein kleineres nicht als 0. */
function guthabenText(aeq: number): string {
  return aeq > 0 && Number(aeq.toFixed(4)) === 0 ? '< 0.0001 AEQ' : `${aeq.toFixed(4)} AEQ`;
}

export default function Tresor() {
  const { t } = useLanguage();
  const { signer, mode } = useWallet();
  const [adresse, setAdresse] = useState<string | null>(null);
  // Ob die Wallet hier einen Tresor hat und welchen, laesst sich nicht lesen.
  const [unlesbar, setUnlesbar] = useState(false);
  // Das Geraet hat geantwortet, welchen Tresor die Wallet hier hat (oder keinen).
  const [gelesen, setGelesen] = useState(false);
  const [stand, setStand] = useState<TresorStand | null>(null);
  const [konto, setKonto] = useState<WirtschaftKonto | null>(null);
  const [phrase, setPhrase] = useState('');
  const [einzahlen, setEinzahlen] = useState('');
  const [an, setAn] = useState('');
  const [betrag, setBetrag] = useState('');
  const [laeuft, zeigeLaeuft] = useState(false);
  // Dasselbe sofort, nicht erst nach dem naechsten Zeichnen: Sonst begaennen
  // zwei schnelle Druecke zwei Vorgaenge.
  const laeuftJetzt = useRef(false);
  const setLaeuft = useCallback((an: boolean) => {
    laeuftJetzt.current = an;
    zeigeLaeuft(an);
  }, []);
  // entfernt: Die Meldung gilt dem Entfernen des Tresors. Sie steht noch da, wenn
  // die Person das Einrichten oeffnet oder verlaesst. tresor: die Adresse, um
  // die es beim Senden oder Einzahlen ging. Nur eine solche Meldung bleibt nach
  // einem Wechsel der Wallet stehen, damit die Person noch lesen kann, was
  // daraus wurde. Zeigt die Seite inzwischen einen anderen Tresor oder keinen,
  // steht die Adresse vor der Meldung.
  const [meldung, setMeldung] = useState<Meldung | null>(null);
  // Die Warnungen, deren Entfernen das Geraet noch nicht beantwortet hat.
  const haengt = useRef(new Set<Meldung>());
  const [mensch, setMensch] = useState<MenschStand | null>(null);
  // Das Einrichten mit der Seed-Phrase, obwohl die Tresor-Adresse bekannt ist:
  // Die Person hat es geoeffnet, oder der Schluessel des angezeigten Tresors
  // liegt nicht auf diesem Geraet (Senden meldet 'kein_tresor'). Das gilt fuer
  // die Wallet, fuer die es kam, bis das Einrichten gelingt oder die Person
  // zurueckgeht.
  const [neuEinrichten, setNeuEinrichten] = useState(false);
  // Die eben erzeugte eigene Tresor-Phrase und ihre Tresor-Adresse, solange die
  // Person sie sichert. Sie steht nur hier und faellt mit der Seite weg.
  const [eigen, zeigeEigen] = useState<{ phrase: string; adresse: string } | null>(null);
  // Dasselbe sofort, nicht erst nach dem naechsten Zeichnen (verwirfEigen).
  const eigenJetzt = useRef(eigen);
  const setEigen = useCallback((e: { phrase: string; adresse: string } | null) => {
    eigenJetzt.current = e;
    zeigeEigen(e);
  }, []);
  // Die Tresor-Adressen, mit deren Phrase das Einrichten begonnen hat: Ihr
  // Tresor kann entstanden sein, auch wenn die Seite es nicht erfaehrt.
  const begonnenMit = useRef(new Set<string>());
  // Die Seite zeigt eine neue Phrase nicht mehr, die die Person vielleicht schon
  // aufgeschrieben hat (verwirfEigen). Das steht da, bis die Person eine andere
  // anlegt, ein Einrichten gelingt oder die Seite den Tresor dieser Adresse findet.
  const [verworfen, setVerworfen] = useState<{ adresse: string; begonnen: boolean } | null>(null);
  const [gesichert, setGesichert] = useState(false);
  // Wechselt die Wallet, zeigt die Seite wieder deren Tresor; das Einrichten
  // nur, wenn ihre Tresor-Adresse fehlt. Der Tresor der vorigen steht nicht
  // mehr da: Einzahlen ginge sonst an ihn.
  // Ist die Seite geschlossen, steht hier keine Wallet: Dann erscheint keine
  // Frage zum Entfernen mehr, und ein Ja loescht nichts.
  const walletJetzt = useRef<string | undefined>(undefined);
  // Zaehlt die Wechsel der Wallet: Auch hin und zurueck ist ein Wechsel.
  const wechselNr = useRef(0);
  // Zeigt den Tresor a oder keinen; fehlt: nicht lesbar; antwort: Das sagt das
  // Geraet, sonst liest die Seite noch. Stand, Konto und
  // Menschsein eines anderen Tresors faellt dabei weg. adresseJetzt ist die
  // gezeigte Adresse, auch fuer einen Dialog, der noch offen steht.
  const adresseJetzt = useRef<string | null>(null);
  const zeige = useCallback((a: string | null, fehlt = false, antwort = false) => {
    setUnlesbar(fehlt);
    setGelesen(antwort);
    if (a === adresseJetzt.current) return;
    adresseJetzt.current = a;
    setAdresse(a);
    setStand(null);
    setKonto(null);
    setMensch(null);
  }, []);
  // Zeigt eine neue Phrase nicht mehr und sagt es: Die Person hielte sie sonst
  // fuer die ihres Tresors. Hat das Einrichten mit ihr begonnen, soll sie die
  // Woerter behalten. selbst: Die Person hat sie verworfen; dann sagt die Seite
  // nur das zweite.
  const verwirfEigen = useCallback((selbst = false) => {
    const e = eigenJetzt.current;
    setEigen(null);
    if (!e) return;
    const begonnen = begonnenMit.current.has(e.adresse);
    if (begonnen || !selbst) setVerworfen({ adresse: e.adresse, begonnen });
  }, [setEigen]);
  // Merkt in begonnenMit, ob das Einrichten mit der Phrase zu a begonnen hat,
  // auch fuer den Satz, der schon dasteht: Die Person kann eine verworfene
  // Phrase selbst wieder eingeben.
  function merkeBegonnen(a: string, begonnen: boolean) {
    if (begonnen) begonnenMit.current.add(a);
    else begonnenMit.current.delete(a);
    setVerworfen((v) => (v?.adresse === a ? { ...v, begonnen } : v));
  }
  useEffect(() => {
    walletJetzt.current = signer?.address;
    wechselNr.current++;
    setNeuEinrichten(false);
    setMeldung((m) => (m?.tresor ? ohneWarnung(m) : null));
    // Auch eine eingetippte Phrase galt der vorigen Wallet.
    setPhrase('');
    verwirfEigen();
    zeige(null);
    return () => {
      walletJetzt.current = undefined;
    };
  }, [signer?.address, zeige, verwirfEigen]);

  // Senden aus dem Tresor mit Frist und Freigabe des offenen Sendens, erst
  // wenn die Seite das Ergebnis zeigt (hooks/use-tresor-senden.ts).
  const { senden } = useTresorSenden();

  // Nur das letzte Laden der jetzigen Wallet zeigt etwas an: Eine spaete
  // Antwort oder ein spaetes Neuladen (nach dem Einzahlen oder Einrichten)
  // gaelte sonst fuer die vorige Wallet oder einen entfernten Tresor.
  const ladeNr = useRef(0);
  const laden = useCallback(() => {
    if (!signer || walletJetzt.current !== signer.address) return;
    const nr = ++ladeNr.current;
    const gilt = () => ladeNr.current === nr && walletJetzt.current === signer.address;
    const uhr = setTimeout(() => gilt() && zeige(null, true), LESE_FRIST_MS);
    const antwort = tresorAdresseGelesen(signer.address).then(
      (a) => ({ a, fehlt: false }),
      () => ({ a: null, fehlt: true })
    );
    antwort.then(({ a, fehlt }) => {
      clearTimeout(uhr);
      if (!gilt()) return;
      zeige(a, fehlt, true);
      if (!a) return;
      // Es gibt schon einen Tresor: Eine neue Phrase braucht die Person nicht.
      verwirfEigen();
      setVerworfen((v) => (v?.adresse === a ? null : v));
      tresorStand(a).then((s) => gilt() && setStand(s));
      // Fuer die Gebuehr in der Bestaetigung; ohne Auskunft die volle Gebuehr.
      getWirtschaftKonto(a).then((k) => gilt() && setKonto(k), () => gilt() && setKonto(null));
      Promise.all([
        getBalance(signer.address).catch(() => null),
        getBalance(a).catch(() => null),
        umzugStand(signer.address),
        umzugStand(a),
      ]).then(([bw, bt, uw, ut]) => {
        if (!gilt()) return;
        const umzugOffen = !ut || [uw, ut].some((u) => u?.offen?.neu.toLowerCase() === a.toLowerCase());
        setMensch({
          walletMensch: bw?.is_human === true,
          tresorMensch: bt?.is_human === true || (!bt || umzugOffen ? null : false),
          pqAb: uw?.pqAb ?? 0,
          tresorCode: (ut?.codeSeit ?? 0) > 0,
        });
      });
    });
  }, [signer, zeige, verwirfEigen]);
  useFocusEffect(laden);

  const jetzt = Math.floor(Date.now() / 1000);
  const ab = stand?.ab ?? 0;
  const aktiv = ab > 0 && ab <= jetzt;

  /**
   * Meldet neu. Die Warnung eines unfertigen Entfernens bleibt darunter stehen,
   * bis der Tresor wieder eingerichtet oder entfernt ist oder die Wallet
   * wechselt. seedDa: Eben hat der Tresor unterschrieben, sein Schluessel liegt
   * also noch hier. Dann bleibt sie nur, solange das Entfernen noch laeuft.
   */
  const melde = (neu: Meldung, seedDa = false) =>
    setMeldung((m) => {
      const halb = unfertig(m);
      return { ...neu, halb: halb && !(seedDa && !haengt.current.has(halb)) ? halb : undefined };
    });
  const absage = (text: string) => melde({ ok: false, text });

  function neuOeffnen(an: boolean) {
    setPhrase('');
    setMeldung((m) => unfertig(m) ?? (m?.entfernt ? m : null));
    setNeuEinrichten(an);
  }

  /**
   * Fragt mit text; true nur, wenn die Person knopf drueckt. Solange die Frage
   * offen ist, sperrt die Seite ihre Knoepfe nicht: Kann Android den Dialog
   * nicht zeigen, antwortet er nie, und die Person muss es noch einmal
   * versuchen koennen. Frei werden sie erst nach dem Druck, der gefragt hat:
   * Ein zweiter im selben Moment stellt keine zweite Frage.
   */
  async function fragen(text: string, knopf: string): Promise<boolean> {
    const antwortet = new Promise<boolean>((antwort) => {
      Alert.alert(
        t('tresor.titel'),
        text,
        [
          { text: t('common.cancel'), style: 'cancel', onPress: () => antwort(false) },
          { text: knopf, style: 'destructive', onPress: () => antwort(true) },
        ],
        { onDismiss: () => antwort(false) }
      );
    });
    await null;
    setLaeuft(false);
    const ja = await antwortet;
    if (ja) setLaeuft(true);
    return ja;
  }

  /**
   * Vergisst den Tresor dieser Wallet auf dem Geraet (tresorVergessen), nach
   * einer Frage. Sie nennt Adresse und Guthaben (eben beim Knoten geholt) oder
   * sagt, dass sie sich nicht lesen lassen, und ob das Menschsein dort liegt
   * oder liegen kann. Wechselt die Wallet vor dem Ja oder ist die Seite dann
   * geschlossen, geschieht nichts: Die Frage galt vielleicht einem anderen
   * Tresor, und der Seed gilt fuer das ganze Geraet.
   */
  async function entfernen() {
    if (!signer || laeuftJetzt.current) return;
    const wallet = signer.address;
    setLaeuft(true);
    setMeldung(unfertig);
    const s = adresse ? await tresorStand(adresse) : null;
    if (walletJetzt.current !== wallet) return setLaeuft(false);
    const liegtDort = mensch?.tresorMensch ?? null;
    const frage = [
      adresse ? `${adresse}\n${s ? `${t('tresor.guthaben')}: ${guthabenText(s.guthaben)}` : t('tresor.standUnbekannt')}` : t('tresor.unlesbar'),
      ...(liegtDort === false ? [] : [t(liegtDort ? 'tresor.entfernenMensch' : 'tresor.entfernenMenschUnklar')]),
      t('tresor.entfernenText'),
    ];
    if (!(await fragen(frage.join('\n\n'), t('wallet.remove')))) return;
    if (walletJetzt.current === wallet) await vergessen(wallet);
    else absage(t('common.failedTryAgain'));
    setLaeuft(false);
  }

  /**
   * Der Teil von entfernen nach dem Ja. Ab jetzt kann der Schluessel weg sein:
   * Die Seite zeigt keinen Tresor, in den die Person einzahlen koennte, bis sie
   * neu gelesen hat, was noch da ist; ein Lesen von vorher gilt nicht mehr
   * (ladeNr). Scheitert es oder antwortet das Geraet nicht, sagt sie das und
   * zeigt statt eines noch gemerkten Tresors das Einrichten. Endet das Loeschen
   * erst nach der Frist, liest sie noch einmal. Hat die Wallet gewechselt, steht
   * unter der neuen nichts davon.
   */
  async function vergessen(wallet: string) {
    const fertig: Meldung = { ok: true, text: t('tresor.fertig'), entfernt: true };
    const halb: Meldung = { ok: false, text: t('tresor.entfernenHalb'), entfernt: true };
    const leeren = (fehlt: boolean) => {
      if (walletJetzt.current !== wallet) return false;
      ladeNr.current++;
      zeige(null, fehlt);
      return true;
    };
    const weg = tresorVergessen(wallet);
    leeren(false);
    setMeldung(null);
    setPhrase('');
    try {
      await withTimeout(weg, TIMEOUT_MS, 'tresor_frist');
      if (leeren(false)) setMeldung(fertig);
    } catch (e: any) {
      if (leeren(true)) {
        setMeldung(halb);
        setNeuEinrichten(true);
      }
      if (e?.code === 'TIMEOUT') {
        haengt.current.add(halb);
        const beantwortet = () => haengt.current.delete(halb);
        weg.then(beantwortet, beantwortet);
        // Ein Einrichten wurde abgewiesen, weil dieses Entfernen noch lief.
        const wartet = (m: Meldung | null) => m?.halb === halb && m.text === t('tresor.einrichtenWartet');
        const spaet = () => {
          leeren(false);
          setMeldung((m) => (m === halb || wartet(m) ? fertig : m?.halb === halb ? ohneWarnung(m) : m));
          laden();
        };
        weg.then(spaet, () => {
          setMeldung((m) => (wartet(m) ? halb : m));
          laden();
        });
      }
    }
    laden();
  }

  /** Erzeugt eine eigene Tresor-Phrase und zeigt sie zum Sichern; an = false verwirft sie. */
  function eigenOeffnen(an: boolean) {
    setMeldung(unfertig);
    setGesichert(false);
    setPhrase('');
    if (!an || !signer) return verwirfEigen(true);
    try {
      const p = generateMnemonic();
      setEigen({ phrase: p, adresse: tresorZuPhrase(p, signer.address)!.adresse });
      setVerworfen(null);
    } catch {
      absage(t('common.failedTryAgain'));
    }
  }

  /**
   * Richtet den Tresor mit p ein. neu: p hat die Seite eben erzeugt und mit
   * ihrer Adresse gezeigt. Sonst hat die Person p eingegeben: Gehoert p nicht
   * zur Wallet, fragt die Seite mit der Tresor-Adresse nach, ausser es ist die
   * gemerkte. Einen anderen gemerkten Tresor ersetzt sie nicht (TRESOR_ANDERER).
   */
  async function einrichten(p: string, neu: boolean) {
    if (!signer || laeuftJetzt.current) return;
    const wallet = signer.address;
    const nr = wechselNr.current;
    setPhrase('');
    setLaeuft(true);
    setMeldung(unfertig);
    // Hat die Wallet inzwischen gewechselt, bleibt deren Anzeige, wie sie ist:
    // Was hier herauskam, gilt ihr nicht.
    const hier = () => walletJetzt.current === wallet;
    // Seit dem Druck nicht gewechselt, auch nicht hin und zurueck: Danach zeigt
    // die Seite die Phrase nicht mehr.
    const unveraendert = () => hier() && wechselNr.current === nr;
    // Ein Ja, das erst nach einem Wechsel kommt, galt der vorigen Wallet; es
    // ersetzte sonst den Tresor der neuen.
    const frage = async (text: string, knopf: string) => {
      if (!unveraendert() || !(await fragen(text, knopf))) return false;
      if (unveraendert()) return true;
      absage(t('common.failedTryAgain'));
      return false;
    };
    // Vorher geholt: Entfernt die Person waehrenddessen eine Wallet oder einen Tresor, entsteht keiner.
    const marke = tresorMarke();
    let begonnen: string | null = null;
    try {
      const r = tresorZuPhrase(p, wallet);
      if (r && !neu && !r.vonWallet && r.adresse !== adresse) {
        if (adresse) throw new Error(TRESOR_ANDERER);
        if (!(await frage(`${r.adresse}\n\n${t('tresor.eigenFrage')}`, t('tresor.einrichtenKnopf')))) return;
      }
      if (r && (await tresorAndererWallet(wallet)) && !(await frage(t('tresor.fremdText'), t('tresor.fremdKnopf')))) return;
      // Gewechselt oder geschlossen, waehrend das Geraet noch antwortete.
      if (!unveraendert()) return;
      if (r && !begonnenMit.current.has(r.adresse)) merkeBegonnen((begonnen = r.adresse), true);
      const a = !r ? null : r.vonWallet ? await tresorEinrichten(p, wallet, marke) : await tresorEinrichtenEigen(p, wallet, r.adresse, neu, marke);
      if (!hier()) return;
      if (!a) absage(t('tresor.phraseUngueltig'));
      else {
        setMeldung(null);
        setNeuEinrichten(false);
        setEigen(null);
        setVerworfen(null);
        setGelesen(false);
        laden();
      }
    } catch (e: any) {
      // Diese beiden kommen, bevor die Bibliothek etwas schreibt.
      if (begonnen && (e?.message === TRESOR_WARTET || e?.message === TRESOR_ANDERER)) merkeBegonnen(begonnen, false);
      if (!hier()) return;
      if (e?.message === TRESOR_WARTET) absage(t('tresor.einrichtenWartet'));
      else if (e?.message === TRESOR_ANDERER) {
        // Diese neue Phrase kann hier kein Tresor mehr werden.
        setEigen(null);
        absage(t('tresor.anderer'));
      }
      else if (e?.message === TRESOR_ENTFERNT) absage(t('tresor.einrichtenEntfernt'));
      else absage(t('tresor.fehler').replace('{grund}', fehlerMeldung(e, WALLET_MELDUNG_MAX)));
      // Das Einrichten loescht den alten Schluessel, bevor es den neuen ablegt.
      // Bis die Seite neu gelesen hat, was noch da ist, zeigt sie keinen Tresor,
      // in den die Person einzahlen koennte.
      zeige(null, unlesbar);
      laden();
    } finally {
      setLaeuft(false);
    }
  }

  // Oeffnen zwei schnelle Druecke zwei Fragen derselben Art, zahlt nur das
  // erste Ja: Es gilt fuer alle Fragen dieser Art bis dahin. Gibt true, wenn das
  // Ja gilt.
  const zahlFragen = useRef({ einzahlen: { nr: 0, bejahtBis: 0 }, senden: { nr: 0, bejahtBis: 0 } });
  function neueFrage(art: 'einzahlen' | 'senden'): () => boolean {
    const f = zahlFragen.current[art];
    const nr = ++f.nr;
    return () => {
      if (nr <= f.bejahtBis) return false;
      f.bejahtBis = f.nr;
      return true;
    };
  }

  // Der Empfaenger ist hier der eigene Tresor: Nimmt er nicht mehr an, hilft der
  // Umzug des Menschseins (tresor.einzahlenVoll), kein Unternehmenskonto.
  function hineinLegen() {
    if (!signer || !adresse) return;
    const wei = parseAEQToWei(einzahlen.replace(',', '.'));
    if (wei === null || wei <= 0n) {
      melde({ ok: false, text: t('wallet.enterAmount') });
      return;
    }
    const marke = tresorMarke();
    const jaGilt = neueFrage('einzahlen');
    Alert.alert(t('tresor.einzahlen'), t('tresor.bestaetigen').replace('{betrag}', einzahlen).replace('{an}', adresse), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('tresor.einzahlenKnopf'),
        onPress: async () => {
          if (!jaGilt()) return;
          // Inzwischen hat die Person einen Tresor entfernt oder damit begonnen
          // (sein Schluessel kann weg sein, auch wenn die Adresse noch gemerkt
          // ist), oder die Seite zeigt diesen oder diese Wallet nicht mehr.
          if (tresorMarke() !== marke || adresseJetzt.current !== adresse || walletJetzt.current !== signer.address) {
            absage(t('common.failedTryAgain'));
            return;
          }
          setLaeuft(true);
          setMeldung(unfertig);
          try {
            await withTimeout(signer.sendTransaction({ to: adresse, value: wei }), TIMEOUT_MS, t('trade.signTimeout'));
            setEinzahlen('');
            melde({ ok: true, text: t('tresor.fertig'), tresor: adresse });
            setTimeout(laden, 3000);
          } catch (e: any) {
            melde({ ok: false, text: fehlerArt(e) === 'freieAdresseVoll' ? t('tresor.einzahlenVoll') : sendeFehlerText(e, t), tresor: adresse });
          } finally {
            setLaeuft(false);
          }
        },
      },
    ]);
  }

  function heraus() {
    if (!signer || !adresse) return;
    const wallet = signer.address;
    const von = adresse;
    const p = pruefeSenden({ an, betrag, eigene: [wallet, adresse], guthaben: stand ? stand.guthaben : null, konto });
    if (!p.ok) {
      melde({ ok: false, text: t(SENDE_FEHLER_TEXT[p.fehler]) });
      return;
    }
    const jaGilt = neueFrage('senden');
    Alert.alert(
      t('tresor.senden'),
      t('wallet.confirmSendDetail', { amount: formatWeiToAEQ(p.wei, 18), fee: betragText(p.gebuehr), total: betragText(p.betrag + p.gebuehr), address: p.an }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('tresor.sendenKnopf'),
          onPress: async () => {
            if (!jaGilt()) return;
            // Die Frage nennt nicht, aus welchem Tresor: Zeigt die Seite
            // inzwischen eine andere Wallet, sendet das Ja nichts.
            if (walletJetzt.current !== wallet) return absage(t('common.failedTryAgain'));
            setLaeuft(true);
            setMeldung(unfertig);
            try {
              await senden(p.an, p.wei, von, (r) => {
                if (r === 'unklar') {
                  // Eingereicht sein kann die Ueberweisung trotzdem.
                  melde({ ok: false, text: t('wallet.unklar'), tresor: von });
                } else if (r.ok) {
                  setAn('');
                  setBetrag('');
                  melde({ ok: true, text: t('tresor.fertig'), tresor: von }, true);
                  setTimeout(laden, 3000);
                } else {
                  if (r.meldung === 'kein_tresor' && walletJetzt.current === wallet) setNeuEinrichten(true);
                  const f = tresorFehler(r);
                  melde({ ok: false, text: t(f.key, f.grund !== undefined ? { grund: f.grund } : undefined), tresor: von });
                  // Ein frueheres Senden ist oder kann gebucht sein: Guthaben
                  // neu laden, damit die Person es pruefen kann.
                  if (r.meldung === 'offen_gebucht' || r.meldung === 'offen_unklar') laden();
                }
              });
            } finally {
              setLaeuft(false);
            }
          },
        },
      ]
    );
  }

  const bereitZumSenden = !laeuft && (stand?.guthaben ?? 0) > 0;
  const entfernenKnopf = (
    <TouchableOpacity style={S.neben} disabled={laeuft || !signer} onPress={entfernen} accessibilityRole="button" testID="tresor-entfernen">
      <Text style={S.nebenText}>{t('tresor.entfernenKnopf')}</Text>
    </TouchableOpacity>
  );

  // Ohne Phrase der Wallet in dieser App steht das Anlegen einer eigenen vorn.
  // Es erscheint erst, wenn das Geraet gesagt hat, dass hier kein Tresor ist.
  const extern = mode === 'walletconnect';
  const eigenAnlegen = gelesen && !adresse && !unlesbar && (
    <View>
      <Text style={S.hinweis}>{t('tresor.eigenHinweis')}</Text>
      <TouchableOpacity
        style={extern ? [S.knopf, (laeuft || !signer) && S.aus] : S.neben}
        disabled={laeuft || !signer}
        onPress={() => eigenOeffnen(true)}
        accessibilityRole="button"
        testID="tresor-eigen"
      >
        <Text style={extern ? S.knopfText : S.nebenText}>{t('tresor.eigenKnopf')}</Text>
      </TouchableOpacity>
    </View>
  );

  return (
    <SafeAreaView style={S.flex} edges={['top']}>
      <ScrollView contentContainerStyle={S.inhalt} keyboardShouldPersistTaps="handled">
        <TouchableOpacity onPress={() => router.back()} accessibilityRole="button">
          <Text style={S.zurueck}>‹ {t('common.cancel')}</Text>
        </TouchableOpacity>
        <Text style={S.titel}>{t('tresor.titel')}</Text>
        <Text style={S.text}>{t('tresor.warum')}</Text>

        {eigen ? (
          <View>
            <PhraseSichern
              phrase={eigen.phrase}
              warnung={t('tresor.eigenWarnung')}
              bestaetigung={t('tresor.eigenGesichert')}
              gesichert={gesichert}
              onGesichert={() => setGesichert((an) => !an)}
              testID="tresor-eigen-gesichert"
            />
            <Text style={S.label}>{t('tresor.adresse')}</Text>
            <TouchableOpacity onPress={() => Clipboard.setStringAsync(eigen.adresse)} accessibilityRole="button">
              <Text style={S.adresse} selectable>
                {eigen.adresse}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[S.knopf, (laeuft || !gesichert) && S.aus]}
              disabled={laeuft || !gesichert}
              onPress={() => einrichten(eigen.phrase, true)}
              accessibilityRole="button"
              testID="tresor-eigen-einrichten"
            >
              <Text style={S.knopfText}>{t('tresor.einrichtenKnopf')}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={S.neben} disabled={laeuft} onPress={() => eigenOeffnen(false)} accessibilityRole="button" testID="tresor-eigen-zurueck">
              <Text style={S.nebenText}>{t('common.cancel')}</Text>
            </TouchableOpacity>
          </View>
        ) : !adresse || neuEinrichten ? (
          <View>
            {extern ? eigenAnlegen : null}
            {!adresse && unlesbar ? <Text style={S.fehler}>{t('tresor.unlesbar')}</Text> : null}
            <Text style={S.hinweis}>{t(adresse ? 'tresor.neuHinweis' : extern ? 'tresor.eigenEingabe' : 'tresor.einrichtenHinweis')}</Text>
            <PhraseVerborgen />
            <TextInput
              style={S.eingabe}
              value={phrase}
              onChangeText={setPhrase}
              placeholder={t('pq.phrasePlatzhalter')}
              placeholderTextColor={theme.muted}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              spellCheck={false}
              importantForAutofill="no"
              multiline
              testID="tresor-phrase"
            />
            <TouchableOpacity
              style={[S.knopf, (laeuft || !signer || phrase.trim().split(/\s+/).length < 12) && S.aus]}
              disabled={laeuft || !signer || phrase.trim().split(/\s+/).length < 12}
              onPress={() => einrichten(phrase, false)}
              accessibilityRole="button"
              testID="tresor-einrichten"
            >
              <Text style={S.knopfText}>{t('tresor.einrichtenKnopf')}</Text>
            </TouchableOpacity>
            {adresse ? (
              <TouchableOpacity style={S.neben} disabled={laeuft} onPress={() => neuOeffnen(false)} accessibilityRole="button" testID="tresor-neu-zurueck">
                <Text style={S.nebenText}>{t('common.cancel')}</Text>
              </TouchableOpacity>
            ) : null}
            {extern ? null : eigenAnlegen}
            {adresse || unlesbar ? entfernenKnopf : null}
          </View>
        ) : (
          <View>
            <Text style={S.label}>{t('tresor.adresse')}</Text>
            <TouchableOpacity onPress={() => Clipboard.setStringAsync(adresse)} accessibilityRole="button">
              <Text style={S.adresse} selectable>
                {adresse}
              </Text>
            </TouchableOpacity>
            <Text style={S.label}>{t('tresor.guthaben')}</Text>
            <Text style={S.guthaben}>{stand ? guthabenText(stand.guthaben) : '—'}</Text>

            {!aktiv ? (
              <Text style={S.hinweis}>
                {ab ? t('tresor.inaktiv').replace('{datum}', new Date(ab * 1000).toLocaleString()) : t('tresor.inaktiv').replace('{datum}', '—')}
              </Text>
            ) : null}

            {/* Stufe 3.6: Menschsein und Grundeinkommen im Tresor. */}
            {mensch?.tresorMensch ? (
              <View testID="tresor-mensch-da">
                <Text style={S.abschnitt}>{t('tresor.menschTitel')}</Text>
                <Text style={S.text}>{t('tresor.menschDa')}</Text>
                <TouchableOpacity
                  style={S.knopf}
                  onPress={() => router.push('/biometric-capture?zweck=lebensnachweis&ziel=tresor')}
                  accessibilityRole="button"
                >
                  <Text style={S.knopfText}>{t('tresor.lnKnopf')}</Text>
                </TouchableOpacity>
                {!mensch.tresorCode ? (
                  <TouchableOpacity
                    style={S.knopf}
                    onPress={() => router.push('/wiederherstellungscode?ziel=tresor')}
                    accessibilityRole="button"
                    testID="tresor-code"
                  >
                    <Text style={S.knopfText}>{t('tresor.codeKnopf')}</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            ) : mensch?.walletMensch && mensch.pqAb > 0 && mensch.pqAb <= jetzt ? (
              <View testID="tresor-mensch-umziehen">
                <Text style={S.abschnitt}>{t('tresor.menschTitel')}</Text>
                <Text style={S.text}>{t('tresor.menschText')}</Text>
                <TouchableOpacity style={S.knopf} onPress={() => router.push('/umzug?ziel=tresor')} accessibilityRole="button">
                  <Text style={S.knopfText}>{t('tresor.menschKnopf')}</Text>
                </TouchableOpacity>
              </View>
            ) : null}

            <Text style={S.abschnitt}>{t('tresor.einzahlen')}</Text>
            <TextInput
              style={S.feld}
              value={einzahlen}
              onChangeText={setEinzahlen}
              placeholder={t('tresor.betrag')}
              placeholderTextColor={theme.muted}
              keyboardType="decimal-pad"
              testID="tresor-einzahlen-betrag"
            />
            <TouchableOpacity style={[S.knopf, (laeuft || !signer) && S.aus]} disabled={laeuft || !signer} onPress={hineinLegen} accessibilityRole="button" testID="tresor-einzahlen">
              <Text style={S.knopfText}>{t('tresor.einzahlenKnopf')}</Text>
            </TouchableOpacity>

            {aktiv ? (
              <View>
                <Text style={S.abschnitt}>{t('tresor.senden')}</Text>
                <TextInput
                  style={S.feld}
                  value={an}
                  onChangeText={setAn}
                  placeholder={t('tresor.an')}
                  placeholderTextColor={theme.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  testID="tresor-an"
                />
                <TextInput
                  style={S.feld}
                  value={betrag}
                  onChangeText={setBetrag}
                  placeholder={t('tresor.betrag')}
                  placeholderTextColor={theme.muted}
                  keyboardType="decimal-pad"
                  testID="tresor-betrag"
                />
                <TouchableOpacity
                  style={[S.knopf, !bereitZumSenden && S.aus]}
                  disabled={!bereitZumSenden}
                  onPress={heraus}
                  accessibilityRole="button"
                  testID="tresor-senden"
                >
                  <Text style={S.knopfText}>{t('tresor.sendenKnopf')}</Text>
                </TouchableOpacity>
              </View>
            ) : null}

            <TouchableOpacity style={S.neben} disabled={laeuft} onPress={() => neuOeffnen(true)} accessibilityRole="button" testID="tresor-neu">
              <Text style={S.nebenText}>{t('tresor.neuKnopf')}</Text>
            </TouchableOpacity>
            {entfernenKnopf}
          </View>
        )}

        {laeuft ? <ActivityIndicator color={theme.accent} style={S.abstand} /> : null}
        {meldung ? (
          <Text style={meldung.ok ? S.gut : S.fehler}>
            {meldung.tresor && meldung.tresor !== adresse ? `${kurzeAdresse(meldung.tresor)}: ${meldung.text}` : meldung.text}
          </Text>
        ) : null}
        {meldung?.halb ? <Text style={S.fehler}>{meldung.halb.text}</Text> : null}
        {verworfen ? (
          <Text style={S.fehler}>
            {verworfen.begonnen ? `${kurzeAdresse(verworfen.adresse)}: ${t('tresor.eigenBehalten')}` : t('tresor.eigenVerworfen')}
          </Text>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const S = StyleSheet.create({
  flex: { flex: 1, backgroundColor: theme.bg },
  inhalt: { padding: 20, paddingBottom: 60 },
  zurueck: { color: theme.muted, fontSize: 15, marginBottom: 12 },
  titel: { color: theme.text, fontSize: 22, fontWeight: '800', marginBottom: 10 },
  text: { color: theme.text, fontSize: 15, lineHeight: 22, marginBottom: 10 },
  hinweis: { color: theme.muted, fontSize: 14, lineHeight: 20, marginVertical: 10 },
  label: { color: theme.muted, fontSize: 13, marginTop: 12 },
  adresse: { color: theme.text, fontFamily: theme.fontMono, fontSize: 13, marginTop: 4 },
  guthaben: { color: theme.text, fontSize: 22, fontWeight: '700', marginTop: 4 },
  abschnitt: { color: theme.text, fontSize: 16, fontWeight: '700', marginTop: 22 },
  eingabe: {
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 12,
    padding: 12,
    minHeight: 90,
    color: theme.text,
    fontSize: 15,
    backgroundColor: theme.card,
    textAlignVertical: 'top',
  },
  feld: { borderWidth: 1, borderColor: theme.border, borderRadius: 12, padding: 12, color: theme.text, fontSize: 15, backgroundColor: theme.card, marginTop: 8 },
  knopf: { marginTop: 12, backgroundColor: theme.accent, borderRadius: theme.radiusPill, paddingVertical: 13, alignItems: 'center' },
  knopfText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  neben: { marginTop: 24, paddingVertical: 10, alignItems: 'center' },
  nebenText: { color: theme.muted, fontSize: 14, textDecorationLine: 'underline' },
  aus: { opacity: 0.45 },
  abstand: { marginTop: 14 },
  gut: { color: theme.neon, fontSize: 15, marginTop: 12, fontWeight: '600' },
  fehler: { color: theme.red, fontSize: 14, marginTop: 12 },
});
