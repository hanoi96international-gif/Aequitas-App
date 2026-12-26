// Mit Quantengeld bezahlen (QA3c). Die Person scannt den Zahlungscode, gibt den
// Betrag ein, sieht, was es kostet, und bestaetigt EINMAL. Alles Weitere laeuft von
// allein (lib/quantenSHintergrund.ts); solange eine Zahlung laeuft, zeigt die Seite
// ihren Stand (components/ZahlungKarte.tsx).
//
// Freigegeben wird genau das, was in der Bestaetigung steht: Empfaenger, Betrag und
// hoechstens so viel aus dem Tresor. Aendert die Person etwas, wechselt die Wallet
// oder veraltet das Angebot, gilt es nicht mehr (lib/quantenSBezahlAblauf.ts).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { QrScanner } from '@/components/QrScanner';
import { ZahlungKarte, useAufgeben } from '@/components/ZahlungKarte';
import { goldTint, goldTintBorder, theme } from '@/constants/aequitas-theme';
import { useLanguage, type TranslationKey } from '@/contexts/LanguageContext';
import { useQuantengeld } from '@/contexts/QuantengeldContext';
import { useWallet } from '@/contexts/WalletContext';
import { useTresorSenden, type TresorSendenErgebnis } from '@/hooks/use-tresor-senden';
import { AngebotVeraltet, angebotHolen, freigeben, type Angebot, type BezahlWege } from '@/lib/quantenSBezahlAblauf';
import { CODE_MAX, aeqGenau, betragLesen, codeLesen } from '@/lib/quantenSBezahlCode';
import { Hindernis, type HindernisWas } from '@/lib/quantenSDeckung';
import { AusgabeVerloren } from '@/lib/quantenSDienstAusgabe';
import { fehlerAngabe, fehlerText } from '@/lib/quantenSFehlerText';
import { deckungWege } from '@/lib/quantenSGeraet';
import { ZahlungVerloren, zahlungLesen, type Zahlung } from '@/lib/quantenSZahlung';
import { tresorFehler } from '@/lib/tresorSenden';

const HINDERNIS_TEXT: Record<HindernisWas, TranslationKey> = {
  guthaben: 'geld.hGuthaben',
  selbst: 'geld.hSelbst',
  empfaenger: 'geld.hEmpfaenger',
  absender: 'geld.hAbsender',
  belegt: 'geld.hBelegt',
  pfaender: 'geld.hPfaender',
};

/** Ein Fehler, dessen Text schon in der Sprache der Person ist. */
class Gesagt extends Error {}

/** wallet: Sie war offen, als es begann; nach einem Wechsel gilt der Fehler nicht mehr. */
type SeitenFehler = { text: string; was?: 'belegt' | 'aufraeumen'; wallet: string | null };

