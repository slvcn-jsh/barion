import { resolvePublicGatewayConfig, type PublicGatewayConfig } from '@/ai/config';
import type { GatewayAccessTokenProvider } from '@/ai/gatewayProvider';
import type { StudyDifficulty, TestQuestion } from '@/domain/types';
import { cloudTransmissionAllowed } from '@/privacy/preferences';

export type EnhanceVignettesOptions = {
  fetchImplementation?: typeof fetch;
  accessTokenProvider?: GatewayAccessTokenProvider;
  getGatewayConfig?: () => PublicGatewayConfig | null;
  isCloudAllowed?: () => Promise<boolean>;
};

type GatewayVignetteItem = {
  cardId?: unknown;
  vignetteStem?: unknown;
  leadInQuestion?: unknown;
  evidenceQuote?: unknown;
  locator?: unknown;
  sourceTitle?: unknown;
  rationale?: unknown;
};

export async function enhanceClinicalVignettesWithGateway(
  questions: TestQuestion[],
  difficulty: StudyDifficulty,
  options: EnhanceVignettesOptions = {},
): Promise<TestQuestion[]> {
  const candidates = questions
    .filter((question) => question.type === 'clinical-vignette' && question.vignette && question.card.evidence?.text)
    .slice(0, 10);

  if (!candidates.length) return questions;

  let config: PublicGatewayConfig | null = null;
  try {
    config = (options.getGatewayConfig ?? resolvePublicGatewayConfig)();
  } catch {
    return questions;
  }
  if (!config?.gatewayUrl) return questions;

  try {
    const cloudAllowed = options.isCloudAllowed
      ? await options.isCloudAllowed()
      : await cloudTransmissionAllowed('ai');
    if (!cloudAllowed) return questions;
  } catch {
    return questions;
  }

  const configuredToken = config.accessToken?.trim() || null;
  let token = configuredToken;
  if (!token && options.accessTokenProvider) {
    try {
      token = await options.accessTokenProvider(false);
    } catch {
      return questions;
    }
  }
  if (!token) return questions;

  const fetchImplementation = options.fetchImplementation ?? fetch;
  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), Math.min(config.timeoutMs, 20_000));

  try {
    const requestBody = JSON.stringify({
      requestId: `vignette-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      difficulty,
      cards: candidates.map((question) => ({
        cardId: question.card.id,
        cardType: question.card.cardType,
        prompt: question.card.prompt,
        answer: question.card.answer,
        evidenceText: question.card.evidence!.text,
        locator: question.card.evidence!.locator || 'Saved source',
        sourceTitle: question.card.evidence!.sourceTitle,
        distractors: question.options
          .filter((option) => option.id !== question.correctOptionId)
          .map((option) => option.label)
          .slice(0, 3),
      })),
    });

    const sendRequest = (bearer: string) =>
      fetchImplementation(`${config.gatewayUrl}/v1/clinical-vignettes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearer}`,
        },
        body: requestBody,
        signal: abortController.signal,
      });

    let response = await sendRequest(token);
    if (response.status === 401 && options.accessTokenProvider && !configuredToken) {
      const refreshed = await options.accessTokenProvider(true);
      if (refreshed) {
        response = await sendRequest(refreshed);
      }
    }
    if (!response.ok) return questions;

    const payload = (await response.json()) as { vignettes?: GatewayVignetteItem[] } | null;
    if (!payload || !Array.isArray(payload.vignettes)) return questions;

    const byCardId = new Map<string, GatewayVignetteItem>();
    for (const item of payload.vignettes) {
      if (
        item &&
        typeof item.cardId === 'string' &&
        typeof item.vignetteStem === 'string' &&
        item.vignetteStem.trim() &&
        typeof item.leadInQuestion === 'string' &&
        item.leadInQuestion.trim()
      ) {
        byCardId.set(item.cardId, item);
      }
    }
    if (!byCardId.size) return questions;

    return questions.map((question) => {
      if (question.type !== 'clinical-vignette' || !question.vignette) return question;
      const aiItem = byCardId.get(question.card.id);
      if (!aiItem) return question;
      return {
        ...question,
        prompt: String(aiItem.leadInQuestion).trim(),
        vignette: {
          ...question.vignette,
          stem: String(aiItem.vignetteStem).trim(),
          evidenceQuote:
            typeof aiItem.evidenceQuote === 'string' && aiItem.evidenceQuote.trim()
              ? aiItem.evidenceQuote.trim()
              : question.vignette.evidenceQuote,
          locator:
            typeof aiItem.locator === 'string' && aiItem.locator.trim()
              ? aiItem.locator.trim()
              : question.vignette.locator,
          sourceTitle:
            typeof aiItem.sourceTitle === 'string' && aiItem.sourceTitle.trim()
              ? aiItem.sourceTitle.trim()
              : question.vignette.sourceTitle,
          rationale:
            typeof aiItem.rationale === 'string' && aiItem.rationale.trim()
              ? aiItem.rationale.trim()
              : undefined,
          generationMode: 'gateway-ai',
        },
      };
    });
  } catch {
    return questions;
  } finally {
    clearTimeout(timeout);
  }
}
