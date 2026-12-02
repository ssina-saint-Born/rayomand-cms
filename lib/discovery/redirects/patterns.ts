const MAX_SOURCE_LENGTH = 512;
const MAX_REPETITIONS = 32;
const MAX_GROUPS = 16;

export function safeDiscoveryPattern(source: string, flags = "i"): RegExp {
  if (!source || source.length > MAX_SOURCE_LENGTH) throw new Error("Invalid regular expression.");
  let groups = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === "\\") { index++; continue; }
    if (char === "(") {
      groups++;
      if (groups > MAX_GROUPS) throw new Error("Invalid regular expression.");
      continue;
    }
    if (char !== "*" && char !== "+" && char !== "?") continue;
    const previous = source[index - 1];
    if (previous === "}" || /^\d+$/.test(previous)) {
      const brace = source.slice(0, index).match(/\{(\d+)(?:,(\d*))?\}$/);
      const maximum = brace ? Number(brace[2] || brace[1]) : 0;
      if (!Number.isFinite(maximum) || maximum > MAX_REPETITIONS) throw new Error("Invalid regular expression.");
    } else if (previous === "*" || previous === "+") {
      if (source.slice(index).match(/^[*+?]/)) throw new Error("Invalid regular expression.");
    }
  }
  return new RegExp(source, flags);
}
