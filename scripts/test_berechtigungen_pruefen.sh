#!/usr/bin/env bash
# Tests fuer berechtigungen_pruefen.sh: der Gutfall jeder Variante und jeder
# Weg, ein unnoetiges Recht oder einen Bau ohne Manifest durchzubringen.
set -euo pipefail
cd "$(dirname "$0")"
t="$(mktemp -d)"
trap 'rm -rf "$t"' EXIT
ok=0; schlecht=0

manifest() { # weitere Zeilen im Manifest
  {
    echo '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="digital.aequitas.app">'
    echo '    <uses-permission android:name="android.permission.CAMERA" />'
    printf '%b\n' "$@"
    echo '    <application android:name=".MainApplication" />'
    echo '</manifest>'
  } > "$t/m"
}
recht() { printf '    <uses-permission android:name="android.permission.%s" />' "$1"; }
soll() { # erwartung beschreibung argumente...
  local erwartet="$1" was="$2" ist; shift 2
  if bash ./berechtigungen_pruefen.sh "$@" > "$t/aus" 2>&1; then ist=an; else ist=ab; fi
  if [ "$ist" = "$erwartet" ]; then ok=$((ok + 1)); else echo "FALSCH: $was (erwartet $erwartet, war $ist)"; schlecht=$((schlecht + 1)); fi
}

for v in release bundle debug; do
  manifest ''; soll an "$v: nur die Kamera" "$t/m" "$v"
  for r in RECORD_AUDIO READ_EXTERNAL_STORAGE WRITE_EXTERNAL_STORAGE ACTIVITY_RECOGNITION FOREGROUND_SERVICE_MEDIA_PLAYBACK FOREGROUND_SERVICE_MICROPHONE ACCESS_FINE_LOCATION ACCESS_COARSE_LOCATION READ_CONTACTS READ_MEDIA_IMAGES READ_MEDIA_VIDEO READ_MEDIA_AUDIO; do
    manifest "$(recht "$r")"; soll ab "$v: $r" "$t/m" "$v"
  done
done

# Die Fehleranzeige von React Native: nur im Debug-Bau, und nur dieses Recht.
manifest "$(recht SYSTEM_ALERT_WINDOW)"
soll an "debug: SYSTEM_ALERT_WINDOW" "$t/m" debug
soll ab "release: SYSTEM_ALERT_WINDOW" "$t/m" release
soll ab "bundle: SYSTEM_ALERT_WINDOW" "$t/m" bundle
manifest "$(recht SYSTEM_ALERT_WINDOW)" "$(recht RECORD_AUDIO)"
soll ab "debug: RECORD_AUDIO neben SYSTEM_ALERT_WINDOW" "$t/m" debug

# Andere Schreibweisen desselben Rechts
manifest '    <uses-permission\n        android:maxSdkVersion="32"\n        android:name="android.permission.READ_EXTERNAL_STORAGE" />'
soll ab "Attribute auf eigenen Zeilen" "$t/m" release
manifest '    <uses-permission-sdk-23 android:name="android.permission.ACCESS_FINE_LOCATION" />'
soll ab "uses-permission-sdk-23" "$t/m" release

# Ohne Manifest oder ohne bekannte Variante keine Freigabe
manifest ''
: > "$t/leer"
soll ab "Manifest fehlt" "$t/gibtesnicht" release
soll ab "Manifest nicht gefunden (leerer Pfad)" "" debug
soll ab "Manifest leer" "$t/leer" release
soll ab "Variante unbekannt" "$t/m" Release
soll ab "Variante leer" "$t/m" ""
soll ab "ohne Variante" "$t/m"

echo "$ok bestanden, $schlecht falsch"
[ "$schlecht" -eq 0 ]
