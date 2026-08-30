export interface SanitizeResult {
  text: string;
  removedMassMentions: number;
  removedEntityMentions: number;
  truncatedTo: number | null;
}

const MASS_MENTION = /@(?<kind>everyone|here)/gi;
const USER_MENTION = /<@!?(?<id>\d+)>/g;
const ROLE_MENTION = /<@&(?<id>\d+)>/g;
const CHANNEL_MENTION = /<#(?<id>\d+)>/g;

// Invisible/format characters (zero-width spaces, LRM/RLM, bidi controls, BOM,
// soft hyphen, word joiners). ZWJ/ZWNJ are kept because emoji and some scripts need them.
const INVISIBLE_CHARS = /[\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;

export function stripInvisibleChars(text: string): string {
  return text.replace(INVISIBLE_CHARS, "");
}

export function sanitizeAdContent(raw: string, maxChars = 4000): SanitizeResult {
  let removedMassMentions = 0;
  let removedEntityMentions = 0;

  // Invisible characters must go FIRST: a hidden @\u200beveryone would otherwise
  // normalize into a live ping, and the ZWSP inserted below must survive.
  let text = stripInvisibleChars(raw);

  text = text.replace(MASS_MENTION, (_m, kind: string) => {
    removedMassMentions += 1;
    return `@\u200b${kind}`;
  });

  text = text.replace(USER_MENTION, () => {
    removedEntityMentions += 1;
    return "";
  });
  text = text.replace(ROLE_MENTION, () => {
    removedEntityMentions += 1;
    return "";
  });
  text = text.replace(CHANNEL_MENTION, () => {
    removedEntityMentions += 1;
    return "";
  });

  const truncatedTo = text.length > maxChars ? maxChars : null;
  if (truncatedTo !== null) text = text.slice(0, maxChars);

  return { text, removedMassMentions, removedEntityMentions, truncatedTo };
}

export function containsPingingMention(text: string): boolean {
  return /@(?:everyone|here)/i.test(text) || /<@!?&?\d+>/.test(text);
}
