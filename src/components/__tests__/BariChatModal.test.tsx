import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { BariChatModal } from '@/components/BariChatModal';

const mockConversation = jest.fn();
const mockSave = jest.fn();
const mockSend = jest.fn();
jest.mock('@/storage/repository', () => ({
  getOrCreateBariConversation: (...args: unknown[]) => mockConversation(...args),
  saveBariMessage: (...args: unknown[]) => mockSave(...args),
  clearBariConversation: jest.fn(async () => undefined),
  getBariConversationMessages: jest.fn(async () => ({ messages: [], hasMore: false })),
}));
jest.mock('@/ai/bariChat', () => ({ sendBariChatMessage: (...args: unknown[]) => mockSend(...args) }));
jest.mock('@/auth', () => ({ createSupabaseAccessTokenProvider: () => async () => null }));
jest.mock('@/components/bari3d', () => ({ BariModel: () => null }));
jest.mock('@/components/BariMascot', () => ({ BariMascot: () => null }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
let mockIdCounter = 0;
jest.mock('@/domain/ids', () => ({ createId: (prefix: string) => `${prefix}_${++mockIdCounter}`, nowIso: () => new Date().toISOString() }));
const evidence = [{ segmentId: 'seg-1', locator: 'Page 1', sectionPath: 'Topic', text: 'Source evidence.' }];

it('ignores a late response after opening another card conversation', async () => {
  mockConversation.mockImplementation(async (_type, id) => ({ id, messages: [] }));
  let resolveAnswer!: (value: unknown) => void;
  mockSend.mockImplementationOnce(() => new Promise((resolve) => { resolveAnswer = resolve; }));
  const screen = await render(<BariChatModal visible onClose={() => undefined} contextType="card" contextId="card-a" evidence={evidence} />);
  await waitFor(() => expect(screen.getByLabelText('Message Bari').props.editable).toBe(true));
  await fireEvent.changeText(screen.getByLabelText('Message Bari'), 'Question for A');
  await fireEvent.press(screen.getByLabelText('Send message'));
  await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
  await screen.rerender(<BariChatModal visible onClose={() => undefined} contextType="card" contextId="card-b" evidence={evidence} />);
  await waitFor(() => expect(mockConversation).toHaveBeenLastCalledWith('card', 'card-b', 'Study Assistant'));
  await act(async () => resolveAnswer({ message: 'Late answer for A', citations: [], evidence, generation: { provider: 'gemini' } }));
  expect(screen.queryByText('Late answer for A')).toBeNull();
  expect(screen.queryByText('Question for A')).toBeNull();
});

it('requires source context before sending a grounded question', async () => {
  mockSend.mockClear(); mockSave.mockReset(); mockSave.mockResolvedValue(undefined); mockConversation.mockResolvedValue({ id: 'general', messages: [] });
  const screen = await render(<BariChatModal visible onClose={() => undefined} />);
  await waitFor(() => expect(screen.getByLabelText('Message Bari').props.editable).toBe(true));
  await fireEvent.changeText(screen.getByLabelText('Message Bari'), 'Explain a disease');
  await fireEvent.press(screen.getByLabelText('Send message'));
  await waitFor(() => expect(screen.getByText('Choose a card or source with linked evidence before asking a study question.')).toBeTruthy());
  expect(mockSend).not.toHaveBeenCalled();
});

it('aborts the pending chat request when the modal closes', async () => {
  mockSend.mockReset(); mockSave.mockReset(); mockSave.mockResolvedValue(undefined);
  mockConversation.mockResolvedValue({ id: 'conv-abort', messages: [] });
  let capturedSignal: AbortSignal | undefined;
  mockSend.mockImplementationOnce((_payload: unknown, options: { signal?: AbortSignal }) => {
    capturedSignal = options?.signal;
    return new Promise(() => undefined);
  });

  const screen = await render(<BariChatModal visible onClose={() => undefined} contextType="card" contextId="card-1" evidence={evidence} />);
  await waitFor(() => expect(screen.getByLabelText('Message Bari').props.editable).toBe(true));
  await fireEvent.changeText(screen.getByLabelText('Message Bari'), 'Question while open');
  await fireEvent.press(screen.getByLabelText('Send message'));
  await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
  expect(capturedSignal?.aborted).toBe(false);

  await screen.rerender(<BariChatModal visible={false} onClose={() => undefined} contextType="card" contextId="card-1" evidence={evidence} />);
  expect(capturedSignal?.aborted).toBe(true);
});

it('shows not-saved state and retries saving an existing answer without regenerating', async () => {
  mockSend.mockReset(); mockSave.mockReset();
  mockConversation.mockResolvedValue({ id: 'conv-save', messages: [] });
  mockSave
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('sqlite busy'))
    .mockResolvedValueOnce(undefined);
  mockSend.mockResolvedValueOnce({
    message: 'Grounded answer text.',
    citations: [],
    evidence,
    generation: { provider: 'gemini' },
  });

  const screen = await render(<BariChatModal visible onClose={() => undefined} contextType="card" contextId="card-1" evidence={evidence} />);
  await waitFor(() => expect(screen.getByLabelText('Message Bari').props.editable).toBe(true));
  await fireEvent.changeText(screen.getByLabelText('Message Bari'), 'Explain source');
  await fireEvent.press(screen.getByLabelText('Send message'));

  await waitFor(() => expect(screen.getByText(/not saved on this device/i)).toBeTruthy());
  expect(mockSend).toHaveBeenCalledTimes(1);

  await fireEvent.press(screen.getByLabelText('Retry saving answer'));
  await waitFor(() => expect(screen.getByText('Message saved on this device.')).toBeTruthy());
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockSave).toHaveBeenCalledTimes(3);
});

