import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StatusBar, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import * as Clipboard from 'expo-clipboard';
import QRCode from 'react-native-qrcode-svg';
import { useWallet } from '@/contexts/WalletContext';
import { useLanguage } from '@/contexts/LanguageContext';
import type { TranslationKey } from '@/contexts/LanguageContext';
import { formatBalance, formatWeiToAEQ, isValidAddress, parseAEQToWei, shortWallet } from '@/lib/format';
import { getWirtschaftKonto, getWirtschaftRegeln, postFaucet } from '@/lib/api';
import { anteilProzent, leseRegeln, nettoMonat, zweiStellen, type WirtschaftRegeln } from '@/lib/fairerAnteil';
import { betragText, fehlerArt, freierRest, gebuehrFuer, hoechstbetrag, imGleichgewicht, type WirtschaftKonto } from '@/lib/ueberweisung';
import { leseZahlungsziel } from '@/lib/zahlungslink';
import { leseQr as leseBuergschaftsQr } from '@/lib/altersbuergschaft';
import { aufgabeAusLink } from '@/lib/anmelden';
import { ausTresorSenden, tresorAdresse, tresorStand, type TresorStand } from '@/lib/tresor';
import { standardUmgebung, zustandAnzeigen } from '@/lib/quantenSInhaberin';
import { holeQuantenWStand } from '@/lib/quantenW';
import { pruefeSenden, SENDE_FEHLER_TEXT, tresorFehler } from '@/lib/tresorSenden';
import { empfangsAdresse, gesamt, sendeQuelle, tokenWert, wert } from '@/lib/walletFaecher';
import { QrScanner } from '@/components/QrScanner';
import { Kasse } from '@/components/Kasse';
import { Verlauf } from '@/components/Verlauf';
import { withTimeout } from '@/lib/signer';
import { theme, redTintBorder, goldTint, goldTintBorder, purpleTint, purpleTintBorder } from '@/constants/aequitas-theme';

// FIX (Monster Audit follow-up, 2026-07-12, P1): matches trade.tsx's own
// SIGN_TIMEOUT_MS/withTimeout usage — see lib/signer.ts's comment for why a
// WalletConnect signing call needs a timeout at all. This screen's Send and
// Faucet buttons were the two signing call sites in the app that hadn't
// gotten the fix trade.tsx already has on all 4 of its own.
const SIGN_TIMEOUT_MS = 60_000;
// Senden aus dem Konto (Tresor): Biometrie, Nonce, Unterschrift und
// Einreichen. Nach dieser Frist reicht ausTresorSenden nichts mehr ein; die
// Seite wartet 30 s laenger, danach ist der Ausgang unklar.
const TRESOR_FRIST_MS = 120_000;

/** Das Fach "Token": was die App zu ihrem Quanten-Token weiss (lib/quantenSInhaberin.ts). */
type TokenFach = { art: 'leer' } | { art: 'bestellt' } | { art: 'unlesbar' } | { art: 'token'; k: string; wert: number | null };