export default function Bezahlen() {
  const { t, lang } = useLanguage();
  const { address, mode } = useWallet();
  const { stand, u, wege, entsperren, anstossen } = useQuantengeld();
  const { senden } = useTresorSenden();
  const aufgeben = useAufgeben();
  const wallet = mode === 'local' && address ? address.toLowerCase() : null;
  // undefined: noch nicht gelesen; 'unlesbar': beschaedigt.
  const [zahlung, setZahlung] = useState<Zahlung | null | 'unlesbar' | undefined>(undefined);
  const [gelesen, setGelesen] = useState(0);
  const [roh, setRoh] = useState('');
  const [betrag, setBetrag] = useState('');
  const [angebot, setAngebot] = useState<Angebot | null>(null);
  const [scannen, setScannen] = useState(false);
  const [fehler, setFehler] = useState<SeitenFehler | null>(null);
  const [leseFehler, setLeseFehler] = useState('');
  const [laeuft, setLaeuft] = useState(false);
  const beschaeftigt = useRef(false);
  /** Der Betrag im Feld stammt aus dem Code, nicht von der Person. */
  const ausCode = useRef(false);

  // Nach jeder Runde des Hintergrunds (stand) und jeder eigenen Handlung neu.
  useEffect(() => {
    let weg = false;
    zahlungLesen(u).then(
      (z) => {
        if (weg) return;
        setZahlung(z);
        setLeseFehler('');
      },
      (e) => {
        if (weg) return;
        if (e instanceof ZahlungVerloren) setZahlung('unlesbar');
        else setLeseFehler(fehlerText(t, fehlerAngabe(e)));
      },
    );
    return () => {
      weg = true;
    };
  }, [u, stand, gelesen, t]);

  const b = useMemo<BezahlWege | null>(
    () =>
      wallet === null ? null : {
        u,
        w: wege,
        d: deckungWege(),
        wallet,
        entsperren,
        anstossen,
        ausTresor: async ({ von, wei }, an) => {
          let r: TresorSendenErgebnis = 'unklar';
          await senden(an, wei, von, (x) => {
            r = x;
          });
          r = r as TresorSendenErgebnis; // zeigen setzt es; TypeScript sieht das nicht
          if (r === 'unklar' || r.ok || r.meldung === 'unklar') return; // vielleicht gebucht: Es wartet auf das Guthaben.
          const f = tresorFehler(r);
          throw new Gesagt(t(f.key, { grund: f.grund ?? '' }));
        },
      },
    [u, wege, wallet, entsperren, anstossen, senden, t],
  );

  const sagen = useCallback(
    (e: unknown) => {
      if (e instanceof Gesagt) return setFehler({ text: e.message, wallet });
      if (e instanceof AngebotVeraltet) return setFehler({ text: t('geld.veraltet'), wallet });
      if (e instanceof Hindernis) return setFehler({ text: t(HINDERNIS_TEXT[e.was]), was: e.was === 'belegt' ? 'belegt' : undefined, wallet });
      setFehler({ text: t('geld.fehler', { grund: fehlerText(t, fehlerAngabe(e)) }), was: e instanceof AusgabeVerloren || e instanceof ZahlungVerloren ? 'aufraeumen' : undefined, wallet });
    },
    [t, wallet],
  );
  /** Eine Handlung nach der anderen; ein zweites Tippen, bevor die Seite neu gezeichnet ist, zaehlt nicht. */
  const tun = useCallback(
    (f: () => Promise<void>) => {
      if (beschaeftigt.current) return;
      beschaeftigt.current = true;
      setLaeuft(true);
      setScannen(false); // und nach der Handlung geht die Kamera nicht von selbst wieder auf
      setFehler(null);
      void f()
        .catch(sagen)
        .finally(() => {
          beschaeftigt.current = false;
          setLaeuft(false);
          setGelesen((n) => n + 1);
        });
    },
    [sagen],
  );

  const code = codeLesen(roh);
  const mikro = betragLesen(betrag);
  // Ein Angebot gilt nur fuer die Wallet, fuer die es gerechnet ist.
  const gilt = angebot && angebot.plan.ausgeber === wallet ? angebot : null;
  const eigener = fehler?.wallet === wallet ? fehler : null;

  // Waehrend ein Angebot gerechnet wird, aendert sich nichts mehr daran: Sonst
  // erschiene es zu Angaben, die nicht mehr dastehen.
  const eingeben = (text: string) => {
    if (beschaeftigt.current) return;
    const neu = codeLesen(text);
    setRoh(text.slice(0, CODE_MAX + 1)); // zu lang bleibt zu lang
    setAngebot(null);
    setFehler(null);
    if (neu?.betrag !== undefined) setBetrag(aeqGenau(neu.betrag, lang).replace(' AEQ', ''));
    else if (ausCode.current) setBetrag(''); // Er gehoerte zum vorigen Code.
    ausCode.current = neu?.betrag !== undefined;
  };
  const betragEingeben = (text: string) => {
    if (beschaeftigt.current) return;
    ausCode.current = false;
    setBetrag(text.slice(0, 20));
  };
  const weiter = () => tun(async () => setAngebot(await angebotHolen(b!, { an: code!.an, deckung: mikro! })));
  const bezahlen = (a: Angebot) => tun(async () => {
    try {
      await freigeben(b!, a);
    } catch (e) {
      // Neu vorlegen; bezahlt ist nichts.
      setAngebot(null);
      if (e instanceof AngebotVeraltet) setAngebot(await angebotHolen(b!, a));
      throw e;
    }
    setAngebot(null);
    setRoh('');
    setBetrag('');
  });

  const aufraeumen = async () => {
    await aufgeben();
    anstossen(); // Einen geretteten Token holt der Lauf zurueck.
  };

  const knopf = (text: string, onPress: () => void, id: string, { zweit = false, aus = false } = {}) => (
    <TouchableOpacity style={[zweit ? S.btnZweit : S.btn, (laeuft || aus) && S.aus]} disabled={laeuft || aus} onPress={onPress} activeOpacity={0.85} accessibilityRole="button" testID={id}>
      {laeuft && !zweit ? <ActivityIndicator color="#fff" /> : <Text style={zweit ? S.btnZweitText : S.btnText}>{text}</Text>}
    </TouchableOpacity>
  );
  const zeile = (name: string, wert: string, id: string) => (
    <View style={S.zeile}>
      <Text style={S.label}>{name}</Text>
      <Text style={S.wert} testID={id}>{wert}</Text>
    </View>
  );

  return (
    <SafeAreaView style={S.safe} edges={['top']}>
      <ScrollView contentContainerStyle={S.content} keyboardShouldPersistTaps="handled">
        <TouchableOpacity onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/wallet'))} accessibilityRole="button">
          <Text style={S.zurueck}>‹ {t('geld.zurueck')}</Text>
        </TouchableOpacity>
        <Text style={S.titel}>{t('geld.bezahlenTitel')}</Text>

        {!b ? (
          <View style={[S.card, S.hinweis]} testID="bezahlen-nur-lokal">
            <Text style={S.body}>{t('geld.nurLokal')}</Text>
          </View>
        ) : zahlung === undefined ? null : zahlung !== null ? (
          <ZahlungKarte z={zahlung === 'unlesbar' ? null : zahlung} b={b} tun={tun} laeuft={laeuft} />
        ) : gilt ? (
          <View style={S.card} testID="bezahlen-angebot">
            <Text style={S.betrag}>{aeqGenau(gilt.deckung, lang)}</Text>
            {zeile(t('geld.an'), gilt.an.adresse, 'bezahlen-an')}
            {zeile(t('geld.pfand'), t('geld.pfandText', { betrag: aeqGenau(gilt.pfand, lang) }), 'bezahlen-pfand')}
            {gilt.plan.ausTresor ? zeile(t('geld.ausTresor'), t('geld.ausTresorText', { betrag: aeqGenau(gilt.plan.ausTresor.mikro, lang), gebuehr: aeqGenau(gilt.plan.ausTresor.gebuehr, lang) }), 'bezahlen-tresor') : null}
            <Text style={S.muted}>{t('geld.nichtZurueck')}</Text>
            {knopf(t('geld.jetztBezahlen', { betrag: aeqGenau(gilt.deckung, lang) }), () => bezahlen(gilt), 'bezahlen-bestaetigen')}
            {knopf(t('geld.aendern'), () => setAngebot(null), 'bezahlen-aendern', { zweit: true })}
          </View>
        ) : (
          <View style={S.card}>
            <Text style={S.body}>{t('geld.bezahlenText')}</Text>
            {knopf(t('geld.scannen'), () => setScannen(!beschaeftigt.current), 'bezahlen-scannen', { zweit: code !== null })}
            <Text style={S.label}>{t('geld.codeFeld')}</Text>
            <TextInput style={S.input} value={roh} onChangeText={eingeben} editable={!laeuft} autoCapitalize="none" autoCorrect={false} multiline testID="bezahlen-code" />
            {roh.trim() !== '' && !code ? <Text style={S.fehler} testID="bezahlen-code-falsch">{t('geld.codeFalsch')}</Text> : null}
            {code ? (
              <>
                {zeile(t('geld.an'), code.an.adresse, 'bezahlen-an')}
                <Text style={S.label}>{t('geld.betrag')}</Text>
                <TextInput style={S.input} value={betrag} onChangeText={betragEingeben} editable={!laeuft} keyboardType="decimal-pad" testID="bezahlen-betrag" />
                {betrag.trim() !== '' && mikro === null ? <Text style={S.fehler}>{t('geld.betragFalsch')}</Text> : null}
                {knopf(t('geld.weiter'), weiter, 'bezahlen-weiter', { aus: mikro === null })}
              </>
            ) : null}
          </View>
        )}

        {b && (eigener || leseFehler) ? (
          <View style={[S.card, S.hinweis]}>
            <Text style={S.fehler} testID="bezahlen-fehler">{eigener?.text ?? leseFehler}</Text>
            {eigener?.was === 'belegt' ? knopf(t('geld.zumToken'), () => router.push('/quanten-token'), 'bezahlen-zum-token', { zweit: true }) : null}
            {eigener?.was === 'aufraeumen' ? knopf(t('geld.aufgeben'), () => tun(aufraeumen), 'bezahlen-aufraeumen', { zweit: true }) : null}
          </View>
        ) : null}
      </ScrollView>
      <QrScanner
        visible={scannen}
        onClose={() => setScannen(false)}
        onScanned={(x) => {
          setScannen(false);
          eingeben(x);
        }}
      />
    </SafeAreaView>
  );
}

