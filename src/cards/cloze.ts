export type ClozeBackPart = {
  text: string;
  isCloze: boolean;
};

const CLOZE_TAG_RE = /\{\{c\d+::([\s\S]+?)(?:::([\s\S]+?))?\}\}/g;

const CARD_TYPE_LABELS: Record<string, string> = {
  'mechanism': 'Mechanism',
  'treatment-reasoning': 'Treatment',
  'diagnostic-reasoning': 'Diagnosis',
  'contraindication': 'Contraindication',
  'cloze-recall': 'Cloze Recall',
  'comparison': 'Comparison',
  'clinical-finding': 'Clinical Finding',
  'algorithm-step': 'Algorithm',
  'risk-factor': 'Risk Factor',
  'classification': 'Classification',
  'definition': 'Definition',
};

export function isClozePrompt(prompt: string): boolean {
  return /\{\{c\d+::[^}]+\}\}/.test(prompt);
}

export function formatClozeFront(prompt: string): string {
  return prompt.replace(CLOZE_TAG_RE, (_match, _answer: string, hint?: string) => {
    const cleanHint = hint?.trim();
    return cleanHint ? `[ ${cleanHint} ]` : '[ _____ ]';
  });
}

export function parseClozeBackParts(prompt: string): ClozeBackPart[] {
  const parts: ClozeBackPart[] = [];
  let cursor = 0;
  for (const match of prompt.matchAll(CLOZE_TAG_RE)) {
    const idx = match.index ?? 0;
    if (idx > cursor) {
      parts.push({ text: prompt.slice(cursor, idx), isCloze: false });
    }
    const revealed = (match[1] ?? '').trim();
    if (revealed) {
      parts.push({ text: revealed, isCloze: true });
    }
    cursor = idx + match[0].length;
  }
  if (cursor < prompt.length) {
    parts.push({ text: prompt.slice(cursor), isCloze: false });
  }
  return parts.length ? parts : [{ text: prompt, isCloze: false }];
}

export function formatCardTypeLabel(cardType: string): string | null {
  const normalized = (cardType || '').trim().toLowerCase();
  return CARD_TYPE_LABELS[normalized] ?? null;
}
