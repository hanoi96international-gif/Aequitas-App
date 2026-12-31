// Quantengeld empfangen (QA3c): der Zahlungscode der eigenen Wallet
// (lib/quantenSBezahlCode.ts) und was angekommen ist. Hier traegt niemand etwas
// ein und nimmt nichts an: Einloesen tut der Lauf im Hintergrund
// (contexts/QuantengeldContext.tsx), solange die Wallet entsperrt ist. Ist sie es
// nicht, sagt die Seite es und hat einen Knopf dafuer.
//
// Ein Ergebnis gilt erst nach einer Frist (`vorlaeufig` in
// lib/quantenSEmpfang.ts); bis dahin steht dabei, dass es noch bestaetigt wird.
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, Share, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import QRCode from 'react-native-qrcode-svg';
import { SafeAreaView } from 'react-native-safe-area-context';

import { goldTint, goldTintBorder, theme } from '@/constants/aequitas-theme';
import { useLanguage } from '@/contexts/LanguageContext';
import { useQuantengeld } from '@/contexts/QuantengeldContext';
import { useWallet } from '@/contexts/WalletContext';
import type { TranslationKey } from '@/contexts/LanguageContext';
import { aeqGenau, betragLesen, codeText, eigeneStelle, eigeneStelleMerken } from '@/lib/quantenSBezahlCode';
import { empfangLesen, type Empfang } from '@/lib/quantenSEmpfang';
import { fehlerAngabe, fehlerText, type FehlerAngabe } from '@/lib/quantenSFehlerText';
import type { Stelle } from '@/lib/quantenSInhaberin';

