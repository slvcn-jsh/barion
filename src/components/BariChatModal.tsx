import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  type PressableProps,
  type StyleProp,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ViewStyle,
} from 'react-native';

import { sendBariChatMessage, sendBariChatMessageStream } from '@/ai/bariChat';
import { inspectCloudAiReadiness, type CloudAiReadiness } from '@/ai/cloudReadiness';
import type { BariChatSourceSegment, BariCitation } from '@/ai/types';
import { createId } from '@/domain/ids';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ModalFocusScope } from '@/components/ModalFocusScope';
import { AppButton } from '@/components/AppButton';
import { createSupabaseAccessTokenProvider } from '@/auth';
import { BariMascot } from '@/components/BariMascot';
import { BariModel, type Bari3DState } from '@/components/bari3d';
import { clearBariConversation, getBariConversationMessages, getOrCreateBariConversation, saveBariMessage } from '@/storage/repository';
import { colors, fonts, radii, shadows, webFocusOutline } from '@/theme/colors';

function InteractivePressable({
  style,
  hoverStyle,
  focusStyle,
  disabled,
  ...props
}: PressableProps & {
  style?: StyleProp<ViewStyle>;
  hoverStyle?: StyleProp<ViewStyle>;
  focusStyle?: StyleProp<ViewStyle>;
}) {
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);

  return (
    <Pressable
      {...props}
      disabled={disabled}
      onBlur={() => setFocused(false)}
      onFocus={() => setFocused(true)}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({ pressed }) => [
        style,
        hovered && !disabled && !pressed && (hoverStyle ?? styles.interactiveHovered),
        focused && !disabled && (focusStyle ?? styles.interactiveFocused),
        pressed && !disabled && styles.interactivePressed,
      ]}
    />
  );
}

export type ChatMessage = {
  id: string;
  role: 'user' | 'bari';
  text: string;
  citations?: BariCitation[];
  evidence?: BariChatSourceSegment[];
  provenanceLabel?: string;
  createdAt: string;
  saveState?: 'saving' | 'failed';
};

type Props = {
  visible: boolean;
  onClose: () => void;
  contextType?: 'card' | 'deck' | 'general';
  contextId?: string;
  contextTitle?: string;
  evidence?: BariChatSourceSegment[];
  resolveEvidence?: (query: string) => Promise<BariChatSourceSegment[]>;
  initialPrompt?: string;
};

const STRICT_SUGGESTIONS = [
  'What are the key facts here?',
  'List criteria or thresholds',
  'What risks or contraindications are noted?',
  'Summarize the mechanism from notes',
];

const CARD_EXPLAIN_SUGGESTIONS = [
  'Break down why this is right',
  'Give me a memory hook',
  'Quiz me with a harder twist',
  'Compare with similar concepts',
];

const DECK_EXPLAIN_SUGGESTIONS = [
  'Summarize the highest-yield topics',
  'Quiz me with 3 exam questions',
  'Compare the key concepts here',
  'What are the biggest exam traps?',
];

const REPLY_FOLLOWUPS = [
  'Give me a mnemonic',
  'Quiz me on this',
  'Explain simpler',
];

const EMPTY_EVIDENCE: BariChatSourceSegment[] = [];

const FOLLOWUP_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'what', 'when',
  'where', 'which', 'why', 'how', 'are', 'was', 'were', 'can', 'does', 'about',
  'your', 'have', 'has', 'had', 'not', 'but', 'all', 'more', 'explain', 'please',
  'elaborate', 'clarify', 'mean', 'means',
]);

function buildRetrievalQuery(currentMessage: string, historyMessages: ChatMessage[], fallbackTitle?: string): string {
  const tokens = (currentMessage.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [])
    .filter((token) => !FOLLOWUP_STOPWORDS.has(token) && token.length >= 2);
  if (tokens.length >= 2) return currentMessage;
  for (let idx = historyMessages.length - 1; idx >= 0; idx -= 1) {
    const item = historyMessages[idx];
    if (item.role === 'user' && item.text.trim()) {
      return `${item.text.trim()} ${currentMessage}`.trim();
    }
  }
  return fallbackTitle ? `${fallbackTitle} ${currentMessage}`.trim() : currentMessage;
}

function mergeUniqueEvidence(
  primary: BariChatSourceSegment[],
  resolved: BariChatSourceSegment[],
  limit = 10,
): BariChatSourceSegment[] {
  const seen = new Set<string>();
  const merged: BariChatSourceSegment[] = [];
  for (const item of [...primary, ...resolved]) {
    if (!item.segmentId || !item.text?.trim() || seen.has(item.segmentId)) continue;
    seen.add(item.segmentId);
    merged.push(item);
    if (merged.length >= limit) break;
  }
  return merged;
}

function greetingMessage(hasEvidence: boolean, usesLibraryResolver: boolean): ChatMessage {
  return {
    id: 'msg-greeting',
    role: 'bari',
    text: hasEvidence
      ? (usesLibraryResolver
          ? 'Ask a question across your saved study library.'
          : 'Ask a question about the linked source evidence.')
      : 'Open a card or source first to ask grounded study questions. Your local library remains available offline.',
    createdAt: new Date().toISOString(),
  };
}

const BARI_TRANSIENT_STATE_MS = 3600;

const BARI_STATE_MESSAGE: Record<Bari3DState, string> = {
  idle: 'Ready for your next study question.',
  greeting: 'Source-grounded explanations from your study materials.',
  thinking: 'Reading your notes and checking source evidence…',
  explaining: 'Building your explanation from linked evidence.',
  celebrating: 'Strong work. Keep the momentum going.',
  encouraging: 'You are making progress. Keep asking questions.',
  offline: 'Offline answer ready from evidence stored on this device.',
  error: 'Bari hit a problem. Your chat and notes remain safe.',
};

