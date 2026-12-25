import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import QRCode from 'react-native-qrcode-svg';
import { useLanguage, type TranslationKey } from '@/contexts/LanguageContext';
import {
  abholen,
  bestellungAnzeigen,
  einloesen,
  neu,
  ipfandZurueck,
  pfaenderHolen,
  pfandVorBindung,
  neuWegB,
  standardUmgebung,
  stelleLesen,
  validatorenLesen,
  vergessen,
  zustandAnzeigen,
  type Vorlage,
  SCHLUESSEL_WEG,
} from '@/lib/quantenSInhaberin';
import { QuantenSFehler, type Bestellung, type QuantenSArt, type QuantenSCode } from '@/lib/quantenS';
import type { PfandEintrag } from '@/lib/quantenSPfandListe';
import { paketAbholen, type PaketWarten } from '@/lib/quantenSInhaberinPaket';
import { annahmeWegBStand, annehmenWegB, istWegBVorlage, oeffnungenAnfordern, oeffnungenSammeln } from '@/lib/quantenSStelleWegB';
import { annehmenAlsStelle, stelleKennung, stelleSchluesselHolen, validatorKennung, type AnnahmeErgebnis, type AnnahmeSchritt } from '@/lib/quantenSStelle';
import { adresseVon, fehlerMeldung } from '@/lib/quantenS';
import { nachweisAbwarten } from '@/lib/quantenSNachweis';
import { nachweisFuehren, nachweiseAufraeumen, type NachweisLage, type NachweisSchritt } from '@/lib/quantenSStelleNachweis';
import { aeqText } from '@/lib/quantenW';
import { hasStoredWallet, unlockWallet } from '@/lib/wallet';
import { QrScanner } from '@/components/QrScanner';
import { theme, goldTint, goldTintBorder } from '@/constants/aequitas-theme';

// Quantengeld S: die App als Inhaberin eines Tokens (lib/quantenSInhaberin.ts).
// Drei Schritte: bestellen (Bestellung an den Ausgeber), abholen (nur mit K,
// direkt bei den Validatoren), einloesen (Vorlage als QR fuer die Stelle).
// Dazu die App als Annahmestelle (lib/quantenSStelle.ts): eigene Kennung
// zeigen, Vorlage per QR annehmen und einloesen, der Wert geht an dieses Konto.
// Jede Pruefung steht in lib/quantenS*.ts; die Seite zeigt nur und reicht durch.
type Anzeige = Awaited<ReturnType<typeof zustandAnzeigen>>;
const QR_MAX = 2900;

/**
 * Nr. 140: Text je festem Code der Bibliothek (QuantenSFehler.code). Die
 * Meldungen der Bibliothek selbst sind deutsch; ohne Code zeigt die Seite sie
 * wie in grundText beschrieben.
 */
const GRUND_TEXT: Record<QuantenSCode, TranslationKey> = {
  anker_beschaedigt: 'node.qtGrundAnker',
  chiffrat_ausgetauscht: 'node.qtGrundChiffrat',
  rest_ohne_anker: 'node.qtGrundRest',
  zustand_unlesbar: 'node.qtGrundForm',
  keine_ablage: 'node.qtGrundAblage',
  kein_schluessel: 'node.qtGrundSchluessel',
};

/** Nr. 140 Teil 2: Text je Art eines Fehlers der Bibliothek (QuantenSFehler.art). */
const ART_TEXT: Record<QuantenSArt, TranslationKey> = {
  netz: 'node.qtArtNetz',
  antwort: 'node.qtArtAntwort',
  eingabe: 'node.qtArtEingabe',
  reihenfolge: 'node.qtArtReihenfolge',
  kette: 'node.qtArtKette',
  pruefung: 'node.qtArtPruefung',
  geraet: 'node.qtArtGeraet',
};

/** Nr. 140 Teil 2b: Text je Grund, warum paketAbholen noch wartet (PaketWarten). */
const WARTEN_TEXT: Record<PaketWarten, TranslationKey> = {
  kette: 'node.qbWartenKette',
  ungueltig: 'node.qbWartenUngueltig',
  keins: 'node.qbWartenKeins',
};

/**
 * Grund eines Fehlers: die Meldung (fehlerMeldung) und, wenn die Bibliothek sie gesetzt hat,
 * ihr bekannter Code und ihre bekannte Art. Code und Art kommen nur aus einem
 * QuantenSFehler, nur als Text und nur, wenn GRUND_TEXT oder ART_TEXT sie als
 * eigenen Schluessel fuehrt; ein anderer Fehler mit solchen Feldern gibt nur
 * seine Meldung.
 */
type Grund = { text: string; code?: QuantenSCode; art?: QuantenSArt };
function grundAus(e: unknown): Grund {
  const g: Grund = { text: fehlerMeldung(e) };
  if (!(e instanceof QuantenSFehler)) return g;
  if (typeof e.code === 'string' && Object.prototype.hasOwnProperty.call(GRUND_TEXT, e.code)) g.code = e.code;
  if (typeof e.art === 'string' && Object.prototype.hasOwnProperty.call(ART_TEXT, e.art)) g.art = e.art;
  return g;
}

