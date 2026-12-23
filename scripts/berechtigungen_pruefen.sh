#!/usr/bin/env bash
# Prueft nach dem Bau (build-apk.yml), dass die App keine Rechte verlangt, die
# sie nicht braucht.
#
# Die App nimmt keinen Ton auf und zeigt nichts ueber anderen Apps an.
# Bibliotheken (expo-audio, expo-camera, expo-sensors, expo-file-system) und
# die Expo-Vorlage tragen solche Rechte aber von selbst ins Manifest ein;
# app.json entfernt sie (blockedPermissions). Bis 1.18.6 stand RECORD_AUDIO
# u. a. in jeder APK, ohne dass die App es brauchte -- Google fragt nach jedem
# sensiblen Recht, und ein unnoetiges ist ein Grund zur Ablehnung.
#
# Im Debug-Bau traegt die Expo-Vorlage SYSTEM_ALERT_WINDOW in einem eigenen
# Manifest ein, das Vorrang vor app.json hat (die Fehleranzeige von React
# Native). Nur dort und nur dieses Recht ist erlaubt.
#
# Fail-closed: Fehlt das Manifest oder ist die Variante unbekannt, bricht es ab.
#
# Aufruf: berechtigungen_pruefen.sh MANIFEST VARIANTE
#   MANIFEST = zusammengefuehrtes AndroidManifest.xml der gebauten Variante
#   VARIANTE = release, bundle oder debug
set -euo pipefail
export LC_ALL=C

fehler() { echo "::error title=$1::$2"; exit 1; }

[ "$#" -eq 2 ] || fehler "Falscher Aufruf" "berechtigungen_pruefen.sh MANIFEST VARIANTE"
manifest="$1"; variante="$2"

verboten='RECORD_AUDIO|READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE|ACTIVITY_RECOGNITION|FOREGROUND_SERVICE_MEDIA_PLAYBACK|FOREGROUND_SERVICE_MICROPHONE|ACCESS_FINE_LOCATION|ACCESS_COARSE_LOCATION|READ_CONTACTS|READ_MEDIA_IMAGES|READ_MEDIA_VIDEO|READ_MEDIA_AUDIO'
case "$variante" in
  release|bundle) verboten="$verboten|SYSTEM_ALERT_WINDOW" ;;
  debug) ;;
  *) fehler "Unbekannte Variante" "'$variante', erwartet release, bundle oder debug" ;;
esac

[ -s "$manifest" ] || fehler "Manifest fehlt" "Kein zusammengefuehrtes Manifest der Variante $variante gefunden; die Pruefung der Berechtigungen kann nicht laufen."
echo "Manifest: $manifest"

# Zeilen zusammenziehen: das Manifest schreibt mehrere Attribute (etwa
# maxSdkVersion) auf eigene Zeilen.
flach="$(tr '\n\r\t' '   ' < "$manifest")"
printf '%s' "$flach" | grep -oE 'android:name="android\.permission\.[A-Z_]+"' | sort -u || true
treffer="$(printf '%s' "$flach" | grep -oE "<uses-permission(-sdk-23)?[^>]*android:name=\"android\.permission\.($verboten)\"" || true)"
[ -z "$treffer" ] || fehler "Unnoetige Berechtigung" "$(printf '%s' "$treffer" | tr '\n' ' ') -- in app.json unter android.blockedPermissions eintragen oder begruenden, wofuer die App sie braucht."
