// Quantensicherer Tresor (lib/tresor.ts, Kette: pq_ueberweisung.go).
//
// Hinein geht es mit einer gewoehnlichen Ueberweisung von der Wallet; heraus
// nur mit der ML-DSA-65-Unterschrift des Tresors. Eingerichtet wird er einmal
// mit der Seed-Phrase: sie wird nur geprueft (gehoert sie zu dieser Wallet?),
// daraus der Tresor-Schluessel abgeleitet und sicher abgelegt, die Eingabe
// sofort geleert.
//
// Stufe 3.6 (Kette: umzug_pq.go): das Menschsein -- und mit ihm das
// Grundeinkommen -- kann in den Tresor umziehen (Gesicht, mit Code sofort).
// Liegt es dort, macht der Tresor auch Lebensnachweis und Code.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, type AppStateStatus } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { router, useFocusEffect } from 'expo-router';
import { useLanguage } from '@/contexts/LanguageContext';
import { useWallet } from '@/contexts/WalletContext';
import { theme } from '@/constants/aequitas-theme';
import { formatWeiToAEQ, parseAEQToWei } from '@/lib/format';
import { FRIST_MS } from '@/lib/frist';
import { withTimeout } from '@/lib/signer';
import { ausTresorSenden, tresorAdresse, tresorEinrichten, tresorStand, type TresorStand } from '@/lib/tresor';
import { pruefeSenden, SENDE_FEHLER_TEXT, tresorFehler } from '@/lib/tresorSenden';
import { betragText, type WirtschaftKonto } from '@/lib/ueberweisung';
import { getBalance, getWirtschaftKonto } from '@/lib/api';
import { umzugStand } from '@/lib/umzug';

/** Wo das Menschsein steht und ob der Umzug in den Tresor moeglich ist. */
interface MenschStand {
  walletMensch: boolean;
  tresorMensch: boolean;
  /** Ab wann die Kette Tresor-Unterschriften am Umzug annimmt (0 = noch nicht). */
  pqAb: number;
  /** Hat der Tresor schon einen Wiederherstellungscode? */
  tresorCode: boolean;
}

// Senden: Biometrie, Nonce, Unterschrift und Einreichen. Nach dieser Frist
// reicht ausTresorSenden nichts mehr ein.
const TIMEOUT_MS = 120_000;
// So lange wartet die Seite auf das Ergebnis: bis TIMEOUT_MS wird
// eingereicht, danach wartet ausTresorSenden hoechstens FRIST_MS auf die
// Kopfzeilen und FRIST_MS auf den Koerper der Antwort (lib/tresor.ts), dazu
// 5 s Spielraum. Danach ist der Ausgang unklar.
const SEITE_MS = TIMEOUT_MS + 2 * FRIST_MS + 5_000;