const kurz = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`;

/** „Kommt gerade an“ heisst es nur, solange eine eigene Anmeldung laeuft und nichts dagegen spricht. */
export function empfangText(e: Empfang): TranslationKey {
  if (e.stand === 'erhalten') return 'geld.eErhalten';
  if (e.stand === 'unklar') return 'geld.eUnklar';
  if (e.stand === 'abgewiesen') return 'geld.eAbgewiesen';
  if (e.vorlaeufig?.stand === 'erhalten') return 'geld.eVorlaeufig';
  return e.vorlaeufig || e.versuche === 0 ? 'geld.ePruefen' : 'geld.eLaeuft';
}

/** Ein Fehler und die Wallet, die offen war, als es begann; nach einem Wechsel gilt er nicht mehr. */
type SeitenFehler = FehlerAngabe & { wallet: string | null };

export default function Empfangen() {
  const { t, lang } = useLanguage();
  const { address, mode, balance } = useWallet();
  const { stand, u, wege, entsperren } = useQuantengeld();
  const { ablage } = u;
  const wallet = mode === 'local' && address ? address.toLowerCase() : null;
  const [stelle, setStelle] = useState<Stelle | null>(null);
  const [alle, setAlle] = useState<Empfang[]>([]);
  const [betrag, setBetrag] = useState('');
  const [laeuft, setLaeuft] = useState(false);
  const [fehler, setFehler] = useState<SeitenFehler | null>(null);
  const [leseFehler, setLeseFehler] = useState<SeitenFehler | null>(null);

  // Nach jeder Runde des Hintergrunds (stand) neu.
  useEffect(() => {
    if (!wallet || !ablage) return;
    let weg = false;
    Promise.all([eigeneStelle(ablage, wallet), empfangLesen(ablage)]).then(
      ([s, l]) => {
        if (weg) return;
        setStelle(s);
        setAlle(l);
        setLeseFehler(null);
      },
      (e) => {
        if (!weg) setLeseFehler({ ...fehlerAngabe(e), wallet });
      },
    );
    return () => {
      weg = true;
    };
  }, [wallet, ablage, stand]);

  const mitSchluessel = useCallback(
    async (dann?: () => Promise<void>) => {
      setLaeuft(true);
      setFehler(null);
      try {
        await entsperren();
        await dann?.();
      } catch (e) {
        setFehler({ ...fehlerAngabe(e), wallet });
      } finally {
        setLaeuft(false);
      }
    },
    [entsperren, wallet],
  );

  const mikro = betrag.trim() === '' ? undefined : betragLesen(betrag);
  // Nur was zur Wallet gehoert, die gerade offen ist, auch nach einem Wechsel, bevor neu gelesen ist.
  const meine = wallet && stelle?.adresse === wallet ? stelle : null;
  const zahlcode = meine && mikro !== null ? codeText({ an: meine, betrag: mikro }) : null;
  const liste = alle.filter((e) => e.an === wallet).reverse();
  const inListe = new Set(liste.map((e) => e.k));
  const grund = [fehler, leseFehler].find((f) => f?.wallet === wallet) ?? stand.fehler.empfang;

  const knopf = (text: string, onPress: () => void, id: string) => (
    <TouchableOpacity style={[S.btn, laeuft && S.aus]} disabled={laeuft} onPress={onPress} activeOpacity={0.85} accessibilityRole="button" testID={id}>
      {laeuft ? <ActivityIndicator color="#fff" /> : <Text style={S.btnText}>{text}</Text>}
    </TouchableOpacity>
  );

  return (
    <SafeAreaView style={S.safe} edges={['top']}>
      <ScrollView contentContainerStyle={S.content} keyboardShouldPersistTaps="handled">
        <TouchableOpacity onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/wallet'))} accessibilityRole="button">
          <Text style={S.zurueck}>‹ {t('geld.zurueck')}</Text>
        </TouchableOpacity>
        <Text style={S.titel}>{t('geld.empfangenTitel')}</Text>

        {!wallet ? (
          <View style={[S.card, S.hinweis]} testID="empfangen-nur-lokal">
            <Text style={S.body}>{t('geld.nurLokal')}</Text>
            {mode === 'walletconnect' ? knopf(t('wallet.holenKnopf'), () => router.push('/wallet-holen'), 'empfangen-holen') : null}
          </View>
        ) : balance?.is_human === false ? (
          // Fehlt der Stand noch (oder stammt er von der vorigen Wallet), zeigt die Seite den Code
          // trotzdem: Wer bezahlt, prueft selbst, dass hier ein registrierter Mensch empfaengt
          // (`istMensch` in lib/quantenSZahlung.ts).
          <View style={[S.card, S.hinweis]} testID="empfangen-kein-mensch">
            <Text style={S.body}>{t('geld.keinMensch')}</Text>
          </View>
        ) : (
          <View style={S.card}>
            <Text style={S.body}>{t('geld.empfangenText')}</Text>
            {meine ? (
              <>
                <Text style={S.label}>{t('geld.betragFrei')}</Text>
                <TextInput style={S.input} value={betrag} onChangeText={(x) => setBetrag(x.slice(0, 20))} keyboardType="decimal-pad" testID="empfangen-betrag" />
                {zahlcode ? (
                  <>
                    <View style={S.qr} testID="empfangen-code">
                      <QRCode value={zahlcode} size={230} quietZone={10} backgroundColor="#ffffff" color="#000000" />
                    </View>
                    {/* Der Betrag, der im Code steht, nicht der eingetippte Text (aeqGenau). */}
                    {mikro !== undefined ? <Text style={S.betrag} testID="empfangen-code-betrag">{aeqGenau(mikro!, lang)}</Text> : null}
                    <View style={S.reihe}>
                      <TouchableOpacity style={S.btnZweit} onPress={() => void Clipboard.setStringAsync(zahlcode)} accessibilityRole="button" testID="empfangen-kopieren">
                        <Text style={S.btnZweitText}>{t('geld.codeKopieren')}</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={S.btnZweit} onPress={() => void Share.share({ message: zahlcode }).catch(() => undefined)} accessibilityRole="button" testID="empfangen-teilen">
                        <Text style={S.btnZweitText}>{t('geld.codeTeilen')}</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                ) : (
                  <Text style={S.fehler}>{t('geld.betragFalsch')}</Text>
                )}
              </>
            ) : (
              knopf(t('geld.codeZeigen'), () => void mitSchluessel(async () => setStelle(await eigeneStelleMerken(ablage!, wallet, wege.wallet))), 'empfangen-code-zeigen')
            )}
          </View>
        )}

        {wallet && stand.gesperrt.empfang ? (
          <View style={[S.card, S.hinweis]}>
            <Text style={S.body}>{t('geld.gesperrtEmpfang')}</Text>
            {knopf(t('geld.entsperren'), () => void mitSchluessel(), 'empfangen-entsperren')}
          </View>
        ) : null}

        {wallet && grund ? (
          <View style={[S.card, S.hinweis]}>
            <Text style={S.fehler} testID="empfangen-fehler">{t('geld.fehler', { grund: fehlerText(t, grund) })}</Text>
          </View>
        ) : null}

        {wallet ? (
          <View style={S.card}>
            <Text style={S.sub}>{t('geld.eingaenge')}</Text>
            {stand.offen.filter((o) => !inListe.has(o.k)).map((o) => (
              <View key={o.k + o.von} style={S.zeile} testID="empfangen-offen">
                <Text style={S.wert}>{t('geld.ePruefen')}</Text>
                <Text style={S.muted}>{t('geld.briefVon', { adresse: kurz(o.von) })}</Text>
              </View>
            ))}
            {liste.map((x) => (
              <View key={x.k} style={S.zeile} testID={`empfangen-${x.vorlaeufig ? 'vorlaeufig-' : ''}${x.stand}`}>
                <Text style={S.wert}>{`${aeqGenau(x.deckung, lang)} · ${t(empfangText(x))}`}</Text>
                <Text style={S.muted}>{`${new Date(x.zeit * 1000).toLocaleString(lang)} · ${t('geld.briefVon', { adresse: kurz(x.von) })}`}</Text>
              </View>
            ))}
            {liste.length === 0 && stand.offen.length === 0 ? <Text style={S.muted}>{t('geld.keineEingaenge')}</Text> : null}
          </View>
        ) : null}
      </ScrollView>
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
  body: { color: theme.text, fontSize: 14, lineHeight: 20 },
  sub: { color: theme.muted, fontSize: 12, marginBottom: 8, fontWeight: '600' },
  muted: { color: theme.muted, fontSize: 12, lineHeight: 17 },
  label: { color: theme.muted, fontSize: 12, marginTop: 14, marginBottom: 4 },
  input: { borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSm, color: theme.text, padding: 12, fontSize: 16 },
  qr: { alignSelf: 'center', marginTop: 18, borderRadius: theme.radiusSm, overflow: 'hidden' },
  betrag: { color: theme.text, fontSize: 20, fontWeight: '800', textAlign: 'center', marginTop: 10 },
  reihe: { flexDirection: 'row', gap: 10, marginTop: 14 },
  btn: { marginTop: 14, backgroundColor: theme.accent, borderRadius: theme.radiusPill, padding: 14, alignItems: 'center' },
  aus: { opacity: 0.6 },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  btnZweit: { flex: 1, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusPill, padding: 12, alignItems: 'center' },
  btnZweitText: { color: theme.text, fontSize: 13, fontWeight: '600' },
  zeile: { paddingVertical: 9, borderTopWidth: 1, borderTopColor: theme.border },
  wert: { color: theme.text, fontSize: 14, fontWeight: '600' },
  fehler: { color: '#ff6b6b', fontSize: 13, marginTop: 8 },
});
