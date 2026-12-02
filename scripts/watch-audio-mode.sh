#!/bin/sh
# Prints the Android phone's audio mode whenever it changes (CALL = call audio mode, NORMAL = normal).
ADB="${ADB:-$HOME/Library/Android/sdk/platform-tools/adb}"
last=""
echo "Watching the emulator's audio mode (Ctrl-C to stop)"
while true; do
  mode=$("$ADB" shell dumpsys audio 2>/dev/null | grep -A2 '## Audio mode' | grep 'Actual' | sed 's/.*MODE_//' | tr -d '\r')
  case "$mode" in IN_COMMUNICATION) mode="CALL   (alarms quiet, car shows 'on call')";; NORMAL) mode="NORMAL (alarms ring, car music plays)";; esac
  if [ "$mode" != "$last" ]; then echo "$(date +%H:%M:%S)  $mode"; last="$mode"; fi
  sleep 0.5
done