export default function Tresor() {
  const { t } = useLanguage();
  const { signer } = useWallet();
  const [adresse, setAdresse] = useState<string | null>(null);
  const [stand, setStand] = useState<TresorStand | null>(null);
  const [konto, setKonto] = useState<WirtschaftKonto | null>(null);
  const [phrase, setPhrase] = useState('');
  const [einzahlen, setEinzahlen] = useState('');
  const [an, setAn] = useState('');
  const [betrag, setBetrag] = useState('');
  const [laeuft, setLaeuft] = useState(false);
  const [meldung, setMeldung] = useState<{ ok: boolean; text: string } | null>(null);
  const [mensch, setMensch] = useState<MenschStand | null>(null);
  // Der Schluessel des angezeigten Tresors liegt nicht auf diesem Geraet
  // (Senden meldet 'kein_tresor'): dann zeigt die Seite das Einrichten mit
  // der Seed-Phrase wieder, auch wenn die Tresor-Adresse bekannt ist. Das
  // gilt fuer die Wallet, fuer die es kam, bis das Einrichten gelingt.
  const [neuEinrichten, setNeuEinrichten] = useState(false);
  // Wechselt die Wallet, zeigt die Seite das Einrichten nur, wenn ihre
  // Tresor-Adresse fehlt oder ein Senden fuer sie 'kein_tresor' meldet.
  useEffect(() => {
    setNeuEinrichten(false);
  }, [signer?.address]);

  // Zu sehen ist die Seite, solange sie den Fokus der Navigation hat und die
  // App im Vordergrund ist (AppState 'active'). Kommt das Ergebnis eines
  // Sendens, waehrend ein anderer Bildschirm die Seite verdeckt oder die App
  // im Hintergrund ist, wartet sein erledigt() hier, bis beides wieder gilt.
  // Wird die Seite vorher geschlossen, ruft es niemand: Das offene Senden
  // bleibt gemerkt (lib/tresor.ts).
  const fokus = useRef(false);
  const wartet = useRef<(() => Promise<void>) | null>(null);
  const nachholen = useCallback((app: AppStateStatus) => {
    if (!fokus.current || app !== 'active') return;
    const erledigt = wartet.current;
    wartet.current = null;
    if (erledigt) void erledigt();
  }, []);
  useFocusEffect(
    useCallback(() => {
      fokus.current = true;
      nachholen(AppState.currentState);
      const abo = AppState.addEventListener('change', nachholen);
      return () => {
        fokus.current = false;
        abo.remove();
      };
    }, [nachholen]),
  );

  const laden = useCallback(() => {
    if (!signer) return;
    tresorAdresse(signer.address).then((a) => {
      setAdresse(a);
      if (!a) return;
      tresorStand(a).then(setStand);
      // Fuer die Gebuehr in der Bestaetigung; ohne Auskunft die volle Gebuehr.
      getWirtschaftKonto(a).then(setKonto, () => setKonto(null));
      Promise.all([
        getBalance(signer.address).catch(() => null),
        getBalance(a).catch(() => null),
        umzugStand(signer.address),
        umzugStand(a),
      ]).then(([bw, bt, uw, ut]) => {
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

  async function einrichten() {
    if (!signer) return;
    const p = phrase;
    setPhrase('');
    setLaeuft(true);
    setMeldung(null);
    try {
      const a = await tresorEinrichten(p, signer.address);
      if (!a) setMeldung({ ok: false, text: t('tresor.phraseFalsch') });
      else {
        setNeuEinrichten(false);
        laden();
      }
    } catch (e: any) {
      fehler(e?.message ?? '');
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
            fehler(e?.message ?? '');
          } finally {
            setLaeuft(false);
          }
        },
      },
    ]);
  }

  function heraus() {
    if (!adresse) return;
    const von = adresse;
    const p = pruefeSenden({ an, betrag, eigene: [signer?.address, adresse], guthaben: stand ? stand.guthaben : null, konto });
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
              const r = await withTimeout(ausTresorSenden(p.an, p.wei, { von, bis: Date.now() + TIMEOUT_MS }), SEITE_MS, 'frist');
              if (r.ok) {
                setAn('');
                setBetrag('');
                setMeldung({ ok: true, text: t('tresor.fertig') });
                setTimeout(laden, 3000);
              } else {
                if (r.meldung === 'kein_tresor') setNeuEinrichten(true);
                const f = tresorFehler(r);
                setMeldung({ ok: false, text: t(f.key, f.grund !== undefined ? { grund: f.grund } : undefined) });
                // Ein frueheres Senden ist oder kann gebucht sein: Guthaben
                // neu laden, damit die Person es pruefen kann.
                if (r.meldung === 'offen_gebucht' || r.meldung === 'offen_unklar') laden();
              }
              // Erst jetzt, da die Seite das Ergebnis zeigt, ist nichts mehr
              // offen. Ist die Seite nicht zu sehen, wartet erledigt() (oben).
              // Hoechstens FRIST_MS; bleibt der Eintrag, zahlt das naechste
              // Senden trotzdem nicht doppelt.
              if (r.erledigt) {
                if (fokus.current && AppState.currentState === 'active') await withTimeout(r.erledigt(), FRIST_MS, 'speicher').catch(() => undefined);
                else wartet.current = r.erledigt;
              }
            } catch {
              // Die Frist der Seite ist um, oder etwas Unerwartetes ist
              // geschehen: Eingereicht sein kann die Ueberweisung trotzdem.
              // Ein spaeteres Ergebnis verwirft die Seite und ruft sein
              // erledigt() nie; das offene Senden bleibt gemerkt.
              setMeldung({ ok: false, text: t('wallet.unklar') });
            } finally {
              setLaeuft(false);
            }
          },
        },
      ]
    );
  }

  const bereitZumSenden = !laeuft && (stand?.guthaben ?? 0) > 0;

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
            <Text style={S.hinweis}>{t('tresor.einrichtenHinweis')}</Text>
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
            />
            <TouchableOpacity style={[S.knopf, (laeuft || !signer) && S.aus]} disabled={laeuft || !signer} onPress={hineinLegen} accessibilityRole="button">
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
  aus: { opacity: 0.45 },
  abstand: { marginTop: 14 },
  gut: { color: theme.neon, fontSize: 15, marginTop: 12, fontWeight: '600' },
  fehler: { color: theme.red, fontSize: 14, marginTop: 12 },
});
