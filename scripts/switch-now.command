#!/bin/zsh
# One double-click: moves everything from OpenMausBot to Seva Bots while both apps are closed, checks it, opens Seva Bots.
# Any failure, or "n" at the end, reopens OpenMausBot; its data is only read. REHEARSAL=1 with SRC/TASKS/DEST runs the
# same steps on a copy without touching the installed apps, the keychain or the live link.
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
unset ELECTRON_RUN_AS_NODE
REPO=${REPO:-$HOME/SevaBots_app_next}; BUILD=$REPO/release/mac-arm64/SevaBots.app
SRC=${SRC:-$HOME/.openmausbot}; TASKS=${TASKS:-$HOME/.khalsadarbar}; DEST=${DEST:-$HOME/.sevabots}
APP=/Applications/SevaBots.app; OLDAPP=/Applications/OpenMausBot.app
STAMP=$(date +%Y%m%d-%H%M%S); LOG=${LOG:-$HOME/SevaBots-switch-$STAMP.log}
[[ -n $REHEARSAL ]] && APP=$BUILD
PY=(python3 "$REPO/scripts/migrate-from-openmausbot.py"); ARGS=(--src "$SRC" --tasks "$TASKS" --dest "$DEST")
say_() { print -- "\n$1"; print -- "$(date +%T) $1" >> "$LOG"; }
running() { pgrep -f "^$1/Contents/" >/dev/null; }
wait_gone() { for i in {1..120}; do running "$1" || return 0; sleep 1; done; return 1; }
quit_() { running "$1" || return 0; osascript -e "tell application \"$1\" to quit" >>"$LOG" 2>&1; wait_gone "$1"; }
open_new() {
  if [[ -n $REHEARSAL ]]; then
    env -i HOME=$HOME USER=$USER PATH=$PATH open -g -n --env OMB_DATA_DIR="$DEST" "$APP" --args --user-data-dir="$DEST-ud" --use-mock-keychain
  else open "$APP"; fi
}
STOPPED=
back() {
  say_ "✗ $1"
  if [[ -n $STOPPED && -z $REHEARSAL ]]; then
    quit_ "$APP"
    [[ -e $DEST ]] && mv "$DEST" "$DEST.failed-$STAMP"
    say_ "ਕੁਝ ਗੁਆਚਿਆ ਨਹੀਂ। OpenMausBot ਵਾਪਸ ਖੋਲ੍ਹ ਰਿਹਾ ਹਾਂ। ਉੱਥੇ ਸੁਜਾਨ ਸਿੰਘ ਨੂੰ ਲਿਖੋ: ਬਦਲੀ ਰੁਕ ਗਈ"
    open "$OLDAPP"
  fi
  print "ਰਿਕਾਰਡ: $LOG"; exit 1
}

print "ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ ਜੀ। ਇਹ OpenMausBot ਦਾ ਸਾਰਾ ਕੁਝ Seva Bots ਵਿੱਚ ਲੈ ਜਾਵੇਗਾ।"
print "ਤੁਹਾਡਾ ਪੁਰਾਣਾ ਡੇਟਾ ਆਪਣੀ ਥਾਂ ਪਿਆ ਰਹੇਗਾ। ਇਹ ਖਿੜਕੀ ਬੰਦ ਨਾ ਕਰਨਾ।"
[[ -n $REHEARSAL ]] || { read -r "?ਸ਼ੁਰੂ ਕਰਨ ਲਈ Enter ਦਬਾਓ (ਰੋਕਣ ਲਈ ਖਿੜਕੀ ਬੰਦ ਕਰ ਦਿਓ): "; }

say_ "1/6 ਨਵੀਂ ਐਪ ਤਿਆਰ ਕਰ ਰਿਹਾ ਹਾਂ..."
codesign --verify --deep --strict "$BUILD" >>"$LOG" 2>&1 || back "ਨਵੀਂ ਐਪ ਦੀ ਜਾਂਚ ਪਾਸ ਨਹੀਂ ਹੋਈ"
if [[ -z $REHEARSAL ]]; then
  quit_ "$APP" || back "ਪੁਰਾਣੀ Seva Bots ਬੰਦ ਨਹੀਂ ਹੋਈ"
  hash_() { codesign -dvvv "$1" 2>&1 | grep '^CDHash='; }
  if [[ -e $APP && $(hash_ "$APP") == $(hash_ "$BUILD") ]] && codesign --verify --deep --strict "$APP" 2>>"$LOG"; then say_ "ਨਵੀਂ ਐਪ ਪਹਿਲਾਂ ਹੀ ਪਈ ਹੈ।"; else
  if [[ -e $APP ]]; then mv "$APP" "/Applications/SevaBots-before-$STAMP.app" 2>>"$LOG" || back "ਪੁਰਾਣੀ Seva Bots ਹਟਾ ਨਹੀਂ ਸਕਿਆ"; fi
  ditto "$BUILD" "$APP" 2>>"$LOG" && codesign --verify --deep --strict "$APP" 2>>"$LOG" || back "ਨਵੀਂ ਐਪ Applications ਵਿੱਚ ਨਹੀਂ ਪਈ"
  fi