export default function QuantenToken() {
  const { t, lang } = useLanguage();
  const u = React.useMemo(() => standardUmgebung(), []);
  const [zustand, setZustand] = useState<Anzeige>(null);
  // Nr. 138: Der Zustand der Inhaberin ist nicht lesbar (zustandAnzeigen wirft,
  // etwa wenn nur noch ein Chiffrat ohne Anker in der Ablage liegt). Dann ist
  // offen, ob es einen Token gibt: Die Seite zeigt das mit dem Grund
  // (grundText), bietet keine neue Bestellung an und "Vergessen" nur mit
  // eigener Rueckfrage. null = lesbar.
  const [unlesbar, setUnlesbar] = useState<Grund | null>(null);
  // Die offene Bestellung liess sich nicht lesen (Grund), der Zustand aber schon.
  const [bestellungFehler, setBestellungFehler] = useState<Grund | null>(null);
  const [n, setN] = useState('1104');
  const [v, setV] = useState('1');
  const [stelle0, setStelle0] = useState('');
  const [stelle1, setStelle1] = useState('');
  const [bestellung, setBestellung] = useState<Bestellung | null>(null);
  const [k, setK] = useState('');
  const [validatoren, setValidatoren] = useState('');
  // R8: Basen an die Validatoren verschluesseln (dieselbe Validatorenliste wie beim Abholen).
  const [verschluesseln, setVerschluesseln] = useState(false);
  const [vorlage, setVorlage] = useState<Vorlage | null>(null);
  const [laeuft, setLaeuft] = useState<string | null>(null);
  const [meldung, setMeldung] = useState<{ ok: boolean; text: string } | null>(null);
  const [kennung, setKennung] = useState<string | null>(null);
  // Nr. 135: der Schluessel der Annahmestelle ist nicht mehr lesbar; die
  // Rueckfrage zeigt einen eigenen Knopf, nur der legt einen neuen an.
  const [stelleWeg, setStelleWeg] = useState(false);
  const [stelleValidatoren, setStelleValidatoren] = useState('');
  const [scannen, setScannen] = useState(false);
  const [annahme, setAnnahme] = useState<AnnahmeErgebnis | null>(null);
  // Weg B (4c-3c/d): Bestellung zu K des Ausgebers; Annahme über den Briefkasten.
  const [wegB, setWegB] = useState(false);
  const [kWegB, setKWegB] = useState('');
  const [annahmeB, setAnnahmeB] = useState<{ k: string; b: 0 | 1; v: number } | null>(null);
  const [fehlenB, setFehlenB] = useState<number[] | null>(null);
  const [scanB, setScanB] = useState(false);
  // P3/P5b: Pfaender der Inhaberin, die noch auf der Kette liegen (auch zu Token, die nicht mehr im Geraet sind).
  const [pfaender, setPfaender] = useState<PfandEintrag[]>([]);
  const [pfandGeholt, setPfandGeholt] = useState(false);
  // P5c: Nachweise einer Faelschung, die diese Stelle fuehren kann (null = noch nicht geprueft).
  const [nachweise, setNachweise] = useState<{ k: string; lage: NachweisLage }[] | null>(null);

  // Drei getrennte Lesevorgaenge: Scheitert das Lesen der Bestellung oder des
  // Pfands (etwa das Netz), bleibt der gelesene Zustand stehen. Nur wenn der
  // Zustand selbst nicht lesbar ist, gilt die Seite als "nicht lesbar"; nie
  // zeigt ein Lesefehler "keine Bestellung".
  const laden = useCallback(async () => {
    let z: Anzeige = null;
    try {
      z = await zustandAnzeigen(u);
      setZustand(z);
      setUnlesbar(null);
    } catch (e: unknown) {
      setZustand(null);
      setUnlesbar(grundAus(e));
    }
    // Eine offene Bestellung (noch kein Token) wieder zeigen, etwa nach einem Neustart.
    if (z && !z.k) {
      try {
        setBestellung(await bestellungAnzeigen(u));
        setBestellungFehler(null);
      } catch (e: unknown) {
        setBestellung(null);
        setBestellungFehler(grundAus(e));
      }
    } else {
      setBestellungFehler(null);
    }
    try {
      setAnnahmeB(await annahmeWegBStand(u));
    } catch {
      setAnnahmeB(null);
    }
    // Pfaender der Inhaberin: Was faellig ist, holt pfaenderHolen von allein
    // zurueck; die Kette prueft Frist und Empfaenger selbst. Ist die Liste nicht
    // zu lesen, zeigt die Seite kein Pfand.
    try {
      const { geholt, offen } = await pfaenderHolen(u);
      setPfaender(offen);
      if (geholt.length > 0) setPfandGeholt(true);
    } catch {
      setPfaender([]);
    }
  }, [u]);
  useFocusEffect(useCallback(() => void laden(), [laden]));

  // Ein Grund mit bekanntem Code (GRUND_TEXT) und SCHLUESSEL_WEG (ein fester
  // deutscher Text) erscheinen im Text der gewaehlten Sprache. Ohne Meldung
  // erscheint der Text der Art in jeder Sprache; ohne Meldung und ohne Art
  // bleibt der Grund leer. Mit Meldung erscheint der Grund auf Deutsch als
  // die Meldung des Fehlers; in jeder anderen Sprache als der Text seiner Art
  // (ohne bekannte Art: qtArtUnbekannt) und darunter die Meldung als
  // technische Angabe.
  const grundText = (g: Grund): string => {
    if (g.code !== undefined) return t(GRUND_TEXT[g.code]);
    if (g.text === SCHLUESSEL_WEG) return t('node.qtSchluesselWeg');
    if (g.text === '') return g.art !== undefined ? t(ART_TEXT[g.art]) : '';
    if (lang === 'de') return g.text;
    const art = t(g.art !== undefined ? ART_TEXT[g.art] : 'node.qtArtUnbekannt');
    return `${art}\n${t('node.qtTechnisch')} ${g.text}`;
  };

  const schritt = async (name: string, f: () => Promise<void>) => {
    setLaeuft(name);
    setMeldung(null);
    try {
      await f();
    } catch (e: unknown) {
      const grund = grundText(grundAus(e));
      const text = `${t('node.qtFehler')} ${grund}`.trim();
      setMeldung({ ok: false, text });
      // Auch als Fenster: die Meldung unten auf der Seite sieht man nicht, wenn
      // man weiter oben auf einen Knopf getippt hat.
      Alert.alert(t('node.qtFehler'), grund);
    } finally {
      setLaeuft(null);
      void laden();
    }
  };

  const anlegen = () =>
    schritt('neu', async () => {
      const stellen: [ReturnType<typeof stelleLesen>, ReturnType<typeof stelleLesen>] = [stelleLesen(stelle0), stelleLesen(stelle1)];
      const best = wegB ? await neuWegB(u, Number(n), kWegB, stellen) : await neu(u, Number(n), Number(v), stellen, verschluesseln ? validatorenLesen(validatoren) : undefined);
      setBestellung(best);
      setVorlage(null);
      setMeldung({ ok: true, text: t('node.qtAngelegt') });
    });
  const holen = () =>
    schritt('abholen', async () => {
      await abholen(u, k, validatorenLesen(validatoren));
      setMeldung({ ok: true, text: t('node.qtAbgeholt') });
    });
  const paketHolen = () =>
    schritt('paket', async () => {
      const r = await paketAbholen(u);
      if (r.stand === 'angenommen') {
        setMeldung({ ok: true, text: t('node.qtAbgeholt') });
        return;
      }
      // Der Grund des Wartens kommt als fester Wert und erscheint im Text der Sprache.
      const grund = Object.prototype.hasOwnProperty.call(WARTEN_TEXT, r.warten) ? t(WARTEN_TEXT[r.warten]) : '';
      setMeldung({ ok: false, text: t('node.qbPaketWarten').replace('{grund}', grund) });
    });
  const aeq = (mikro: number) => (mikro / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 6 });
  const bestaetigt = (titel: string, text: string, knopf: string) =>
    new Promise<boolean>((fertig) =>
      Alert.alert(titel, text, [
        { text: t('common.cancel'), style: 'cancel', onPress: () => fertig(false) },
        { text: knopf, onPress: () => fertig(true) },
      ]),
    );
  const vorlegen = (b: 0 | 1) =>
    schritt('einloesen', async () => {
      // P3/P5b: ab dem Stichtag der Pfaender nimmt die Bindung die Deckung als
      // Pfand -- von der Menschen-Wallet, erst nach ausdruecklicher Bestaetigung.
      const pv = await pfandVorBindung(u);
      let pfand: Parameters<typeof einloesen>[3];
      if (pv.noetig) {
        if (!(await bestaetigt(t('node.qtPfandTitel'), t('node.qtPfandText').replace('{aeq}', aeq(pv.betrag)), t('node.qtPfandGeben')))) return;
        const mensch = await unlockWallet();
        pfand = { betrag: pv.betrag, geber: { adresse: mensch.address, unterschreiben: (m: string) => mensch.signMessage(m) } };
      }
      const vl = await einloesen(
        u,
        b,
        (s) => setMeldung({ ok: true, text: t(s === 'binden' ? 'node.qtBinden' : s === 'waehlen' ? 'node.qtWaehlen' : 'node.qtVorlageFertig') }),
        pfand,
      );
      setVorlage(vl);
    });
  // Von Hand, wenn es von allein nicht ging: Die Meldung nennt dann den Grund.
  const pfandZurueckholen = (kPfand: string) =>
    schritt('ipfand', async () => {
      await ipfandZurueck(u, kPfand);
      setPfandGeholt(true);
    });
  // Eingabehilfen: der Validator-Dienst des eigenen Knotens (C1) und das eigene Konto.
  const c1 = (ziel: 'stelle0' | 'validatoren' | 'stelleValidatoren') =>
    schritt('c1', async () => {
      const k = await validatorKennung(u);
      if (ziel === 'stelle0') setStelle0(k.stelle);
      else if (ziel === 'validatoren') setValidatoren(k.validator);
      else setStelleValidatoren(k.validator);
    });
  // Schluessel der Annahmestelle: die Wallet der App, sonst ein eigener des Geraets.
  // Ist der eigene nicht mehr lesbar (SCHLUESSEL_WEG), zeigt die Seite die
  // Rueckfrage; einen neuen legt nur stelleNeu an (neuAnlegen genau true).
  const stelleSchluessel = async (neuAnlegen?: boolean) => {
    let s: Awaited<ReturnType<typeof stelleSchluesselHolen>>;
    try {
      s = await stelleSchluesselHolen(u, { vorhanden: hasStoredWallet, entsperren: unlockWallet }, { neuAnlegen: neuAnlegen === true });
    } catch (e) {
      if (e instanceof Error && e.message === SCHLUESSEL_WEG) setStelleWeg(true);
      throw e;
    }
    setStelleWeg(false);
    if (s.quelle === 'geraet') setMeldung({ ok: true, text: t('node.qtGeraeteStelle').replace('{adresse}', adresseVon(s.schluessel)) });
    return s.schluessel;
  };
  const stelleNeu = () =>
    schritt('stelleNeu', async () => {
      setKennung(stelleKennung(await stelleSchluessel(true)));
    });
  const meinKonto = () =>
    schritt('konto', async () => {
      setStelle1(stelleKennung(await stelleSchluessel()));
    });
  const kennungZeigen = () =>
    schritt('kennung', async () => {
      setKennung(stelleKennung(await stelleSchluessel()));
    });
  const SCHRITT_TEXT: Record<AnnahmeSchritt, string> = {
    pruefen: 'node.qtAPruefen', blaetter: 'node.qtABlaetter', oeffnung: 'node.qtAOeffnung', anmelden: 'node.qtAAnmelden', urteil: 'node.qtAUrteil',
  };
  const annehmen = (text: string) => {
    setScannen(false);
    void schritt('annahme', async () => {
      setAnnahme(null);
      const schl = await stelleSchluessel();
      // Weg B: die Gelosten sind Handys -- erst die Öffnungen über den Briefkasten anfordern.
      if (scanB) {
        if (!istWegBVorlage(text)) throw new Error(t('node.qbKeineWegB'));
        const r = await oeffnungenAnfordern(u, schl, text);
        setFehlenB(null);
        setMeldung({ ok: true, text: t('node.qbAngefordert').replace('{n}', String(r.gesendet.length)) });
        return;
      }
      const erg = await annehmenAlsStelle(u, schl, text, validatorenLesen(stelleValidatoren), (s) =>
        setMeldung({ ok: true, text: t(SCHRITT_TEXT[s] as any) }),
      );
      setAnnahme(erg);
      setMeldung({
        ok: erg.urteil === 'eingeloest',
        text: t('node.qtAErgebnis').replace('{urteil}', erg.urteil ?? '?').replace('{vorab}', erg.vorab).replace('{fehler}', String(erg.fehler)).replace('{treffer}', String(erg.treffer)),
      });
    });
  };

  const sammelnB = () =>
    schritt('sammeln', async () => {
      const r = await oeffnungenSammeln(u, await stelleSchluessel());
      setFehlenB(r.fehlen);
      setMeldung({ ok: true, text: r.fehlen.length ? t('node.qbFehlen').replace('{liste}', r.fehlen.join(', ')) : t('node.qbAlleDa') });
    });
  const annehmenB = () =>
    schritt('annahme', async () => {
      setAnnahme(null);
      const erg = await annehmenWegB(u, await stelleSchluessel(), (s) => setMeldung({ ok: true, text: t(SCHRITT_TEXT[s] as any) }));
      setAnnahme(erg);
      setMeldung({
        ok: erg.urteil === 'eingeloest',
        text: t('node.qtAErgebnis').replace('{urteil}', erg.urteil ?? '?').replace('{vorab}', erg.vorab).replace('{fehler}', String(erg.fehler)).replace('{treffer}', String(erg.treffer)),
      });
    });

  const nachweisPruefen = () =>
    schritt('nachweis', async () => {
      if (!annahme) return;
      setMeldung({ ok: true, text: t('node.qtNachweisWarten') });
      const ber = await nachweisAbwarten(u, annahme.k, validatorenLesen(stelleValidatoren), annahme.wurzel, annahme.proben, 20 * 60_000);
      setMeldung({
        ok: true,
        text: t('node.qtNachweisOk').replace('{n}', String(ber.n)).replace('{fehler}', String(ber.fehler)).replace('{treffer}', String(ber.treffer))
          .replace('{fs}', String(ber.fehler_stelle)).replace('{ts}', String(ber.treffer_stelle)),
      });
    });

  // P5c: Faelschung nachweisen (lib/quantenSStelleNachweis.ts). Erst auf Knopfdruck,
  // denn der Schluessel der Stelle wird dafuer entsperrt.
  const nachweisePruefen = () =>
    schritt('nachweise', async () => {
      const liste = await nachweiseAufraeumen(u, await stelleSchluessel());
      setNachweise(liste);
      setMeldung({ ok: true, text: liste.length ? t('node.qfGefunden').replace('{n}', String(liste.length)) : t('node.qfKeine') });
    });
  const NACHWEIS_TEXT: Record<NachweisSchritt, string> = { pruefen: 'node.qfSPruefen', anmelden: 'node.qfSAnmelden', offenlegen: 'node.qfSOffenlegen' };
  const nachweisFragen = (K: string) =>
    Alert.alert(t('node.qfTitel'), t('node.qfFrage'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('node.qfFuehren'),
        onPress: () =>
          void schritt('faelschung', async () => {
            const erg = await nachweisFuehren(u, await stelleSchluessel(), K, (s, teil) =>
              setMeldung({ ok: true, text: t(NACHWEIS_TEXT[s] as any).replace('{offen}', String(teil?.offen ?? 0)).replace('{von}', String(teil?.von ?? 0)) }),
            );
            setMeldung(erg.urteil === 'faelschung' ? { ok: true, text: t('node.qfOk').replace('{pfand}', aeqText(erg.pfand)) } : { ok: false, text: t('node.qfAbgewiesen') });
            setNachweise((alt) => (alt ? alt.filter((x) => x.k !== K || erg.urteil !== 'faelschung') : alt));
          }),
      },
    ]);

  // Ist der Zustand lesbar, prueft vergessen selbst, ob der Token noch auf der
  // Kette steht, und laesst das dann nicht zu. Ist er nicht lesbar, weil der
  // Anker fehlt oder der Zustand nachweislich nicht wiederherzustellen ist
  // (ZustandVerloren, etwa ein beschaedigter Anker oder ein fehlendes
  // Chiffrat), laesst sich das nicht pruefen: Darum dann eine eigene
  // Rueckfrage, die das sagt, mit eigenem Knopf, und nur von dort ruft die
  // Seite vergessen mit verlorenAufraeumen auf. Ohne die Option loescht
  // vergessen in diesen Faellen nichts, auch wenn der Zustand erst nach dem
  // Laden der Seite unlesbar geworden ist. Ist er aus einem anderen Grund nicht
  // lesbar (etwa ein gesperrter Schluesselbund), wirft vergessen auch mit der
  // Option, und der Fehler steht da.
  const loeschen = () => {
    const ungeprueft = unlesbar !== null;
    Alert.alert(t('node.qtVergessen'), t(ungeprueft ? 'node.qtVergessenUnlesbarFrage' : 'node.qtVergessenFrage'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t(ungeprueft ? 'node.qtVergessenEndgueltig' : 'node.qtVergessen'),
        style: 'destructive',
        onPress: () =>
          void schritt('vergessen', async () => {
            await (ungeprueft ? vergessen(u, { verlorenAufraeumen: true }) : vergessen(u));
            setBestellung(null);
            setVorlage(null);
          }),
      },
    ]);
  };

  const bestellungText = bestellung ? JSON.stringify(bestellung) : '';
  const vorlageText = vorlage ? JSON.stringify(vorlage) : '';
  const beschaeftigt = laeuft !== null;
  return (
    <SafeAreaView style={S.safe} edges={['top']}>
      <ScrollView contentContainerStyle={S.content} keyboardShouldPersistTaps="handled">
        <View style={[S.card, S.hinweisKarte]}>
          <Text style={S.title}>{t('node.qtTitel')}</Text>
          <Text style={S.hinweisText}>{t('node.qtText')}</Text>
        </View>

        <View style={S.card}>
          <Text style={S.title}>{t('node.qtStand')}</Text>
          {unlesbar !== null ? (
            <>
              <Text style={S.fehler}>{t('node.qtUnlesbar')}</Text>
              {grundText(unlesbar) ? <Text style={[S.muted, { marginTop: 6 }]}>{grundText(unlesbar)}</Text> : null}
            </>
          ) : !zustand ? (
            <Text style={S.muted}>{t('node.qtKeiner')}</Text>
          ) : (
            <>
              <Text style={S.body}>{zustand.k ? t('node.qtToken').replace('{k}', zustand.k.slice(0, 12) + '…') : t('node.qtBestellt')}</Text>
              <Text style={S.muted}>{t('node.qtGroesse').replace('{n}', String(zustand.n)).replace('{v}', String(zustand.v))}</Text>
              {zustand.gebunden ? <Text style={S.muted}>{t('node.qwGebunden')}</Text> : null}
              {bestellungFehler !== null ? <Text style={[S.fehler, { marginTop: 6 }]}>{grundText(bestellungFehler)}</Text> : null}
            </>
          )}
        </View>

        {!zustand && unlesbar === null ? (
          <View style={S.card}>
            <Text style={S.title}>{t('node.qtSchritt1')}</Text>
            <Text style={S.body}>{t('node.qtBestellenText')}</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 }}>
              <Text style={[S.label, { flex: 1, marginTop: 0 }]}>{t('node.qbWegB')}</Text>
              <Switch value={wegB} onValueChange={(an) => { setWegB(an); setN(an ? '2822' : '1104'); }} disabled={beschaeftigt} accessibilityLabel={t('node.qbWegB')} />
            </View>
            {wegB ? (
              <>
                <Text style={S.muted}>{t('node.qbWegBText')}</Text>
                <Text style={S.label}>{t('node.qbK')}</Text>
                <TextInput style={S.input} value={kWegB} onChangeText={(x) => setKWegB(x.replace(/[^0-9a-fA-F]/g, '').slice(0, 64).toLowerCase())} autoCapitalize="none" autoCorrect={false} maxLength={64} placeholder="K" placeholderTextColor={theme.muted} />
              </>
            ) : null}
            <Text style={S.label}>n</Text>
            <TextInput style={S.input} value={n} onChangeText={(x) => setN(x.replace(/[^0-9]/g, ''))} keyboardType="number-pad" maxLength={5} />
            {!wegB ? (
              <>
                <Text style={S.label}>v</Text>
                <TextInput style={S.input} value={v} onChangeText={(x) => setV(x.replace(/[^0-9]/g, ''))} keyboardType="number-pad" maxLength={2} />
              </>
            ) : null}
            <Text style={S.label}>{t('node.qtStelle').replace('{b}', '0')}</Text>
            <TextInput style={S.input} value={stelle0} onChangeText={setStelle0} autoCapitalize="none" autoCorrect={false} multiline placeholder="0x…=04…" placeholderTextColor={theme.muted} />
            <TouchableOpacity style={S.btnZweit} onPress={() => c1('stelle0')} disabled={beschaeftigt} accessibilityRole="button">
              <Text style={S.btnZweitText}>{t('node.qtC1')}</Text>
            </TouchableOpacity>
            <Text style={S.label}>{t('node.qtStelle').replace('{b}', '1')}</Text>
            <TextInput style={S.input} value={stelle1} onChangeText={setStelle1} autoCapitalize="none" autoCorrect={false} multiline placeholder="0x…=04…" placeholderTextColor={theme.muted} />
            <TouchableOpacity style={S.btnZweit} onPress={meinKonto} disabled={beschaeftigt} accessibilityRole="button">
              <Text style={S.btnZweitText}>{t('node.qtMeinKonto')}</Text>
            </TouchableOpacity>
            <View style={[{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 14 }, wegB && { display: 'none' }]}>
              <Text style={[S.label, { flex: 1, marginTop: 0 }]}>{t('node.qtVerschluesseln')}</Text>
              <Switch value={verschluesseln} onValueChange={setVerschluesseln} disabled={beschaeftigt} accessibilityLabel={t('node.qtVerschluesseln')} />
            </View>
            {verschluesseln && !wegB ? (
              <>
                <Text style={S.muted}>{t('node.qtVerschluesselnText')}</Text>
                <TextInput style={[S.input, { minHeight: 60 }]} value={validatoren} onChangeText={setValidatoren} autoCapitalize="none" autoCorrect={false} multiline placeholder="0x…=https://…/api" placeholderTextColor={theme.muted} />
                <TouchableOpacity style={S.btnZweit} onPress={() => c1('validatoren')} disabled={beschaeftigt} accessibilityRole="button">
                  <Text style={S.btnZweitText}>{t('node.qtC1')}</Text>
                </TouchableOpacity>
              </>
            ) : null}
            <TouchableOpacity style={[S.btn, (beschaeftigt || (wegB && kWegB.length !== 64)) && { opacity: 0.5 }]} disabled={beschaeftigt || (wegB && kWegB.length !== 64)} onPress={anlegen} activeOpacity={0.85}>
              {laeuft === 'neu' ? <ActivityIndicator color="#fff" /> : <Text style={S.btnText}>{t('node.qtAnlegen')}</Text>}
            </TouchableOpacity>
          </View>
        ) : null}

        {zustand && !zustand.k && bestellung ? (
          <View style={S.card}>
            <Text style={S.title}>{t('node.qtSchritt1')}</Text>
            <Text style={S.muted}>{t('node.qtBestellungHinweis')}</Text>
            {/* Ein QR-Code faesst bei Stufe L hoechstens 2.953 Byte; verschluesselte
                Bestellungen sind groesser -- dann nur kopieren. */}
            {bestellungText.length <= QR_MAX ? (
              <View style={[S.qr, { alignSelf: 'center', marginTop: 12 }]}>
                <QRCode value={bestellungText} size={260} backgroundColor="#ffffff" color="#000000" ecl="L" />
              </View>
            ) : (
              <Text style={[S.muted, { marginTop: 12 }]}>{t('node.qtZuGrossFuerQr')}</Text>
            )}
            <TouchableOpacity style={S.btnZweit} onPress={() => Clipboard.setStringAsync(bestellungText)} accessibilityRole="button">
              <Text style={S.btnZweitText}>{t('node.qtKopieren')}</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {zustand && !zustand.k && zustand.wegB ? (
          <View style={S.card}>
            <Text style={S.title}>{t('node.qtSchritt2')}</Text>
            <Text style={S.body}>{t('node.qbPaketText')}</Text>
            <TouchableOpacity style={[S.btn, beschaeftigt && { opacity: 0.5 }]} disabled={beschaeftigt} onPress={paketHolen} activeOpacity={0.85} accessibilityRole="button">
              {laeuft === 'paket' ? <ActivityIndicator color="#fff" /> : <Text style={S.btnText}>{t('node.qbPaketAbholen')}</Text>}
            </TouchableOpacity>
          </View>
        ) : null}

        {zustand && !zustand.k && !zustand.wegB ? (
          <View style={S.card}>
            <Text style={S.title}>{t('node.qtSchritt2')}</Text>
            <Text style={S.body}>{t('node.qtAbholenText')}</Text>
            <Text style={S.label}>K</Text>
            <TextInput style={S.input} value={k} onChangeText={(x) => setK(x.replace(/[^0-9a-fA-F]/g, '').slice(0, 64))} autoCapitalize="none" autoCorrect={false} maxLength={64} placeholder="K" placeholderTextColor={theme.muted} />
            <Text style={S.label}>{t('node.qtValidatoren')}</Text>
            <TextInput style={[S.input, { minHeight: 60 }]} value={validatoren} onChangeText={setValidatoren} autoCapitalize="none" autoCorrect={false} multiline placeholder="0x…=https://…/api" placeholderTextColor={theme.muted} />
            <TouchableOpacity style={S.btnZweit} onPress={() => c1('validatoren')} disabled={beschaeftigt} accessibilityRole="button">
              <Text style={S.btnZweitText}>{t('node.qtC1')}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[S.btn, (beschaeftigt || k.length !== 64) && { opacity: 0.5 }]} disabled={beschaeftigt || k.length !== 64} onPress={holen} activeOpacity={0.85}>
              {laeuft === 'abholen' ? <ActivityIndicator color="#fff" /> : <Text style={S.btnText}>{t('node.qtAbholen')}</Text>}
            </TouchableOpacity>
          </View>
        ) : null}

        {pfaender.length > 0 || pfandGeholt ? (
          <View style={S.card}>
            <Text style={S.title}>{t('node.qtPfandTitel')}</Text>
            {pfandGeholt ? <Text style={S.body}>{t('node.qtPfandZurueckOk')}</Text> : null}
            {pfaender.map((p) => (
              <View key={p.k}>
                <Text style={S.body}>
                  {p.nach === 0
                    ? t('node.qtPfandLaeuft').replace('{aeq}', aeq(p.betrag))
                    : t('node.qtPfandNach').replace('{aeq}', aeq(p.betrag)).replace('{datum}', new Date(p.nach * 1000).toLocaleString())}
                </Text>
                {p.nach > 0 && Date.now() / 1000 > p.nach ? (
                  <TouchableOpacity style={[S.btn, beschaeftigt && { opacity: 0.5 }]} disabled={beschaeftigt} onPress={() => pfandZurueckholen(p.k)} activeOpacity={0.85} accessibilityRole="button">
                    {laeuft === 'ipfand' ? <ActivityIndicator color="#fff" /> : <Text style={S.btnText}>{t('node.qtPfandZurueckBtn')}</Text>}
                  </TouchableOpacity>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}

        {zustand?.k ? (
          <View style={S.card}>
            <Text style={S.title}>{t('node.qtSchritt3')}</Text>
            <Text style={S.body}>{t('node.qtEinloesenText')}</Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              {([0, 1] as const).map((b) => (
                <TouchableOpacity key={b} style={[S.btn, { flex: 1 }, beschaeftigt && { opacity: 0.5 }]} disabled={beschaeftigt} onPress={() => vorlegen(b)} activeOpacity={0.85}>
                  {laeuft === 'einloesen' ? <ActivityIndicator color="#fff" /> : <Text style={S.btnText}>{t('node.qtStelle').replace('{b}', String(b))}</Text>}
                </TouchableOpacity>
              ))}
            </View>
            {vorlage ? (
              <View style={{ marginTop: 16, alignItems: 'center' }}>
                <View style={S.qr}>
                  <QRCode value={vorlageText} size={260} backgroundColor="#ffffff" color="#000000" ecl="L" />
                </View>
                {/* Kein Kopieren: die Vorlage wirkt bei dieser Stelle wie Bargeld, und
                    die Zwischenablage koennen andere Apps lesen. Nur als QR, nur dort zeigen. */}
                <Text style={[S.muted, { marginTop: 10 }]}>{t('node.qtVorlageHinweis').replace('{b}', String(vorlage.b))}</Text>
              </View>
            ) : null}
          </View>
        ) : null}

        <View style={S.card}>
          <Text style={S.title}>{t('node.qtAnnahmeTitel')}</Text>
          <Text style={S.body}>{t('node.qtAnnahmeText')}</Text>
          {kennung ? (
            <View style={{ alignItems: 'center' }}>
              <View style={S.qr}>
                <QRCode value={kennung} size={220} backgroundColor="#ffffff" color="#000000" ecl="M" />
              </View>
              <Text style={[S.muted, { marginTop: 10 }]}>{t('node.qtKennungHinweis')}</Text>
              <TouchableOpacity style={S.btnZweit} onPress={() => Clipboard.setStringAsync(kennung)} accessibilityRole="button">
                <Text style={S.btnZweitText}>{t('node.qtKopieren')}</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <TouchableOpacity style={S.btnZweit} onPress={kennungZeigen} disabled={beschaeftigt} accessibilityRole="button">
              <Text style={S.btnZweitText}>{t('node.qtKennung')}</Text>
            </TouchableOpacity>
          )}
          <Text style={S.label}>{t('node.qtValidatoren')}</Text>
          <TextInput style={[S.input, { minHeight: 60 }]} value={stelleValidatoren} onChangeText={setStelleValidatoren} autoCapitalize="none" autoCorrect={false} multiline placeholder="0x…=https://…/api" placeholderTextColor={theme.muted} />
          <TouchableOpacity style={S.btnZweit} onPress={() => c1('stelleValidatoren')} disabled={beschaeftigt} accessibilityRole="button">
            <Text style={S.btnZweitText}>{t('node.qtC1')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[S.btn, (beschaeftigt || !stelleValidatoren.trim()) && { opacity: 0.5 }]}
            disabled={beschaeftigt || !stelleValidatoren.trim()}
            onPress={() => { setScanB(false); setScannen(true); }}
            activeOpacity={0.85}
          >
            {laeuft === 'annahme' ? <ActivityIndicator color="#fff" /> : <Text style={S.btnText}>{t('node.qtScannen')}</Text>}
          </TouchableOpacity>
          <TouchableOpacity style={S.btnZweit} onPress={() => { setScanB(true); setScannen(true); }} disabled={beschaeftigt} accessibilityRole="button">
            <Text style={S.btnZweitText}>{t('node.qbScannen')}</Text>
          </TouchableOpacity>
          {annahme ? <Text style={[S.muted, { marginTop: 10 }]}>K {annahme.k.slice(0, 12)}… · {annahme.stichprobe}</Text> : null}
          {annahme?.urteil === 'eingeloest' ? (
            <TouchableOpacity style={S.btnZweit} onPress={nachweisPruefen} disabled={beschaeftigt} accessibilityRole="button">
              {laeuft === 'nachweis' ? <ActivityIndicator color={theme.text} /> : <Text style={S.btnZweitText}>{t('node.qtNachweis')}</Text>}
            </TouchableOpacity>
          ) : null}
          {annahmeB ? (
            <View style={{ marginTop: 16 }}>
              <Text style={S.label}>{t('node.qbAnnahmeTitel').replace('{k}', annahmeB.k.slice(0, 12) + '…').replace('{b}', String(annahmeB.b))}</Text>
              <Text style={S.muted}>{t('node.qbAnnahmeText')}</Text>
              {fehlenB && fehlenB.length ? <Text style={[S.muted, { marginTop: 6 }]}>{t('node.qbFehlen').replace('{liste}', fehlenB.join(', '))}</Text> : null}
              <TouchableOpacity style={S.btnZweit} onPress={sammelnB} disabled={beschaeftigt} accessibilityRole="button">
                {laeuft === 'sammeln' ? <ActivityIndicator color={theme.text} /> : <Text style={S.btnZweitText}>{t('node.qbSammeln')}</Text>}
              </TouchableOpacity>
              <TouchableOpacity
                style={[S.btn, (beschaeftigt || fehlenB === null) && { opacity: 0.5 }]}
                disabled={beschaeftigt || fehlenB === null}
                onPress={annehmenB}
                activeOpacity={0.85}
                accessibilityRole="button"
              >
                {laeuft === 'annahme' ? <ActivityIndicator color="#fff" /> : <Text style={S.btnText}>{t('node.qbAnnehmen')}</Text>}
              </TouchableOpacity>
            </View>
          ) : null}
          <View style={{ marginTop: 16 }}>
            <Text style={S.label}>{t('node.qfTitel')}</Text>
            <Text style={S.muted}>{t('node.qfText')}</Text>
            <TouchableOpacity style={S.btnZweit} onPress={nachweisePruefen} disabled={beschaeftigt} accessibilityRole="button">
              {laeuft === 'nachweise' ? <ActivityIndicator color={theme.text} /> : <Text style={S.btnZweitText}>{t('node.qfPruefen')}</Text>}
            </TouchableOpacity>
            {(nachweise ?? []).map(({ k: K, lage }) => (
              <View key={K} style={{ marginTop: 10 }}>
                <Text style={S.muted}>
                  {t('node.qfEintrag').replace('{k}', K.slice(0, 12) + '…').replace('{datum}', 'bis' in lage ? new Date(lage.bis * 1000).toLocaleString(lang) : '–')}
                  {lage.art === 'angemeldet' ? ' · ' + t('node.qfAngemeldet').replace('{offen}', String(lage.offen)) : ''}
                </Text>
                <TouchableOpacity style={[S.btn, beschaeftigt && { opacity: 0.5 }]} onPress={() => nachweisFragen(K)} disabled={beschaeftigt} activeOpacity={0.85} accessibilityRole="button">
                  {laeuft === 'faelschung' ? <ActivityIndicator color="#fff" /> : <Text style={S.btnText}>{t('node.qfFuehren')}</Text>}
                </TouchableOpacity>
              </View>
            ))}
          </View>
        </View>
        <QrScanner visible={scannen} onScanned={annehmen} onClose={() => setScannen(false)} />

        {meldung ? (
          <View style={S.card}>
            <Text style={meldung.ok ? S.ok : S.fehler}>{meldung.text}</Text>
          </View>
        ) : null}

        {stelleWeg ? (
          <View style={S.card}>
            <Text style={S.fehler}>{t('node.qtSchluesselWeg')}</Text>
            <Text style={S.muted}>{t('node.qtStelleNeuHinweis')}</Text>
            <TouchableOpacity style={S.btnZweit} onPress={stelleNeu} disabled={beschaeftigt} accessibilityRole="button" testID="stelle-neu">
              <Text style={S.btnZweitText}>{t('node.qtStelleNeuBtn')}</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {zustand || unlesbar !== null ? (
          <TouchableOpacity style={[S.card, { alignItems: 'center' }]} onPress={loeschen} disabled={beschaeftigt} accessibilityRole="button" testID="vergessen">
            <Text style={S.muted}>{t('node.qtVergessen')}</Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const S = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.bg },
  content: { paddingBottom: 40 },
  card: { marginHorizontal: 20, backgroundColor: theme.card, borderRadius: theme.radius, padding: 20, marginTop: 16, borderWidth: 1, borderColor: theme.border },
  hinweisKarte: { backgroundColor: goldTint, borderColor: goldTintBorder },
  hinweisText: { color: theme.gold, fontSize: 12, lineHeight: 18 },
  title: { fontSize: 11, color: theme.muted, letterSpacing: 3, marginBottom: 12, fontWeight: '600' },
  body: { color: theme.text, fontSize: 13, lineHeight: 19, marginBottom: 12 },
  muted: { color: theme.muted, fontSize: 12, lineHeight: 17 },
  label: { color: theme.muted, fontSize: 12, marginTop: 10, marginBottom: 4 },
  input: { borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSm, color: theme.text, padding: 10, fontFamily: theme.fontMono, fontSize: 12 },
  btn: { marginTop: 12, backgroundColor: theme.accent, borderRadius: theme.radiusPill, padding: 14, alignItems: 'center' },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  btnZweit: { marginTop: 10, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusPill, padding: 10, alignItems: 'center' },
  btnZweitText: { color: theme.text, fontSize: 13, fontWeight: '600' },
  qr: { backgroundColor: '#ffffff', padding: 12, borderRadius: theme.radiusSm },
  ok: { color: theme.neon, fontSize: 13 },
  fehler: { color: '#ff6b6b', fontSize: 13 },
});