function renderMarkdownInline(line: string, keyPrefix: string) {
  const parts = line.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <Text key={`${keyPrefix}-b-${idx}`} style={{ fontFamily: fonts.bold }}>
          {part.slice(2, -2)}
        </Text>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <Text key={`${keyPrefix}-c-${idx}`} style={styles.inlineCode}>
          {` ${part.slice(1, -1)} `}
        </Text>
      );
    }
    return part;
  });
}

function FormattedMessageText({
  text,
  style,
}: {
  text: string;
  style: object[];
}) {
  const hasFormatting =
    text.includes('**')
    || text.includes('`')
    || /(?:^|\n)[ \t]*(?:#{1,4}[ \t]+|[-*][ \t]+)/.test(text);
  if (!hasFormatting) {
    return (
      <Text selectable style={style}>
        {text}
      </Text>
    );
  }
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  return (
    <Text selectable style={style}>
      {lines.map((rawLine, lineIdx) => {
        const headingMatch = rawLine.match(/^[ \t]*#{1,4}[ \t]+(.+)$/);
        if (headingMatch) {
          return (
            <React.Fragment key={`ln-${lineIdx}`}>
              {lineIdx > 0 ? '\n' : null}
              <Text style={styles.markdownHeading}>{headingMatch[1].trim()}</Text>
            </React.Fragment>
          );
        }
        const formattedLine = rawLine.replace(/^[ \t]*[-*][ \t]+/, '• ');
        return (
          <React.Fragment key={`ln-${lineIdx}`}>
            {lineIdx > 0 ? '\n' : null}
            {renderMarkdownInline(formattedLine, `ln-${lineIdx}`)}
          </React.Fragment>
        );
      })}
    </Text>
  );
}

const ChatMessageBubble = React.memo(function ChatMessageBubble({
  msg,
  expandedLocator,
  onToggleCitation,
  onCreateCard,
  evidence,
}: {
  msg: ChatMessage;
  expandedLocator: string | null;
  onToggleCitation: (locator: string) => void;
  onCreateCard?: (msg: ChatMessage) => void;
  evidence: BariChatSourceSegment[];
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      const clipboard = (globalThis as { navigator?: { clipboard?: { writeText?: (value: string) => Promise<void> } } }).navigator?.clipboard;
      if (clipboard?.writeText) {
        await clipboard.writeText(msg.text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  }

  return (
    <View
      style={[
        styles.messageBubble,
        msg.role === 'user' ? styles.userBubble : styles.bariBubble,
      ]}
    >
      {msg.role === 'bari' ? (
        <View style={styles.bariHeaderRow}>
          <BariMascot size="sm" expression="explaining" showBadge animated={false} />
          <Text style={styles.bariName}>Bari</Text>
          {msg.provenanceLabel ? (
            <View style={styles.provenancePill}>
              <Text numberOfLines={1} style={styles.provenanceText}>
                {msg.provenanceLabel}
              </Text>
            </View>
          ) : null}
          {!msg.id.startsWith('msg-greeting') ? (
            <View style={styles.headerActionsRight}>
              {onCreateCard ? (
                <InteractivePressable
                  accessibilityLabel="Create flashcard from Bari reply"
                  accessibilityRole="button"
                  onPress={() => onCreateCard(msg)}
                  style={styles.copyButton}
                >
                  <Ionicons name="add-circle-outline" size={13} color={colors.blueDark} />
                  <Text style={styles.makeCardLabel}>Make card</Text>
                </InteractivePressable>
              ) : null}
              <InteractivePressable
                accessibilityLabel="Copy Bari reply"
                accessibilityRole="button"
                onPress={() => void handleCopy()}
                style={styles.copyButton}
              >
                <Ionicons name={copied ? 'checkmark-outline' : 'copy-outline'} size={13} color={colors.inkSoft} />
                {copied ? <Text style={styles.copyLabel}>Copied</Text> : null}
              </InteractivePressable>
            </View>
          ) : null}
        </View>
      ) : null}

      <FormattedMessageText
        text={msg.text}
        style={[
          styles.messageText,
          msg.role === 'user' ? styles.userMessageText : styles.bariMessageText,
        ]}
      />

      {msg.citations && msg.citations.length > 0 ? (
        <View style={styles.citationsContainer}>
          <Text style={styles.citationsLabel}>SOURCE EVIDENCE</Text>
          <View style={styles.citationPills}>
            {msg.citations.map((cit, idx) => {
              const locator = cit.locator || `Source ${idx + 1}`;
              const citationKey = `${msg.id}:cit:${idx}`;
              const isExpanded = expandedLocator === citationKey;
              const segmentPool = msg.evidence && msg.evidence.length > 0 ? msg.evidence : evidence;
              const matchingSegment = segmentPool.find(
                (e) => (cit.segmentId && e.segmentId === cit.segmentId) || (cit.locator && e.locator === cit.locator),
              );
              const snippetText = cit.text?.trim() || matchingSegment?.text || '';
              const sectionLabel = cit.sectionPath || matchingSegment?.sectionPath || locator;

              return (
                <View key={citationKey} style={styles.citationItem}>
                  <InteractivePressable
                    accessibilityLabel={`View citation: ${locator}`}
                    accessibilityRole="button"
                    onPress={() => onToggleCitation(citationKey)}
                    style={[styles.citationPill, isExpanded && styles.citationPillActive]}
                  >
                    <Ionicons name="bookmark-outline" size={13} color={colors.tealDark} />
                    <Text style={styles.citationText}>{locator}</Text>
                    <Ionicons
                      name={isExpanded ? 'chevron-up' : 'chevron-down'}
                      size={12}
                      color={colors.tealDark}
                    />
                  </InteractivePressable>

                  {isExpanded && snippetText ? (
                    <View style={styles.expandedCitationCard}>
                      <Text style={styles.expandedCitationPath}>{sectionLabel}</Text>
                      <Text selectable style={styles.expandedCitationText}>{snippetText}</Text>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        </View>
      ) : msg.role === 'bari' && msg.evidence && msg.evidence.length > 0 ? (
        <View style={styles.citationsContainer}>
          <Text style={styles.citationsLabel}>REFERENCED NOTES</Text>
          <View style={styles.citationPills}>
            {msg.evidence.map((seg, idx) => {
              const locator = seg.locator || `Note ${idx + 1}`;
              const citationKey = `${msg.id}:ev:${idx}`;
              const isExpanded = expandedLocator === citationKey;
              return (
                <View key={citationKey} style={styles.citationItem}>
                  <InteractivePressable
                    accessibilityLabel={`View referenced note: ${locator}`}
                    accessibilityRole="button"
                    onPress={() => onToggleCitation(citationKey)}
                    style={[styles.citationPill, isExpanded && styles.citationPillActive]}
                  >
                    <Ionicons name="document-text-outline" size={13} color={colors.tealDark} />
                    <Text style={styles.citationText}>{locator}</Text>
                    <Ionicons
                      name={isExpanded ? 'chevron-up' : 'chevron-down'}
                      size={12}
                      color={colors.tealDark}
                    />
                  </InteractivePressable>
                  {isExpanded ? (
                    <View style={styles.expandedCitationCard}>
                      <Text style={styles.expandedCitationPath}>{seg.sectionPath || locator}</Text>
                      <Text selectable style={styles.expandedCitationText}>{seg.text}</Text>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        </View>
      ) : null}
    </View>
  );
});

export function BariChatModal({
  visible,
  onClose,
  contextType = 'general',
  contextId,
  contextTitle,
  evidence = EMPTY_EVIDENCE,
  resolveEvidence,
  initialPrompt,
}: Props) {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [initializing, setInitializing] = useState(true);
  const [chatMode, setChatMode] = useState<'source-strict' | 'explain'>('explain');
  const [suggestExplainMode, setSuggestExplainMode] = useState(false);
  const [canRetryLast, setCanRetryLast] = useState(false);
  const epoch = useRef(0);
  const sendLock = useRef(false);
  const hasEvidenceContext = evidence.length > 0 || Boolean(resolveEvidence);
  const evidenceContextRef = useRef({ hasEvidence: hasEvidenceContext, usesResolver: Boolean(resolveEvidence) && evidence.length === 0 });
  evidenceContextRef.current = { hasEvidence: hasEvidenceContext, usesResolver: Boolean(resolveEvidence) && evidence.length === 0 };
  const [bariState, setBariState] = useState<Bari3DState>('greeting');
  const [expandedCitation, setExpandedCitation] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failedSaves, setFailedSaves] = useState<Record<string, { message: ChatMessage; conversationId: string }>>({});
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [cloudReadiness, setCloudReadiness] = useState<CloudAiReadiness | null>(null);
  const [slowWake, setSlowWake] = useState(false);
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const requestController = useRef<AbortController | null>(null);
  const pendingAnswers = useRef(new Map<string, () => Promise<void>>());
  const historyLock = useRef(false);
  const autoScroll = useRef(true);
  const flatListRef = useRef<FlatList<ChatMessage>>(null);
  const lastQueryRef = useRef<{
    text: string;
    history: { role: 'user' | 'bari'; text: string }[];
    activeEvidence: BariChatSourceSegment[];
    targetConversation: string;
  } | null>(null);

  useEffect(() => {
    if (bariState !== 'greeting' && bariState !== 'explaining') return;
    const timeout = setTimeout(() => setBariState('idle'), BARI_TRANSIENT_STATE_MS);
    return () => clearTimeout(timeout);
  }, [bariState]);

  useEffect(() => {
    if (!loading) {
      setSlowWake(false);
      return;
    }
    const timeout = setTimeout(() => setSlowWake(true), 8000);
    return () => clearTimeout(timeout);
  }, [loading]);

  useEffect(() => {
    const version = ++epoch.current;
    requestController.current?.abort(); requestController.current = null;
    pendingAnswers.current.clear(); historyLock.current = false;
    setFailedSaves({}); setNotice(null); setHasMore(false); setNextCursor(undefined); setLoadingHistory(false);
    setSuggestExplainMode(false); setCanRetryLast(false); setStreamingText(null); lastQueryRef.current = null;
    sendLock.current = false;
    setLoading(false);
    setConversationId(null);
    setMessages([]);
    setInput(initialPrompt || '');
    setExpandedCitation(null);
    setCloudReadiness(null);
    setInitializing(true);
    if (!visible) return;
    setBariState('greeting');
    let active = true;
    void inspectCloudAiReadiness()
      .then((nextReadiness) => {
        if (active && version === epoch.current) setCloudReadiness(nextReadiness);
      })
      .catch(() => undefined);
    void (async () => {
      try {
        const conv = await getOrCreateBariConversation(
          contextType,
          contextId,
          contextTitle || 'Study Assistant',
        );
        if (!active || version !== epoch.current) return;
        setConversationId(conv.id);
        setHasMore(Boolean(conv.hasMore)); setNextCursor(conv.nextCursor);
        setInitializing(false);
        if (conv.messages.length > 0) {
          setBariState('idle');
          setMessages(
            conv.messages.map((m) => ({
              id: m.id,
              role: m.role,
              text: m.text,
              citations: m.citations,
              evidence: m.evidence,
              createdAt: m.createdAt,
            })),
          );
        } else {
          setMessages([greetingMessage(
            evidenceContextRef.current.hasEvidence,
            evidenceContextRef.current.usesResolver,
          )]);
        }

      } catch {
        if (!active || version !== epoch.current) return;
        setInitializing(false);
        setBariState('error');
        setMessages([{
          id: 'msg-greeting-fallback',
          role: 'bari',
          text: 'This conversation could not be opened. Close Bari and try again. Your library is unchanged.',
          createdAt: new Date().toISOString(),
        }]);
      }
    })();
    return () => { active = false; epoch.current += 1; requestController.current?.abort(); };
  }, [visible, contextId, contextType, contextTitle, initialPrompt]);

  async function persistMessage(message: ChatMessage, targetConversation: string, version: number) {
    try {
      await saveBariMessage(targetConversation, message.role, message.text, message.citations ?? [], message.evidence ?? [], message.id, message.createdAt);
      if (version === epoch.current) {
        setFailedSaves((previous) => { const next = { ...previous }; delete next[message.id]; return next; });
        setMessages((previous) => previous.map((item) => item.id === message.id ? { ...item, saveState: undefined } : item));
      }
      return true;
    } catch {
      if (version === epoch.current) {
        setFailedSaves((previous) => ({ ...previous, [message.id]: { message, conversationId: targetConversation } }));
        setMessages((previous) => previous.map((item) => item.id === message.id ? { ...item, saveState: 'failed' } : item));
        setNotice('A message is not saved on this device. Retry saving before closing Bari. Saving an existing answer does not request AI again.');
      }
      return false;
    }
  }

  async function requestAnswer(
    targetConversation: string,
    text: string,
    history: { role: 'user' | 'bari'; text: string }[],
    activeEvidence: BariChatSourceSegment[],
    version: number,
    modeOverride?: 'source-strict' | 'explain',
  ) {
    if (version !== epoch.current) return;
    const activeMode = modeOverride ?? chatMode;
    lastQueryRef.current = { text, history, activeEvidence, targetConversation };
    const controller = new AbortController(); requestController.current = controller;
    setBariState('thinking');
    setStreamingText(null);
    setSuggestExplainMode(false);
    setCanRetryLast(false);
    try {
      const requestPayload = {
        conversationId: targetConversation,
        message: text,
        history,
        evidence: activeEvidence,
        mode: activeMode,
        deckId: contextType === 'deck' ? contextId : undefined,
      };
      const requestOptions = {
        accessTokenProvider: createSupabaseAccessTokenProvider(), signal: controller.signal,
      };
      const response = activeMode === 'explain' && typeof sendBariChatMessageStream === 'function'
        ? await sendBariChatMessageStream(requestPayload, requestOptions, {
            onDelta: (partial) => {
              if (version === epoch.current && !controller.signal.aborted) {
                autoScroll.current = true;
                setStreamingText(partial);
                setBariState('explaining');
              }
            },
          })
        : await sendBariChatMessage(requestPayload, requestOptions);
      if (version !== epoch.current || controller.signal.aborted) return;
      setStreamingText(null);
      const isLocalFallback = response.generation.provider === 'local-fallback';
      const warnings = Array.isArray(response.warnings) ? response.warnings : [];
      const insufficientSupport = warnings.includes('insufficient-source-support');
      const message: ChatMessage = {
        id: createId('msg'),
        role: 'bari',
        text: response.message,
        citations: response.citations,
        evidence: response.evidence,
        provenanceLabel: isLocalFallback
          ? 'Offline source excerpt'
          : (activeMode === 'explain' ? 'Cloud AI · Explain' : 'Cloud AI'),
        createdAt: new Date().toISOString(),
        saveState: 'saving',
      };
      autoScroll.current = true; setMessages((previous) => [...previous, message]);
      setBariState(isLocalFallback ? 'offline' : 'explaining');
      if (isLocalFallback) {
        setCanRetryLast(true);
        if (warnings.includes('offline_fallback_partial_stream')) {
          setNotice('Cloud AI stream stopped mid-answer. Showing an offline excerpt from your saved notes instead.');
        } else if (warnings.includes('fallback_reason:rate_limited')) {
          setNotice('Cloud AI rate limit reached. Showing an offline source excerpt instead.');
        } else if (warnings.includes('fallback_reason:quota_exhausted')) {
          setNotice('Cloud AI daily or provider quota was reached. Showing an offline excerpt from your saved notes.');
        } else if (warnings.includes('fallback_reason:billing_required')) {
          setNotice('Cloud AI provider billing needs attention. Showing an offline excerpt from your saved notes.');
        } else if (warnings.includes('fallback_reason:output_truncated')) {
          setNotice('Cloud AI answer was cut short by output limits. Showing an offline excerpt from your saved notes.');
        } else if (warnings.includes('fallback_reason:safety_refusal')) {
          setNotice('Cloud AI declined that phrasing. Showing an offline excerpt from your saved notes.');
        } else if (warnings.includes('fallback_reason:request_too_large')) {
          setNotice('This chat context was too large for Cloud AI. Showing an offline excerpt from your saved notes.');
        } else if (warnings.includes('fallback_reason:configuration_error')) {
          setNotice('Cloud AI configuration needs attention. Showing an offline excerpt from your saved notes.');
        } else if (warnings.includes('fallback_reason:authentication_error')) {
          setNotice('Sign-in expired. Showing an offline source excerpt until you sign in again.');
        } else if (warnings.includes('fallback_reason:timeout_error')) {
          setNotice('Cloud AI timed out. Showing a matching excerpt from your notes on this device.');
        } else if (
          warnings.includes('fallback_reason:provider_unavailable')
          || warnings.includes('fallback_reason:invalid_provider_response')
          || warnings.includes('fallback_reason:internal_error')
        ) {
          setNotice('Cloud AI returned an unexpected response right now. Showing an offline excerpt from your saved notes.');
        } else if (warnings.includes('fallback_reason:network_error')) {
          setNotice('Cloud AI unreachable right now. Showing an offline excerpt from your saved notes.');
        } else if (warnings.includes('fallback_reason:cloud_disabled')) {
          setNotice('Cloud AI sharing is off. Showing an offline excerpt from your saved notes.');
        } else {
          setNotice('Showing an offline excerpt from your saved notes.');
        }
      } else if (insufficientSupport && activeMode === 'source-strict') {
        setSuggestExplainMode(true);
        setNotice('Exact source excerpt support was not found for this wording. You can switch to Explain mode or rephrase.');
      } else if (warnings.includes('unverified-explanation')) {
        setNotice('Explain mode uses conversational synthesis grounded in your notes. Tap REFERENCED NOTES to verify details.');
      }
      await persistMessage(message, targetConversation, version);
    } catch {
      if (version !== epoch.current || controller.signal.aborted) return;
      setCanRetryLast(true);
      setBariState('error'); setNotice('The answer did not finish. Your saved question remains available. You can ask again; a new request may reach the configured service.');
    } finally {
      setStreamingText(null);
      if (requestController.current === controller) requestController.current = null;
    }
  }

  async function handleSend(promptText?: string) {
    const text = (promptText || input).trim();
    if (!text || sendLock.current || initializing || !visible || !conversationId) return;
    if (!hasEvidenceContext) { setNotice('Choose a card or source with linked evidence before asking a study question.'); return; }
    sendLock.current = true; setLoading(true); setNotice(null);
    const version = epoch.current;
    try {
      let activeEvidence = evidence;
      if (resolveEvidence) {
        const retrievalQuery = buildRetrievalQuery(text, messages, contextTitle);
        const resolved = await resolveEvidence(retrievalQuery).catch(() => []);
        if (version !== epoch.current) return;
        activeEvidence = mergeUniqueEvidence(evidence, resolved, 10);
      }
      if (!activeEvidence.length) {
        setNotice('Choose a card or source with linked evidence before asking a study question.');
        return;
      }
      const message: ChatMessage = { id: createId('msg'), role: 'user', text, createdAt: new Date().toISOString(), saveState: 'saving' };
      const rawHistory = messages
        .filter((item) => !item.id.startsWith('msg-greeting') && item.saveState !== 'failed')
        .slice(-12);
      const history: { role: 'user' | 'bari'; text: string }[] = [];
      for (const item of rawHistory) {
        const last = history[history.length - 1];
        if (last && last.role === item.role) {
          last.text = `${last.text}\n\n${item.text}`;
        } else {
          history.push({ role: item.role, text: item.text });
        }
      }
      const answer = () => requestAnswer(conversationId, text, history, activeEvidence, version);
      pendingAnswers.current.set(message.id, answer);
      autoScroll.current = true; setMessages((previous) => [...previous, message]); setInput('');
      if (!await persistMessage(message, conversationId, version)) return;
      pendingAnswers.current.delete(message.id);
      await answer();
    } finally { if (version === epoch.current) { sendLock.current = false; setLoading(false); } }
  }

  async function retryLastQuestion(modeOverride?: 'source-strict' | 'explain') {
    const pending = lastQueryRef.current;
    if (!pending || sendLock.current || initializing || !visible) return;
    sendLock.current = true; setLoading(true); setNotice(null);
    const version = epoch.current;
    try {
      await requestAnswer(pending.targetConversation, pending.text, pending.history, pending.activeEvidence, version, modeOverride);
    } finally { if (version === epoch.current) { sendLock.current = false; setLoading(false); } }
  }

  function cancelResponse() {
    requestController.current?.abort(); requestController.current = null;
    epoch.current += 1; sendLock.current = false; setLoading(false); setBariState('idle');
    pendingAnswers.current.clear();
    setNotice('Response canceled on this device. A server that already received the request may finish processing it. Saved messages remain available.');
  }
  function closeChat() {
    if (loading) cancelResponse();
    if (Object.keys(failedSaves).length) setConfirmClose(true); else onClose();
  }
  async function retrySave(id: string) {
    const failed = failedSaves[id];
    if (!failed || sendLock.current) return;
    sendLock.current = true; setLoading(true);
    const version = epoch.current;
    try {
      if (!await persistMessage(failed.message, failed.conversationId, version)) return;
      const answer = pendingAnswers.current.get(id); pendingAnswers.current.delete(id);
      if (answer) await answer();
      if (version === epoch.current) setNotice('Message saved on this device.');
    } finally { if (version === epoch.current) { sendLock.current = false; setLoading(false); } }
  }
  async function loadOlder() {
    if (!conversationId || !hasMore || !nextCursor || historyLock.current) return;
    historyLock.current = true; setLoadingHistory(true); const version = epoch.current;
    try {
      const page = await getBariConversationMessages(conversationId, { before: nextCursor, limit: 50 });
      if (version !== epoch.current) return;
      autoScroll.current = false;
      setMessages((previous) => [...page.messages, ...previous].filter((item, index, all) => all.findIndex((other) => other.id === item.id) === index));
      setHasMore(page.hasMore); setNextCursor(page.nextCursor);
    } catch { if (version === epoch.current) setNotice('Older messages could not be loaded. Try again.'); }
    finally { if (version === epoch.current) { historyLock.current = false; setLoadingHistory(false); } }
  }
  async function clearChat() {
    if (!conversationId || sendLock.current) return;
    sendLock.current = true; setLoading(true); requestController.current?.abort(); epoch.current += 1;
    try {
      await clearBariConversation(conversationId);
      pendingAnswers.current.clear(); setFailedSaves({});
      setMessages([greetingMessage(hasEvidenceContext, Boolean(resolveEvidence) && evidence.length === 0)]);
      setHasMore(false); setNextCursor(undefined); setSuggestExplainMode(false); setCanRetryLast(false); lastQueryRef.current = null;
      setConfirmClear(false); setNotice('Saved chat cleared from this device. This does not retract messages already sent to a provider.');
    } catch { setConfirmClear(false); setNotice('Chat could not be cleared. Your existing messages remain available.'); }
    finally { sendLock.current = false; setLoading(false); }
  }

  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const createCardFromMessage = useCallback((bariMsg: ChatMessage) => {
    const currentMessages = messagesRef.current;
    const msgIdx = currentMessages.findIndex((m) => m.id === bariMsg.id);
    let derivedPrompt = contextTitle?.trim() || 'Study Concept';
    if (msgIdx > 0) {
      for (let i = msgIdx - 1; i >= 0; i -= 1) {
        if (currentMessages[i].role === 'user' && currentMessages[i].text.trim()) {
          derivedPrompt = currentMessages[i].text.trim().slice(0, 300);
          break;
        }
      }
    }
    const cleanAnswer = bariMsg.text
      .replace(/^Selected source excerpts:\s*/i, '')
      .trim()
      .slice(0, 1500);
    onClose();
    void import('expo-router').then(({ router }) => {
      router.push({
        pathname: '/card/new',
        params: {
          ...(contextType === 'deck' && contextId ? { deckId: contextId } : {}),
          prompt: derivedPrompt,
          answer: cleanAnswer,
        },
      });
    });
  }, [contextId, contextTitle, contextType, onClose]);

  const toggleCitation = useCallback((locator: string) => {
    setExpandedCitation((prev) => (prev === locator ? null : locator));
  }, []);

  const renderMessageItem = useCallback(({ item }: { item: ChatMessage }) => (
    <ChatMessageBubble
      evidence={evidence}
      expandedLocator={expandedCitation}
      msg={item}
      onCreateCard={createCardFromMessage}
      onToggleCitation={toggleCitation}
    />
  ), [createCardFromMessage, evidence, expandedCitation, toggleCitation]);

  return (
    <Modal animationType="slide" transparent visible={visible} onRequestClose={closeChat}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.modalOverlay}
      >
        <View nativeID="bari-chat-dialog" role="dialog" accessibilityLabel="Bari source chat" accessibilityViewIsModal style={styles.modalContent}>
          <ModalFocusScope nativeID="bari-chat-dialog" visible={visible && !confirmClear && !confirmClose} onClose={closeChat} />
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <BariMascot size="sm" expression={loading ? 'thinking' : 'idle'} showBadge />
              <View style={styles.headerTitles}>
                <Text style={styles.headerTitle}>Ask Bari</Text>
                {contextTitle ? (
                  <Text numberOfLines={1} style={styles.headerSubtitle}>
                    {contextTitle}
                  </Text>
                ) : null}
              </View>
            </View>
            <InteractivePressable
              accessibilityLabel="Close Bari chat"
              accessibilityRole="button"
              onPress={closeChat}
              style={styles.closeButton}
            >
              <Ionicons name="close" size={22} color={colors.inkSoft} />
            </InteractivePressable>
          </View>

          <View style={[styles.mascotHero, messages.length > 1 && styles.mascotHeroCompact]}>
            <BariModel
              size={messages.length > 1 ? 72 : 96}
              state={bariState} animated={visible}
              style={styles.mascotHeroModel}
            />
            <View style={styles.mascotHeroText}>
              <Text style={styles.mascotHeroTitle}>Bari Study Companion</Text>
              <Text style={styles.mascotHeroTagline}>LEARN TODAY. HEAL TOMORROW.</Text>
              <Text style={styles.mascotHeroBody}>{BARI_STATE_MESSAGE[bariState]}</Text>
            </View>
          </View>

          {notice ? (
            <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 6 }}>
              <Text accessibilityLiveRegion="polite" style={styles.messageText}>{notice}</Text>
              {suggestExplainMode && chatMode === 'source-strict' ? (
                <AppButton
                  label="Try Explain mode"
                  variant="secondary"
                  disabled={loading || !lastQueryRef.current}
                  onPress={() => {
                    setChatMode('explain');
                    void retryLastQuestion('explain');
                  }}
                />
              ) : null}
            </View>
          ) : null}
          {cloudReadiness && cloudReadiness.status !== 'ready' ? (
            <View style={styles.readinessBanner}>
              <Text style={styles.readinessBannerText}>Offline fallback active: {cloudReadiness.summary}</Text>
              {cloudReadiness.actionRoute && cloudReadiness.actionLabel ? (
                <AppButton
                  label={cloudReadiness.actionLabel}
                  variant="secondary"
                  onPress={() => {
                    const target = cloudReadiness.actionRoute!;
                    closeChat();
                    void import('expo-router').then(({ router }) => router.push(target));
                  }}
                />
              ) : null}
            </View>
          ) : null}
          <View style={styles.toolbarRow}>
            <View style={styles.modeToggleGroup}>
              <InteractivePressable
                accessibilityLabel="Strict excerpts mode"
                accessibilityRole="button"
                accessibilityState={{ selected: chatMode === 'source-strict' }}
                disabled={loading}
                onPress={() => setChatMode('source-strict')}
                style={[styles.modePill, chatMode === 'source-strict' && styles.modePillActive]}
              >
                <Text style={[styles.modePillText, chatMode === 'source-strict' && styles.modePillTextActive]}>
                  Strict quotes
                </Text>
              </InteractivePressable>
              <InteractivePressable
                accessibilityLabel="Explain mode"
                accessibilityRole="button"
                accessibilityState={{ selected: chatMode === 'explain' }}
                disabled={loading}
                onPress={() => setChatMode('explain')}
                style={[styles.modePill, chatMode === 'explain' && styles.modePillActive]}
              >
                <Text style={[styles.modePillText, chatMode === 'explain' && styles.modePillTextActive]}>
                  Smart Tutor
                </Text>
              </InteractivePressable>
            </View>
            {canRetryLast && !loading && lastQueryRef.current ? (
              <AppButton label="Retry" variant="quiet" onPress={() => void retryLastQuestion()} />
            ) : null}
            {loading ? <AppButton label="Cancel response" variant="quiet" onPress={cancelResponse} /> : null}
            <AppButton label="Clear saved chat" variant="quiet" disabled={initializing || loading || !conversationId} onPress={() => setConfirmClear(true)} />
          </View>
          {Object.values(failedSaves).map(({ message }) => <View key={message.id} style={{ paddingHorizontal: 16, paddingVertical: 5 }}><AppButton label={`Retry saving ${message.role === 'user' ? 'question' : 'answer'}`} variant="secondary" disabled={loading} onPress={() => void retrySave(message.id)} /></View>)}
          {/* Chat Messages */}
          <FlatList
            ref={flatListRef}
            data={messages}
            keyExtractor={(msg) => msg.id}
            contentContainerStyle={styles.messageList}
            onContentSizeChange={() => { if (autoScroll.current) flatListRef.current?.scrollToEnd({ animated: true }); }}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            ListHeaderComponent={hasMore ? <AppButton label={loadingHistory ? "Loading older messages" : "Load older messages"} disabled={loadingHistory} variant="secondary" onPress={() => void loadOlder()} /> : null}
            style={styles.scrollArea}
            ListFooterComponent={
              loading ? (
                streamingText ? (
                  <View style={[styles.messageBubble, styles.bariBubble]}>
                    <View style={styles.bariHeaderRow}>
                      <BariMascot size="sm" expression="explaining" showBadge animated={false} />
                      <Text style={styles.bariName}>Bari</Text>
                      <View style={styles.provenancePill}>
                        <Text numberOfLines={1} style={styles.provenanceText}>Cloud AI · Streaming</Text>
                      </View>
                    </View>
                    <FormattedMessageText
                      text={streamingText}
                      style={[styles.messageText, styles.bariMessageText]}
                    />
                  </View>
                ) : (
                  <View style={[styles.messageBubble, styles.bariBubble, styles.loadingBubble]}>
                    <BariMascot size="sm" expression="thinking" />
                    <ActivityIndicator color={colors.teal} size="small" style={styles.loadingSpinner} />
                    <Text style={styles.loadingText}>
                      {slowWake
                        ? 'Waking Cloud AI server (free hosting may take 30–50s on first request)…'
                        : 'Bari is reading your notes…'}
                    </Text>
                  </View>
                )
              ) : null
            }
            renderItem={renderMessageItem}
          />

          {/* Suggested Prompts */}
          {(() => {
            if (loading || initializing || !hasEvidenceContext) return null;
            const lastMessage = messages[messages.length - 1];
            const showFollowUps =
              messages.length > 2
              && chatMode === 'explain'
              && !streamingText
              && lastMessage?.role === 'bari'
              && !lastMessage.id.startsWith('msg-greeting')
              && lastMessage.provenanceLabel !== 'Offline source excerpt';
            const chips = showFollowUps
              ? REPLY_FOLLOWUPS
              : messages.length <= 2
                ? (chatMode === 'explain'
                    ? (contextType === 'card' ? CARD_EXPLAIN_SUGGESTIONS : DECK_EXPLAIN_SUGGESTIONS)
                    : STRICT_SUGGESTIONS)
                : [];
            if (!chips.length) return null;
            return (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.suggestionRow}
              >
                {chips.map((sugg, i) => (
                  <InteractivePressable
                    key={`sugg-${i}`}
                    accessibilityRole="button"
                    onPress={() => void handleSend(sugg)}
                    style={styles.suggestionChip}
                  >
                    <Ionicons name="sparkles-outline" size={12} color={colors.blueDark} />
                    <Text style={styles.suggestionText}>{sugg}</Text>
                  </InteractivePressable>
                ))}
              </ScrollView>
            );
          })()}

          {/* Input Row */}
          <View style={styles.inputContainer}>
            <TextInput
              accessibilityLabel="Message Bari"
              editable={!loading && !initializing}
              maxLength={8000}
              multiline
              onChangeText={setInput}
              placeholder={chatMode === 'explain' ? 'Ask Bari to explain or connect concepts…' : 'Ask about your notes or terminology…'}
              placeholderTextColor={colors.muted}
              style={styles.textInput}
              value={input}
            />
            <InteractivePressable
              accessibilityLabel="Send message"
              accessibilityRole="button"
              accessibilityState={{ disabled: !input.trim() || loading || initializing }}
              disabled={!input.trim() || loading || initializing}
              onPress={() => void handleSend()}
              hoverStyle={styles.sendButtonHovered}
              style={[
                styles.sendButton,
                (!input.trim() || loading) && styles.sendButtonDisabled,
              ]}
            >
              <Ionicons
                name="arrow-up"
                size={20}
                color={!input.trim() || loading ? colors.muted : colors.surface}
              />
            </InteractivePressable>
          </View>
          <Text style={styles.groundedFooter}>Grounded in your saved notes — study aid, not medical advice.</Text>
        </View>
      </KeyboardAvoidingView>
      <ConfirmDialog visible={confirmClear} eyebrow="LOCAL CHAT DATA" title="Clear this saved chat?" body="Messages in this conversation will be deleted from this device. Requests already sent to a provider cannot be retracted here." confirmLabel="Clear saved chat" busy={loading} onCancel={() => setConfirmClear(false)} onConfirm={() => void clearChat()} />
      <ConfirmDialog visible={confirmClose} eyebrow="UNSAVED MESSAGES" title="Close with unsaved messages?" body="Some messages could not be saved. Retry saving to keep them after closing Bari. Closing discards those unsaved copies." confirmLabel="Close without saving" onCancel={() => setConfirmClose(false)} onConfirm={() => { setConfirmClose(false); onClose(); }} />
    </Modal>
  );
}

const styles = StyleSheet.create({
  mascotHero: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: colors.surfaceMuted,
    borderRadius: radii.lg,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    marginHorizontal: 16,
    marginTop: 12,
  },
  mascotHeroCompact: {
    paddingVertical: 8,
  },
  mascotHeroText: {
    flex: 1,
    gap: 2,
  },
  mascotHeroModel: {
    flexShrink: 0,
  },
  mascotHeroTitle: {
    fontFamily: fonts.bold,
    fontSize: 15,
    color: colors.blueDark,
  },
  mascotHeroTagline: {
    fontFamily: fonts.semibold,
    fontSize: 9,
    letterSpacing: 1.2,
    color: colors.tealDark,
  },
  mascotHeroBody: {
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.inkSoft,
    lineHeight: 16,
    marginTop: 2,
  },

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 45, 96, 0.45)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    maxHeight: '88%',
    minHeight: '60%',
    display: 'flex',
    flexDirection: 'column',
    ...shadows.lg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  headerTitles: {
    flex: 1,
  },
  headerTitle: {
    fontFamily: fonts.semibold,
    fontSize: 16,
    color: colors.ink,
  },
  headerSubtitle: {
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.inkSoft,
    marginTop: 1,
  },
  closeButton: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
    minWidth: 44,
    padding: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceMuted,
  },
  scrollArea: {
    flex: 1,
  },
  messageList: {
    padding: 16,
    gap: 12,
  },
  messageBubble: {
    borderRadius: radii.lg,
    padding: 14,
    maxWidth: '88%',
  },
  userBubble: {
    alignSelf: 'flex-end',
    backgroundColor: colors.blueDark,
    borderBottomRightRadius: radii.sm,
  },
  bariBubble: {
    alignSelf: 'flex-start',
    backgroundColor: colors.surfaceMuted,
    borderBottomLeftRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.line,
  },
  bariHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 6,
  },
  bariName: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    color: colors.blueDark,
  },
  provenancePill: {
    backgroundColor: colors.surfaceTeal,
    borderColor: colors.line,
    borderRadius: radii.pill,
    borderWidth: 1,
    flexShrink: 1,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  provenanceText: {
    color: colors.tealDark,
    fontFamily: fonts.semibold,
    fontSize: 10,
  },
  messageText: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
  },
  userMessageText: {
    color: colors.surface,
  },
  bariMessageText: {
    color: colors.ink,
  },
  loadingBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
  },
  loadingSpinner: {
    marginLeft: 4,
  },
  loadingText: {
    fontFamily: fonts.medium,
    fontSize: 13,
    color: colors.tealDark,
  },
  citationsContainer: {
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  citationsLabel: {
    fontFamily: fonts.bold,
    fontSize: 10,
    letterSpacing: 0.5,
    color: colors.tealDark,
    marginBottom: 4,
  },
  citationPills: {
    gap: 6,
  },
  citationItem: {
    flexDirection: 'column',
    gap: 4,
  },
  citationPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 5,
    backgroundColor: colors.surfaceTeal,
    minHeight: 44,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.line,
  },
  citationPillActive: {
    backgroundColor: colors.line,
  },
  citationText: {
    fontFamily: fonts.medium,
    fontSize: 11,
    color: colors.tealDark,
  },
  expandedCitationCard: {
    backgroundColor: colors.surface,
    padding: 10,
    borderRadius: radii.sm,
    borderLeftWidth: 3,
    borderLeftColor: colors.teal,
    marginVertical: 4,
  },
  expandedCitationPath: {
    fontFamily: fonts.semibold,
    fontSize: 11,
    color: colors.inkSoft,
    marginBottom: 3,
  },
  expandedCitationText: {
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.ink,
    lineHeight: 16,
  },
  suggestionRow: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 8,
  },
  suggestionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.surfaceMuted,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.line,
  },
  suggestionText: {
    fontFamily: fonts.medium,
    fontSize: 12,
    color: colors.blueDark,
  },
  inlineCode: {
    backgroundColor: colors.canvas,
    color: colors.tealDark,
    fontFamily: Platform.OS === 'web' ? 'monospace' : fonts.bold,
    fontSize: 13,
  },
  markdownHeading: {
    color: colors.ink,
    fontFamily: fonts.bold,
    fontSize: 15,
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    backgroundColor: colors.surface,
  },
  textInput: {
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 14,
    color: colors.ink,
    backgroundColor: colors.surfaceMuted,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radii.pill,
    maxHeight: 80,
    borderWidth: 1,
    borderColor: colors.line,
  },
  sendButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.blueDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendButtonHovered: {
    opacity: 0.9,
  },
  sendButtonDisabled: {
    backgroundColor: colors.surfaceMuted,
  },
  readinessBanner: {
    backgroundColor: colors.warningSurface,
    borderColor: colors.warningBorder,
    borderRadius: radii.md,
    borderWidth: 1,
    gap: 8,
    marginHorizontal: 16,
    marginVertical: 6,
    maxWidth: '100%',
    padding: 10,
  },
  readinessBannerText: {
    color: colors.warningText,
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 17,
  },
  toolbarRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  modeToggleGroup: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceMuted,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 2,
    gap: 2,
  },
  modePill: {
    borderRadius: radii.pill,
    justifyContent: 'center',
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  modePillActive: {
    backgroundColor: colors.blueDark,
  },
  modePillText: {
    fontFamily: fonts.medium,
    fontSize: 11,
    color: colors.inkSoft,
  },
  modePillTextActive: {
    color: colors.surface,
    fontFamily: fonts.semibold,
  },
  copyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radii.sm,
  },
  interactiveHovered: {
    backgroundColor: colors.surfaceMuted,
  },
  interactiveFocused: {
    borderColor: colors.blueDark,
    borderWidth: 2,
    ...webFocusOutline,
  },
  interactivePressed: {
    opacity: 0.8,
  },
  headerActionsRight: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  makeCardLabel: {
    fontFamily: fonts.medium,
    fontSize: 10,
    color: colors.blueDark,
  },
  copyLabel: {
    fontFamily: fonts.medium,
    fontSize: 10,
    color: colors.tealDark,
  },
  groundedFooter: {
    color: colors.muted,
    fontFamily: fonts.regular,
    fontSize: 10,
    paddingBottom: 8,
    paddingHorizontal: 14,
    textAlign: 'center',
  },
});
