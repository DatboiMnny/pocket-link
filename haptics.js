// Haptics: a little buzz when you press an on-screen button, and bigger ones for big moments.
// Android (and other browsers with navigator.vibrate) use the vibration motor directly.
// iPhone Safari has no vibrate(), but since iOS 18 toggling a checkbox "switch" plays the system
// haptic tick, so a hidden switch is flicked instead (one tick per call; patterns are several ticks).

const KEY = "pl-haptics"; // "off" | "light" | "strong"
let level = (() => { try { return localStorage.getItem(KEY) || "light"; } catch { return "light"; } })();
const canVibrate = typeof navigator !== "undefined" && typeof navigator.vibrate === "function";
const isApple = typeof navigator !== "undefined" && /iP(hone|ad|od)/.test(navigator.userAgent || "") ||
  (typeof navigator !== "undefined" && navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

let sw = null;
function tick() {
  try {
    if (!sw) {
      const label = document.createElement("label");
      label.setAttribute("aria-hidden", "true");
      label.style.display = "none";
      const input = document.createElement("input");
      input.type = "checkbox"; input.setAttribute("switch", ""); input.tabIndex = -1;
      label.append(input);
      document.head.append(label);
      sw = label;
    }
    sw.click();
  } catch {}
}

// kind: "tap" (a button), "dir" (the D-pad changed direction), "alert" (a shiny, an invite), "ok" (something worked)
export function haptic(kind = "tap") {
  if (level === "off") return;
  const strong = level === "strong";
  if (canVibrate) {
    const pat = {
      tap: strong ? 22 : 10,
      dir: strong ? 14 : 6,
      ok: strong ? [40, 60, 40] : [25, 50, 25],
      alert: [120, 80, 120, 80, 300],
    }[kind] ?? 10;
    try { navigator.vibrate(pat); } catch {}
    return;
  }
  if (!isApple) return;
  const n = kind === "alert" ? 3 : kind === "ok" ? 2 : 1;
  tick();
  if (kind === "tap" && strong) setTimeout(tick, 30);
  for (let i = 1; i < n; i++) setTimeout(tick, i * 130);
}
export const hapticsSupported = () => canVibrate || isApple;
export const hapticLevel = () => level;
export function setHapticLevel(v) {
  level = v === "off" || v === "strong" ? v : "light";
  try { localStorage.setItem(KEY, level); } catch {}
}
