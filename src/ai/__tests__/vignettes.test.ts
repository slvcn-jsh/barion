import { enhanceClinicalVignettesWithGateway } from '@/ai/vignettes';
import type { StudyCard, TestQuestion } from '@/domain/types';
import { createInitialFsrsCard } from '@/scheduler/fsrs';

function sampleVignetteQuestion(): TestQuestion {
  const card: StudyCard = {
    id: 'card-vig-1',
    deckId: 'deck-1',
    deckTitle: 'Pharmacology',
    prompt: 'Why avoid ACE inhibitors in pregnancy?',
    answer: 'Fetal renal toxicity and teratogenicity.',
    cardType: 'contraindication',
    status: 'source_extracted',
    isStarred: false,
    dueAt: '2026-04-01T00:00:00.000Z',
    fsrsCardJson: createInitialFsrsCard(new Date('2026-04-01T00:00:00.000Z')),
    evidence: {
      sourceTitle: 'Pharmacology Notes',
      locator: 'Page 42',
      text: 'ACE inhibitors are contraindicated in pregnancy due to fetal renal toxicity and teratogenicity.',
      supportScore: 0.95,
      verificationStatus: 'verified',
    },
  };

  return {
    id: 'question-card-vig-1-vignette',
    card,
    type: 'clinical-vignette',
    prompt: card.prompt,
    options: [],
    correctAnswer: card.answer,
    direction: 'front-to-back',
    vignette: {
      stem: 'Case context (Pharmacology Notes · Page 42): ACE inhibitors are contraindicated in pregnancy...',
      evidenceQuote: card.evidence!.text,
      locator: 'Page 42',
      sourceTitle: 'Pharmacology Notes',
      generationMode: 'local-grounded',
    },
  };
}

describe('enhanceClinicalVignettesWithGateway', () => {
  it('returns local-grounded questions untouched when cloud consent is disabled', async () => {
    const fetchMock = jest.fn();
    const input = [sampleVignetteQuestion()];

    const output = await enhanceClinicalVignettesWithGateway(input, 'standard', {
      fetchImplementation: fetchMock as unknown as typeof fetch,
      getGatewayConfig: () => ({
        gatewayUrl: 'https://gateway.barion.example',
        model: 'gemini-3.8-flash',
        timeoutMs: 30_000,
      }),
      isCloudAllowed: async () => false,
    });

    expect(output).toEqual(input);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('upgrades vignettes to gateway-ai mode when authenticated response succeeds', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        vignettes: [
          {
            cardId: 'card-vig-1',
            vignetteStem: 'A pregnant learner patient is reviewed for antihypertensive safety based on course pharmacology notes.',
            leadInQuestion: 'Which fetal organ complication contraindicates ACE inhibitors here?',
            rationale: 'Course text highlights fetal renal toxicity and teratogenicity.',
            evidenceQuote: 'ACE inhibitors are contraindicated in pregnancy due to fetal renal toxicity and teratogenicity.',
            locator: 'Page 42',
            sourceTitle: 'Pharmacology Notes',
          },
        ],
      }),
    }));

    const output = await enhanceClinicalVignettesWithGateway([sampleVignetteQuestion()], 'standard', {
      fetchImplementation: fetchMock as unknown as typeof fetch,
      getGatewayConfig: () => ({
        gatewayUrl: 'https://gateway.barion.example',
        model: 'gemini-3.8-flash',
        timeoutMs: 30_000,
      }),
      isCloudAllowed: async () => true,
      accessTokenProvider: async () => 'supabase-jwt',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(output[0].vignette?.generationMode).toBe('gateway-ai');
    expect(output[0].prompt).toBe('Which fetal organ complication contraindicates ACE inhibitors here?');
    expect(output[0].vignette?.rationale).toContain('fetal renal toxicity');
  });

  it('falls back safely to local-grounded questions on gateway error', async () => {
    const input = [sampleVignetteQuestion()];
    const fetchMock = jest.fn(async () => ({ ok: false, status: 503 }));

    const output = await enhanceClinicalVignettesWithGateway(input, 'standard', {
      fetchImplementation: fetchMock as unknown as typeof fetch,
      getGatewayConfig: () => ({
        gatewayUrl: 'https://gateway.barion.example',
        model: 'gemini-3.8-flash',
        timeoutMs: 30_000,
      }),
      isCloudAllowed: async () => true,
      accessTokenProvider: async () => 'supabase-jwt',
    });

    expect(output).toEqual(input);
  });
});