it('displays offline source excerpt provenance pill and rate-limit notice on quota fallback', async () => {
  mockSend.mockReset(); mockSave.mockReset(); mockSave.mockResolvedValue(undefined);
  mockConversation.mockResolvedValue({ id: 'conv-rate-limit', messages: [] });
  mockSend.mockResolvedValueOnce({
    message: 'Based on your notes (Page 1): "Source evidence."',
    citations: [{ segmentId: 'seg-1', locator: 'Page 1', sectionPath: 'Topic' }],
    evidence,
    warnings: ['fallback_reason:rate_limited'],
    generation: { provider: 'local-fallback', model: 'deterministic-retrieval', requestId: 'local-1' },
  });

  const screen = await render(<BariChatModal visible onClose={() => undefined} contextType="deck" contextId="deck-1" evidence={evidence} />);
  await waitFor(() => expect(screen.getByLabelText('Message Bari').props.editable).toBe(true));
  await fireEvent.changeText(screen.getByLabelText('Message Bari'), 'Explain topic');
  await fireEvent.press(screen.getByLabelText('Send message'));

  await waitFor(() => expect(screen.getByText('Offline source excerpt')).toBeTruthy());
  expect(screen.getByText('Cloud AI rate limit reached. Showing an offline source excerpt instead.')).toBeTruthy();
});

it('resolves library-wide evidence via resolveEvidence when opened without explicit evidence', async () => {
  mockSend.mockReset(); mockSave.mockReset(); mockSave.mockResolvedValue(undefined);
  mockConversation.mockResolvedValue({ id: 'conv-home-lib', messages: [] });
  mockSend.mockResolvedValueOnce({
    message: 'Selected source excerpts:\n\nMetformin decreases hepatic glucose production.\n(Endocrinology · Page 2)',
    citations: [],
    evidence,
    generation: { provider: 'gemini', model: 'gemini-2.5-flash', requestId: 'req-lib' },
  });
  const resolveEvidence = jest.fn(async () => evidence);

  const screen = await render(
    <BariChatModal visible onClose={() => undefined} contextType="general" resolveEvidence={resolveEvidence} />,
  );
  await waitFor(() => expect(screen.getByLabelText('Message Bari').props.editable).toBe(true));
  await fireEvent.changeText(screen.getByLabelText('Message Bari'), 'How does metformin work?');
  await fireEvent.press(screen.getByLabelText('Send message'));

  await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
  expect(resolveEvidence).toHaveBeenCalledWith('How does metformin work?');
  expect(mockSend.mock.calls[0][0]).toEqual(expect.objectContaining({
    message: 'How does metformin work?',
    evidence,
  }));
});
