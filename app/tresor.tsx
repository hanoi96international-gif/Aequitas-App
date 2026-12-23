// Quantensicherer Tresor (lib/tresor.ts, Kette: pq_ueberweisung.go).
//
// Hinein geht es mit einer gewoehnlichen Ueberweisung von der Wallet; heraus
// nur mit der ML-DSA-65-Unterschrift des Tresors. Eine Wallet, die in der App
// mit ihrer Seed-Phrase angelegt oder importiert wird, hat ihn schon
// (contexts/WalletContext.tsx). Fehlt er, richtet ihn die Person hier mit der
// Seed-Phrase ein: sie wird nur geprueft (gehoert sie zu dieser Wallet?),
// daraus der Tresor-Schluessel abgeleitet und sicher abgelegt, die Eingabe
// sofort geleert. Ist die Adresse da und fehlt nur der Schluessel (etwa nach
// einer Aenderung der Biometrie), oeffnet die Person das Einrichten mit
// "Tresor neu einrichten"; meldet ein Senden 'kein_tresor', erscheint es von
// selbst. Das Geraet haelt nur einen Seed: Kann noch eine andere Wallet hier
// einen Tresor haben, fragt die Seite vorher.
//
// "Tresor von diesem Telefon entfernen" (tresorVergessen) loescht nach einer
// Frage den Schluessel und die gemerkte Adresse. Danach laesst sich fuer diese
// Wallet ein Tresor frei einrichten. Der Weg steht auch offen, wenn die
// gemerkte Adresse nicht lesbar ist, und bei WalletConnect, wo das Trennen den
// Tresor nicht loescht.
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
import { useTresorSenden } from '@/hooks/use-tresor-senden';
import { formatWeiToAEQ, parseAEQToWei } from '@/lib/format';
import { withTimeout } from '@/lib/signer';
import { TRESOR_ANDERER, TRESOR_WARTET, tresorAdresseGelesen, tresorAndererWallet, tresorEinrichten, tresorMarke, tresorStand, tresorVergessen, tresorZuPhrase, type TresorStand } from '@/lib/tresor';
import { pruefeSenden, SENDE_FEHLER_TEXT, tresorFehler } from '@/lib/tresorSenden';
import { betragText, sendeFehlerText, type WirtschaftKonto } from '@/lib/ueberweisung';
import { getBalance, getWirtschaftKonto } from '@/lib/api';
import { umzugStand } from '@/lib/umzug';
import { WALLET_MELDUNG_MAX, fehlerMeldung } from '@/lib/quantenS';

/** Wo das Menschsein steht und ob der Umzug in den Tresor moeglich ist. */
interface MenschStand {
  walletMensch: boolean;
  tresorMensch: boolean;
  /** Ab wann die Kette Tresor-Unterschriften am Umzug annimmt (0 = noch nicht). */
  pqAb: number;
  /** Hat der Tresor schon einen Wiederherstellungscode? */
  tresorCode: boolean;
}

// So lange wartet die Seite beim Einzahlen auf die Unterschrift der Wallet und
// beim Entfernen auf den Speicher des Geraets.
const TIMEOUT_MS = 120_000;