export default function Wallet() {
  const { address, mode, balance, signer, refreshBalance, disconnectWallet } = useWallet();
  const { t, lang } = useLanguage();
  const [showReceive, setShowReceive] = useState(false);
  const [kasseFehler, setKasseFehler] = useState('');
  const [sendTo, setSendTo] = useState('');
  const [sendAmount, setSendAmount] = useState('');
  const [sendBusy, setSendBusy] = useState(false);
  const [sendStatus, setSendStatus] = useState('');
  const [faucetBusy, setFaucetBusy] = useState(false);
  const [faucetStatus, setFaucetStatus] = useState('');
  const [scannerOffen, setScannerOffen] = useState(false);
  const [konto, setKonto] = useState<WirtschaftKonto | null>(null);
  const [regeln, setRegeln] = useState<WirtschaftRegeln | null>(null);
  // Fach "Konto (Tresor)": undefined = noch nicht geladen, null = keiner.
  const [tresor, setTresor] = useState<string | null | undefined>(undefined);
  const [tresorSt, setTresorSt] = useState<TresorStand | null>(null);
  const [tresorKonto, setTresorKonto] = useState<WirtschaftKonto | null>(null);
  const [token, setToken] = useState<TokenFach>({ art: 'leer' });

  // Andere Wallet: Bis feststeht, ob sie einen Tresor hat, sendet der Tab nicht.
  useEffect(() => {
    setTresor(undefined);
    setTresorSt(null);
    setTresorKonto(null);
  }, [address, mode]);
  // Beide Faecher: beim Oeffnen des Tabs (etwa zurueck vom Einrichten des
  // Tresors) und wenn sich das Guthaben aendert. istWeg verwirft Antworten,
  // die nach einem Wechsel der Wallet ankommen.
  const ladeFaecher = useCallback(async (istWeg: () => boolean = () => false) => {
    const a = mode === 'local' && address ? await tresorAdresse(address) : null;
    const [st, kt] = a ? await Promise.all([tresorStand(a), getWirtschaftKonto(a).catch(() => null)]) : [null, null];
    if (istWeg()) return;
    setTresor(a);
    setTresorSt(st);
    setTresorKonto(kt);
    let fach: TokenFach;
    try {
      const z = await zustandAnzeigen(standardUmgebung());
      fach = !z ? { art: 'leer' } : !z.k ? { art: 'bestellt' } : { art: 'token', k: z.k, wert: tokenWert(await holeQuantenWStand(z.k), z.k) };
    } catch {
      fach = { art: 'unlesbar' };
    }
    if (!istWeg()) setToken(fach);
  }, [address, mode]);
  useFocusEffect(
    useCallback(() => {
      let weg = false;
      void ladeFaecher(() => weg);
      return () => {
        weg = true;
      };
    }, [ladeFaecher, balance?.balance]),
  );

  // Wirtschaftsregeln dieses Kontos (gebuehrenfreier Monatsrest,
  // Umlaufabgabe). Faellt die Auskunft aus, rechnet die App mit der vollen
  // Gebuehr -- siehe lib/ueberweisung.ts.
  const ladeKonto = useCallback(async () => {
    if (!address) return;
    try {
      setKonto(await getWirtschaftKonto(address));
    } catch {
      setKonto(null);
    }
  }, [address]);
  useEffect(() => {
    ladeKonto();
  }, [ladeKonto, balance?.balance]);
  // Fairer Anteil und Grundeinkommen der letzten 30 Tage (nur Anzeige).
  useEffect(() => {
    let weg = false;
    getWirtschaftRegeln().then(
      (d) => { if (!weg) setRegeln(leseRegeln(d)); },
      () => { if (!weg) setRegeln(null); },
    );
    return () => { weg = true; };
  }, []);

  const guthaben = Number(balance?.balance ?? 0);
  // Ein Kontostand aus den Faechern (lib/walletFaecher.ts).
  const altGuthaben = wert(balance?.balance);
  const tresorGuthaben = tresor ? (tresorSt ? tresorSt.guthaben : null) : undefined;
  const summe = gesamt({ alt: altGuthaben, tresor: tresorGuthaben, token: token.art === 'token' ? token.wert : token.art === 'unlesbar' ? null : undefined });
  // Das Menschsein liegt auf der alten Adresse oder, nach dem Umzug, im Tresor.
  const mensch = tresorKonto?.art === 'mensch' ? tresorKonto : konto;
  const quelle = sendeQuelle(mode, tresor ?? null);
  const quellKonto = quelle === 'tresor' ? tresorKonto : konto;
  const quellGuthaben = quelle === 'tresor' ? (tresorGuthaben ?? null) : guthaben;
  // Eine Wallet in der App sendet erst, wenn feststeht, ob sie einen Tresor hat.
  const sendenBereit = mode !== 'local' || tresor !== undefined;
  const empfang = address ? empfangsAdresse(address, tresor ?? null, konto?.art, tresorKonto?.art) : null;
  const prozent = summe !== null ? anteilProzent(summe, regeln) : null;
  const netto = nettoMonat(regeln, mensch);
  const betragZahl = Number(String(sendAmount).replace(',', '.'));
  const betragGueltig = Number.isFinite(betragZahl) && betragZahl > 0;
  const gebuehr = betragGueltig ? gebuehrFuer(betragZahl, quellKonto) : 0;
  const frei = freierRest(mensch);
  const gg = imGleichgewicht(mensch) || imGleichgewicht(quellKonto);
  const zuWenig = betragGueltig && quellGuthaben !== null && betragZahl + gebuehr > quellGuthaben + 1e-9;

  function fehlerText(e: unknown): string {
    const art = fehlerArt(e);
    if (art === 'unbekannt') {
      const m = (e as { shortMessage?: string; message?: string } | null);
      return t('wallet.errUnknown') + (m?.shortMessage || m?.message ? ' (' + String(m?.shortMessage || m?.message).slice(0, 120) + ')' : '');
    }
    return t(('wallet.err_' + art) as TranslationKey);
  }

  function onScan(data: string) {
    setScannerOffen(false);
    // Altersbuergschaft (lib/altersbuergschaft.ts): kein Zahlungsziel.
    const buergschaft = leseBuergschaftsQr(data);
    if (buergschaft) {
      router.push({ pathname: '/alter-buergen', params: buergschaft });
      return;
    }
    // Mit Aequitas anmelden (lib/anmelden.ts): erst pruefen, dann die Seite.
    if (typeof data === 'string' && data.startsWith('aequitasapp://anmelden?')) {
      const a = aufgabeAusLink(data, Math.floor(Date.now() / 1000));
      if (!a) {
        setSendStatus('✗ ' + t('anmelden.ungueltig'));
        return;
      }
      router.push({ pathname: '/anmelden', params: { ursprung: a.ursprung, nonce: a.nonce, bis: String(a.bis), rueckweg: a.rueckweg } });
      return;
    }
    const ziel = leseZahlungsziel(data);
    if (!ziel) {
      setSendStatus('✗ ' + t('wallet.scanInvalid'));
      return;
    }
    if (ziel.fremdeKette) {
      setSendStatus('✗ ' + t('wallet.scanOtherChain'));
      return;
    }
    setSendTo(ziel.adresse);
    if (ziel.betrag) setSendAmount(ziel.betrag);
    setSendStatus('');
  }

  function setzeMaximum() {
    const max = hoechstbetrag(quellGuthaben ?? 0, quellKonto);
    setSendAmount(max > 0 ? String(max) : '');
  }

  async function copyAddress() {
    if (!empfang) return;
    await Clipboard.setStringAsync(empfang);
    Alert.alert(t('common.copied'), t('wallet.addressCopiedMsg'));
  }

  // Senden aus dem Konto (Tresor): erst pruefen (lib/tresorSenden.ts), dann
  // bestaetigen lassen, dann mit dem ML-DSA-Schluessel unterschreiben.
  function doSendTresor() {
    const p = pruefeSenden({ an: sendTo, betrag: sendAmount, eigene: [address, tresor], guthaben: quellGuthaben, konto: tresorKonto });
    if (!p.ok) {
      setSendStatus('✗ ' + t(SENDE_FEHLER_TEXT[p.fehler]));
      return;
    }
    Alert.alert(
      t('wallet.confirmSendTitle'),
      t('wallet.confirmSendDetail', {
        amount: formatWeiToAEQ(p.wei, 18),
        fee: betragText(p.gebuehr),
        total: betragText(p.betrag + p.gebuehr),
        address: p.an,
      }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('tresor.sendenKnopf'), onPress: () => sendeTresor(p.an, p.wei) },
      ]
    );
  }

  async function sendeTresor(ziel: string, wei: bigint) {
    setSendBusy(true);
    setSendStatus(t('wallet.sendingTx'));
    try {
      const r = await withTimeout(ausTresorSenden(ziel, wei, { bis: Date.now() + TRESOR_FRIST_MS }), TRESOR_FRIST_MS + 30_000, 'frist');
      if (r.ok && r.txHash) {
        setSendStatus(t('wallet.sentTx') + r.txHash.slice(0, 12) + '…');
        setSendTo('');
        setSendAmount('');
        setTimeout(() => {
          refreshBalance();
          void ladeFaecher();
        }, 3000);
      } else {
        const f = tresorFehler(r.meldung);
        setSendStatus('✗ ' + t(f.key, f.grund !== undefined ? { grund: f.grund } : undefined));
      }
    } catch {
      // Die Frist der Seite ist um, oder etwas Unerwartetes ist geschehen:
      // Eingereicht sein kann die Ueberweisung trotzdem.
      setSendStatus('✗ ' + t('wallet.unklar'));
    } finally {
      setSendBusy(false);
    }
  }

  function doSend() {
    if (!signer) return;
    const ziel = sendTo.trim();
    if (!isValidAddress(ziel)) {
      setSendStatus('✗ ' + t('wallet.invalidRecipient'));
      return;
    }
    if (address && ziel.toLowerCase() === address.toLowerCase()) {
      setSendStatus('✗ ' + t('wallet.sendToSelf'));
      return;
    }
    const amountWei = parseAEQToWei(String(sendAmount).replace(',', '.'));
    if (amountWei === null || amountWei <= 0n) {
      setSendStatus('✗ ' + t('wallet.enterAmount'));
      return;
    }
    if (zuWenig) {
      setSendStatus('✗ ' + t('wallet.err_guthaben'));
      return;
    }
    // Bestaetigen vor dem Senden: eine Ueberweisung laesst sich nicht
    // zurueckholen. Volle Adresse, Betrag, Gebuehr, Summe.
    Alert.alert(
      t('wallet.confirmSendTitle'),
      t('wallet.confirmSendDetail', {
        amount: betragText(betragZahl),
        fee: betragText(gebuehr),
        total: betragText(betragZahl + gebuehr),
        address: ziel,
      }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('wallet.send'), onPress: () => sende(ziel, amountWei) },
      ]
    );
  }

  async function sende(ziel: string, amountWei: bigint) {
    if (!signer) return;
    setSendBusy(true);
    setSendStatus(t('wallet.sendingTx'));
    try {
      const hash = await withTimeout(signer.sendTransaction({ to: ziel, value: amountWei }), SIGN_TIMEOUT_MS, t('trade.signTimeout'));
      setSendStatus(t('wallet.sentTx') + hash.slice(0, 12) + '…');
      setSendTo('');
      setSendAmount('');
      setTimeout(() => {
        refreshBalance();
        ladeKonto();
      }, 3000);
    } catch (e: unknown) {
      setSendStatus('✗ ' + fehlerText(e));
    } finally {
      setSendBusy(false);
    }
  }

  async function doFaucet() {
    if (!signer || !address) return;
    setFaucetBusy(true);
    setFaucetStatus(t('wallet.faucetRequesting'));
    try {
      const ts = Math.floor(Date.now() / 1000);
      const msg = 'Aequitas tUSD Faucet Claim: ' + address.toLowerCase() + ' ts:' + ts;
      const sig = await withTimeout(signer.signMessage(msg), SIGN_TIMEOUT_MS, t('trade.signTimeout'));
      const d = await postFaucet({ wallet: address, timestamp: ts, signature: sig });
      if (!d.success) throw new Error(d.message || t('wallet.faucetFailed'));
      setFaucetStatus(t('wallet.faucetSent'));
      setTimeout(refreshBalance, 2000);
    } catch (e: any) {
      setFaucetStatus('✗ ' + (e?.message ?? t('wallet.faucetError')));
    } finally {
      setFaucetBusy(false);
    }
  }

  function confirmDisconnect() {
    Alert.alert(
      mode === 'local' ? t('wallet.removeWalletTitle') : t('wallet.disconnectTitle'),
      mode === 'local' ? t('wallet.removeWalletDesc') : t('wallet.disconnectDesc'),
      [
        { text: t('wallet.cancel'), style: 'cancel' },
        {
          text: mode === 'local' ? t('wallet.remove') : t('wallet.disconnect'),
          style: 'destructive',
          onPress: async () => {
            const wasWalletConnect = mode === 'walletconnect';
            try {
              await disconnectWallet();
            } catch {
              // Gescheitert; der Kontext hat seinen Zustand nicht geaendert.
              // Eine lokale Wallet bleibt angezeigt, ihr Schluessel kann dann
              // schon geloescht sein (deleteWallet loescht ihn zuerst); ein
              // neuer Versuch loescht den Rest. Bei WalletConnect bleibt die
              // Verbindung angezeigt, solange die Sitzung besteht. Ist sie schon
              // getrennt, wechselt der Kontext die Ansicht selbst, und die
              // uebrigen Schluessel von WalletConnect und AppKit loescht
              // openWalletConnect vor der naechsten Verbindung.
              Alert.alert(
                mode === 'local' ? t('wallet.removeWalletTitle') : t('wallet.disconnectTitle'),
                t('common.failedTryAgain'),
              );
              return;
            }
            // A wedged WalletConnect session can leave stale listeners alive
            // in the current JS process even after its keys are removed from
            // storage (see resetWalletConnectStorage's comment) — only a fresh
            // process guarantees a clean SignClient instance for the next
            // connection.
            if (wasWalletConnect) {
              Alert.alert(t('wallet.resetTitle'), t('wallet.resetDesc'));
            }
          },
        },
      ]
    );
  }

  return (
    <SafeAreaView style={S.safe} edges={['top']}>
      <StatusBar barStyle="light-content" backgroundColor={theme.bg} />
      <ScrollView contentContainerStyle={S.content} showsVerticalScrollIndicator={false}>
        <View style={S.header}>
          <Text style={S.title}>{t('wallet.title')}</Text>
          <TouchableOpacity onPress={copyAddress} style={S.addressRow} activeOpacity={0.7}>
            <Text style={S.address}>{shortWallet(empfang)}</Text>
            <Text style={S.copyHint}>{t('wallet.copyHint')}</Text>
          </TouchableOpacity>
        </View>

        <View style={S.balanceCard}>
          <Text style={S.balanceLabel}>AEQ</Text>
          <Text style={S.balanceValue} testID="wallet-summe">{summe === null ? '—' : formatBalance(summe)}</Text>
          {/* Die Faecher, sobald es mehr als die alte Adresse gibt. */}
          {tresor || token.art === 'token' ? (
            <View style={S.faecher}>
              {[
                ...(tresor ? [[t('wallet.fachKonto'), tresorGuthaben] as const] : []),
                ...(token.art === 'token' ? [[t('wallet.fachToken'), token.wert] as const] : []),
                [t('wallet.fachAlt'), altGuthaben] as const,
              ].map(([name, v]) => (
                <View key={name} style={S.row}>
                  <Text style={S.rowLabel}>{name}</Text>
                  <Text style={S.rowValue}>{v === null || v === undefined ? '—' : formatBalance(v) + ' AEQ'}</Text>
                </View>
              ))}
            </View>
          ) : null}
          {prozent !== null && regeln ? (
            <Text style={S.fairAnteil}>
              {t('wallet.fairAnteil', { p: String(prozent), fair: betragText(regeln.fairerAnteil) })}
            </Text>
          ) : null}
          {netto ? (
            <Text style={S.fairNetto}>
              {t(netto.netto >= 0 ? 'wallet.nettoPlus' : 'wallet.nettoMinus', {
                netto: zweiStellen(Math.abs(netto.netto)),
                ge: zweiStellen(netto.grundeinkommen),
                abgabe: zweiStellen(netto.abgabe),
              })}
            </Text>
          ) : null}
          <View style={S.divider} />
          <Text style={S.balanceLabel}>tUSD</Text>
          <Text style={S.balanceValueSmall}>{formatBalance(balance?.tusd_balance)}</Text>
          {(mensch?.abgabe_pro_monat_bei_diesem_stand ?? 0) > 0 && (
            <View style={S.demurrageWarn}>
              <Text style={S.demurrageText}>
                {t(gg ? 'wallet.levyNoticeGG' : 'wallet.levyNotice', { levy: betragText(mensch?.abgabe_pro_monat_bei_diesem_stand ?? 0) })}
              </Text>
            </View>
          )}
        </View>

        <View style={S.actionsRow}>
          <TouchableOpacity style={S.actionBtn} onPress={() => setShowReceive((v) => !v)} activeOpacity={0.8}>
            <Text style={S.actionBtnText}>{t('wallet.receive')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={S.actionBtn} onPress={doFaucet} disabled={faucetBusy} activeOpacity={0.8}>
            {faucetBusy ? <ActivityIndicator color={theme.purple} /> : <Text style={S.actionBtnText}>{t('wallet.faucet')}</Text>}
          </TouchableOpacity>
        </View>
        {faucetStatus ? <Text style={S.statusText}>{faucetStatus}</Text> : null}

        {/* Empfangen: ins Konto (Tresor), solange es keine Grenze hat (lib/walletFaecher.ts, empfangsAdresse). */}
        {showReceive && empfang && (
          <View style={S.card}>
            <Text style={S.cardTitle}>{t('wallet.yourAddress')}</Text>
            <View style={S.qrWrap}>
              <QRCode value={empfang} size={180} backgroundColor={theme.card} color={theme.text} />
            </View>
            <Text style={S.fullAddress} testID="empfangsadresse">{empfang}</Text>
          </View>
        )}
        {/* Betrag anfordern (Kasse) auch auf dem eigenen Konto -- fuer den Pilotladen ohne Unternehmenskonto. */}
        {showReceive && empfang && <Kasse adresse={empfang} setFehler={setKasseFehler} />}
        {showReceive && kasseFehler ? <Text style={S.statusText}>{'✗ ' + kasseFehler}</Text> : null}

        {/* Fach Konto (Tresor): einrichten, Grenze bis zum Umzug des Menschseins, Rest der alten Adresse (app/tresor.tsx). */}
        {mode === 'local' && tresor === null ? (
          <View style={[S.card, S.hinweisKarte]}>
            <Text style={[S.hinweisText, S.abstandUnten]}>{t('wallet.kontoEinrichten')}</Text>
            <TouchableOpacity style={S.fachKnopf} onPress={() => router.push('/tresor')} activeOpacity={0.85} testID="konto-einrichten">
              <Text style={S.einstiegText}>{t('tresor.einrichtenKnopf')}</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        {tresor && tresorKonto?.aktiv && tresorKonto.art === 'frei' ? (
          <View style={[S.card, S.hinweisKarte]}>
            <Text style={[S.hinweisText, konto?.art === 'mensch' && S.abstandUnten]}>
              {konto?.art === 'mensch' ? t('tresor.menschText') : t('wallet.freeAddressNote', { limit: betragText(tresorKonto.grenze ?? 250) })}
            </Text>
            {konto?.art === 'mensch' ? (
              <TouchableOpacity style={S.fachKnopf} onPress={() => router.push('/tresor')} activeOpacity={0.85}>
                <Text style={S.einstiegText}>{t('tresor.menschKnopf')}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}
        {tresor && (altGuthaben ?? 0) > 0 ? (
          <View style={S.card}>
            <Text style={[S.fachText, S.abstandUnten]}>{t('wallet.altInTresor', { betrag: formatBalance(altGuthaben) })}</Text>
            <TouchableOpacity style={S.fachKnopf} onPress={() => router.push('/tresor')} activeOpacity={0.85}>
              <Text style={S.einstiegText}>{t('tresor.einzahlen')}</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {mensch?.aktiv && mensch.art === 'mensch' && (
          <View style={S.card}>
            <Text style={S.cardTitle}>{t('wallet.monthTitle')}</Text>
            {!gg && (
              <View style={S.row}>
                <Text style={S.rowLabel}>{t('wallet.monthFeeFree')}</Text>
                <Text style={S.rowValue}>{betragText(frei)} AEQ</Text>
              </View>
            )}
            <View style={S.row}>
              <Text style={S.rowLabel}>{t('wallet.monthLevy')}</Text>
              <Text style={S.rowValue}>{betragText(mensch.abgabe_pro_monat_bei_diesem_stand ?? 0)} AEQ</Text>
            </View>
            <Text style={S.monthNote}>{t(gg ? 'wallet.monthNoteGG' : 'wallet.monthNote')}</Text>
          </View>
        )}
        {!tresor && konto?.aktiv && konto.art === 'frei' && (
          <View style={[S.card, S.hinweisKarte]}>
            <Text style={S.hinweisText}>{t('wallet.freeAddressNote', { limit: betragText(konto.grenze ?? 250) })}</Text>
          </View>
        )}

        {/* Senden: aus dem Konto (Tresor), klassisch nur WalletConnect und eine App-Wallet ohne Tresor (sendeQuelle). */}
        <View style={S.card}>
          <Text style={S.cardTitle}>{quelle === 'tresor' ? t('tresor.senden').toLocaleUpperCase(lang) : t('wallet.sendAeq')}</Text>
          {mode === 'walletconnect' ? <Text style={[S.fachText, S.abstandUnten]}>{t('wallet.wcHinweis')}</Text> : null}
          <View style={S.inputRow}>
            <TextInput
              style={[S.input, S.inputFlex]}
              placeholder={t('wallet.recipientPlaceholder')}
              placeholderTextColor={theme.muted}
              value={sendTo}
              onChangeText={setSendTo}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <TouchableOpacity style={S.sideBtn} onPress={() => setScannerOffen(true)} activeOpacity={0.8} accessibilityLabel={t('wallet.scanTitle')}>
              <Text style={S.sideBtnText}>{t('wallet.scanBtn')}</Text>
            </TouchableOpacity>
          </View>
          <View style={S.inputRow}>
            <TextInput
              style={[S.input, S.inputFlex]}
              placeholder={t('wallet.amountPlaceholder')}
              placeholderTextColor={theme.muted}
              value={sendAmount}
              onChangeText={setSendAmount}
              keyboardType="decimal-pad"
            />
            <TouchableOpacity style={S.sideBtn} onPress={setzeMaximum} activeOpacity={0.8}>
              <Text style={S.sideBtnText}>{t('wallet.maxBtn')}</Text>
            </TouchableOpacity>
          </View>
          {betragGueltig && (
            <View style={S.feeBox}>
              <View style={S.row}>
                <Text style={S.rowLabel}>{t('wallet.feeLabel')}</Text>
                <Text style={S.rowValue}>{gebuehr > 0 ? betragText(gebuehr) + ' AEQ' : t('wallet.feeFree')}</Text>
              </View>
              <View style={S.row}>
                <Text style={S.rowLabel}>{t('wallet.totalLabel')}</Text>
                <Text style={[S.rowValue, zuWenig && { color: theme.red }]}>{betragText(betragZahl + gebuehr)} AEQ</Text>
              </View>
              <Text style={S.monthNote}>{t(gg ? 'wallet.feeNoteGG' : 'wallet.feeNote')}</Text>
            </View>
          )}
          {sendStatus ? <Text style={S.statusText}>{sendStatus}</Text> : null}
          <TouchableOpacity
            onPress={quelle === 'tresor' ? doSendTresor : doSend}
            disabled={sendBusy || zuWenig || !sendenBereit}
            activeOpacity={0.85}
            testID="wallet-senden"
          >
            <LinearGradient colors={theme.buttonGradient} start={theme.gradientAngle.start} end={theme.gradientAngle.end} style={[S.btnPrimary, (sendBusy || zuWenig || !sendenBereit) && S.btnDisabled]}>
              {sendBusy ? <ActivityIndicator color="#fff" /> : <Text style={S.btnPrimaryText}>{quelle === 'tresor' ? t('tresor.sendenKnopf') : t('wallet.send')}</Text>}
            </LinearGradient>
          </TouchableOpacity>
        </View>

        {/* Fach Token: der Quanten-Token dieser App (app/quanten-token.tsx). */}
        <View style={S.card} testID="fach-token">
          <Text style={S.cardTitle}>{t('wallet.fachToken').toLocaleUpperCase(lang)}</Text>
          <Text style={[S.fachText, S.abstandUnten]}>
            {token.art === 'token'
              ? t('node.qtToken', { k: token.k.slice(0, 12) + '…' }) + ' ' + (token.wert === null ? '—' : betragText(token.wert) + ' AEQ')
              : token.art === 'bestellt'
                ? t('node.qtBestellt')
                : token.art === 'unlesbar'
                  ? '—'
                  : t('node.qtKeiner')}
          </Text>
          <TouchableOpacity style={S.fachKnopf} onPress={() => router.push('/quanten-token')} activeOpacity={0.85}>
            <Text style={S.einstiegText}>{t('node.qtOeffnen')}</Text>
          </TouchableOpacity>
        </View>

        {tresor ? (
          <Verlauf address={tresor} neuLaden={tresorSt?.guthaben} titel={t('history.title') + ' · ' + t('wallet.fachKonto').toLocaleUpperCase(lang)} />
        ) : null}
        {address ? (
          <Verlauf address={address} neuLaden={balance?.balance} titel={tresor ? t('history.title') + ' · ' + t('wallet.fachAlt').toLocaleUpperCase(lang) : undefined} />
        ) : null}

        {/* Unternehmen: Verzeichnis fuer alle, eigenes Unternehmen fuer Laeden (app/verzeichnis.tsx, app/unternehmen.tsx). */}
        <View style={S.einstiege}>
          <TouchableOpacity style={S.einstieg} onPress={() => router.push('/verzeichnis')} activeOpacity={0.85}>
            <Text style={S.einstiegText}>{t('verzeichnis.einstieg')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={S.einstieg} onPress={() => router.push('/unternehmen')} activeOpacity={0.85}>
            <Text style={S.einstiegText}>{t('firma.einstieg')}</Text>
          </TouchableOpacity>
          {/* Mitbestimmung Stufe 1 (app/mitbestimmung.tsx): Meinungsbild, eine Stimme je Mensch. */}
          <TouchableOpacity style={S.einstieg} onPress={() => router.push('/mitbestimmung')} activeOpacity={0.85} testID="einstieg-mitbestimmung">
            <Text style={S.einstiegText}>{t('mitbestimmung.einstieg')}</Text>
          </TouchableOpacity>
          {/* Quantensicherer Tresor (app/tresor.tsx): nur mit eigener Wallet in der App (Seed-Phrase). */}
          {mode === 'local' ? (
            <TouchableOpacity style={S.einstieg} onPress={() => router.push('/tresor')} activeOpacity={0.85} testID="einstieg-tresor">
              <Text style={S.einstiegText}>{t('tresor.link')}</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        <TouchableOpacity style={S.btnDanger} onPress={confirmDisconnect} activeOpacity={0.8} testID="wallet-entfernen">
          <Text style={S.btnDangerText}>{mode === 'local' ? t('wallet.removeWallet') : t('wallet.disconnect')}</Text>
        </TouchableOpacity>
      </ScrollView>
      <QrScanner visible={scannerOffen} onScanned={onScan} onClose={() => setScannerOffen(false)} />
    </SafeAreaView>
  );
}

const S = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.bg },
  content: { paddingBottom: 40 },
  header: { paddingTop: 12, paddingBottom: 16, paddingHorizontal: 20 },
  title: { fontSize: 22, fontWeight: '900', color: theme.text, letterSpacing: 2 },
  addressRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  address: { color: theme.teal, fontSize: 13, fontFamily: theme.fontMono },
  copyHint: { color: theme.muted, fontSize: 10, borderWidth: 1, borderColor: theme.border, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2 },

  balanceCard: { marginHorizontal: 20, backgroundColor: theme.card, borderRadius: theme.radius, padding: 24, borderWidth: 1, borderColor: theme.border, marginBottom: 16, alignItems: 'center' },
  balanceLabel: { color: theme.muted, fontSize: 11, letterSpacing: 2 },
  balanceValue: { color: theme.gold, fontSize: 38, fontWeight: '900', marginTop: 4 },
  fairAnteil: { color: theme.text, fontSize: 13, marginTop: 6, textAlign: 'center' },
  fairNetto: { color: theme.muted, fontSize: 12, marginTop: 4, textAlign: 'center' },
  balanceValueSmall: { color: theme.text, fontSize: 20, fontWeight: '700', marginTop: 4 },
  divider: { height: 1, backgroundColor: theme.border, width: '100%', marginVertical: 16 },
  demurrageWarn: { marginTop: 14, backgroundColor: 'rgba(245,165,36,0.06)', borderWidth: 1, borderColor: 'rgba(245,165,36,0.2)', borderRadius: 8, padding: 10 },
  demurrageText: { color: theme.gold, fontSize: 11, textAlign: 'center' },

  actionsRow: { flexDirection: 'row', gap: 10, paddingHorizontal: 20, marginBottom: 8 },
  actionBtn: { flex: 1, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSm, paddingVertical: 14, alignItems: 'center' },
  actionBtnText: { color: theme.text, fontSize: 12, letterSpacing: 1 },
  statusText: { color: theme.muted, fontSize: 11, textAlign: 'center', marginTop: 8, marginHorizontal: 20 },

  card: { marginHorizontal: 20, backgroundColor: theme.card, borderRadius: theme.radius, padding: 20, marginTop: 16, borderWidth: 1, borderColor: theme.border },
  cardTitle: { fontSize: 11, color: theme.muted, letterSpacing: 3, marginBottom: 14, fontWeight: '600' },
  qrWrap: { alignItems: 'center', backgroundColor: theme.card, padding: 12, borderRadius: 12, alignSelf: 'center' },
  fullAddress: { color: theme.muted, fontSize: 11, textAlign: 'center', marginTop: 14, fontFamily: theme.fontMono },

  input: { backgroundColor: theme.card2, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSm, padding: 14, color: theme.text, fontSize: 13, marginBottom: 10 },
  btnPrimary: { borderRadius: theme.radiusPill, padding: 16, alignItems: 'center', marginTop: 4 },
  btnPrimaryText: { color: '#fff', fontWeight: '700', fontSize: 14, letterSpacing: 0.8 },
  btnDisabled: { opacity: 0.45 },
  inputRow: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  inputFlex: { flex: 1 },
  sideBtn: { borderWidth: 1, borderColor: purpleTintBorder, backgroundColor: purpleTint, borderRadius: theme.radiusPill, paddingHorizontal: 14, height: 48, justifyContent: 'center' },
  sideBtnText: { color: theme.accent, fontSize: 12, fontWeight: '700' },
  feeBox: { backgroundColor: theme.card2, borderRadius: theme.radiusSm, padding: 12, marginBottom: 12, borderWidth: 1, borderColor: theme.border },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 4, gap: 12 },
  rowLabel: { color: theme.muted, fontSize: 13, flexShrink: 1 },
  rowValue: { color: theme.text, fontSize: 14, fontWeight: '700' },
  monthNote: { color: theme.muted, fontSize: 12, marginTop: 8, lineHeight: 17 },
  hinweisKarte: { backgroundColor: goldTint, borderColor: goldTintBorder },
  hinweisText: { color: theme.gold, fontSize: 13, lineHeight: 19 },
  faecher: { width: '100%', marginTop: 14 },
  fachText: { color: theme.text, fontSize: 13, lineHeight: 19 },
  abstandUnten: { marginBottom: 12 },
  fachKnopf: { borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusPill, padding: 13, alignItems: 'center' },

  einstiege: { flexDirection: 'row', gap: 10, marginHorizontal: 20, marginTop: 16 },
  einstieg: { flex: 1, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusPill, padding: 13, alignItems: 'center' },
  einstiegText: { color: theme.text, fontSize: 12.5, fontWeight: '600', textAlign: 'center' },
  btnDanger: { marginHorizontal: 20, marginTop: 24, borderWidth: 1, borderColor: redTintBorder, borderRadius: theme.radiusPill, padding: 14, alignItems: 'center' },
  btnDangerText: { color: theme.red, fontSize: 11, letterSpacing: 1.5 },
});
