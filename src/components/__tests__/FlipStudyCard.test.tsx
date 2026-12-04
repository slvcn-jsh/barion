import { render, fireEvent } from '@testing-library/react-native';
import type { StudyCard } from '@/domain/types';
import { FlipStudyCard, getStudyCardRevealAccessibility } from '@/components/FlipStudyCard';

const card = {
  id: 'card-1',
  deckId: 'deck-1',
  deckTitle: 'Autonomic nervous system',
  prompt: 'What does sympathetic beta-1 activation do?',
  answer: 'It increases heart rate and contractility.',
  cardType: 'concept',
  status: 'verified',
  isStarred: false,
  dueAt: '2026-01-05T08:00:00.000Z',
  fsrsCardJson: '{}',
  lastReviewedAt: null,
  isSuspended: false,
} as StudyCard;

describe('FlipStudyCard accessibility', () => {
  it('names reveal action with card prompt and reports collapsed state', () => {
    expect(getStudyCardRevealAccessibility(card.prompt, false)).toEqual({
      accessibilityHint: 'Reveals the answer for this study card',
      accessibilityLabel: `Reveal answer: ${card.prompt}`,
      accessibilityRole: 'button',
      accessibilityState: { expanded: false },
    });
    expect(getStudyCardRevealAccessibility(card.prompt, true).accessibilityState).toEqual({ expanded: true });
  });
});


jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/hooks/useScreenActivity', () => ({ useReducedMotion: () => true }));

it('applies expanded evidence preference and keeps source available when compact', async () => {
  const sourceCard = { ...card, evidence: { sourceTitle: 'Study notes', locator: 'Page 3', text: 'Exact supporting evidence.' } } as StudyCard;
  const screen = await render(<FlipStudyCard card={sourceCard} revealed evidenceDisplay="expanded" onFlip={() => undefined} />);
  expect(screen.getByText('"Exact supporting evidence."')).toBeTruthy();
  await screen.rerender(<FlipStudyCard card={sourceCard} revealed evidenceDisplay="compact" onFlip={() => undefined} />);
  expect(screen.queryByText('"Exact supporting evidence."')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Toggle source provenance'));
  expect(screen.getByText('"Exact supporting evidence."')).toBeTruthy();
});

it('masks cloze deletions on the front, highlights revealed terms on back, and renders card type pill', async () => {
  const clozeCard = {
    ...card,
    cardType: 'cloze-recall',
    prompt: 'Loop diuretics inhibit the {{c1::NKCC2::cotransporter}} in the thick ascending limb.',
    answer: 'Answer: NKCC2 cotransporter.\nWhy it matters: Inhibition drives natriuresis.\nStudy note: Watch for hypokalemia.',
  } as StudyCard;

  expect(getStudyCardRevealAccessibility(clozeCard.prompt, false).accessibilityLabel).toBe(
    'Reveal answer: Loop diuretics inhibit the [ cotransporter ] in the thick ascending limb.',
  );

  const screen = await render(<FlipStudyCard card={clozeCard} revealed={false} onFlip={() => undefined} />);
  expect(screen.getAllByText('Cloze Recall').length).toBeGreaterThanOrEqual(1);
  expect(screen.getByText('Loop diuretics inhibit the [ cotransporter ] in the thick ascending limb.')).toBeTruthy();

  await screen.rerender(<FlipStudyCard card={clozeCard} revealed onFlip={() => undefined} />);
  expect(screen.getByText('Why it matters')).toBeTruthy();
  expect(screen.getByText('Inhibition drives natriuresis.')).toBeTruthy();
  expect(screen.getByText('Study note')).toBeTruthy();
  expect(screen.getByText('Watch for hypokalemia.')).toBeTruthy();
});

it('invokes quality feedback callback from revealed card back', async () => {
  const onFeedback = jest.fn();
  const screen = await render(
    <FlipStudyCard card={card} revealed qualityFeedback={null} onQualityFeedback={onFeedback} onFlip={() => undefined} />,
  );
  await fireEvent.press(screen.getByLabelText('Rate card helpful'));
  expect(onFeedback).toHaveBeenCalledWith('helpful');
  await fireEvent.press(screen.getByLabelText('Rate card unclear'));
  expect(onFeedback).toHaveBeenCalledWith('unclear');
});