export default function Tresor() {
  const { t } = useLanguage();
  const { signer } = useWallet();
  const [adresse, setAdresse] = useState<string | null>(null);
  // Das Geraet weiss von einem Tresor der Wallet, kann seine Adresse aber nicht lesen.
  const [unlesbar, setUnlesbar] = useState(false);
  const [stand, setStand] = useState<TresorStand | null>(null);
  const [konto, setKonto] = useState<WirtschaftKonto | null>(null);
  const [phrase, setPhrase] = useState('');
  const [einzahlen, setEinzahlen] = useState('');
  const [an, setAn] = useState('');
  const [betrag, setBetrag] = useState('');
  const [laeuft, setLaeuft] = useState(false);
  const [meldung, setMeldung] = useState<{ ok: boolean; text: string } | null>(null);
  const [mensch, setMensch] = useState<MenschStand | null>(null);
  // Das Einrichten mit der Seed-Phrase, obwohl die Tresor-Adresse bekannt ist:
  // Die Person hat es geoeffnet, oder der Schluessel des angezeigten Tresors
  // liegt nicht auf diesem Geraet (Senden meldet 'kein_tresor'). Das gilt fuer
  // die Wallet, fuer die es kam, bis das Einrichten gelingt oder die Person
  // zurueckgeht.
  const [neuEinrichten, setNeuEinrichten] = useState(false);
  // Wechselt die Wallet, zeigt die Seite wieder deren Tresor; das Einrichten
  // nur, wenn ihre Tresor-Adresse fehlt. Der Tresor der vorigen steht nicht
  // mehr da: Einzahlen ginge sonst an ihn.
  const walletJetzt = useRef<string | undefined>(undefined);
  useEffect(() => {
    walletJetzt.current = signer?.address;
    setNeuEinrichten(false);
    setAdresse(null);
    setUnlesbar(false);
    setStand(null);
    setKonto(null);
    setMensch(null);
  }, [signer?.address]);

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
    const gelesen = tresorAdresseGelesen(signer.address).then(
      (a) => ({ a, fehlt: false }),
      () => ({ a: null, fehlt: true })
    );
    gelesen.then(({ a, fehlt }) => {
      if (!gilt()) return;
      setAdresse(a);
      setUnlesbar(fehlt);
      if (!a) return;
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
        setMensch({
          walletMensch: bw?.is_human === true,
          tresorMensch: bt?.is_human === true,
          pqAb: uw?.pqAb ?? 0,
          tresorCode: (ut?.codeSeit ?? 0) > 0,
        });
      });
    });
  }, [signer]);
  useFocusEffect(laden);

  const jetzt = Math.floor(Date.now() / 1000);
  const ab = stand?.ab ?? 0;
  const aktiv = ab > 0 && ab <= jetzt;

  function fehler(text: string) {
    setMeldung({ ok: false, text: t('tresor.fehler').replace('{grund}', text) });
  }

  function neuOeffnen(an: boolean) {
    setPhrase('');
    setMeldung(null);
    setNeuEinrichten(an);
  }

  /**
   * Fragt mit text; true nur, wenn die Person knopf drueckt. Solange die Frage
   * offen ist, sperrt die Seite ihre Knoepfe nicht: Kann Android den Dialog
   * nicht zeigen, antwortet er nie, und die Person muss es noch einmal
   * versuchen koennen.
   */
  async function fragen(text: string, knopf: string): Promise<boolean> {
    setLaeuft(false);
    const ja = await new Promise<boolean>((antwort) => {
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
    if (ja) setLaeuft(true);
    return ja;
  }

  /**
   * Vergisst den Tresor dieser Wallet auf dem Geraet (tresorVergessen), nach
   * einer Frage, die Adresse und Guthaben nennt, soweit bekannt. Scheitert es,
   * sagt die Seite das, und ein neuer Versuch raeumt auf.
   */
  async function entfernen() {
    if (!signer) return;
    const wallet = signer.address;
    const welcher = adresse ? `${adresse}\n${stand ? `${t('tresor.guthaben')}: ${stand.guthaben.toFixed(4)} AEQ\n` : ''}\n` : '';
    if (!(await fragen(welcher + t('tresor.entfernenText'), t('wallet.remove')))) return;
    setMeldung(null);
    try {
      await withTimeout(tresorVergessen(wallet), TIMEOUT_MS, 'tresor_frist');
      setPhrase('');
      setMeldung({ ok: true, text: t('tresor.fertig') });
    } catch {
      setMeldung({ ok: false, text: t('common.failedTryAgain') });
    } finally {
      setLaeuft(false);
      laden();
    }
  }

  async function einrichten() {
    if (!signer) return;
    const wallet = signer.address;
    const p = phrase;
    setPhrase('');
    setLaeuft(true);
    setMeldung(null);
    // Vorher geholt: Entfernt die Person die Wallet waehrenddessen, entsteht kein Tresor.
    const marke = tresorMarke();
    try {
      const passt = tresorZuPhrase(p, wallet)?.vonWallet === true;
      if (passt && (await tresorAndererWallet(wallet)) && !(await fragen(t('tresor.fremdText'), t('tresor.fremdKnopf')))) return;
      const a = passt ? await tresorEinrichten(p, wallet, marke) : null;
      if (!a) setMeldung({ ok: false, text: t('tresor.phraseFalsch') });
      else {
        setNeuEinrichten(false);
        laden();
      }
    } catch (e: any) {
      if (e?.message === TRESOR_WARTET) setMeldung({ ok: false, text: t('tresor.einrichtenWartet') });
      else if (e?.message === TRESOR_ANDERER) setMeldung({ ok: false, text: t('tresor.anderer') });
      else fehler(fehlerMeldung(e, WALLET_MELDUNG_MAX));
      // Das Einrichten loescht den alten Schluessel, bevor es den neuen ablegt.
      // Bis die Seite neu gelesen hat, was noch da ist, zeigt sie keinen Tresor,
      // in den die Person einzahlen koennte. Nach einem Wechsel der Wallet
      // bleibt deren Anzeige.
      if (walletJetzt.current === wallet) {
        setAdresse(null);
        laden();
      }
    } finally {
      setLaeuft(false);
    }
  }

  function hineinLegen() {
    if (!signer || !adresse) return;
    const wei = parseAEQToWei(einzahlen.replace(',', '.'));
    if (wei === null || wei <= 0n) {
      setMeldung({ ok: false, text: t('wallet.enterAmount') });
      return;
    }
    Alert.alert(t('tresor.einzahlen'), t('tresor.bestaetigen').replace('{betrag}', einzahlen).replace('{an}', adresse), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('tresor.einzahlenKnopf'),
        onPress: async () => {
          setLaeuft(true);
          setMeldung(null);
          try {
            await withTimeout(signer.sendTransaction({ to: adresse, value: wei }), TIMEOUT_MS, t('trade.signTimeout'));
            setEinzahlen('');
            setMeldung({ ok: true, text: t('tresor.fertig') });
            setTimeout(laden, 3000);
          } catch (e: any) {
            setMeldung({ ok: false, text: sendeFehlerText(e, t) });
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
      setMeldung({ ok: false, text: t(SENDE_FEHLER_TEXT[p.fehler]) });
      return;
    }
    Alert.alert(
      t('tresor.senden'),
      t('wallet.confirmSendDetail', { amount: formatWeiToAEQ(p.wei, 18), fee: betragText(p.gebuehr), total: betragText(p.betrag + p.gebuehr), address: p.an }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('tresor.sendenKnopf'),
          onPress: async () => {
            setLaeuft(true);
            setMeldung(null);
            try {
              await senden(p.an, p.wei, von, (r) => {
                if (r === 'unklar') {
                  // Eingereicht sein kann die Ueberweisung trotzdem.
                  setMeldung({ ok: false, text: t('wallet.unklar') });
                } else if (r.ok) {
                  setAn('');
                  setBetrag('');
                  setMeldung({ ok: true, text: t('tresor.fertig') });
                  setTimeout(laden, 3000);
                } else {
                  if (r.meldung === 'kein_tresor' && walletJetzt.current === wallet) setNeuEinrichten(true);
                  const f = tresorFehler(r);
                  setMeldung({ ok: false, text: t(f.key, f.grund !== undefined ? { grund: f.grund } : undefined) });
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

  return (
    <SafeAreaView style={S.flex} edges={['top']}>
      <ScrollView contentContainerStyle={S.inhalt} keyboardShouldPersistTaps="handled">
        <TouchableOpacity onPress={() => router.back()} accessibilityRole="button">
          <Text style={S.zurueck}>‹ {t('common.cancel')}</Text>
        </TouchableOpacity>
        <Text style={S.titel}>{t('tresor.titel')}</Text>
        <Text style={S.text}>{t('tresor.warum')}</Text>

        {!adresse || neuEinrichten ? (
          <View>
            <Text style={S.hinweis}>{t(adresse ? 'tresor.neuHinweis' : 'tresor.einrichtenHinweis')}</Text>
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
              onPress={einrichten}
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
            {unlesbar ? entfernenKnopf : null}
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
            <Text style={S.guthaben}>{(stand?.guthaben ?? 0).toFixed(4)} AEQ</Text>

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
        {meldung ? <Text style={meldung.ok ? S.gut : S.fehler}>{meldung.text}</Text> : null}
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