const S = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.bg },
  content: { padding: 20, paddingBottom: 40 },
  zurueck: { color: theme.accent, fontSize: 14, marginBottom: 12 },
  titel: { color: theme.text, fontSize: 24, fontWeight: '800' },
  card: { backgroundColor: theme.card, borderRadius: theme.radius, padding: 20, marginTop: 16, borderWidth: 1, borderColor: theme.border },
  hinweis: { backgroundColor: goldTint, borderColor: goldTintBorder },
  betrag: { color: theme.text, fontSize: 28, fontWeight: '800' },
  body: { color: theme.text, fontSize: 14, lineHeight: 20 },
  muted: { color: theme.muted, fontSize: 12, lineHeight: 17, marginTop: 14 },
  label: { color: theme.muted, fontSize: 12, marginTop: 14, marginBottom: 4 },
  input: { borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSm, color: theme.text, padding: 12, fontSize: 16 },
  zeile: { marginTop: 2 },
  wert: { color: theme.text, fontSize: 14, lineHeight: 20 },
  btn: { marginTop: 14, backgroundColor: theme.accent, borderRadius: theme.radiusPill, padding: 14, alignItems: 'center' },
  btnZweit: { marginTop: 14, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusPill, padding: 12, alignItems: 'center' },
  aus: { opacity: 0.6 },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  btnZweitText: { color: theme.text, fontSize: 13, fontWeight: '600' },
  fehler: { color: '#ff6b6b', fontSize: 13, marginTop: 8 },
});