fi

say_ "2/6 OpenMausBot ਬੰਦ ਕਰ ਰਿਹਾ ਹਾਂ..."
if [[ -z $REHEARSAL ]]; then
  STOPPED=1; quit_ "$OLDAPP" || back "OpenMausBot ਬੰਦ ਨਹੀਂ ਹੋਈ"
  if [[ -e $DEST ]]; then mv "$DEST" "$DEST.before-$STAMP" || back "ਪੁਰਾਣਾ ਖਾਲੀ ਫੋਲਡਰ ਪਾਸੇ ਨਹੀਂ ਹੋਇਆ"; fi
fi

say_ "3/6 ਸਾਰਾ ਡੇਟਾ ਕਾਪੀ ਕਰ ਰਿਹਾ ਹਾਂ (ਕੁਝ ਮਿੰਟ ਲੱਗ ਸਕਦੇ ਹਨ)..."
$PY switch $ARGS --pause-routines >>"$LOG" 2>&1 || back "ਕਾਪੀ ਪੂਰੀ ਨਹੀਂ ਹੋਈ"

say_ "4/6 ਹਰ ਚੀਜ਼ ਮਿਲਾ ਕੇ ਵੇਖ ਰਿਹਾ ਹਾਂ..."
$PY switch-verify $ARGS --fast >>"$LOG" 2>&1 || back "ਮਿਲਾਣ ਵਿੱਚ ਫ਼ਰਕ ਨਿਕਲਿਆ"

say_ "5/6 ਤੁਹਾਡੇ sign in ਨਾਲ ਲਿਜਾ ਰਿਹਾ ਹਾਂ। Mac ਪਾਸਵਰਡ ਮੰਗੇ ਤਾਂ ਪਾ ਕੇ Allow ਦਬਾਓ।"
if [[ -z $REHEARSAL ]]; then
  until python3 "$REPO/scripts/carry-sign-ins.py" >>"$LOG" 2>&1; do
    read -r "a?sign in ਨਾਲ ਨਹੀਂ ਗਏ। ਦੁਬਾਰਾ ਕਰਨ ਲਈ Enter, ਛੱਡ ਕੇ ਅੱਗੇ ਜਾਣ ਲਈ s, ਵਾਪਸ ਜਾਣ ਲਈ n: "
    [[ $a == s ]] && break; [[ $a == n ]] && back "ਤੁਸੀਂ ਰੋਕ ਦਿੱਤਾ"
  done
fi

say_ "6/6 Seva Bots ਖੋਲ੍ਹ ਰਿਹਾ ਹਾਂ..."
open_new; for i in {1..240}; do [[ -s $DEST/listen-url.json ]] && break; sleep 1; done
[[ -s $DEST/listen-url.json ]] || back "Seva Bots ਨਹੀਂ ਖੁੱਲ੍ਹੀ"
if [[ -z $REHEARSAL ]]; then
  read -r "a?ਵੇਖੋ ਜੀ: ਤੁਹਾਡੇ ਬੋਟ ਅਤੇ ਗੱਲਾਂ ਦਿਸਦੀਆਂ ਹਨ? ਸਭ ਠੀਕ ਹੈ ਤਾਂ Enter, ਵਾਪਸ OpenMausBot ਉੱਤੇ ਜਾਣ ਲਈ n: "
  [[ $a == n ]] && back "ਤੁਸੀਂ ਵਾਪਸ ਜਾਣਾ ਚੁਣਿਆ"
else sleep 8; fi

say_ "ਰੁਟੀਨਾਂ ਵਾਪਸ ਚਾਲੂ ਕਰ ਰਿਹਾ ਹਾਂ (Seva Bots ਇੱਕ ਵਾਰ ਬੰਦ ਹੋ ਕੇ ਖੁੱਲ੍ਹੇਗੀ)..."
if [[ -z $REHEARSAL ]]; then quit_ "$APP"; else pkill -TERM -f "user-data-dir=$DEST-ud"; sleep 6; fi
$PY resume-routines $ARGS >>"$LOG" 2>&1 || say_ "⚠ ਰੁਟੀਨਾਂ ਚਾਲੂ ਨਹੀਂ ਹੋਈਆਂ। Seva Bots ਵਿੱਚ ਸੁਜਾਨ ਸਿੰਘ ਨੂੰ ਦੱਸੋ।"
if [[ -z $REHEARSAL ]]; then ln -sfn "$DEST" "$HOME/.seva_live_data"; open_new; fi
say_ "✓ ਹੋ ਗਿਆ ਜੀ! ਹੁਣ Seva Bots ਵਰਤੋ, OpenMausBot ਨਾ ਖੋਲ੍ਹਣਾ। ਉੱਥੇ ਸੁਜਾਨ ਸਿੰਘ ਨੂੰ ਲਿਖੋ: ਬਦਲੀ ਹੋ ਗਈ"
